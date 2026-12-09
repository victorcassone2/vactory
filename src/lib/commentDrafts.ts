/**
 * Comments being written or sent on a ticket's page, kept in this browser until Linear has them (I3).
 * Each has the id its comment will have in Linear, chosen once, so sending it again never posts it
 * twice (I2). A page that is closed while one is sending finds it again as not sent.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { TicketDetail } from '../../shared/tickets';
import { api } from './api';
import { upsertTicket } from './store';

export interface CommentDraft {
  /** The comment's id in Linear, once it is there. */
  id: string;
  ticketId: string;
  /** The thread's first comment, for a reply. */
  parentId?: string;
  text: string;
  state: 'writing' | 'sending' | 'failed';
  /** When it was first sent: where it goes among the comments until Linear has it. */
  sentAt?: string;
  error?: string;
}

const KEY = 'factory.commentDrafts';
const listeners = new Set<() => void>();
let cache: Record<string, CommentDraft> | null = null;
/** Drafts with a request on its way in this page; any other "sending" one was cut off. */
const inFlight = new Set<string>();

function all(): Record<string, CommentDraft> {
  if (!cache) {
    try {
      cache = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, CommentDraft>;
    } catch {
      cache = {};
    }
  }
  return cache;
}

function save(next: Record<string, CommentDraft>) {
  cache = next;
  localStorage.setItem(KEY, JSON.stringify(next));
  for (const l of listeners) l();
}

// Another tab wrote them.
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  cache = null;
  for (const l of listeners) l();
});

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function putDraft(d: CommentDraft) {
  save({ ...all(), [d.id]: d });
}

export function dropDraft(id: string) {
  const { [id]: _, ...rest } = all();
  save(rest);
}

/** The comment being written in a box: the new comment's (`parentId` undefined) or a thread's reply. */
export function writing(ticketId: string, parentId: string | undefined): CommentDraft | undefined {
  return Object.values(all()).find((d) => d.ticketId === ticketId && d.parentId === parentId && d.state === 'writing');
}

export function useCommentDrafts(ticketId: string): CommentDraft[] {
  const snapshot = useSyncExternalStore(subscribe, all);
  return useMemo(() => Object.values(snapshot).filter((d) => d.ticketId === ticketId), [snapshot, ticketId]);
}

/** Whether it is sending now, rather than cut off by a closed page. */
export const isSending = (d: CommentDraft) => d.state === 'sending' && inFlight.has(d.id);

/** Sends a draft, by its own id. The ticket as Linear has it then, or null if it was not sent (the draft says why). */
export async function sendDraft(d: CommentDraft): Promise<TicketDetail | null> {
  if (inFlight.has(d.id)) return null;
  const sending: CommentDraft = { ...d, state: 'sending', sentAt: d.sentAt ?? new Date().toISOString(), error: undefined };
  putDraft(sending);
  inFlight.add(d.id);
  try {
    const t = await api<TicketDetail>(`/tickets/${encodeURIComponent(d.ticketId)}/comments`, { method: 'POST', body: { id: d.id, body: d.text, ...(d.parentId ? { parentId: d.parentId } : {}) } });
    dropDraft(d.id);
    upsertTicket(t);
    return t;
  } catch (err) {
    if (all()[d.id]) putDraft({ ...sending, state: 'failed', error: (err as Error).message });
    return null;
  } finally {
    inFlight.delete(d.id);
  }
}

/**
 * Puts a comment that was not sent back in its box, keeping its id: if it reached Linear after all, it
 * is not posted twice. Text already in the box, never sent, goes after it.
 */
export function editDraft(d: CommentDraft) {
  const other = writing(d.ticketId, d.parentId);
  const { [d.id]: _, ...rest } = all();
  if (other) delete rest[other.id];
  save({ ...rest, [d.id]: { id: d.id, ticketId: d.ticketId, ...(d.parentId ? { parentId: d.parentId } : {}), text: other?.text.trim() ? `${d.text.trimEnd()}\n\n${other.text}` : d.text, state: 'writing' } });
}

/**
 * Once Linear has a comment, its draft is done. A box whose id Linear already has (it was sent, then put
 * back to edit, and had arrived after all) keeps its text under a new id: it is another comment now.
 */
export function settleDrafts(ticket: Pick<TicketDetail, 'id' | 'comments'>) {
  const posted = new Set(ticket.comments.map((c) => c.id));
  const done = Object.values(all()).filter((d) => d.ticketId === ticket.id && posted.has(d.id) && !inFlight.has(d.id));
  if (!done.length) return;
  const next = { ...all() };
  for (const d of done) {
    delete next[d.id];
    if (d.state === 'writing') {
      const id = crypto.randomUUID();
      next[id] = { ...d, id };
    }
  }
  save(next);
}
