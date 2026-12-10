/**
 * API for the System and Improve workspaces. Same security model as the rest
 * of the API (mounted behind the host/origin/token guards). File access is
 * limited to discovered production artifacts and the files they reference.
 */
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { SessionOrigin } from '../shared/api';
import type { Attachment } from '../shared/attachments';
import type { Item } from '../shared/session';
import { AttachmentsInput, checkAttachments } from './attachments';
import type { ClaudeCodeAdapter } from './claude/adapter';
import { badRequest, forbidden, notFound, parseBody as body } from './errors';
import { gitSnapshot } from './git';
import { ExperimentCreate, ExperimentPatch, ImproveStore, ObservationCreate, ObservationPatch, type Observation } from './improve';
import type { SessionManager } from './sessions';
import type { Project, Store } from './store';
import { artifactDetail, supportingFileAllowed } from './system/detail';
import { discover, type Inventory } from './system/discovery';
import { captureEffective, type EffectiveConfig } from './system/effective';
import { improveArtifactPrompt, investigateArtifactPrompt, investigateObservationPrompt } from './system/prompts';

export class SystemService {
  private inventories = new Map<string, { at: number; inv: Inventory }>();
  readonly effective = new Map<string, EffectiveConfig>();

  async inventory(project: Project, refresh = false): Promise<Inventory> {
    const hit = this.inventories.get(project.id);
    if (hit && !refresh && Date.now() - hit.at < 30_000) return hit.inv;
    const inv = await discover(project.path);
    this.inventories.set(project.id, { at: Date.now(), inv });
    return inv;
  }

  async artifact(project: Project, id: string) {
    const inv = await this.inventory(project);
    const a = inv.artifacts.find((x) => x.id === id) ?? (await this.inventory(project, true)).artifacts.find((x) => x.id === id);
    if (!a) throw notFound('This artifact was not found in the current configuration');
    return { inv: (await this.inventory(project)), a };
  }
}

const MAX_FILE = 512 * 1024;

/** Where in the process review comments on a pull request are detected (one of PROCESS_POINTS). */
export const CODE_REVIEW = 'Code review';
/** Where Monitor's issues are detected (PROCESS_POINTS). */
export const STAGING = 'Staging';
export const PRODUCTION = 'Production';

/**
 * Investigate with Claude: a plan-mode session with the observation, its artifacts, an excerpt of the
 * session where it was flagged, and (for a finding from Review, or review comments on a pull request)
 * the work it was found in. One path for Improve's button, "Improve the system" on a finding in Review,
 * and "Learn from these" in PRs.
 */
export type Investigator = (p: Project, o: Observation, startedIn: SessionOrigin, attachments?: Attachment[]) => Promise<string>;

