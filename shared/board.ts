/**
 * How the Linear board follows the work (docs/plans/board-and-merge.md). One rule for every place that
 * moves a ticket because the work moved, used by the server to decide and by the page to say it first.
 *
 * B1: a ticket moves only because of a click whose screen named the move.
 * B2: an automatic move never takes a ticket backward, except sending work back from review. Any
 *     other backward move is one the person ticked.
 */
import type { TicketState } from './tickets';

/**
 * working: the ticket's work is under way. reviewing: its pull request is open, created from Review or open
 * again when the work returns to PRs; moving work into Review leaves the ticket where it is (B-D12).
 */
export type BoardTarget = 'working' | 'reviewing';

const named = (s: TicketState, name: string) => s.type === 'started' && s.name.trim().toLowerCase() === name;
const isWorking = (s: TicketState) => named(s, 'in progress');
const isReviewing = (s: TicketState) => named(s, 'ready for review') || named(s, 'in review');
/** Before anyone has started on the ticket. */
const isEarly = (s: TicketState) => ['triage', 'backlog', 'unstarted'].includes(s.type);
/** Earlier than `b` on the team's board (`states` is in the board's order). */
const earlier = (a: TicketState, b: TicketState, states: TicketState[]) => states.findIndex((s) => s.id === a.id) < states.findIndex((s) => s.id === b.id);

/** The team's status for a target, by name (B-D1, B-D12): In Progress, or In Review; undefined when the team has none. */
export function targetState(states: TicketState[], target: BoardTarget): TicketState | undefined {
  return states.find((s) => named(s, target === 'working' ? 'in progress' : 'in review'));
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
  if (!to) return { do: 'leave', reason: `its team has no ${target === 'working' ? '“In Progress”' : '“In Review”'} status` };
  if (current.id === to.id) return { do: 'nothing' };
  if (isEarly(current)) return { do: 'move', to };
  if (target === 'working') return opts.sendingBack && isReviewing(current) ? { do: 'move', to } : { do: 'ask', to };
  // Ready for Review, where someone put it by hand, is on the way to In Review: forward only (B2).
  if (isWorking(current) || (named(current, 'ready for review') && earlier(current, to, states))) return { do: 'move', to };
  return { do: 'leave', reason: `it is in ${current.name}` };
}

/** What happened to the ticket when the work moved. The work moves whatever this says (B3). */
export type BoardResult = { identifier: string } & (
  | { result: 'moved'; from: TicketState; to: TicketState }
  /** `reason`: worth telling the person; absent when they decided it, or nothing needed to change. */
  | { result: 'left'; state: TicketState; reason?: string }
  | { result: 'failed'; error: string }
);
