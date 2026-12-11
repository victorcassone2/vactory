/**
 * Monitor (docs/plans/monitor.md): Sentry's issues for staging and production, what shipped where each
 * first appeared, links, Start work, Learn, Factory health.
 * S1: Monitor keeps ids only. S2: only GETs, only to Sentry's hosts, the token nowhere else.
 * S3/S4: inferred links from releases and git, labeled, never stored, with a stated reason when there are none.
 * S5: Sentry's text reaches Claude quoted and inert, S-D12's fields only. S6: Linear is written only on a click.
 * S7: Learn's observation and investigation. S8: a fix's status from git ancestry.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MonitorHealth, SentryIssueDetail, SentryIssueList } from '../shared/monitor';
import type { WorkItem } from '../shared/work';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { ImproveStore } from '../server/improve';
import { ReviewStore } from '../server/prReviews';
import { MemorySecret } from '../server/secrets';
import { sessionKinds } from '../server/sessionKinds';
import { TicketStore } from '../server/tickets';
import { WorkStore } from '../server/work';
import { releaseCommit, sentryQuery } from '../shared/monitor';
import { prOfSubject, sameFile, ticketInBranch } from '../server/releaseChain';
import { isSentryHost, SentryClient } from '../server/sentryClient';
import { fakeLinear, GOOD_KEY, issue } from './fake-linear';
import { fakeSentry, GOOD_TOKEN, type FakeIssue } from './fakeSentry';
import { apiClient, commit, FAKE_CLAUDE, git, gitRepo, launches, tempDir, waitFor } from './helpers';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const TURN = 30_000;
const PORT = 4386;
const SECRETS = ['SECRET_QUERY', 'SECRET_COOKIE', 'SECRET_BODY', 'SECRET_BREADCRUMB', 'SECRET_USER', '10.9.8.7', 'SECRET_EXTRA', '#frag'];
let dir: string;
let home: string;
let root: string;
let factory: Awaited<ReturnType<typeof createFactory>>;
let projectId: string;
const sentry = fakeSentry();
const linear = fakeLinear();
const raw = apiClient(PORT, () => factory.token);
/** Every answer the page could see, to check the token is in none (S2). */
const answers: string[] = [];
const call = async (path: string, opts: { method?: string; body?: unknown } = {}) => {
  const r = await raw(path, opts);
  answers.push(JSON.stringify(r.body));
  return r;
};
const turn = (sessionId: string) => waitFor(() => factory.manager.get(sessionId).state.lastTurn, TURN, 'turn');
const fetches = () => (existsSync(process.env.FAKE_GIT_LOG!) ? readFileSync(process.env.FAKE_GIT_LOG!, 'utf8').split('\0') : []).filter((l) => / fetch /.test(` ${l} `) && l.includes('origin'));
const userMessages = (sessionId: string) => factory.manager.get(sessionId).state.items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text);

const R: Record<string, string> = {};
const now = Date.now();
const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();

function mergePr(n: number, branch: string, file: string, content: string): string {
  git(root, 'checkout', '-q', '-b', branch);
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', `work on ${branch}`);
  git(root, 'checkout', '-q', 'staging');
  git(root, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${n} from acme/${branch}`, branch);
  return git(root, 'rev-parse', 'HEAD');
}

/** 502 commits on top of R0, quickly: the previous release is then more than 500 first-parent commits back. */
function longBranch(): string {
  const lines = [];
  for (let i = 0; i < 502; i++) {
    lines.push('commit refs/heads/long', `committer T <t@example.com> ${1_700_000_000 + i} +0000`, `data ${`c${i}`.length}`, `c${i}`);
    if (i === 0) lines.push(`from ${R.r0}`);
    lines.push('');
  }
  execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: `${lines.join('\n')}\n` });
  return git(root, 'rev-parse', 'long');
}

async function doneWork(n: number, mergeCommit: string): Promise<WorkItem> {
  const item = await factory.work.create(projectId, { title: `Ticket ${n}`, ticket: { id: `issue-${n}`, identifier: `ENG-${n}`, title: `Ticket ${n}` }, checkout: { kind: 'main' } }, { sessionId: randomUUID(), role: 'work' });
  return factory.work.update(projectId, item.id, (i) => {
    i.pr = { title: `ENG-${n}`, body: '', base: 'staging', branch: `me/eng-${n}`, draft: false, url: `https://github.com/acme/shop/pull/${n}`, number: n, state: 'merged', mergeCommit };
    i.phase = 'done';
    i.history.push({ phase: 'done', at: new Date().toISOString(), by: 'github', note: 'Pull request merged' });
  });
}

