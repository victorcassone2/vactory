/**
 * API for creating tickets. The person creates one by clicking Create, with exactly what is in the form;
 * Claude only ever fills in the form, or leaves a draft for it (T1). Same security model as the rest of the API.
 */
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { SENTRY_ISSUE_ID_RE } from '../shared/monitor';
import { draftsIn, fromReply, type NewTicketDraft } from '../shared/newTicketDraft';
import { CREATE_SKILL, type NewTicketOptions, type TicketSource, type TicketTeam } from '../shared/tickets';
import type { WorkItem } from '../shared/work';
import { AttachmentsInput, checkAttachments } from './attachments';
import type { ClaudeCodeAdapter } from './claude/adapter';
import { runOnce } from './claude/runOnce';
import { SESSION_ID_RE } from './claude/transcripts';
import { badRequest, conflict, HttpError, notFound, parseBody as body } from './errors';
import type { ImproveStore, Observation } from './improve';
import type { LinearClient } from './linearClient';
import { folderOr } from './paths';
import type { PullRequests } from './pullRequests';
import { itemRoot } from './review';
import { clip, COMMENTS_INTRO, inert, quote, quoteComments } from './reviewPrompts';
import type { SessionManager } from './sessions';
import type { Project, Store } from './store';
import type { SystemService } from './systemApi';
import { parseTicketDraft, ticketDraftPrompt, type DraftRequest } from './ticketPrompts';
import type { TicketStore } from './tickets';
import { runnableSkills, TEAM_KEY, TICKET_TITLE } from './ticketsApi';
import type { WorkStore } from './work';

const ITEM_ID = z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid work item');
const Source: z.ZodType<TicketSource> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: z.string().regex(SESSION_ID_RE, 'Invalid session id'), reply: z.string().regex(/^[\w.:-]{1,200}$/, 'Invalid reply').optional() }).strict(),
  z.object({ kind: z.literal('finding'), workItemId: ITEM_ID, findingId: z.string().min(1).max(100) }).strict(),
  z.object({ kind: z.literal('comments'), workItemId: ITEM_ID, commentIds: z.array(z.string().min(1).max(200)).min(1).max(100) }).strict(),
  z.object({ kind: z.literal('observation'), observationId: z.string().min(1).max(100) }).strict(),
  z.object({ kind: z.literal('monitor'), source: z.literal('sentry'), ref: z.string().regex(SENTRY_ISSUE_ID_RE, 'Invalid issue'), shortId: z.string().min(1).max(100) }).strict(),
]);

const DraftInput = z
  .object({
    source: Source.optional(),
    /** In a session: the text of the message the ticket is about. Not stored. */
    quote: z.string().max(100_000).optional(),
    prompt: z.string().max(20_000).default(''),
    title: z.string().max(1000).default(''),
    description: z.string().max(200_000).default(''),
    team: TEAM_KEY.optional(),
    /** Files for Claude to draft from. */
    attachments: AttachmentsInput,
    /** Whether the form puts those files in the ticket too. */
    filesInTicket: z.boolean().default(false),
  })
  .strict();

/** Linear takes the ticket's id from the caller: a UUID v4. */
const TICKET_ID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'Invalid id');

/** A draft is kept as it is, however unfinished: what a ticket needs is checked when it is created. */
const ANY = z.string().max(1_000_000);
const Words = z.object({ title: ANY, description: ANY, byClaude: z.boolean().optional() });
const Draft: z.ZodType<NewTicketDraft> = Words.extend({
  id: TICKET_ID,
  projectId: ANY,
  source: Source.optional(),
  quote: ANY.optional(),
  from: ANY.optional(),
  prompt: ANY,
  team: ANY,
  project: ANY,
  assignToMe: z.boolean(),
  files: z.array(ANY).max(1000).optional(),
  filesInTicket: z.boolean().optional(),
  updatedAt: ANY.optional(),
  suggested: z.object({ key: ANY, name: ANY, reason: ANY }).optional(),
  other: Words.optional(),
  raw: ANY.optional(),
  tried: z.object({ title: ANY, description: ANY, team: ANY, files: ANY }).optional(),
});
const KeepInput = z.object({ key: ANY, draft: Draft.nullable() }).strict();

