import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { SESSION_ORIGINS, type CheckoutInfo, type CheckoutStatus, type SessionKind, type SessionListItem, type SessionOrigin } from '../shared/api';
import { listTranscripts, SESSION_ID_RE, summarize } from './claude/transcripts';
import { badRequest, HttpError, notFound, parseBody as body } from './errors';
import { AttachmentsInput, checkAttachments } from './attachments';

const NEW_SESSION = 'New session'; // the client shows the live title instead as soon as there is one (src/lib/format.ts)
import { readProjectFile } from './files';
import { detectLinear, type LinearLinks } from './linear';
import { checkoutListed, checkoutName, defaultBase, gitDiff, gitStatus, projectCheckouts, worktreeSupport } from './git';
import type { ImproveStore } from './improve';
import type { SessionManager } from './sessions';
import { kindOf, sessionKinds, titleFromTicket } from './sessionKinds';
import { projectSkills } from './skills';
import { Preferences, type Project, type Store } from './store';
import type { TicketStore } from './tickets';
import type { WorkStore } from './work';
import type { ReviewStore } from './prReviews';
import type { UsageStore } from './usage';
import type { ViewedSessions } from './viewedSessions';
import { NOT_REVIEWED, reviewBranch, reviewFacts, reviewRefusal } from './review';
import { newWorktreeCheckout, sessionWorktreeName } from './worktrees';

export interface ApiDeps {
  store: Store;
  manager: SessionManager;
  improve: ImproveStore;
  work: WorkStore;
  tickets: TicketStore;
  reviews: ReviewStore;
  viewed: ViewedSessions;
  usage: UsageStore;
  claudeVersion: string | null;
  claudeAuth: { loggedIn: boolean; method?: string } | null;
}

