#!/usr/bin/env node
// A stand-in for the GitHub CLI (gh 2.15.0's flags): `auth status`, `pr view`, `pr list`, `pr create`, `pr ready`,
// `pr merge`, and the read-only `api graphql` (a pull request's comments, reviews, threads, checks and
// mergeability) and `api user`; `repo view --json assignableUsers` ($FAKE_GH_STATE's `people`; none: it fails)
// and the search for who reviewed the person's pull requests (from `requested` and `activity.reviews`; `noSearch`: it fails),
// and the request for reviewers, which like GitHub takes only those people, all or none (a pull request's `requested`).
// Every call is appended to $FAKE_GH_LOG with its argv, stdin and cwd. Pull requests live in
// $FAKE_GH_STATE (JSON: { auth: boolean, login?: string, prs: [...] }), so tests can see and seed them.
// A pull request's `activity` is { comments, reviews, reviewThreads } (GraphQL nodes) and `more`
// (which lists have a next page). Its `merge` is { mergeable, state, checks (GraphQL contexts), head, on }:
// `head` overrides what the remote branch has; `on` says what `pr merge` does: 'queue' (accepts, merges
// nothing), 'fail' (refuses), 'fail-merged' (merges, then fails, as when the answer is lost).
// Reviews of a pull request (docs/plans/review-others-prs.md): `pr list --search review-requested:@me` (its
// `requested` has the person), `pr view --json body`, its files as GitHub's diff has them (from origin, the
// merge-base of `baseRefName` with refs/pull/<n>/head; `files` overrides), and the review POST, which like
// GitHub takes all of it or none: a line outside that diff is a 422. Its `review` says what the POST does:
// 'refuse' (422), 'lost' (posts it, then fails with no answer), 'down' (posts nothing, no answer).
// `pending`: the person has a pending review on GitHub; `association`: GitHub's word for the author.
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
// Who the review is with: those asked (`requested`), and each author's latest review (an approval or a request for changes counts).
const latestBy = (pr) => [...new Map((pr.activity?.reviews ?? []).map((r) => [r.author?.login, r])).values()];
const opinionated = (pr) => [...new Map((pr.activity?.reviews ?? []).filter((r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED').map((r) => [r.author?.login, r])).values()];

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

if (args[0] === 'pr' && args[1] === 'list') {
  // gh 2.15: the newest first; author is { login }. A pull request's `author` defaults to the person.
  if (!state.auth) fail('gh: To use GitHub CLI, please authenticate.');
  if (flag('--state') !== 'open') fail('fake gh: expected --state open');
  const search = flag('--search');
  if (search !== undefined && search !== 'review-requested:@me') fail('fake gh: unexpected search');
  const me = state.login ?? 'octo-me';
  const list = state.prs.filter((p) => p.state === 'OPEN' && (!search || (p.requested ?? []).includes(me))).reverse().slice(0, Number(flag('--limit') ?? 30));
  const out = `${JSON.stringify(list.map((p) => fields({ ...p, author: { login: p.author ?? state.login ?? 'octo-me' }, createdAt: p.createdAt ?? '2026-01-02T10:00:00Z', reviewRequests: (p.requested ?? []).map((login) => ({ __typename: 'User', login })), latestReviews: latestBy(p).map((r) => ({ author: { login: r.author?.login }, state: r.state })) }, flag('--json'))))}\n`;
  // A long list is more than a pipe holds: exit only once it is written, as gh does.
  await new Promise((done) => process.stdout.write(out, done));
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

const remoteHead = (pr) => {
  if (pr.merge?.head) return pr.merge.head;
  try {
    return execFileSync('git', ['ls-remote', '--heads', 'origin', `refs/heads/${pr.headRefName}`], { encoding: 'utf8' }).split('\t')[0];
  } catch {
    return '';
  }
};

if (args[0] === 'pr' && args[1] === 'ready') {
  const pr = state.prs.find((p) => p.url === args[2]);
  if (!pr || args.length !== 3) fail('fake gh: expected pr ready <url>');
  pr.isDraft = false;
  save(state);
  process.exit(0);
}

if (args[0] === 'pr' && args[1] === 'merge') {
  const pr = state.prs.find((p) => p.url === args[2]);
  const method = args.filter((a) => ['--merge', '--squash', '--rebase'].includes(a));
  if (!pr || method.length !== 1) fail('fake gh: expected pr merge <url> and one method');
  if (pr.isDraft) fail('GraphQL: Pull Request is still a draft (mergePullRequest)');
  if (pr.state !== 'OPEN') fail(`Pull request #${pr.number} is already ${pr.state.toLowerCase()}`);
  if (flag('--match-head-commit') !== remoteHead(pr)) fail('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)');
  if (pr.merge?.on === 'fail') fail('GraphQL: Something went wrong while executing your query (mergePullRequest)');
  if (pr.merge?.on === 'queue') process.exit(0);
  Object.assign(pr, { state: 'MERGED', mergedAt: new Date().toISOString(), mergedWith: method[0] });
  save(state);
  if (pr.merge?.on === 'fail-merged') fail('error connecting to api.github.com');
  process.exit(0);
}

if (args[0] === 'repo' && args[1] === 'view') {
  if (!state.people) fail('GraphQL: Could not resolve to a Repository');
  process.stdout.write(`${JSON.stringify({ url: 'https://github.com/acme/shop', assignableUsers: state.people.map((p) => ({ id: p.login, login: p.login, name: p.name ?? '' })) })}\n`);
  process.exit(0);
}

if (args[0] === 'api' && args.at(-3)?.endsWith('/requested_reviewers')) {
  if (args.join(' ') !== `api --method POST --hostname github.com ${args.at(-3)} --input -`) fail('fake gh: unexpected arguments');
  const pr = state.prs.find((p) => `repos/acme/shop/pulls/${p.number}/requested_reviewers` === args.at(-3));
  const { reviewers } = JSON.parse(stdin);
  if (!pr) fail('gh: Not Found (HTTP 404)');
  if (!reviewers.every((l) => state.people?.some((p) => p.login === l))) fail('gh: Reviews may only be requested from collaborators. One or more of the users or teams you specified is not a collaborator of the acme/shop repository. (HTTP 422)');
  pr.requested = [...(pr.requested ?? []), ...reviewers];
  save(state);
  process.stdout.write(`${JSON.stringify({ number: pr.number })}\n`);
  process.exit(0);
}

// GitHub's own diff of a pull request: from its repository (origin), the merge-base of the base branch with its head.
function prPatches(pr) {
  if (pr.files) return pr.files;
  const originDir = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
  const g = (...a) => execFileSync('git', ['--git-dir', originDir, ...a], { encoding: 'utf8' });
  const head = g('rev-parse', `refs/pull/${pr.number}/head`).trim();
  const mb = g('merge-base', `refs/heads/${pr.baseRefName}`, head).trim();
  const names = g('diff', '--name-only', '-M', mb, head).split('\n').filter(Boolean);
  return names.map((filename) => {
    const d = g('diff', '-M', mb, head, '--', filename);
    const at = d.indexOf('\n@@');
    return at < 0 ? { filename } : { filename, patch: d.slice(at + 1).replace(/\n$/, '') };
  });
}
/** Whether a line on a side is inside one of a patch's hunks (what GitHub takes a comment on). */
function inPatch(patch, line, side) {
  let o = 0;
  let n = 0;
  for (const l of (patch ?? '').split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      o = Number(h[1]);
      n = Number(h[2]);
      continue;
    }
    if (l.startsWith('\\')) continue;
    if (l.startsWith('+')) {
      if (side === 'RIGHT' && n === line) return true;
      n++;
    } else if (l.startsWith('-')) {
      if (side === 'LEFT' && o === line) return true;
      o++;
    } else {
      if ((side === 'RIGHT' ? n : o) === line) return true;
      o++;
      n++;
    }
  }
  return false;
}

if (args[0] === 'api' && args[1] === '--hostname' && args[3] === 'repos/acme/shop/pulls/comments?per_page=100&sort=created&direction=desc') {
  // The repository's latest line comments ($FAKE_GH_STATE's `lineComments`: { login, reply, body }), newest first.
  if (args.join(' ') !== `api --hostname github.com ${args[3]} --jq .[] | {login: .user.login, reply: .in_reply_to_id, body}`) fail('fake gh: unexpected arguments');
  for (const c of state.lineComments ?? []) process.stdout.write(`${JSON.stringify({ login: c.login, reply: c.reply ?? null, body: c.body })}\n`);
  process.exit(0);
}

if (args[0] === 'api' && args[1] === '--hostname' && /^repos\/acme\/shop\/pulls\/\d+\/files\?per_page=100$/.test(args[3] ?? '')) {
  if (args.join(' ') !== `api --hostname github.com ${args[3]} --paginate --jq .[] | {filename, patch}`) fail('fake gh: unexpected arguments');
  const pr = state.prs.find((p) => `repos/acme/shop/pulls/${p.number}/files?per_page=100` === args[3]);
  if (!pr) fail('gh: Not Found (HTTP 404)');
  for (const f of prPatches(pr)) process.stdout.write(`${JSON.stringify({ filename: f.filename, patch: f.patch ?? null })}\n`);
  process.exit(0);
}

if (args[0] === 'api' && /^repos\/acme\/shop\/pulls\/\d+\/comments$/.test(args.at(-3) ?? '')) {
  // A single review comment, outside any review: on a line of GitHub's diff, or on a whole file (subject_type file).
  if (args.join(' ') !== `api --method POST --hostname github.com ${args.at(-3)} --input -`) fail('fake gh: unexpected arguments');
  const pr = state.prs.find((p) => `repos/acme/shop/pulls/${p.number}/comments` === args.at(-3));
  if (!pr) fail('gh: Not Found (HTTP 404)');
  const c = JSON.parse(stdin);
  const unprocessable = (message) => {
    process.stdout.write(`${JSON.stringify({ message: 'Unprocessable Entity', errors: [message] })}\n`);
    fail('gh: Unprocessable Entity (HTTP 422)');
  };
  if (pr.comment === 'down') fail('error connecting to api.github.com');
  if (!/^[0-9a-f]{40}$/.test(c.commit_id ?? '') || !c.body || !c.path) unprocessable('commit_id, body and path are required');
  const f = prPatches(pr).find((x) => x.filename === c.path);
  if (!f) unprocessable('Path could not be resolved');
  if (c.subject_type !== 'file' && (!inPatch(f.patch, c.line, c.side ?? 'RIGHT') || (c.start_line !== undefined && !inPatch(f.patch, c.start_line, c.start_side ?? c.side ?? 'RIGHT')))) unprocessable('Line could not be resolved');
  const id = 7000 + (pr.singleComments ?? []).length;
  pr.singleComments = [...(pr.singleComments ?? []), c];
  save(state);
  process.stdout.write(`${JSON.stringify({ id, html_url: `${pr.url}#discussion_r${id}` })}\n`);
  process.exit(0);
}

if (args[0] === 'api' && args.at(-3)?.endsWith('/reviews')) {
  if (args.join(' ') !== `api --method POST --hostname github.com ${args.at(-3)} --input -`) fail('fake gh: unexpected arguments');
  const pr = state.prs.find((p) => `repos/acme/shop/pulls/${p.number}/reviews` === args.at(-3));
  if (!pr) fail('gh: Not Found (HTTP 404)');
  const r = JSON.parse(stdin);
  const unprocessable = (message) => {
    process.stdout.write(`${JSON.stringify({ message: 'Unprocessable Entity', errors: [message], documentation_url: 'https://docs.github.com/rest' })}\n`);
    fail('gh: Unprocessable Entity (HTTP 422)');
  };
  if (pr.review === 'down') fail('error connecting to api.github.com');
  if (pr.review === 'refuse') unprocessable('Something about the review');
  if (!/^[0-9a-f]{40}$/.test(r.commit_id ?? '')) unprocessable('commit_id is not a commit');
  if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(r.event)) unprocessable('event is not valid');
  if ((r.event === 'REQUEST_CHANGES' || (r.event === 'COMMENT' && !(r.comments ?? []).length)) && !r.body) unprocessable('Body is required');
  if (pr.pending) unprocessable('User can only have one pending review per pull request');
  const patches = prPatches(pr);
  for (const c of r.comments ?? []) {
    const f = patches.find((x) => x.filename === c.path);
    const start = c.start_line === undefined || inPatch(f?.patch, c.start_line, c.start_side ?? c.side ?? 'RIGHT');
    if (!f || !inPatch(f.patch, c.line, c.side ?? 'RIGHT') || !start) unprocessable('Line could not be resolved');
  }
  const id = 9000 + (pr.submitted ?? []).length;
  const html_url = `${pr.url}#pullrequestreview-${id}`;
  pr.submitted = [...(pr.submitted ?? []), r];
  const a = (pr.activity ??= {});
  const st = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' }[r.event];
  a.reviews = [...(a.reviews ?? []), { id: `PRR_${id}`, author: { login: state.login ?? 'octo-me', __typename: 'User' }, state: st, submittedAt: new Date().toISOString(), url: html_url, body: r.body ?? '', commit: { oid: r.commit_id } }];
  save(state);
  if (pr.review === 'lost') fail('error connecting to api.github.com');
  process.stdout.write(`${JSON.stringify({ id, html_url, state: st, commit_id: r.commit_id })}\n`);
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
  if (vars.query === '@-' && stdin.includes('REVIEW_REQUESTED_EVENT')) {
    if (vars.q !== 'repo:acme/shop is:pr author:@me sort:created-desc') fail('fake gh: unexpected search');
    if (state.noSearch) fail('gh: API rate limit exceeded');
    const nodes = state.prs.slice(-50).map((p) => ({ reviews: { nodes: p.activity?.reviews ?? [] }, timelineItems: { nodes: (p.requested ?? []).map((login) => ({ requestedReviewer: { login } })) } }));
    process.stdout.write(`${JSON.stringify({ data: { search: { nodes } } })}\n`);
    process.exit(0);
  }
  if (vars.query === '@-' && /\b(un)?resolveReviewThread\b/.test(stdin)) {
    // Resolve or unresolve one review thread, by its id, in whichever pull request has it.
    const resolve = !stdin.includes('unresolveReviewThread');
    const t = state.prs.flatMap((p) => p.activity?.reviewThreads ?? []).find((x) => x.id === vars.threadId);
    if (!t) fail('gh: Could not resolve to a node with the global id');
    t.isResolved = resolve;
    save(state);
    process.stdout.write(`${JSON.stringify({ data: { [resolve ? 'resolveReviewThread' : 'unresolveReviewThread']: { thread: { id: t.id, isResolved: t.isResolved } } } })}\n`);
    process.exit(0);
  }
  if (vars.query === '@-' && stdin.includes('$author: String!')) {
    // The person's own last reviews of a pull request.
    const pr = state.prs.find((p) => p.number === vars.number && p.url.includes(`/${vars.owner}/${vars.repo}/pull/`));
    const nodes = (pr?.activity?.reviews ?? []).filter((r) => r.author?.login === vars.author).slice(-20).map((r) => ({ url: r.url, state: r.state, submittedAt: r.submittedAt, commit: r.commit ?? null }));
    process.stdout.write(`${JSON.stringify({ data: { repository: { pullRequest: pr ? { reviews: { nodes } } : null } } })}\n`);
    process.exit(0);
  }
  if (vars.query !== '@-' || !stdin.includes('reviewThreads')) fail('fake gh: expected the query on standard input');
  if (typeof vars.number !== 'number') fail('fake gh: number must be an integer (-F)');
  const pr = state.prs.find((p) => p.number === vars.number && p.url.includes(`/${vars.owner}/${vars.repo}/pull/`));
  if (!pr) {
    process.stdout.write(`${JSON.stringify({ data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', message: `Could not resolve to a PullRequest with the number of ${vars.number}.` }] })}\n`);
    fail('gh: Could not resolve to a PullRequest');
  }
  const a = pr.activity ?? {};
  const list = (k) => ({ pageInfo: { hasNextPage: !!a.more?.[k] }, nodes: a[k] ?? [] });
  const { number, title, state: st, isDraft, url, headRefName, baseRefName, reviewDecision } = pr;
  const m = pr.merge ?? {};
  const merging = {
    mergeable: m.mergeable ?? 'MERGEABLE',
    mergeStateStatus: m.state ?? 'CLEAN',
    headRefOid: remoteHead(pr),
    mergeCommit: pr.mergeCommit ? { oid: pr.mergeCommit } : null,
    commits: { nodes: [{ commit: { statusCheckRollup: m.checks ? { contexts: { pageInfo: { hasNextPage: false }, nodes: m.checks } } : null } }] },
  };
  const allowed = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, viewerDefaultMergeMethod: 'SQUASH', ...state.repository };
  process.stdout.write(`${JSON.stringify({ data: { repository: { ...allowed, pullRequest: { number, title, author: { login: pr.author ?? state.login ?? 'octo-me', __typename: 'User' }, ...(pr.association ? { authorAssociation: pr.association } : {}), pendingReviews: { totalCount: pr.pending ? 1 : 0 }, reviewRequests: { nodes: (pr.requested ?? []).map((login) => ({ requestedReviewer: { __typename: 'User', login } })) }, latestOpinionatedReviews: { nodes: opinionated(pr).map((r) => ({ state: r.state, author: { login: r.author?.login } })) }, state: st, isDraft, url, headRefName, baseRefName, reviewDecision: reviewDecision || null, updatedAt: new Date().toISOString(), ...merging, comments: list('comments'), reviews: list('reviews'), reviewThreads: list('reviewThreads') } } } })}\n`);
  process.exit(0);
}

fail(`fake gh: unsupported command: ${args.join(' ')}`);
