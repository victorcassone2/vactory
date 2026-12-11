import { describe, expect, it } from 'vitest';
import type { SessionListItem } from '../shared/api';
import type { PrActivity, PrComment, WorkItemListed } from '../shared/work';
import type { TicketSummary } from '../shared/tickets';
import { ACTIVITY_LABEL, activity, board, checkCounts, dayLabel, nowGroups, prNews, sessionRows, type LiveStatus } from '../src/lib/overview';

const P = 'proj1';
const NOW = Date.parse('2026-12-06T15:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function listed(id: string, over: Partial<SessionListItem> = {}): SessionListItem {
  return { sessionId: id, title: `Session ${id}`, lastModified: NOW - 60_000, status: 'idle', attention: null, live: false, kind: 'work', ...over };
}
function live(over: Partial<LiveStatus> = {}): LiveStatus {
  return { projectId: P, status: 'idle', attention: null, live: true, ...over };
}
function item(id: string, over: Partial<WorkItemListed> = {}): WorkItemListed {
  return {
    id,
    projectId: P,
    title: `Item ${id}`,
    createdAt: ago(300),
    updatedAt: ago(10),
    checkout: { kind: 'worktree', name: id, path: `/tmp/${id}`, baseRef: 'origin/main' },
    phase: 'work',
    history: [{ phase: 'work', at: ago(300), by: 'you' }],
    sessions: [{ sessionId: `s-${id}`, role: 'work', createdAt: ago(300) }],
    checks: [],
    findings: [],
    checkoutExists: true,
    ...over,
  };
}
const prOf = (state: 'merged' | 'closed') => ({ title: 'x', body: '', base: 'main', branch: 'b', draft: false, url: 'https://x/pull/7', number: 7, state });
function comment(id: string, author: string, minutesAgo: number, over: Partial<PrComment> = {}): PrComment {
  return { id, kind: 'comment', author, bot: false, you: false, createdAt: ago(minutesAgo), url: `https://x/${id}`, body: 'text', ...over };
}
function prActivity(comments: PrComment[]): PrActivity {
  return { pr: { number: 7, url: 'https://x/pull/7', title: '', author: '', branch: '', base: '', state: 'open', isDraft: false }, merge: { head: '', mergeable: 'yes', state: 'CLEAN', checks: [], checksTruncated: false, methods: ['merge'] }, comments, truncated: false, unpushed: null, baseMerged: null, readAt: ago(0) };
}
const ticket = (id: string, identifier: string): TicketSummary => ({
  id,
  identifier,
  title: identifier,
  url: '',
  state: { id: 'todo', name: 'Todo', type: 'unstarted', color: '#ccc' },
  priority: 0,
  priorityLabel: 'No priority',
  assignee: null,
  team: { key: 'ENG', name: 'Eng' },
  project: null,
  labels: [],
  updatedAt: ago(0),
  createdAt: ago(600),
  creatorId: null,
});

