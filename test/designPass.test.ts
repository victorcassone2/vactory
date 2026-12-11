/**
 * The design pass's rules that are logic, not looks (docs/plans/design-pass.md): a check's verdict follows from
 * its fixes (V1) and carries whether it is out of date (V2); the newest run of a skill is the one that counts;
 * each item's next step comes in the order it should be done; and Monitor's titles and trends.
 */
import { describe, expect, it } from 'vitest';
import { parseAddressed } from '../shared/fixes';
import { dailyEvents, releaseDoubts, splitTitle } from '../shared/monitor';
import { checkOutcome, latestChecks, prNextStep, reviewNextStep, type CheckOutcome, type PrActivity, type ReviewStatus } from '../shared/work';

const check = (id: string, skill = 's', startedAt = '2026-12-10T10:00:00Z', resolved: string[] = []) => ({ id, skill, startedAt, resolved: resolved.map((key) => ({ key, at: startedAt })) });
const finished = (fixes: { key: string; problem: string }[] | null) => ({ finished: true, run: { state: 'finished' as const }, fixes });

describe('a check’s outcome (V1, V2)', () => {
  it('has issues while a fix is open, and passes once none is', () => {
    const fixes = [
      { key: 'a', problem: 'A' },
      { key: 'b', problem: 'B' },
    ];
    expect(checkOutcome(check('c'), finished(fixes), false)).toMatchObject({ fixes: { open: 2, total: 2 }, verdict: 'issues' });
    expect(checkOutcome(check('c', 's', 't', ['a']), finished(fixes), false)).toMatchObject({ fixes: { open: 1, total: 2 }, verdict: 'issues' });
    expect(checkOutcome(check('c', 's', 't', ['a', 'b']), finished(fixes), false)).toMatchObject({ fixes: { open: 0, total: 2 }, verdict: 'passed' });
    expect(checkOutcome(check('c'), finished([]), false)).toMatchObject({ fixes: { open: 0, total: 0 }, verdict: 'passed' });
  });

  it('has no verdict without a fix list, before it finished, or before its report is read', () => {
    expect(checkOutcome(check('c'), finished(null), false)).toMatchObject({ fixes: null, verdict: null });
    expect(checkOutcome(check('c'), { finished: false, run: { state: 'running' }, fixes: undefined }, false)).toEqual({ checkId: 'c', skill: 's', state: 'running', verdict: null, stale: false });
    expect(checkOutcome(check('c'), undefined, false)).toEqual({ checkId: 'c', skill: 's', verdict: null, stale: false });
  });

  it('says it is out of date whatever it found', () => expect(checkOutcome(check('c'), finished([]), true)).toMatchObject({ verdict: 'passed', stale: true }));
});

describe('the newest run of each skill', () => {
  it('counts, newest first; earlier runs drop out', () => {
    const runs = [check('a1', 'a', '2026-12-10T09:00:00Z'), check('b1', 'b', '2026-12-10T09:30:00Z'), check('a2', 'a', '2026-12-10T10:00:00Z')];
    expect(latestChecks(runs).map((c) => c.id)).toEqual(['a2', 'b1']);
  });
});

