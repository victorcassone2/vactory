/**
 * The rules of docs/plans/board-and-merge.md that need no server: how a ticket follows the work
 * (B1, B2), what blocks a merge or needs a decision (B-D9), the status chosen at a merge (B5), and the
 * ticket list by status.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { boardMove, targetState } from '../shared/board';
import { groupTickets, type TicketState, type TicketSummary } from '../shared/tickets';
import { mergeGate, type PrActivity, type PrComment } from '../shared/work';
import { AfterMerge, followWork } from '../server/board';
import { LinearClient } from '../server/linearClient';
import { normalizeActivity } from '../server/prActivity';
import { MemorySecret } from '../server/secrets';
import { TicketStore } from '../server/tickets';
import { WorkStore } from '../server/work';
import { fakeLinear, GOOD_KEY, issue, stateOf, STATES } from './fake-linear';
import { tempDir, waitFor } from './helpers';

const states: TicketState[] = Object.values(STATES);
const to = (d: ReturnType<typeof boardMove>) => ('to' in d ? `${d.do} ${d.to.name}` : d.do);

describe('how a ticket follows the work (B2)', () => {
  it('starting work: early statuses move, later ones only if the person says so', () => {
    const from = (name: keyof typeof STATES) => to(boardMove('working', stateOf(name), states));
    expect(['Triage', 'Backlog', 'Todo'].map((n) => from(n as 'Todo'))).toEqual(Array(3).fill('move In Progress'));
    expect(from('In Progress')).toBe('nothing');
    expect(['In Review', 'QA', 'Done', 'Canceled', 'Duplicate'].map((n) => from(n as 'QA'))).toEqual(Array(5).fill('ask In Progress'));
  });

  it('sending back: from the reviewing status only', () => {
    const from = (name: keyof typeof STATES) => to(boardMove('working', stateOf(name), states, { sendingBack: true }));
    expect([from('In Review'), from('QA'), from('Done')]).toEqual(['move In Progress', 'ask In Progress', 'ask In Progress']);
  });

  it('reviewing: forward from anything earlier, never from QA or Done', () => {
    const from = (name: keyof typeof STATES) => to(boardMove('reviewing', stateOf(name), states));
    expect([from('Todo'), from('In Progress'), from('In Review')]).toEqual(['move In Review', 'move In Review', 'nothing']);
    expect(boardMove('reviewing', stateOf('QA'), states)).toEqual({ do: 'leave', reason: 'it is in QA' });
    expect(to(boardMove('reviewing', stateOf('Done'), states))).toBe('leave');
  });

  it('finds statuses by name: In Review, even where the team has Ready for Review (B-D12), and says when a team has none', () => {
    const ready = { id: 'ready', name: 'Ready For Review', type: 'started', color: '' };
    const at = states.findIndex((s) => s.name === 'In Review');
    const devops = [...states.slice(0, at), ready, ...states.slice(at)];
    expect(targetState(devops, 'reviewing')).toBe(STATES['In Review']);
    // Ready for Review, set by hand, is on the way to In Review; where a board has it after In Review, that would be backward.
    expect(to(boardMove('reviewing', ready, devops))).toBe('move In Review');
    expect(boardMove('reviewing', ready, [...states, ready])).toEqual({ do: 'leave', reason: 'it is in Ready For Review' });
    expect(to(boardMove('reviewing', stateOf('In Review'), devops))).toBe('nothing');
    // Both are being reviewed, so both can be sent back.
    expect([ready, stateOf('In Review')].map((s) => to(boardMove('working', s, devops, { sendingBack: true })))).toEqual(['move In Progress', 'move In Progress']);
    expect(boardMove('working', stateOf('Todo'), [stateOf('Todo')])).toMatchObject({ do: 'leave', reason: expect.stringContaining('In Progress') });
    expect(boardMove('reviewing', stateOf('Todo'), [stateOf('Todo'), ready])).toEqual({ do: 'leave', reason: 'its team has no “In Review” status' });
  });
});

describe('moving the ticket in Linear', () => {
  let linear: ReturnType<typeof fakeLinear>;
  let client: LinearClient;
  const ticket = { id: 'issue-1', identifier: 'ENG-1' };
  const now = () => linear.state.issues[0].state.name;
  const writes = () => linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').map((o) => o.variables.input.stateId);
  beforeEach(() => {
    linear = fakeLinear();
    linear.state.issues.push(issue(1));
    client = new LinearClient(new MemorySecret(GOOD_KEY), linear.fetch);
  });

  it('lists a team’s statuses in the order of its board', async () => {
    expect((await client.states('ENG')).map((s) => s.name)).toEqual(['Triage', 'Backlog', 'Todo', 'In Progress', 'In Review', 'QA', 'Done', 'Canceled', 'Duplicate']);
    await expect(client.states('NOPE')).rejects.toMatchObject({ status: 404 });
  });

  it('B4: a picked status is written only if the ticket still has the one the person was shown', async () => {
    expect((await client.setState('ENG-1', STATES.QA.id, STATES.Todo.id)).state.name).toBe('QA');
    await expect(client.setState('ENG-1', STATES.Done.id, STATES.Todo.id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('ENG-1 is in QA now') });
    await expect(client.setState('ENG-1', 'another-teams-status', STATES.QA.id)).rejects.toMatchObject({ status: 400 });
    expect([now(), writes()]).toEqual(['QA', [STATES.QA.id]]);
  });

  it('follows the work from what Linear says now, writes nothing when nothing changes, and moves back only when ticked', async () => {
    expect(await followWork(client, ticket, 'working')).toMatchObject({ result: 'moved', to: { name: 'In Progress' } });
    expect(await followWork(client, ticket, 'working')).toEqual({ identifier: 'ENG-1', result: 'left', state: stateOf('In Progress') });
    linear.state.issues[0].state = stateOf('QA');
    expect(await followWork(client, ticket, 'working')).toEqual({ identifier: 'ENG-1', result: 'left', state: stateOf('QA') });
    expect(await followWork(client, ticket, 'reviewing')).toMatchObject({ result: 'left', reason: 'it is in QA' });
    expect(writes()).toHaveLength(1);
    expect(await followWork(client, ticket, 'working', { back: true })).toMatchObject({ result: 'moved', from: { name: 'QA' } });
  });

  it('B3: never throws when Linear cannot be reached', async () => {
    linear.state.unreachable = true;
    expect(await followWork(client, ticket, 'working')).toMatchObject({ result: 'failed', error: expect.stringContaining('could not reach Linear') });
  });

  describe('the status chosen at a merge (B5)', () => {
    const P = 'proj';
    let store: WorkStore;
    let home: string;
    let id: string;
    const timing = { every: 20, window: 250, recheck: 60, maxAge: 60_000 };
    const merged = async (choice: keyof typeof STATES, at = new Date().toISOString()) => {
      linear.state.issues[0].state = stateOf('In Review');
      await store.update(P, id, (i) => void (i.ticketMove = { to: { id: STATES[choice].id, name: choice }, from: { id: STATES['In Review'].id, name: 'In Review' }, at }));
    };
    const automation = (name: keyof typeof STATES, ms: number) => setTimeout(() => (linear.state.issues[0].state = stateOf(name)), ms);
    const settled = async (mover: AfterMerge) => {
      mover.start(P, id);
      let m: any;
      await waitFor(() => (void store.get(P, id).then((i) => (m = i.ticketMove)), m?.result), 5000, 'settled');
      return structuredClone(m);
    };
    beforeEach(async () => {
      home = tempDir();
      store = new WorkStore(home, new TicketStore(home));
      id = (await store.create(P, { title: 't', checkout: { kind: 'main' }, ticket }, { sessionId: randomUUID(), role: 'work' })).id;
    });

    it('waits for Linear’s own move, then writes the choice once, and it stays', async () => {
      await merged('Done');
      automation('QA', 90);
      expect(await settled(new AfterMerge(client, store, timing))).toMatchObject({ result: 'moved' });
      expect([now(), writes()]).toEqual(['Done', [STATES.Done.id]]);
    });

    it('writes nothing when Linear moves it there itself, and writes it when Linear never moves it', async () => {
      await merged('QA');
      automation('QA', 60);
      expect(await settled(new AfterMerge(client, store, timing))).toMatchObject({ result: 'already' });
      expect(writes()).toEqual([]);
      await merged('QA');
      expect(await settled(new AfterMerge(client, store, timing))).toMatchObject({ result: 'moved' });
      expect([now(), writes()]).toEqual(['QA', [STATES.QA.id]]);
    });

    it('keeps it where it was, when that is the choice, against Linear’s move', async () => {
      await merged('In Review');
      automation('QA', 60);
      expect(await settled(new AfterMerge(client, store, timing))).toMatchObject({ result: 'moved' });
      expect(now()).toBe('In Review');
    });

    it('says so when something changes it afterwards, and does not write again', async () => {
      await merged('Done');
      automation('QA', 270); // later than Linear has ever been given
      expect(await settled(new AfterMerge(client, store, timing))).toMatchObject({ result: 'failed', note: 'It was set to Done, then changed to QA.' });
      expect([now(), writes()]).toEqual(['QA', [STATES.Done.id]]);
    });

    it('says so when Linear cannot be reached', async () => {
      await merged('Done');
      linear.state.unreachable = true;
      expect(await settled(new AfterMerge(client, store, timing))).toMatchObject({ result: 'failed', note: expect.stringContaining('could not reach Linear') });
    });

    it('continues a pending move after a restart, unless it is too old to be sure', async () => {
      await merged('Done');
      const first = new AfterMerge(client, store, { ...timing, window: 60_000 });
      first.start(P, id);
      await first.stop(); // Vactory closes while waiting: nothing is written, and it stays pending
      const again = new WorkStore(home, new TicketStore(home));
      expect((await again.get(P, id)).ticketMove!.result).toBeUndefined();
      expect(writes()).toEqual([]);
      store = again;
      const second = new AfterMerge(client, store, timing);
      await second.resume([P]);
      await waitFor(() => writes().length === 1, 5000, 'resumed');
      await second.stop();

      await merged('Todo', new Date(Date.now() - 2 * timing.maxAge).toISOString());
      await new AfterMerge(client, store, timing).resume([P]);
      expect((await store.get(P, id)).ticketMove).toMatchObject({ result: 'failed', note: expect.stringContaining('Choose its status again') });
      expect(writes()).toHaveLength(1);
    });
  });
});

describe('what stands in the way of a merge (B-D9)', () => {
  const review = (author: string, state: string): PrComment => ({ id: `${author}${state}`, kind: 'review', author, bot: false, you: false, createdAt: '', url: '', body: '', review: { state: state as 'APPROVED' } });
  const activity = (over: { pr?: object; merge?: object; comments?: PrComment[]; unpushed?: number | null; baseMerged?: boolean | null } = {}) =>
    ({ pr: { number: 1, url: '', title: '', author: '', branch: '', base: '', state: 'open', isDraft: false, ...over.pr }, merge: { head: 'a'.repeat(40), mergeable: 'yes', state: 'CLEAN', checks: [], checksTruncated: false, methods: ['merge'], ...over.merge }, comments: over.comments ?? [], unpushed: over.unpushed === undefined ? 0 : over.unpushed, baseMerged: over.baseMerged ?? null, truncated: false, readAt: '' }) as PrActivity;
  const calm = { uncommitted: 0, working: 0 };
  const code = (a: PrActivity) => mergeGate(a, calm).blocked?.code ?? null;

  it('blocks what cannot or must not be merged', () => {
    expect(code(activity())).toBeNull();
    expect(code(activity({ pr: { isDraft: true } }))).toBe('draft'); // GitHub reports a draft as CLEAN
    expect(code(activity({ merge: { mergeable: 'conflicts', state: 'DIRTY' } }))).toBe('conflicts');
    expect(code(activity({ merge: { state: 'BLOCKED' } }))).toBe('rules');
    expect(code(activity({ merge: { state: 'BEHIND' } }))).toBe('behind');
    expect(code(activity({ merge: { mergeable: 'unknown', state: 'UNKNOWN' } }))).toBe('unknown');
    expect(code(activity({ unpushed: 2 }))).toBe('unpushed');
    expect(code(activity({ pr: { state: 'merged' } }))).toBe('phase');
  });

  it('a conflict GitHub reports on the pushed branch asks for a push when the base is already merged in here', () => {
    const conflicts = { mergeable: 'conflicts', state: 'DIRTY' };
    expect(code(activity({ merge: conflicts, unpushed: 3, baseMerged: true }))).toBe('unpushed');
    // Not merged in here, or nothing to push (origin's base moved on since): merging the base is still the step.
    expect(code(activity({ merge: conflicts, unpushed: 3, baseMerged: false }))).toBe('conflicts');
    expect(code(activity({ merge: conflicts, unpushed: 3, baseMerged: null }))).toBe('conflicts');
    expect(code(activity({ merge: conflicts, unpushed: 0, baseMerged: true }))).toBe('conflicts');
  });

  it('asks about checks, requested changes, and what is only here; never about unresolved threads (V8)', () => {
    const check = (name: string, state: string) => ({ name, state, said: state });
    const thread = { id: 't', kind: 'thread', author: 'x', bot: true, you: false, createdAt: '', url: '', body: '', thread: { path: 'a', resolved: false, outdated: false, replies: [] } } as PrComment;
    const g = mergeGate(activity({ merge: { checks: [check('rspec', 'failed'), check('lint', 'running'), check('CodeRabbit', 'other'), check('migrations', 'passed')] }, comments: [review('bob', 'CHANGES_REQUESTED'), thread], unpushed: null }), { uncommitted: 1, working: 1 });
    expect(g.blocked).toBeNull();
    expect(g.problems).toEqual(['Failed: rspec.', 'Still running: lint.', 'Changes requested by bob.', 'Vactory cannot tell whether every commit here is on GitHub.', '1 uncommitted file here will not be in the merge.', '1 session of this work is still running.']);
  });

  it('counts each reviewer’s latest decision; a later comment does not withdraw it', () => {
    const problems = (...comments: PrComment[]) => mergeGate(activity({ comments }), calm).problems;
    expect(problems(review('bob', 'CHANGES_REQUESTED'), review('bob', 'COMMENTED'))).toEqual(['Changes requested by bob.']);
    expect(problems(review('bob', 'CHANGES_REQUESTED'), review('bob', 'APPROVED'))).toEqual([]);
    expect(problems(review('bob', 'CHANGES_REQUESTED'), review('bob', 'DISMISSED'))).toEqual([]);
    expect(problems(review('ann', 'APPROVED'), review('bob', 'CHANGES_REQUESTED'))).toEqual(['Changes requested by bob.']);
  });

  it('judges each check by its latest run, as GitHub lists them', () => {
    const run = (name: string, conclusion: string | null, startedAt: string | null, over: object = {}) => ({ __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'QUEUED', conclusion, startedAt, detailsUrl: 'https://github.com/x', checkSuite: { workflowRun: { event: 'pull_request', workflow: { name: 'CI' } } }, ...over });
    const nodes = [
      run('rspec', 'SUCCESS', '2026-12-04T15:00:00Z'),
      run('rspec', 'FAILURE', '2026-12-04T14:00:00Z'), // the run it replaced, listed after it
      run('migrations', 'SUCCESS', '2026-12-04T14:00:00Z'),
      run('migrations', null, null), // run again, not started yet
      run('CodeRabbit', 'CANCELLED', '2026-12-04T14:00:00Z', { checkSuite: {}, detailsUrl: 'javascript:alert(1)' }),
      { __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR', targetUrl: null, createdAt: '2026-12-04T14:00:00Z' },
    ];
    const read = normalizeActivity(
      { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, viewerDefaultMergeMethod: 'SQUASH', pullRequest: { number: 1, url: '', state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE', headRefOid: 'abc', commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes } } } }] } } },
      null,
      '',
    );
    expect(read.merge.checks.map((c) => [c.name, c.state, c.said])).toEqual([['rspec', 'passed', 'success'], ['migrations', 'running', 'queued'], ['CodeRabbit', 'other', 'cancelled'], ['ci/legacy', 'failed', 'error']]);
    expect(read.merge.checks.map((c) => c.url)).toEqual(['https://github.com/x', 'https://github.com/x', undefined, undefined]);
    expect(read.merge.methods).toEqual(['squash', 'merge']); // the person's default first; rebase is not allowed
  });
});

describe('the ticket list by status', () => {
  const t = (n: number, name: string, type = 'started', team = 'ENG') => ({ id: `${n}`, identifier: `${team}-${n}`, state: { id: `${team}-${name}`, name, type, color: '' }, updatedAt: '' }) as TicketSummary;
  const shape = (g: { name: string; tickets: TicketSummary[] }[]) => g.map((x) => [x.name, x.tickets.map((y) => y.id)]);

  it('puts Todo first, then In Progress, whatever was updated last; the rest is apart, work not started before work nearly done', () => {
    const g = groupTickets([t(1, 'QA'), t(2, 'In Progress'), t(3, 'Todo', 'unstarted'), t(4, 'In Review'), t(5, 'Backlog', 'backlog'), t(6, 'Todo', 'unstarted'), t(7, 'Triage', 'triage'), t(8, 'Blocked', 'unstarted')]);
    expect(shape(g.first)).toEqual([['Todo', ['3', '6']], ['In Progress', ['2']]]);
    expect(shape(g.rest)).toEqual([['Blocked', ['8']], ['Triage', ['7']], ['Backlog', ['5']], ['In Review', ['4']], ['QA', ['1']]]);
  });

  it('lists a ticket I created first, whatever status its team starts tickets in, until work starts or a week has passed', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    const days = (n: number) => new Date(now - n * 24 * 3600_000).toISOString();
    const mine = (id: number, name: string, type: string, age = 0) => ({ ...t(id, name, type), creatorId: 'user-me', createdAt: days(age) });
    const list = [mine(1, 'Triage', 'triage'), mine(2, 'Backlog', 'backlog', 6), mine(3, 'Todo', 'unstarted'), mine(4, 'QA', 'started'), mine(5, 'Triage', 'triage', 8), { ...t(6, 'Triage', 'triage'), creatorId: 'user-x', createdAt: days(0) }];
    const g = groupTickets(list, 'user-me', now);
    expect(shape(g.first)).toEqual([['New', ['1', '2']], ['Todo', ['3']]]);
    expect(shape(g.rest)).toEqual([['Triage', ['5', '6']], ['QA', ['4']]]);
    // Not known yet who I am: nothing is called new.
    expect(shape(groupTickets(list, undefined, now).first)).toEqual([['Todo', ['3']]]);
  });

  it('groups teams’ own statuses of the same name together', () => {
    expect(shape(groupTickets([t(1, 'Todo', 'unstarted', 'ENG'), t(2, 'To Do', 'unstarted', 'WEB'), t(3, 'todo', 'unstarted', 'OPS')]).first)).toEqual([['Todo', ['1', '2', '3']]]);
  });

  it('a ticket to do is listed however many others were updated since', async () => {
    const linear = fakeLinear();
    const me = { id: 'user-me', name: 'Me Myself' };
    linear.state.issues.push(issue(0, { assignee: me, title: 'Old but to do' }), issue(1, { assignee: { id: 'x', name: 'X' } }));
    for (let n = 10; n < 70; n++) linear.state.issues.push(issue(n, { assignee: me, state: stateOf('QA') }));
    const client = new LinearClient(new MemorySecret(GOOD_KEY), linear.fetch);
    const r = await client.list('mine');
    expect([r.tickets.length, r.more, r.moreToDo]).toEqual([51, true, undefined]);
    expect(shape(groupTickets(r.tickets).first)).toEqual([['Todo', ['issue-0']]]);
    expect(linear.state.operations.filter((o) => o.name === 'VactoryTickets')).toHaveLength(2);
    // Nothing cut off: one request is enough.
    linear.state.issues.length = 5;
    expect((await client.list('mine')).more).toBe(false);
    expect(linear.state.operations.filter((o) => o.name === 'VactoryTickets')).toHaveLength(3);
  });
});
