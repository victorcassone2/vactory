/**
 * API for the Tickets phase. Same security model as the rest of the API. Linear is contacted only
 * here, through LinearClient; sessions start through the SessionManager like any other.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { IMAGE_TYPES } from '../shared/attachments';
import type { TicketSkill } from '../shared/tickets';
import { AttachmentsInput, checkAttachments, sniffImage } from './attachments';
import { ALLOWED_PERMISSION_MODES } from './claude/adapter';
import { badRequest } from './errors';
import { LinearClient, MAX_IMAGE_BYTES } from './linearClient';
import type { SessionManager } from './sessions';
import type { Project, Store } from './store';
import type { SystemService } from './systemApi';
import { refineTicketPrompt, workTicketPrompt } from './ticketPrompts';
import type { TicketStore } from './tickets';

function body<T>(schema: z.ZodType<T>, req: Request): T {
  const r = schema.safeParse(req.body);
  if (!r.success) throw badRequest(r.error.issues[0] ? `${r.error.issues[0].path.join('.') || 'request'}: ${r.error.issues[0].message}` : 'Invalid request');
  return r.data;
}

/** A Linear id or identifier (ENG-123); nothing else reaches Linear as one. */
function ticketParam(req: Request): string {
  const key = String(req.params.ticket);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(key)) throw badRequest('Invalid ticket');
  return key;
}

const SKILL_NAME = z.string().regex(/^[\w:.-]{1,100}$/, 'Invalid skill name');

const UploadInput = z.object({ name: z.string().trim().min(1).max(255), mediaType: z.enum(IMAGE_TYPES), data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Not base64') }).strict();

const WorkInput = z
  .object({
    notes: z.string().max(100_000).default(''),
    skill: SKILL_NAME.optional(),
    mode: z.enum(ALLOWED_PERMISSION_MODES).optional(),
    attachments: AttachmentsInput,
    /** How many of the attachments are images from the ticket's description (named in the message). */
    ticketImages: z.number().int().min(0).max(20).default(0),
  })
  .strict();

/** Skills and commands the person can start with /name in this project: their own, as System lists them. */
async function runnableSkills(system: SystemService, project: Project): Promise<TicketSkill[]> {
  const inv = await system.inventory(project);
  const out = new Map<string, TicketSkill>();
  for (const a of inv.artifacts) {
    if ((a.kind !== 'skill' && a.kind !== 'command') || a.invocation === 'claude' || a.provider) continue;
    const name = a.name.replace(/^\//, '');
    if (!out.has(name)) out.set(name, { name, description: a.description ?? '', scopeLabel: a.scopeLabel });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function createTicketsApi(deps: { store: Store; manager: SessionManager; linear: LinearClient; tickets: TicketStore; system: SystemService }): Router {
  const { store, manager, linear, tickets, system } = deps;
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

  api.get('/tickets', async (req, res) => {
    const scope = req.query.scope === 'unassigned' ? 'unassigned' : 'mine';
    res.json(await linear.list(scope, String(req.query.q ?? '').slice(0, 200)));
  });

  // Before /tickets/:ticket, which would otherwise take "image" as a ticket.
  api.get('/tickets/image', async (req, res) => {
    res.json(await linear.image(String(req.query.url ?? '')));
  });

  api.post('/tickets/uploads', async (req, res) => {
    const { name, mediaType, data } = body(UploadInput, req);
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MAX_IMAGE_BYTES) throw badRequest(`${name} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
    if (sniffImage(bytes) !== mediaType) throw badRequest(`${name} is not a valid ${mediaType} file`);
    res.json({ url: await linear.upload(name, mediaType, bytes) });
  });

  api.get('/tickets/:ticket', async (req, res) => {
    res.json(await linear.issue(ticketParam(req)));
  });

  api.patch('/tickets/:ticket', async (req, res) => {
    const { description, base } = body(z.object({ description: z.string().max(200_000), base: z.string().max(200_000) }).strict(), req);
    res.json(await linear.updateDescription(ticketParam(req), description, base));
  });

  api.post('/tickets/:ticket/assign', async (req, res) => {
    res.json(await linear.assignToMe(ticketParam(req)));
  });

  // ---------------------------------------------------------------- sessions from tickets (per project)

  api.get('/projects/:projectId/tickets/sessions', async (req, res) => {
    res.json(await tickets.sessions(project(req).id));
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
    res.json(await tickets.link(p.id, { sessionId, ticketId: t.id, identifier: t.identifier, purpose: 'refine', skill }));
  });

  /** The handoff into development: a session tied to the ticket, with the person's notes and files. */
  api.post('/projects/:projectId/tickets/:ticket/work', async (req, res) => {
    const p = project(req);
    const input = body(WorkInput, req);
    if (input.skill) await skillFor(p, input.skill);
    const attachments = checkAttachments(input.attachments);
    const t = await linear.issue(ticketParam(req));
    const sessionId = await manager.startWith(p, workTicketPrompt(t, input.notes, input.skill, Math.min(input.ticketImages, attachments.length)), input.mode, attachments);
    res.json(await tickets.link(p.id, { sessionId, ticketId: t.id, identifier: t.identifier, purpose: 'work', ...(input.skill ? { skill: input.skill } : {}) }));
  });

  return api;
}