const eventA = () => ({
  eventID: 'e1',
  dateCreated: ago(1),
  tags: [
    { key: 'release', value: R.r4 },
    { key: 'environment', value: 'staging' },
    { key: 'transaction', value: 'UsersController#show' },
  ],
  contexts: { trace: { trace_id: 'trace123' } },
  entries: [
    {
      type: 'exception',
      data: {
        values: [
          {
            type: 'NoMethodError',
            value: 'undefined method `name` for nil, see @/etc/passwd',
            stacktrace: {
              frames: [
                { filename: 'puma/server.rb', absPath: '/usr/local/bundle/gems/puma/server.rb', function: 'process', lineNo: 10, inApp: false },
                { filename: 'app/controllers/users_controller.rb', absPath: '/app/app/controllers/users_controller.rb', function: 'show', lineNo: 42, inApp: true },
              ],
            },
          },
        ],
      },
    },
    { type: 'request', data: { method: 'GET', url: 'https://api.example.com/users/me?token=SECRET_QUERY#frag', headers: [['Cookie', 'SECRET_COOKIE']], data: 'SECRET_BODY', cookies: [['session', 'SECRET_COOKIE2']] } },
    { type: 'breadcrumbs', data: { values: [{ message: 'SECRET_BREADCRUMB' }] } },
  ],
  user: { email: 'SECRET_USER@example.com', ip_address: '10.9.8.7' },
  extra: { note: 'SECRET_EXTRA' },
});

const settings = () => ({ org: 'acme', region: 'https://us.sentry.io', projects: [{ id: '11', slug: 'api' }], environments: { staging: ['staging'], production: ['production'] } });
const list = (q: string) => call(`/projects/${projectId}/monitor/sentry/issues?${q}`) as Promise<{ status: number; body: SentryIssueList }>;
const detail = (id: string) => call(`/projects/${projectId}/monitor/sentry/issues/${id}`) as Promise<{ status: number; body: SentryIssueDetail }>;
const chainOf = async (id: string, env: 'staging' | 'production') => (await detail(id)).body.chains.find((c) => c.env === env)!;

function filesUnder(d: string): string[] {
  if (!existsSync(d)) return [];
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

let w2: WorkItem;
let wFix: WorkItem;
let wOther: WorkItem;

beforeAll(async () => {
  dir = tempDir();
  home = join(dir, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  ({ root } = gitRepo(dir));
  // Every git command Vactory runs from here on is recorded (argv, NUL-separated), then run for real.
  process.env.FAKE_GIT_LOG = join(dir, 'git-argv');
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'git'), `#!/bin/sh\nprintf '%s\\0' "$*" >> "$FAKE_GIT_LOG"\nexec ${realGit} "$@"\n`);
  chmodSync(join(dir, 'bin', 'git'), 0o755);
  process.env.PATH = `${join(dir, 'bin')}:${process.env.PATH}`;
  R.r0 = git(root, 'rev-parse', 'HEAD');
  R.r1 = mergePr(11, 'eng-1-a', 'app/models/a.rb', 'a\n');
  R.r2 = mergePr(12, 'me/eng-2-b', 'app/controllers/users_controller.rb', 'users\n');
  writeFileSync(join(root, 'c.rb'), 'c\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'Fix c (#13)');
  R.r3 = git(root, 'rev-parse', 'HEAD');
  R.r4 = mergePr(14, 'fix/users', 'app/controllers/users_controller.rb', 'fixed\n');
  git(root, 'checkout', '-q', '-b', 'never-deployed');
  commit(root, 'never.rb');
  R.other = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-q', 'staging');
  git(root, 'push', '-q', 'origin', 'staging');
  // A commit only origin has: pushed from another clone, so the project's folder needs a fetch.
  const clone = join(dir, 'clone');
  execFileSync('git', ['clone', '-q', '-b', 'staging', join(dir, 'proj-origin.git'), clone]);
  git(clone, 'config', 'user.email', 't@example.com');
  git(clone, 'config', 'user.name', 'T');
  git(clone, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(clone, 'remote.rb'), 'r\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'Remote only fix (#16)');
  git(clone, 'push', '-q', 'origin', 'staging:remote-only');
  R.remote = git(clone, 'rev-parse', 'HEAD');
  R.long = longBranch();

  sentry.state.releases = { staging: [R.remote, R.r4, R.r3, R.r2, R.r1, R.r0], production: ['1.4.2'] };
  const issues: FakeIssue[] = [
    { id: '101', shortId: 'API-1A', title: 'NoMethodError: undefined method name', culprit: 'UsersController#show', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 5, firstSeen: ago(48), lastSeen: ago(1), firstRelease: R.r2, lastRelease: R.r4 } }, event: eventA() },
    { id: '102', shortId: 'API-1B', title: 'Timeout calling @payments', level: 'warning', category: 'error', project: 'api', envs: { staging: { count: 3, firstSeen: ago(30), lastSeen: ago(2), firstRelease: R.r3, lastRelease: R.r3 } } },
    {
      id: '103',
      shortId: 'API-1C',
      title: 'N+1 Query',
      culprit: 'ShowsController#index',
      level: 'info',
      category: 'db_query',
      type: 'performance_n_plus_one_db_queries',
      project: 'api',
      envs: { production: { count: 7, firstSeen: ago(20), lastSeen: ago(3), firstRelease: '1.4.2', lastRelease: '1.4.2' } },
      event: { dateCreated: ago(3), tags: [{ key: 'transaction', value: 'ShowsController#index' }], entries: [], occurrence: { evidenceDisplay: [{ name: 'Offending Spans', value: 'db - SELECT * FROM shows WHERE id = $1', important: true }] } },
    },
    { id: '104', shortId: 'API-1D', title: 'Remote error', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 1, firstSeen: ago(10), lastSeen: ago(10), firstRelease: R.remote, lastRelease: R.remote } } },
    { id: '105', shortId: 'API-1E', title: 'Old error', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 1, firstSeen: ago(400), lastSeen: ago(5), firstRelease: R.r0, lastRelease: R.r0 } } },
    { id: '106', shortId: 'API-1F', title: 'Long error', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 1, firstSeen: ago(9), lastSeen: ago(9), firstRelease: R.long, lastRelease: R.long } } },
    { id: '107', shortId: 'API-1G', title: 'Quiet error', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 2, firstSeen: ago(60), lastSeen: ago(40), firstRelease: R.r1, lastRelease: R.r3 } } },
    { id: '108', shortId: 'API-1H', title: 'Not deployed error', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 2, firstSeen: ago(60), lastSeen: ago(40), firstRelease: R.r1, lastRelease: R.r3 } } },
    { id: '109', shortId: 'API-1I', title: 'Resolved error', level: 'error', category: 'error', status: 'resolved', project: 'api', envs: { staging: { count: 2, firstSeen: ago(60), lastSeen: ago(40), firstRelease: R.r1, lastRelease: R.r1 } } },
  ];
  sentry.state.issues = issues;
  for (let n = 1; n <= 5; n++) linear.state.issues.push(issue(n));

  factory = await createFactory({
    port: PORT,
    home,
    eventsDir: join(home, 'events'),
    dev: false,
    apiOnly: true,
    adapter: new StreamJsonAdapter(FAKE_CLAUDE),
    linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch },
    sentry: { secret: new MemorySecret(), fetch: sentry.fetch },
  });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
  projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
  w2 = await doneWork(12, R.r2);
  wFix = await doneWork(14, R.r4);
  wOther = await doneWork(15, R.other);
});