export function makeInvestigator(deps: { manager: SessionManager; improve: ImproveStore; system: SystemService; workContext: (p: Project, o: Observation) => Promise<string | null> }): Investigator {
  const { manager, improve, system } = deps;
  /** A short excerpt of where an observation was flagged, for the investigation prompt. */
  async function sessionContext(p: Project, o: Observation): Promise<string | null> {
    const sid = o.ref?.sessionId;
    if (!sid) return null;
    try {
      const entry = await manager.load(p, sid);
      const s = entry.state;
      const lines = [`Session: ${s.title ?? sid} (Claude Code session id ${sid}; its transcript can be resumed with claude --resume ${sid})`];
      const ref = o.ref!;
      const item = s.items.find((i) => i.id === ref.id) as Item | undefined;
      if (item?.kind === 'user' || item?.kind === 'text') lines.push(`Flagged ${item.kind === 'user' ? 'message from me' : 'message from Claude'}: ${item.text.slice(0, 1500)}`);
      if (item?.kind === 'tool') lines.push(`Flagged tool call: ${item.name} ${JSON.stringify(item.input).slice(0, 600)}\nResult (${item.status}): ${(item.result ?? '').slice(0, 1200)}`);
      const comp = s.components[ref.id];
      if (comp) lines.push(`Flagged ${comp.type}: ${JSON.stringify(comp.payload).slice(0, 1500)}`);
      return lines.join('\n');
    } catch {
      return `Session id: ${sid} (could not be read)`;
    }
  }


  return async (p, o, startedIn, attachments = []) => {
    const inv = await system.inventory(p);
    const artifacts = inv.artifacts.filter((a) => o.artifacts.includes(a.id));
    // Raised on a pull request (Learn, in PRs), once deployed (Learn, in Monitor) or found in Review: the same work context, asked about differently.
    const stage = o.detectedIn === CODE_REVIEW ? 'pull-request' : o.detectedIn === STAGING || o.detectedIn === PRODUCTION ? 'deployed' : 'review';
    const prompt = investigateObservationPrompt(o, artifacts, await sessionContext(p, o), await deps.workContext(p, o).catch(() => null), stage, attachments.map((a) => a.name));
    // Files go into the first message only, as content blocks: Vactory keeps no copy.
    const sessionId = await manager.startWith(p, prompt, 'plan', attachments);
    await improve.linkSession(p.id, { sessionId, purpose: 'investigate-observation', artifactIds: o.artifacts, observationId: o.id, startedIn });
    if (o.status === 'observed') await improve.updateObservation(p.id, o.id, { status: 'investigating' });
    return sessionId;
  };
}