const CreateInput = z
  .object({
    id: TICKET_ID,
    team: TEAM_KEY,
    title: TICKET_TITLE,
    description: z.string().max(200_000).default(''),
    assignToMe: z.boolean(),
    project: z.string().regex(/^[\w-]{1,64}$/, 'Invalid project').optional(),
    source: Source.optional(),
  })
  .strict();

/** The work a finding or comment is from, so the ticket can refer to it. */
const workLine = (i: WorkItem) =>
  inert(`The work it was found in: ${i.title || 'untitled'}${i.ticket ? ` (${i.ticket.identifier}${i.ticket.url ? `, ${i.ticket.url}` : ''})` : ''}${i.pr?.url ? `, pull request ${i.pr.url}` : ''}`);

function observationText(o: Observation): string {
  const n = o.investigation;
  const fields: [string, string | undefined][] = [
    ['What was observed', [o.title, o.description].filter(Boolean).join('\n\n')],
    ['Evidence', o.evidence],
    ['What actually happened', n.actual],
    ['What should have happened', n.expected],
    ['Possible cause (a hypothesis)', n.cause],
    ['Proposed change', n.experiment],
  ];
  return `An observation I recorded.${o.workItem ? ` It was found in this work: ${inert(o.workItem.title)}.` : ''}\n\n${fields.flatMap(([k, v]) => (v?.trim() ? [`${k}:\n${quote(v, 8000)}`] : [])).join('\n\n')}`;
}

/**
 * A ticket draft in a session's reply goes to Drafts as soon as Claude has written it, whether or not a
 * page is open (T9). Nothing reaches Linear: the person opens it in the form and creates the ticket (T1).
 */
export async function keepReplyDrafts({ manager, tickets }: { manager: SessionManager; tickets: TicketStore }, p: Project, sessionId: string, messageId: string, text: string) {
  const found = draftsIn(text);
  if (!found.length) return;
  const title = await manager.titleOf(p, sessionId);
  for (const d of found) {
    const { key, draft } = fromReply({ id: randomUUID(), projectId: p.id, sessionId, messageId, from: title ? `Session “${title}”` : 'A session' }, d);
    await tickets.keepDraft(p.id, key, draft);
  }
}

/** Monitor's part in a ticket about one of its issues: the issue quoted for Claude, and the link once the ticket exists. */
export interface MonitorTickets {
  context(p: Project, ref: string): Promise<string>;
  created(p: Project, source: Extract<TicketSource, { kind: 'monitor' }>, ticket: { id: string; identifier: string }): Promise<void>;
}