afterAll(async () => {
  await factory?.close();
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('connecting and setting up', () => {
  it('refuses a token Sentry does not accept and keeps none; keeps one it accepts', async () => {
    expect((await call('/monitor/sentry/connection')).body.status).toBe('disconnected');
    // Not a token's characters: refused before Sentry, or the keychain, sees it.
    const before = sentry.state.log.length;
    for (const bad of ['sntryu_has a space in it 0123456789', 'short', `sntryu_"quoted"0123456789abcdef`]) expect((await call('/monitor/sentry/connection', { method: 'PUT', body: { token: bad } })).status).toBe(400);
    expect(sentry.state.log.length).toBe(before);
    expect((await call(`/projects/${projectId}/monitor/sentry/issues`)).status).toBe(409);
    expect((await call('/monitor/sentry/connection', { method: 'PUT', body: { token: 'sntryu_wrongwrongwrongwrongwrong' } })).status).toBe(400);
    expect((await call('/monitor/sentry/connection')).body.status).toBe('disconnected');
    expect((await call('/monitor/sentry/connection', { method: 'PUT', body: { token: GOOD_TOKEN } })).body.status).toBe('connected');
  });

  it('lists organizations, projects and environments, and keeps settings only for projects Sentry has', async () => {
    expect((await call('/monitor/sentry/orgs')).body.orgs).toEqual([{ slug: 'acme', name: 'Acme', region: 'https://us.sentry.io' }]);
    expect((await call('/monitor/sentry/orgs/acme/projects')).body.projects.map((p: { slug: string }) => p.slug)).toEqual(['api', 'web']);
    expect((await call('/monitor/sentry/orgs/acme/projects/api/environments')).body.environments).toEqual(['staging', 'production', 'development']);
    expect((await call(`/projects/${projectId}/monitor/sentry/settings`, { method: 'PUT', body: { ...settings(), projects: [{ id: '99', slug: 'api' }] } })).status).toBe(400);
    expect((await call(`/projects/${projectId}/monitor/sentry/settings`, { method: 'PUT', body: { ...settings(), region: 'https://evil.example' } })).status).toBe(400);
    // The region comes from Sentry's own list, whatever the page sent.
    const saved = await call(`/projects/${projectId}/monitor/sentry/settings`, { method: 'PUT', body: { ...settings(), region: 'https://de.sentry.io' } });
    expect(saved.body.settings.region).toBe('https://us.sentry.io');
    expect((await call(`/projects/${projectId}/monitor`)).body.settings).toEqual(settings());
  });
});

describe('the list (S1, S-D4)', () => {
  it('Errors: unresolved errors and warnings of both environments, merged by issue', async () => {
    const r = await list('tab=errors');
    expect(r.status).toBe(200);
    expect(r.body.issues.map((i) => i.shortId).sort()).toEqual(['API-1A', 'API-1B', 'API-1D', 'API-1E', 'API-1F', 'API-1G', 'API-1H']);
    expect(r.body.issues.find((i) => i.shortId === 'API-1A')).toMatchObject({ level: 'error', category: 'error', envs: { staging: { count: 5 } } });
    const asked = sentry.state.log.filter((l) => l.path === '/api/0/organizations/acme/issues/').slice(-2);
    expect(asked.map((l) => l.query.environment)).toEqual([['staging'], ['production']]);
    expect(asked[0].query.query).toEqual(['is:unresolved issue.category:error level:[fatal,error,warning]']);
    expect(asked[0].query.project).toEqual(['11']);
    // The trend column (design-pass.md D2, V6): Sentry's own per-day counts, from the same request.
    expect(asked[0].query.groupStatsPeriod).toEqual(['14d']);
    const trend = r.body.issues.find((i) => i.shortId === 'API-1A')!.envs.staging!.trend!;
    expect(trend).toHaveLength(14);
    expect(trend.at(-1)!.count).toBe(5);
    expect(trend.slice(0, -1).every((d) => d.count === 0)).toBe(true);
  });

  it('Performance: Sentry’s performance categories, every level', async () => {
    const r = await list('tab=performance');
    expect(r.body.issues.map((i) => i.shortId)).toEqual(['API-1C']);
    expect(r.body.issues[0].envs).toEqual({ production: expect.objectContaining({ count: 7 }) });
    expect(sentry.state.log.at(-1)!.query.query).toEqual(['is:unresolved issue.category:[db_query,http_client,frontend,mobile]']);
  });

  it('one environment asks Sentry once; levels, status and the person’s search go into the query', async () => {
    const before = sentry.state.log.length;
    const r = await list('tab=errors&env=staging&levels=warning&status=all&q=payments');
    expect(sentry.state.log.length - before).toBe(1);
    expect(sentry.state.log.at(-1)!.query.query).toEqual(['issue.category:error level:[warning] payments']);
    expect(r.body.issues.map((i) => i.shortId)).toEqual(['API-1B']);
    expect((await list('tab=errors&levels=nope')).status).toBe(400);
  });

  it('says when Sentry has more, and never follows a Link to another host (S2)', async () => {
    sentry.state.more = true;
    expect((await list('tab=errors&period=7d')).body.truncated).toBe(true);
    sentry.state.more = false;
    sentry.state.linkHost = 'evil.example';
    await list('tab=errors&period=30d');
    sentry.state.linkHost = null;
    expect(sentry.state.log.some((l) => l.host === 'evil.example')).toBe(false);
  });
});

describe('one issue and what shipped (S3, S4, S5)', () => {
  it('links the release where it first appeared to the pull request, Vactory’s work and its ticket, inferred', async () => {
    const d = (await detail('101')).body;
    const c = d.chains.find((x) => x.env === 'staging')!;
    expect(c).toMatchObject({ state: 'linked', firstRelease: R.r2, lastRelease: R.r4, previousRelease: R.r1 });
    expect(c.shipped).toEqual([expect.objectContaining({ sha: R.r2, pr: 12, branch: 'me/eng-2-b', workItemId: w2.id, ticket: { identifier: 'ENG-12', from: 'work' }, touchesStack: true })]);
    expect(d.event).toMatchObject({ exception: { type: 'NoMethodError' }, transaction: 'UsersController#show', traceId: 'trace123', request: { method: 'GET', url: 'https://api.example.com/users/me' } });
    expect(d.event!.frames[0]).toEqual({ file: 'app/controllers/users_controller.rb', line: 42, fn: 'show', inApp: true });
    const text = JSON.stringify(d);
    for (const s of SECRETS) expect(text).not.toContain(s);
  });

  it('reads a merge’s branch for a ticket when Vactory has no work for it, and a squash’s number', async () => {
    const g = await chainOf('107', 'staging');
    expect(g.shipped).toEqual([expect.objectContaining({ pr: 11, branch: 'eng-1-a', ticket: { identifier: 'ENG-1', from: 'branch' } })]);
    expect(g.shipped[0].workItemId).toBeUndefined();
    const b = await chainOf('102', 'staging');
    expect(b.shipped).toEqual([expect.objectContaining({ sha: R.r3, pr: 13, subject: 'Fix c (#13)' })]);
  });

  it('says why there is no chain: not a commit, no previous release, too far back', async () => {
    expect(await chainOf('103', 'production')).toMatchObject({ state: 'not-a-commit', shipped: [] });
    expect(await chainOf('105', 'staging')).toMatchObject({ state: 'no-previous-release', shipped: [] });
    expect(await chainOf('106', 'staging')).toMatchObject({ state: 'range-too-long', shipped: [] });
    sentry.state.issues.push({ id: '111', shortId: 'API-1K', title: 'No release', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 1, firstSeen: ago(1), lastSeen: ago(1) } } });
    expect(await chainOf('111', 'staging')).toMatchObject({ state: 'no-release', shipped: [] });
    sentry.state.issues.pop();
  });

  it('fetches origin once for a release commit it lacks, then links it; a commit nowhere is missing, and is not fetched for again soon (S-D7)', async () => {
    expect(() => git(root, 'cat-file', '-e', `${R.remote}^{commit}`)).toThrow();
    expect(fetches()).toEqual([]);
    const d = await chainOf('104', 'staging');
    expect(d).toMatchObject({ state: 'linked', previousRelease: R.r4, shipped: [expect.objectContaining({ sha: R.remote, pr: 16 })] });
    expect(fetches()).toHaveLength(1);
    sentry.state.issues.push({ id: '110', shortId: 'API-1J', title: 'Nowhere', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 1, firstSeen: ago(1), lastSeen: ago(1), firstRelease: 'f'.repeat(40), lastRelease: 'f'.repeat(40) } } });
    expect(await chainOf('110', 'staging')).toMatchObject({ state: 'missing-commit', shipped: [] });
    expect(await chainOf('110', 'staging')).toMatchObject({ state: 'missing-commit' });
    expect(fetches()).toHaveLength(1);
    sentry.state.issues.pop();
  });

  it('an issue seen only in staging has no production numbers or chain, though Sentry’s issue details ignore the environment', async () => {
    const d = (await detail('101')).body;
    expect(Object.keys(d.issue.envs)).toEqual(['staging']);
    expect(d.chains.map((c) => c.env)).toEqual(['staging']);
    // Events per day over 14 days, in that environment, from the issues search.
    expect(d.issue.envs.staging!.trend).toHaveLength(14);
    expect(d.issue.envs.staging!.trend!.at(-1)!.count).toBe(5);
  });

  it('a release that ran only in staging is never production’s previous release', async () => {
    sentry.state.issues.push({ id: '112', shortId: 'API-1L', title: 'Prod only', level: 'error', category: 'error', project: 'api', envs: { production: { count: 1, firstSeen: ago(1), lastSeen: ago(1), firstRelease: R.r4, lastRelease: R.r4 } } });
    const c = await chainOf('112', 'production');
    // Production's only release is 1.4.2: nothing in git before r4 ran there.
    expect(c).toMatchObject({ state: 'no-previous-release', firstRelease: R.r4, shipped: [] });
    sentry.state.issues.pop();
  });

  it('an event from another environment does not give this one its release', async () => {
    sentry.state.issues.push({ id: '113', shortId: 'API-1M', title: 'Both', level: 'error', category: 'error', project: 'api', envs: { staging: { count: 1, firstSeen: ago(2), lastSeen: ago(2), firstRelease: R.r3, lastRelease: R.r3 }, production: { count: 1, firstSeen: ago(1), lastSeen: ago(1) } } });
    sentry.state.eventsIgnoreEnv = true;
    try {
      // Asked for production, Sentry answers with the staging event: its release is not production's.
      expect(await chainOf('113', 'production')).toMatchObject({ state: 'no-release' });
    } finally {
      sentry.state.eventsIgnoreEnv = false;
      sentry.state.issues.pop();
    }
  });

  it('a performance issue shows its evidence', async () => {
    const d = (await detail('103')).body;
    expect(d.issue).toMatchObject({ category: 'db_query', type: 'performance_n_plus_one_db_queries' });
    expect(d.event?.evidence).toEqual([{ name: 'Offending Spans', value: 'db - SELECT * FROM shows WHERE id = $1' }]);
  });

  it('refuses an issue outside the projects Monitor reads, and a malformed id', async () => {
    sentry.state.issues.push({ id: '201', shortId: 'WEB-1', title: 'web', level: 'error', category: 'error', project: 'web', envs: { staging: { count: 1, firstSeen: ago(1), lastSeen: ago(1) } } });
    expect((await detail('201')).status).toBe(404);
    expect((await detail('abc')).status).toBe(400);
    sentry.state.issues.pop();
  });
});

