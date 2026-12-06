/**
 * The open session's actions (and, only when it needs you, its status) at the right of the top bar.
 * The title is in the sidebar; the branch is under the message box.
 */
import { Ellipsis, GitPullRequestArrow } from 'lucide-react';
import { useState } from 'react';
import { attentionOf, deriveStatus, isLive, isWorking, type SessionState } from '../../shared/session';
import { PHASE_LABEL, type WorkItem, type WorkSessionRole } from '../../shared/work';
import { api } from '../lib/api';
import { useCheckout } from '../lib/checkout';
import { sessionTitle } from '../lib/format';
import { openReview, openTicket, presentStatus, startReview, toast, useStore } from '../lib/store';
import { flag } from './Observation';

const ROLE: Record<WorkSessionRole, string> = { work: 'the work', 'follow-up': 'a follow-up', check: 'a check', improve: 'improving the system' };

export function SessionBar({ sessionId }: { sessionId: string }) {
  const state = useStore((s) => s.sessionStates[sessionId]);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const listed = useStore((s) => s.sessions.find((x) => x.sessionId === sessionId));
  const ticket = useStore((s) => s.tickets.links.find((l) => l.sessionId === sessionId));
  const item = useStore((s) => s.work.items.find((i) => i.sessions.some((x) => x.sessionId === sessionId)));
  const [menu, setMenu] = useState(false);

  if (!state || !project) return <div className="session-bar" />;
  const p = presentStatus(deriveStatus(state), attentionOf(state));
  // Used to label a flagged observation; the same title the sidebar shows.
  const title = sessionTitle(listed?.title, state.title);
  const resumeCommand = `cd ${JSON.stringify(project.path)} && claude --resume ${sessionId}`;

  return (
    <div className="session-bar">
      {item ? (
        <button className="ticket-chip" title={`This session is ${ROLE[item.sessions.find((x) => x.sessionId === sessionId)?.role ?? 'work']} of “${item.title || 'this work'}”. Open it in Review`} onClick={() => openReview(item.id)}>
          {item.ticket?.identifier ?? 'Work'} · {PHASE_LABEL[item.phase]}
        </button>
      ) : ticket ? (
        <button className="ticket-chip" title={`Started from ${ticket.identifier}${ticket.skill ? ` with /${ticket.skill}` : ''}. Open the ticket`} onClick={() => openTicket(ticket.identifier)}>
          {ticket.identifier} · {ticket.purpose === 'refine' ? 'Refine' : 'Work'}
        </button>
      ) : null}
      <span className="spacer" />
      <StartReview state={state} item={item} />
      {/* Quiet while things are normal (running, done); shown when the session needs you. */}
      {p.tone === 'amber' || p.tone === 'red' ? <span className={`tag ${p.tone}`}>{p.label}</span> : null}
      <div className="menu-anchor">
        <button className="icon-button" title="More" aria-label="More" onClick={() => setMenu(!menu)}>
          <Ellipsis size={16} />
        </button>
        {menu ? (
          <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
            <li>
              <button role="menuitem" onClick={() => (setMenu(false), flag({ kind: 'session', id: sessionId, label: title }))}>
                Flag observation…
              </button>
            </li>
            <li>
              <button
                role="menuitem"
                onClick={async () => {
                  setMenu(false);
                  await navigator.clipboard.writeText(resumeCommand).catch(() => {});
                  toast('Copied. Stop this session in Vactory before resuming it in a terminal.');
                }}
              >
                <span>Copy terminal resume command</span>
                <span className="menu-hint">claude --resume {sessionId.slice(0, 8)}…</span>
              </button>
            </li>
            <li>
              <button
                role="menuitem"
                disabled={!isLive(state)}
                onClick={async () => {
                  setMenu(false);
                  await api(`/sessions/${sessionId}/stop`, { method: 'POST' }).catch((e) => toast(e.message, 'error'));
                }}
              >
                <span>Stop Claude Code process</span>
                <span className="menu-hint">The conversation is kept; your next message resumes it</span>
              </button>
            </li>
          </ul>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Start Review, the way into Review from any session with something to review. It changes the
 * work's phase only; Claude keeps running and is sent nothing. Hidden where there can be no review
 * (not a git repository, or the session has not run yet); disabled, saying why, when there is
 * nothing to review yet.
 */
function StartReview({ state, item }: { state: SessionState; item?: WorkItem }) {
  const projectId = useStore((s) => s.projectId);
  const [git] = useCheckout(projectId, state.sessionId, `${state.lastTurn?.ts}|${item?.phase}`, true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (item && item.phase !== 'work') {
    return (
      <button className="secondary bordered tiny" onClick={() => openReview(item.id)}>
        <GitPullRequestArrow size={12} /> Open Review
      </button>
    );
  }
  if (!git?.isRepo || !git.review) return null;
  const working = isWorking(deriveStatus(state));
  const blocked = git.review.blocked;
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
      <button className="secondary bordered tiny" disabled={!!blocked || busy} title={blocked ?? 'Move this work into Review: its diff, checks and pull request'} onClick={() => (working ? setConfirming(true) : void go())}>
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
