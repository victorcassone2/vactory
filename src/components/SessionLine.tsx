/** One session in a list of sessions tied to something (a ticket, a piece of work): its live status, and a way to open it. */
import { relativeTime, sessionTitle } from '../lib/format';
import { goToSession, presentStatus, useStore } from '../lib/store';
import { StatusDot } from './StatusDot';

/** The session's live status, or idle while Vactory holds nothing for it. */
export function useSessionStatus(sessionId: string) {
  const st = useStore((s) => s.statuses[sessionId]);
  return presentStatus(st?.status ?? 'idle', st?.attention ?? null, st?.background);
}

/** A side panel's sessions, newest first (by when each started). */
export const byNewestStart = <T extends { createdAt: string }>(list: T[]): T[] => [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export function SessionLine({ sessionId, label, createdAt }: { sessionId: string; label: string; createdAt: string }) {
  const p = useSessionStatus(sessionId);
  const title = useStore((s) => sessionTitle(s.sessions.find((x) => x.sessionId === sessionId)?.title, s.statuses[sessionId]?.title));
  return (
    <button className="statusline" onClick={() => void goToSession(sessionId)} title={title}>
      <span className="label">
        <span className="flex">
          <StatusDot tone={p.tone} /> {label}
        </span>
        <span className="detail">
          {p.label} · started {relativeTime(Date.parse(createdAt)).toLowerCase()}
        </span>
      </span>
      <span className="value">Open ↗</span>
    </button>
  );
}
