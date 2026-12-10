/**
 * The board follows the work, and merging from PRs (docs/plans/board-and-merge.md), through the API,
 * with the stand-ins for Linear, GitHub and Claude Code.
 * B1: a ticket moves only because of the person's click; a merge Vactory merely observes never moves it.
 * B3: a ticket that cannot be moved never holds up the work.
 * B5: the status chosen at a merge is the one that stays. B6: only GitHub saying merged makes it done.
 * B7: Merge is for exactly the commit shown, and never past GitHub's rules.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItem } from '../shared/work';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { MemorySecret } from '../server/secrets';
import { fakeLinear, GOOD_KEY, issue, stateOf, STATES } from './fake-linear';
import { apiClient, commit, FAKE_CLAUDE, git, gitRepo, tempDir, waitFor } from './helpers';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const TURN = 30_000;
const FAKE_GH = fileURLToPath(new URL('./fake-gh.mjs', import.meta.url));
const PORT = 4389;
let dir: string;
let root: string;
let linear: ReturnType<typeof fakeLinear>;
let factory: Awaited<ReturnType<typeof createFactory>>;
let projectId: string;
const call = apiClient(PORT, () => factory.token);
const ghLog = () => (existsSync(process.env.FAKE_GH_LOG!) ? readFileSync(process.env.FAKE_GH_LOG!, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) as { args: string[] }[];
const merges = () => ghLog().filter((g) => g.args[1] === 'merge').map((g) => g.args);
const ghState = () => JSON.parse(readFileSync(process.env.FAKE_GH_STATE!, 'utf8'));
/** Changes a pull request as someone on GitHub would. */
function onGitHub(url: string, change: object) {
  const s = ghState();
  Object.assign(s.prs.find((p: any) => p.url === url), change);
  writeFileSync(process.env.FAKE_GH_STATE!, JSON.stringify(s));
}

const ticket = (n: number) => linear.state.issues.find((i) => i.identifier === `ENG-${n}`)!;
const status = (n: number) => ticket(n).state.name;
/** The statuses Vactory wrote to a ticket, in order. */
const writes = (n: number) => linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket' && o.variables.id === `issue-${n}`).map((o) => Object.values(STATES).find((s) => s.id === o.variables.input.stateId)?.name);
const act = (id: string, action: string, body?: object) => call(`/projects/${projectId}/work/${id}/${action}`, { method: 'POST', ...(body ? { body } : {}) });
const copy = async (id: string): Promise<WorkItem> => structuredClone(await factory.work.get(projectId, id));
const readActivity = async (id: string, refresh = true) => (await call(`/projects/${projectId}/work/${id}/pr/activity${refresh ? '?refresh=1' : ''}`)).body;

async function startWork(n: number, body: object = {}) {
  const r = (await call(`/projects/${projectId}/tickets/ENG-${n}/work`, { method: 'POST', body: { checkout: 'worktree', ...body } })).body;
  await waitFor(() => factory.manager.get(r.sessionId).state.lastTurn, TURN, 'turn');
  const wt = ((await factory.work.get(projectId, r.workItemId)).checkout as { path: string }).path;
  return { id: r.workItemId as string, sessionId: r.sessionId as string, wt, board: r.board };
}
const review = (sessionId: string) => call(`/projects/${projectId}/sessions/${sessionId}/review`, { method: 'POST' });
const createPr = (id: string, n: number, over: object = {}) => act(id, 'pr', { title: `ENG-${n}`, body: '', base: 'staging', branch: `me/eng-${n}-ticket-${n}`, draft: false, confirm: true, ...over });
/** Work from ticket ENG-<n> with one commit and an open pull request. */
async function inPrs(n: number, over: object = {}) {
  const w = await startWork(n);
  commit(w.wt, `eng-${n}.ts`);
  await review(w.sessionId);
  const pr = (await createPr(w.id, n, over)).body;
  return { ...w, url: pr.url as string, head: git(w.wt, 'rev-parse', 'HEAD') };
}