describe('Review’s next step', () => {
  const o = (over: Partial<CheckOutcome> = {}): CheckOutcome => ({ checkId: 'c', skill: 's', state: 'finished', fixes: { open: 0, total: 0 }, verdict: 'passed', stale: false, ...over });
  const item = (over: object = {}) => ({ checks: [check('c')], findings: [], ...over }) as unknown as Parameters<typeof reviewNextStep>[0];
  const status = (over: Partial<ReviewStatus> = {}): ReviewStatus => ({ itemId: 'w', uncommitted: 0, ahead: 2, checks: [o()], ...over });
  const label = (i = item(), s: ReviewStatus | undefined = status()) => reviewNextStep(i, s)?.label;

  it('goes in the order it should be done', () => {
    expect(label(item({ waiting: { since: 't', on: 'the client' } }))).toBe('Waiting: the client');
    expect(reviewNextStep(item(), undefined)).toBeNull();
    expect(label(item(), status({ uncommitted: 3, checks: [o({ stale: true, fixes: { open: 1, total: 1 } })] }))).toBe('Commit 3 files');
    expect(label(item(), status({ checks: [o({ state: 'waiting', fixes: undefined, verdict: null })] }))).toBe('A check asks you something');
    expect(label(item(), status({ checks: [o({ state: 'running', fixes: undefined, verdict: null }), o()] }))).toBe('Checks running, 1 of 2');
    expect(label(item(), status({ checks: [o({ stale: true, fixes: { open: 2, total: 2 }, verdict: 'issues' })] }))).toBe('Run the checks again');
    expect(label(item({ findings: [{ id: 'n', status: 'open', text: 'x', source: 'human-review', createdAt: 't' }] }), status({ checks: [o({ fixes: { open: 2, total: 3 }, verdict: 'issues' })] }))).toBe('Decide on 3 fixes');
    expect(label(item(), status({ checks: [o({ state: 'error', fixes: undefined, verdict: null })] }))).toBe('A check stopped before it finished');
    expect(label(item(), status({ checks: [o({ fixes: null, verdict: null })] }))).toBe('Read a report with no fix list');
    expect(label(item({ checks: [] }), status({ checks: [] }))).toBe('Run a check');
    expect(label(item(), status({ ahead: 0 }))).toBe('Nothing committed yet');
    expect(reviewNextStep(item(), status())).toEqual({ label: 'Ready for a pull request', tone: 'green' });
  });

  it('does not count a fix the person recorded as a finding twice (it is a check’s fix, not a note)', () =>
    expect(label(item({ findings: [{ id: 'f', status: 'open', text: 'x', source: 'check', checkId: 'c', fixKey: 'k', createdAt: 't' }] }), status({ checks: [o({ fixes: { open: 1, total: 1 }, verdict: 'issues' })] }))).toBe('Decide on 1 fix'));
});

describe('a pull request’s next step', () => {
  const a = (over: { pr?: object; merge?: object; comments?: object[]; unpushed?: number | null } = {}) =>
    ({
      pr: { number: 1, url: 'u', title: 't', author: 'me', branch: 'b', base: 'main', state: 'open', isDraft: false, reviewDecision: 'APPROVED', ...over.pr },
      merge: { head: 'h', mergeable: 'yes', state: 'CLEAN', methods: ['squash'], checks: [{ name: 'ci', state: 'passed', said: '' }], ...over.merge },
      comments: over.comments ?? [],
      unpushed: over.unpushed === undefined ? 0 : over.unpushed,
    }) as unknown as Pick<PrActivity, 'pr' | 'merge' | 'comments' | 'unpushed'>;
  const thread = { id: 't', kind: 'thread', thread: { resolved: false } };
  const label = (x: ReturnType<typeof a>, local?: Parameters<typeof prNextStep>[1]) => prNextStep(x, local).label;

  it('says the one thing it needs, comments and code first, Merge last', () => {
    expect(label(a({ comments: [thread, { ...thread, id: 'u' }] }))).toBe('Address 2 comments');
    expect(label(a(), { uncommitted: 1, working: 0 })).toBe('Commit 1 file');
    expect(label(a({ unpushed: 2 }))).toBe('Push 2 commits');
    expect(label(a({ merge: { checks: [{ name: 'ci', state: 'failed', said: '' }] } }))).toBe('Fix 1 failing check');
    expect(label(a({ merge: { mergeable: 'conflicts', state: 'DIRTY' } }))).toBe('Resolve conflicts with main');
    expect(label(a({ merge: { state: 'BEHIND' } }))).toBe('Update from main');
    expect(label(a({ merge: { checks: [{ name: 'ci', state: 'running', said: '' }] } }))).toBe('CI running');
    expect(label(a(), { uncommitted: 0, working: 1 })).toBe('A session is working on it');
    expect(label(a({ pr: { isDraft: true } }))).toBe('Mark ready for review');
    expect(prNextStep(a())).toEqual({ label: 'Merge into main', tone: 'green' });
    expect(label(a({ pr: { state: 'merged' } }))).toBe('Merged');
  });

  it('does not wait on comments already sent to Claude, and never holds Merge for unresolved ones (V7, V8)', () => {
    const two = a({ comments: [thread, { ...thread, id: 'u' }] });
    expect(label(two, { uncommitted: 0, working: 0, sent: ['t'] })).toBe('Address 1 comment');
    expect(prNextStep(two, { uncommitted: 0, working: 0, sent: ['t', 'u'] })).toEqual({ label: 'Merge into main', tone: 'green' });
  });
});

