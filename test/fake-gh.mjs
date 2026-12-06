#!/usr/bin/env node
// A stand-in for the GitHub CLI (gh 2.15.0's flags): `auth status`, `pr view`, `pr create`, and the
// read-only `api graphql` (a pull request's comments, reviews and threads) and `api user`.
// Every call is appended to $FAKE_GH_LOG with its argv, stdin and cwd. Pull requests live in
// $FAKE_GH_STATE (JSON: { auth: boolean, login?: string, prs: [...] }), so tests can see and seed them.
// A pull request's `activity` is { comments, reviews, reviewThreads } (GraphQL nodes) and `more`
// (which lists have a next page).
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const stateFile = process.env.FAKE_GH_STATE;
const load = () => (stateFile && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { auth: true, prs: [] });
const save = (s) => stateFile && writeFileSync(stateFile, JSON.stringify(s, null, 2));
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const stdin = (args.includes('-') || args.some((a) => a.endsWith('=@-'))) && !process.stdin.isTTY ? readFileSync(0, 'utf8') : '';
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify({ args, stdin, cwd: process.cwd() })}\n`);

const state = load();
const fail = (msg, code = 1) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};
const fields = (pr, list) => Object.fromEntries(list.split(',').map((f) => [f, pr[f]]));

if (args[0] === 'auth' && args[1] === 'status') {
  if (!state.auth) fail('You are not logged into any GitHub hosts. Run gh auth login to authenticate.');
  process.stderr.write('github.com\n  ✓ Logged in to github.com as test\n');
  process.exit(0);
}

if (args[0] === 'pr' && args[1] === 'view') {
  const key = args[2];
  const pr = state.prs.find((p) => p.url === key || String(p.number) === key || p.headRefName === key);
  if (!pr) fail(`no pull requests found for branch "${key}"`);
  process.stdout.write(`${JSON.stringify(fields(pr, flag('--json') ?? 'url'))}\n`);
  process.exit(0);
}

if (args[0] === 'pr' && args[1] === 'create') {
  const head = flag('--head');
  const base = flag('--base');
  const title = flag('--title');
  if (!head || !base || title === undefined || flag('--body-file') !== '-') fail('fake gh: expected --base, --head, --title and --body-file -');
  // Like gh: the head branch must already be on the remote.
  try {
    if (!execFileSync('git', ['ls-remote', '--heads', 'origin', head], { encoding: 'utf8' }).trim()) fail(`aborted: you must first push the current branch to a remote`);
  } catch {
    fail('fake gh: could not read the remote');
  }
  if (state.prs.some((p) => p.headRefName === head && p.state === 'OPEN')) fail(`a pull request for branch "${head}" into branch "${base}" already exists`);
  const number = state.prs.length + 1;
  const pr = { number, url: `https://github.com/acme/shop/pull/${number}`, headRefName: head, baseRefName: base, title, body: stdin, state: 'OPEN', isDraft: args.includes('--draft'), mergedAt: null, reviewDecision: '' };
  state.prs.push(pr);
  save(state);
  process.stdout.write(`${pr.url}\n`);
  process.exit(0);
}

if (args[0] === 'api' && args[1] === 'user') {
  if (!state.auth) fail('gh: To use GitHub CLI, please authenticate.');
  process.stdout.write(`${flag('--jq') === '.login' ? (state.login ?? 'octo-me') : JSON.stringify({ login: state.login ?? 'octo-me' })}\n`);
  process.exit(0);
}

if (args[0] === 'api' && args[1] === 'graphql') {
  if (!state.auth) fail('gh: To use GitHub CLI, please authenticate.');
  // Like gh: -f is a string, -F a typed value (a number becomes an integer); @- reads standard input.
  const vars = {};
  args.forEach((a, i) => {
    if (a !== '-f' && a !== '-F') return;
    const [k, ...v] = args[i + 1].split('=');
    vars[k] = a === '-F' && /^\d+$/.test(v.join('=')) ? Number(v.join('=')) : v.join('=');
  });
  if (vars.query !== '@-' || !stdin.includes('reviewThreads')) fail('fake gh: expected the query on standard input');
  if (typeof vars.number !== 'number') fail('fake gh: number must be an integer (-F)');
  const pr = state.prs.find((p) => p.number === vars.number && p.url.includes(`/${vars.owner}/${vars.repo}/pull/`));
  if (!pr) {
    process.stdout.write(`${JSON.stringify({ data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', message: `Could not resolve to a PullRequest with the number of ${vars.number}.` }] })}\n`);
    fail('gh: Could not resolve to a PullRequest');
  }
  const a = pr.activity ?? {};
  const list = (k) => ({ pageInfo: { hasNextPage: !!a.more?.[k] }, nodes: a[k] ?? [] });
  const { number, state: st, isDraft, url, headRefName, reviewDecision } = pr;
  process.stdout.write(`${JSON.stringify({ data: { repository: { pullRequest: { number, state: st, isDraft, url, headRefName, reviewDecision: reviewDecision || null, updatedAt: new Date().toISOString(), comments: list('comments'), reviews: list('reviews'), reviewThreads: list('reviewThreads') } } } })}\n`);
  process.exit(0);
}

fail(`fake gh: unsupported command: ${args.join(' ')}`);
