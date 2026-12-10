/**
 * API for the Tickets phase. Same security model as the rest of the API. Linear is contacted only
 * here, through LinearClient; sessions start through the SessionManager like any other.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { UPLOAD_TYPES } from '../shared/attachments';
import type { LatestTicketSession, TicketDetail, TicketSessionLink, TicketSkill } from '../shared/tickets';
import type { WorkItem } from '../shared/work';
import { AttachmentsInput, checkAttachments, isType } from './attachments';
import { ALLOWED_PERMISSION_MODES } from './claude/adapter';
import { followWork } from './board';
import { badRequest, parseBody as body } from './errors';
import { defaultBase, refExists } from './git';
import { LinearClient, MAX_IMAGE_BYTES } from './linearClient';
import type { SessionManager } from './sessions';
import type { Project, Store } from './store';
import type { SystemService } from './systemApi';
import { refineTicketPrompt, workTicketPrompt, type FolderBranch } from './ticketPrompts';
import type { TicketStore } from './tickets';
import { movePhase, type WorkStore } from './work';
import { newWorktreeCheckout, ticketWorktreeName } from './worktrees';

/** A Linear id or identifier (ENG-123); nothing else reaches Linear as one. */
function ticketParam(req: Request): string {
  const key = String(req.params.ticket);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(key)) throw badRequest('Invalid ticket');
  return key;
}

/** A skill or command name, as /name runs it (plugin skills are namespaced: plugin:skill). */
export const SKILL_NAME = z.string().regex(/^[\w:.-]{1,100}$/, 'Invalid skill name');

/** A status's id in Linear. */
export const STATE_ID = z.string().regex(/^[\w-]{1,64}$/, 'Invalid status');

/** "ENG". */
export const TEAM_KEY = z.string().regex(/^[A-Za-z0-9]{1,20}$/, 'Invalid team');

/** One line. Linear has its own limit, and says so. */
export const TICKET_TITLE = z.string().max(1000).transform((s) => s.replace(/\s+/g, ' ').trim()).pipe(z.string().min(1, 'Write a title'));