/** ?startedIn=review: the screen whose sessions a list asks for; absent, every session. */
function originParam(q: unknown): SessionOrigin | null {
  if (q === undefined) return null;
  if (!(SESSION_ORIGINS as readonly unknown[]).includes(q)) throw badRequest(`startedIn must be one of ${SESSION_ORIGINS.join(', ')}`);
  return q as SessionOrigin;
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

/**
 * The checkout a request is about: the session's own when one is named (a worktree session's
 * changes are in its worktree, not the project's folder). Git runs and files are read only in a
 * folder `git worktree list` names for the project.
 */
export async function requestCheckout(manager: SessionManager, project: Project, session: unknown): Promise<CheckoutInfo> {
  if (session === undefined || session === '') return { kind: 'main', path: project.path, exists: true };
  const path = await manager.checkoutOf(project, String(session));
  if (path === project.path) return { kind: 'main', path, exists: true };
  const exists = await checkoutListed(project.path, path);
  return { kind: 'worktree', path, name: checkoutName(path), exists, ...(!exists && (await manager.transcriptOf(project, String(session))) ? { removed: true } : {}) };
}

export function createApi({ store, manager, improve, work, tickets, reviews, viewed, usage, claudeVersion, claudeAuth }: ApiDeps): Router {
  const api = Router();
  const existingCheckout = async (project: Project, session: unknown) => {
    const c = await requestCheckout(manager, project, session);
    if (!c.exists) throw notFound(c.removed ? 'This session’s worktree was removed.' : 'This session’s worktree does not exist yet. Claude Code creates it with the first message.');
    return c.path;
  };

  api.get('/bootstrap', (_req, res) => {
    res.json({ projects: store.listProjects(), preferences: store.getPreferences(), claudeVersion, claudeAuth, platform: process.platform });
  });

  /** Linear workspace and team keys found in recent sessions (local files only; Linear is never contacted). */
  let linearDetected: Promise<LinearLinks | null> | null = null;
  api.get('/linear', async (req, res) => {
    if (!linearDetected || req.query.refresh) linearDetected = detectLinear(store.listProjects().map((p) => p.path));
    res.json({ detected: await linearDetected });
  });

  /** The tokens Vactory's runs used in the last 7 days, and the plan limits Claude Code last reported. */
  api.get('/usage', (_req, res) => {
    res.json(usage.report());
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
   * The most recent `limit` sessions started on the screen asked for (?startedIn=review; all when absent),
   * plus every such session Vactory holds in memory (open, running or waiting for the person), so
   * paging never hides one that matters. Nothing else is listed (K7). The filter applies before
   * paging, so a page holds up to `limit` matching sessions (K3).
   *
   * Most recent by last activity; with ?order=viewed (Work › Sessions), the sessions the person opened
   * there come first, most recently opened first, and the rest follow by last activity.
   *
   * `waiting`: which of the most recent `limit` sessions, wherever they were started, need the person
   * by their recorded events and are not in memory (those have a status). The page's amber dot is
   * then the same on every tab (K2).
   *
   * A session Vactory has just started can be listed as Other for a moment: the route that starts it
   * writes its record (ticket link, work item, Improve link) right after.
   */
  api.get('/projects/:projectId/sessions', async (req, res) => {
    const project = store.getProject(req.params.projectId);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 60));
    const wanted = originParam(req.query.startedIn);
    if (req.query.order !== undefined && req.query.order !== 'viewed') throw badRequest('order can only be viewed');
    const viewedAt = req.query.order === 'viewed' ? await viewed.get(project.id) : undefined;
    const live = manager.statuses(project.id);
    const kinds = await sessionKinds(project.id, { tickets, work, improve, reviews });
    const listed = (sessionId: string) => !wanted || kindOf(kinds, sessionId).startedIn === wanted;
    // Claude Code keeps each checkout's transcripts apart: the project's folder and each worktree.
    const checkouts = await projectCheckouts(project.path);
    const checkoutRef = (cwd: string | undefined, gitBranch?: string): SessionListItem['checkout'] =>
      cwd && cwd !== project.path ? { name: checkoutName(cwd), branch: checkouts.find((c) => c.path === cwd)?.branch ?? gitBranch } : undefined;
    // A removed worktree's sessions stay listed, as long as its work is recorded.
    const folders = await manager.sessionFolders(project);
    const transcripts = await listTranscripts(folders, limit + 1, wanted ? listed : undefined, viewedAt);
    const hasMore = transcripts.length > limit;
    const recent = wanted || viewedAt ? await listTranscripts(folders, limit) : transcripts.slice(0, limit);
    const waiting = recent.map((t) => t.sessionId).filter((id) => !live.has(id) && manager.externalAttention(id) !== null);
    const list: SessionListItem[] = transcripts.slice(0, limit).map((t) => {
      const s = live.get(t.sessionId);
      live.delete(t.sessionId);
      const kind = kindOf(kinds, t.sessionId);
      return { sessionId: t.sessionId, title: titleFromTicket(kind, t.renamed) ?? t.title, lastModified: t.lastModified, gitBranch: t.gitBranch, status: s?.status ?? 'idle', attention: s ? s.attention : manager.externalAttention(t.sessionId), live: s?.live ?? false, checkout: checkoutRef(t.cwd, t.gitBranch), ...kind };
    });
    // Older sessions Vactory holds go last. Those it started whose transcript is not on disk yet are the newest
    // activity: first, or with ?order=viewed, where opening them put them, or first of those never opened.
    const fresh: SessionListItem[] = [];
    for (const [sessionId, s] of live) {
      if (!listed(sessionId)) continue;
      const transcript = s.isNew ? null : await manager.transcriptOf(project, sessionId);
      const lastModified = transcript ? await stat(transcript).then((st) => st.mtimeMs, () => Date.now()) : Date.now();
      const kind = kindOf(kinds, sessionId);
      const own = transcript ? await summarize(transcript, sessionId, s.checkout ?? project.path).then((t) => (t?.renamed ? t.title : undefined), () => undefined) : undefined;
      const item: SessionListItem = { sessionId, title: own ?? titleFromTicket(kind) ?? s.title ?? NEW_SESSION, lastModified, status: s.status, attention: s.attention, live: s.live, checkout: checkoutRef(s.checkout), ...kind };
      (s.isNew ? fresh : list).push(item);
    }
    const opened = (id: string) => viewedAt?.[id] ?? -1;
    for (const item of fresh) {
      const at = list.findIndex((x) => opened(x.sessionId) <= opened(item.sessionId));
      list.splice(at < 0 ? list.length : at, 0, item);
    }
    res.json({ sessions: list, hasMore, waiting });
  });

  /** The person opened this session in Work › Sessions: it goes first in that list (?order=viewed). */
  api.post('/projects/:projectId/sessions/:sessionId/viewed', async (req, res) => {
    const project = store.getProject(req.params.projectId);
    if (!SESSION_ID_RE.test(req.params.sessionId)) throw badRequest('Invalid session id');
    await viewed.open(project.id, req.params.sessionId);
    res.json({ ok: true });
  });

  /**
   * The kind of every session Vactory holds in memory, in every project: the sessions the page has
   * statuses for, whose finished runs it counts as unread only for Work and Other (K-D3).
   */
  api.get('/session-kinds', async (_req, res) => {
    const out: Record<string, SessionKind> = {};
    for (const project of store.listProjects()) {
      const held = manager.statuses(project.id);
      if (!held.size) continue;
      const kinds = await sessionKinds(project.id, { tickets, work, improve, reviews });
      for (const sessionId of held.keys()) out[sessionId] = kindOf(kinds, sessionId).kind;
    }
    res.json(out);
  });

  /** A new session, in a new worktree (checkout: "worktree") or in the project's own folder. */
  api.post('/projects/:projectId/sessions', async (req, res) => {
    const project = store.getProject(req.params.projectId);
    const { checkout } = body(z.object({ checkout: z.enum(['worktree', 'main']).default('main') }).strict(), req);
    if (checkout === 'main') return res.json({ sessionId: manager.create(project) });
    const wt = await newWorktreeCheckout(project.path, sessionWorktreeName(), () => false);
    const sessionId = manager.create(project, { worktree: wt.name });
    // The work in this worktree; its title is the session's, once it has one.
    await work.create(project.id, { title: '', checkout: wt }, { sessionId, role: 'work' });
    res.json({ sessionId, worktree: wt.name });
  });

  api.get('/projects/:projectId/skills', async (req, res) => {
    res.json(await projectSkills(store.getProject(req.params.projectId).path));
  });

  /**
   * The working tree of a session's checkout (?session=…), or of the project's own folder. With
   * review=1, also what Start Review needs; without a session, whether new sessions can have worktrees.
   */
  api.get('/projects/:projectId/git', async (req, res) => {
    const project = store.getProject(req.params.projectId);
    const session = req.query.session;
    const checkout = await requestCheckout(manager, project, session);
    const [git, support, base] = await Promise.all([
      checkout.exists ? gitStatus(checkout.path) : null,
      session === undefined ? worktreeSupport(project.path) : null,
      session === undefined ? defaultBase(project.path) : null,
    ]);
    const status: CheckoutStatus = git ? { ...git, checkout } : { isRepo: false, files: [], checkout };
    if (session !== undefined && req.query.review === '1' && git?.isRepo) {
      const sessionId = String(session);
      const info = kindOf(await sessionKinds(project.id, { tickets, work, improve, reviews }), sessionId);
      const { kind } = info;
      if (kind === 'check' || NOT_REVIEWED[kind]) {
        // A check opens its work's Review; refining and improving have nothing to review (K4); a check of someone else's pull request has no work (R4).
        status.review = { kind, onBase: false, blocked: reviewRefusal(info) };
      } else {
        const item = await work.bySession(project.id, sessionId);
        const r = await reviewFacts(project, checkout.path, item, git, await reviewBranch(project, manager, checkout, item, sessionId));
        status.review = { kind, branch: r.branch, baseRef: r.baseRef, aheadOfBase: r.facts?.ahead, onBase: r.facts?.onBase ?? false, blocked: r.blocked };
      }
    }
    if (support) status.worktrees = support.available ? { available: true, base: base?.branch } : support;
    res.json(status);
  });

  api.get('/projects/:projectId/git/diff', async (req, res) => {
    const path = String(req.query.path ?? '');
    if (!path) throw badRequest('path is required');
    const project = store.getProject(req.params.projectId);
    res.json(await gitDiff(await existingCheckout(project, req.query.session), path));
  });

  api.get('/projects/:projectId/file', async (req, res) => {
    const project = store.getProject(req.params.projectId);
    res.json(await readProjectFile(await existingCheckout(project, req.query.session), String(req.query.path ?? '')));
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
