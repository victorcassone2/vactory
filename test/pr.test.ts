/**
 * Step 6 of the Review phase: the pull request.
 * I4: merged or closed on GitHub, and only that, makes the work done (by GitHub).
 * I6: nothing Vactory runs discards work: no force push, no forced removal, no reset, no commit.
 * I7: Create PR never makes a second pull request for a branch; an existing one is adopted.
 * I8: the person's text reaches gh verbatim, as one argument (title) or on stdin (body).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { MemorySecret } from '../server/secrets';
import { worktreePath } from '../server/sessions';
import { fakeLinear, GOOD_KEY, issue } from './fake-linear';
import { apiClient, commit, FAKE_CLAUDE, git, gitRepo, launches, tempDir, waitFor } from './helpers';


// Real git, worktrees and Claude Code stand-ins: slower than unit tests, more so with the whole suite running.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
/** How long a Claude Code stand-in may take to answer. Mostly well under a second; macOS can hold a new process for several seconds after many launches. */
const TURN = 30_000;
const FAKE_GH = fileURLToPath(new URL('./fake-gh.mjs', import.meta.url));
const PORT = 4393;
let dir: string;
let root: string;
let origin: string;
let factory: Awaited<ReturnType<typeof createFactory>>;
let projectId: string;
const call = apiClient(PORT, () => factory.token);
const ghLog = () => (existsSync(process.env.FAKE_GH_LOG!) ? readFileSync(process.env.FAKE_GH_LOG!, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) as { args: string[]; stdin: string; cwd: string }[];
const gitLog = () => (existsSync(process.env.FAKE_GIT_LOG!) ? readFileSync(process.env.FAKE_GIT_LOG!, 'utf8').split('\0').filter(Boolean) : []);
const ghState = () => JSON.parse(readFileSync(process.env.FAKE_GH_STATE!, 'utf8'));
const setGh = (s: object) => writeFileSync(process.env.FAKE_GH_STATE!, JSON.stringify(s));

/** Work in Review, from ticket ENG-<n> (whose Linear branch name is me/eng-<n>-ticket-<n>), with one commit and a passed check. */
async function inReview(n: number, opts: { check?: boolean } = {}) {
  const r = (await call(`/projects/${projectId}/tickets/ENG-${n}/work`, { method: 'POST', body: { checkout: 'worktree' } })).body;
  await waitFor(() => factory.manager.get(r.sessionId).state.lastTurn, TURN, 'work turn');
  const item = (await factory.work.get(projectId, r.workItemId))!;
  const wt = (item.checkout as { path: string }).path;
  commit(wt, `eng-${n}.ts`);
  await call(`/projects/${projectId}/sessions/${r.sessionId}/review`, { method: 'POST' });
  if (opts.check !== false) {
    const c = (await call(`/projects/${projectId}/work/${item.id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body;
    await waitFor(() => factory.manager.get(c.sessionId).state.lastTurn, TURN, 'check');
    await call(`/projects/${projectId}/work/${item.id}/checks/${c.checkId}/verdict`, { method: 'POST', body: { result: 'passed' } });
  }
  return { id: item.id as string, wt, sessionId: r.sessionId as string, branch: `worktree-eng-${n}-ticket-${n}` };
}
const create = (id: string, b: Record<string, unknown>) => call(`/projects/${projectId}/work/${id}/pr`, { method: 'POST', body: { title: 'A title', body: 'A body', base: 'staging', draft: false, ...b } });

beforeAll(async () => {
  dir = tempDir();
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  process.env.FAKE_GH_LOG = join(dir, 'gh.jsonl');
  process.env.FAKE_GH_STATE = join(dir, 'gh-state.json');
  process.env.FAKE_GIT_LOG = join(dir, 'git-argv');
  setGh({ auth: true, prs: [] });
  // Every git command anyone runs from here on is recorded (argv, NUL-separated), then run for real.
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'git'), `#!/bin/sh\nprintf '%s\\0' "$*" >> "$FAKE_GIT_LOG"\nexec ${realGit} "$@"\n`);
  chmodSync(join(dir, 'bin', 'git'), 0o755);
  process.env.PATH = `${join(dir, 'bin')}:${process.env.PATH}`;
  ({ root, origin } = gitRepo(dir));
  mkdirSync(join(root, '.claude', 'skills', 'run-specs'), { recursive: true });
  writeFileSync(join(root, '.claude', 'skills', 'run-specs', 'SKILL.md'), '---\nname: run-specs\ndescription: Run the specs.\n---\nRun.\n');
  mkdirSync(join(root, '.github'));
  writeFileSync(join(root, '.github', 'pull_request_template.md'), '## Summary\n\n## How it was tested\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'skills and template');
  git(root, 'push', '-q', 'origin', 'staging');
  const linear = fakeLinear();
  for (let n = 1; n <= 12; n++) linear.state.issues.push(issue(n));
  factory = await createFactory({
    port: PORT,
    home: join(dir, 'home'),
    eventsDir: join(dir, 'home', 'events'),
    dev: false,
    apiOnly: true,
    adapter: new StreamJsonAdapter(FAKE_CLAUDE),
    linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch },
    gh: FAKE_GH,
  });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
  projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
});
afterAll(async () => {
  await factory.close();
  delete process.env.CLAUDE_CONFIG_DIR;
  // I6, over everything this file ran: no force, no reset, no forced removal, and Vactory never commits.
  const all = gitLog();
  expect(all.length).toBeGreaterThan(20);
  for (const a of all) {
    expect(a).not.toMatch(/(^|\s)(--force\S*|-f)(\s|$)/);
    expect(a).not.toMatch(/(^|\s)reset(\s|$)/);
  }
  for (const g of ghLog()) expect(g.args.join(' ')).not.toMatch(/--force|-f\b/);
});

describe('Create PR', () => {
  it('offers Linear’s branch name while the branch was never pushed, the base, and the repository’s template', async () => {
    const { id, branch } = await inReview(1);
    expect((await call(`/projects/${projectId}/work/${id}/pr`)).body).toEqual({
      exists: true,
      branch,
      upstream: false,
      suggestedBranch: 'me/eng-1-ticket-1',
      base: 'staging',
      bases: ['staging'],
      template: '.github/pull_request_template.md',
    });
  });

  it('renames to Linear’s branch name, pushes without force, creates the PR with the text verbatim (D2, I6, I8)', async () => {
    const { id, wt, branch } = await inReview(2);
    const before = ghLog().length;
    const title = 'Fix "quotes" $(touch PWNED) `id` & ; | done';
    const body = 'Body with $(touch PWNED2) and "quotes"\n\n```sh\nrm -rf /\n```\n';
    const r = await create(id, { title, body, branch: 'me/eng-2-ticket-2', draft: true });
    expect(r.status).toBe(200);
    expect(r.body.steps).toEqual([`Renamed ${branch} to me/eng-2-ticket-2`, 'Pushed me/eng-2-ticket-2 to origin', 'Created https://github.com/acme/shop/pull/1']);
    expect(r.body.item).toMatchObject({ phase: 'pr', pr: { url: 'https://github.com/acme/shop/pull/1', number: 1, state: 'open', draft: true, branch: 'me/eng-2-ticket-2', base: 'staging' } });
    expect(r.body.item.history.at(-1)).toMatchObject({ phase: 'pr', by: 'you' });
    // The worktree now has the renamed branch, and the remote has it.
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('me/eng-2-ticket-2');
    expect(git(root, 'ls-remote', '--heads', origin, 'me/eng-2-ticket-2')).toContain('refs/heads/me/eng-2-ticket-2');
    // What gh received: the title as one argument, the body on stdin, both untouched; nothing ran.
    const createCall = ghLog().slice(before).find((g) => g.args[1] === 'create')!;
    expect(createCall.args).toEqual(['pr', 'create', '--base', 'staging', '--head', 'me/eng-2-ticket-2', '--title', title, '--body-file', '-', '--draft']);
    expect(createCall.stdin).toBe(body);
    expect(createCall.cwd).toBe(wt);
    expect(existsSync(join(wt, 'PWNED')) || existsSync(join(wt, 'PWNED2')) || existsSync(join(root, 'PWNED'))).toBe(false);
    expect(ghState().prs[0]).toMatchObject({ title, body, isDraft: true, headRefName: 'me/eng-2-ticket-2' });
    // Only once: a second Create PR is refused.
    expect((await create(id, { branch: 'me/eng-2-ticket-2' })).body.code).toBe('exists');
  });

  it('I7: adopts a pull request that is already open for the branch, without creating another', async () => {
    const { id, branch } = await inReview(3);
    git(root, 'push', '-q', origin, branch); // e.g. Claude pushed and opened one itself
    const state = ghState();
    state.prs.push({ number: 99, url: 'https://github.com/acme/shop/pull/99', headRefName: branch, baseRefName: 'staging', title: 'By Claude', body: '', state: 'OPEN', isDraft: false });
    setGh(state);
    const before = ghLog().length;
    const r = await create(id, { branch });
    expect(r.body).toMatchObject({ adopted: true, url: 'https://github.com/acme/shop/pull/99', item: { phase: 'pr', pr: { number: 99, url: 'https://github.com/acme/shop/pull/99' } } });
    expect(ghLog().slice(before).some((g) => g.args[1] === 'create')).toBe(false);
    expect(ghState().prs.filter((p: any) => p.headRefName === branch)).toHaveLength(1);
  });

  it('I6: refuses uncommitted changes and asks Claude to commit them instead of committing', async () => {
    const { id, wt, sessionId } = await inReview(4);
    writeFileSync(join(wt, 'forgotten.ts'), 'x\n');
    const gitBefore = gitLog().length;
    const r = await create(id, { branch: 'me/eng-4-ticket-4' });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'uncommitted', files: [{ path: 'forgotten.ts', status: 'untracked' }] });
    expect(gitLog().slice(gitBefore).some((a) => /^(-c \S+ )*(push|commit|branch -m)/.test(a) || / (push|commit) /.test(` ${a} `))).toBe(false);
    const ask = (await call(`/projects/${projectId}/work/${id}/ask-commit`, { method: 'POST' })).body;
    expect(ask.sessionId).toBe(sessionId);
    const sent = factory.manager.get(sessionId).state.items.filter((i) => i.kind === 'user').at(-1) as { text: string };
    expect(sent.text).toContain('commit the outstanding changes');
    expect(sent.text).toContain('- forgotten.ts (untracked)');
    // The work session (Claude) commits; the check now covers older code, so Create PR asks first (D7, I5).
    await waitFor(() => git(wt, 'status', '--porcelain') === '', TURN, 'Claude committed');
    expect(git(wt, 'log', '-1', '--format=%s')).toBe('Commit the outstanding changes');
    expect((await create(id, { branch: 'me/eng-4-ticket-4' })).body).toMatchObject({ code: 'confirm', problems: ['/run-specs checked older code.'] });
    expect((await create(id, { branch: 'me/eng-4-ticket-4', confirm: true })).status).toBe(200);
  });

  it('D7: asks before creating when checks are missing, failed or stale; never blocks once confirmed', async () => {
    const { id, wt } = await inReview(5, { check: false });
    const r = await create(id, { branch: 'me/eng-5-ticket-5' });
    expect(r.body).toMatchObject({ code: 'confirm', problems: ['No checks were run.'] });
    const c = (await call(`/projects/${projectId}/work/${id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body;
    await waitFor(() => factory.manager.get(c.sessionId).state.lastTurn, TURN, 'check');
    await call(`/projects/${projectId}/work/${id}/checks/${c.checkId}/verdict`, { method: 'POST', body: { result: 'issues' } });
    commit(wt, 'after-check.ts');
    expect((await create(id, { branch: 'me/eng-5-ticket-5' })).body.problems).toEqual(['/run-specs found issues.', '/run-specs checked older code.']);
    expect((await create(id, { branch: 'me/eng-5-ticket-5', confirm: true })).status).toBe(200);
  });

  it('says how to sign in when gh is not signed in, and refuses an unusable branch name', async () => {
    const { id } = await inReview(6);
    setGh({ ...ghState(), auth: false });
    const r = await create(id, { branch: 'me/eng-6-ticket-6' });
    setGh({ ...ghState(), auth: true });
    expect(r.body).toMatchObject({ code: 'gh-auth', error: expect.stringContaining('gh auth login') });
    expect((await create(id, { branch: '--upload-pack=evil' })).status).toBe(400);
    expect((await create(id, { branch: 'a..b' })).status).toBe(400);
  });

  it('keeps the name of a branch that is already on the remote', async () => {
    const { id, branch } = await inReview(7);
    git(root, 'push', '-q', '-u', 'origin', branch);
    const p = (await call(`/projects/${projectId}/work/${id}/pr`)).body;
    expect(p).toMatchObject({ upstream: true, suggestedBranch: branch });
    expect((await create(id, { branch: 'me/eng-7-ticket-7' })).body.code).toBe('pushed');
  });
});

describe('after the pull request', () => {
  it('I4: only GitHub’s merged or closed state makes the work done', async () => {
    const { id } = await inReview(8);
    const pr = (await create(id, { branch: 'me/eng-8-ticket-8' })).body.item.pr;
    const refresh = () => call(`/projects/${projectId}/work/${id}/pr/refresh`, { method: 'POST' });
    expect((await refresh()).body.phase).toBe('pr');
    expect((await call(`/projects/${projectId}/work/${id}/phase`, { method: 'POST', body: { to: 'done' } })).status).toBe(400);
    const state = ghState();
    state.prs.find((p: any) => p.url === pr.url).state = 'MERGED';
    setGh(state);
    const done = (await refresh()).body;
    expect(done.phase).toBe('done');
    expect(done.pr.state).toBe('merged');
    expect(done.history.at(-1)).toMatchObject({ phase: 'done', by: 'github', note: 'Pull request merged' });
  });

  it('I6: removes a finished worktree only when nothing would be lost, and keeps the branch', async () => {
    const { id, wt } = await inReview(9);
    const pr = (await create(id, { branch: 'me/eng-9-ticket-9' })).body.item.pr;
    const remove = () => call(`/projects/${projectId}/work/${id}/worktree/remove`, { method: 'POST' });
    expect((await remove()).status).toBe(409); // not done yet
    const state = ghState();
    state.prs.find((p: any) => p.url === pr.url).state = 'MERGED';
    setGh(state);
    await call(`/projects/${projectId}/work/${id}/pr/refresh`, { method: 'POST' });
    writeFileSync(join(wt, 'scratch.txt'), 'x\n');
    expect((await remove()).body.code).toBe('uncommitted');
    execFileSync('rm', [join(wt, 'scratch.txt')]);
    commit(wt, 'local-only.ts');
    expect((await remove()).body.code).toBe('unpushed');
    git(wt, 'push', '-q', 'origin', 'me/eng-9-ticket-9');
    const r = await remove();
    expect(r.body).toEqual({ ok: true });
    expect(existsSync(wt)).toBe(false);
    expect(git(root, 'branch', '--list', 'me/eng-9-ticket-9')).toContain('me/eng-9-ticket-9');
    expect(gitLog().filter((a) => a.includes('worktree remove'))).toEqual([expect.not.stringMatching(/--force/)]);
  });
});

describe('Draft with Claude', () => {
  it('drafts in one plan-mode turn that keeps no transcript, in the work’s worktree, with the template', async () => {
    const { id, wt } = await inReview(10);
    const before = launches(process.env.FAKE_CLAUDE_LOG!).length;
    const r = (await call(`/projects/${projectId}/work/${id}/pr/draft`, { method: 'POST' })).body;
    expect(r).toEqual({ title: 'Add name search to the scoreboard', body: '## Summary\nSearch players by name.\n\n```ts\nsearchPlayers("ann")\n```\n\n## Verification\nunknown' });
    const l = launches(process.env.FAKE_CLAUDE_LOG!).slice(before);
    expect(l).toHaveLength(1);
    expect(l[0].args).toEqual(expect.arrayContaining(['--no-session-persistence', '--permission-mode', 'plan', '--worktree', 'eng-10-ticket-10']));
    // Nothing was saved: no transcript in any checkout.
    const sid = l[0].args[l[0].args.indexOf('--session-id') + 1];
    expect(execFileSync('find', [join(dir, 'claude-config'), '-name', `${sid}.jsonl`], { encoding: 'utf8' }).trim()).toBe('');
    expect(git(wt, 'worktree', 'list')).toContain(worktreePath(root, 'eng-10-ticket-10'));
  });
});
