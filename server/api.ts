import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { SessionListItem } from '../shared/api';
import { listTranscripts, SESSION_ID_RE, transcriptPath } from './claude/transcripts';
import { badRequest, HttpError } from './errors';
import { AttachmentsInput, checkAttachments } from './attachments';

const NEW_SESSION = 'New session'; // the client shows the live title instead as soon as there is one (src/lib/format.ts)
import { readProjectFile } from './files';
import { detectLinear, type LinearLinks } from './linear';
import { gitDiff, gitStatus } from './git';
import type { ImproveStore } from './improve';
import type { SessionManager } from './sessions';
import { projectSkills } from './skills';
import { Preferences, type Store } from './store';

export interface ApiDeps {
  store: Store;
  manager: SessionManager;
  improve: ImproveStore;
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
  const script = 'POSIX path of (choose folder with prompt "Choose a project folder for Vactory")';
  return new Promise((resolve) =>
    execFile('osascript', ['-e', script], { timeout: 5 * 60_000 }, (err, stdout) => resolve(err ? null : stdout.trim().replace(/\/$/, '') || null)),
  );
}

export function createApi({ store, manager, improve, claudeVersion, claudeAuth }: ApiDeps): Router {
  const api = Router();

  api.get('/bootstrap', (_req, res) => {
    res.json({ projects: store.listProjects(), preferences: store.getPreferences(), claudeVersion, claudeAuth, platform: process.platform });
  });

  /** Linear workspace and team keys found in recent sessions (local files only; Linear is never contacted). */
  let linearDetected: Promise<LinearLinks | null> | null = null;
  api.get('/linear', async (req, res) => {
    if (!linearDetected || req.query.refresh) linearDetected = detectLinear(store.listProjects().map((p) => p.path));
    res.json({ detected: await linearDetected });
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

  /**
   * The most recent `limit` sessions, plus every session Vactory holds in memory (open, running or
   * waiting for the person), so paging never hides one that matters.
   */
  api.get('/projects/:projectId/sessions', async (req, res) => {
    const project = store.getProject(req.params.projectId);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 60));
    const live = manager.statuses(project.id);
    const transcripts = await listTranscripts(project.path, limit + 1);
    const hasMore = transcripts.length > limit;
    const list: SessionListItem[] = transcripts.slice(0, limit).map((t) => {
      const s = live.get(t.sessionId);
      live.delete(t.sessionId);
      return { sessionId: t.sessionId, title: t.title, lastModified: t.lastModified, gitBranch: t.gitBranch, status: s?.status ?? 'idle', attention: s ? s.attention : manager.externalAttention(t.sessionId), live: s?.live ?? false };
    });
    // Sessions Vactory started whose transcript is not on disk yet go first; older ones it holds go last.
    for (const [sessionId, s] of live) {
      const transcript = s.isNew ? null : await transcriptPath(project.path, sessionId);
      const lastModified = transcript ? await stat(transcript).then((st) => st.mtimeMs, () => Date.now()) : Date.now();
      const item: SessionListItem = { sessionId, title: s.title ?? NEW_SESSION, lastModified, status: s.status, attention: s.attention, live: s.live };
      if (s.isNew) list.unshift(item);
      else list.push(item);
    }
    res.json({ sessions: list, hasMore });
  });

  api.post('/projects/:projectId/sessions', (req, res) => {
    const project = store.getProject(req.params.projectId);
    res.json({ sessionId: manager.create(project) });
  });

  api.get('/projects/:projectId/skills', async (req, res) => {
    res.json(await projectSkills(store.getProject(req.params.projectId).path));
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
    const { text, attachments } = body(z.object({ text: z.string().max(200_000), attachments: AttachmentsInput }), req);
    await manager.send(sessionParam(req), text, checkAttachments(attachments));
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

  /** "Flag observation" from the Work workspace: becomes an observation in the project's Improve inbox. */
  api.post('/observations', async (req, res) => {
    const input = body(FlagInput, req);
    const project = store.getProject(input.projectId);
    const [first, ...rest] = input.note.trim().split('\n');
    res.json(
      await improve.createObservation(project.id, {
        title: first.slice(0, 300),
        description: rest.join('\n').trim() || undefined,
        source: 'factory-session',
        ref: input.ref ? { ...input.ref, sessionId: input.sessionId } : input.sessionId ? { kind: 'session', id: input.sessionId, sessionId: input.sessionId } : undefined,
        status: 'observed',
        artifacts: [],
        investigation: {},
      }),
    );
  });

  return api;
}

const FlagInput = z.object({
  projectId: z.string().max(100),
  sessionId: z.string().max(100).optional(),
  ref: z.object({ kind: z.enum(['session', 'message', 'tool', 'abnormality', 'component', 'activity']), id: z.string().max(300), label: z.string().max(300).optional() }).optional(),
  note: z.string().trim().min(1).max(10_000),
});

export function apiErrorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if ((err as { type?: string })?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if ((err as { type?: string })?.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large' });
  console.error('[factory] unexpected error', err);
  res.status(500).json({ error: 'Unexpected error. See the Vactory terminal for details.' });
}
