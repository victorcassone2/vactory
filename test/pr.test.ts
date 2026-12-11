/**
 * Step 6 of the Review phase: the pull request.
 * I4: merged or closed on GitHub, and only that, makes the work done (by GitHub).
 * I6: nothing Vactory runs discards work: no force push, no forced removal, no reset.
 * I7: Create PR never makes a second pull request for a branch; an existing one is adopted.
 * I8: the person's text reaches gh verbatim, as one argument (title) or on stdin (body).
 * D3: Vactory commits only on the person's click in Review or PRs, and exactly the files they chose, as they were shown, on the work's
 *     own branch, with their hooks; a refused commit leaves everything as it was.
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
import { matchPeople } from '../src/lib/people';
import { fakeLinear, GOOD_KEY, issue } from './fake-linear';
import { apiClient, commit, draftPrompts, FAKE_CLAUDE, git, gitRepo, launches, tempDir, waitFor } from './helpers';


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
    // It proposes no fixes, so it passed (design-pass.md V1).
    await waitFor(() => factory.manager.get(c.sessionId).state.lastTurn, TURN, 'check');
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
  for (let n = 1; n <= 30; n++) linear.state.issues.push(issue(n));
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
  // I6, over everything this file ran: no force, no reset, no forced removal, no commit past a hook or over another.
  const all = gitLog();
  expect(all.length).toBeGreaterThan(20);
  for (const a of all) {
    expect(a).not.toMatch(/(^|\s)(--force\S*|-f)(\s|$)/);
    expect(a).not.toMatch(/(^|\s)reset(\s|$)/);
    expect(a).not.toMatch(/(^|\s)(--no-verify|--amend)(\s|$)/);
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

  it('renames to Linear’s branch name, pushes without force, creates the PR with the text verbatim below the ticket’s link (D2, I6, I8)', async () => {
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
    // What gh received: the title as one argument, the body on stdin below the ticket's link, both untouched; nothing ran.
    const createCall = ghLog().slice(before).find((g) => g.args[1] === 'create')!;
    expect(createCall.args).toEqual(['pr', 'create', '--base', 'staging', '--head', 'me/eng-2-ticket-2', '--title', title, '--body-file', '-', '--draft']);
    const posted = `Linear: [ENG-2](https://linear.app/acme/issue/ENG-2)\n\n${body}`;
    expect(createCall.stdin).toBe(posted);
    expect(createCall.cwd).toBe(wt);
    expect(existsSync(join(wt, 'PWNED')) || existsSync(join(wt, 'PWNED2')) || existsSync(join(root, 'PWNED'))).toBe(false);
    expect(ghState().prs[0]).toMatchObject({ title, body: posted, isDraft: true, headRefName: 'me/eng-2-ticket-2' });
    expect(r.body.item.pr.body).toBe(posted);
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

  it('refuses uncommitted changes, and commits nothing itself', async () => {
    const { id, wt } = await inReview(4);
    writeFileSync(join(wt, 'forgotten.ts'), 'x\n');
    const gitBefore = gitLog().length;
    const r = await create(id, { branch: 'me/eng-4-ticket-4' });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'uncommitted', files: [{ path: 'forgotten.ts', status: 'untracked' }] });
    expect(gitLog().slice(gitBefore).some((a) => /^(-c \S+ )*(push|commit|branch -m)/.test(a) || / (push|commit) /.test(` ${a} `))).toBe(false);
    const g = (await call(`/projects/${projectId}/work/${id}/changes`)).body.git;
    expect((await call(`/projects/${projectId}/work/${id}/commit`, { method: 'POST', body: { message: 'Add the forgotten file', paths: ['forgotten.ts'], head: g.head, tree: g.tree } })).status).toBe(200);
    // The check now covers older code, so Create PR asks first (D7, I5).
    expect((await create(id, { branch: 'me/eng-4-ticket-4' })).body).toMatchObject({ code: 'confirm', problems: ['/run-specs checked older code.'] });
    expect((await create(id, { branch: 'me/eng-4-ticket-4', confirm: true })).status).toBe(200);
  });

  it('D7: asks before creating when checks are missing, have open fixes or are stale; never blocks once confirmed', async () => {
    const { id, wt } = await inReview(5, { check: false });
    const r = await create(id, { branch: 'me/eng-5-ticket-5' });
    expect(r.body).toMatchObject({ code: 'confirm', problems: ['No checks were run.'] });
    // A check whose report proposes a fix: its verdict follows from that fix while it is open (V1).
    process.env.FAKE_CLAUDE_FIXES = JSON.stringify([{ problem: 'Totals round per cart.', severity: 'major' }]);
    try {
      const c = (await call(`/projects/${projectId}/work/${id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body;
      await waitFor(() => factory.manager.get(c.sessionId).state.lastTurn, TURN, 'check');
    } finally {
      delete process.env.FAKE_CLAUDE_FIXES;
    }
    commit(wt, 'after-check.ts');
    expect((await create(id, { branch: 'me/eng-5-ticket-5' })).body.problems).toEqual(['/run-specs: 1 of 1 fixes still open.', '/run-specs checked older code.']);
    expect((await create(id, { branch: 'me/eng-5-ticket-5', confirm: true })).status).toBe(200);
  });

  it('V1: a check passes once its open fixes are resolved, and the newest run of a skill is the one that counts', async () => {
    const { id } = await inReview(27, { check: false });
    process.env.FAKE_CLAUDE_FIXES = JSON.stringify([{ problem: 'One thing.' }, { problem: 'Another.' }]);
    let first: { checkId: string; sessionId: string };
    try {
      first = (await call(`/projects/${projectId}/work/${id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body;
      await waitFor(() => factory.manager.get(first.sessionId).state.lastTurn, TURN, 'check');
    } finally {
      delete process.env.FAKE_CLAUDE_FIXES;
    }
    const outcome = async () => (await call(`/projects/${projectId}/review/status`)).body.find((s: any) => s.itemId === id).checks;
    expect(await outcome()).toEqual([expect.objectContaining({ checkId: first.checkId, fixes: { open: 2, total: 2 }, verdict: 'issues' })]);
    const keys = (await call(`/projects/${projectId}/work/${id}/checks`)).body[0].fixes.map((f: any) => f.key);
    await call(`/projects/${projectId}/work/${id}/checks/${first.checkId}/resolved`, { method: 'POST', body: { key: keys[0], resolved: true } });
    expect(await outcome()).toEqual([expect.objectContaining({ fixes: { open: 1, total: 2 }, verdict: 'issues' })]);
    await call(`/projects/${projectId}/work/${id}/checks/${first.checkId}/resolved`, { method: 'POST', body: { key: keys[1], resolved: true } });
    expect(await outcome()).toEqual([expect.objectContaining({ fixes: { open: 0, total: 2 }, verdict: 'passed' })]);
    // Run again, with nothing to fix: only the new run counts.
    const again = (await call(`/projects/${projectId}/work/${id}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body;
    await waitFor(() => factory.manager.get(again.sessionId).state.lastTurn, TURN, 'check again');
    expect(await outcome()).toEqual([expect.objectContaining({ checkId: again.checkId, fixes: { open: 0, total: 0 }, verdict: 'passed' })]);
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

describe('Reviewers', () => {
  const people = [{ login: 'octo-me', name: 'Me' }, { login: 'ann-b', name: 'Ann Bell' }, { login: 'bob' }];
  const asked = (since: number) => ghLog().slice(since).filter((g) => g.args.some((a) => a.endsWith('/requested_reviewers')));
  const offered = async (id: string) => (await call(`/projects/${projectId}/work/${id}/pr/people`)).body;

  it('offers the people GitHub names, without the person, and says when it cannot', async () => {
    const { id } = await inReview(20, { check: false });
    expect(await offered(id)).toEqual({ people: null });
    setGh({ ...ghState(), people });
    expect(await offered(id)).toEqual({ people: [{ login: 'ann-b', name: 'Ann Bell' }, { login: 'bob' }] });
  });

  it('asks the chosen people once the pull request is made, and nobody when none are chosen', async () => {
    setGh({ ...ghState(), people });
    const a = await inReview(21);
    const before = ghLog().length;
    const r = await create(a.id, { branch: a.branch, reviewers: ['ann-b', 'bob', 'ann-b'] });
    expect(r.body.steps.at(-1)).toBe('Asked ann-b, bob to review');
    expect(r.body.reviewError).toBeUndefined();
    expect(asked(before).map((g) => JSON.parse(g.stdin))).toEqual([{ reviewers: ['ann-b', 'bob'] }]);
    expect(ghState().prs.find((p: any) => p.headRefName === a.branch).requested).toEqual(['ann-b', 'bob']);
    // Creating it names no reviewers: a refused one cannot make that fail.
    expect(ghLog().slice(before).find((g) => g.args[1] === 'create')!.args).not.toContain('--reviewer');

    const b = await inReview(22);
    const then = ghLog().length;
    expect((await create(b.id, { branch: b.branch })).status).toBe(200);
    expect(asked(then)).toEqual([]);
  });

  it('keeps the pull request when GitHub refuses a reviewer, and says nobody was asked', async () => {
    setGh({ ...ghState(), people });
    const { id, branch } = await inReview(23);
    const before = ghLog().length;
    for (const bad of ['--admin', 'a b', 'acme/team', '']) expect((await create(id, { branch, reviewers: [bad] })).status).toBe(400);
    expect(ghLog().length).toBe(before);
    const r = await create(id, { branch, reviewers: ['bob', 'stranger'] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ item: { phase: 'pr', pr: { state: 'open' } }, reviewError: expect.stringMatching(/^bob, stranger could not be asked to review: Reviews may only be requested from collaborators\./) });
    expect(r.body.steps.join()).not.toContain('Asked');
    const made = ghState().prs.filter((p: any) => p.headRefName === branch);
    expect(made).toHaveLength(1);
    expect(made[0].requested).toBeUndefined();
  });

  it('also asks them for a pull request that was already open and is adopted', async () => {
    setGh({ ...ghState(), people });
    const { id, branch } = await inReview(24);
    git(root, 'push', '-q', origin, branch);
    const s = ghState();
    s.prs.push({ number: s.prs.length + 1, url: `https://github.com/acme/shop/pull/${s.prs.length + 1}`, headRefName: branch, baseRefName: 'staging', title: 'By Claude', body: '', state: 'OPEN', isDraft: false });
    setGh(s);
    const r = await create(id, { branch, reviewers: ['bob'] });
    expect(r.body).toMatchObject({ adopted: true, steps: [expect.stringContaining('already open'), 'Asked bob to review'] });
    expect(ghState().prs.find((p: any) => p.headRefName === branch).requested).toEqual(['bob']);
  });

  it('counts the pull requests each was asked to review or reviewed, once each; without that count, the people are still offered', async () => {
    const { id } = await inReview(25, { check: false });
    const by = (login: string | null) => ({ author: login && { login } });
    const prs = [
      { requested: ['bob', 'bob'], activity: { reviews: [by('bob'), by('bob'), by('octo-me'), by('coderabbitai')] } },
      { activity: { reviews: [by('bob'), by(null)] } }, // reviewed without being asked; an account that is gone
      { requested: ['ann-b', 'left-the-team'] },
      { requested: [null] }, // a team, not a person
    ];
    const before = ghState();
    setGh({ ...before, people, prs });
    expect(await offered(id)).toEqual({ people: [{ login: 'ann-b', name: 'Ann Bell', times: 1 }, { login: 'bob', times: 2 }] });
    setGh({ ...before, people, prs, noSearch: true });
    expect(await offered(id)).toEqual({ people: [{ login: 'ann-b', name: 'Ann Bell' }, { login: 'bob' }] });
    setGh(before);
  });

  it('finds people by login or any of their names, those who review most often first', () => {
    const all = [{ login: 'zed', name: 'Ann Zed' }, { login: 'ann-b', name: 'Bell' }, { login: 'bob', name: 'Bob Hannover' }];
    const find = (q: string, chosen: string[] = [], times: Record<string, number> = {}) => matchPeople(all.map((p) => ({ ...p, times: times[p.login] })), q, chosen).map((p) => p.login);
    expect(find('')).toEqual(['ann-b', 'bob', 'zed']);
    expect(find('', [], { zed: 12, bob: 14 })).toEqual(['bob', 'zed', 'ann-b']);
    expect(find('ann', [], { zed: 1, bob: 14 })).toEqual(['zed', 'ann-b', 'bob']); // a better match comes before a more frequent person
    expect(find('ann')).toEqual(['ann-b', 'zed', 'bob']);
    expect(find('@BOB')).toEqual(['bob']);
    expect(find('ann', ['ann-b'])).toEqual(['zed', 'bob']);
    expect(find('nobody')).toEqual([]);
  });
});

describe('Commit in Review (D3)', () => {
  const shown = async (id: string) => (await call(`/projects/${projectId}/work/${id}/changes`)).body.git as { head: string; tree: string; branch: string; uncommitted: { path: string; status: string }[] };
  const commitIn = async (id: string, b: { paths?: string[]; message?: string; head?: string; tree?: string }) => {
    const g = await shown(id);
    return call(`/projects/${projectId}/work/${id}/commit`, { method: 'POST', body: { message: 'A message', paths: g.uncommitted.map((f) => f.path), head: g.head, tree: g.tree, ...b } });
  };
  const status = (wt: string) => execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' }).split('\n').filter(Boolean);
  const hook = join('.git', 'hooks', 'pre-commit');

  it('commits the chosen files as they are on disk, whatever is staged, and nothing else; nothing is pushed', async () => {
    const { id, wt, branch } = await inReview(13, { check: false });
    for (const f of ['part.ts', 'other.ts', 'old-name.ts', 'gone.ts', 'star.ts', 'left.ts']) writeFileSync(join(wt, f), `${f}\nline 2\nline 3\n`);
    git(wt, 'add', '.');
    git(wt, 'commit', '-q', '-m', 'files');
    const head = git(wt, 'rev-parse', 'HEAD');
    writeFileSync(join(wt, 'part.ts'), 'staged\n');
    git(wt, 'add', 'part.ts');
    writeFileSync(join(wt, 'part.ts'), 'on disk\n'); // what the diff in Review shows
    writeFileSync(join(wt, 'other.ts'), 'staged, not chosen\n');
    git(wt, 'add', 'other.ts');
    git(wt, 'mv', 'old-name.ts', 'new-name.ts');
    execFileSync('rm', [join(wt, 'gone.ts')]);
    writeFileSync(join(wt, 's*.ts'), 'a literal star\n'); // as a pattern it would also take star.ts
    writeFileSync(join(wt, 'star.ts'), 'not chosen\n');
    writeFileSync(join(wt, 'notes.txt'), 'not chosen\n');
    const message = '# Fix "quotes" $(touch PWNED)\n\nWhy:\n# not a comment';
    const r = await commitIn(id, { paths: ['part.ts', 'new-name.ts', 'gone.ts', 's*.ts'], message });
    expect(r.body).toEqual({ head: git(wt, 'rev-parse', 'HEAD'), branch });
    expect(git(wt, 'rev-parse', 'HEAD~1')).toBe(head);
    expect(git(wt, 'log', '-1', '--format=%B')).toBe(message);
    expect(git(wt, 'log', '-1', '--format=%an <%ae>')).toBe('Test <test@example.com>');
    expect(git(wt, 'show', '--format=', '--name-status', '-M', 'HEAD').split('\n').sort()).toEqual(['A\ts*.ts', 'D\tgone.ts', 'M\tpart.ts', 'R100\told-name.ts\tnew-name.ts']);
    expect(git(wt, 'show', 'HEAD:part.ts')).toBe('on disk');
    expect(status(wt).sort()).toEqual([' M star.ts', '?? notes.txt', 'M  other.ts']);
    expect(existsSync(join(wt, 'PWNED'))).toBe(false);
    expect(git(root, 'ls-remote', '--heads', origin, branch)).toBe('');
    // The rest, and the pull request is no longer held up by it.
    expect((await create(id, { branch })).body.code).toBe('uncommitted');
    expect((await commitIn(id, {})).status).toBe(200);
    expect(status(wt)).toEqual([]);
    expect((await create(id, { branch })).body.code).toBe('confirm'); // only: no checks were run
  });

  it('refuses when the files or the branch changed since they were shown', async () => {
    const { id, wt } = await inReview(14, { check: false });
    writeFileSync(join(wt, 'a.ts'), 'seen\n');
    const seen = await shown(id);
    writeFileSync(join(wt, 'a.ts'), 'changed by a session\n');
    const edited = await commitIn(id, { head: seen.head, tree: seen.tree });
    expect([edited.status, edited.body.code]).toEqual([409, 'changed']);
    const again = await shown(id);
    commit(wt, 'b.ts');
    expect((await commitIn(id, { head: again.head, tree: again.tree })).body.code).toBe('changed');
    expect((await commitIn(id, { paths: ['a.ts', 'never-there.ts'] })).body.code).toBe('changed');
    expect(git(wt, 'log', '-1', '--format=%s')).toBe('add b.ts');
    expect(status(wt)).toEqual(['?? a.ts']);
    // Twice at once: one commit.
    const now = await shown(id);
    const both = await Promise.all([1, 2].map(() => commitIn(id, { paths: ['a.ts'], head: now.head, tree: now.tree })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(git(wt, 'rev-list', '--count', `${now.head}..HEAD`)).toBe('1');
    expect(status(wt)).toEqual([]);
  });

  it('runs the person’s hooks; one that refuses is quoted, and leaves the files and what is staged as they were', async () => {
    const { id, wt } = await inReview(15, { check: false });
    writeFileSync(join(wt, 'new.ts'), 'x\n');
    writeFileSync(join(wt, 'staged.ts'), 'y\n');
    git(wt, 'add', 'staged.ts');
    const [head, before] = [git(wt, 'rev-parse', 'HEAD'), status(wt)];
    // The hook sees only the chosen files, and its own patterns work.
    writeFileSync(join(root, hook), '#!/bin/sh\necho "lint: $(git diff --cached --name-only -- "*.ts")"\nexit 1\n');
    chmodSync(join(root, hook), 0o755);
    try {
      const r = await commitIn(id, { paths: ['new.ts'] });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'commit', output: 'lint: new.ts' });
      expect(git(wt, 'rev-parse', 'HEAD')).toBe(head);
      expect(status(wt)).toEqual(before);
    } finally {
      execFileSync('rm', [join(root, hook)]);
    }
    expect((await commitIn(id, { paths: ['new.ts'] })).status).toBe(200);
    expect(status(wt)).toEqual(['A  staged.ts']);
  });

  it('never commits conflict markers or another repository, nor to the base branch, nor outside Review and PRs', async () => {
    const { id, wt, branch } = await inReview(16, { check: false });
    writeFileSync(join(wt, 'eng-16.ts'), 'mine\n');
    git(wt, 'stash', '-q');
    writeFileSync(join(wt, 'eng-16.ts'), 'theirs\n');
    git(wt, 'commit', '-q', '-a', '-m', 'theirs');
    expect(() => git(wt, 'stash', 'pop')).toThrow();
    mkdirSync(join(wt, 'nested'));
    git(join(wt, 'nested'), 'init', '-q');
    writeFileSync(join(wt, 'nested', 'x'), 'x\n');
    git(join(wt, 'nested'), 'add', '.');
    git(join(wt, 'nested'), '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'x');
    const head = git(wt, 'rev-parse', 'HEAD');
    expect((await shown(id)).uncommitted).toEqual(expect.arrayContaining([{ path: 'eng-16.ts', status: 'conflicted' }, { path: 'nested/', status: 'untracked' }]));
    expect((await commitIn(id, { paths: ['eng-16.ts'] })).body.error).toBe('eng-16.ts has conflicts. Resolve them first.');
    expect((await commitIn(id, { paths: ['nested/'] })).body.error).toContain('another repository');
    git(wt, 'checkout', '-q', '--ours', 'eng-16.ts');
    git(wt, 'add', 'eng-16.ts');
    execFileSync('rm', ['-r', join(wt, 'nested')]);
    writeFileSync(join(wt, 'fine.ts'), 'x\n');
    for (const b of [{ paths: [] }, { message: '  ' }, { head: '--amend' }, { tree: '' }]) expect((await commitIn(id, b)).status).toBe(400);
    // The worktree on the base branch itself (the project's folder lets go of it first).
    git(root, 'checkout', '-q', '-b', 'elsewhere');
    git(wt, 'checkout', '-q', 'staging');
    try {
      expect((await commitIn(id, {})).body.error).toContain('is on staging itself');
    } finally {
      git(wt, 'checkout', '-q', branch);
      git(root, 'checkout', '-q', 'staging');
      git(root, 'branch', '-q', '-D', 'elsewhere');
    }
    await call(`/projects/${projectId}/work/${id}/phase`, { method: 'POST', body: { to: 'work' } });
    expect((await commitIn(id, {})).body.error).toBe('Commit here while the work is in Review or PRs.');
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(status(wt)).toEqual(['?? fine.ts']);
  });

  it('drafts the message like the person’s own last ones, from the chosen files, without a session', async () => {
    const { id, wt, sessionId } = await inReview(17, { check: false });
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'Show ranks to @members (ENG-2)\n\nThey were hidden until the first pick.');
    git(wt, '-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-q', '--allow-empty', '-m', 'chore(x): SOMEONE ELSE WROTE THIS');
    writeFileSync(join(wt, 'eng-17.ts'), 'rounded per line\n');
    writeFileSync(join(wt, 'new.ts'), '@Component\nexport const rounded = 1;\n');
    writeFileSync(join(wt, 'secret-notes.txt'), 'NOT CHOSEN\n');
    const [head, before, said, launched] = [git(wt, 'rev-parse', 'HEAD'), status(wt), factory.manager.get(sessionId).state.items.length, launches(process.env.FAKE_CLAUDE_LOG!).length];
    const draft = (b: object) => call(`/projects/${projectId}/work/${id}/commit/draft`, { method: 'POST', body: { paths: ['eng-17.ts', 'new.ts'], ...b } });
    const r = await draft({ message: 'it is about the totals' });
    expect(r.body).toEqual({ message: 'Round totals per line (ENG-17)\n\nThe @rounded rows were off by a cent.' });
    const prompt = draftPrompts(process.env.FAKE_CLAUDE_LOG!).at(-1)!;
    expect(prompt).toContain('Message 1:\nShow ranks to \\@members (ENG-2)\n\nThey were hidden until the first pick.');
    expect(prompt).not.toContain('SOMEONE ELSE WROTE THIS');
    expect(prompt).toContain('+rounded per line');
    expect(prompt).toContain('+export const rounded = 1;');
    expect(prompt).not.toMatch(/secret-notes|NOT CHOSEN/);
    expect(prompt).toContain('keep what it says:\nit is about the totals');
    expect(prompt).not.toMatch(/(?<![\w\\])@\w/); // Claude Code would attach a file for each
    // One turn that keeps no transcript and opens no checkout; the work's session is not asked, and nothing is committed or staged.
    const l = launches(process.env.FAKE_CLAUDE_LOG!).slice(launched);
    expect(l).toHaveLength(1);
    expect(l[0].args).toEqual(expect.arrayContaining(['--no-session-persistence', '--permission-mode', 'plan', '--strict-mcp-config']));
    expect(l[0].args).not.toContain('--worktree');
    expect(factory.manager.get(sessionId).state.items.length).toBe(said);
    expect([git(wt, 'rev-parse', 'HEAD'), status(wt)]).toEqual([head, before]);
    // An answer that is not a message is not offered as one.
    expect((await draft({ message: 'PROSE' })).body.error).toContain('did not answer with a message');
    expect((await draft({ paths: ['gone-meanwhile.ts'] })).status).toBe(409);
  });

  it('in the project’s folder, commits only while the work’s branch is checked out there', async () => {
    const s = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout: 'main' } })).body.sessionId;
    git(root, 'checkout', '-q', '-b', 'in-folder');
    try {
      await call(`/sessions/${s}/messages`, { method: 'POST', body: { text: 'work' } });
      await waitFor(() => factory.manager.get(s).state.lastTurn, TURN, 'turn');
      commit(root, 'folder.ts');
      const id = (await call(`/projects/${projectId}/sessions/${s}/review`, { method: 'POST' })).body.id;
      writeFileSync(join(root, 'more.ts'), 'x\n');
      const seen = await shown(id);
      git(root, 'checkout', '-q', 'staging');
      const r = await commitIn(id, { paths: ['more.ts'], head: seen.head, tree: seen.tree });
      expect(r.body.error).toBe('The project’s folder has staging checked out, not in-folder.');
      git(root, 'checkout', '-q', 'in-folder');
      expect((await commitIn(id, {})).body.branch).toBe('in-folder');
      expect(git(root, 'show', '--format=', '--name-only', 'HEAD')).toBe('more.ts');
      expect(status(root)).toEqual(['?? .claude/worktrees/']); // the other work's checkouts, which are not this one's files
    } finally {
      git(root, 'checkout', '-q', 'staging');
    }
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
    // The change is in the message, so Claude writes in one turn instead of reading the branch first.
    const prompt = draftPrompts(process.env.FAKE_CLAUDE_LOG!).at(-1)!;
    expect(prompt).toContain('do not use tools');
    expect(prompt).toContain('The change itself (git diff against the merge-base');
    expect(prompt).toContain('+++ b/eng-10.ts');
    // Nothing was saved: no transcript in any checkout.
    const sid = l[0].args[l[0].args.indexOf('--session-id') + 1];
    expect(execFileSync('find', [join(dir, 'claude-config'), '-name', `${sid}.jsonl`], { encoding: 'utf8' }).trim()).toBe('');
    expect(git(wt, 'worktree', 'list')).toContain(worktreePath(root, 'eng-10-ticket-10'));
  });
});

describe('the ticket’s link at the top of a pull request’s description', () => {
  const ticket = { id: 't', identifier: 'ENG-9', url: 'https://linear.app/acme/issue/ENG-9/a-slug' };
  it('goes first, above the text as it is; alone when there is no text', async () => {
    const { withTicketLink } = await import('../shared/work');
    expect(withTicketLink('What changed.\n', ticket)).toBe('Linear: [ENG-9](https://linear.app/acme/issue/ENG-9/a-slug)\n\nWhat changed.\n');
    expect(withTicketLink('  \n', ticket)).toBe('Linear: [ENG-9](https://linear.app/acme/issue/ENG-9/a-slug)');
    // Work from before tickets kept their address: the identifier.
    expect(withTicketLink('Text', { id: 't', identifier: 'ENG-9' })).toBe('Linear: ENG-9\n\nText');
  });
  it('is not added twice, nor for work without a ticket', async () => {
    const { withTicketLink } = await import('../shared/work');
    const linked = '\nTicket: https://linear.app/acme/issue/ENG-9/a-slug\n\nText';
    expect(withTicketLink(linked, ticket)).toBe(linked);
    expect(withTicketLink('Text', undefined)).toBe('Text');
    // Lower down is not at the top: the link still goes first.
    expect(withTicketLink('Text\n\nhttps://linear.app/acme/issue/ENG-9/a-slug', ticket).startsWith('Linear: [ENG-9]')).toBe(true);
  });
});
