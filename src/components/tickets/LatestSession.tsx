/**
 * Under a ticket's facts: the ticket's session that did something last, in this project (I6). Where the
 * work stands in one glance, its kind, status, when, and what Claude said last, and one click to it.
 */
import { useEffect, useState } from 'react';
import { isWorking } from '../../../shared/session';
import type { LatestTicketSession, TicketDetail } from '../../../shared/tickets';
import { ROLE_LABEL } from '../../../shared/work';
import { api } from '../../lib/api';
import { relativeTime, sessionTitle } from '../../lib/format';
import { goToSession, useStore } from '../../lib/store';
import { plainLine } from '../../lib/htmlAsText';
import { useSessionStatus } from '../SessionLine';
import { StatusDot } from '../StatusDot';

export function LatestSession({ ticket }: { ticket: TicketDetail }) {
  const projectId = useStore((s) => s.projectId);
  // Asked again when one of the ticket's sessions starts, changes status or ends a turn.
  const signal = useStore((s) =>
    s.tickets.links
      .filter((l) => l.ticketId === ticket.id)
      .map((l) => `${l.sessionId}:${s.statuses[l.sessionId]?.status ?? ''}:${s.statuses[l.sessionId]?.turnEndedAt ?? ''}`)
      .join('|'),
  );
  const [latest, setLatest] = useState<LatestTicketSession | null>(null);

  useEffect(() => {
    if (!projectId || !signal) return setLatest(null);
    let current = true;
    // A failed read leaves what is shown: the card is a glance, not a record.
    api<LatestTicketSession | null>(`/projects/${projectId}/tickets/${encodeURIComponent(ticket.id)}/latest-session`).then(
      (l) => current && setLatest(l),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [projectId, ticket.id, signal]);

  return latest ? <LatestCard latest={latest} /> : null;
}

/** "3 hr ago", "just now", or a date. */
function since(iso: string) {
  const rel = relativeTime(Date.parse(iso));
  return /ago$|^Just now$/.test(rel) ? rel.toLowerCase() : rel;
}

function LatestCard({ latest }: { latest: LatestTicketSession }) {
  const p = useSessionStatus(latest.sessionId);
  const st = useStore((s) => s.statuses[latest.sessionId]);
  const title = useStore((s) => sessionTitle(s.sessions.find((x) => x.sessionId === latest.sessionId)?.title, st?.title));
  const kind = `${latest.purpose === 'refine' ? 'Refine' : ROLE_LABEL[latest.purpose]}${latest.skill ? ` · /${latest.skill}` : ''}`;
  const when = st && isWorking(st.status) ? 'active now' : `last active ${since(latest.lastActivity)}`;
  const said = latest.excerpt ? plainLine(latest.excerpt) : '';
  return (
    <button className={`latest-session ${p.tone}`} onClick={() => void goToSession(latest.sessionId)} title={`Open “${title}”`}>
      <span className="latest-line">
        <span className="latest-label">Latest session</span>
        <span className="spacer" />
        <span className="latest-open">Open →</span>
      </span>
      <span className="latest-line">
        <StatusDot tone={p.tone} />
        <b>{kind}</b>
        <span className="latest-when">
          {p.label} · {when}
        </span>
      </span>
      {said ? <span className="latest-said">{said}</span> : null}
    </button>
  );
}
