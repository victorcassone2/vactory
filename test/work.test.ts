/**
 * Work items and Start Review (Steps 2 and 3 of the Review phase).
 * I3: a session belongs to at most one work item; ticket sessions are read from one place per purpose.
 * I4: a phase changes only by the person's action (or, later, GitHub's observed state).
 * I9: one work item per checkout; Start Review is idempotent.
 * Close work, Reopen and Wait for confirmation (docs/plans/board-and-merge.md):
 * B6: without a pull request, only the person finishes work, and only the phase changes.
 * B8: waiting work is in Review with a reason, and every way out of waiting clears it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkIsStale, inReview, workSessionOf, type WorkGitSummary, type WorkItem } from '../shared/work';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { forgetCheckouts } from '../server/git';
import { MemorySecret } from '../server/secrets';
import { worktreePath } from '../server/sessions';
import { fakeLinear, GOOD_KEY, issue } from './fake-linear';
import { apiClient, commit, FAKE_CLAUDE, git, gitRepo, launches, tempDir, waitFor } from './helpers';


// Real git, worktrees and Claude Code stand-ins: slower than unit tests, more so with the whole suite running.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
/** How long a Claude Code stand-in may take to answer. Mostly well under a second; macOS can hold a new process for several seconds after many launches. */
const TURN = 30_000;
const PORT = 4394;
let dir: string;
let home: string;
let root: string;
let plain: string;
let factory: Awaited<ReturnType<typeof createFactory>>;
let projectId: string;
let plainId: string;
let linear: ReturnType<typeof fakeLinear>;
const call = apiClient(PORT, () => factory.token);
const log = () => launches(process.env.FAKE_CLAUDE_LOG!);

async function start() {
  linear = fakeLinear();
  linear.state.issues.push(issue(42, { title: 'Rounding in checkout' }), issue(43, { title: 'Second ticket' }), issue(44, { title: 'Investigate only' }), issue(45, { title: 'In the folder' }), issue(46, { title: 'Maybe done' }), issue(47, { title: 'Waits, then goes on' }));
  factory = await createFactory({
    port: PORT,
    home,
    eventsDir: join(home, 'events'),
    dev: false,
    apiOnly: true,
    adapter: new StreamJsonAdapter(FAKE_CLAUDE),
    linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch },
  });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
}

/** A session that has run once, in a new worktree (default) or in the project's folder. */
async function runSession(checkout: 'worktree' | 'main' = 'worktree', pid = projectId): Promise<{ sessionId: string; worktree?: string }> {
  const r = (await call(`/projects/${pid}/sessions`, { method: 'POST', body: { checkout } })).body;
  await call(`/sessions/${r.sessionId}/messages`, { method: 'POST', body: { text: 'hello' } });
  await waitFor(() => factory.manager.get(r.sessionId).state.lastTurn, TURN, 'turn');
  return r;
}

const review = (sessionId: string) => call(`/projects/${projectId}/sessions/${sessionId}/review`, { method: 'POST' });

