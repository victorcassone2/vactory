import { GitPullRequestArrow } from 'lucide-react';
import { useState } from 'react';
import type { CheckoutStatus } from '../../shared/api';
import { deriveStatus, isWorking, type SessionState } from '../../shared/session';
import type { WorkItem } from '../../shared/work';
import { openWork, startReview, toast, useStore } from '../lib/store';

/**
 * Start Review, next to Stop: the way into Review from a Work or Other session with something to
 * review. It changes the work's phase only; Claude keeps running and is sent nothing. Hidden where
 * there can be no review (not a git repository, the session has not run yet, or it refines a ticket
 * or improves the system, or it is a check of work that is back in Work); disabled, saying why, when
 * there is nothing to review yet. Work already in Review or further offers Open Review instead, or
 * Open Monitor once the pull request is open (a Monitor session's work is always there, M7).
 */
export function StartReview({ state, item, git }: { state: SessionState; item?: WorkItem; git: CheckoutStatus | null }) {
  const listedKind = useStore((s) => s.kinds[state.sessionId]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const kind = git?.review?.kind ?? listedKind;
  if (kind === 'refine' || kind === 'improve') return null;
  if (item && item.phase !== 'work') {
    // Once the pull request is open, the work is looked at in Monitor.
    const monitor = item.phase === 'pr';
    return (
      <button className="secondary" onClick={() => openWork(item)} title={monitor ? 'Open this pull request’s review comments in Monitor' : 'Open this work in Review'}>
        <GitPullRequestArrow size={12} /> {monitor ? 'Open Monitor' : 'Open Review'}
      </button>
    );
  }
  if (!git?.isRepo || !git.review || kind === 'check') return null;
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
    <div className="menu-anchor">
      <button
        className="secondary"
        disabled={!!blocked || busy}
        title={blocked ?? `Move this work into Review${branch ? ` (${branch})` : ''}: its diff, checks and pull request`}
        onClick={() => (working ? setConfirming(true) : void go())}
      >
        <GitPullRequestArrow size={12} /> Start Review
      </button>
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
