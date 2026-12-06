/**
 * Why Vactory started each of a project's sessions, from its own records (K1): never inferred from
 * what a session says or does. A session with no record (started with New session in the project's
 * folder, in a terminal, or before purposes were recorded) is Other.
 */
import type { SessionKind, SessionKindInfo } from '../shared/api';
import type { WorkSessionRole } from '../shared/work';
import type { ImproveStore } from './improve';
import type { TicketStore } from './tickets';
import type { WorkStore } from './work';

export interface KindSources {
  tickets: TicketStore;
  work: WorkStore;
  improve: ImproveStore;
}

/** When a session has several records (only with data from before kinds existed), the first kind here wins (K-D1). */
const PRECEDENCE: SessionKind[] = ['check', 'improve', 'refine', 'work'];

/** A Monitor session changes code on the pull request's branch: it is work (M7). */
const ROLE_KIND: Record<WorkSessionRole, SessionKind> = { work: 'work', 'follow-up': 'work', monitor: 'work', check: 'check', improve: 'improve' };

/** The kind of every session Vactory has a record of; a session missing from the map is Other. */
export async function sessionKinds(projectId: string, { tickets, work, improve }: KindSources): Promise<Map<string, SessionKindInfo>> {
  const [refines, items, improvements] = await Promise.all([tickets.sessions(projectId), work.list(projectId), improve.get(projectId)]);
  const out = new Map<string, SessionKindInfo>();
  const add = (sessionId: string, info: SessionKindInfo) => {
    const had = out.get(sessionId);
    if (!had || PRECEDENCE.indexOf(info.kind) < PRECEDENCE.indexOf(had.kind)) out.set(sessionId, info);
  };
  for (const l of refines) add(l.sessionId, { kind: 'refine', about: { identifier: l.identifier, ...(l.skill ? { skill: l.skill } : {}) } });
  for (const i of items) {
    for (const s of i.sessions) {
      const pr = s.role === 'monitor' && i.pr?.number ? { pr: i.pr.number } : {};
      add(s.sessionId, { kind: ROLE_KIND[s.role] ?? 'work', about: { workItemId: i.id, ...(i.ticket ? { identifier: i.ticket.identifier } : {}), ...(s.skill ? { skill: s.skill } : {}), ...pr } });
    }
  }
  for (const l of improvements.sessions) add(l.sessionId, { kind: 'improve', ...(l.workItemId ? { about: { workItemId: l.workItemId } } : {}) });
  return out;
}

export const kindOf = (kinds: Map<string, SessionKindInfo>, sessionId: string): SessionKindInfo => kinds.get(sessionId) ?? { kind: 'other' };