describe('links (S6, S-D8) and fixes (S8)', () => {
  it('links a ticket without writing to Linear; with Also add, adds one link: URL and short id', async () => {
    const l = await call(`/projects/${projectId}/monitor/sentry/issues/101/links`, { method: 'POST', body: { kind: 'ticket', ticket: 'ENG-3' } });
    expect(l.body.link).toMatchObject({ kind: 'ticket', ticket: { id: 'issue-3', identifier: 'ENG-3' }, shortId: 'API-1A', ref: '101' });
    expect(linear.state.attachments).toEqual([]);
    await call(`/projects/${projectId}/monitor/sentry/issues/101/links`, { method: 'POST', body: { kind: 'ticket', ticket: 'ENG-3', addToTicket: true } });
    expect(linear.state.attachments).toEqual([{ issueId: 'issue-3', url: 'https://acme.sentry.io/issues/101/', title: 'Sentry API-1A' }]);
    // The same link twice is one link.
    expect((await call(`/projects/${projectId}/monitor`)).body.links.filter((x: { kind: string }) => x.kind === 'ticket')).toHaveLength(1);
  });

  it('a fix: still happening, quiet, or not deployed, from git ancestry', async () => {
    for (const [id, item] of [['101', wFix], ['107', wFix], ['108', wOther]] as const) await call(`/projects/${projectId}/monitor/sentry/issues/${id}/links`, { method: 'POST', body: { kind: 'work', workItemId: item.id } });
    expect((await chainOf('101', 'staging')).fix).toEqual({ workItemId: wFix.id, mergeCommit: R.r4, state: 'still-happening' });
    expect((await chainOf('107', 'staging')).fix).toMatchObject({ state: 'quiet' });
    expect((await chainOf('108', 'staging')).fix).toMatchObject({ state: 'not-deployed' });
    const card = (await call(`/projects/${projectId}/work/${wFix.id}/monitor`)).body;
    expect(card.fixes.map((f: { shortId: string; state: string }) => `${f.shortId} ${f.state}`).sort()).toEqual(['API-1A still-happening', 'API-1G quiet']);
  });

  it('removes a link', async () => {
    const { links } = (await call(`/projects/${projectId}/monitor`)).body;
    const ticket = links.find((x: { kind: string }) => x.kind === 'ticket');
    expect((await call(`/projects/${projectId}/monitor/links/${ticket.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/projects/${projectId}/monitor/links/${ticket.id}`, { method: 'DELETE' })).status).toBe(404);
  });
});