export function createSystemApi(deps: { store: Store; manager: SessionManager; improve: ImproveStore; adapter: ClaudeCodeAdapter; system: SystemService; investigate: Investigator }): Router {
  const { store, manager, improve, system } = deps;
  const api = Router();
  const project = (req: Request) => store.getProject(String(req.params.projectId));

  // ---------------------------------------------------------------- System

  api.get('/projects/:projectId/system', async (req, res) => {
    const p = project(req);
    const inv = await system.inventory(p, req.query.refresh === '1');
    const { roots: _roots, ...rest } = inv;
    res.json({ inventory: rest, effective: system.effective.get(p.id) ?? null, liveSession: manager.liveProcess(p.id)?.sessionId ?? null });
  });

  api.post('/projects/:projectId/system/effective', async (req, res) => {
    const p = project(req);
    const { allowProbe } = body(z.object({ allowProbe: z.boolean().default(false) }), req);
    const eff = await captureEffective({ adapter: deps.adapter, manager, projectId: p.id, cwd: p.path, allowProbe });
    if (!eff) return res.json({ effective: null, needsProbe: true });
    system.effective.set(p.id, eff);
    res.json({ effective: eff });
  });

  api.get('/projects/:projectId/system/artifacts/:artifactId', async (req, res) => {
    const p = project(req);
    const { inv, a } = await system.artifact(p, String(req.params.artifactId));
    const detail = await artifactDetail(a, inv, { states: manager.projectStates(p.id), effective: system.effective.get(p.id) ?? null });
    const data = await improve.get(p.id);
    res.json({
      ...detail,
      observations: data.observations.filter((o) => o.artifacts.includes(a.id)),
      experiments: data.experiments.filter((e) => e.artifacts.includes(a.id)),
      sessions: data.sessions.filter((s) => s.artifactIds.includes(a.id)),
    });
  });

  api.get('/projects/:projectId/system/artifacts/:artifactId/file', async (req, res) => {
    const p = project(req);
    const { inv, a } = await system.artifact(p, String(req.params.artifactId));
    const path = String(req.query.path ?? '');
    const detail = await artifactDetail(a, inv, { states: [], effective: null });
    if (!path || !supportingFileAllowed(detail, path)) throw forbidden('Only files that belong to or are referenced by this artifact can be shown');
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) throw notFound('File not found');
    const buf = await readFile(path);
    const binary = buf.subarray(0, 8192).includes(0);
    res.json({ path, size: st.size, binary, truncated: st.size > MAX_FILE, content: binary ? '' : buf.subarray(0, MAX_FILE).toString('utf8') });
  });

  /** Opens the artifact's file in the default text editor (macOS `open -t`), never executing it. */
  api.post('/projects/:projectId/system/artifacts/:artifactId/open', async (req, res) => {
    const p = project(req);
    const { a } = await system.artifact(p, String(req.params.artifactId));
    if (process.platform !== 'darwin') throw badRequest('Opening in an editor is only supported on macOS');
    if (!a.path || !a.readable || !(await stat(a.path).then((s) => s.isFile(), () => false))) throw badRequest('This artifact has no file that can be opened');
    await new Promise<void>((resolve, reject) => execFile('open', ['-t', a.path!], { timeout: 10_000 }, (err) => (err ? reject(badRequest('Could not open the file')) : resolve())));
    res.json({ ok: true });
  });

  api.post('/projects/:projectId/system/artifacts/:artifactId/session', async (req, res) => {
    const p = project(req);
    const { intent } = body(z.object({ intent: z.enum(['investigate', 'improve']) }), req);
    const { inv, a } = await system.artifact(p, String(req.params.artifactId));
    const data = await improve.get(p.id);
    const observations = data.observations.filter((o) => o.artifacts.includes(a.id));
    const experiments = data.experiments.filter((e) => e.artifacts.includes(a.id));
    const prompt =
      intent === 'investigate'
        ? investigateArtifactPrompt(a, await artifactDetail(a, inv, { states: [], effective: null }), observations)
        : improveArtifactPrompt(a, observations, experiments);
    const sessionId = await manager.startWith(p, prompt, 'plan');
    await improve.linkSession(p.id, { sessionId, purpose: intent === 'investigate' ? 'investigate-artifact' : 'improve-artifact', artifactIds: [a.id] });
    res.json({ sessionId });
  });

  // ---------------------------------------------------------------- Improve

  api.get('/projects/:projectId/improve', async (req, res) => {
    res.json(await improve.get(project(req).id));
  });

  api.post('/projects/:projectId/improve/observations', async (req, res) => {
    res.json(await improve.createObservation(project(req).id, body(ObservationCreate, req)));
  });

  api.patch('/projects/:projectId/improve/observations/:observationId', async (req, res) => {
    res.json(await improve.updateObservation(project(req).id, String(req.params.observationId), body(ObservationPatch, req)));
  });

  /** Investigate with Claude, optionally with files (logs, exports, screenshots) for its first message. */
  api.post('/projects/:projectId/improve/observations/:observationId/investigate', async (req, res) => {
    const p = project(req);
    const { attachments } = body(z.object({ attachments: AttachmentsInput }).strict(), req);
    const o = await improve.observation(p.id, String(req.params.observationId));
    res.json({ sessionId: await deps.investigate(p, o, 'improve', checkAttachments(attachments)) });
  });

  api.post('/projects/:projectId/improve/experiments', async (req, res) => {
    res.json(await improve.createExperiment(project(req).id, body(ExperimentCreate, req)));
  });

  api.patch('/projects/:projectId/improve/experiments/:experimentId', async (req, res) => {
    res.json(await improve.updateExperiment(project(req).id, String(req.params.experimentId), body(ExperimentPatch, req)));
  });

  /** Records what git says about the experiment's affected files, as evidence of what actually changed. */
  api.post('/projects/:projectId/improve/experiments/:experimentId/git', async (req, res) => {
    const p = project(req);
    const e = await improve.experiment(p.id, String(req.params.experimentId));
    const inv = await system.inventory(p, true);
    const paths = [...new Set(inv.artifacts.filter((a) => e.artifacts.includes(a.id) && a.path && a.readable).map((a) => a.path!))];
    if (!paths.length) throw badRequest('Link the experiment to production artifacts with files first');
    const snap = await gitSnapshot(p.path, paths, e.createdAt);
    res.json(await improve.updateExperiment(p.id, e.id, { git: { capturedAt: new Date().toISOString(), paths, ...snap } }));
  });

  return api;
}