const UploadInput = z.object({ name: z.string().trim().min(1).max(255), mediaType: z.enum(UPLOAD_TYPES), data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Not base64') }).strict();

/** A comment, or a reply to a thread. The page chooses the id, so trying again never posts twice (I2). */
const CommentInput = z
  .object({
    id: z.uuid(),
    body: z.string().max(100_000).refine((s) => s.trim().length > 0, 'Write a comment'),
    /** The thread's first comment. */
    parentId: z.string().regex(/^[\w-]{1,64}$/, 'Invalid thread').optional(),
  })
  .strict();

/** How much of Claude's last reply the ticket page gets: more than its two lines show. */
const EXCERPT = 600;

export const WorkInput = z
  .object({
    notes: z.string().max(100_000).default(''),
    skill: SKILL_NAME.optional(),
    mode: z.enum(ALLOWED_PERMISSION_MODES).optional(),
    attachments: AttachmentsInput,
    /** How many of the attachments are images from the ticket's description (named in the message). */
    ticketImages: z.number().int().min(0).max(20).default(0),
    /** worktree: Claude Code works in a worktree of its own for this ticket; main: in the project's folder. */
    checkout: z.enum(['worktree', 'main']).default('main'),
    /** The ticket is already past In Progress (in review, QA, done): move it back there. */
    moveTicketBack: z.boolean().default(false),
  })
  .strict();

/** Skills and commands the person can start with /name in this project: their own, as System lists them. */
/**
 * The branch `name` for work in the project's folder: whether it exists there, else the base it starts
 * from. undefined where there is nothing to start a branch from (not a git repository, or no commits yet).
 */
export async function folderBranch(projectPath: string, name: string): Promise<FolderBranch | undefined> {
  const base = await defaultBase(projectPath);
  if (!base || !(await refExists(projectPath, base.ref).catch(() => false))) return undefined;
  return { name, exists: await refExists(projectPath, `refs/heads/${name}`).catch(() => false), from: base.ref };
}

export async function runnableSkills(system: SystemService, project: Project): Promise<TicketSkill[]> {
  const inv = await system.inventory(project);
  const out = new Map<string, TicketSkill>();
  for (const a of inv.artifacts) {
    if ((a.kind !== 'skill' && a.kind !== 'command') || a.invocation === 'claude' || a.provider) continue;
    const name = a.name.replace(/^\//, '');
    if (!out.has(name)) out.set(name, { name, description: a.description ?? '', scopeLabel: a.scopeLabel });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function createTicketsApi(deps: { store: Store; manager: SessionManager; linear: LinearClient; tickets: TicketStore; system: SystemService; work: WorkStore }): Router {
  const { store, manager, linear, tickets, system, work } = deps;
  const api = Router();
  const project = (req: Request) => store.getProject(String(req.params.projectId));

  async function skillFor(p: Project, name: string): Promise<string> {
    if (!(await runnableSkills(system, p)).some((s) => s.name === name)) throw badRequest(`/${name} is not one of this project’s skills`);
    return name;
  }

  // ---------------------------------------------------------------- connection

  api.get('/linear/connection', async (req, res) => {
    res.json(await linear.connection(req.query.refresh === '1'));
  });

  api.put('/linear/connection', async (req, res) => {
    const { apiKey } = body(z.object({ apiKey: z.string().max(300) }).strict(), req);
    res.json(await linear.connect(apiKey));
  });

  api.delete('/linear/connection', async (_req, res) => {
    await linear.disconnect();
    res.json({ status: 'disconnected' });
  });

  // ---------------------------------------------------------------- tickets (Linear)

  api.get('/linear/teams', async (_req, res) => {
    res.json(await linear.teams());
  });

  const teamParam = (req: Request) => {
    const key = TEAM_KEY.safeParse(req.params.key);
    if (!key.success) throw badRequest('Invalid team');
    return key.data;
  };

  /** A team's statuses, in the order of its board. */
  api.get('/linear/teams/:key/states', async (req, res) => {
    res.json(await linear.states(teamParam(req)));
  });

  /** A team's projects that are not finished. */
  api.get('/linear/teams/:key/projects', async (req, res) => {
    res.json(await linear.projects(teamParam(req)));
  });

  api.get('/tickets', async (req, res) => {
    const scope = req.query.scope === 'unassigned' ? 'unassigned' : 'mine';
    res.json(await linear.list(scope, String(req.query.q ?? '').slice(0, 200), String(req.query.team ?? '').slice(0, 50)));
  });

  // Before /tickets/:ticket, which would otherwise take "image" as a ticket.
  api.get('/tickets/image', async (req, res) => {
    res.json(await linear.image(String(req.query.url ?? '')));
  });

  api.post('/tickets/uploads', async (req, res) => {
    const { name, mediaType, data } = body(UploadInput, req);
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MAX_IMAGE_BYTES) throw badRequest(`${name} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
    if (!isType(bytes, mediaType)) throw badRequest(`${name} is not a valid ${mediaType} file`);
    res.json({ url: await linear.upload(name, mediaType, bytes) });
  });

  api.get('/tickets/:ticket', async (req, res) => {
    res.json(await linear.issue(ticketParam(req)));
  });

  /** One field at a time, each saved only on top of the version it was edited from. */
  api.patch('/tickets/:ticket', async (req, res) => {
    const input = body(z.union([z.object({ title: TICKET_TITLE, base: z.string().max(2000) }).strict(), z.object({ description: z.string().max(200_000), base: z.string().max(200_000) }).strict()]), req);
    res.json(await ('title' in input ? linear.updateTitle(ticketParam(req), input.title, input.base) : linear.updateDescription(ticketParam(req), input.description, input.base)));
  });

  api.post('/tickets/:ticket/comments', async (req, res) => {
    const { id, body: text, parentId } = body(CommentInput, req);
    res.json(await linear.addComment(ticketParam(req), { id, body: text, ...(parentId ? { parentId } : {}) }));
  });

  api.post('/tickets/:ticket/assign', async (req, res) => {
    res.json(await linear.assignToMe(ticketParam(req)));
  });

  /** The status menu: `from` is the status the page showed; a ticket moved meanwhile is left alone (B4). */
  api.post('/tickets/:ticket/state', async (req, res) => {
    const { to, from } = body(z.object({ to: STATE_ID, from: STATE_ID }).strict(), req);
    res.json(await linear.setState(ticketParam(req), to, from));
  });

  // ---------------------------------------------------------------- sessions from tickets (per project)

  /** Sessions per ticket: refining sessions, and every session of work started from a ticket (the work, follow-ups, checks, PR sessions, improving). */
  async function ticketLinks(projectId: string): Promise<TicketSessionLink[]> {
    const fromWork: TicketSessionLink[] = (await work.list(projectId)).flatMap((i) =>
      i.ticket
        ? i.sessions.map((s) => ({ sessionId: s.sessionId, ticketId: i.ticket!.id, identifier: i.ticket!.identifier, ...(i.ticket!.title ? { title: i.ticket!.title } : {}), purpose: s.role, ...(s.skill ? { skill: s.skill } : {}), createdAt: s.createdAt }))
        : [],
    );
    return [...(await tickets.sessions(projectId)), ...fromWork].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  api.get('/projects/:projectId/tickets/sessions', async (req, res) => {
    res.json(await ticketLinks(project(req).id));
  });

  /**
   * Of the ticket's sessions in this project, the one that did something last (I6), with the start of
   * Claude's last reply. Nothing is asked of Linear: `:ticket` is matched against the links. null without sessions.
   */
  api.get('/projects/:projectId/tickets/:ticket/latest-session', async (req, res) => {
    const p = project(req);
    const key = ticketParam(req);
    const own = (await ticketLinks(p.id)).filter((l) => l.ticketId === key || l.identifier === key);
    if (!own.length) return void res.json(null);
    // A session Vactory cannot find counts from when it was started.
    const at = await Promise.all(own.map(async (l) => (await manager.activity(p, l.sessionId).catch(() => null))?.at || Date.parse(l.createdAt) || 0));
    const i = at.indexOf(Math.max(...at));
    const l = own[i];
    const latest = await manager.activity(p, l.sessionId, true).catch(() => null);
    const out: LatestTicketSession = {
      sessionId: l.sessionId,
      purpose: l.purpose,
      ...(l.skill ? { skill: l.skill } : {}),
      lastActivity: new Date(Math.max(latest?.at ?? 0, at[i])).toISOString(),
      ...(latest?.reply?.trim() ? { excerpt: latest.reply.trim().slice(0, EXCERPT) } : {}),
    };
    res.json(out);
  });

  api.get('/projects/:projectId/tickets/skills', async (req, res) => {
    res.json(await runnableSkills(system, project(req)));
  });

  /** A separate session, in plan mode, for honing the ticket with one skill. */
  api.post('/projects/:projectId/tickets/:ticket/refine', async (req, res) => {
    const p = project(req);
    const { skill } = body(z.object({ skill: SKILL_NAME }).strict(), req);
    await skillFor(p, skill);
    const t = await linear.issue(ticketParam(req));
    const sessionId = await manager.startWith(p, refineTicketPrompt(t, skill), 'plan');
    res.json(await tickets.link(p.id, { sessionId, ticketId: t.id, identifier: t.identifier, title: t.title, purpose: 'refine', skill }));
  });

  /** The handoff into development: a session tied to the ticket, with the person's notes and files. */
  api.post('/projects/:projectId/tickets/:ticket/work', async (req, res) => {
    const p = project(req);
    const input = body(WorkInput, req);
    if (input.skill) await skillFor(p, input.skill);
    checkAttachments(input.attachments); // before Linear is asked anything
    const t = await linear.issue(ticketParam(req));
    const { sessionId, item, board } = await startTicketWork({ manager, work, linear }, p, t, input);
    const link: TicketSessionLink & { workItemId: string } = { sessionId, ticketId: t.id, identifier: t.identifier, title: t.title, purpose: 'work', ...(input.skill ? { skill: input.skill } : {}), createdAt: new Date().toISOString(), workItemId: item.id };
    res.json({ ...link, board });
  });

  return api;
}

/**
 * Start work on a ticket: in a worktree of its own or on its own branch in the project's folder, a session
 * with the ticket and the person's notes, the work item it belongs to, and the ticket moved to In Progress.
 * Tickets' Start work, and Monitor's on an issue linked to a ticket (with `startedIn`).
 */
export async function startTicketWork(
  { manager, work, linear }: { manager: SessionManager; work: WorkStore; linear: LinearClient },
  p: Project,
  t: TicketDetail,
  input: z.infer<typeof WorkInput>,
  startedIn?: 'monitor',
): Promise<{ sessionId: string; item: WorkItem; board: Awaited<ReturnType<typeof followWork>> }> {
  const attachments = checkAttachments(input.attachments);
  const items = await work.list(p.id);
  // More work on the same ticket continues where its open work is, found by the ticket: its title may have changed (T6).
  const open = items.filter((i) => i.phase !== 'done' && i.ticket?.id === t.id).map((i) => i.checkout);
  const openWorktree = open.find((c) => c.kind === 'worktree')?.name;
  const fresh = ticketWorktreeName(t.identifier, t.title);
  const wt =
    input.checkout === 'worktree'
      ? await newWorktreeCheckout(p.path, openWorktree ?? fresh, (name) => name === openWorktree || !items.some((i) => i.phase === 'done' && i.checkout.kind === 'worktree' && i.checkout.name === name))
      : null;
  // In the project's folder, the work goes on its own branch: the one its open item already has, else Linear's name for it.
  const branch = wt ? undefined : await folderBranch(p.path, open.find((c) => c.kind === 'main')?.branch || t.branchName || fresh);
  const sessionId = await manager.startWith(p, workTicketPrompt(t, input.notes, input.skill, Math.min(input.ticketImages, attachments.length), branch), input.mode, attachments, { worktree: wt?.name });
  const ticket = { id: t.id, identifier: t.identifier, title: t.title, url: t.url, ...(t.branchName ? { branchName: t.branchName } : {}) };
  // One open item per worktree; in the project's folder, one open item per ticket.
  const item = await work.findOrCreate(
    p.id,
    (i) => i.phase !== 'done' && (wt ? i.checkout.kind === 'worktree' && i.checkout.path === wt.path : i.checkout.kind === 'main' && i.ticket?.id === t.id),
    { title: t.title, ticket, checkout: wt ?? { kind: 'main' } },
    { sessionId, role: 'work', ...(input.skill ? { skill: input.skill } : {}), ...(startedIn ? { startedIn } : {}) },
  );
  // Working on it again ends a wait for someone's confirmation.
  if (item.waiting) await work.update(p.id, item.id, (i) => movePhase(i, 'work', 'you', 'Work started again'));
  const board = await followWork(linear, t, 'working', { back: input.moveTicketBack });
  return { sessionId, item, board };
}
