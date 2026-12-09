/**
 * Tickets, Review and Monitor are index pages. Choosing one in the navigation shows the list, whatever was
 * open there before; merged pull requests are in Monitor's only when asked for. A link to a piece of work opens it where the
 * link says, e.g. Monitor's to the change and checks, the one way to see work with an open pull request in Review.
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
let hash = '';

beforeAll(async () => {
  const g = globalThis as any;
  g.document ??= { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible', title: '' };
  g.localStorage ??= { getItem: () => null, setItem: () => {} };
  g.location ??= { pathname: '/', hash: '' };
  const write = (_: unknown, __: string, h: string) => void (hash = h);
  g.history ??= { replaceState: write, pushState: write };
  store = await import('../src/lib/store');
});
beforeEach(() => store.setState((s) => ({ projectId: 'p', workspace: 'work', workList: 'sessions', work: { ...s.work, items: Object.values(items), loaded: true, selected: null } })));

describe('what is shown when Tickets, Review or Monitor is chosen', () => {
  it('is the list, not the work or ticket that was open', () => {
    for (const [list, id] of [['review', 'reviewing'], ['monitor', 'open']] as const) {
      store.showList(list);
      store.selectWorkItem(id);
      expect(hash).toBe(`#work/p/${list}/${id}`);
      store.showList(list);
      expect(store.getState().work.selected).toBeNull();
      expect(hash).toBe(`#work/p/${list}`);
    }
    for (const open of [() => store.openTicket('ENG-1'), store.showDrafts]) {
      open();
      expect(hash).toMatch(/^#work\/p\/tickets\/(ENG-1|drafts)$/);
      store.showList('tickets');
      expect(store.getState().tickets).toMatchObject({ selected: null, drafts: false });
      expect(hash).toBe('#work/p/tickets');
    }
  });

  it('merged pull requests are hidden again each time one is chosen', () => {
    store.showList('monitor');
    store.setShowMerged(true);
    store.selectWorkItem('merged');
    expect(store.getState().work).toMatchObject({ showMerged: true, selected: 'merged' });
    store.showList('monitor');
    expect(store.getState().work).toMatchObject({ showMerged: false, selected: null });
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