beforeAll(async () => {
  dir = tempDir();
  home = join(dir, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  root = gitRepo(dir).root;
  // A verification skill, committed before any worktree exists so every checkout has it.
  mkdirSync(join(root, '.claude', 'skills', 'run-specs'), { recursive: true });
  writeFileSync(join(root, '.claude', 'skills', 'run-specs', 'SKILL.md'), '---\nname: run-specs\ndescription: Run the specs and verify the change.\n---\nRun them.\n');
  for (const [name, description] of [['review-diff', 'Review a diff for bugs.'], ['reflect', 'Reflect on sessions and improve the system.']]) {
    mkdirSync(join(root, '.claude', 'skills', name), { recursive: true });
    writeFileSync(join(root, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nDo it.\n`);
  }
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'skills');
  git(root, 'push', '-q', 'origin', 'staging');
  plain = join(dir, 'plain');
  mkdirSync(plain);
  // An enabled plugin with a skill, installed as Claude Code installs plugins (like wiremap).
  const cfg = process.env.CLAUDE_CONFIG_DIR;
  const pluginDir = join(cfg, 'plugins', 'cache', 'archmap', 'archmap', 'v1');
  mkdirSync(join(pluginDir, '.claude-plugin'), { recursive: true });
  writeFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'archmap' }));
  mkdirSync(join(pluginDir, 'skills', 'archmap'), { recursive: true });
  writeFileSync(join(pluginDir, 'skills', 'archmap', 'SKILL.md'), '---\nname: archmap\ndescription: Report what a pull request changes in the architecture.\n---\nReport it.\n');
  writeFileSync(join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'archmap@archmap': [{ scope: 'user', installPath: pluginDir, version: 'v1' }] } }));
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify({ enabledPlugins: { 'archmap@archmap': true } }));
  // Before work items existed, sessions started from tickets were linked there, for both purposes.
  mkdirSync(join(home, 'tickets'), { recursive: true });
  await start();
  projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
  plainId = (await call('/projects', { method: 'POST', body: { path: plain } })).body.id;
});
afterAll(async () => {
  await factory.close();
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('migration and ownership (I3)', () => {
  it('turns each old work link into a work item once, and keeps the ticket sessions’ shape', async () => {
    await factory.close();
    const old = [
      { sessionId: randomUUID(), ticketId: 'issue-42', identifier: 'ENG-42', purpose: 'refine', skill: 'review-ticket', createdAt: '2026-12-01T00:00:00.000Z' },
      { sessionId: randomUUID(), ticketId: 'issue-42', identifier: 'ENG-42', purpose: 'work', createdAt: '2026-12-02T00:00:00.000Z' },
      { sessionId: randomUUID(), ticketId: 'issue-43', identifier: 'ENG-43', purpose: 'work', skill: 'implement-spec', createdAt: '2026-12-03T00:00:00.000Z' },
    ];
    const pid = 'migrate1';
    writeFileSync(join(home, 'tickets', `${pid}.json`), JSON.stringify({ version: 1, sessions: old }));
    for (let restart = 0; restart < 2; restart++) {
      await start();
      const items = (await call(`/projects/${pid}/work`)).body;
      // The project is not registered, so the list is refused; the store itself is what migrates.
      expect(items.error ?? '').toContain('Unknown project');
      const list = await factory.work.list(pid);
      expect(list.map((i) => [i.ticket?.identifier, i.checkout.kind, i.phase, i.sessions.map((s) => [s.role, s.skill])]).sort()).toEqual([
        ['ENG-42', 'main', 'work', [['work', undefined]]],
        ['ENG-43', 'main', 'work', [['work', 'implement-spec']]],
      ]);
      await factory.close();
    }
    const tickets = JSON.parse(readFileSync(join(home, 'tickets', `${pid}.json`), 'utf8')).sessions;
    expect(tickets.map((l: any) => l.purpose)).toEqual(['refine']);
    // Vactory stopped after writing the items but before dropping the old links: no duplicates.
    writeFileSync(join(home, 'tickets', `${pid}.json`), JSON.stringify({ version: 1, sessions: old }));
    await start();
    expect((await factory.work.list(pid)).map((i) => i.ticket?.identifier).sort()).toEqual(['ENG-42', 'ENG-43']);
    expect(JSON.parse(readFileSync(join(home, 'tickets', `${pid}.json`), 'utf8')).sessions.map((l: any) => l.purpose)).toEqual(['refine']);
  });

  it('serves ticket sessions from refine links plus work items, newest first', async () => {
    const r = (await call(`/projects/${projectId}/tickets/ENG-42/work`, { method: 'POST', body: { checkout: 'worktree' } })).body;
    expect(r).toMatchObject({ identifier: 'ENG-42', purpose: 'work', workItemId: expect.any(String) });
    const links = (await call(`/projects/${projectId}/tickets/sessions`)).body;
    expect(links.find((l: any) => l.sessionId === r.sessionId)).toMatchObject({ identifier: 'ENG-42', purpose: 'work' });
    const item = (await call(`/projects/${projectId}/work/${r.workItemId}`)).body.item;
    expect(item).toMatchObject({ title: 'Rounding in checkout', ticket: { identifier: 'ENG-42', branchName: 'me/eng-42-ticket-42' }, checkout: { kind: 'worktree', name: 'eng-42-rounding-in-checkout', baseRef: 'origin/staging' }, phase: 'work' });
    // More work on the same ticket continues in the same worktree and the same item.
    await waitFor(() => factory.manager.get(r.sessionId).state.lastTurn, TURN, 'turn');
    const again = (await call(`/projects/${projectId}/tickets/ENG-42/work`, { method: 'POST', body: { checkout: 'worktree' } })).body;
    expect(again.workItemId).toBe(r.workItemId);
    expect((await factory.work.get(projectId, r.workItemId)).sessions.map((s) => s.sessionId)).toEqual([r.sessionId, again.sessionId]);
  });

  it('never lets a session belong to two work items', async () => {
    const a = await runSession();
    const b = await runSession();
    const itemB = (await factory.work.bySession(projectId, b.sessionId))!;
    await expect(factory.work.addSession(projectId, itemB.id, { sessionId: a.sessionId, role: 'check' })).rejects.toMatchObject({ status: 409 });
    await expect(factory.work.findOrCreate(projectId, (i) => i.id === itemB.id, { title: '', checkout: { kind: 'main' } }, { sessionId: a.sessionId, role: 'work' })).rejects.toMatchObject({ status: 409 });
    const owners = (await factory.work.list(projectId)).filter((i) => i.sessions.some((s) => s.sessionId === a.sessionId));
    expect(owners).toHaveLength(1);
  });
});

describe('phases (I4)', () => {
  it('moves only between Work and Review on the person’s request, recording who and when', async () => {
    const { sessionId } = await runSession();
    const item = (await factory.work.bySession(projectId, sessionId))!;
    const phase = (to: string, note?: string) => call(`/projects/${projectId}/work/${item.id}/phase`, { method: 'POST', body: { to, note } });
    expect((await phase('done')).status).toBe(400);
    expect((await phase('pr')).status).toBe(409); // only work with an open pull request returns to PRs
    expect((await phase('review')).body.phase).toBe('review');
    const back = (await phase('work', 'Tests are missing')).body;
    expect(back.phase).toBe('work');
    expect(back.history.map((h: any) => [h.phase, h.by, h.note])).toEqual([
      ['work', 'you', undefined],
      ['review', 'you', undefined],
      ['work', 'you', 'Tests are missing'],
    ]);
    await factory.work.update(projectId, item.id, (i) => (i.phase = 'done'));
    expect((await phase('work')).status).toBe(409);
    expect((await phase('review')).status).toBe(409);
  });
});

describe('Start Review', () => {
  it('reviews a worktree with commits ahead of its base, and is idempotent (I9)', async () => {
    const { sessionId, worktree } = await runSession();
    commit(worktreePath(root, worktree!), 'a.ts');
    const before = log().length;
    const first = await review(sessionId);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ phase: 'review', checkout: { kind: 'worktree', path: worktreePath(root, worktree!) } });
    expect(first.body.history.at(-1)).toMatchObject({ phase: 'review', by: 'you' });
    const second = await review(sessionId);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.history).toHaveLength(first.body.history.length); // no second phase change
    // A check session in the same worktree opens the same item.
    const check = factory.manager.create(factory.store.getProject(projectId), { worktree: worktree! });
    await factory.work.addSession(projectId, first.body.id, { sessionId: check, role: 'check' });
    await call(`/sessions/${check}/messages`, { method: 'POST', body: { text: 'check' } });
    await waitFor(() => factory.manager.get(check).state.lastTurn, TURN, 'check turn');
    expect((await review(check)).body.id).toBe(first.body.id);
    // The work session was left alone: nothing was sent to it, and no process was started for it (D9).
    expect(log().slice(before).filter((l) => l.args.includes(sessionId))).toEqual([]);
    expect(factory.manager.get(sessionId).state.items.filter((i) => i.kind === 'user')).toHaveLength(1);
  });

  it('makes one item when clicked twice at once (I9)', async () => {
    // The session works on its branch (its transcript records it), as Claude does.
    git(root, 'checkout', '-q', '-b', 'feature-twice');
    const { sessionId, worktree } = await runSession('main');
    commit(root, 'twice.ts');
    const [a, b] = await Promise.all([review(sessionId), review(sessionId)]);
    git(root, 'checkout', '-q', 'staging');
    expect(worktree).toBeUndefined();
    expect(a.body.id).toBe(b.body.id);
    expect((await factory.work.list(projectId)).filter((i) => i.checkout.kind === 'main' && i.checkout.branch === 'feature-twice')).toHaveLength(1);
  });

  it('reviews uncommitted changes too (Create PR, not Review, needs them committed)', async () => {
    const { sessionId, worktree } = await runSession();
    writeFileSync(join(worktreePath(root, worktree!), 'draft.ts'), 'x\n');
    expect((await review(sessionId)).body.phase).toBe('review');
  });

  it('says why when there is nothing to review, or no branch to review', async () => {
    const empty = await runSession();
    const r = await review(empty.sessionId);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('Nothing to review yet: no changes against staging.');
    const onBase = await runSession('main');
    writeFileSync(join(root, 'on-base.txt'), 'x\n');
    const b = await review(onBase.sessionId);
    expect(b.status).toBe(409);
    expect(b.body.error).toContain('This session works on staging itself.');
    execFileSync('rm', [join(root, 'on-base.txt')]);
    const fresh = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout: 'worktree' } })).body;
    expect((await review(fresh.sessionId)).body.error).toContain('has not run yet');
    const nonGit = await runSession('main', plainId);
    const n = await call(`/projects/${plainId}/sessions/${nonGit.sessionId}/review`, { method: 'POST' });
    expect(n.status).toBe(409);
    expect(n.body.error).toContain('not a git repository');
  });

  it('adopts a session started in a terminal with claude -w, creating its work item (D8)', async () => {
    const sessionId = randomUUID();
    // What `claude -w term-1` does in a terminal: Vactory never saw this session start.
    const cli = execFileSync('node', [FAKE_CLAUDE, '-p', '--session-id', sessionId, '--worktree', 'term-1'], { cwd: root, input: `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'terminal work' } })}\n`, env: process.env, encoding: 'utf8' });
    expect(cli).toContain('"subtype":"init"');
    const wt = worktreePath(root, 'term-1');
    commit(wt, 'terminal.ts');
    forgetCheckouts();
    const listed = (await call(`/projects/${projectId}/sessions?limit=100`)).body.sessions.find((s: any) => s.sessionId === sessionId);
    expect(listed.checkout).toEqual({ name: 'term-1', branch: 'worktree-term-1' });
    const r = await review(sessionId);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ phase: 'review', title: 'terminal work', checkout: { kind: 'worktree', name: 'term-1', path: wt, baseRef: 'origin/staging' }, sessions: [{ sessionId, role: 'work' }] });
  });

  it('reviews a session in the project’s folder on a feature branch, as that branch’s item', async () => {
    git(root, 'checkout', '-q', '-b', 'feature-main');
    const { sessionId } = await runSession('main');
    commit(root, 'main-feature.ts');
    try {
      const r = await review(sessionId);
      expect(r.body).toMatchObject({ phase: 'review', checkout: { kind: 'main', branch: 'feature-main' } });
      const g = (await call(`/projects/${projectId}/work/${r.body.id}`)).body.git;
      expect(g).toMatchObject({ exists: true, branch: 'feature-main', baseRef: 'origin/staging', ahead: 1, behind: 0, uncommitted: [] });
    } finally {
      git(root, 'checkout', '-q', 'staging');
    }
  });

  it('opens Review for an item already in Review, without changing its phase', async () => {
    const { sessionId, worktree } = await runSession();
    commit(worktreePath(root, worktree!), 'b.ts');
    const item = (await review(sessionId)).body;
    await factory.work.update(projectId, item.id, (i) => (i.phase = 'pr'));
    const again = await review(sessionId);
    expect(again.body.phase).toBe('pr');
    expect(again.body.history).toEqual(item.history);
  });
});

describe('Review: the change, and sending it back', () => {
  it('shows the files and commits since the merge-base, and what is uncommitted', async () => {
    const { sessionId, worktree } = await runSession();
    const wt = worktreePath(root, worktree!);
    commit(wt, 'search.ts');
    writeFileSync(join(wt, 'README.md'), '# proj\nedited\n');
    const item = (await review(sessionId)).body;
    const c = (await call(`/projects/${projectId}/work/${item.id}/changes`)).body;
    expect(c.git).toMatchObject({ exists: true, branch: `worktree-${worktree}`, baseRef: 'origin/staging', ahead: 1, behind: 0, uncommitted: [{ path: 'README.md', status: 'modified' }] });
    expect(c.files).toEqual([{ path: 'search.ts', status: 'added', additions: 1, deletions: 0 }]);
    expect(c.commits.map((x: any) => x.subject)).toEqual(['add search.ts']);
    expect((await call(`/projects/${projectId}/work/${item.id}/diff?path=search.ts`)).body.diff).toContain('+search.ts');
    expect((await call(`/projects/${projectId}/work/${item.id}/diff?path=README.md&uncommitted=1`)).body.diff).toContain('+edited');
    // A committed diff is only of a file the change lists.
    expect((await call(`/projects/${projectId}/work/${item.id}/diff?path=README.md`)).body.diff).toBe('');
  });

  it('updates the base from origin only when asked', async () => {
    const { sessionId, worktree } = await runSession();
    commit(worktreePath(root, worktree!), 'base-test.ts');
    const item = (await review(sessionId)).body;
    // Someone else moves staging on the remote.
    const other = join(dir, `other-${randomUUID().slice(0, 6)}`);
    execFileSync('git', ['clone', '-q', join(dir, 'proj-origin.git'), other]);
    git(other, 'config', 'user.email', 't@example.com');
    git(other, 'config', 'user.name', 'T');
    commit(other, 'remote.txt');
    git(other, 'push', '-q', 'origin', 'staging');
    expect((await call(`/projects/${projectId}/work/${item.id}`)).body.git.behind).toBe(0);
    expect((await call(`/projects/${projectId}/work/${item.id}/fetch`, { method: 'POST' })).body).toEqual({ ok: true });
    expect((await call(`/projects/${projectId}/work/${item.id}`)).body.git.behind).toBe(1);
  });

  it('sends the note and chosen findings back to the work session, resumed in its worktree', async () => {
    const { sessionId, worktree } = await runSession();
    commit(worktreePath(root, worktree!), 'back.ts');
    const item = (await review(sessionId)).body;
    await factory.work.update(projectId, item.id, (i) => {
      i.findings.push({ id: 'f1', createdAt: '', text: 'Missing test for empty search', source: 'human-review', status: 'open' });
      i.findings.push({ id: 'f2', createdAt: '', text: 'Already fixed', source: 'human-review', status: 'addressed' });
    });
    await factory.manager.stop(sessionId);
    const before = log().length;
    const r = await call(`/projects/${projectId}/work/${item.id}/send-back`, { method: 'POST', body: { note: 'Add the tests.', findings: ['f1', 'f2'] } });
    expect(r.body.sessionId).toBe(sessionId);
    expect(r.body.item.phase).toBe('work');
    expect(r.body.item.history.at(-1)).toMatchObject({ phase: 'work', by: 'you', note: 'Add the tests.' });
    await waitFor(() => log().length > before, TURN, 'resume');
    expect(log().at(-1)!.args).toEqual(expect.arrayContaining(['--resume', sessionId]));
    const sent = factory.manager.get(sessionId).state.items.filter((i) => i.kind === 'user').at(-1) as { text: string };
    expect(sent.text).toContain('Add the tests.');
    expect(sent.text).toContain('1. Missing test for empty search');
    expect(sent.text).not.toContain('Already fixed');
    await waitFor(() => factory.manager.get(sessionId).state.info?.cwd === worktreePath(root, worktree!), TURN, 'worktree cwd');
  });

  it('or starts a follow-up session in the same worktree', async () => {
    const { sessionId, worktree } = await runSession();
    commit(worktreePath(root, worktree!), 'follow.ts');
    const item = (await review(sessionId)).body;
    const r = (await call(`/projects/${projectId}/work/${item.id}/send-back`, { method: 'POST', body: { note: 'One more thing.', newSession: true } })).body;
    expect(r.sessionId).not.toBe(sessionId);
    expect(r.item.sessions.at(-1)).toMatchObject({ sessionId: r.sessionId, role: 'follow-up' });
    await waitFor(() => factory.manager.get(r.sessionId).state.lastTurn, TURN, 'follow-up turn');
    expect(log().find((l) => l.args.includes(r.sessionId))!.args).toEqual(expect.arrayContaining(['--worktree', worktree]));
    expect(factory.manager.get(r.sessionId).state.info?.cwd).toBe(worktreePath(root, worktree!));
    expect(git(worktreePath(root, worktree!), 'log', '-1', '--format=%s')).toBe('add follow.ts'); // the worktree was reopened, not reset
    expect((await call(`/projects/${projectId}/work/${item.id}/send-back`, { method: 'POST', body: { note: '' } })).status).toBe(400);
  });

  it('measures a project-folder item by its own branch when another branch is checked out', async () => {
    git(root, 'checkout', '-q', '-b', 'feature-away');
    const { sessionId } = await runSession('main');
    commit(root, 'away.ts');
    const item = (await review(sessionId)).body;
    git(root, 'checkout', '-q', 'staging');
    writeFileSync(join(root, 'unrelated.txt'), 'x\n');
    try {
      const g = (await call(`/projects/${projectId}/work/${item.id}`)).body.git;
      expect(g).toMatchObject({ branch: 'feature-away', ahead: 1, uncommitted: [], checkedOutInstead: 'staging' });
      const c = (await call(`/projects/${projectId}/work/${item.id}/changes`)).body;
      expect(c.files.map((f: any) => f.path)).toEqual(['away.ts']);
      // Notes go on the work's own change: not on what the folder holds now (unrelated.txt), and away.ts as the branch has it.
      expect(c.all.map((f: any) => f.path)).toEqual(['away.ts']);
      expect((await call(`/projects/${projectId}/work/${item.id}/file?path=away.ts`)).body).toEqual({ lines: ['away.ts'] });
    } finally {
      execFileSync('rm', [join(root, 'unrelated.txt')]);
    }
  });
});

describe('Your notes on the code (Review › Changes, docs/plans/your-review.md)', () => {
  it('lists the whole change, committed and not, untracked files too, with each file’s diff and lines', async () => {
    const { sessionId, worktree } = await runSession();
    const wt = worktreePath(root, worktree!);
    commit(wt, 'notes-a.ts');
    writeFileSync(join(wt, 'notes-a.ts'), 'notes-a.ts\nmore\n'); // committed, then edited
    writeFileSync(join(wt, 'README.md'), '# proj\nedited\n');
    writeFileSync(join(wt, 'fresh.ts'), 'one\ntwo\n'); // never added
    const item = (await review(sessionId)).body;
    const at = `/projects/${projectId}/work/${item.id}`;
    const c = (await call(`${at}/changes`)).body;
    expect(c.files.map((f: any) => f.path)).toEqual(['notes-a.ts']);
    expect(c.all.map((f: any) => [f.path, f.status]).sort()).toEqual([['README.md', 'modified'], ['fresh.ts', 'untracked'], ['notes-a.ts', 'added']]);
    expect((await call(`${at}/diff?path=notes-a.ts&all=1`)).body.diff).toContain('+more');
    // A file git does not track yet reads like any new file: one hunk, so it has line numbers.
    expect((await call(`${at}/diff?path=fresh.ts&all=1`)).body.diff).toBe('@@ -0,0 +1,2 @@\n+one\n+two\n');
    expect((await call(`${at}/file?path=notes-a.ts`)).body).toEqual({ lines: ['notes-a.ts', 'more'] });
    expect((await call(`${at}/file?path=fresh.ts`)).body).toEqual({ lines: ['one', 'two'] });
    // Nothing outside the change, so nothing outside the checkout either.
    expect((await call(`${at}/file?path=nope.ts`)).status).toBe(404);
    expect((await call(`${at}/file?path=../proj-origin.git/config`)).status).toBe(404);
    expect((await call(`${at}/diff?path=nope.ts&all=1`)).body.diff).toBe('');
  });

  it('N1, N4: a note on lines quotes them as the file has them, never as the page says; where it is never changes', async () => {
    const { sessionId, worktree } = await runSession();
    const wt = worktreePath(root, worktree!);
    commit(wt, 'calc.ts');
    writeFileSync(join(wt, 'calc.ts'), 'a\nb\nc\nd\n');
    writeFileSync(join(wt, 'README.md'), '# project\n');
    const item = (await review(sessionId)).body;
    const at = `/projects/${projectId}/work/${item.id}`;
    const add = (b: object) => call(`${at}/findings`, { method: 'POST', body: { source: 'human-review', ...b } });

    const r = await add({ text: 'Use a loop', file: 'calc.ts', lines: { side: 'RIGHT', startLine: 2, line: 3, seen: ['b', 'c'] } });
    expect(r.status).toBe(200);
    const note = r.body.findings.at(-1);
    expect(note).toMatchObject({ source: 'human-review', file: 'calc.ts', lines: { side: 'RIGHT', startLine: 2, line: 3, quote: ['b', 'c'] }, status: 'open' });
    // A removed line: quoted from the merge-base.
    expect((await add({ text: 'Keep the old title', file: 'README.md', lines: { side: 'LEFT', line: 1, seen: ['# proj'] } })).body.findings.at(-1).lines).toEqual({ side: 'LEFT', line: 1, quote: ['# proj'] });

    // Refused: a quote from the page, lines the file no longer has as shown, a range past the end, the old side of a
    // new file, lines without their file, a file outside the change, a check's finding on lines.
    const count = () => call(`${at}`).then((x) => x.body.item.findings.length);
    const before = await count();
    expect((await add({ text: 'x', file: 'calc.ts', lines: { side: 'RIGHT', line: 1, seen: ['a'], quote: ['z'] } })).status).toBe(400);
    expect((await add({ text: 'x', file: 'calc.ts', lines: { side: 'RIGHT', line: 1, seen: ['z'] } })).status).toBe(409);
    expect((await add({ text: 'x', file: 'calc.ts', lines: { side: 'RIGHT', line: 9, seen: ['x'] } })).status).toBe(400);
    expect((await add({ text: 'x', file: 'calc.ts', lines: { side: 'LEFT', line: 1, seen: ['calc.ts'] } })).status).toBe(400);
    expect((await add({ text: 'x', lines: { side: 'RIGHT', line: 1, seen: ['a'] } })).status).toBe(400);
    expect((await add({ text: 'x', file: 'nope.ts', lines: { side: 'RIGHT', line: 1, seen: ['a'] } })).status).toBe(400);
    expect((await add({ text: 'x', file: 'calc.ts', lines: { side: 'RIGHT', startLine: 3, line: 2, seen: ['c', 'b'] } })).status).toBe(400);
    expect((await add({ text: 'x', source: 'check', file: 'calc.ts', lines: { side: 'RIGHT', line: 1, seen: ['a'] } })).status).toBe(400);
    expect(await count()).toBe(before);

    // The quote stays what the note was written on when the file changes after (the page then says so).
    writeFileSync(join(wt, 'calc.ts'), 'a\nB\nc\nd\n');
    const stored = (await call(`${at}`)).body.item.findings.find((x: any) => x.id === note.id);
    expect(stored.lines.quote).toEqual(['b', 'c']);
    // Its words can change; where it is cannot.
    const patch = (b: object) => call(`${at}/findings/${note.id}`, { method: 'PATCH', body: b });
    expect((await patch({ text: 'Use reduce' })).body.findings.find((x: any) => x.id === note.id)).toMatchObject({ text: 'Use reduce', lines: { line: 3, quote: ['b', 'c'] } });
    expect((await patch({ lines: { side: 'RIGHT', line: 1 } })).status).toBe(400);
    expect((await patch({ file: 'README.md' })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
  });

  it('N3, N5: chosen notes go, as the message the person left, to a new session in the worktree; the work stays in Review', async () => {
    const { sessionId, worktree } = await runSession();
    const wt = worktreePath(root, worktree!);
    commit(wt, 'send-notes.ts');
    const item = (await review(sessionId)).body;
    const at = `/projects/${projectId}/work/${item.id}`;
    const add = (b: object) => call(`${at}/findings`, { method: 'POST', body: { source: 'human-review', ...b } });
    const keep = (await add({ text: 'Rename this', file: 'send-notes.ts', lines: { side: 'RIGHT', line: 1, seen: ['send-notes.ts'] } })).body.findings.at(-1);
    const drop = (await add({ text: 'A note made by mistake' })).body.findings.at(-1);
    // A note nothing was done with yet can be removed.
    expect((await call(`${at}/findings/${drop.id}`, { method: 'DELETE' })).body.findings.some((x: any) => x.id === drop.id)).toBe(false);

    const text = 'Please fix these in this work.\n\n1. send-notes.ts:1 · from my review note\n   Rename this';
    const r = await call(`${at}/fixes`, { method: 'POST', body: { text, findings: [keep.id], newSession: true } });
    expect(r.status).toBe(200);
    expect(r.body.sessionId).not.toBe(sessionId);
    expect(r.body.item.sessions.at(-1)).toMatchObject({ sessionId: r.body.sessionId, role: 'follow-up' });
    expect(r.body.item.phase).toBe('review');
    expect(r.body.item.findings.find((x: any) => x.id === keep.id).sent).toEqual([{ sessionId: r.body.sessionId, at: expect.any(String) }]);
    await waitFor(() => factory.manager.get(r.body.sessionId).state.lastTurn, TURN, 'notes turn');
    expect((factory.manager.get(r.body.sessionId).state.items.find((i) => i.kind === 'user') as { text: string }).text).toBe(text);
    expect(factory.manager.get(r.body.sessionId).state.info?.cwd).toBe(wt);
    // Sent, it stays: marked not fixing, never removed.
    expect((await call(`${at}/findings/${keep.id}`, { method: 'DELETE' })).status).toBe(409);
    expect((await call(`${at}/findings/${keep.id}`, { method: 'PATCH', body: { status: 'not-fixing' } })).status).toBe(200);
  });
});

describe('Checks (Step 4)', () => {
  async function reviewed() {
    const { sessionId, worktree } = await runSession();
    const wt = worktreePath(root, worktree!);
    commit(wt, `c-${randomUUID().slice(0, 6)}.ts`);
    const item = (await review(sessionId)).body;
    return { item, wt, worktree: worktree! };
  }
  // What Review reads: the change, with the fingerprint of uncommitted work once the item has checks.
  const git_ = async (id: string): Promise<WorkGitSummary> => (await call(`/projects/${projectId}/work/${id}/changes`)).body.git;
  const stale = checkIsStale;

  it('offers your skills, your enabled plugins’ skills by the name Claude Code gives them, and commands Claude Code reported', async () => {
    await runSession(); // a session whose Claude Code reported its commands (the fake reports /hello)
    const skills = (await call(`/projects/${projectId}/review/skills`)).body;
    expect(skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'run-specs', source: 'yours' }),
        expect.objectContaining({ name: 'archmap:archmap', source: 'plugin', description: 'Report what a pull request changes in the architecture.' }),
        expect.objectContaining({ name: 'hello', source: 'claude-code' }),
      ]),
    );
    // A plugin skill runs as a check like any other, by its namespaced name.
    const { item } = await reviewed();
    const r = (await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: 'archmap:archmap' } })).body;
    await waitFor(() => factory.manager.get(r.sessionId).state.items.some((i) => i.kind === 'user'), TURN, 'check message');
    expect((factory.manager.get(r.sessionId).state.items.find((i) => i.kind === 'user') as { text: string }).text.startsWith('/archmap:archmap\n')).toBe(true);
  });

  it('runs a skill in its own session in the work’s worktree, in the default mode, and records the code it saw', async () => {
    const { item, wt, worktree } = await reviewed();
    const r = await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: 'run-specs' } });
    expect(r.status).toBe(200);
    const { sessionId, checkId } = r.body;
    await waitFor(() => factory.manager.get(sessionId).state.lastTurn, TURN, 'check turn');
    const args = log().find((l) => l.args.includes(sessionId))!.args;
    expect(args).toEqual(expect.arrayContaining(['--worktree', worktree]));
    expect(args).not.toContain('--permission-mode'); // the person's default mode, not plan mode (D6)
    expect(factory.manager.get(sessionId).state.info?.cwd).toBe(wt);
    const text = (factory.manager.get(sessionId).state.items.find((i) => i.kind === 'user') as { text: string }).text;
    expect(text.startsWith('/run-specs\n')).toBe(true);
    expect(text).toContain('Branch: worktree-');
    expect(text).toContain('against origin/staging');
    expect(text).toContain('Do not modify tracked files, commit or push.');
    const saved = r.body.item;
    const check = saved.checks.find((c: any) => c.id === checkId);
    expect(check).toMatchObject({ skill: 'run-specs', sessionId, code: { head: git(wt, 'rev-parse', 'HEAD'), tree: expect.any(String) } });
    expect(saved.sessions.at(-1)).toMatchObject({ sessionId, role: 'check', skill: 'run-specs', checkId });
    const reports = (await call(`/projects/${projectId}/work/${item.id}/checks`)).body;
    expect(reports).toEqual([{ checkId, finished: true, run: { state: 'finished', at: expect.any(String) }, excerpt: expect.stringContaining('Echo: /run-specs'), fixes: [] }]);
    expect(reports[0].excerpt).not.toContain('```fixes');
    expect(text).toContain('```fixes');
    // Its verdict follows from its fixes (design-pass.md V1): it proposes none, so it passed. Nothing sets or stores one.
    const status = (await call(`/projects/${projectId}/review/status`)).body.find((s: any) => s.itemId === item.id);
    expect(status.checks).toEqual([{ checkId, skill: 'run-specs', state: 'finished', fixes: { open: 0, total: 0 }, verdict: 'passed', stale: false }]);
    expect((await call(`/projects/${projectId}/work/${item.id}/checks/${checkId}/verdict`, { method: 'POST', body: { result: 'passed' } })).status).toBe(404);
    expect((await factory.work.get(projectId, item.id)).checks[0]).not.toHaveProperty('verdict');
  });

  it('F1–F5: a check proposes fixes; the ones chosen go, in the message as edited, to the work session; the work stays in Review', async () => {
    const { item } = await reviewed();
    const proposed = [
      { path: './src/cart.ts', line: 12, severity: 'major', problem: 'Totals round per cart, not per line.', fix: 'Round each line first.', details: 'Ran the specs: 2 failures.' },
      { severity: 'minor', problem: 'The changelog misses this change.' },
      { problem: '' }, // nothing to fix: left out
    ];
    process.env.FAKE_CLAUDE_FIXES = JSON.stringify(proposed);
    const { sessionId: checkSession, checkId } = (await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body;
    delete process.env.FAKE_CLAUDE_FIXES;
    await waitFor(() => factory.manager.get(checkSession).state.lastTurn, TURN, 'check turn');
    const [report] = (await call(`/projects/${projectId}/work/${item.id}/checks`)).body;
    expect(report.fixes).toEqual([
      { key: expect.stringMatching(/^[0-9a-f]{12}$/), path: 'src/cart.ts', line: 12, severity: 'major', problem: 'Totals round per cart, not per line.', fix: 'Round each line first.', details: 'Ran the specs: 2 failures.' },
      { key: expect.stringMatching(/^[0-9a-f]{12}$/), severity: 'minor', problem: 'The changelog misses this change.' },
    ]);
    expect((await call(`/projects/${projectId}/work/${item.id}/checks`)).body[0].fixes.map((f: any) => f.key)).toEqual(report.fixes.map((f: any) => f.key)); // stable
    expect(report.excerpt).toContain('Verdict: found issues');
    expect(report.excerpt).not.toContain('```fixes');

    const note = (await call(`/projects/${projectId}/work/${item.id}/findings`, { method: 'POST', body: { text: 'Name the helper `roundLine`.', source: 'human-review' } })).body.findings.at(-1);
    const sends = () => factory.manager.get(workSessionOf(item)!.sessionId).state.items.filter((i) => i.kind === 'user').length;
    const before = { sends: sends(), writes: linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').length };
    const fix = (body: object) => call(`/projects/${projectId}/work/${item.id}/fixes`, { method: 'POST', body });
    // Refused: nothing to send, a check that is not this work's, a note that is not open.
    expect((await fix({ text: '   ', fixes: [{ checkId, key: report.fixes[0].key }] })).status).toBe(400);
    expect((await fix({ text: 'x', fixes: [{ checkId: 'nope', key: 'k' }] })).status).toBe(400);
    await call(`/projects/${projectId}/work/${item.id}/findings/${note.id}`, { method: 'PATCH', body: { status: 'not-fixing' } });
    expect((await fix({ text: 'x', findings: [note.id] })).status).toBe(400);
    await call(`/projects/${projectId}/work/${item.id}/findings/${note.id}`, { method: 'PATCH', body: { status: 'open' } });
    expect(sends()).toBe(before.sends);

    // What the person read and edited is what the session gets (F1), with the first fix and the note only (F2).
    const text = '1. Round each line first, in src/cart.ts:12.\n   My comment: keep the helper small.\n\n2. Name the helper `roundLine`.';
    const r = await fix({ text, fixes: [{ checkId, key: report.fixes[0].key }], findings: [note.id] });
    expect(r.status).toBe(200);
    const target = workSessionOf(item)!.sessionId;
    expect(r.body.sessionId).toBe(target);
    await waitFor(() => factory.manager.get(target).state.items.filter((i) => i.kind === 'user').length > before.sends, TURN, 'sent');
    expect((factory.manager.get(target).state.items.filter((i) => i.kind === 'user').at(-1) as { text: string }).text).toBe(text);
    // F3: still in Review, and the ticket was not written. F5: recorded.
    const after = r.body.item;
    expect(after.phase).toBe('review');
    expect(linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').length).toBe(before.writes);
    expect(after.checks.find((c: any) => c.id === checkId).sent).toEqual([{ key: report.fixes[0].key, sessionId: target, at: expect.any(String) }]);
    expect(after.findings.find((f: any) => f.id === note.id).sent).toEqual([{ sessionId: target, at: expect.any(String) }]);

    // A new follow-up session instead, started in Review.
    const again = await fix({ text: 'The changelog, please.', fixes: [{ checkId, key: report.fixes[1].key }], newSession: true });
    expect(again.body.sessionId).not.toBe(target);
    expect(again.body.item.sessions.at(-1)).toMatchObject({ sessionId: again.body.sessionId, role: 'follow-up' });
    const listed = (await call(`/projects/${projectId}/sessions?limit=50&startedIn=review`)).body.sessions;
    expect(listed.map((s: any) => s.sessionId)).toContain(again.body.sessionId);

    // A fix made a ticket of, then improved from, is recorded as one finding.
    const asFinding = { text: 'Totals round per cart, not per line.', source: 'check', checkId, fixKey: report.fixes[0].key, file: 'src/cart.ts' };
    await call(`/projects/${projectId}/work/${item.id}/findings`, { method: 'POST', body: asFinding });
    const twice = (await call(`/projects/${projectId}/work/${item.id}/findings`, { method: 'POST', body: asFinding })).body;
    expect(twice.findings.filter((f: any) => f.fixKey === report.fixes[0].key)).toHaveLength(1);
    expect((await call(`/projects/${projectId}/work/${item.id}/findings`, { method: 'POST', body: { ...asFinding, checkId: undefined } })).status).toBe(400);

    // Resolve hides a fix (only Vactory's record changes); reopening brings it back; a key that is not a fix's is refused.
    const resolve = (key: string, resolved: boolean) => call(`/projects/${projectId}/work/${item.id}/checks/${checkId}/resolved`, { method: 'POST', body: { key, resolved } });
    const k = report.fixes[1].key;
    expect((await resolve(k, true)).body.checks.find((c: any) => c.id === checkId).resolved).toEqual([{ key: k, at: expect.any(String) }]);
    expect((await resolve(k, true)).body.checks.find((c: any) => c.id === checkId).resolved).toHaveLength(1); // twice is once
    expect((await resolve(k, false)).body.checks.find((c: any) => c.id === checkId).resolved).toBeUndefined();
    expect((await resolve('not-a-key', true)).status).toBe(400);
    expect((await call(`/projects/${projectId}/work/${item.id}/checks/nope/resolved`, { method: 'POST', body: { key: k, resolved: true } })).status).toBe(400);

    // Only in Review: work sent back to Work is refused.
    await call(`/projects/${projectId}/work/${item.id}/send-back`, { method: 'POST', body: { note: 'More.' } });
    expect((await fix({ text: 'x' })).status).toBe(409);
  });

  it('I5: shows a verdict as stale after a commit, an edit to a tracked file, or an untracked file changing', async () => {
    const { item, wt } = await reviewed();
    writeFileSync(join(wt, 'scratch.txt'), 'one\n'); // untracked, present when the check starts
    const check = (await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body.item.checks.at(-1);
    expect(stale(check, await git_(item.id))).toBe(false);
    writeFileSync(join(wt, 'scratch.txt'), 'two\n');
    expect(stale(check, await git_(item.id))).toBe(true);
    writeFileSync(join(wt, 'scratch.txt'), 'one\n');
    expect(stale(check, await git_(item.id))).toBe(false);
    writeFileSync(join(wt, 'README.md'), '# proj\nchanged\n');
    expect(stale(check, await git_(item.id))).toBe(true);
    git(wt, 'checkout', '--', 'README.md');
    expect(stale(check, await git_(item.id))).toBe(false);
    commit(wt, 'later.ts');
    expect(stale(check, await git_(item.id))).toBe(true);
  });

  it('refuses unknown skills, and checks on work not in Review', async () => {
    const { item } = await reviewed();
    expect((await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: 'nope' } })).status).toBe(400);
    expect((await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: '../x' } })).status).toBe(400);
    await call(`/projects/${projectId}/work/${item.id}/phase`, { method: 'POST', body: { to: 'work' } });
    expect((await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).status).toBe(409);
  });
});

