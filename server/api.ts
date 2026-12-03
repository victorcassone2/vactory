import { execFile } from 'node:child_process';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { SessionListItem } from '../shared/api';
import { listTranscripts, SESSION_ID_RE } from './claude/transcripts';
import { badRequest, HttpError } from './errors';
import { readProjectFile } from './files';
import { gitDiff, gitStatus } from './git';
import { ObservationInput, type Observations } from './observations';
import type { SessionManager } from './sessions';
import { projectConfigFiles, projectSkills } from './skills';
import { Preferences, type Store } from './store';

export interface ApiDeps {
  store: Store;
  manager: SessionManager;
  observations: Observations;
  claudeVersion: string | null;
  claudeAuth: { loggedIn: boolean; method?: string } | null;
}

function body<T>(schema: z.ZodType<T>, req: Request): T {
  const r = schema.safeParse(req.body);
  if (!r.success) throw badRequest(r.error.issues[0]?.message ?? 'Invalid request');
  return r.data;
}

function sessionParam(req: Request): string {
  const id = String(req.params.sessionId);
  if (!SESSION_ID_RE.test(id)) throw badRequest('Invalid session id');
  return id;
}

/** Native macOS folder chooser. A fixed script; no user input reaches the shell. */
function chooseFolder(): Promise<string | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  const script = 'POSIX path of (choose folder with prompt "Choose a project folder for Factory")';
  return new Promise((resolve) =>
    execFile('osascript', ['-e', script], { timeout: 5 * 60_000 }, (err, stdout) => resolve(err ? null : stdout.trim().replace(/\/$/, '') || null)),
  );
}

export function createApi({ store, manager, observations, claudeVersion, claudeAuth }: ApiDeps): Router {
  const api = Router();

  api.get('/bootstrap', (_req, res) => {
    res.json({ projects: store.listProjects(), preferences: store.getPreferences(), claudeVersion, claudeAuth, platform: process.platform });
  });

  api.put('/preferences', async (req, res) => {
    res.json(await store.setPreferences(body(Preferences, req)));
  });

  // ---------------------------------------------------------------- projects

  api.post('/projects', async (req, res) => {
    const { path } = body(z.object({ path: z.string().max(4096) }), req);
    res.json(await store.addProject(path));
  });

  api.post('/projects/choose', async (_req, res) => {
    res.json({ path: await chooseFolder() });
  });

  api.delete('/projects/:projectId', async (req, res) => {
    await store.removeProject(req.params.projectId);
    res.json({ ok: true });
  });

  api.get('/projects/:projectId/sessions', async (req, res) => {
    const project = store.getProject(req.params.projectId);
    const live = manager.statuses(project.id);
    const list: SessionListItem[] = (await listTranscripts(project.path)).map((t) => {
      const s = live.get(t.sessionId);
      live.delete(t.sessionId);
      return { sessionId: t.sessionId, title: t.title, lastModified: t.lastModified, gitBranch: t.gitBranch, status: s?.status ?? 'idle', attention: s ? s.attention : manager.externalAttention(t.sessionId), live: s?.live ?? false };
    });
    // Sessions Factory started whose transcript is not on disk yet.
    for (const [sessionId, s] of live) {
      if (s.isNew) list.unshift({ sessionId, title: s.title ?? 'New session', lastModified: Date.now(), status: s.status, attention: s.attention, live: s.live });
    }
    res.json(list);
  });

  api.post('/projects/:projectId/sessions', (req, res) => {
    const project = store.getProject(req.params.projectId);
    res.json({ sessionId: manager.create(project) });
  });

  api.get('/projects/:projectId/skills', async (req, res) => {
    res.json(await projectSkills(store.getProject(req.params.projectId).path));
  });

  api.get('/projects/:projectId/config', async (req, res) => {
    res.json(await projectConfigFiles(store.getProject(req.params.projectId).path));
  });

  api.get('/projects/:projectId/git', async (req, res) => {
    res.json(await gitStatus(store.getProject(req.params.projectId).path));
  });

  api.get('/projects/:projectId/git/diff', async (req, res) => {
    const path = String(req.query.path ?? '');
    if (!path) throw badRequest('path is required');
    res.json(await gitDiff(store.getProject(req.params.projectId).path, path));
  });

  api.get('/projects/:projectId/file', async (req, res) => {
    const root = store.getProject(req.params.projectId).path;
    res.json(await readProjectFile(root, String(req.query.path ?? '')));
  });

  // ---------------------------------------------------------------- sessions

  api.post('/sessions/:sessionId/messages', async (req, res) => {
    const { text } = body(z.object({ text: z.string().max(200_000) }), req);
    await manager.send(sessionParam(req), text);
    res.json({ ok: true });
  });

  api.post('/sessions/:sessionId/decisions/:componentId', async (req, res) => {
    const input = body(
      z.object({ selected: z.array(z.string().max(200)).max(20).default([]), custom: z.string().max(20_000).optional(), decline: z.boolean().optional() }),
      req,
    );
    await manager.decide(sessionParam(req), String(req.params.componentId), input);
    res.json({ ok: true });
  });

  api.post('/sessions/:sessionId/interrupt', (req, res) => {
    manager.interrupt(sessionParam(req));
    res.json({ ok: true });
  });

  api.post('/sessions/:sessionId/mode', (req, res) => {
    const { mode } = body(z.object({ mode: z.string().max(40) }), req);
    manager.setPermissionMode(sessionParam(req), mode);
    res.json({ ok: true });
  });

  api.post('/sessions/:sessionId/stop', async (req, res) => {
    await manager.stop(sessionParam(req));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- observations

  api.get('/observations', async (req, res) => {
    res.json(await observations.list({ projectId: req.query.projectId as string | undefined, sessionId: req.query.sessionId as string | undefined }));
  });

  api.post('/observations', async (req, res) => {
    const input = body(ObservationInput, req);
    const project = store.getProject(input.projectId);
    res.json(await observations.add(input, project.path));
  });

  api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if ((err as { type?: string })?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error('[factory] unexpected error', err);
    res.status(500).json({ error: 'Unexpected error. See the Factory terminal for details.' });
  });

  return api;
}