describe('start work, create a ticket, learn (S5, S7, S-D9, S-D10)', () => {
  let started: { item: WorkItem; sessionId: string };

  it('Start work: the notes first, then the issue quoted and inert, no secrets; the work is linked and started in Monitor', async () => {
    const r = await call(`/projects/${projectId}/monitor/sentry/issues/101/work`, { method: 'POST', body: { notes: '/hello look at users first', checkout: 'worktree' } });
    expect(r.status).toBe(200);
    started = r.body;
    await turn(started.sessionId);
    const first = userMessages(started.sessionId)[0];
    expect(first.startsWith('/hello look at users first')).toBe(true);
    expect(first).toContain('> API-1A: error — NoMethodError');
    expect(first).toContain('\\@/etc/passwd');
    expect(first).not.toMatch(/(^|[^\\])@\/etc\/passwd/);
    expect(first).toContain('inferred from releases and git');
    for (const s of SECRETS) expect(first).not.toContain(s);
    expect(started.item.sessions[0]).toMatchObject({ role: 'work', startedIn: 'monitor' });
    expect(started.item.checkout.kind).toBe('worktree');
    const links = (await call(`/projects/${projectId}/monitor`)).body.links;
    expect(links).toContainEqual(expect.objectContaining({ kind: 'work', ref: '101', workItemId: started.item.id, sessionId: started.sessionId }));
    const kinds = await sessionKinds(projectId, { tickets: new TicketStore(home), work: new WorkStore(home, new TicketStore(home)), improve: new ImproveStore(home), reviews: new ReviewStore(home) });
    expect(kinds.get(started.sessionId)).toMatchObject({ kind: 'work', startedIn: 'monitor' });
  });

  it('the pull request’s drafted description says which issues it fixes', async () => {
    const item = await factory.work.get(projectId, started.item.id);
    commit((item.checkout as { path: string }).path, 'users-fix.rb');
    expect((await call(`/projects/${projectId}/sessions/${started.sessionId}/review`, { method: 'POST' })).body.phase).toBe('review');
    const d = await call(`/projects/${projectId}/work/${started.item.id}/pr/draft`, { method: 'POST' });
    expect(d.body.body.endsWith('Fixes API-1A')).toBe(true);
  });

  it('Create ticket: a draft the person edits, then the link once the ticket exists', async () => {
    const d = (await call(`/projects/${projectId}/monitor/sentry/issues/102/ticket-draft`, { method: 'POST' })).body;
    expect(d.source).toEqual({ kind: 'monitor', source: 'sentry', ref: '102', shortId: 'API-1B' });
    expect(d.title).toBe('Timeout calling @payments');
    expect(d.description).toContain('Sentry: [API-1B](https://acme.sentry.io/issues/102/)');
    const made = await call(`/projects/${projectId}/tickets`, { method: 'POST', body: { id: randomUUID(), team: 'ENG', title: d.title, description: d.description, assignToMe: false, source: d.source } });
    expect(made.status).toBe(200);
    expect((await call(`/projects/${projectId}/monitor`)).body.links).toContainEqual(expect.objectContaining({ kind: 'ticket', ref: '102', ticket: { id: made.body.ticket.id, identifier: made.body.ticket.identifier } }));
  });

  it('Learn: an observation from production and staging issues, linked to the confirmed work, investigated in Plan mode with the deployed stage', async () => {
    const r = await call(`/projects/${projectId}/monitor/sentry/learn`, { method: 'POST', body: { issueIds: ['101', '103'], notes: 'Why did review miss these?', workItemId: w2.id } });
    expect(r.status).toBe(200);
    expect(r.body.observation).toMatchObject({ source: 'production', detectedIn: 'Production', title: 'Why did review miss these?', workItem: { id: w2.id } });
    expect(r.body.observation.evidence).toContain('https://acme.sentry.io/issues/101/');
    expect(r.body.observation.evidence).toContain('https://acme.sentry.io/issues/103/');
    await turn(r.body.sessionId);
    const launch = launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(r.body.sessionId));
    expect(launch?.args.join(' ')).toContain('--permission-mode plan');
    const first = userMessages(r.body.sessionId)[0];
    expect(first).toContain('surfaced in staging or production');
    expect(first).toContain('inferred');
    expect(first).toContain('ENG-12');
    expect(first).toContain('\\@/etc/passwd');
    for (const s of SECRETS) expect(first).not.toContain(s);
    const kinds = await sessionKinds(projectId, { tickets: new TicketStore(home), work: new WorkStore(home, new TicketStore(home)), improve: new ImproveStore(home), reviews: new ReviewStore(home) });
    expect(kinds.get(r.body.sessionId)).toMatchObject({ kind: 'improve', startedIn: 'monitor' });
    const links = (await call(`/projects/${projectId}/monitor`)).body.links.filter((l: { kind: string }) => l.kind === 'observation');
    expect(links.map((l: { ref: string }) => l.ref).sort()).toEqual(['101', '103']);
  });

  it('Learn on staging only: QA, detected in Staging, no work unless confirmed', async () => {
    const r = await call(`/projects/${projectId}/monitor/sentry/learn`, { method: 'POST', body: { issueIds: ['102'] } });
    expect(r.body.observation).toMatchObject({ source: 'qa', detectedIn: 'Staging', title: 'Timeout calling @payments' });
    expect(r.body.observation.workItem).toBeUndefined();
    await turn(r.body.sessionId);
    // Without work, the investigation still knows the issue came from a deployed environment.
    expect(userMessages(r.body.sessionId)[0]).toContain('surfaced in staging or production');
  });
});

