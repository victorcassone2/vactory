/**
 * Vactory's continuous-improvement records: observations, the investigation
 * notes on them, and lightweight improvement experiments.
 *
 * Stored per project in FACTORY_HOME/improve/<projectId>.json, separately from
 * the production system itself (nothing is written into the project).
 * Every field is something the person wrote or a link to evidence; Vactory
 * never fills in causes, results or learnings on its own.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { SessionOrigin } from '../shared/api';
import { notFound } from './errors';

const text = (max = 20_000) => z.string().max(max);

export const OBSERVATION_STATUSES = ['observed', 'investigating', 'experimenting', 'evaluated', 'closed'] as const;
export const OBSERVATION_SOURCES = [
  'factory-session',
  'human-correction',
  'agent-assumption',
  'spec-ambiguity',
  'verification-failure',
  'code-review',
  'qa',
  'production',
  'manual-intervention',
  'tooling',
  'delay-rework',
  'other',
] as const;

const Ref = z.object({
  sessionId: z.string().max(100).optional(),
  kind: z.enum(['session', 'message', 'tool', 'abnormality', 'component', 'activity']),
  id: z.string().max(300),
  label: text(300).optional(),
});

/** Optional investigation notes, filled in as understanding grows. */
export const Investigation = z
  .object({
    actual: text().optional(), // what happened
    expected: text().optional(), // what should have happened (target condition)
    cause: text().optional(), // potential cause — a hypothesis
    originatedIn: text(500).optional(), // where it may have originated — a hypothesis
    experiment: text().optional(), // proposed experiment
    evaluation: text().optional(), // how we will know it helped
    result: text().optional(), // what happened after the change
    learning: text().optional(),
  })
  .strict();

const ObservationFields = {
  title: z.string().trim().min(1).max(300),
  description: text().optional(),
  source: z.enum(OBSERVATION_SOURCES),
  ref: Ref.optional(),
  evidence: text().optional(),
  detectedIn: text(200).optional(), // where in the process it was detected
  status: z.enum(OBSERVATION_STATUSES),
  closedReason: text(2000).optional(),
  artifacts: z.array(z.string().max(500)).max(100),
  investigation: Investigation,
  /** The work item in Review where it was found. */
  workItem: z.object({ id: z.string().max(40), title: text(300) }).strict().optional(),
};

export const ObservationCreate = z
  .object({
    ...ObservationFields,
    source: ObservationFields.source.default('other'),
    status: ObservationFields.status.default('observed'),
    artifacts: ObservationFields.artifacts.default([]),
    investigation: Investigation.default({}),
  })
  .strict();
export const ObservationPatch = z.object(ObservationFields).partial().strict();

export interface Observation extends z.infer<typeof ObservationPatch> {
  id: string;
  projectId: string;
  createdAt: string;
  updatedAt: string;
  title: string;
  source: (typeof OBSERVATION_SOURCES)[number];
  status: (typeof OBSERVATION_STATUSES)[number];
  artifacts: string[];
  investigation: z.infer<typeof Investigation>;
  sessions: string[];
}

const ExperimentFields = {
  observationId: z.string().max(100),
  change: z.string().trim().min(1).max(5000), // what was (or will be) changed
  rationale: text().optional(), // why
  artifacts: z.array(z.string().max(500)).max(100),
  expected: text().optional(), // expected improvement
  evaluationMethod: text().optional(),
  result: text().optional(), // observed result — entered by the person
  decision: z.enum(['retain', 'adjust', 'revert']).nullable().optional(),
};
export const ExperimentCreate = z.object({ ...ExperimentFields, artifacts: ExperimentFields.artifacts.default([]) }).strict();
export const ExperimentPatch = z.object(ExperimentFields).omit({ observationId: true }).partial().strict();

export interface GitSnapshot {
  capturedAt: string;
  paths: string[];
  stat: string;
  patch: string;
  truncated: boolean;
  commits: { sha: string; date: string; subject: string }[];
  untracked: string[]; // affected files that git does not track
}

export interface Experiment extends z.infer<typeof ExperimentPatch> {
  id: string;
  observationId: string;
  createdAt: string;
  updatedAt: string;
  change: string;
  artifacts: string[];
  git?: GitSnapshot;
}

export interface SessionLink {
  sessionId: string;
  /** reflect-work: the person's improvement skills, run on a finished piece of work's sessions. */
  purpose: 'investigate-artifact' | 'improve-artifact' | 'investigate-observation' | 'reflect-work';
  artifactIds: string[];
  observationId?: string;
  workItemId?: string;
  /** The screen it was started on: an observation is investigated from Improve, from a finding in Review, or from comments in Monitor. */
  startedIn?: SessionOrigin;
  createdAt: string;
}

interface ImproveFile {
  version: 1;
  observations: Observation[];
  experiments: Experiment[];
  sessions: SessionLink[];
  importedLegacy?: string[];
}