describe('Now: needs you, running, new', () => {
  it('lists a session that needs the person under Needs you whatever its kind, from live state or its recorded events (O1)', () => {
    // A refine session Vactory does not hold, waiting on a decision (recorded events), and a held check session with an abnormality.
    const rows = sessionRows(P, { held: live({ status: 'running', attention: 'abnormality' }) }, [listed('refine', { kind: 'refine', attention: 'decision' }), listed('held', { kind: 'check' })], {});
    const g = nowGroups(rows, () => false, []);
    expect(g.needsYou.map((r) => r.sessionId).sort()).toEqual(['held', 'refine']);
    expect(g.running).toEqual([]);
  });

  it('puts each session in at most one group: needs you, then running, then new (O2)', () => {
    const statuses = {
      waiting: live({ status: 'waiting_permission', attention: 'decision', turnEndedAt: ago(5) }),
      busy: live({ status: 'running', turnEndedAt: ago(5) }),
      background: live({ status: 'idle', background: 2, turnEndedAt: ago(5) }),
      done: live({ status: 'idle', turnEndedAt: ago(5) }),
      seen: live({ status: 'idle', turnEndedAt: ago(5) }),
    };
    const unread = new Set(['waiting', 'busy', 'background', 'done']);
    const g = nowGroups(sessionRows(P, statuses, [], {}), (id) => unread.has(id), []);
    expect(g.needsYou.map((r) => r.sessionId)).toEqual(['waiting']);
    expect(g.running.map((r) => r.sessionId).sort()).toEqual(['background', 'busy']);
    expect(g.fresh.map((r) => r.sessionId)).toEqual(['done']);
    const all = [...g.needsYou, ...g.running, ...g.fresh].map((r) => r.sessionId);
    expect(new Set(all).size).toBe(all.length);
  });

  it('only counts sessions of the current project', () => {
    const rows = sessionRows(P, { mine: live(), theirs: live({ projectId: 'other', attention: 'decision' }) }, [], {});
    expect(rows.map((r) => r.sessionId)).toEqual(['mine']);
  });

  it('prefers Vactory live state over what the list read, and the list title over the first prompt', () => {
    const [r] = sessionRows(P, { a: live({ status: 'running', title: 'first prompt' }) }, [listed('a', { status: 'idle', title: 'Generated title', kind: 'refine', about: { identifier: 'ENG-1' } })], {});
    expect(r).toMatchObject({ status: 'running', title: 'Generated title', kind: 'refine' });
    const [n] = sessionRows(P, { b: live({ title: 'first prompt' }) }, [], { b: 'check' });
    expect(n).toMatchObject({ title: 'first prompt', kind: 'check' });
  });

  it('counts new comments as the navigation does: others, after the last look, not from hidden authors (O3)', () => {
    const pr = item('pr', { phase: 'pr', prComments: { seenAt: ago(60), used: [] } });
    const a = prActivity([
      comment('old', 'alice', 90), // before the last look
      comment('new', 'alice', 30),
      comment('bot', 'linear-code', 20, { bot: true }), // hidden
      comment('mine', 'me', 10, { you: true }),
      comment('thread', 'coderabbitai', 120, { kind: 'thread', thread: { path: 'a.rb', resolved: false, outdated: false, replies: [{ author: 'bob', bot: false, you: false, createdAt: ago(5), url: '', body: 'reply' }] } }),
    ]);
    const news = prNews([pr, item('review', { phase: 'review' })], { pr: a, review: a }, ['linear-code']);
    expect(news).toHaveLength(1); // only open pull requests
    expect(news[0].count).toBe(2); // "new", and the thread with bob's later reply
    expect(news[0].at).toBe(NOW - 5 * 60_000);
  });
});

describe('the board', () => {
  it('keeps unknown tickets unknown, not zero (O4)', () => {
    expect(board([], null).upNext).toBeNull();
    expect(board([], []).upNext).toEqual([]);
  });

  it('lists tickets with no work item as up next', () => {
    const t = [ticket('t1', 'ENG-1'), ticket('t2', 'ENG-2'), ticket('t3', 'ENG-3')];
    const items = [item('a', { ticket: { id: 't1', identifier: 'ENG-1' } }), item('b', { phase: 'done', ticket: { id: 'other-id', identifier: 'ENG-2' } })];
    expect(board(items, t).upNext!.map((x) => x.identifier)).toEqual(['ENG-3']);
  });

  it('leaves out work whose worktree was never created, and done work older than a week', () => {
    const b = board(
      [
        item('started'),
        item('never', { checkoutExists: false }),
        item('r', { phase: 'review' }),
        item('p', { phase: 'pr' }),
        item('merged', { phase: 'done', pr: prOf('merged'), history: [{ phase: 'done', at: ago(60), by: 'github' }] }),
        item('merged before', { phase: 'done', pr: prOf('merged'), history: [{ phase: 'done', at: ago(60 * 24 * 8), by: 'github' }] }),
        item('closed, as its pull request', { phase: 'done', pr: prOf('closed'), history: [{ phase: 'review', at: ago(70), by: 'github' }, { phase: 'done', at: ago(60), by: 'you' }] }),
        item('closed without one', { phase: 'done', history: [{ phase: 'review', at: ago(70), by: 'you' }, { phase: 'done', at: ago(60), by: 'you' }] }),
      ],
      [],
      NOW,
    );
    expect(b.inWork.map((i) => i.id)).toEqual(['started']);
    expect(b.inReview.map((i) => i.id)).toEqual(['r']);
    expect(b.prs.map((i) => i.id)).toEqual(['p']);
    expect(b.mergedThisWeek.map((i) => i.id)).toEqual(['merged']);
  });

  it('counts checks by how they came out, not read counting as pending', () => {
    const check = (id: string) => ({ id, skill: id, sessionId: id, startedAt: ago(5), code: { head: 'h', tree: 't' } });
    const o = (checkId: string, verdict: 'passed' | 'issues' | null) => ({ checkId, skill: 's', verdict, stale: false });
    const checks = [check('a'), check('b'), check('c'), check('d'), check('e')];
    expect(checkCounts({ checks }, { checks: [o('a', 'passed'), o('b', 'issues'), o('c', null), o('d', 'passed')] })).toEqual({ passed: 2, issues: 1, pending: 2 });
    expect(checkCounts({ checks }, undefined)).toEqual({ passed: 0, issues: 0, pending: 5 });
  });
});

