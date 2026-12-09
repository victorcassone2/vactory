/**
 * Read-only discovery of a project's Claude Code "production system": the
 * instructions, procedures, constraints, capabilities, interventions and
 * verification that shape a session.
 *
 * Locations follow Claude Code's documented conventions (v2.1.x):
 * memory, settings, skills, sub-agents, hooks, MCP and plugins docs. Every
 * artifact records its basis:
 *   - declared:   found where Claude Code itself loads configuration from
 *   - convention: inferred from common naming (specs, test infrastructure)
 * Nothing here claims an artifact is actually loaded; that is "observed"
 * evidence and comes from Claude Code itself (see effective.ts).
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { claudeConfigDir } from '../claude/transcripts';

export type Category = 'intent' | 'instructions' | 'procedures' | 'constraints' | 'capabilities' | 'interventions' | 'verification';
export type Scope = 'managed' | 'user' | 'project' | 'local' | 'ancestor' | 'nested' | 'plugin';
export type Kind = 'claude-md' | 'rule' | 'skill' | 'command' | 'agent' | 'hook' | 'settings' | 'mcp-server' | 'plugin' | 'spec' | 'verification';

export interface Artifact {
  id: string;
  category: Category;
  kind: Kind;
  name: string;
  description?: string;
  scope: Scope;
  scopeLabel: string;
  /** Absolute path of the file that defines it. */
  path?: string;
  displayPath?: string;
  /** Whether Vactory may show this file's contents (some files hold private data). */
  readable: boolean;
  basis: 'declared' | 'convention';
  facts: { label: string; value: string }[];
  /** When Claude Code loads it, per the documented rules. */
  loadNote?: string;
  /** For skills/plugins: the directory whose supporting files may be listed. */
  dir?: string;
  /** For hooks: structured definition. */
  hook?: { event: string; matcher?: string; type: string; command?: string; timeout?: number };
  /** For MCP servers: config with secrets removed. */
  redactedConfig?: unknown;
  /**
   * Procedures someone else provides: Anthropic (claude.ai's sync manifest says so), a plugin, or the
   * organization. Absent means the person's own. Read from Claude Code's files; skills are never marked.
   */
  provider?: 'anthropic' | 'plugin' | 'organization';
  /** For a plugin's procedures: the plugin's name. Claude Code runs them as /<plugin>:<name> (observed with 2.1.333). */
  plugin?: string;
  /**
   * Skills and commands: who can start it, per its frontmatter. "both": Claude may use it on its own
   * when its description fits, and the person can run /name; "manual": only /name
   * (disable-model-invocation); "claude": only Claude (user-invocable: false).
   */
  invocation?: 'both' | 'manual' | 'claude';
}

function invocationOf(fm: Record<string, unknown>): NonNullable<Artifact['invocation']> {
  if (String(fm['disable-model-invocation']) === 'true') return 'manual';
  if (String(fm['user-invocable']) === 'false') return 'claude';
  return 'both';
}
const INVOCATION_FACT: Record<NonNullable<Artifact['invocation']>, (name: string) => string> = {
  both: (n) => `Claude uses it on its own when its description fits; you can also run /${n}`,
  manual: (n) => `Only when you run /${n} (disable-model-invocation)`,
  claude: () => 'Only Claude uses it; it is not in your / menu (user-invocable: false)',
};

export interface Inventory {
  generatedAt: string;
  projectRoot: string;
  artifacts: Artifact[];
  notes: string[];
  git: { isLinkedWorktree: boolean; mainWorktree?: string; linkedWorktrees: string[] } | null;
  /** Directories Vactory may read supporting files from (artifact roots). */
  roots: string[];
}

const HOME = homedir();
const MANAGED_DIR = process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : process.platform === 'win32' ? 'C:\\Program Files\\ClaudeCode' : '/etc/claude-code';
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', 'tmp', 'log', 'logs', 'coverage', '.next', '.venv', 'venv', '__pycache__', 'target', 'Pods', '.bundle']);

// ------------------------------------------------------------------ helpers

const exists = (p: string) => stat(p).then(() => true, () => false);
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const read = (p: string) => readFile(p, 'utf8').catch(() => null);
const shortHash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 8);

export function tildify(p: string): string {
  return p === HOME || p.startsWith(HOME + sep) ? `~${p.slice(HOME.length)}` : p;
}

function display(p: string, root: string): string {
  return p.startsWith(root + sep) ? relative(root, p) : tildify(p);
}