describe('what became of review comments (V7)', () => {
  it('reads the last `addressed` block, keeping only entries with a link and a known outcome', () => {
    const reply = 'Done.\n```addressed\n[{"comment":"old","outcome":"fixed"}]\n```\nThen:\n```addressed\n[{"comment":"https://x/pull/1#r5","outcome":"fixed","commit":"ABC1234","note":"Bounds."},{"comment":"https://x/pull/1#r6","outcome":"not-changed"},{"comment":"","outcome":"fixed"},{"comment":"y","outcome":"done"},{"comment":"z","outcome":"question","commit":"not a sha"}]\n```';
    expect(parseAddressed(reply)).toEqual([
      { comment: 'https://x/pull/1#r5', outcome: 'fixed', commit: 'ABC1234', note: 'Bounds.' },
      { comment: 'https://x/pull/1#r6', outcome: 'not-changed' },
      { comment: 'z', outcome: 'question' },
    ]);
  });

  it('guesses nothing without a valid block', () => {
    expect(parseAddressed('I fixed them all.')).toBeNull();
    expect(parseAddressed('```addressed\n{not json}\n```')).toBeNull();
    expect(parseAddressed('```addressed\n{"comment":"x"}\n```')).toBeNull();
  });
});

describe('Monitor: where an issue first appeared (V9)', () => {
  const env = (firstSeen: string) => ({ count: 1, firstSeen, lastSeen: firstSeen });
  const chain = (touchesStack: boolean) => ({ state: 'linked' as const, shipped: [{ sha: 's', subject: 'x', touchesStack }] });

  it('says production seeing it before staging rules out the release as where its cause shipped', () => {
    const d = releaseDoubts({ envs: { production: env('2026-09-25T17:00:00Z'), staging: env('2026-10-27T21:00:00Z') } }, [chain(true)], true);
    expect(d).toEqual(['Production saw it 32 days before staging. Code reaches production through staging, so the release live when it first happened did not bring its cause.']);
  });

  it('says when no shipped change touched its stack trace, or it has no frame of the project’s code; none without a trace to judge by', () => {
    const order = { envs: { staging: env('2026-10-01T00:00:00Z'), production: env('2026-10-03T00:00:00Z') } };
    expect(releaseDoubts(order, [chain(false)], true)).toEqual(['None of the changes shipped then touched a file its stack trace names.']);
    expect(releaseDoubts(order, [chain(false)], false)).toEqual(['Its stack trace has no frame of your code, so no change can be tied to it by file.']);
    expect(releaseDoubts(order, [chain(false)], null)).toEqual([]);
    expect(releaseDoubts(order, [chain(true), chain(false)], true)).toEqual([]);
  });
});

describe('Monitor', () => {
  it('splits an error’s title into its name and message, keeping a tag; anything else is all name', () => {
    expect(splitTitle('CaptureFailed: card_declined (code=X, attempt=1)')).toEqual({ name: 'CaptureFailed', message: 'card_declined (code=X, attempt=1)' });
    expect(splitTitle('[Payments] ScoreFailed: NO_OPEN_ATTEMPT')).toEqual({ name: '[Payments] ScoreFailed', message: 'NO_OPEN_ATTEMPT' });
    expect(splitTitle('ActiveRecord::RecordInvalid: Validation failed: SKU must be set')).toEqual({ name: 'ActiveRecord::RecordInvalid', message: 'Validation failed: SKU must be set' });
    expect(splitTitle('N+1 Query')).toEqual({ name: 'N+1 Query', message: '' });
    expect(splitTitle('Something went wrong: here')).toEqual({ name: 'Something went wrong: here', message: '' });
  });

  it('adds the environments’ per-day counts by day, oldest first; none when Sentry sent none', () => {
    const d = (day: number, count: number) => ({ at: `2026-12-0${day}T00:00:00.000Z`, count });
    expect(dailyEvents({ envs: { production: { count: 3, firstSeen: '', lastSeen: '', trend: [d(2, 1), d(1, 2)] }, staging: { count: 4, firstSeen: '', lastSeen: '', trend: [d(1, 1), d(2, 3)] } } })).toEqual([3, 4]);
    expect(dailyEvents({ envs: { production: { count: 3, firstSeen: '', lastSeen: '' } } })).toEqual([]);
  });
});
