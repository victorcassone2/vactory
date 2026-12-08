/**
 * The open session's work item or ticket, its actions (and, only when it needs you, its status) at
 * the right of the top bar. The title is in the sidebar; the branch and Start Review are by the
 * message box.
 */
import { Ellipsis } from 'lucide-react';
import { useState } from 'react';
import { attentionOf, deriveStatus, isLive } from '../../shared/session';
import { inReview, PHASE_LABEL, ROLE_LABEL, type WorkSessionRole } from '../../shared/work';
import { api } from '../lib/api';
import { sessionTitle } from '../lib/format';
import { newTicket } from '../lib/newTicket';
import { openTicket, openWork, presentStatus, toast, useStore } from '../lib/store';
import { canClose, canRemoveWorktree, canReopen, CloseWorkForm, removeItsWorktree, reopen } from './CloseWork';
import { CreatedTickets } from './NewTicket';
import { flag } from './Observation';
import { WorkTicketStatus } from './TicketStatus';

const ROLE: Record<WorkSessionRole, string> = { work: 'the work', 'follow-up': 'a follow-up', monitor: 'addressing review comments on the pull request', check: 'a check', improve: 'improving the system' };

export function SessionBar({ sessionId }: { sessionId: string }) {
  const state = useStore((s) => s.sessionStates[sessionId]);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const listed = useStore((s) => s.sessions.find((x) => x.sessionId === sessionId));
  const ticket = useStore((s) => s.tickets.links.find((l) => l.sessionId === sessionId));
  const item = useStore((s) => s.work.items.find((i) => i.sessions.some((x) => x.sessionId === sessionId)));
  const [menu, setMenu] = useState(false);
  const [closing, setClosing] = useState(false);
  // Until Start Review (and once closed without it) the work is only here, in its sessions: the chip leads to its ticket, if it has one.
  const here = !!item && !inReview(item);
  const ticketKey = here ? item.ticket?.identifier : undefined;
  const opens = here ? (ticketKey ? 'Open the ticket' : '') : `Open it in ${item?.phase === 'pr' ? 'Monitor' : 'Review'}`;

  if (!state || !project) return <div className="session-bar" />;
  const p = presentStatus(deriveStatus(state), attentionOf(state));
  // Used to label a flagged observation; the same title the sidebar shows.
  const title = sessionTitle(listed?.title, state.title);
  const resumeCommand = `cd ${JSON.stringify(project.path)} && claude --resume ${sessionId}`;

  return (
    <div className="session-bar">
      {item ? (
        <button className="ticket-chip" disabled={!opens} title={`This session is ${ROLE[item.sessions.find((x) => x.sessionId === sessionId)?.role ?? 'work']} of “${item.title || 'this work'}”. ${opens}`} onClick={() => (ticketKey ? openTicket(ticketKey) : openWork(item))}>
          {item.ticket?.identifier ?? 'Work'} · {item.waiting ? 'Waiting' : PHASE_LABEL[item.phase]}
        </button>
      ) : ticket ? (
        <button className="ticket-chip" title={`Started from ${ticket.identifier}${ticket.skill ? ` with /${ticket.skill}` : ''}. Open the ticket`} onClick={() => openTicket(ticket.identifier)}>
          {ticket.identifier} · {ticket.purpose === 'refine' ? 'Refine' : ROLE_LABEL[ticket.purpose]}
        </button>
      ) : null}
      <WorkTicketStatus ticket={item?.ticket ?? (ticket ? { id: ticket.ticketId } : undefined)} refresh={state.lastTurn?.ts} />
      <CreatedTickets match={(s) => s.kind === 'session' && s.sessionId === sessionId} />
      <span className="spacer" />
      {/* Quiet while things are normal (running, done); shown when the session needs you. */}
      {p.tone === 'amber' || p.tone === 'red' ? <span className={`tag ${p.tone}`}>{p.label}</span> : null}
      <div className="menu-anchor">
        <button className="icon-button" title="More" aria-label="More" onClick={() => setMenu(!menu)}>
          <Ellipsis size={16} />
        </button>
        {closing && item ? (
          <div className="menu confirm-pop" role="dialog" aria-label="Close this work?">
            <CloseWorkForm item={item} onDone={() => setClosing(false)} />
          </div>
        ) : null}
        {menu ? (
          <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
            {item && canClose(item) ? (
              <li>
                <button role="menuitem" onClick={() => (setMenu(false), setClosing(true))}>
                  <span>Close work…</span>
                  <span className="menu-hint">Done, without a pull request</span>
                </button>
              </li>
            ) : null}
            {item && canReopen(item) ? (
              <li>
                <button role="menuitem" onClick={() => (setMenu(false), void reopen(item))}>
                  <span>Reopen work</span>
                  <span className="menu-hint">You closed it; it goes back to Work</span>
                </button>
              </li>
            ) : null}
            {item && canRemoveWorktree(item) ? (
              <li>
                <button role="menuitem" onClick={() => (setMenu(false), void removeItsWorktree(item))}>
                  <span>Remove worktree</span>
                  <span className="menu-hint">Refused if anything would be lost. The branch is kept</span>
                </button>
              </li>
            ) : null}
            {item && (canClose(item) || canReopen(item) || canRemoveWorktree(item)) ? <li className="menu-separator" role="separator" /> : null}
            <li>
              <button role="menuitem" disabled={!state.items.length} onClick={() => (setMenu(false), newTicket({ source: { kind: 'session', sessionId }, from: `Session “${title}”` }))}>
                <span>Create ticket…</span>
                <span className="menu-hint">From this session, which goes on undisturbed</span>
              </button>
            </li>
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
