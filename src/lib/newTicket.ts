/**
 * New ticket, from anywhere in the app: opening the form, Generate, and Create. Drafts are kept until the
 * ticket is created, and Generate goes on when the form is closed, so the person can go back to what they
 * were doing.
 */
import { changedSinceTried, draftKey, fromReply, isBlank, withGenerated, type NewTicketDraft, type ReplyDraft, type Sent } from '../../shared/newTicketDraft';
import type { CreatedTicket, NewTicketOptions, TicketDetail, TicketDraft, TicketSource } from '../../shared/tickets';
import { api } from './api';
import { toPayload, uploadToLinear, type Pending } from './attachments';
import { draftSync } from './draftSync';
import { getState, loadCreatedTickets, listCreated, loadLinearConnection, loadOverview, onDrafts, openTicket, setState, toast } from './store';

/** The team last used, per project. */
const TEAMS = 'factory.newTicketTeams';

function lastTeams(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TEAMS) ?? '{}');
  } catch {
    return {};
  }
}

const sync = draftSync(localStorage, {
  read: () => api('/ticket-drafts'),
  write: (key, draft) => api(`/projects/${key.split('/')[0]}/ticket-drafts`, { method: 'PUT', body: { key, draft } }),
});

/** Each draft's attached files, while the page is open (by the draft's id). */
const attached = new Map<string, Pending[]>();
export const filesOf = (d: Pick<NewTicketDraft, 'id'>) => attached.get(d.id);
/** Where a file already is in Linear, as Markdown: trying again does not upload it again. */
const uploaded = new Map<string, string>();

/** The form's files as they are now; the draft keeps their names. */
export function keepFiles(key: string, d: NewTicketDraft, files: Pending[]) {
  attached.set(d.id, files);
  editDraft(key, (now) => (now.id === d.id ? { ...now, files: files.map((f) => f.name) } : now));
}

const slice = () => getState().newTicket;
const set = (patch: Partial<ReturnType<typeof slice>>) => setState((s) => ({ newTicket: { ...s.newTicket, ...patch } }));

/** Changes a draft as it is now (an upload or Claude's answer can arrive after more was typed). One that is gone stays gone. */
export function editDraft(key: string, fn: (d: NewTicketDraft) => NewTicketDraft) {
  const d = slice().drafts[key];
  if (d) keep(key, { ...fn(d), updatedAt: new Date().toISOString() });
}

/** A draft with nothing in it is only here, and not kept. */
function keep(key: string, draft: NewTicketDraft | null) {
  const { [key]: was, ...others } = slice().drafts;
  set({ drafts: draft ? { ...others, [key]: draft } : others });
  const kept = (d?: NewTicketDraft | null) => (d && !isBlank(d) ? d : null);
  if (kept(draft) || kept(was)) sync.change(key, kept(draft));
}

/**
 * The drafts as they are kept. Another window or a session may have added, changed or finished some. Ones
 * that are not kept (nothing in them yet) stay while they are open or Claude is drafting.
 */
export async function loadDrafts() {
  const kept = await sync.load(() => slice().drafts);
  const { drafts, open, generating } = slice();
  const here = Object.fromEntries(Object.entries(drafts).filter(([key, d]) => isBlank(d) && (key === open || generating[d.id])));
  set({ drafts: { ...here, ...kept } });
}
onDrafts(() => void loadDrafts());

/** Opens a draft that is kept. */
export async function openDraft(key: string) {
  await loadDrafts();
  if (slice().drafts[key]) show(key);
}

/** Puts a draft from a session's reply in Drafts: one that was discarded, or written while Vactory did not run the session. */
export function keepReplyDraft(at: { projectId: string; sessionId: string; messageId: string; from: string }, d: ReplyDraft) {
  const { key, draft } = fromReply({ ...at, id: crypto.randomUUID() }, d);
  if (!slice().drafts[key]) keep(key, draft);
}

/** Opens the form: on the draft this already has, else on a new one. `from`: what it comes from, in words. */
/** `title`, `description`: what the form starts from (Monitor's issue), until the person changes it. */
export async function newTicket({ title = '', description = '', ...about }: { source?: TicketSource; quote?: string; from?: string; title?: string; description?: string } = {}) {
  const { projectId } = getState();
  if (!projectId) return;
  const key = draftKey(projectId, about.source, about.quote);
  await loadDrafts(); // never a new one over one that is kept
  const here = slice().drafts[key];
  const draft = here && (!isBlank(here) || slice().generating[here.id]) ? here : { id: crypto.randomUUID(), projectId, ...about, prompt: '', title, description, team: '', project: '', assignToMe: true };
  set({ drafts: { ...slice().drafts, [key]: draft } });
  show(key);
}

function show(key: string) {
  set({ open: key, options: null, error: null });
  void loadOptions(key);
}