export class ImproveStore {
  private cache = new Map<string, ImproveFile>();
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly home: string) {}

  private file(projectId: string) {
    return join(this.home, 'improve', `${projectId}.json`);
  }

  private async load(projectId: string): Promise<ImproveFile> {
    const cached = this.cache.get(projectId);
    if (cached) return cached;
    let data: ImproveFile = { version: 1, observations: [], experiments: [], sessions: [] };
    try {
      data = { ...data, ...JSON.parse(await readFile(this.file(projectId), 'utf8')) };
    } catch {
      /* first use */
    }
    await this.importLegacy(projectId, data);
    this.cache.set(projectId, data);
    return data;
  }

  /** Flags captured before the inbox existed (observations.jsonl) become observations once. */
  private async importLegacy(projectId: string, data: ImproveFile) {
    const legacy = await readFile(join(this.home, 'observations.jsonl'), 'utf8').catch(() => '');
    const imported = new Set(data.importedLegacy ?? []);
    let changed = false;
    for (const line of legacy.split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o.projectId !== projectId || imported.has(o.id) || data.observations.some((x) => x.id === o.id)) continue;
        const [first, ...rest] = String(o.note ?? '').split('\n');
        data.observations.push({
          id: o.id,
          projectId,
          createdAt: o.timestamp,
          updatedAt: o.timestamp,
          title: first.slice(0, 300) || 'Observation',
          description: rest.join('\n').trim() || undefined,
          source: 'factory-session',
          ref: o.ref ? { ...o.ref, sessionId: o.sessionId } : o.sessionId ? { kind: 'session', id: o.sessionId, sessionId: o.sessionId } : undefined,
          status: 'observed',
          artifacts: [],
          investigation: {},
          sessions: [],
        });
        imported.add(o.id);
        changed = true;
      } catch {
        /* skip unreadable line */
      }
    }
    if (changed) {
      data.importedLegacy = [...imported];
      await this.persist(projectId, data);
    }
  }

  private persist(projectId: string, data: ImproveFile): Promise<void> {
    const prev = this.writes.get(projectId) ?? Promise.resolve();
    const next = prev.then(async () => {
      await mkdir(join(this.home, 'improve'), { recursive: true, mode: 0o700 });
      const path = this.file(projectId);
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, path);
    });
    this.writes.set(projectId, next.catch(() => {}));
    return next;
  }

  async get(projectId: string): Promise<Pick<ImproveFile, 'observations' | 'experiments' | 'sessions'>> {
    const d = await this.load(projectId);
    return {
      observations: [...d.observations].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      experiments: [...d.experiments].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      sessions: d.sessions,
    };
  }

  async createObservation(projectId: string, input: z.infer<typeof ObservationCreate>): Promise<Observation> {
    const d = await this.load(projectId);
    const now = new Date().toISOString();
    const o: Observation = { ...input, id: randomUUID(), projectId, createdAt: now, updatedAt: now, sessions: [] };
    d.observations.push(o);
    await this.persist(projectId, d);
    return o;
  }

  async updateObservation(projectId: string, id: string, patch: z.infer<typeof ObservationPatch>): Promise<Observation> {
    const d = await this.load(projectId);
    const o = d.observations.find((x) => x.id === id);
    if (!o) throw notFound('No such observation');
    Object.assign(o, patch, patch.investigation ? { investigation: { ...o.investigation, ...patch.investigation } } : {}, { updatedAt: new Date().toISOString() });
    await this.persist(projectId, d);
    return o;
  }

  async createExperiment(projectId: string, input: z.infer<typeof ExperimentCreate>): Promise<Experiment> {
    const d = await this.load(projectId);
    if (!d.observations.some((o) => o.id === input.observationId)) throw notFound('No such observation');
    const now = new Date().toISOString();
    const e: Experiment = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
    d.experiments.push(e);
    await this.persist(projectId, d);
    return e;
  }

  async updateExperiment(projectId: string, id: string, patch: z.infer<typeof ExperimentPatch> & { git?: GitSnapshot }): Promise<Experiment> {
    const d = await this.load(projectId);
    const e = d.experiments.find((x) => x.id === id);
    if (!e) throw notFound('No such experiment');
    Object.assign(e, patch, { updatedAt: new Date().toISOString() });
    await this.persist(projectId, d);
    return e;
  }

  async experiment(projectId: string, id: string): Promise<Experiment> {
    const e = (await this.load(projectId)).experiments.find((x) => x.id === id);
    if (!e) throw notFound('No such experiment');
    return e;
  }

  async observation(projectId: string, id: string): Promise<Observation> {
    const o = (await this.load(projectId)).observations.find((x) => x.id === id);
    if (!o) throw notFound('No such observation');
    return o;
  }

  async linkSession(projectId: string, link: Omit<SessionLink, 'createdAt'>): Promise<void> {
    const d = await this.load(projectId);
    d.sessions.push({ ...link, createdAt: new Date().toISOString() });
    if (link.observationId) {
      const o = d.observations.find((x) => x.id === link.observationId);
      if (o && !o.sessions.includes(link.sessionId)) o.sessions.push(link.sessionId);
    }
    await this.persist(projectId, d);
  }
}
