import { ChevronDown, GitPullRequestArrow, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import type { CheckoutStatus } from '../../shared/api';
import { deriveStatus, isWorking, type SessionState } from '../../shared/session';
import { inReview, type WorkItem } from '../../shared/work';
import { openReview, openWork, startReview, toast, useStore, waitForConfirmation } from '../lib/store';

/**
 * Start Review, next to Stop: the way into Review from a Work or Other session with something to
 * review. It changes the work's phase only; Claude keeps running and is sent nothing. Hidden where
 * there can be no review (not a git repository, the session has not run yet, or it refines a ticket
 * or improves the system, or it is a check of work that is back in Work); disabled, saying why, when
 * there is nothing to review yet. Work already in Review or further offers Open Review instead, or
 * Open Monitor once the pull request is open (a Monitor session's work is always there, M7). Work closed
 * straight from Work never got to Review, so it offers neither: it can be reopened from the … menu.
 *
 * The arrow next to it offers Wait for confirmation, for work that may be finished but needs someone
 * else's answer. It needs nothing to review, so it is there when Start Review cannot be used.
 */
export function StartReview({ state, item, git }: { state: SessionState; item?: WorkItem; git: CheckoutStatus | null }) {
  const listedKind = useStore((s) => s.kinds[state.sessionId]);
  const [confirming, setConfirming] = useState(false);
  const [waiting, setWaiting] = useState<'menu' | 'form' | null>(null);
  const [busy, setBusy] = useState(false);
  const kind = git?.review?.kind ?? listedKind;
  if (kind === 'refine' || kind === 'improve') return null;
  if (item && item.phase !== 'work') {
    if (!inReview(item)) return null;
    // Once the pull request is open, the work is looked at in Monitor.
    const monitor = item.phase === 'pr';
    return (
      <button className="secondary" onClick={() => openWork(item)} title={monitor ? 'Open this pull request’s review comments in Monitor' : 'Open this work in Review'}>
        <GitPullRequestArrow size={12} /> {monitor ? 'Open Monitor' : 'Open Review'}
      </button>
    );
  }
  if (kind === 'check') return null;
  // Work Vactory has a record of, once Claude has done something in it.
  const canWait = !!item && !!state.lastTurn;
  if (!git?.isRepo || !git.review) {
    return canWait ? (
      <div className="menu-anchor">
        <button className="secondary" onClick={() => setWaiting('form')} title="It may be finished, but someone else has to say so">
          Wait for confirmation
        </button>
        {waiting ? <WaitForm item={item} onClose={() => setWaiting(null)} /> : null}
      </div>
    ) : null;
  }
  const working = isWorking(deriveStatus(state));
  const { blocked, branch } = git.review;
  async function go() {
    setConfirming(false);
    setBusy(true);
    try {
      await startReview(state.sessionId);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="menu-anchor start-review">
      <button
        className="secondary"
        disabled={!!blocked || busy}
        title={blocked ?? `Move this work into Review${branch ? ` (${branch})` : ''}: its diff, checks and pull request${item?.ticket ? `. ${item.ticket.identifier} moves to review in Linear, unless it is already further` : ''}`}
        onClick={() => (working ? setConfirming(true) : void go())}
      >
        <GitPullRequestArrow size={12} /> Start Review
      </button>
      {canWait ? (
        <button className="icon-button start-review-more" aria-label="Other ways to finish this step" aria-haspopup="menu" aria-expanded={waiting === 'menu'} title="Wait for confirmation…" onClick={() => setWaiting(waiting ? null : 'menu')}>
          <ChevronDown size={13} />
        </button>
      ) : null}
      {waiting === 'menu' ? (
        <ul className="menu" role="menu" onMouseLeave={() => setWaiting(null)}>
          <li>
            <button role="menuitem" onClick={() => setWaiting('form')}>
              <span>Wait for confirmation…</span>
              <span className="menu-hint">It may be finished, but someone else has to say so</span>
            </button>
          </li>
        </ul>
      ) : null}
      {waiting === 'form' && item ? <WaitForm item={item} onClose={() => setWaiting(null)} /> : null}
      {confirming ? (
        <div className="menu confirm-pop" role="dialog" aria-label="Review now?">
          <p>Claude is still working in this session. Review now? Checks will show as stale if the code changes.</p>
          <div className="flex">
            <span className="spacer" />
            <button className="secondary tiny" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button className="primary tiny" onClick={() => void go()}>
              Review now
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** What the work waits for. It then leaves Work for its own group in Review. */
function WaitForm({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const [on, setOn] = useState('');
  const [busy, setBusy] = useState(false);
  async function wait() {
    setBusy(true);
    try {
      await waitForConfirmation(item.id, on);
      openReview(item.id);
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(false);
    }
  }
  return (
    <div className="menu confirm-pop wait-form" role="dialog" aria-label="Wait for confirmation">
      <p>
        <b>What is it waiting for?</b>
      </p>
      <textarea className="field" rows={3} autoFocus value={on} onChange={(e) => setOn(e.target.value)} placeholder="Who has to confirm what, with links" aria-label="What it is waiting for" />
      <p className="small">It moves to Review, under Waiting for confirmation.{item.ticket ? ` ${item.ticket.identifier} stays where it is in Linear.` : ''}</p>
      <div className="flex">
        <span className="spacer" />
        <button className="secondary tiny" onClick={onClose}>
          Cancel
        </button>
        <button className="primary tiny" disabled={busy || !on.trim()} onClick={() => void wait()}>
          {busy ? <LoaderCircle size={12} className="spin" /> : null} Wait
        </button>
      </div>
    </div>
  );
}