describe('Findings and the improvement loop (Step 5)', () => {
  /** A fresh item in Review with one check run; from ticket ENG-43 (once, as more work on a ticket joins its item) or a plain session. */
  async function withCheck(skill = 'run-specs', ticket = false) {
    let sessionId: string;
    if (ticket) sessionId = (await call(`/projects/${projectId}/tickets/ENG-43/work`, { method: 'POST', body: { checkout: 'worktree' } })).body.sessionId;
    else sessionId = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout: 'worktree' } })).body.sessionId;
    if (!ticket) await call(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: 'build it' } });
    await waitFor(() => factory.manager.get(sessionId).state.lastTurn, TURN, 'work turn');
    const item0 = (await factory.work.bySession(projectId, sessionId))!;
    commit((item0.checkout as { path: string }).path, `f-${randomUUID().slice(0, 6)}.ts`);
    const itemId = (await review(sessionId)).body.id as string;
    const c = (await call(`/projects/${projectId}/work/${itemId}/checks`, { method: 'POST', body: { skill } })).body;
    await waitFor(() => factory.manager.get(c.sessionId).state.lastTurn, TURN, 'check turn');
    return { itemId, workSession: sessionId, checkId: c.checkId as string, checkSession: c.sessionId as string };
  }
  const firstText = (sid: string) => (factory.manager.get(sid).state.items.find((i) => i.kind === 'user') as { text: string }).text;

  it('records findings from a check and from the person, whose status the person sets', async () => {
    const { itemId, checkId } = await withCheck();
    const add = (b: object) => call(`/projects/${projectId}/work/${itemId}/findings`, { method: 'POST', body: b });
    expect((await add({ text: 'Empty search crashes', source: 'check', checkId })).status).toBe(200);
    const item = (await add({ text: 'Rename q to query', source: 'human-review', file: 'app/search.ts' })).body;
    expect(item.findings.map((f: any) => [f.source, f.status, f.checkId ?? null, f.file ?? null])).toEqual([
      ['check', 'open', checkId, null],
      ['human-review', 'open', null, 'app/search.ts'],
    ]);
    expect((await add({ text: 'x', source: 'check', checkId: 'nope' })).status).toBe(400);
    expect((await add({ text: '  ', source: 'human-review' })).status).toBe(400);
    const f = item.findings[1].id;
    expect((await call(`/projects/${projectId}/work/${itemId}/findings/${f}`, { method: 'PATCH', body: { status: 'not-fixing' } })).body.findings[1].status).toBe('not-fixing');
    expect((await call(`/projects/${projectId}/work/${itemId}/findings/${f}`, { method: 'PATCH', body: { status: 'done' } })).status).toBe(400);
  });

  it('turns a finding into an Improve observation and investigates it with the work as context', async () => {
    const { itemId, workSession, checkId, checkSession } = await withCheck('run-specs', true);
    const item = (await call(`/projects/${projectId}/work/${itemId}/findings`, { method: 'POST', body: { text: 'Empty search crashes\nnil.name in app/search.ts', source: 'check', checkId } })).body;
    const fid = item.findings.at(-1).id;
    const r = (await call(`/projects/${projectId}/work/${itemId}/findings/${fid}/improve`, { method: 'POST' })).body;
    expect(r.observation).toMatchObject({
      title: 'Empty search crashes',
      description: 'Empty search crashes\nnil.name in app/search.ts',
      source: 'verification-failure',
      detectedIn: 'Review',
      workItem: { id: itemId, title: 'Second ticket' },
      ref: { kind: 'session', sessionId: checkSession },
      status: 'investigating', // Claude is already investigating it
    });
    expect(r.observation.evidence).toContain(`Check /run-specs: session ${checkSession}`);
    expect(r.observation.evidence).toContain(`#work/${projectId}/review/${itemId}`);
    expect(r.item.findings.at(-1).observationId).toBe(r.observation.id);
    await waitFor(() => log().find((l) => l.args.includes(r.sessionId)), TURN, 'investigation launch');
    expect(log().find((l) => l.args.includes(r.sessionId))!.args.join(' ')).toContain('--permission-mode plan');
    const prompt = firstText(r.sessionId);
    expect(prompt).toContain('The work it was found in, during Review');
    expect(prompt).toContain('Ticket (the intent): ENG-43 Second ticket');
    expect(prompt).toContain(`Work session ${workSession}`);
    expect(prompt).toContain("What Claude was asked: Let's start work on Linear ticket ENG-43: Second ticket");
    expect(prompt).toContain('Changes against origin/staging:');
    expect(prompt).toContain('Skills that session used (observed): none observed');
    expect(prompt).toContain(`Checks run in Review (fixes counted by Vactory from each report's fix list):\n- /run-specs: nothing to fix, session ${checkSession}`);
    expect(prompt).toContain('Findings in Review:\n- [open] Empty search crashes\nnil.name in app/search.ts (from /run-specs)');
    expect(prompt).toContain('most likely originated');
    const obs = (await call(`/projects/${projectId}/improve`)).body.observations.find((o: any) => o.id === r.observation.id);
    expect(obs.status).toBe('investigating');
    // Improve's own Investigate with Claude uses the same context.
    const again = (await call(`/projects/${projectId}/improve/observations/${r.observation.id}/investigate`, { method: 'POST' })).body;
    await waitFor(() => factory.manager.get(again.sessionId).state.items.some((i) => i.kind === 'user'), TURN, 'second investigation');
    expect(firstText(again.sessionId)).toContain('The work it was found in, during Review');
    expect((await call(`/projects/${projectId}/work/${itemId}/findings/${fid}/improve`, { method: 'POST' })).status).toBe(409);
  });

  it('labels a finding from a review skill as code review, and the person’s own as a correction', async () => {
    const { itemId, checkId } = await withCheck('review-diff');
    await call(`/projects/${projectId}/work/${itemId}/findings`, { method: 'POST', body: { text: 'Off-by-one', source: 'check', checkId } });
    let item = (await call(`/projects/${projectId}/work/${itemId}/findings`, { method: 'POST', body: { text: 'Naming', source: 'human-review' } })).body;
    const [fromCheck, mine] = item.findings.slice(-2);
    expect((await call(`/projects/${projectId}/work/${itemId}/findings/${fromCheck.id}/improve`, { method: 'POST' })).body.observation.source).toBe('code-review');
    expect((await call(`/projects/${projectId}/work/${itemId}/findings/${mine.id}/improve`, { method: 'POST' })).body.observation.source).toBe('human-correction');
    item = await factory.work.get(projectId, itemId);
    expect(item.findings.every((f: any) => !!f.observationId)).toBe(true);
  });

  it('reflects on the work in plan mode, with its sessions and transcripts, linked to the work and to Improve', async () => {
    const { itemId, workSession, checkSession } = await withCheck();
    const r = (await call(`/projects/${projectId}/work/${itemId}/reflect`, { method: 'POST', body: { skill: 'reflect' } })).body;
    await waitFor(() => log().find((l) => l.args.includes(r.sessionId)), TURN, 'reflect launch');
    expect(log().find((l) => l.args.includes(r.sessionId))!.args.join(' ')).toContain('--permission-mode plan');
    const text = firstText(r.sessionId);
    expect(text.split('\n')[0]).toContain(`/reflect ${workSession}`);
    expect(text).toContain(checkSession);
    expect(text).toMatch(/transcript \/.+\.jsonl/);
    expect(r.item.sessions.at(-1)).toMatchObject({ sessionId: r.sessionId, role: 'improve', skill: 'reflect' });
    const links = (await call(`/projects/${projectId}/improve`)).body.sessions;
    expect(links.find((l: any) => l.sessionId === r.sessionId)).toMatchObject({ purpose: 'reflect-work', workItemId: itemId });
    expect((await call(`/projects/${projectId}/work/${itemId}/reflect`, { method: 'POST', body: { skill: 'nope' } })).status).toBe(400);
  });
});