async function loadOptions(key: string) {
  const { projectId } = slice().drafts[key];
  const last = lastTeams()[projectId];
  const current = () => slice().open === key;
  try {
    const connection = await loadLinearConnection();
    if (connection.status !== 'connected') {
      if (current()) set({ error: connection.error ?? 'Linear is not connected. Connect it under Work › Tickets first; what you write here is kept.' });
      return;
    }
    const options = await api<NewTicketOptions>(`/projects/${projectId}/tickets/new${last ? '' : '?usual=1'}`);
    if (!current()) return;
    set({ options });
    const known = (k?: string) => (k && options.teams.some((t) => t.key === k) ? k : undefined);
    // Not a change the person made: only a draft without a usable team gets one.
    const d = slice().drafts[key];
    if (d && !known(d.team)) keep(key, { ...d, team: known(last) ?? options.usual ?? '', project: '' });
  } catch (err) {
    if (current()) set({ error: (err as Error).message });
  }
}

/** The draft stays. */
export function closeNewTicket() {
  set({ open: null });
}

/** Removes a draft. `undo`: the person discarded it, and can have it back for a moment. */
export function discardDraft(key: string, undo = false) {
  const d = slice().drafts[key];
  const files = d && attached.get(d.id);
  keep(key, null);
  if (d) attached.delete(d.id);
  if (slice().open === key) set({ open: null });
  if (!undo || !d || isBlank(d)) return;
  toast('Draft discarded.', 'info', {
    label: 'Undo',
    run: () => {
      // Not over a new one that was started in its place.
      const newer = slice().drafts[key];
      if (newer && !isBlank(newer)) return toast('There is a newer draft about the same thing, so this one was not brought back.', 'error');
      if (files) attached.set(d.id, files);
      keep(key, d);
    },
  });
}

/** Claude fills in the form (T1: it creates nothing). */
export async function generate(key: string) {
  const d = slice().drafts[key];
  if (!d || slice().generating[d.id]) return;
  const busy = (on: boolean) => set({ generating: { ...slice().generating, [d.id]: on } });
  /** Not if it was discarded meanwhile, also when a new one was started in its place. */
  const there = () => slice().drafts[key]?.id === d.id;
  busy(true);
  const { source, quote, prompt, title, description, team } = d;
  const files = attached.get(d.id) ?? [];
  try {
    const r = await api<TicketDraft>(`/projects/${d.projectId}/tickets/draft`, { method: 'POST', body: { source, ...(quote ? { quote: quote.slice(0, 100_000) } : {}), prompt, title, description, ...(team ? { team } : {}), attachments: files.map(toPayload), filesInTicket: d.filesInTicket !== false } });
    if (!there()) return;
    editDraft(key, (now) => withGenerated(now, r));
    if (slice().open !== key) toast('Claude’s ticket draft is ready.', 'info', { label: 'Open', run: () => there() && show(key) });
  } catch (err) {
    if (there()) toast(`No draft: ${(err as Error).message}`, 'error');
  } finally {
    busy(false);
  }
}

/**
 * Creates the ticket as the form has it (`project`: the one its menu shows, or ''). Returns the ticket when an earlier try had already made it, with
 * text the person changed since: the form then stays open, so nothing they wrote is lost.
 */
export async function createTicket(key: string, project: string): Promise<TicketDetail | null> {
  const d = slice().drafts[key];
  const files = d.filesInTicket === false ? [] : (attached.get(d.id) ?? []);
  const sent: Sent = { title: d.title, description: d.description, team: d.team, files: files.map((f) => f.id).join() };
  // The files first: without one of them there is no ticket, rather than a ticket that lacks it.
  for (const f of files) {
    if (uploaded.has(f.id)) continue;
    uploaded.set(
      f.id,
      await uploadToLinear(toPayload(f)).catch((err: Error) => {
        throw new Error(`The ticket was not created: ${f.name} could not be uploaded. ${err.message}`);
      }),
    );
  }
  const description = [d.description.trimEnd(), files.map((f) => uploaded.get(f.id)).join('\n\n')].filter(Boolean).join('\n\n');
  let made: { ticket: TicketDetail; existed: boolean };
  try {
    made = await api(`/projects/${d.projectId}/tickets`, { method: 'POST', body: { id: d.id, team: d.team, title: d.title, description, assignToMe: d.assignToMe, ...(project ? { project } : {}), ...(d.source ? { source: d.source } : {}) } });
  } catch (err) {
    // The first failed try counts: if it did make the ticket, that is the text it has.
    editDraft(key, (now) => ({ ...now, tried: now.tried ?? sent }));
    throw err;
  }
  const { ticket } = made;
  localStorage.setItem(TEAMS, JSON.stringify({ ...lastTeams(), [d.projectId]: ticket.team.key }));
  void loadCreatedTickets();
  void listCreated(ticket);
  if (getState().workspace === 'overview') void loadOverview();
  if (made.existed && changedSinceTried(d.tried, sent)) return ticket;
  discardDraft(key);
  toast(`Created ${ticket.identifier} in ${ticket.team.name}.`, 'info', { label: 'Open', run: () => openTicket(ticket.identifier) });
  return null;
}

/** The tickets created from something in this project, newest first. */
export function ticketsFrom(created: CreatedTicket[], match: (s: TicketSource) => boolean): CreatedTicket[] {
  return created.filter((c) => match(c.source));
}
