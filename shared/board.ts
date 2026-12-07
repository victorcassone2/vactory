/**
 * How the Linear board follows the work (docs/plans/board-and-merge.md). One rule for every place that
 * moves a ticket because the work moved, used by the server to decide and by the page to say it first.
 *
 * B1: a ticket moves only because of a click whose screen named the move.
 * B2: an automatic move never takes a ticket backward, except sending work back from review. Any
 *     other backward move is one the person ticked.
 */
import type { TicketState } from './tickets';

/** working: the ticket's work is under way; reviewing: it is in Review, or its pull request is open. */
export type BoardTarget = 'working' | 'reviewing';

const named = (s: TicketState, name: string) => s.type === 'started' && s.name.trim().toLowerCase() === name;
const isWorking = (s: TicketState) => named(s, 'in progress');
const isReviewing = (s: TicketState) => named(s, 'ready for review') || named(s, 'in review');
/** Before anyone has started on the ticket. */
const isEarly = (s: TicketState) => ['triage', 'backlog', 'unstarted'].includes(s.type);

/** The team's status for a target, by name (B-D1); undefined when the team has none. */
export function targetState(states: TicketState[], target: BoardTarget): TicketState | undefined {
  return target === 'working' ? states.find(isWorking) : (states.find((s) => named(s, 'ready for review')) ?? states.find((s) => named(s, 'in review')));
}

export type BoardDecision =
  | { do: 'move'; to: TicketState }
  /** The ticket is further along than the target: it moves back only if the person says so. */
  | { do: 'ask'; to: TicketState }
  | { do: 'nothing' }
  /** It stays where it is, and the person should know why. */
  | { do: 'leave'; reason: string };

export function boardMove(target: BoardTarget, current: TicketState, states: TicketState[], opts: { sendingBack?: boolean } = {}): BoardDecision {
  const to = targetState(states, target);
  if (!to) return { do: 'leave', reason: `its team has no ${target === 'working' ? '“In Progress”' : '“Ready for Review” or “In Review”'} status` };
  if (current.id === to.id) return { do: 'nothing' };
  if (isEarly(current)) return { do: 'move', to };
  if (target === 'working') return opts.sendingBack && isReviewing(current) ? { do: 'move', to } : { do: 'ask', to };
  if (isWorking(current)) return { do: 'move', to };
  return isReviewing(current) ? { do: 'nothing' } : { do: 'leave', reason: `it is in ${current.name}` };
}

/** What happened to the ticket when the work moved. The work moves whatever this says (B3). */
export type BoardResult = { identifier: string } & (
  | { result: 'moved'; from: TicketState; to: TicketState }
  /** `reason`: worth telling the person; absent when they decided it, or nothing needed to change. */
  | { result: 'left'; state: TicketState; reason?: string }
  | { result: 'failed'; error: string }
);
