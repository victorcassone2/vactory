/**
 * Step 1 of the Review phase: work sessions in worktrees that Claude Code creates.
 * I1: create vs. resume is decided by the transcript wherever Claude Code stored it.
 * I2: a session's changes, branch and diffs are those of the checkout it works in.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFactory } from '../server/app';
import { buildArgs } from '../server/claude/streamJsonAdapter';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { findTranscript, listTranscripts, transcriptDirName } from '../server/claude/transcripts';
import { forgetCheckouts, gitStatus, projectCheckouts, treeFingerprint } from '../server/git';
import { MemorySecret } from '../server/secrets';
import { SessionManager, worktreePath } from '../server/sessions';
import type { Project } from '../server/store';
import { chooseWorktreeName, sessionWorktreeName, ticketWorktreeName } from '../server/worktrees';
import { fakeLinear, GOOD_KEY, issue } from './fake-linear';
import { apiClient, FAKE_CLAUDE, git, gitRepo, launches, tempDir, waitFor } from './helpers';


// Real git, worktrees and Claude Code stand-ins: slower than unit tests, more so with the whole suite running.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
/** How long a Claude Code stand-in may take to answer. Mostly well under a second; macOS can hold a new process for several seconds after many launches. */
const TURN = 30_000;
describe('worktree names and transcript folders', () => {
  it('names the folder of a long path as Claude Code does (observed with 2.1.333)', () => {
    // Three checkouts of one repository whose encoded paths share their first 200 characters.
    const long = '/private/tmp/claude-501/s/502093442732/scratchpad/spike/' + 'very-long-directory-name-'.repeat(6) + 'xx';
    const prefix = '-private-tmp-claude-501-s-502093442732-scratchpad-spike-very-long-directory-name-very-long-directory-name-very-long-directory-name-very-long-directory-name-very-long-directory-name-very-long-directory-';
    expect(transcriptDirName(`${long}/repo`)).toBe(`${prefix}3njisp`);
    expect(transcriptDirName(`${long}/repo/.claude/worktrees/lp-a`)).toBe(`${prefix}lm6m50`);
    expect(transcriptDirName(`${long}/repo/.claude/worktrees/lp-b`)).toBe(`${prefix}lm6m4z`);
    expect(transcriptDirName('/Users/me/code/app')).toBe('-Users-me-code-app');
  });

  it('names a ticket’s worktree from its identifier and title, at most 48 characters, cut at a word', () => {
    expect(ticketWorktreeName('CHA-1367', 'Scoreboard: name search')).toBe('cha-1367-scoreboard-name-search');
    const long = ticketWorktreeName('CHA-1367', 'BE - Add a name search to the scoreboard endpoint and the bracket page');
    expect(long.length).toBeLessThanOrEqual(48);
    expect(long).toBe('cha-1367-be-add-a-name-search-to-the-scoreboard');
    expect(ticketWorktreeName('ENG-1', 'Ünïcode & émoji 🎉')).toBe('eng-1-unicode-emoji');
    expect(sessionWorktreeName(new Date('2026-12-05T10:00:00Z'))).toMatch(/^s-20261205-[a-z0-9]{4}$/);
  });

  it('adds --worktree only when creating a session, and only a valid name', () => {
    const base = { cwd: '/p', sessionId: '11111111-2222-4333-8444-555555555555' };
    expect(buildArgs({ ...base, resume: false, worktree: 'cha-1-x' }).join(' ')).toContain('--session-id 11111111-2222-4333-8444-555555555555 --worktree cha-1-x');
    expect(buildArgs({ ...base, resume: true, worktree: 'cha-1-x' })).not.toContain('--worktree');
    for (const bad of ['../x', '-x', 'X', 'a b', 'a'.repeat(64), '']) expect(() => buildArgs({ ...base, resume: false, worktree: bad })).toThrow(/Invalid worktree name/);
  });
});