export function createNewTicketsApi(deps: { store: Store; manager: SessionManager; linear: LinearClient; tickets: TicketStore; system: SystemService; work: WorkStore; improve: ImproveStore; prs: PullRequests; adapter: ClaudeCodeAdapter; monitor: MonitorTickets }): Router {
  const { store, manager, linear, tickets, system, work, improve, prs, adapter, monitor } = deps;
  const api = Router();
  const project = (req: Request) => store.getProject(String(req.params.projectId));
  const canGenerate = async (p: Project) => (await runnableSkills(system, p)).some((s) => s.name === CREATE_SKILL);
  const openTeams = async (): Promise<TicketTeam[]> => (await linear.teams()).filter((t) => !t.retired);

  api.get('/projects/:projectId/tickets/new', async (req, res) => {
    const p = project(req);
    const [teams, usual, can] = await Promise.all([openTeams(), req.query.usual === '1' ? linear.usualTeam() : undefined, canGenerate(p)]);
    const out: NewTicketOptions = { teams, ...(usual && teams.some((t) => t.key === usual) ? { usual } : {}), canGenerate: can };
    res.json(out);
  });

  api.get('/projects/:projectId/tickets/created', async (req, res) => {
    res.json(await tickets.created(project(req).id));
  });

  /** The drafts of every project: the Drafts screen shows them all. */
  api.get('/ticket-drafts', async (_req, res) => {
    res.json(Object.assign({}, ...(await Promise.all(store.listProjects().map((p) => tickets.drafts(p.id))))));
  });

  /** Keeps a draft as the form has it; null: it was discarded, or its ticket created. */
  api.put('/projects/:projectId/ticket-drafts', async (req, res) => {
    const p = project(req);
    const { key, draft } = body(KeepInput, req);
    if (!key.startsWith(`${p.id}/`) || (draft && draft.projectId !== p.id)) throw badRequest('This draft is another project’s');
    await tickets.keepDraft(p.id, key, draft);
    res.json({ ok: true });
  });

  /** What Claude drafts from, and where: a copy of the session, or the text of a finding, comments or an observation, quoted (T8). */
  async function contextOf(p: Project, source: TicketSource | undefined, chosen?: string): Promise<{ context: DraftRequest['context']; cwd: string; forkFrom?: string }> {
    if (!source) return { context: null, cwd: p.path };
    if (source.kind === 'session') {
      const cwd = await manager.folderForCopy(p, source.sessionId);
      if (!cwd) throw conflict('This session has not run in this project yet, so there is nothing to draft from.');
      return { context: { kind: 'session', quote: chosen }, cwd, forkFrom: source.sessionId };
    }
    if (source.kind === 'observation') {
      return { context: { kind: 'text', text: observationText(await improve.observation(p.id, source.observationId)) }, cwd: p.path };
    }
    if (source.kind === 'monitor') return { context: { kind: 'text', text: await monitor.context(p, source.ref) }, cwd: p.path };
    const item = await work.get(p.id, source.workItemId);
    const cwd = await folderOr((await itemRoot(p, item)) ?? p.path, p.path);
    if (source.kind === 'finding') {
      const f = item.findings.find((x) => x.id === source.findingId);
      if (!f) throw notFound('No such finding');
      return { context: { kind: 'text', text: `A finding from reviewing finished work.\n${workLine(item)}${f.file ? `\nFile: ${inert(f.file)}` : ''}\n${quote(f.text, 20_000)}` }, cwd };
    }
    const { comments } = await prs.chosenComments(p, item, source.commentIds);
    return { context: { kind: 'text', text: `${workLine(item)}\n${COMMENTS_INTRO}\n${clip(quoteComments(comments, 8000), 60_000)}` }, cwd };
  }

  /** Generate: one turn of Claude Code in Plan mode that keeps no transcript and has no MCP servers. It answers with text; nothing is created. */
  api.post('/projects/:projectId/tickets/draft', async (req, res) => {
    const p = project(req);
    const input = body(DraftInput, req);
    if (!input.source && !input.attachments.length && !input.prompt.trim() && !input.title.trim() && !input.description.trim()) throw badRequest('Say what the ticket should be about');
    const attachments = checkAttachments(input.attachments);
    if (!(await canGenerate(p))) throw conflict(`Generating needs the ${CREATE_SKILL} skill, in .claude/skills in your home folder or in this project.`);
    const [{ context, cwd, forkFrom }, teams] = await Promise.all([contextOf(p, input.source, input.quote), openTeams()]);
    const team = teams.find((t) => t.key === input.team);
    const text = await runOnce(adapter, { cwd, permissionMode: 'plan', ...(forkFrom ? { forkFrom } : {}) }, ticketDraftPrompt({ ...input, team, teams, context, files: attachments.map((a) => a.name) }), { timeoutMs: DRAFT_TIMEOUT, attachments }).catch((err: Error) => {
      throw new HttpError(502, err.message);
    });
    res.json(parseTicketDraft(text, teams, team?.key));
  });

  /** Create: the ticket as the form has it, at most once per id (T1, T2). */
  api.post('/projects/:projectId/tickets', async (req, res) => {
    const p = project(req);
    const { source, ...input } = body(CreateInput, req);
    const made = await linear.create(input);
    // The ticket exists now: a record that cannot be written is no reason to say that it does not.
    if (source) await tickets.recordCreated(p.id, { ticketId: made.ticket.id, identifier: made.ticket.identifier, source }).catch((err: Error) => console.warn(`[factory] where ${made.ticket.identifier} came from could not be recorded: ${err.message}`));
    if (source?.kind === 'monitor') await monitor.created(p, source, made.ticket).catch((err: Error) => console.warn(`[factory] ${made.ticket.identifier} could not be linked to ${source.shortId}: ${err.message}`));
    res.json(made);
  });

  return api;
}

/** A copy of a long conversation has to be read again before Claude can start. Under the 5 minutes a browser waits for an answer. */
const DRAFT_TIMEOUT = 280_000;