/** Minimal YAML frontmatter reader: scalars, inline [a, b] lists and "- item" lists. */
export function frontmatter(text: string): Record<string, string | string[]> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string | string[]> = {};
  if (!m) return out;
  let listKey: string | null = null;
  for (const raw of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(raw);
    if (item && listKey) {
      const prev = out[listKey];
      out[listKey] = [...(Array.isArray(prev) ? prev : []), unquote(item[1])];
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
    if (!kv) continue;
    const [, key, value] = kv;
    if (value === '' || value === '|' || value === '>') {
      listKey = key;
      out[key] = value ? '' : [];
    } else {
      listKey = null;
      out[key] = /^\[.*\]$/.test(value) ? value.slice(1, -1).split(',').map((v) => unquote(v.trim())).filter(Boolean) : unquote(value);
    }
  }
  return out;
}
const unquote = (s: string) => s.replace(/^["']|["']$/g, '').trim();
const asList = (v: string | string[] | undefined) => (v == null ? [] : Array.isArray(v) ? v : v.split(/[,\s]+/).filter(Boolean));
const asText = (v: string | string[] | undefined) => (v == null ? undefined : Array.isArray(v) ? v.join(' ') : v || undefined);

const SECRET_KEY = /(env|token|secret|password|passwd|key|authorization|auth|header|cookie|credential|bearer)/i;
/** Removes anything that could be a credential. Keys stay visible; values are masked. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return '…';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEY.test(k) ? maskAll(v) : redact(v, depth + 1)]),
    );
  }
  if (typeof value === 'string' && /^https?:\/\//.test(value)) {
    try {
      const u = new URL(value);
      return u.search || u.username ? `${u.protocol}//${u.host}${u.pathname} (query hidden)` : value;
    } catch {
      return value;
    }
  }
  return value;
}
function maskAll(v: unknown): unknown {
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.keys(v as object).map((k) => [k, '•••']));
  return v == null || v === '' ? v : '•••';
}

async function listMarkdown(dir: string, depth = 4): Promise<string[]> {
  if (depth < 0) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listMarkdown(p, depth - 1)));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

// ------------------------------------------------------------------ discovery

interface Ctx {
  root: string;
  artifacts: Artifact[];
  notes: string[];
  roots: Set<string>;
  claudeDir: string;
}

function add(ctx: Ctx, a: Omit<Artifact, 'displayPath' | 'readable'> & { readable?: boolean }) {
  if (ctx.artifacts.some((x) => x.id === a.id)) return;
  const provider = a.category !== 'procedures' ? undefined : (a.provider ?? (a.scope === 'plugin' ? 'plugin' : a.scope === 'managed' ? 'organization' : undefined));
  ctx.artifacts.push({ ...a, ...(provider ? { provider } : {}), readable: a.readable ?? !!a.path, displayPath: a.path ? display(a.path, ctx.root) : undefined });
}

/** claude.ai writes manifest.json next to synced skills, recording each one's source (e.g. "anthropic"). */
async function syncedSources(dir: string): Promise<Map<string, string>> {
  const m = JSON.parse((await read(join(dir, 'manifest.json'))) ?? 'null');
  const out = new Map<string, string>();
  for (const s of Array.isArray(m?.skills) ? m.skills : []) if (typeof s?.name === 'string' && typeof s?.source === 'string') out.set(s.name, s.source);
  return out;
}

const SCOPE_LABEL: Record<Scope, string> = {
  managed: 'Managed (organization policy)',
  user: 'User · all your projects',
  project: 'Project · shared with the repository',
  local: 'Local · this checkout only',
  ancestor: 'Parent directory',
  nested: 'Subdirectory of the project',
  plugin: 'Plugin',
};

async function instructions(ctx: Ctx) {
  const { root, claudeDir } = ctx;
  const managed = join(MANAGED_DIR, 'CLAUDE.md');
  if (await isFile(managed)) add(ctx, { id: 'managed:claude-md', category: 'instructions', kind: 'claude-md', name: 'Managed CLAUDE.md', scope: 'managed', scopeLabel: SCOPE_LABEL.managed, path: managed, basis: 'declared', facts: [], loadNote: 'Loaded at the start of every session.' });
  const user = join(claudeDir, 'CLAUDE.md');
  if (await isFile(user)) add(ctx, { id: 'user:claude-md', category: 'instructions', kind: 'claude-md', name: 'CLAUDE.md', scope: 'user', scopeLabel: SCOPE_LABEL.user, path: user, basis: 'declared', facts: [], loadNote: 'Loaded at the start of every session, in every project.' });

  // The working directory and every directory above it, up to the filesystem root.
  for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir)) {
    for (const name of ['CLAUDE.md', 'CLAUDE.local.md']) {
      const p = join(dir, name);
      if (await isFile(p)) add(ctx, { id: `ancestor:claude-md:${p}`, category: 'instructions', kind: 'claude-md', name, scope: 'ancestor', scopeLabel: `${SCOPE_LABEL.ancestor} · ${tildify(dir)}`, path: p, basis: 'declared', facts: [], loadNote: 'Loaded at session start (parent directories are included).' });
    }
  }
  for (const [rel, scope] of [
    ['CLAUDE.md', 'project'],
    ['.claude/CLAUDE.md', 'project'],
    ['CLAUDE.local.md', 'local'],
  ] as const) {
    const p = join(root, rel);
    if (await isFile(p)) add(ctx, { id: `${scope}:claude-md:${rel}`, category: 'instructions', kind: 'claude-md', name: rel, scope, scopeLabel: SCOPE_LABEL[scope], path: p, basis: 'declared', facts: [], loadNote: 'Loaded at the start of every session in this project.' });
  }
  const hasClaudeMd = ctx.artifacts.some((a) => a.kind === 'claude-md' && a.scope !== 'user' && a.scope !== 'managed');
  const agentsMd = join(root, 'AGENTS.md');
  if (!hasClaudeMd && (await isFile(agentsMd))) {
    add(ctx, { id: 'project:claude-md:AGENTS.md', category: 'instructions', kind: 'claude-md', name: 'AGENTS.md', scope: 'project', scopeLabel: SCOPE_LABEL.project, path: agentsMd, basis: 'declared', facts: [], loadNote: 'Read in place of CLAUDE.md because the project has none.' });
  }
}

