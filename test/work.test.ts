/**
 * Work items and Start Review (Steps 2 and 3 of the Review phase).
 * I3: a session belongs to at most one work item; ticket sessions are read from one place per purpose.
 * I4: a phase changes only by the person's action (or, later, GitHub's observed state).
 * I9: one work item per checkout; Start Review is idempotent.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkIsStale, type WorkGitSummary } from '../shared/work';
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
const call = apiClient(PORT, () => factory.token);
const log = () => launches(process.env.FAKE_CLAUDE_LOG!);

async function start() {
  const linear = fakeLinear();
  linear.state.issues.push(issue(42, { title: 'Rounding in checkout' }), issue(43, { title: 'Second ticket' }));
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
    expect((await phase('pr')).status).toBe(400);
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
      expect((await call(`/projects/${projectId}/work/${item.id}/changes`)).body.files.map((f: any) => f.path)).toEqual(['away.ts']);
    } finally {
      execFileSync('rm', [join(root, 'unrelated.txt')]);
    }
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
    expect(reports).toEqual([{ checkId, finished: true, excerpt: expect.stringContaining('Echo: /run-specs') }]);
    // The person decides.
    expect((await call(`/projects/${projectId}/work/${item.id}/checks/${checkId}/verdict`, { method: 'POST', body: { result: 'passed' } })).body.checks[0].verdict).toMatchObject({ result: 'passed' });
    expect((await call(`/projects/${projectId}/work/${item.id}/checks/${checkId}/verdict`, { method: 'POST', body: { result: 'maybe' } })).status).toBe(400);
    expect((await call(`/projects/${projectId}/work/${item.id}/checks/nope/verdict`, { method: 'POST', body: { result: 'passed' } })).status).toBe(400);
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
    expect(prompt).toContain(`Checks run in Review:\n- /run-specs: no verdict, session ${checkSession}`);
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