describe('sessions in worktrees (SessionManager)', () => {
  let dir: string;
  let log: string;
  let project: Project;
  let manager: SessionManager;
  const make = () =>
    new SessionManager(new StreamJsonAdapter(FAKE_CLAUDE), { eventsDir: join(dir, 'events'), factoryHome: dir, findForeign: async () => null });

  beforeEach(() => {
    dir = tempDir();
    log = join(dir, 'launches.jsonl');
    process.env.FAKE_CLAUDE_LOG = log;
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
    const { root } = gitRepo(dir);
    project = { id: 'p1', name: 'proj', path: root, addedAt: '' };
    manager = make();
    forgetCheckouts();
  });
  afterEach(async () => {
    await manager.shutdown();
    delete process.env.CLAUDE_CONFIG_DIR;
  });

  it('I1: a worktree session resumes with --resume after a restart, never a second --session-id', async () => {
    const id = manager.create(project, { worktree: 'cha-1-x' });
    await manager.send(id, 'hello');
    const wt = worktreePath(project.path, 'cha-1-x');
    await waitFor(() => manager.get(id).state.lastTurn, TURN, 'first turn');
    expect(manager.get(id).state.info?.cwd).toBe(wt);
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('worktree-cha-1-x');
    // Claude Code stored the transcript under the worktree's folder only.
    expect(await findTranscript([project.path], id)).toBeNull();
    expect((await findTranscript([project.path, wt], id))?.cwd).toBe(wt);

    await manager.shutdown(); // Vactory restarts
    manager = make();
    await manager.load(project, id);
    expect(await manager.checkoutOf(project, id)).toBe(wt);
    await manager.send(id, 'again');
    await waitFor(() => launches(log).length === 2 && manager.get(id).state.lastTurn, TURN, 'resumed turn');
    const [first, second] = launches(log);
    expect(first.args).toEqual(expect.arrayContaining(['--session-id', id, '--worktree', 'cha-1-x']));
    expect(second.args).toEqual(expect.arrayContaining(['--resume', id]));
    expect(second.args).not.toContain('--session-id');
    expect(second.args).not.toContain('--worktree');
    expect(second.cwd).toBe(project.path); // resumed from the project's folder; Claude Code returns to the worktree
    expect(manager.get(id).state.info?.cwd).toBe(wt);
  });

  it('I1: resumes a worktree session whose process died moments after creating it (before the worktree list is re-read)', async () => {
    await projectCheckouts(project.path); // cache the list without the worktree
    const id = manager.create(project, { worktree: 'cha-2-y' });
    await manager.send(id, 'CRASH'); // writes the transcript, then exits
    await waitFor(() => manager.get(id).state.process.state === 'exited', TURN, 'crash');
    await manager.send(id, 'hello');
    await waitFor(() => launches(log).length === 2 && manager.get(id).state.lastTurn?.subtype === 'success', TURN, 'resumed');
    expect(launches(log)[1].args).toEqual(expect.arrayContaining(['--resume', id]));
  });

  it('lists sessions from every checkout, each with its own folder', async () => {
    const inMain = manager.create(project);
    await manager.send(inMain, 'main work');
    const inWt = manager.create(project, { worktree: 'cha-3-z' });
    await manager.send(inWt, 'worktree work');
    await waitFor(() => manager.get(inMain).state.lastTurn && manager.get(inWt).state.lastTurn, TURN, 'both turns');
    forgetCheckouts();
    const paths = (await projectCheckouts(project.path)).map((c) => c.path);
    expect(paths).toEqual([project.path, worktreePath(project.path, 'cha-3-z')]);
    const listed = await listTranscripts(paths);
    expect(listed.map((t) => [t.sessionId, t.cwd]).sort()).toEqual(
      [
        [inMain, project.path],
        [inWt, worktreePath(project.path, 'cha-3-z')],
      ].sort(),
    );
  });

  it('I5: sees an edit to an untracked file even with a worktree, or another repository, inside the project and not ignored', async () => {
    git(project.path, 'worktree', 'add', '-q', '-b', 'nested', worktreePath(project.path, 'nested'));
    mkdirSync(join(project.path, 'deps', 'lib'), { recursive: true });
    git(join(project.path, 'deps', 'lib'), 'init', '-q'); // one untracked folder, deps/lib/, listed before notes.txt
    forgetCheckouts();
    writeFileSync(join(project.path, 'notes.txt'), 'one\n');
    const before = await treeFingerprint(project.path);
    writeFileSync(join(project.path, 'notes.txt'), 'two\n');
    expect(await treeFingerprint(project.path)).not.toBe(before);
  });

  it('keeps a worktree inside the project out of the project’s own changes', async () => {
    const id = manager.create(project, { worktree: 'cha-4-w' });
    await manager.send(id, 'hello');
    await waitFor(() => manager.get(id).state.lastTurn, TURN, 'turn');
    forgetCheckouts();
    // .claude/worktrees is not ignored in this repository, so git reports the worktree as untracked.
    expect(git(project.path, 'status', '--porcelain', '--untracked-files=all')).toContain('.claude/worktrees/cha-4-w/');
    expect((await gitStatus(project.path)).files).toEqual([]);
  });

  it('reuses a ticket’s worktree, and never reuses a name whose branch outlived its worktree', async () => {
    const id = manager.create(project, { worktree: 'eng-5-thing' });
    await manager.send(id, 'hello');
    await waitFor(() => manager.get(id).state.lastTurn, TURN, 'turn');
    forgetCheckouts();
    expect(await chooseWorktreeName(project.path, 'eng-5-thing', () => true)).toBe('eng-5-thing');
    expect(await chooseWorktreeName(project.path, 'eng-5-thing', () => false)).toBe('eng-5-thing-2');
    git(project.path, 'worktree', 'unlock', worktreePath(project.path, 'eng-5-thing'));
    git(project.path, 'worktree', 'remove', worktreePath(project.path, 'eng-5-thing'));
    forgetCheckouts();
    // The branch worktree-eng-5-thing is still there: Claude Code would not expect it.
    expect(await chooseWorktreeName(project.path, 'eng-5-thing', () => true)).toBe('eng-5-thing-2');
  });
});