/** CLAUDE.md files in subdirectories load only when Claude touches files there. Separate repos/worktrees are skipped. */
async function nested(ctx: Ctx) {
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink() || SKIP_DIRS.has(e.name)) continue;
      const p = join(dir, e.name);
      if (relative(ctx.root, p) === join('.claude', 'worktrees')) continue;
      // A separate repository or linked worktree (it has its own .git): not part of this project's configuration.
      if (await exists(join(p, '.git'))) continue;
      if (e.name === '.claude') {
        if (dir !== ctx.root) await skillsIn(ctx, join(p, 'skills'), 'nested', `${SCOPE_LABEL.nested} · ${relative(ctx.root, dir)}`, `Loads when Claude works with files under ${relative(ctx.root, dir)}/.`);
        continue;
      }
      for (const name of ['CLAUDE.md', 'CLAUDE.local.md']) {
        const f = join(p, name);
        if (await isFile(f)) {
          const rel = relative(ctx.root, f);
          add(ctx, { id: `nested:claude-md:${rel}`, category: 'instructions', kind: 'claude-md', name: rel, scope: 'nested', scopeLabel: SCOPE_LABEL.nested, path: f, basis: 'declared', facts: [], loadNote: `Loads only when Claude reads or edits files under ${relative(ctx.root, p)}/.` });
        }
      }
      await walk(p, depth + 1);
    }
  };
  await walk(ctx.root, 0);
}

/** @path imports in CLAUDE.md files (outside code), up to 4 hops. */
export function importsIn(text: string): string[] {
  const noCode = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  return [...noCode.matchAll(/(?:^|\s)@((?:~\/|\.{0,2}\/)?[\w./-]+\.\w+)/g)].map((m) => m[1]);
}

async function imports(ctx: Ctx) {
  const queue = ctx.artifacts.filter((a) => a.kind === 'claude-md').map((a) => ({ a, depth: 0 }));
  while (queue.length) {
    const { a, depth } = queue.shift()!;
    if (!a.path || depth >= 4) continue;
    const text = await read(a.path);
    if (!text) continue;
    for (const ref of importsIn(text)) {
      const target = ref.startsWith('~/') ? join(HOME, ref.slice(2)) : resolve(dirname(a.path), ref);
      if (!(await isFile(target))) continue;
      const id = `${a.scope}:claude-md-import:${target}`;
      if (ctx.artifacts.some((x) => x.id === id || x.path === target)) continue;
      const imported: Artifact = {
        id,
        category: 'instructions',
        kind: 'claude-md',
        name: `@${ref}`,
        scope: a.scope,
        scopeLabel: a.scopeLabel,
        path: target,
        readable: true,
        basis: 'declared',
        facts: [{ label: 'Imported by', value: a.displayPath ?? a.name }],
        loadNote: 'Loaded together with the file that imports it.',
        displayPath: display(target, ctx.root),
      };
      ctx.artifacts.push(imported);
      ctx.roots.add(dirname(target));
      queue.push({ a: imported, depth: depth + 1 });
    }
  }
}

async function rules(ctx: Ctx) {
  for (const [dir, scope] of [
    [join(ctx.root, '.claude', 'rules'), 'project'],
    [join(ctx.claudeDir, 'rules'), 'user'],
  ] as const) {
    for (const f of await listMarkdown(dir)) {
      const text = (await read(f)) ?? '';
      const fm = frontmatter(text);
      const paths = asList(fm.paths);
      const rel = relative(dir, f);
      add(ctx, {
        id: `${scope}:rule:${rel}`,
        category: 'constraints',
        kind: 'rule',
        name: rel.replace(/\.md$/, ''),
        description: asText(fm.description) ?? firstLine(text),
        scope,
        scopeLabel: SCOPE_LABEL[scope],
        path: f,
        basis: 'declared',
        facts: paths.length ? [{ label: 'Applies to', value: paths.join(', ') }] : [],
        loadNote: paths.length ? 'Loaded only when Claude works with files matching its paths.' : 'Loaded at the start of every session.',
      });
    }
  }
}

