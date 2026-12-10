/**
 * Vactory's own (small) local state: registered projects and UI preferences,
 * as JSON files in FACTORY_HOME. Conversations are never stored here —
 * Claude Code owns those.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { ENV_NAME_RE, REGION_RE, SLUG_RE } from '../shared/monitor';
import { ALLOWED_PERMISSION_MODES, EFFORTS, MODEL_ALIASES } from './claude/adapter';
import { notFound } from './errors';
import { validateProjectDir } from './paths';

export const Project = z.object({ id: z.string(), name: z.string(), path: z.string(), addedAt: z.string() });
export type Project = z.infer<typeof Project>;

/** Where Monitor reads Sentry for one Vactory project (docs/plans/monitor.md, S-D3). */
export const SentrySettingsSchema = z
  .object({
    org: z.string().regex(SLUG_RE, 'Invalid organization'),
    region: z.string().regex(REGION_RE, 'The region must be a sentry.io address'),
    projects: z.array(z.object({ id: z.string().regex(/^\d{1,20}$/, 'Invalid project id'), slug: z.string().regex(SLUG_RE, 'Invalid project') }).strict()).min(1, 'Choose a Sentry project').max(5),
    environments: z.object({ staging: z.array(z.string().regex(ENV_NAME_RE, 'Invalid environment')).max(10), production: z.array(z.string().regex(ENV_NAME_RE, 'Invalid environment')).max(10) }).strict(),
  })
  .strict()
  .refine((s) => s.environments.staging.length + s.environments.production.length > 0, 'Choose an environment for Staging or Production');

/** Skill names a card offers as buttons (a preference). Absent: suggested from the skills' descriptions. */
const SkillList = z.array(z.string().regex(/^[\w:.-]{1,100}$/)).max(50).optional();

export const Preferences = z
  .object({
    lastProjectId: z.string().max(100).optional(),
    inspectorOpen: z.boolean().optional(),
    inspectorWidth: z.number().min(240).max(900).optional(),
    inspectorTab: z.enum(['context', 'activity', 'changes', 'artifacts']).optional(),
    /**
     * Permission mode Vactory starts Claude Code in, for sessions where none was
     * chosen in the composer. null/absent: no flag, so Claude Code's own settings
     * decide (as in a terminal). bypassPermissions is not a valid value.
     */
    defaultPermissionMode: z.enum(ALLOWED_PERMISSION_MODES).nullable().optional(),
    /**
     * The model and effort every Claude Code process Vactory starts uses (--model, --effort): sessions,
     * drafts and configuration reads. null/absent: no flag, so Claude Code's own settings decide.
     */
    model: z.enum(MODEL_ALIASES).nullable().optional(),
    effort: z.enum(EFFORTS).nullable().optional(),
    /**
     * Where "ENG-1368" in a reply links to. Absent or "auto": found automatically in the person's
     * sessions; an object: their own choice; null: no links.
     */
    linear: z
      .union([
        z.literal('auto'),
        z.object({ workspace: z.string().regex(/^[a-z0-9-]{1,64}$/, 'Workspace is the part after linear.app/'), teams: z.array(z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/, 'Team keys look like ENG')).min(1).max(50) }).strict(),
      ])
      .nullable()
      .optional(),
    /** Skills offered as buttons to refine a ticket. Absent: suggested from the skills' descriptions. */
    ticketSkills: SkillList,
    /** Skills offered as checks in Review. Absent: suggested from the skills' descriptions. */
    reviewSkills: SkillList,
    /** Skills offered to reflect on finished work (improve the system). Absent: suggested. */
    improveSkills: SkillList,
    /** PRs: GitHub authors whose comments are hidden, per project id (M-D4). Absent: none. */
    prHiddenAuthors: z.record(z.string().max(100), z.array(z.string().min(1).max(100)).max(200)).optional(),
    /** Monitor's sources, per project id (docs/plans/monitor.md). */
    monitor: z.record(z.string().max(100), z.object({ sentry: SentrySettingsSchema.optional() }).strict()).optional(),
  })
  .strict();
export type Preferences = z.infer<typeof Preferences>;

async function readJson<T>(path: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(path, 'utf8')));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

/** Writes a JSON file all at once (a reader never sees half of it), readable only by the person. */
export async function writeJsonAtomic(path: string, value: unknown) {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}

export class Store {
  private projectsFile: string;
  private prefsFile: string;
  private projects: Project[] = [];
  private prefs: Preferences = {};

  constructor(private readonly home: string) {
    this.projectsFile = join(home, 'projects.json');
    this.prefsFile = join(home, 'preferences.json');
  }

  async load() {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    this.projects = (await readJson(this.projectsFile, z.object({ projects: z.array(Project) }), { projects: [] })).projects;
    this.prefs = await readJson(this.prefsFile, Preferences, {});
  }

  listProjects(): Project[] {
    return this.projects;
  }

  getProject(id: string): Project {
    const p = this.projects.find((x) => x.id === id);
    if (!p) throw notFound('Unknown project');
    return p;
  }

  async addProject(input: string): Promise<Project> {
    const path = await validateProjectDir(input);
    const existing = this.projects.find((p) => p.path === path);
    if (existing) return existing;
    const project: Project = { id: randomUUID().slice(0, 8), name: basename(path), path, addedAt: new Date().toISOString() };
    this.projects = [...this.projects, project].sort((a, b) => a.name.localeCompare(b.name));
    await writeJsonAtomic(this.projectsFile, { projects: this.projects });
    return project;
  }

  async removeProject(id: string) {
    this.getProject(id);
    this.projects = this.projects.filter((p) => p.id !== id);
    await writeJsonAtomic(this.projectsFile, { projects: this.projects });
  }

  getPreferences(): Preferences {
    return this.prefs;
  }

  async setPreferences(patch: Preferences): Promise<Preferences> {
    this.prefs = { ...this.prefs, ...Preferences.parse(patch) };
    await writeJsonAtomic(this.prefsFile, this.prefs);
    return this.prefs;
  }
}