describe('Close work and Reopen (B6)', () => {
  const act = (id: string, action: string, body?: object) => call(`/projects/${projectId}/work/${id}/${action}`, { method: 'POST', ...(body ? { body } : {}) });
  const itemOf = async (sessionId: string) => (await factory.work.bySession(projectId, sessionId))!;
  /** Copied: the store hands out the item it then changes in place. */
  const copy = async (id: string): Promise<WorkItem> => structuredClone(await factory.work.get(projectId, id));
  const linearWrites = () => linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').length;

  it('closes work from Work: Done by you, not in Review, and nothing else changes', async () => {
    const { sessionId, worktree } = await runSession();
    const wt = worktreePath(root, worktree!);
    commit(wt, 'kept.ts');
    writeFileSync(join(wt, 'loose.txt'), 'x\n');
    const { id } = await itemOf(sessionId);
    const before = { launches: log().length, messages: factory.manager.get(sessionId).state.items.length, head: git(wt, 'rev-parse', 'HEAD'), status: git(wt, 'status', '--porcelain'), writes: linearWrites() };
    // What is there is known before confirming.
    expect((await call(`/projects/${projectId}/work/${id}`)).body.git).toMatchObject({ exists: true, ahead: 1, uncommitted: [{ path: 'loose.txt' }] });
    const r = await act(id, 'close');
    expect(r.body).toMatchObject({ phase: 'done' });
    expect(r.body.history.map((h: any) => [h.phase, h.by])).toEqual([['work', 'you'], ['done', 'you']]);
    expect(inReview(r.body)).toBe(false);
    expect({ launches: log().length, messages: factory.manager.get(sessionId).state.items.length, head: git(wt, 'rev-parse', 'HEAD'), status: git(wt, 'status', '--porcelain'), writes: linearWrites() }).toEqual(before);
    // Twice is the same as once.
    expect((await act(id, 'close')).body.history).toHaveLength(2);
    // Start Review would bring it to Review without being reopened: refused.
    const again = await review(sessionId);
    expect([again.status, again.body.error]).toEqual([409, 'This work is closed. Reopen it first.']);
  });

  it('closing does not stop a session that is still working', async () => {
    const { sessionId } = await runSession();
    const { id } = await itemOf(sessionId);
    const first = factory.manager.get(sessionId).state.lastTurn!.ts;
    await call(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: 'SLOW' } });
    await waitFor(() => factory.manager.get(sessionId).state.cli === 'running', TURN, 'running');
    expect((await act(id, 'close')).body.phase).toBe('done');
    const turn = await waitFor(() => factory.manager.get(sessionId).state.lastTurn!.ts !== first && factory.manager.get(sessionId).state.lastTurn, TURN, 'the run to end by itself');
    expect(turn).not.toMatchObject({ interrupted: true });
    expect(factory.manager.get(sessionId).state.items.findLast((i) => i.kind === 'text')).toMatchObject({ text: expect.stringMatching(/nine ten\s*$/) });
  });

  it('closes work from Review, where it stays listed; refuses in PRs; and /phase cannot close', async () => {
    const { sessionId, worktree } = await runSession();
    commit(worktreePath(root, worktree!), 'reviewed.ts');
    const { id } = (await review(sessionId)).body;
    expect((await call(`/projects/${projectId}/work/${id}/phase`, { method: 'POST', body: { to: 'done' } })).status).toBe(400);
    await factory.work.update(projectId, id, (i) => (i.phase = 'pr'));
    const refused = await act(id, 'close');
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining('GitHub decides')]);
    await factory.work.update(projectId, id, (i) => (i.phase = 'review'));
    const done = (await act(id, 'close')).body;
    expect(done.history.map((h: any) => h.phase)).toEqual(['work', 'review', 'done']);
    expect(inReview(done)).toBe(true);
    // Sent back to Work first, it left Review: closed from there, it is not listed there.
    await act(id, 'reopen');
    expect(inReview((await act(id, 'close')).body)).toBe(false);
  });

  it('reopens work closed by hand, back to Work, which can then be reviewed', async () => {
    const { sessionId, worktree } = await runSession();
    const { id } = await itemOf(sessionId);
    await act(id, 'close');
    const open = (await act(id, 'reopen')).body;
    expect(open.phase).toBe('work');
    expect(open.history.at(-1)).toMatchObject({ phase: 'work', by: 'you', note: 'Reopened' });
    expect((await act(id, 'reopen')).body.history).toHaveLength(open.history.length); // twice is once
    commit(worktreePath(root, worktree!), 'after-all.ts');
    expect((await review(sessionId)).body).toMatchObject({ id, phase: 'review' });
  });

  it('does not reopen work GitHub finished', async () => {
    const { sessionId } = await runSession();
    const { id } = await itemOf(sessionId);
    await factory.work.update(projectId, id, (i) => {
      i.phase = 'done';
      i.pr = { title: '', body: '', base: 'staging', branch: 'b', draft: false, state: 'merged' };
      i.history.push({ phase: 'done', at: new Date().toISOString(), by: 'github' });
    });
    const r = await act(id, 'reopen');
    expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('GitHub finished this work: its pull request was merged')]);
    expect((await copy(id)).phase).toBe('done');
  });

  it('does not reopen work whose worktree other open work has', async () => {
    const { sessionId } = await runSession();
    const closed = await copy((await itemOf(sessionId)).id);
    await act(closed.id, 'close');
    const other = await factory.work.create(projectId, { title: 'Newer work', checkout: closed.checkout }, { sessionId: randomUUID(), role: 'work' });
    const r = await act(closed.id, 'reopen');
    expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('“Newer work”, is in this worktree')]);
    await act(other.id, 'close');
    expect((await act(closed.id, 'reopen')).body.phase).toBe('work');
  });

  it('in the project’s folder, does not reopen work whose ticket or branch other open work has', async () => {
    const ticket = { id: 'issue-45', identifier: 'ENG-45' };
    const make = (title: string, over: object) => factory.work.create(projectId, { title, checkout: { kind: 'main' }, ...over }, { sessionId: randomUUID(), role: 'work' });
    const a = await make('First', { ticket });
    await act(a.id, 'close');
    const b = await make('Second', { ticket });
    expect((await act(a.id, 'reopen')).body.error).toContain('“Second”, is open for ENG-45 in the project’s folder');
    await act(b.id, 'close');
    const c = await make('On a branch', { checkout: { kind: 'main', branch: 'shared' } });
    await act(c.id, 'close');
    const d = await make('Has it now', { checkout: { kind: 'main', branch: 'shared' } });
    expect((await act(c.id, 'reopen')).body.error).toContain('“Has it now”, is on shared');
    // Another ticket, or no branch in common, does not stand in the way.
    expect((await act(a.id, 'reopen')).body.phase).toBe('work');
    await act(a.id, 'close');
    await act(d.id, 'close');
  });

  it('removes a closed worktree only when nothing would be lost; the session is still read, never continued or started again', async () => {
    const { sessionId, worktree } = await runSession();
    const wt = worktreePath(root, worktree!);
    const { id } = await itemOf(sessionId);
    const remove = () => act(id, 'worktree/remove');
    expect((await remove()).body.error).toContain('Only finished work');
    await act(id, 'close');
    writeFileSync(join(wt, 'loose.txt'), 'x\n');
    expect((await remove()).body.code).toBe('uncommitted');
    execFileSync('rm', [join(wt, 'loose.txt')]);
    commit(wt, 'local.ts');
    expect((await remove()).body.code).toBe('unpushed');
    git(wt, 'push', '-q', '-u', 'origin', `worktree-${worktree}`);
    expect((await remove()).body).toEqual({ ok: true });
    expect(existsSync(wt)).toBe(false);
    expect(git(root, 'branch', '--list', `worktree-${worktree}`)).toContain(`worktree-${worktree}`);
    const gone = await act(id, 'reopen');
    expect([gone.status, gone.body.error]).toEqual([409, expect.stringContaining(`Its worktree, ${worktree}, was removed`)]);

    // While Vactory still holds the session, and after a restart, when only the transcript is left.
    for (const restarted of [false, true]) {
      if (restarted) {
        await factory.close();
        await start();
      }
      const before = log().length;
      const p = factory.store.getProject(projectId);
      const entry = await factory.manager.load(p, sessionId);
      expect(entry.state.items.some((i) => i.kind === 'user' && i.text === 'hello')).toBe(true);
      expect((await call(`/projects/${projectId}/sessions?limit=500`)).body.sessions.map((x: any) => x.sessionId)).toContain(sessionId);
      expect((await call(`/projects/${projectId}/git?session=${sessionId}&review=1`)).body).toMatchObject({ isRepo: false, checkout: { exists: false, removed: true } });
      const sent = await call(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: 'one more thing' } });
      expect([sent.status, sent.body.error]).toEqual([409, expect.stringContaining(`the worktree ${worktree}, which was removed`)]);
      expect(log().length).toBe(before); // I1: no second --session-id, and the worktree is not made again
      expect(existsSync(wt)).toBe(false);
    }
  });

  it('starts new work on the same ticket after closing, in a worktree of its own', async () => {
    const work = async () => {
      const r = (await call(`/projects/${projectId}/tickets/ENG-44/work`, { method: 'POST', body: { checkout: 'worktree' } })).body;
      await waitFor(() => factory.manager.get(r.sessionId).state.lastTurn, TURN, 'turn');
      return r;
    };
    const first = await work();
    expect((await work()).workItemId).toBe(first.workItemId); // still open: it continues
    await act(first.workItemId, 'close');
    const second = await work();
    expect(second.workItemId).not.toBe(first.workItemId);
    expect((await copy(second.workItemId)).checkout).toMatchObject({ kind: 'worktree', name: 'eng-44-investigate-only-2' });
    // And again once the first one's worktree is gone: only its branch is left.
    await act(first.workItemId, 'worktree/remove');
    await act(second.workItemId, 'close');
    expect((await copy((await work()).workItemId)).checkout).toMatchObject({ name: 'eng-44-investigate-only-3' });
  });
});

