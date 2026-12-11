/**
 * Review's status (each item's next step, design-pass.md): read while a page shows it, and again when work in
 * Review changes or one of its sessions changes state (a check finishing, asking, or a commit landing).
 */
import { useEffect } from 'react';
import { loadReviewStatus, useStore } from './store';

export function useReviewStatus() {
  const projectId = useStore((s) => s.projectId);
  const changed = useStore((s) =>
    s.work.items
      .filter((i) => i.phase === 'review')
      .map((i) => `${i.id}:${i.updatedAt}:${i.sessions.map((x) => `${s.statuses[x.sessionId]?.status ?? ''}${s.statuses[x.sessionId]?.turnEndedAt ?? ''}`).join(',')}`)
      .join('|'),
  );
  useEffect(() => {
    void loadReviewStatus();
  }, [projectId, changed]);
  // A commit made outside Vactory ends no session's turn: coming back to the window reads again.
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && void loadReviewStatus();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
}
