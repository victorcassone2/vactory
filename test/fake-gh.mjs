#!/usr/bin/env node
// A stand-in for the GitHub CLI (gh 2.15.0's flags): `auth status`, `pr view`, `pr create`.
// Every call is appended to $FAKE_GH_LOG with its argv, stdin and cwd. Pull requests live in
// $FAKE_GH_STATE (JSON: { auth: boolean, prs: [...] }), so tests can see and seed them.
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
const stdin = args.includes('-') && !process.stdin.isTTY ? readFileSync(0, 'utf8') : '';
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

fail(`fake gh: unsupported command: ${args.join(' ')}`);