describe('Wait for confirmation (B8)', () => {
  const act = (id: string, action: string, body?: object) => call(`/projects/${projectId}/work/${id}/${action}`, { method: 'POST', ...(body ? { body } : {}) });

  it('puts work with nothing to review in Review, with what it waits for, and leaves the session and ticket alone', async () => {
    const { sessionId } = (await call(`/projects/${projectId}/tickets/ENG-46/work`, { method: 'POST', body: { checkout: 'worktree' } })).body;
    await waitFor(() => factory.manager.get(sessionId).state.lastTurn, TURN, 'turn');
    const { id } = (await factory.work.bySession(projectId, sessionId))!;
    expect((await review(sessionId)).body.error).toContain('Nothing to review yet');
    expect((await act(id, 'wait', { on: '  ' })).status).toBe(400);
    const before = { launches: log().length, writes: linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').length };
    const w = (await act(id, 'wait', { on: 'Product: should N count only members who picked?' })).body;
    expect(w).toMatchObject({ phase: 'review', waiting: { on: 'Product: should N count only members who picked?', since: expect.any(String) } });
    expect(w.history.at(-1)).toMatchObject({ phase: 'review', by: 'you', waiting: true });
    expect(inReview(w)).toBe(true);
    expect({ launches: log().length, writes: linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').length }).toEqual(before);
    // Changing the text is not a new wait.
    const edited = (await act(id, 'wait', { on: 'Also the app’s pull request' })).body;
    expect(edited).toMatchObject({ waiting: { on: 'Also the app’s pull request', since: w.waiting.since } });
    expect(edited.history).toHaveLength(w.history.length);
    // With nothing to review, the wait cannot end in a review; with a change, it can.
    expect((await act(id, 'phase', { to: 'review' })).body.error).toContain('Nothing to review yet');
    const { checkout } = await factory.work.get(projectId, id);
    commit((checkout as { path: string }).path, 'answer.ts');
    const back = (await act(id, 'phase', { to: 'review' })).body;
    expect(back.phase).toBe('review');
    expect(back.waiting).toBeUndefined();
    // Into Review the ticket stays where it is (B-D12).
    expect([back.board, linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').length]).toEqual([undefined, before.writes]);
  });

  it('every other way out clears it: sent back, closed, and starting work on the ticket again', async () => {
    const fresh = async () => {
      const { sessionId } = await runSession();
      const { id } = (await factory.work.bySession(projectId, sessionId))!;
      await act(id, 'wait', { on: 'QA' });
      return id;
    };
    const back = (await act(await fresh(), 'send-back', { note: 'Build it.' })).body.item;
    expect([back.phase, back.waiting]).toEqual(['work', undefined]);
    const closed = (await act(await fresh(), 'close')).body;
    expect([closed.phase, closed.waiting, inReview(closed)]).toEqual(['done', undefined, true]);
    expect((await act(closed.id, 'wait', { on: 'x' })).status).toBe(409);

    const start = async () => (await call(`/projects/${projectId}/tickets/ENG-47/work`, { method: 'POST', body: { checkout: 'worktree' } })).body.workItemId;
    const id = await start();
    await act(id, 'wait', { on: 'QA' });
    expect(await start()).toBe(id);
    const again = await factory.work.get(projectId, id);
    expect([again.phase, again.waiting]).toEqual(['work', undefined]);
  });

  it('work in the project’s folder with no branch of its own never shows what the folder has checked out', async () => {
    const { sessionId } = await runSession('main');
    const item = await factory.work.create(projectId, { title: 'Looked only', checkout: { kind: 'main' } }, { sessionId, role: 'work' });
    await act(item.id, 'wait', { on: 'QA' });
    git(root, 'checkout', '-q', '-b', 'someone-elses');
    try {
      commit(root, 'not-mine.ts');
      const c = (await call(`/projects/${projectId}/work/${item.id}/changes`)).body;
      expect([c.files, c.commits, c.error]).toEqual([[], [], expect.stringContaining('no branch of its own')]);
      expect((await call(`/projects/${projectId}/work/${item.id}/pr`)).body).toEqual({ exists: false });
      expect((await act(item.id, 'phase', { to: 'review' })).status).toBe(409);
      // Close says what its session's own branch has, not the folder's.
      expect((await call(`/projects/${projectId}/work/${item.id}`)).body.git).toMatchObject({ branch: 'staging', uncommitted: [] });
    } finally {
      git(root, 'checkout', '-q', 'staging');
    }
  });
});
