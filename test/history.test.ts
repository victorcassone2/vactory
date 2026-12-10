/**
 * The browser's Back: going somewhere in Vactory is one step, however many parts of the page it changes, and
 * Back and Forward make no steps of their own, or the person could not get past them.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type Store = typeof import('../src/lib/store');
let store: Store;
const listeners: Record<string, () => void> = {};
const projects = [
  { id: 'p', name: 'p', path: '/p' },
  { id: 'q', name: 'q', path: '/q' },
];

/** A browser tab's history, for addresses that differ in their hash only. */
const tab = {
  entries: [''],
  at: 0,
  go(to: number) {
    tab.at = to;
    listeners.hashchange?.();
  },
};
/** Lets what the last event started finish: the browser handles one event at a time. */
const settle = () => new Promise((r) => setTimeout(r));
const act = async (fn: () => unknown) => {
  fn();
  await settle();
};
const back = () => act(() => tab.go(tab.at - 1));
const forward = () => act(() => tab.go(tab.at + 1));
const here = () => tab.entries[tab.at];

beforeAll(async () => {
  const g = globalThis as any;
  g.document = { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible', title: '' };
  g.localStorage = { getItem: () => null, setItem: () => {} };
  g.window = { addEventListener: (type: string, fn: () => void) => (listeners[type] = fn) };
  g.location = { pathname: '/', host: 'localhost', protocol: 'http:', get hash() { return here(); } };
  g.history = {
    pushState: (_: unknown, __: string, h: string) => void (tab.entries.splice(++tab.at), tab.entries.push(h)),
    replaceState: (_: unknown, __: string, h: string) => void (tab.entries[tab.at] = h),
  };
  g.WebSocket = class {
    static OPEN = 1; // this one never opens
  };
  const answer = (url: string) => (url.includes('/bootstrap') ? { projects, preferences: {}, claudeVersion: null, claudeAuth: null } : url.includes('/sessions?') ? { sessions: [], hasMore: false, waiting: [] } : []);
  g.fetch = async (url: string) => new Response(JSON.stringify(answer(String(url))), { headers: { 'content-type': 'application/json' } });
  store = await import('../src/lib/store');
  await store.boot();
  await settle();
});
beforeEach(() =>
  act(() => {
    store.selectProject('p');
    store.setWorkspace('overview');
    tab.entries = [here()];
    tab.at = 0;
  }),
);

describe('Back', () => {
  it('has a first page to return to', () => expect(tab.entries).toEqual(['#overview/p']));

  it('returns from each place in one step', async () => {
    for (const [go, hash] of [
      [() => store.showList('tickets'), '#work/p/tickets'],
      [() => store.openTicket('ENG-1'), '#work/p/tickets/ENG-1'],
      [() => store.showDrafts(), '#work/p/tickets/drafts'],
      [() => store.openReview('a'), '#work/p/review/a'],
      [() => store.openInPrs('b'), '#work/p/prs/b'],
      [() => store.goToSession('s1'), '#work/p/s1'],
      [() => store.showList('skills'), '#skills/p'],
      [() => store.selectSkill('skill:experimental:.claude/skills/x'), '#skills/p/skill%3Aexperimental%3A.claude%2Fskills%2Fx'],
      [() => store.goToObservation('o'), '#improve/p/o'],
    ] as const) {
      const steps = tab.entries.length;
      await act(go);
      expect([here(), tab.entries.length - steps]).toEqual([hash, 1]);
    }
    const went = [...tab.entries];
    while (tab.at) await back();
    expect(store.getState().workspace).toBe('overview');
    while (tab.at < went.length - 1) await forward();
    expect(store.getState()).toMatchObject({ workspace: 'improve', improve: { selectedId: 'o' } });
    expect(tab.entries).toEqual(went);
  });

  it('shows the list again, then what was before it', async () => {
    await act(() => store.showList('review'));
    await act(() => store.selectWorkItem('a'));
    await back();
    expect(store.getState()).toMatchObject({ workspace: 'work', workList: 'review', work: { selected: null } });
    await back();
    expect(store.getState().workspace).toBe('overview');
  });

  it('returns to the other project', async () => {
    await act(() => store.openReview('a'));
    await act(() => store.selectProject('q'));
    await back();
    expect(store.getState()).toMatchObject({ projectId: 'p', workList: 'review', work: { selected: 'a' } });
    await forward();
    expect(store.getState().projectId).toBe('q');
    expect(tab.entries).toEqual(['#overview/p', '#work/p/review/a', '#work/q/review']);
  });

  it('returns to a page of the merged pull requests, and from it', async () => {
    tab.entries = ['#work/p/prs', '#work/p/prs/merged/3', '#work/p/prs/b'];
    tab.at = 2;
    await back();
    expect(store.getState().work).toMatchObject({ selected: null, mergedPage: 3 });
    await back();
    expect(store.getState().work).toMatchObject({ selected: null, mergedPage: null });
    await act(() => store.openInPrs('b'));
    expect([here(), store.getState().work.mergedPage]).toEqual(['#work/p/prs/b', null]);
  });

  it('returns to PRs and to someone else’s pull request opened there; PRs in the navigation shows the list', async () => {
    await act(() => store.showList('prs'));
    expect(here()).toBe('#work/p/prs');
    // A row is a link: the browser makes the step.
    await act(() => (tab.entries.splice(tab.at + 1), tab.entries.push('#work/p/prs/open/12'), tab.go(tab.at + 1)));
    expect(store.getState().work).toMatchObject({ openNumber: 12, selected: null, mergedPage: null });
    await back();
    expect([here(), store.getState().work.openNumber]).toEqual(['#work/p/prs', null]);
    await forward();
    expect([here(), store.getState().work.openNumber]).toEqual(['#work/p/prs/open/12', 12]);
    await act(() => store.showList('prs'));
    expect([here(), store.getState().work.openNumber]).toEqual(['#work/p/prs', null]);
    await act(() => (tab.entries.splice(tab.at + 1), tab.entries.push('#work/p/prs/open/12'), tab.go(tab.at + 1)));
    await act(() => store.openInPrs('b')); // a piece of work's pull request is Mine's
    expect([here(), store.getState().work.openNumber]).toEqual(['#work/p/prs/b', null]);
  });

  it('shows PRs’ list for an address of the old Open PRs tab, or with no pull request number in it', async () => {
    for (const old of ['#work/p/prs/open', '#work/p/prs/open/abc']) {
      tab.entries = ['#overview/p', old];
      tab.at = 0;
      await forward();
      expect([store.getState().workList, store.getState().work.openNumber]).toEqual(['prs', null]);
    }
  });

  it('gets past an address that names nothing Vactory has', async () => {
    tab.entries = ['#overview/p', '#work/gone/review/a', '#work/p/tickets'];
    tab.at = 2;
    await back();
    expect([tab.at, tab.entries.length]).toEqual([1, 3]);
    await back();
    expect(here()).toBe('#overview/p');
  });
});

it('choosing the place already shown is no step', async () => {
  await act(() => store.showList('prs'));
  await act(() => store.showList('prs'));
  expect(tab.entries).toEqual(['#overview/p', '#work/p/prs']);
});