describe('Factory health (S-D11)', () => {
  it('counts what Sentry says and what releases and git suggest', async () => {
    const h = (await call(`/projects/${projectId}/monitor/health?period=14d`)).body as MonitorHealth;
    const s = h.envs.staging!;
    expect(s.errors).toBe(7);
    expect(s.performance).toBe(0);
    expect(s.newIssues.sort()).toEqual(['101', '102', '104', '106', '107', '108']);
    expect(s.afterVactory).toEqual(['101']);
    expect(s.escapes).toEqual([{ workItemId: w2.id, pr: 12, issues: ['101'] }]);
    expect(s.shipped.map((x) => x.pr).sort()).toEqual([12, 14]);
    expect(h.envs.production).toMatchObject({ errors: 0, performance: 1, newIssues: ['103'], afterVactory: [] });
    expect(h.fixes.map((f) => `${f.shortId} ${f.env} ${f.state}`).sort()).toEqual(['API-1A staging still-happening', 'API-1G staging quiet', 'API-1H staging not-deployed']);
    expect(h.names['101']).toEqual({ shortId: 'API-1A', title: 'NoMethodError: undefined method name' });
    expect(h.names['103']).toMatchObject({ shortId: 'API-1C' });
  });
});

describe('what Monitor keeps and sends (S1, S2)', () => {
  it('its file holds ids, short ids and times, never issue text, events or what was inferred', () => {
    const text = readFileSync(join(home, 'monitor', `${projectId}.json`), 'utf8');
    for (const s of ['NoMethodError', 'Timeout', 'N+1', 'Merge pull request', 'users_controller', 'SELECT', R.r2, ...SECRETS]) expect(text).not.toContain(s);
    expect(JSON.parse(text).links.length).toBeGreaterThan(0);
  });

  it('only GETs, only to Sentry’s hosts, always with the token; the token is in no answer, file or message', () => {
    for (const l of sentry.state.log) {
      expect(l.method).toBe('GET');
      expect(['sentry.io', 'us.sentry.io']).toContain(l.host);
      expect(l.auth).toBe(true);
    }
    for (const a of answers) expect(a).not.toContain(GOOD_TOKEN);
    for (const f of filesUnder(home)) expect(readFileSync(f, 'utf8')).not.toContain(GOOD_TOKEN);
    expect(readFileSync(process.env.FAKE_CLAUDE_LOG!, 'utf8')).not.toContain(GOOD_TOKEN);
  });

  it('marks the token rejected when Sentry refuses it later', async () => {
    sentry.state.tokens.clear();
    expect((await list('tab=errors&period=24h')).status).toBe(401);
    expect((await call('/monitor/sentry/connection')).body.status).toBe('rejected');
  });
});