describe('activity', () => {
  it('is newest first, groups comments per author, lists reviews one by one, and skips work that never started', () => {
    const pr = item('pr', {
      phase: 'pr',
      pr: { title: 't', body: '', base: 'main', branch: 'b', draft: false, number: 7, url: 'https://x/pull/7', state: 'open' },
      history: [
        { phase: 'work', at: ago(300), by: 'you' },
        { phase: 'pr', at: ago(100), by: 'you' },
      ],
    });
    const a = prActivity([
      comment('c1', 'coderabbitai', 50, { kind: 'thread', bot: true }),
      comment('c2', 'coderabbitai', 40, { kind: 'thread', bot: true }),
      comment('r1', 'bob', 30, { kind: 'review', review: { state: 'CHANGES_REQUESTED' } }),
      comment('mine', 'me', 20, { you: true }),
    ]);
    const entries = activity({
      items: [pr, item('never', { checkoutExists: false })],
      prActivity: { pr: a },
      hidden: [],
      observations: [{ id: 'o1', projectId: P, createdAt: ago(10), updatedAt: ago(10), title: 'Skipped the spec', source: 'code-review', status: 'observed', artifacts: [], investigation: {}, sessions: [] }],
      sessions: sessionRows(P, {}, [listed('s1', { lastModified: NOW - 15 * 60_000, kind: 'refine', about: { identifier: 'ENG-9' }, gitBranch: 'staging' }), listed('busy', { status: 'running' })], {}),
    });
    expect(entries.map((e) => e.title)).toEqual([
      'Skipped the spec',
      'Session s1',
      'bob requested changes on #7',
      'coderabbitai commented on #7',
      'Pull request #7 opened',
      'Work started',
    ]);
    expect(entries.find((e) => e.type === 'comments')).toMatchObject({ detail: '2 comments · Item pr', at: NOW - 40 * 60_000 });
    // Each entry says what it is about; a session its kind and where it worked, never how it ended unless Vactory saw it.
    expect(entries.map((e) => ACTIVITY_LABEL[e.type])).toEqual(['Observation', 'Session', 'Pull request', 'Pull request', 'Work', 'Work']);
    expect(entries.find((e) => e.type === 'run')!.detail).toBe('Refine · ENG-9 · on staging');
    for (let i = 1; i < entries.length; i++) expect(entries[i - 1].at).toBeGreaterThanOrEqual(entries[i].at);
  });

  it('says how a session ended only when Vactory saw it', () => {
    const rows = sessionRows(P, { failed: live({ status: 'error', turnEndedAt: ago(3) }), stopped: live({ status: 'interrupted', turnEndedAt: ago(2) }) }, [listed('quiet', { checkout: { name: 'cha-1367-search' } })], {});
    const detail = (id: string) => activity({ items: [], prActivity: {}, hidden: [], observations: [], sessions: rows }).find((e) => e.key === `${id}:run`)!;
    expect(detail('failed')).toMatchObject({ detail: 'Ended with an error', tone: 'red' });
    expect(detail('stopped').detail).toBe('Interrupted');
    expect(detail('quiet').detail).toBe('cha-1367-search');
  });

  it('labels days Today and Yesterday in local time', () => {
    const noon = new Date(2026, 11, 6, 12).getTime();
    expect(dayLabel(new Date(2026, 11, 6, 0, 5).getTime(), noon)).toBe('Today');
    expect(dayLabel(new Date(2026, 11, 5, 23, 55).getTime(), noon)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 11, 1, 9).getTime(), noon)).not.toMatch(/Today|Yesterday/);
  });
});
