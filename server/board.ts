/**
 * Moves tickets on the Linear board because the work moved (shared/board.ts has the rule), and after a
 * merge, to the status the person chose. Nothing here throws to its caller: the work has already
 * moved, and a ticket that could not is reported, never a reason to undo or refuse the work (B3).
 */
import { boardMove, type BoardResult, type BoardTarget } from '../shared/board';
import type { TicketState } from '../shared/tickets';
import type { TicketMove, WorkItem } from '../shared/work';
import type { LinearClient } from './linearClient';
import type { WorkStore } from './work';

type TicketRef = Pick<NonNullable<WorkItem['ticket']>, 'id' | 'identifier'>;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The ticket follows the work, from what Linear says its status is now. `back`: the person ticked moving it back. */
export async function followWork(linear: LinearClient, ticket: TicketRef, target: BoardTarget, opts: { sendingBack?: boolean; back?: boolean } = {}): Promise<BoardResult> {
  const { identifier } = ticket;
  try {
    const current = await linear.issue(ticket.id);
    const d = boardMove(target, current.state, await linear.states(current.team.key), opts);
    if (d.do === 'leave') return { identifier, result: 'left', state: current.state, reason: d.reason };
    if (d.do === 'nothing' || (d.do === 'ask' && !opts.back)) return { identifier, result: 'left', state: current.state };
    return { identifier, result: 'moved', from: current.state, to: (await linear.setState(current.id, d.to.id, current.state.id)).state };
  } catch (err) {
    return { identifier, result: 'failed', error: message(err) };
  }
}

/** The status the person picked when they closed the work, if the ticket still has the one they were shown (B4). */
export async function pickedStatus(linear: LinearClient, ticket: TicketRef, { to, from }: { to: string; from: string }): Promise<BoardResult> {
  const { identifier } = ticket;
  try {
    const { state } = await linear.issue(ticket.id);
    if (state.id === to) return { identifier, result: 'left', state };
    return { identifier, result: 'moved', from: state, to: (await linear.setState(ticket.id, to, from)).state };
  } catch (err) {
    return { identifier, result: 'failed', error: message(err) };
  }
}

export interface SettleTiming {
  /** How often the ticket is read while waiting for Linear's own move. */
  every: number;
  /** How long Linear's automation has to act. It was seen to take 3 to 5 seconds after the merge. */
  window: number;
  /** When the ticket is read once more, after the chosen status is in place. */
  recheck: number;
  /** A pending move older than this is not carried out after a restart: someone may have moved the ticket since. */
  maxAge: number;
}

export const SETTLE: SettleTiming = { every: 2000, window: 20_000, recheck: 10_000, maxAge: 10 * 60_000 };

/**
 * After a merge, the status the person chose is the one that stays (B5). Linear's GitHub integration
 * may move the ticket itself seconds after the merge, so a status written at once would be overwritten.
 * Vactory waits until Linear has moved it (or has not within `window`), writes the chosen status at most
 * once, reads it again, and says so if something changed it: it does not fight over the ticket.
 */
export class AfterMerge {
  private readonly running = new Map<string, Promise<void>>();
  private stopped = false;
  private readonly wake = new Set<() => void>();

  constructor(
    private readonly linear: LinearClient,
    private readonly work: WorkStore,
    private readonly timing: SettleTiming = SETTLE,
  ) {}

  /** Carries out the item's pending move, in the background. */
  start(projectId: string, itemId: string): void {
    const key = `${projectId}/${itemId}`;
    if (this.stopped || this.running.has(key)) return;
    this.running.set(key, this.settle(projectId, itemId).catch(() => {}).finally(() => this.running.delete(key)));
  }

  /** Moves that were pending when Vactory stopped. */
  async resume(projectIds: string[]): Promise<void> {
    for (const projectId of projectIds) {
      for (const i of await this.work.list(projectId).catch(() => [] as WorkItem[])) {
        if (!i.ticketMove || i.ticketMove.result) continue;
        if (Date.now() - Date.parse(i.ticketMove.at) > this.timing.maxAge) await this.record(projectId, i.id, 'failed', 'Vactory was stopped before it could move the ticket. Choose its status again.');
        else this.start(projectId, i.id);
      }
    }
  }

  /** Vactory is closing: what is pending stays recorded as pending, for the next start. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const w of this.wake) w();
    // A request Linear never answers does not hold up closing.
    await Promise.race([Promise.all(this.running.values()), new Promise((r) => setTimeout(r, 2000).unref())]);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => (clearTimeout(timer), this.wake.delete(done), resolve());
      const timer = setTimeout(done, ms);
      this.wake.add(done);
    });
  }

  private record(projectId: string, itemId: string, result: NonNullable<TicketMove['result']>, note?: string) {
    return this.work.update(projectId, itemId, (i) => void (i.ticketMove && (i.ticketMove = { ...i.ticketMove, result, ...(note ? { note } : {}) })), { touch: false });
  }

  private async settle(projectId: string, itemId: string): Promise<void> {
    const { ticket, ticketMove: move } = await this.work.get(projectId, itemId);
    if (!ticket || !move || move.result) return;
    const until = Date.now() + this.timing.window;
    let now: TicketState | undefined;
    let error = '';
    for (;;) {
      try {
        now = (await this.linear.issue(ticket.id)).state;
        if (now.id !== move.from.id) break; // Linear (or someone) has moved it
      } catch (err) {
        error = message(err);
      }
      if (this.stopped) return;
      if (Date.now() >= until) break;
      await this.sleep(this.timing.every);
      if (this.stopped) return;
    }
    if (!now) return void (await this.record(projectId, itemId, 'failed', error));
    const wrote = now.id !== move.to.id;
    try {
      if (wrote) await this.linear.moveTo(ticket.id, move.to.id);
    } catch (err) {
      return void (await this.record(projectId, itemId, 'failed', message(err)));
    }
    await this.sleep(this.timing.recheck);
    // Read again even when stopping, if Linear answers: the write itself is done.
    const after = await this.linear.issue(ticket.id).then((t) => t.state, () => null);
    if (after && after.id !== move.to.id) return void (await this.record(projectId, itemId, 'failed', `It was set to ${move.to.name}, then changed to ${after.name}.`));
    await this.record(projectId, itemId, wrote ? 'moved' : 'already');
  }
}