describe('worktrees through the API', () => {
  const PORT = 4395;
  let dir: string;
  let root: string;
  let plain: string;
  let factory: Awaited<ReturnType<typeof createFactory>>;
  let projectId: string;
  let plainId: string;
  const call = apiClient(PORT, () => factory.token);

  beforeAll(async () => {
    dir = tempDir();
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
    process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
    root = gitRepo(dir).root;
    plain = join(dir, 'plain');
    mkdirSync(plain);
    const linear = fakeLinear();
    linear.state.issues.push(issue(42, { title: 'Rounding in checkout' }));
    factory = await createFactory({
      port: PORT,
      home: join(dir, 'home'),
      eventsDir: join(dir, 'home', 'events'),
      dev: false,
      apiOnly: true,
      adapter: new StreamJsonAdapter(FAKE_CLAUDE),
      linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch },
    });
    await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
    projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
    plainId = (await call('/projects', { method: 'POST', body: { path: plain } })).body.id;
  });
  afterAll(async () => {
    await factory.close();
    delete process.env.CLAUDE_CONFIG_DIR;
  });

  it('says why a project cannot have worktrees, and refuses to create one there', async () => {
    const g = (await call(`/projects/${plainId}/git`)).body;
    expect(g.worktrees).toEqual({ available: false, reason: expect.stringContaining('not a git repository') });
    const r = await call(`/projects/${plainId}/sessions`, { method: 'POST', body: { checkout: 'worktree' } });
    expect(r.status).toBe(400);
    expect((await call(`/projects/${projectId}/git`)).body.worktrees).toEqual({ available: true, base: 'staging' });
  });

  it('I2: shows a worktree session’s own changes, branch, diffs and files, never the project folder’s', async () => {
    const { sessionId, worktree } = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout: 'worktree' } })).body;
    expect(worktree).toMatch(/^s-\d{8}-[a-z0-9]{4}$/);
    // Before the first message the worktree does not exist yet: nothing is read anywhere.
    const before = (await call(`/projects/${projectId}/git?session=${sessionId}`)).body;
    expect(before).toMatchObject({ isRepo: false, files: [], checkout: { kind: 'worktree', name: worktree, exists: false } });
    expect((await call(`/projects/${projectId}/git/diff?session=${sessionId}&path=README.md`)).status).toBe(404);

    await call(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: 'hello' } });
    await waitFor(() => factory.manager.get(sessionId).state.lastTurn, TURN, 'turn');
    const wt = worktreePath(root, worktree);
    writeFileSync(join(wt, 'feature.ts'), 'export const x = 1;\n');
    writeFileSync(join(root, 'scratch.txt'), 'main only\n');

    const inWt = (await call(`/projects/${projectId}/git?session=${sessionId}`)).body;
    expect(inWt).toMatchObject({ isRepo: true, branch: `worktree-${worktree}`, checkout: { kind: 'worktree', path: wt, exists: true } });
    expect(inWt.files.map((f: any) => f.path)).toEqual(['feature.ts']);
    const main = (await call(`/projects/${projectId}/git`)).body;
    expect(main.branch).toBe('staging');
    expect(main.files.map((f: any) => f.path)).toEqual(['scratch.txt']);
    expect((await call(`/projects/${projectId}/git/diff?session=${sessionId}&path=feature.ts`)).body.diff).toContain('+export const x = 1;');
    expect((await call(`/projects/${projectId}/git/diff?path=feature.ts`)).body.diff).toBe('');
    expect((await call(`/projects/${projectId}/file?session=${sessionId}&path=feature.ts`)).body.content).toContain('export const x');
    expect((await call(`/projects/${projectId}/file?path=feature.ts`)).status).toBe(404);

    const sessions = (await call(`/projects/${projectId}/sessions`)).body.sessions;
    expect(sessions.find((s: any) => s.sessionId === sessionId).checkout).toEqual({ name: worktree, branch: `worktree-${worktree}` });
  });

  it('refuses a session of another project, and a malformed id', async () => {
    const { sessionId } = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: {} })).body;
    expect((await call(`/projects/${plainId}/git?session=${sessionId}`)).status).toBe(403);
    expect((await call(`/projects/${projectId}/git?session=..%2F..%2Fetc`)).status).toBe(400);
  });

  it('starts work on a ticket in a worktree named after it, and keeps the ticket’s branch name', async () => {
    const t = (await call('/tickets/ENG-42')).body;
    expect(t.branchName).toBe('me/eng-42-ticket-42');
    const link = (await call(`/projects/${projectId}/tickets/ENG-42/work`, { method: 'POST', body: { checkout: 'worktree' } })).body;
    await waitFor(() => launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(link.sessionId)), TURN, 'launch');
    expect(launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(link.sessionId))!.args).toEqual(expect.arrayContaining(['--worktree', 'eng-42-rounding-in-checkout']));
    await waitFor(() => existsSync(worktreePath(root, 'eng-42-rounding-in-checkout')), TURN, 'worktree');
    expect((await call(`/projects/${plainId}/tickets/ENG-42/work`, { method: 'POST', body: { checkout: 'worktree' } })).status).toBe(400);
  });
});
