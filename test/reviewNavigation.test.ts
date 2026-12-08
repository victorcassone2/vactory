/**
 * Review and Monitor share which work is selected. Choosing either in the navigation shows only work that is
 * there now: work that moved on is shown where it is, and done work only when asked for. Monitor's link to the change and checks is the one
 * way to see work with an open pull request in Review.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WorkItemListed } from '../shared/work';

type Store = typeof import('../src/lib/store');
let store: Store;
const at = '2026-01-01T00:00:00Z';
const moved = (...phases: WorkItemListed['phase'][]) => phases.map((phase) => ({ phase, at, by: 'you' as const }));
const pr = (state: 'open' | 'closed' | 'merged') => ({ title: 'x', body: '', base: 'staging', branch: 'b', draft: false, url: 'https://github.com/acme/shop/pull/1', number: 1, state });
const item = (id: string, over: Partial<WorkItemListed>) => ({ id, projectId: 'p', title: id, createdAt: at, updatedAt: at, checkout: { kind: 'worktree', name: id, path: `/${id}`, baseRef: 'origin/staging' }, sessions: [], checks: [], findings: [], checkoutExists: true, history: moved('work', 'review'), phase: 'review', ...over }) as unknown as WorkItemListed;

const items = {
  reviewing: item('reviewing', {}),
  waiting: item('waiting', { waiting: { on: 'product', since: at } as any }),
  open: item('open', { phase: 'pr', pr: pr('open'), history: moved('work', 'review', 'pr') }),
  backInReview: item('backInReview', { pr: pr('closed'), history: moved('work', 'review', 'pr', 'review') }),
  merged: item('merged', { phase: 'done', pr: pr('merged'), history: [...moved('work', 'review', 'pr'), { phase: 'done', at, by: 'github' }] }),
  working: item('working', { phase: 'work', history: moved('work') }),
};
/** What is shown after choosing `list` in the navigation with `id` selected. */
const choose = (list: 'review' | 'monitor', id: string) => {
  store.setState((s) => ({ work: { ...s.work, selected: id } }));
  store.showList(list);
  return store.getState().work.selected;
};
let hash = '';

beforeAll(async () => {
  const g = globalThis as any;
  g.document ??= { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible', title: '' };
  g.localStorage ??= { getItem: () => null, setItem: () => {} };
  g.location ??= { pathname: '/', hash: '' };
  g.history ??= { replaceState: (_: unknown, __: string, h: string) => void (hash = h) };
  store = await import('../src/lib/store');
});
beforeEach(() => store.setState((s) => ({ projectId: 'p', workspace: 'work', workList: 'sessions', work: { ...s.work, items: Object.values(items), loaded: true, selected: null } })));

describe('the selected work, when Review or Monitor is chosen', () => {
  it('Review keeps work in review, and lets go of work that is in Monitor, done or back in Work', () => {
    for (const id of ['reviewing', 'waiting', 'backInReview']) expect(choose('review', id)).toBe(id);
    for (const id of ['open', 'merged', 'working']) expect(choose('review', id)).toBeNull();
    expect(hash).toBe('#work/p/review');
  });

  it('Monitor keeps open pull requests, and lets go of merged ones and work that is in Review', () => {
    expect(choose('monitor', 'open')).toBe('open');
    for (const id of ['merged', 'reviewing', 'waiting', 'backInReview', 'working']) expect(choose('monitor', id)).toBeNull();
  });

  it('finished work is hidden again each time a list is opened', () => {
    store.showList('review');
    store.setShowDone(true);
    store.selectWorkItem('merged');
    expect(store.getState().work).toMatchObject({ showDone: true, selected: 'merged' });
    store.showList('monitor');
    expect(store.getState().work).toMatchObject({ showDone: false, selected: null });
  });

  it('done work opens from a link to it, e.g. in the Overview’s activity', () => {
    store.openMonitor('merged');
    expect(store.getState()).toMatchObject({ workList: 'monitor', work: { selected: 'merged' } });
  });

  it('Monitor’s link still opens the change and checks in Review, until Review is chosen again', () => {
    store.openReview('open');
    expect(store.getState()).toMatchObject({ workList: 'review', work: { selected: 'open' } });
    expect(hash).toBe('#work/p/review/open');
    store.showList('review');
    expect(store.getState().work.selected).toBeNull();
  });

  it('a created pull request takes the person to Monitor, unless they have gone elsewhere', () => {
    const created = (from: Partial<ReturnType<Store['getState']>>, selected: string) => {
      store.setState((s) => ({ ...from, work: { ...s.work, selected } }));
      store.followToMonitor('open');
      const { workspace, workList, work } = store.getState();
      return [workspace, workList, work.selected];
    };
    expect(created({ workList: 'review' }, 'open')).toEqual(['work', 'monitor', 'open']);
    expect(created({ workList: 'review' }, 'reviewing')).toEqual(['work', 'review', 'reviewing']);
    expect(created({ workList: 'sessions' }, 'open')).toEqual(['work', 'sessions', 'open']);
    expect(created({ workspace: 'overview', workList: 'review' }, 'open')).toEqual(['overview', 'review', 'open']);
  });
});