function firstLine(text: string): string | undefined {
  const body = text.replace(/^---[\s\S]*?---/, '');
  const line = body.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l && !l.startsWith('<!--'));
  return line ? line.slice(0, 200) : undefined;
}

async function skillsIn(ctx: Ctx, dir: string, scope: Scope, scopeLabel: string, loadNote?: string, idPrefix: string = scope) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const sources = idPrefix === 'user-synced' ? await syncedSources(dir) : null;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const skillDir = join(dir, e.name);
    const file = join(skillDir, 'SKILL.md');
    if (!(await isFile(file))) {
      // Skills synced from claude.ai live in ~/.claude/skills/synced/<account>/<skill>/SKILL.md.
      if (idPrefix === 'user' && e.name === 'synced') {
        for (const account of await readdir(skillDir, { withFileTypes: true }).catch(() => [])) {
          if (account.isDirectory()) await skillsIn(ctx, join(skillDir, account.name), 'user', `${SCOPE_LABEL.user} · synced from claude.ai`, undefined, 'user-synced');
        }
      }
      continue;
    }
    const text = (await read(file)) ?? '';
    const fm = frontmatter(text);
    const name = asText(fm.name) ?? e.name;
    const facts: Artifact['facts'] = [];
    if (fm['argument-hint']) facts.push({ label: 'Arguments', value: asText(fm['argument-hint'])! });
    if (fm['allowed-tools']) facts.push({ label: 'Allowed tools', value: asList(fm['allowed-tools']).join(', ') });
    const invocation = invocationOf(fm);
    facts.push({ label: 'Runs', value: INVOCATION_FACT[invocation](name) });
    if (fm.model) facts.push({ label: 'Model', value: asText(fm.model)! });
    if (fm.context) facts.push({ label: 'Context', value: asText(fm.context)! });
    if (fm.paths) facts.push({ label: 'Applies to', value: asList(fm.paths).join(', ') });
    if (fm.hooks !== undefined) facts.push({ label: 'Hooks', value: 'Defined in frontmatter' });
    const source = sources?.get(e.name) ?? sources?.get(name);
    if (source) facts.push({ label: 'claude.ai source', value: source });
    add(ctx, {
      ...(source?.startsWith('anthropic') ? { provider: 'anthropic' as const } : {}),
      invocation,
      id: `${idPrefix}:skill:${tildify(skillDir)}`,
      category: 'procedures',
      kind: 'skill',
      name,
      description: asText(fm.description) ?? firstLine(text),
      scope,
      scopeLabel,
      path: file,
      dir: skillDir,
      basis: 'declared',
      facts: [...(fm.when_to_use ? [{ label: 'When to use', value: asText(fm.when_to_use)! }] : []), ...facts],
      loadNote: loadNote ?? 'Its description is available to Claude in every session; the body loads when the skill is used.',
    });
    ctx.roots.add(skillDir);
  }
}

async function commandsIn(ctx: Ctx, dir: string, scope: Scope, scopeLabel: string, idPrefix: string = scope) {
  for (const f of await listMarkdown(dir)) {
    const text = (await read(f)) ?? '';
    const fm = frontmatter(text);
    const name = relative(dir, f).slice(0, -3).split(sep).join(':');
    const invocation = invocationOf(fm);
    add(ctx, {
      invocation,
      id: `${idPrefix}:command:${tildify(f)}`,
      category: 'procedures',
      kind: 'command',
      name: `/${name}`,
      description: asText(fm.description) ?? firstLine(text),
      scope,
      scopeLabel,
      path: f,
      basis: 'declared',
      facts: [{ label: 'Runs', value: INVOCATION_FACT[invocation](name) }, ...(fm['argument-hint'] ? [{ label: 'Arguments', value: asText(fm['argument-hint'])! }] : []), ...(fm['allowed-tools'] ? [{ label: 'Allowed tools', value: asList(fm['allowed-tools']).join(', ') }] : [])],
      loadNote: 'Runs when you (or Claude) invoke it.',
    });
  }
}

async function agentsIn(ctx: Ctx, dir: string, scope: Scope, scopeLabel: string, idPrefix: string = scope) {
  for (const f of await listMarkdown(dir, 1)) {
    const text = (await read(f)) ?? '';
    const fm = frontmatter(text);
    add(ctx, {
      id: `${idPrefix}:agent:${tildify(f)}`,
      category: 'procedures',
      kind: 'agent',
      name: asText(fm.name) ?? basename(f, '.md'),
      description: asText(fm.description) ?? firstLine(text),
      scope,
      scopeLabel,
      path: f,
      basis: 'declared',
      facts: [
        ...(fm.tools ? [{ label: 'Tools', value: asList(fm.tools).join(', ') }] : []),
        ...(fm.model ? [{ label: 'Model', value: asText(fm.model)! }] : []),
        ...(fm.permissionMode ? [{ label: 'Permission mode', value: asText(fm.permissionMode)! }] : []),
      ],
      loadNote: 'Claude can delegate to this sub-agent.',
    });
  }
}