beforeAll(async () => {
  dir = tempDir();
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  process.env.FAKE_GH_LOG = join(dir, 'gh.jsonl');
  process.env.FAKE_GH_STATE = join(dir, 'gh-state.json');
  writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify({ auth: true, prs: [] }));
  root = gitRepo(dir).root;
  mkdirSync(join(root, '.claude'), { recursive: true });
  linear = fakeLinear();
  for (let n = 1; n <= 20; n++) linear.state.issues.push(issue(n));
  factory = await createFactory({
    port: PORT,
    home: join(dir, 'home'),
    eventsDir: join(dir, 'home', 'events'),
    dev: false,
    apiOnly: true,
    adapter: new StreamJsonAdapter(FAKE_CLAUDE),
    linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch },
    gh: FAKE_GH,
    settle: { every: 50, window: 1500, recheck: 100, maxAge: 60_000 },
  });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
  projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
});
beforeEach(() => void (linear.state.unreachable = false));
afterAll(async () => {
  await factory.close();
  delete process.env.CLAUDE_CONFIG_DIR;
  // B7, over everything this file ran.
  expect(merges().length).toBeGreaterThan(3);
  for (const a of merges()) expect(a).toEqual(['pr', 'merge', expect.stringMatching(/^https:\/\/github\.com\/acme\/shop\/pull\/\d+$/), expect.stringMatching(/^--(merge|squash)$/), '--match-head-commit', expect.stringMatching(/^[0-9a-f]{40}$/)]);
  for (const g of ghLog()) expect(['auth status', 'pr view', 'pr create', 'pr ready', 'pr merge', 'api graphql', 'api user']).toContain(g.args.slice(0, 2).join(' '));
});

describe('the ticket follows the work', () => {
  it('Start work: In Progress; Start Review: stays; Create PR: In Review; Send back: In Progress; back to PRs: In Review; each written once', async () => {
    const w = await startWork(1);
    expect(w.board).toMatchObject({ result: 'moved', from: { name: 'Todo' }, to: { name: 'In Progress' } });
    commit(w.wt, 'a.ts');
    const r = await review(w.sessionId);
    expect(r.body.phase).toBe('review');
    expect(r.body).not.toHaveProperty('board'); // B-D12: Review is not the pull request
    expect(status(1)).toBe('In Progress');
    // Sent back before any pull request, and moved into Review again: the ticket is In Progress throughout.
    expect((await act(w.id, 'send-back', { note: 'Tests.' })).body.board).toMatchObject({ result: 'left', state: { name: 'In Progress' } });
    const again = (await act(w.id, 'phase', { to: 'review' })).body;
    expect([again.phase, again.board]).toEqual(['review', undefined]);
    expect(writes(1)).toEqual(['In Progress']);
    expect((await createPr(w.id, 1)).body).toMatchObject({ item: { phase: 'pr' }, board: { result: 'moved', from: { name: 'In Progress' }, to: { name: 'In Review' } } });
    expect((await act(w.id, 'send-back', { note: 'One more.' })).body).toMatchObject({ item: { phase: 'work' }, board: { result: 'moved', to: { name: 'In Progress' } } });
    expect((await act(w.id, 'phase', { to: 'pr' })).body).toMatchObject({ phase: 'pr', board: { result: 'moved', from: { name: 'In Progress' }, to: { name: 'In Review' } } });
    expect(writes(1)).toEqual(['In Progress', 'In Review', 'In Progress', 'In Review']);
    expect((await factory.work.get(projectId, w.id)) as object).not.toHaveProperty('board'); // said, not kept
  });

  it('a ticket in QA stays there through Start work, Start Review, Create PR and Send back, unless ticked', async () => {
    ticket(2).state = stateOf('QA');
    const w = await startWork(2);
    expect(w.board).toMatchObject({ result: 'left', state: { name: 'QA' } });
    commit(w.wt, 'a.ts');
    expect((await review(w.sessionId)).body).not.toHaveProperty('board');
    expect((await createPr(w.id, 2)).body).toMatchObject({ item: { phase: 'pr' }, board: { result: 'left', reason: 'it is in QA' } });
    await act(w.id, 'send-back', { note: 'Again.' });
    expect([status(2), writes(2)]).toEqual(['QA', []]);
    await startWork(2, { moveTicketBack: true });
    expect([status(2), writes(2)]).toEqual(['In Progress', ['In Progress']]);
  });

  it('refining a ticket, checking work and closing it without picking a status never move the ticket', async () => {
    const skill = join(root, '.claude', 'skills', 'look');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: look\ndescription: Look at a ticket.\n---\nLook.\n');
    expect((await call(`/projects/${projectId}/tickets/ENG-3/refine`, { method: 'POST', body: { skill: 'look' } })).status).toBe(200);
    expect([status(3), writes(3)]).toEqual(['Todo', []]);
    const w = await startWork(3);
    commit(w.wt, 'a.ts');
    await review(w.sessionId);
    const before = writes(3).length;
    await act(w.id, 'checks', { skill: 'look' });
    await act(w.id, 'close');
    expect(writes(3)).toHaveLength(before);
  });

  it('Close work moves the ticket to the status picked with it, only from the one that was shown, and closes whatever happens to the ticket', async () => {
    const pick = (to: keyof typeof STATES, from: keyof typeof STATES) => ({ ticketState: { to: STATES[to].id, from: STATES[from].id } });
    const w = await startWork(19);
    const before = writes(19).length;
    const r = (await act(w.id, 'close', pick('Done', 'In Progress'))).body;
    expect(r).toMatchObject({ phase: 'done', board: { identifier: 'ENG-19', result: 'moved', from: { name: 'In Progress' }, to: { name: 'Done' } } });
    expect((await act(w.id, 'close', pick('Done', 'In Progress'))).body.board).toMatchObject({ result: 'left' }); // clicked twice
    expect([status(19), writes(19).slice(before)]).toEqual(['Done', ['Done']]);
    expect(await copy(w.id)).not.toHaveProperty('board');

    // Someone moved it while the question was open; its team has no such status; Linear is away.
    const tries: [object, RegExp, () => void][] = [
      [pick('Canceled', 'In Progress'), /ENG-20 is in QA now/, () => void (ticket(20).state = STATES.QA)],
      [{ ticketState: { to: 'another-teams', from: STATES.QA.id } }, /no such status/, () => {}],
      [pick('Done', 'QA'), /could not reach Linear/, () => void (linear.state.unreachable = true)],
    ];
    const x = await startWork(20);
    const had = writes(20).length;
    for (const [body, error, first] of tries) {
      first();
      expect((await act(x.id, 'close', body)).body).toMatchObject({ phase: 'done', board: { result: 'failed', error: expect.stringMatching(error) } });
      linear.state.unreachable = false;
      await act(x.id, 'reopen');
    }
    expect([status(20), writes(20).length]).toEqual(['QA', had]);
  });

  it('B3: with Linear unreachable the pull request is still created and says the ticket did not move; returning to PRs is the second chance', async () => {
    const w = await startWork(4);
    commit(w.wt, 'a.ts');
    await review(w.sessionId);
    linear.state.unreachable = true;
    const r = await createPr(w.id, 4);
    expect(r.body).toMatchObject({ item: { phase: 'pr' }, board: { result: 'failed', error: expect.stringContaining('could not reach Linear') } });
    linear.state.unreachable = false;
    expect(status(4)).toBe('In Progress');
    await act(w.id, 'send-back', { note: 'Again.' });
    expect((await act(w.id, 'phase', { to: 'pr' })).body).toMatchObject({ phase: 'pr', board: { result: 'moved', to: { name: 'In Review' } } });
  });

  it('the status menu moves a ticket, and refuses one that was moved meanwhile', async () => {
    const move = (to: string, from: string) => call('/tickets/issue-5/state', { method: 'POST', body: { to, from } });
    expect((await call('/linear/teams/ENG/states')).body.map((s: any) => s.name)).toContain('QA');
    expect((await move(STATES.QA.id, STATES.Todo.id)).body.state.name).toBe('QA');
    expect((await move(STATES.Done.id, STATES.Todo.id)).status).toBe(409);
    expect(status(5)).toBe('QA');
  });
});

