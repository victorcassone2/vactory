/**
 * Work › Sessions is in the order the person opened sessions there, most recently opened first; sessions never
 * opened follow by last activity (the server sorts them). Opening a session puts it first at once; activity
 * changes a row's time, not its place.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { SessionListItem } from '../shared/api';

type Store = typeof import('../src/lib/store');
let store: Store;
const requests: { method: string; url: string }[] = [];

beforeAll(async () => {
  const g = globalThis as any;
  g.document = { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible', title: '' };
  g.localStorage = { getItem: () => null, setItem: () => {} };
  g.location = { pathname: '/', hash: '' };
  g.history = { pushState: () => {}, replaceState: () => {} };
  g.fetch = async (url: string, init?: { method?: string }) => {
    requests.push({ method: init?.method ?? 'GET', url: String(url) });
    const body = String(url).includes('/sessions?') ? { sessions: [], hasMore: false, waiting: [] } : { ok: true };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  };
  store = await import('../src/lib/store');
});

const row = (sessionId: string, minutesAgo: number): SessionListItem => ({ sessionId, title: sessionId, lastModified: Date.now() - minutesAgo * 60_000, status: 'idle', attention: null, live: false, kind: 'other' });
const status = (sessionId: string, s: 'idle' | 'running' | 'completed') => ({ type: 'status' as const, projectId: 'p', sessionId, status: s, attention: null, live: true });
const ids = () => store.getState().sessions.map((s) => s.sessionId);

describe('the session list between reads', () => {
  it('a session that starts running says just now, and stays where it is', () => {
    store.setState({ projectId: 'p', sessions: [row('a', 1), row('b', 51), row('c', 56), row('d', 180)], statuses: {} });
    store.onMessage(status('c', 'idle')); // the page learns its status: not activity
    const before = Date.now();
    store.onMessage(status('c', 'running')); // the person sent a message, or ran a command
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    expect(store.getState().sessions[2].lastModified).toBeGreaterThanOrEqual(before);
    expect(store.getState().sessions[3].lastModified).toBeLessThan(before);
  });

  it('a session opened goes first, the others keep their order, and the server is told', async () => {
    store.setState({ projectId: 'p', sessions: [row('a', 1), row('b', 51), row('c', 56)], statuses: {} });
    requests.length = 0;
    await store.openSession('c');
    expect(ids()).toEqual(['c', 'a', 'b']);
    expect(requests).toEqual([{ method: 'POST', url: '/api/projects/p/sessions/c/viewed' }]);
    // Opening the first one again changes nothing on the page.
    const list = store.getState().sessions;
    await store.openSession('c');
    expect(store.getState().sessions).toBe(list);
  });

  it('a session opened that the list does not have yet is told to the server before the list is read again', async () => {
    store.setState({ projectId: 'p', sessions: [row('a', 1)], statuses: {} });
    requests.length = 0;
    await store.openSession('zz');
    expect(requests.map((r) => r.method)).toEqual(['POST', 'GET']);
    expect(requests[1].url).toContain('order=viewed');
  });

  it('activity in a session not in the list is left to the next read', () => {
    const list = [row('a', 1), row('b', 5)];
    expect(store.activeNow(list, 'zz')).toBe(list);
  });
});