interface SettingsSource {
  scope: Scope;
  label: string;
  path: string;
  json: any;
}

async function settingsFiles(ctx: Ctx): Promise<SettingsSource[]> {
  const candidates: { scope: Scope; label: string; path: string }[] = [
    { scope: 'managed', label: SCOPE_LABEL.managed, path: join(MANAGED_DIR, 'managed-settings.json') },
    { scope: 'user', label: SCOPE_LABEL.user, path: join(ctx.claudeDir, 'settings.json') },
    { scope: 'project', label: SCOPE_LABEL.project, path: join(ctx.root, '.claude', 'settings.json') },
    { scope: 'local', label: SCOPE_LABEL.local, path: join(ctx.root, '.claude', 'settings.local.json') },
  ];
  for (const f of await readdir(join(MANAGED_DIR, 'managed-settings.d')).catch(() => [] as string[])) {
    if (f.endsWith('.json')) candidates.splice(1, 0, { scope: 'managed', label: SCOPE_LABEL.managed, path: join(MANAGED_DIR, 'managed-settings.d', f) });
  }
  const out: SettingsSource[] = [];
  for (const c of candidates) {
    const text = await read(c.path);
    if (text == null) continue;
    try {
      out.push({ ...c, json: JSON.parse(text) });
    } catch {
      ctx.notes.push(`${display(c.path, ctx.root)} is not valid JSON; Claude Code ignores invalid settings files in print mode.`);
    }
  }
  return out;
}

function hookArtifacts(ctx: Ctx, hooks: any, src: { scope: Scope; scopeLabel: string; path: string; idPrefix: string; definedIn: string }) {
  if (!hooks || typeof hooks !== 'object') return;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups as any[]) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const command = typeof h.command === 'string' ? h.command : typeof h.url === 'string' ? h.url : typeof h.prompt === 'string' ? h.prompt : undefined;
        const matcher = typeof g.matcher === 'string' && g.matcher ? g.matcher : undefined;
        add(ctx, {
          id: `${src.idPrefix}:hook:${event}:${matcher ?? '*'}:${shortHash(String(command ?? JSON.stringify(h)))}`,
          category: 'interventions',
          kind: 'hook',
          name: `${event}${matcher ? ` · ${matcher}` : ''}`,
          description: command ? (command.length > 140 ? `${command.slice(0, 140)}…` : command) : undefined,
          scope: src.scope,
          scopeLabel: src.scopeLabel,
          path: src.path,
          basis: 'declared',
          facts: [
            { label: 'Event', value: event },
            { label: 'Matcher', value: matcher ?? 'every occurrence' },
            { label: 'Type', value: String(h.type ?? 'command') },
            ...(h.timeout ? [{ label: 'Timeout', value: `${h.timeout}s` }] : []),
            { label: 'Defined in', value: src.definedIn },
          ],
          hook: { event, matcher, type: String(h.type ?? 'command'), command, timeout: typeof h.timeout === 'number' ? h.timeout : undefined },
        });
      }
    }
  }
}