describe('the pieces', () => {
  it('the client sends nothing anywhere but Sentry, whatever it is asked (S2)', async () => {
    const own = fakeSentry();
    const client = new SentryClient(new MemorySecret(GOOD_TOKEN), own.fetch);
    await expect((client as unknown as { get: (u: URL) => Promise<unknown> }).get(new URL('https://evil.example/api/0/'))).rejects.toThrow(/only to sentry.io/);
    await expect(client.projects({ org: 'acme', region: 'https://evil.example' })).rejects.toThrow(/sentry.io/);
    expect(own.state.log).toEqual([]);
  });

  it('the token goes only to sentry.io and its subdomains, over https (S2)', () => {
    for (const ok of ['https://sentry.io/api/0/', 'https://us.sentry.io/api/0/', 'https://acme.sentry.io/x']) expect(isSentryHost(new URL(ok))).toBe(true);
    for (const bad of ['http://sentry.io/', 'https://sentry.io.evil.example/', 'https://evilsentry.io/', 'https://us.sentry.io:8443/', 'https://user:pw@sentry.io/', 'https://a.b.sentry.io/']) expect(isSentryHost(new URL(bad))).toBe(false);
  });

  it('a release names a commit only with a whole 40-character id', () => {
    expect(releaseCommit('a'.repeat(40))).toBe('a'.repeat(40));
    expect(releaseCommit(`app@${'b'.repeat(40)}`)).toBe('b'.repeat(40));
    expect(releaseCommit('1.4.2')).toBeNull();
    expect(releaseCommit('a'.repeat(39))).toBeNull();
    expect(releaseCommit(undefined)).toBeNull();
  });

  it('pull requests from merge and squash subjects; ticket keys only for known teams; frames by path', () => {
    expect(prOfSubject('Merge pull request #12 from acme/me/eng-2-b')).toEqual({ pr: 12, branch: 'me/eng-2-b' });
    expect(prOfSubject('Fix c (#13)')).toEqual({ pr: 13 });
    expect(prOfSubject('Merge branch main into staging')).toBeNull();
    expect(ticketInBranch('me/eng-2-fix', ['ENG'])).toBe('ENG-2');
    expect(ticketInBranch('fix/utf-8-names', ['ENG'])).toBeNull();
    expect(ticketInBranch('eng-2', [])).toBeNull();
    expect(sameFile('app/a.rb', '/app/app/a.rb')).toBe(true);
    expect(sameFile('app/a.rb', 'app/a.rb')).toBe(true);
    expect(sameFile('lib/app/a.rb', 'app/a.rb')).toBe(true);
    expect(sameFile('app/b.rb', '/app/app/a.rb')).toBe(false);
    expect(sameFile('a.rb', 'b/a.rb.bak')).toBe(false);
  });

  it('the search a tab stands for', () => {
    expect(sentryQuery({ tab: 'errors', levels: ['fatal', 'error', 'warning', 'info'], status: 'unresolved', q: '' })).toBe('is:unresolved issue.category:error');
    expect(sentryQuery({ tab: 'performance', levels: ['error'], status: 'archived', q: ' x ' })).toBe('is:archived issue.category:[db_query,http_client,frontend,mobile] x');
  });
});