describe('Merge', () => {
  it('merges the commit shown, with the method chosen; GitHub says merged; the ticket ends where the person put it', async () => {
    const p = await inPrs(6);
    const { activity } = await readActivity(p.id);
    expect(activity.merge).toMatchObject({ head: p.head, mergeable: 'yes', methods: ['squash', 'merge'] });
    // Linear's own automation moves it to QA shortly after the merge.
    const automation = setInterval(() => {
      if (ghState().prs.find((x: any) => x.url === p.url).state !== 'MERGED') return;
      clearInterval(automation);
      setTimeout(() => (ticket(6).state = stateOf('QA')), 300);
    }, 20);
    const r = await act(p.id, 'pr/merge', { head: p.head, method: 'merge', ticketState: STATES.Done.id });
    expect(r.body.item).toMatchObject({ phase: 'done', pr: { state: 'merged' }, ticketMove: { to: { name: 'Done' }, from: { name: 'In Review' } } });
    expect(r.body.item.history.at(-1)).toMatchObject({ phase: 'done', by: 'github', note: 'Pull request merged' });
    expect(merges().at(-1)).toEqual(['pr', 'merge', p.url, '--merge', '--match-head-commit', p.head]);
    await vi.waitFor(async () => expect((await copy(p.id)).ticketMove!.result).toBe('moved'), TURN);
    expect([status(6), writes(6)]).toEqual(['Done', ['In Progress', 'In Review', 'Done']]);
    expect((await act(p.id, 'pr/merge', { head: p.head, method: 'merge' })).body.code).toBe('phase');
    // The branch is still there, and its worktree can be removed like any finished work's.
    expect(git(root, 'ls-remote', '--heads', 'origin', 'me/eng-6-ticket-6')).toContain(p.head);
    expect((await act(p.id, 'worktree/remove')).body).toEqual({ ok: true });
  });

  it('B1: leaving it to Linear, and a merge on GitHub that Vactory only observes, write nothing to the ticket', async () => {
    const p = await inPrs(7);
    const before = writes(7).length;
    const r = await act(p.id, 'pr/merge', { head: p.head, method: 'squash' });
    expect(r.body.item.phase).toBe('done');
    expect(r.body.item.ticketMove).toBeUndefined();
    const q = await inPrs(8);
    onGitHub(q.url, { state: 'MERGED' });
    expect((await readActivity(q.id)).item.phase).toBe('done');
    await new Promise((ok) => setTimeout(ok, 300));
    expect([writes(7).length, writes(8)]).toEqual([before, ['In Progress', 'In Review']]);
  });

  it('B7: refuses when the pull request moved on since it was shown, and commits that are only here', async () => {
    const p = await inPrs(9);
    commit(p.wt, 'more.ts');
    expect((await act(p.id, 'pr/merge', { head: p.head, method: 'merge' })).body).toMatchObject({ code: 'unpushed', error: '1 commit here is not on GitHub. Push first.' });
    expect((await act(p.id, 'pr/push')).body.ok).toBe(true);
    const before = merges().length;
    expect((await act(p.id, 'pr/merge', { head: p.head, method: 'merge' })).body.code).toBe('changed');
    expect(merges()).toHaveLength(before); // gh was not even asked
    expect((await act(p.id, 'pr/merge', { head: 'HEAD', method: 'merge' })).status).toBe(400);
    expect((await act(p.id, 'pr/merge', { head: git(p.wt, 'rev-parse', 'HEAD'), method: 'rebase' })).body.code).toBe('method');
    expect((await act(p.id, 'pr/merge', { head: git(p.wt, 'rev-parse', 'HEAD'), method: 'merge' })).body.item.phase).toBe('done');
  });

  it('asks about what GitHub would let through, and again when there is more than the person accepted', async () => {
    const p = await inPrs(10);
    const failed = { __typename: 'CheckRun', name: 'rspec', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2026-12-04T14:00:00Z' };
    onGitHub(p.url, { merge: { checks: [failed] } });
    const merge = (accepted?: string[]) => act(p.id, 'pr/merge', { head: p.head, method: 'merge', accepted });
    const before = merges().length;
    expect((await merge()).body).toMatchObject({ code: 'confirm', problems: ['Failed: rspec.'] });
    onGitHub(p.url, { activity: { reviews: [{ id: 'r', author: { login: 'bob', __typename: 'User' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-12-04T14:00:00Z', url: '', body: '' }] } });
    expect((await merge(['Failed: rspec.'])).body).toMatchObject({ code: 'confirm', problems: ['Failed: rspec.', 'Changes requested by bob.'] });
    expect(merges()).toHaveLength(before);
    expect((await merge(['Failed: rspec.', 'Changes requested by bob.'])).body.item.phase).toBe('done');
  });

  it('asks before merging when Linear cannot be reached to move the ticket, then merges without moving it', async () => {
    const p = await inPrs(11);
    linear.state.unreachable = true;
    const first = (await act(p.id, 'pr/merge', { head: p.head, method: 'merge', ticketState: STATES.Done.id })).body;
    expect(first).toMatchObject({ code: 'confirm', problems: [expect.stringContaining('ENG-11 will not be moved')] });
    const r = (await act(p.id, 'pr/merge', { head: p.head, method: 'merge', ticketState: STATES.Done.id, accepted: first.problems })).body;
    expect(r).toMatchObject({ item: { phase: 'done' }, board: { result: 'failed' } });
    expect(r.item.ticketMove).toBeUndefined();
    const q = await (linear.state.unreachable = false, inPrs(12));
    expect((await act(q.id, 'pr/merge', { head: q.head, method: 'merge', ticketState: 'not-a-status' })).status).toBe(400);
    expect((await copy(q.id)).phase).toBe('pr'); // a status the team does not have is found before merging, not after
  });

  it('B6: believes GitHub, not gh: a lost answer is still merged, an accepted merge that has not happened is not', async () => {
    const p = await inPrs(13);
    const merge = () => act(p.id, 'pr/merge', { head: p.head, method: 'merge', ticketState: STATES.Done.id });
    onGitHub(p.url, { merge: { on: 'fail' } });
    expect((await merge()).body).toMatchObject({ code: 'merge', error: expect.stringContaining('Something went wrong'), item: { phase: 'pr' } });
    onGitHub(p.url, { merge: { on: 'queue' } });
    expect((await merge()).body).toMatchObject({ code: 'queued', item: { phase: 'pr' } });
    expect((await copy(p.id)).ticketMove).toBeUndefined();
    onGitHub(p.url, { merge: { on: 'fail-merged' } });
    expect((await merge()).body.item.phase).toBe('done');
  });

  it('merges once when clicked twice at the same moment', async () => {
    const p = await inPrs(14);
    const before = merges().length;
    const both = await Promise.all([1, 2].map(() => act(p.id, 'pr/merge', { head: p.head, method: 'merge' })));
    expect(both.map((r) => r.body.code ?? r.body.item.phase).sort()).toEqual(['busy', 'done']);
    expect(merges()).toHaveLength(before + 1);
  });

  it('a draft is marked ready first', async () => {
    const p = await inPrs(15, { draft: true });
    expect((await act(p.id, 'pr/merge', { head: p.head, method: 'merge' })).body.code).toBe('draft');
    expect((await act(p.id, 'pr/ready')).body).toMatchObject({ activity: { pr: { isDraft: false } }, item: { pr: { draft: false } } });
    expect((await act(p.id, 'pr/merge', { head: p.head, method: 'merge' })).body.item.phase).toBe('done');
  });
});

describe('a pull request that is not merged', () => {
  it('closed on GitHub, the work goes back to Review, where a new one can be made, with its own comments', async () => {
    const p = await inPrs(16);
    const note = (id: string) => ({ activity: { comments: [{ id, author: { login: 'bob', __typename: 'User' }, createdAt: '2026-12-04T14:00:00Z', url: '', body: id }] } });
    onGitHub(p.url, { state: 'CLOSED', ...note('old') });
    // Still in PRs as far as Vactory knows: there, only what GitHub says moves it, not Close work.
    expect((await act(p.id, 'close')).status).toBe(409);
    expect((await copy(p.id)).phase).toBe('pr');
    const r = await readActivity(p.id);
    expect(r.item).toMatchObject({ phase: 'review', pr: { state: 'closed' } });
    expect(r.item.history.at(-1)).toMatchObject({ phase: 'review', by: 'github', note: expect.stringMatching(/^Pull request #\d+ closed without merging$/) });
    const again = (await createPr(p.id, 16)).body;
    expect(again.item.phase).toBe('pr');
    expect(again.url).not.toBe(p.url);
    onGitHub(again.url, note('new'));
    // Within the minute a read is kept for: it is the new pull request's all the same.
    expect((await readActivity(p.id, false)).activity.comments.map((c: any) => c.id)).toEqual(['new']);
  });

  it('work sent back from PRs keeps its open pull request: it returns to PRs, and is not closed while GitHub has it open', async () => {
    const p = await inPrs(17);
    await act(p.id, 'send-back', { note: 'One more thing.' });
    const before = writes(17).length;
    const refused = await act(p.id, 'close', { ticketState: { to: STATES.Done.id, from: ticket(17).state.id } });
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining('is open, so GitHub decides')]);
    expect(writes(17)).toHaveLength(before); // not closed, so not moved
    expect((await act(p.id, 'phase', { to: 'pr' })).body.phase).toBe('pr');
    // Closed on GitHub meanwhile, which Vactory has not read yet: now the person decides.
    await act(p.id, 'send-back', { note: 'No, drop it.' });
    onGitHub(p.url, { state: 'CLOSED' });
    const closed = (await act(p.id, 'close')).body;
    expect(closed).toMatchObject({ phase: 'done', pr: { state: 'closed' } });
    expect(closed.history.at(-1)).toMatchObject({ by: 'you' });
    // Merged meanwhile: GitHub finished it.
    const q = await inPrs(18);
    await act(q.id, 'send-back', { note: 'Wait.' });
    onGitHub(q.url, { state: 'MERGED' });
    expect((await act(q.id, 'close')).body.history.at(-1)).toMatchObject({ phase: 'done', by: 'github' });
    expect((await act(q.id, 'reopen')).status).toBe(409);
  });
});
