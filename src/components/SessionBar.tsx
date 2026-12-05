/**
 * The open session's actions (and, only when it needs you, its status) at the right of the top bar.
 * The title is in the sidebar; the branch is under the message box.
 */
import { Ellipsis } from 'lucide-react';
import { useState } from 'react';
import { attentionOf, deriveStatus, isLive } from '../../shared/session';
import { api } from '../lib/api';
import { sessionTitle } from '../lib/format';
import { openTicket, presentStatus, toast, useStore } from '../lib/store';
import { flag } from './Observation';

export function SessionBar({ sessionId }: { sessionId: string }) {
  const state = useStore((s) => s.sessionStates[sessionId]);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const listed = useStore((s) => s.sessions.find((x) => x.sessionId === sessionId));
  const ticket = useStore((s) => s.tickets.links.find((l) => l.sessionId === sessionId));
  const [menu, setMenu] = useState(false);

  if (!state || !project) return <div className="session-bar" />;
  const p = presentStatus(deriveStatus(state), attentionOf(state));
  // Used to label a flagged observation; the same title the sidebar shows.
  const title = sessionTitle(listed?.title, state.title);
  const resumeCommand = `cd ${JSON.stringify(project.path)} && claude --resume ${sessionId}`;

  return (
    <div className="session-bar">
      {ticket ? (
        <button className="ticket-chip" title={`Started from ${ticket.identifier}${ticket.skill ? ` with /${ticket.skill}` : ''}. Open the ticket`} onClick={() => openTicket(ticket.identifier)}>
          {ticket.identifier} · {ticket.purpose === 'refine' ? 'Refine' : 'Work'}
        </button>
      ) : null}
      <span className="spacer" />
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
