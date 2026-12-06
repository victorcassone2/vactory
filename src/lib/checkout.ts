import { useEffect, useState } from 'react';
import type { CheckoutStatus } from '../../shared/api';
import { api } from './api';

/** Requests in flight, so views asking for the same checkout at the same moment share one answer. */
const inFlight = new Map<string, Promise<CheckoutStatus>>();
function fetchCheckout(url: string): Promise<CheckoutStatus> {
  let p = inFlight.get(url);
  if (!p) {
    p = api<CheckoutStatus>(url).finally(() => inFlight.delete(url));
    inFlight.set(url, p);
  }
  return p;
}

/**
 * The working tree of the checkout a session works in: its worktree, or the project's own folder.
 * `review`: also what Start Review needs to know.
 */
export function useCheckout(projectId: string | null | undefined, sessionId: string, refreshKey?: unknown, review = false): [CheckoutStatus | null, () => void] {
  const [status, setStatus] = useState<CheckoutStatus | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    void fetchCheckout(`/projects/${projectId}/git?${sessionQuery(sessionId)}${review ? '&review=1' : ''}`).then(
      (g) => alive && setStatus(g),
      () => alive && setStatus(null),
    );
    return () => {
      alive = false;
    };
  }, [projectId, sessionId, refreshKey, review, n]);
  return [status, () => setN((x) => x + 1)];
}

/** Query string naming the session whose checkout a request is about. */
export const sessionQuery = (sessionId: string) => `session=${encodeURIComponent(sessionId)}`;