function settingsArtifact(ctx: Ctx, s: SettingsSource) {
  const p = s.json.permissions ?? {};
  const facts: Artifact['facts'] = [];
  for (const k of ['allow', 'ask', 'deny'] as const) if (Array.isArray(p[k]) && p[k].length) facts.push({ label: `${k[0].toUpperCase()}${k.slice(1)} rules`, value: String(p[k].length) });
  if (p.defaultMode) facts.push({ label: 'Default mode', value: String(p.defaultMode) });
  if (Array.isArray(p.additionalDirectories) && p.additionalDirectories.length) facts.push({ label: 'Extra directories', value: p.additionalDirectories.map(String).join(', ') });
  if (s.json.env && typeof s.json.env === 'object') facts.push({ label: 'Environment variables', value: Object.keys(s.json.env).join(', ') });
  if (s.json.hooks) facts.push({ label: 'Hooks', value: String(Object.values(s.json.hooks).flat().length) + ' group(s)' });
  if (s.json.enabledPlugins) facts.push({ label: 'Plugins', value: Object.entries(s.json.enabledPlugins).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none enabled' });
  if (s.json.model) facts.push({ label: 'Model', value: String(s.json.model) });
  add(ctx, {
    id: `${s.scope}:settings:${tildify(s.path)}`,
    category: 'constraints',
    kind: 'settings',
    name: `${s.scope === 'local' ? 'Local' : s.scope === 'project' ? 'Project' : s.scope === 'user' ? 'User' : 'Managed'} settings & permissions`,
    description: 'Permission rules, hooks, environment and other settings.',
    scope: s.scope,
    scopeLabel: s.label,
    path: s.path,
    basis: 'declared',
    facts,
    loadNote: 'Merged with the other settings files: managed > local > project > user; permission lists from all files are combined.',
  });
}

async function plugins(ctx: Ctx, settings: SettingsSource[]) {
  const installedFile = join(ctx.claudeDir, 'plugins', 'installed_plugins.json');
  const installed = JSON.parse((await read(installedFile)) ?? '{}')?.plugins ?? {};
  // enabledPlugins merges key by key; the most specific file wins.
  const enabled = new Map<string, boolean>();
  for (const s of [...settings].reverse()) for (const [k, v] of Object.entries(s.json.enabledPlugins ?? {})) if (!enabled.has(k)) enabled.set(k, v === true);
  for (const [key, installs] of Object.entries(installed) as [string, any[]][]) {
    // A record counts here when it is for this project (local or project scope) or for every project (user scope);
    // one installed for another project's folder is not this project's.
    const inst = installs?.find((i) => (i?.scope === 'local' || i?.scope === 'project') && i.projectPath === ctx.root) ?? installs?.find((i) => !i?.scope || i.scope === 'user');
    if (!inst?.installPath) continue;
    const on = enabled.get(key) === true;
    const dir = inst.installPath as string;
    const manifest = JSON.parse((await read(join(dir, '.claude-plugin', 'plugin.json'))) ?? '{}');
    const name = manifest.name ?? key.split('@')[0];
    add(ctx, {
      id: `plugin:plugin:${key}`,
      category: 'capabilities',
      kind: 'plugin',
      name,
      description: manifest.description,
      scope: 'plugin',
      scopeLabel: `${SCOPE_LABEL.plugin} · ${key}`,
      path: (await isFile(join(dir, '.claude-plugin', 'plugin.json'))) ? join(dir, '.claude-plugin', 'plugin.json') : undefined,
      dir,
      basis: 'declared',
      facts: [
        { label: 'Status', value: on ? 'Enabled' : 'Installed, not enabled' },
        ...(inst.version ? [{ label: 'Version', value: String(inst.version) }] : []),
        { label: 'Installed for', value: String(inst.scope ?? 'user') },
      ],
      loadNote: on ? 'Its skills, commands, agents, hooks and MCP servers are added to every session.' : 'Not enabled, so it does not affect sessions.',
    });
    ctx.roots.add(dir);
    if (!on) continue;
    const label = `${SCOPE_LABEL.plugin} · ${name}`;
    const before = ctx.artifacts.length;
    await skillsIn(ctx, join(dir, 'skills'), 'plugin', label, undefined, `plugin-${name}`);
    await commandsIn(ctx, join(dir, 'commands'), 'plugin', label, `plugin-${name}`);
    await agentsIn(ctx, join(dir, 'agents'), 'plugin', label, `plugin-${name}`);
    for (const a of ctx.artifacts.slice(before)) a.plugin = name;
    const hooksFile = join(dir, 'hooks', 'hooks.json');
    const hooks = JSON.parse((await read(hooksFile)) ?? '{}')?.hooks;
    hookArtifacts(ctx, hooks, { scope: 'plugin', scopeLabel: label, path: hooksFile, idPrefix: `plugin-${name}`, definedIn: `${name} plugin (hooks/hooks.json)` });
    const mcp = JSON.parse((await read(join(dir, '.mcp.json'))) ?? '{}');
    mcpServers(ctx, mcp.mcpServers ?? mcp, { scope: 'plugin', scopeLabel: label, path: join(dir, '.mcp.json'), idPrefix: `plugin-${name}`, readable: true });
  }
}

function mcpServers(ctx: Ctx, servers: any, src: { scope: Scope; scopeLabel: string; path?: string; idPrefix: string; readable: boolean; disabled?: Set<string> }) {
  if (!servers || typeof servers !== 'object') return;
  for (const [name, cfg] of Object.entries(servers) as [string, any][]) {
    if (!cfg || typeof cfg !== 'object') continue;
    const transport = cfg.type ?? (cfg.command ? 'stdio' : cfg.url ? 'http' : 'unknown');
    let target = '';
    if (cfg.url) {
      try {
        target = new URL(cfg.url).host;
      } catch {
        target = 'url';
      }
    } else if (cfg.command) target = basename(String(cfg.command));
    add(ctx, {
      id: `${src.idPrefix}:mcp-server:${name}`,
      category: 'capabilities',
      kind: 'mcp-server',
      name,
      description: `${transport} MCP server${target ? ` · ${target}` : ''}`,
      scope: src.scope,
      scopeLabel: src.scopeLabel,
      path: src.path,
      readable: src.readable,
      basis: 'declared',
      facts: [
        { label: 'Transport', value: String(transport) },
        ...(target ? [{ label: cfg.url ? 'Host' : 'Command', value: target }] : []),
        ...(cfg.env ? [{ label: 'Environment variables', value: Object.keys(cfg.env).join(', ') }] : []),
        ...(src.disabled?.has(name) ? [{ label: 'Status', value: 'Disabled for this project' }] : []),
      ],
      redactedConfig: redact(cfg),
      loadNote: 'Its tools are available to Claude in this project.',
    });
  }
}

async function mcp(ctx: Ctx) {
  const projectFile = join(ctx.root, '.mcp.json');
  const claudeJson = process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : join(HOME, '.claude.json');
  const global = JSON.parse((await read(claudeJson)) ?? '{}');
  const projectEntry = global?.projects?.[ctx.root] ?? {};
  const disabled = new Set<string>(Array.isArray(projectEntry.disabledMcpjsonServers) ? projectEntry.disabledMcpjsonServers : []);
  const projectJson = JSON.parse((await read(projectFile)) ?? '{}');
  mcpServers(ctx, projectJson.mcpServers, { scope: 'project', scopeLabel: SCOPE_LABEL.project, path: projectFile, idPrefix: 'project', readable: true, disabled });
  // ~/.claude.json also holds account and history data, so its source is never shown; only redacted server entries.
  mcpServers(ctx, projectEntry.mcpServers, { scope: 'local', scopeLabel: `${SCOPE_LABEL.local} · stored in ~/.claude.json`, path: claudeJson, idPrefix: 'local', readable: false });
  mcpServers(ctx, global?.mcpServers, { scope: 'user', scopeLabel: `${SCOPE_LABEL.user} · stored in ~/.claude.json`, path: claudeJson, idPrefix: 'user', readable: false });
  const managedMcp = JSON.parse((await read(join(MANAGED_DIR, 'managed-mcp.json'))) ?? '{}');
  mcpServers(ctx, managedMcp.mcpServers, { scope: 'managed', scopeLabel: SCOPE_LABEL.managed, path: join(MANAGED_DIR, 'managed-mcp.json'), idPrefix: 'managed', readable: true });
  ctx.notes.push('MCP servers from claude.ai connectors are not stored in files; read the effective configuration to see them.');
}

/** Verification infrastructure, inferred from common file conventions. */
async function verification(ctx: Ctx) {
  const r = ctx.root;
  const conv = (id: string, name: string, path: string, description: string, facts: Artifact['facts'] = []) =>
    add(ctx, { id: `project:verification:${id}`, category: 'verification', kind: 'verification', name, description, scope: 'project', scopeLabel: SCOPE_LABEL.project, path, basis: 'convention', facts });
  const pkg = JSON.parse((await read(join(r, 'package.json'))) ?? 'null');
  if (pkg?.scripts) {
    const scripts = Object.entries(pkg.scripts as Record<string, string>).filter(([k]) => /test|spec|lint|typecheck|type-check|check|e2e|verify/i.test(k));
    if (scripts.length) conv('npm-scripts', 'package.json scripts', join(r, 'package.json'), 'npm scripts that look like verification steps', scripts.map(([k, v]) => ({ label: k, value: String(v) })));
  }
  if ((await isFile(join(r, '.rspec'))) || (await isFile(join(r, 'spec', 'spec_helper.rb'))) || (await isFile(join(r, 'spec', 'rails_helper.rb')))) conv('rspec', 'RSpec', (await isFile(join(r, '.rspec'))) ? join(r, '.rspec') : join(r, 'spec', 'spec_helper.rb'), 'Ruby specs under spec/');
  for (const f of ['vitest.config.ts', 'vitest.config.js', 'jest.config.js', 'jest.config.ts', 'playwright.config.ts', 'cypress.config.ts', 'pytest.ini', 'tox.ini', 'phpunit.xml', '.golangci.yml']) {
    if (await isFile(join(r, f))) conv(f, f, join(r, f), 'Test or check configuration');
  }
  if (await isFile(join(r, 'go.mod'))) conv('go', 'go test', join(r, 'go.mod'), 'Go module (tests run with go test)');
  const makefile = await read(join(r, 'Makefile'));
  if (makefile && /^(test|check|lint)\s*:/m.test(makefile)) conv('make', 'Makefile targets', join(r, 'Makefile'), 'Make targets for test/check/lint');
  // Only CI workflows that visibly run tests or checks count as verification (deploy pipelines do not).
  const RUNS_CHECKS = /\b(rspec|jest|vitest|pytest|go test|cargo test|npm (run )?test|yarn test|pnpm test|rake (test|spec)|rubocop|eslint|tsc\b|lint|playwright|cypress)/i;
  for (const f of (await readdir(join(r, '.github', 'workflows')).catch(() => [] as string[])).filter((n) => /\.ya?ml$/.test(n))) {
    const p = join(r, '.github', 'workflows', f);
    const body = (await read(p)) ?? '';
    const check = RUNS_CHECKS.exec(body)?.[0];
    if (!check) continue;
    const name = /^name:\s*(.+)$/m.exec(body)?.[1]?.replace(/["']/g, '').trim();
    conv(`ci:${f}`, `CI · ${name ?? f}`, p, `GitHub Actions workflow ${f}`, [{ label: 'Runs', value: check }]);
  }
}

/** Product intent and specifications, inferred from common names. */
async function intent(ctx: Ctx) {
  const r = ctx.root;
  const add1 = (p: string, name: string) =>
    add(ctx, { id: `project:spec:${relative(r, p)}`, category: 'intent', kind: 'spec', name, description: undefined, scope: 'project', scopeLabel: SCOPE_LABEL.project, path: p, basis: 'convention', facts: [] });
  if (await isFile(join(r, 'README.md'))) add1(join(r, 'README.md'), 'README.md');
  for (const d of ['specs', 'specifications', 'docs/specs', 'docs/specifications', 'requirements', 'prd', 'docs/prd', 'docs/adr', 'adr']) {
    const dir = join(r, d);
    if (!(await isDir(dir))) continue;
    for (const f of (await listMarkdown(dir, 2)).slice(0, 40)) add1(f, relative(r, f));
  }
  for (const d of ['', 'docs']) {
    for (const f of (await readdir(join(r, d)).catch(() => [] as string[])).filter((n) => /\.md$/i.test(n) && /(spec|prd|requirement|design|plan)/i.test(n))) add1(join(r, d, f), join(d, f));
  }
}

async function gitInfo(root: string): Promise<Inventory['git']> {
  const dotGit = join(root, '.git');
  if (!(await exists(dotGit))) return null;
  const linked = (await isFile(dotGit)) ? /gitdir:\s*(.+)/.exec((await read(dotGit)) ?? '')?.[1]?.trim() : undefined;
  const commonDir = linked ? resolve(linked, '..', '..') : dotGit; // <main>/.git/worktrees/<name> → <main>/.git
  const worktreesDir = join(commonDir, 'worktrees');
  const linkedWorktrees: string[] = [];
  for (const w of await readdir(worktreesDir).catch(() => [] as string[])) {
    const gitdir = ((await read(join(worktreesDir, w, 'gitdir'))) ?? '').trim();
    if (gitdir) linkedWorktrees.push(dirname(gitdir));
  }
  return { isLinkedWorktree: !!linked, mainWorktree: linked ? dirname(commonDir) : root, linkedWorktrees };
}

export async function discover(projectRoot: string): Promise<Inventory> {
  const ctx: Ctx = { root: projectRoot, artifacts: [], notes: [], roots: new Set([projectRoot]), claudeDir: claudeConfigDir() };
  ctx.roots.add(ctx.claudeDir);
  await instructions(ctx);
  await nested(ctx);
  await imports(ctx);
  await rules(ctx);
  await skillsIn(ctx, join(projectRoot, '.claude', 'skills'), 'project', SCOPE_LABEL.project);
  await skillsIn(ctx, join(ctx.claudeDir, 'skills'), 'user', SCOPE_LABEL.user);
  await skillsIn(ctx, join(MANAGED_DIR, '.claude', 'skills'), 'managed', SCOPE_LABEL.managed);
  await commandsIn(ctx, join(projectRoot, '.claude', 'commands'), 'project', SCOPE_LABEL.project);
  await commandsIn(ctx, join(ctx.claudeDir, 'commands'), 'user', SCOPE_LABEL.user);
  await agentsIn(ctx, join(projectRoot, '.claude', 'agents'), 'project', SCOPE_LABEL.project);
  await agentsIn(ctx, join(ctx.claudeDir, 'agents'), 'user', SCOPE_LABEL.user);
  const settings = await settingsFiles(ctx);
  for (const s of settings) {
    settingsArtifact(ctx, s);
    hookArtifacts(ctx, s.json.hooks, { scope: s.scope, scopeLabel: s.label, path: s.path, idPrefix: s.scope, definedIn: display(s.path, projectRoot) });
  }
  // Hooks declared in skill or agent frontmatter are part of those artifacts; they are noted on them.
  await plugins(ctx, settings);
  await mcp(ctx);
  await verification(ctx);
  await intent(ctx);
  if (await exists(MANAGED_DIR)) ctx.roots.add(MANAGED_DIR);
  else ctx.notes.push('No managed (organization) configuration was found on this Mac.');
  ctx.notes.push('Settings provided by MDM profiles, server-managed policy or command-line flags are not visible in files.');
  const git = await gitInfo(projectRoot);
  if (git?.isLinkedWorktree) ctx.notes.push(`This project is a linked git worktree of ${tildify(git.mainWorktree!)}. Untracked local files (CLAUDE.local.md, .claude/settings.local.json) belong to each checkout and are not shared.`);
  return { generatedAt: new Date().toISOString(), projectRoot, artifacts: ctx.artifacts, notes: ctx.notes, git, roots: [...ctx.roots] };
}
