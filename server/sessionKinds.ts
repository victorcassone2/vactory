/**
 * Why Vactory started each of a project's sessions, from its own records (K1): never inferred from
 * what a session says or does. A session with no record (started with New session in the project's
 * folder, in a terminal, or before purposes were recorded) is Other.
 */
import type { SessionKind, SessionKindInfo, SessionOrigin } from '../shared/api';
import type { WorkItem, WorkSession, WorkSessionRole } from '../shared/work';
import type { ImproveStore } from './improve';
import type { ReviewStore } from './prReviews';
import type { TicketStore } from './tickets';
import type { WorkStore } from './work';

export interface KindSources {
  tickets: TicketStore;
  work: WorkStore;
  improve: ImproveStore;
  reviews: ReviewStore;
}

/** When a session has several records (only with data from before kinds existed), the first kind here wins (K-D1). */
const PRECEDENCE: SessionKind[] = ['check', 'improve', 'refine', 'work'];

/** A PR session changes code on the pull request's branch: it is work (M7). */
const ROLE_KIND: Record<WorkSessionRole, SessionKind> = { work: 'work', 'follow-up': 'work', pr: 'work', check: 'check', improve: 'improve' };

/** The screen a work item's session was started on (K7). */
function startedIn(item: WorkItem, s: WorkSession): SessionOrigin | undefined {
  if (s.startedIn) return s.startedIn;
  switch (s.role) {
    case 'follow-up':
    case 'check':
      return 'review';
    case 'pr':
      return 'prs';
    case 'improve':
      return s.skill ? 'review' : 'prs'; // Reflect on this work runs a skill, in Review; Learn from these runs none, in PRs
    default:
      return item.ticket && !s.joined ? 'tickets' : undefined; // Start work; else New session, or a session Start Review added
  }
}

/** The kind of every session Vactory has a record of, and where it was started; a session missing from the map is Other. */
export async function sessionKinds(projectId: string, { tickets, work, improve, reviews }: KindSources): Promise<Map<string, SessionKindInfo>> {
  const [refines, items, improvements, prReviews] = await Promise.all([tickets.sessions(projectId), work.list(projectId), improve.get(projectId), reviews.list(projectId)]);
  const out = new Map<string, SessionKindInfo>();
  const add = (sessionId: string, info: SessionKindInfo) => {
    const had = out.get(sessionId);
    if (!had || PRECEDENCE.indexOf(info.kind) < PRECEDENCE.indexOf(had.kind)) out.set(sessionId, info);
  };
  for (const l of refines) add(l.sessionId, { kind: 'refine', startedIn: 'tickets', about: { identifier: l.identifier, ...(l.title ? { ticketTitle: l.title } : {}), ...(l.skill ? { skill: l.skill } : {}) } });
  for (const i of items) {
    for (const s of i.sessions) {
      const pr = s.role === 'pr' && i.pr?.number ? { pr: i.pr.number } : {};
      const from = startedIn(i, s);
      add(s.sessionId, { kind: ROLE_KIND[s.role] ?? 'work', ...(from ? { startedIn: from } : {}), about: { workItemId: i.id, ...(i.ticket ? { identifier: i.ticket.identifier, ...(i.ticket.title ? { ticketTitle: i.ticket.title } : {}) } : {}), ...(s.skill ? { skill: s.skill } : {}), ...pr } });
    }
  }
  // Checks of someone else's pull request, started in PRs (R8).
  for (const r of prReviews) for (const c of r.checks) add(c.sessionId, { kind: 'check', startedIn: 'prs', about: { pr: r.pr.number, skill: c.skill } });
  for (const l of improvements.sessions) {
    // Sessions about an observation from before this was recorded count as started in Improve.
    const from = l.startedIn ?? (l.purpose === 'investigate-observation' ? 'improve' : undefined);
    add(l.sessionId, { kind: 'improve', ...(from ? { startedIn: from } : {}), ...(l.workItemId ? { about: { workItemId: l.workItemId } } : {}) });
  }
  return out;
}

/**
 * "ENG-42 · Rounding in checkout", for a session started from a ticket to work on it, check it or refine
 * it: its first prompt says only that work starts on a ticket. A name the person gave it wins.
 */
export function titleFromTicket({ kind, about }: SessionKindInfo, renamed = false): string | undefined {
  return !renamed && kind !== 'improve' && about?.identifier && about.ticketTitle ? `${about.identifier} · ${about.ticketTitle}` : undefined;
}

export const kindOf = (kinds: Map<string, SessionKindInfo>, sessionId: string): SessionKindInfo => kinds.get(sessionId) ?? { kind: 'other' };
