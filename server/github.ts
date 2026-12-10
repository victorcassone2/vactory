/**
 * Vactory's only writes to git and GitHub: committing files, pushing a branch, creating a pull request,
 * asking people to review it, marking it ready for review, merging it, and submitting a review of someone
 * else's pull request, each on the person's click. Everything here runs with fixed argument lists and no
 * shell; text the person wrote reaches gh as one argument (the title) or on standard input (a pull
 * request's body, a review) (I8). Nothing here force-pushes, resets, removes with --force, deletes a
 * branch (I6) or merges past GitHub's rules (B7). Nothing replies to or resolves a comment; the one
 * review Vactory posts is the person's, with exactly the drafts, text and decision they submit (R1).
 *
 * gh runs with the person's own login; Vactory keeps no GitHub token.
 */
import { execFile } from 'node:child_process';
import type { ChangedFile } from '../shared/api';
import type { MergeMethod, Person } from '../shared/work';
import { git, refExists, safeRef, type GitRun } from './git';

/** gh, with a fixed argument list; `input` goes on standard input. */
function gh(cmd: string, args: string[], cwd: string, input?: string): Promise<GitRun> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      // No prompts, colours or update notices: gh answers, or fails with a message.
      { cwd, timeout: 60_000, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' } },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: stdout ?? '', stderr: (stderr ?? '') || (err && !stderr ? err.message : '') }),
    );
    child.stdin?.end(input);
  });
}

/** A GitHub login (with the underscore managed accounts have). */
export const LOGIN = /^[A-Za-z0-9][\w-]{0,99}$/;

export interface PrFacts {
  url: string;
  number: number;
  state: 'open' | 'merged' | 'closed';
  isDraft: boolean;
}

function facts(json: string): PrFacts | null {
  try {
    const j = JSON.parse(json);
    if (typeof j.url !== 'string' || typeof j.number !== 'number') return null;
    const state = String(j.state ?? '').toLowerCase();
    return { url: j.url, number: j.number, state: state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : 'open', isDraft: j.isDraft === true };
  } catch {
    return null;
  }
}

/** A pull request's URL, taken apart: where gh reads it from (M2: read-only queries name it explicitly). */
export function prRef(url: string): { host: string; owner: string; repo: string; number: number } | null {
  const m = /^https:\/\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url);
  return m ? { host: m[1], owner: m[2], repo: m[3], number: Number(m[4]) } : null;
}

/**
 * A pull request's state, conversation comments, reviews and review threads (the first 100 of each,
 * and 50 comments per thread), and what GitHub says about merging it: mergeability, the checks on its
 * latest commit, and the methods the repository allows. Also whether the person has a review of their own
 * pending on it (GitHub shows a pending review only to its author). Read-only. Verified with gh 2.15.0
 * (docs/plans/prs-phase.md §3, docs/plans/board-and-merge.md §3).
 */
export const PR_ACTIVITY_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
    pullRequest(number: $number) {
      number title author { login } authorAssociation state isDraft url headRefName baseRefName reviewDecision updatedAt mergeable mergeStateStatus headRefOid mergeCommit { oid }
      pendingReviews: reviews(states: [PENDING], first: 1) { totalCount }
      reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { name } ... on Bot { login } ... on Mannequin { login } } } }
      latestOpinionatedReviews(first: 20, writersOnly: true) { nodes { state author { login } } }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes { __typename
        ... on CheckRun { name status conclusion startedAt detailsUrl checkSuite { workflowRun { event workflow { name } } } }
        ... on StatusContext { context state targetUrl createdAt } } } } } } }
      comments(first: 100) { pageInfo { hasNextPage } nodes { id author { login __typename } createdAt url body } }
      reviews(first: 100) { pageInfo { hasNextPage } nodes { id author { login __typename } state submittedAt url body commit { oid } } }
      reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { id isResolved isOutdated path line originalLine diffSide startLine startDiffSide
        comments(first: 50) { nodes { id author { login __typename } createdAt url body } } } }
    }
  }
}`;

/** Resolve or unresolve one review thread, on the person's click (the only change Vactory makes to someone's comment). */
export const RESOLVE_THREAD = `mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }`;
export const UNRESOLVE_THREAD = `mutation($threadId: ID!) { unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }`;

/** The person's own last reviews of a pull request, with the commit each was about: whether a review whose answer was lost was posted. Read-only. */
export const OWN_REVIEWS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $author: String!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    reviews(last: 20, author: $author) { nodes { url state submittedAt commit { oid } } }
  } }
}`;

/** Who was asked to review the person's last 50 pull requests in a repository, and who reviewed them. Read-only. Verified with gh 2.15.0. */
export const REVIEWERS_QUERY = `query($q: String!) {
  search(query: $q, type: ISSUE, first: 50) { nodes { ... on PullRequest {
    reviews(first: 100) { nodes { author { login } } }
    timelineItems(first: 50, itemTypes: [REVIEW_REQUESTED_EVENT]) { nodes { ... on ReviewRequestedEvent { requestedReviewer { ... on User { login } } } } }
  } } }
}`;

/** What the list of open pull requests shows of each (gh 2.15.0's `pr list --json` names). */
const OPEN_PR_FIELDS = 'number,title,url,author,isDraft,headRefName,baseRefName,createdAt,reviewDecision,reviewRequests,latestReviews';

export class GitHub {
  private you: string | undefined;

  /** The GitHub CLI: FACTORY_GH_PATH, else gh on PATH. */
  constructor(private readonly path = process.env.FACTORY_GH_PATH || 'gh') {}

  /** Whether gh is installed and signed in. */
  async auth(cwd: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const r = await gh(this.path, ['auth', 'status'], cwd);
    if (r.ok) return { ok: true };
    if (/ENOENT/.test(r.stderr)) return { ok: false, error: 'The GitHub CLI (gh) is not installed. Install it, then run `gh auth login` in a terminal.' };
    return { ok: false, error: 'The GitHub CLI is not signed in. Run `gh auth login` in a terminal, then try again.' };
  }

  /** The pull request whose head is this branch, if there is one (any state). */
  async forBranch(cwd: string, branch: string): Promise<PrFacts | null> {
    const r = await gh(this.path, ['pr', 'view', safeRef(branch), '--json', 'url,number,state,isDraft'], cwd);
    return r.ok ? facts(r.stdout) : null;
  }

  /** What GitHub says about a pull request now. */
  async view(cwd: string, url: string): Promise<PrFacts | null> {
    if (!prRef(url)) return null;
    const r = await gh(this.path, ['pr', 'view', url, '--json', 'url,number,state,isDraft'], cwd);
    return r.ok ? facts(r.stdout) : null;
  }

  /** The pull request with this number in the project's repository (the one gh picks there, as for `pr create`): its URL, or null. */
  async urlOf(cwd: string, number: number): Promise<string | null> {
    const r = await gh(this.path, ['pr', 'view', String(number), '--json', 'url,number,state,isDraft'], cwd);
    const url = r.ok ? facts(r.stdout)?.url : undefined;
    return url && prRef(url)?.number === number ? url : null;
  }

  /**
   * The open pull requests of the project's repository, as `gh pr list` returns them (the most recently
   * opened first): at most `limit`, and whether there are more. Read-only.
   */
  async openPrs(cwd: string, limit: number): Promise<{ ok: true; prs: Record<string, any>[]; more: boolean } | { ok: false; error: string }> {
    const r = await gh(this.path, ['pr', 'list', '--state', 'open', '--limit', String(limit + 1), '--json', OPEN_PR_FIELDS], cwd);
    try {
      const prs = JSON.parse(r.stdout);
      if (r.ok && Array.isArray(prs)) return { ok: true, prs: prs.slice(0, limit), more: prs.length > limit };
    } catch {
      /* reported below */
    }
    return { ok: false, error: r.stderr.trim().replace(/^gh: /, '').slice(-600) || 'GitHub did not list the pull requests. Is `gh` signed in?' };
  }

  /** gh pr create: the title is one argument, the body comes on standard input. Returns the URL. */
  async create(cwd: string, pr: { base: string; head: string; title: string; body: string; draft: boolean }): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const args = ['pr', 'create', '--base', safeRef(pr.base), '--head', safeRef(pr.head), '--title', pr.title, '--body-file', '-', ...(pr.draft ? ['--draft'] : [])];
    const r = await gh(this.path, args, cwd, pr.body);
    const url = r.stdout.trim().split('\n').filter((l) => /^https:\/\//.test(l)).at(-1);
    return r.ok && url ? { ok: true, url } : { ok: false, error: r.stderr.trim().slice(-800) || 'gh pr create failed' };
  }

  /** The people gh offers as reviewers in this repository (at most 100), without the person, and how often each reviews for them; null when it cannot say. */
  async people(cwd: string): Promise<Person[] | null> {
    const [r, you] = await Promise.all([gh(this.path, ['repo', 'view', '--json', 'assignableUsers,url'], cwd), this.login(cwd)]);
    try {
      const { assignableUsers: users, url } = r.ok ? JSON.parse(r.stdout) : ({} as Record<string, unknown>);
      if (!Array.isArray(users)) return null;
      const times = await this.reviewersSoFar(cwd, String(url));
      return users.filter((u) => LOGIN.test(u.login) && u.login !== you).map((u) => ({ login: u.login, ...(u.name ? { name: String(u.name) } : {}), ...(times.has(u.login) ? { times: times.get(u.login) } : {}) }));
    } catch {
      return null;
    }
  }

  /** On how many of the person's last 50 pull requests in this repository each login was asked to review, or did. Empty when GitHub cannot say: it only orders the people. */
  private async reviewersSoFar(cwd: string, repoUrl: string): Promise<Map<string, number>> {
    const times = new Map<string, number>();
    const m = /^https:\/\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)$/.exec(repoUrl);
    if (!m) return times;
    const r = await gh(this.path, ['api', 'graphql', '--hostname', m[1], '-F', `q=repo:${m[2]}/${m[3]} is:pr author:@me sort:created-desc`, '-F', 'query=@-'], cwd, REVIEWERS_QUERY);
    try {
      for (const pr of r.ok ? JSON.parse(r.stdout).data.search.nodes : []) {
        const logins = [...pr.timelineItems.nodes.map((e: any) => e.requestedReviewer?.login), ...pr.reviews.nodes.map((x: any) => x.author?.login)];
        for (const l of new Set<string>(logins.filter(Boolean))) times.set(l, (times.get(l) ?? 0) + 1);
      }
    } catch {
      times.clear();
    }
    return times;
  }

  /**
   * Asks people to review the pull request. Their logins go on standard input. Not `pr create --reviewer`,
   * which can fail after the pull request is made, nor `pr edit`, which gh 2.15.0 cannot run any more.
   */
  async requestReview(cwd: string, url: string, logins: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
    const ref = prRef(url);
    if (!ref || !logins.every((l) => LOGIN.test(l))) return { ok: false, error: 'This is not a pull request, or not a login, Vactory can use.' };
    const r = await gh(this.path, ['api', '--method', 'POST', '--hostname', ref.host, `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/requested_reviewers`, '--input', '-'], cwd, JSON.stringify({ reviewers: logins }));
    return r.ok ? { ok: true } : { ok: false, error: r.stderr.trim().replace(/^gh: /, '').slice(-600) || 'GitHub did not say why.' };
  }

  /**
   * The open pull requests GitHub asks the person, or one of their teams, to review (S7): their numbers,
   * at most `limit`; null when gh cannot say. Read-only.
   */
  async reviewRequested(cwd: string, limit: number): Promise<number[] | null> {
    const r = await gh(this.path, ['pr', 'list', '--state', 'open', '--search', 'review-requested:@me', '--limit', String(limit), '--json', 'number'], cwd);
    try {
      const list = JSON.parse(r.stdout);
      return r.ok && Array.isArray(list) ? list.map((x) => x?.number).filter((n): n is number => Number.isInteger(n)) : null;
    } catch {
      return null;
    }
  }

  /**
   * The person's own latest comments on lines of the repository's pull requests (not replies), newest first,
   * as examples of how they write review comments: from the repository's latest 100 line comments, so
   * possibly none. Read-only; [] when GitHub cannot say.
   */
  async myReviewComments(cwd: string, url: string, max: number): Promise<string[]> {
    const ref = prRef(url);
    const you = await this.login(cwd);
    if (!ref || !you) return [];
    const r = await gh(this.path, ['api', '--hostname', ref.host, `repos/${ref.owner}/${ref.repo}/pulls/comments?per_page=100&sort=created&direction=desc`, '--jq', '.[] | {login: .user.login, reply: .in_reply_to_id, body}'], cwd);
    if (!r.ok) return [];
    const out: string[] = [];
    for (const line of r.stdout.split('\n')) {
      try {
        const c = line.trim() ? JSON.parse(line) : null;
        if (c && c.login === you && !c.reply && typeof c.body === 'string' && c.body.trim()) out.push(c.body.trim());
      } catch {
        /* a line gh did not print as one object */
      }
      if (out.length >= max) break;
    }
    return out;
  }

  /** A pull request's description, as its author wrote it. Read-only. */
  async description(cwd: string, url: string): Promise<string | null> {
    if (!prRef(url)) return null;
    const r = await gh(this.path, ['pr', 'view', url, '--json', 'body'], cwd);
    try {
      const body = r.ok ? JSON.parse(r.stdout)?.body : null;
      return typeof body === 'string' ? body : null;
    } catch {
      return null;
    }
  }

  /**
   * The files of a pull request as GitHub's own diff has them, at its latest commit: each file's patch
   * (absent for a binary file or one too large to show). Read-only; every page, one file per line.
   */
  async prFiles(cwd: string, url: string): Promise<{ ok: true; files: { path: string; patch?: string }[] } | { ok: false; error: string }> {
    const ref = prRef(url);
    if (!ref) return { ok: false, error: 'This is not a pull request URL Vactory can read.' };
    const r = await gh(this.path, ['api', '--hostname', ref.host, `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files?per_page=100`, '--paginate', '--jq', '.[] | {filename, patch}'], cwd);
    if (!r.ok) return { ok: false, error: r.stderr.trim().replace(/^gh: /, '').slice(-600) || 'GitHub did not list the pull request’s files.' };
    try {
      const files = r.stdout.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).map((f) => ({ path: String(f.filename), ...(typeof f.patch === 'string' ? { patch: f.patch } : {}) }));
      return { ok: true, files };
    } catch {
      return { ok: false, error: 'GitHub’s list of the pull request’s files could not be read.' };
    }
  }

  /**
   * Submits a review of the pull request in one request (R1, R-D2): its commit, decision, text and the
   * comments on lines, all on standard input; owner, repository and number come from the pull request's URL
   * (I8). GitHub takes all of it or none. `unclear`: no answer from GitHub, so whether it was posted is not known.
   */
  async submitReview(cwd: string, url: string, review: { commit_id: string; event: string; body: string; comments: Record<string, unknown>[] }): Promise<{ ok: true; url?: string; id?: number } | { ok: false; error: string; unclear: boolean }> {
    const ref = prRef(url);
    if (!ref || !/^[0-9a-f]{40}$/.test(review.commit_id)) return { ok: false, error: 'This is not a pull request, or a commit, Vactory can review.', unclear: false };
    const r = await gh(this.path, ['api', '--method', 'POST', '--hostname', ref.host, `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/reviews`, '--input', '-'], cwd, JSON.stringify(review));
    if (r.ok) {
      try {
        const j = JSON.parse(r.stdout);
        return { ok: true, ...(typeof j?.html_url === 'string' ? { url: j.html_url } : {}), ...(typeof j?.id === 'number' ? { id: j.id } : {}) };
      } catch {
        return { ok: true };
      }
    }
    // gh prints GitHub's answer on standard output and "gh: … (HTTP 422)" on standard error.
    const status = /\(HTTP (\d{3})\)/.exec(r.stderr)?.[1];
    let said = '';
    try {
      const j = JSON.parse(r.stdout);
      said = [j?.message, ...(Array.isArray(j?.errors) ? j.errors.map((e: any) => (typeof e === 'string' ? e : e?.message)) : [])].filter((x) => typeof x === 'string' && x).join(' ');
    } catch {
      /* no JSON */
    }
    const error = said || r.stderr.trim().replace(/^gh: /, '').slice(-600) || 'GitHub did not say why.';
    return { ok: false, error, unclear: !status || status.startsWith('5') };
  }

  /** git push -u origin <branch>. Never --force: a rejected push is reported, not overwritten. */
  async push(cwd: string, branch: string): Promise<GitRun> {
    return git(cwd, ['push', '-u', 'origin', safeRef(branch)], 120_000);
  }

  /**
   * The pull request's activity, as GitHub returns it (the raw `repository` object). The query is a
   * constant on standard input; the only arguments are the host, owner, repository and number taken
   * from the pull request's URL (I8). Nothing from a comment or the person goes into them.
   */
  async activity(cwd: string, url: string): Promise<{ ok: true; repository: Record<string, any> } | { ok: false; error: string }> {
    const ref = prRef(url);
    if (!ref) return { ok: false, error: 'This is not a pull request URL Vactory can read.' };
    const args = ['api', 'graphql', '--hostname', ref.host, '-f', `owner=${ref.owner}`, '-f', `repo=${ref.repo}`, '-F', `number=${ref.number}`, '-F', 'query=@-'];
    const r = await gh(this.path, args, cwd, PR_ACTIVITY_QUERY);
    try {
      const repository = JSON.parse(r.stdout)?.data?.repository;
      if (r.ok && repository?.pullRequest) return { ok: true, repository };
    } catch {
      /* reported below */
    }
    return { ok: false, error: r.stderr.trim().slice(-600) || 'GitHub did not answer about this pull request. Is `gh` signed in?' };
  }

  /**
   * Posts one comment on a line (or a whole file) of the pull request, outside any review: GitHub's single
   * review comment. The comment, its commit and place go on standard input; owner, repository and number
   * come from the pull request's URL (I8). `unclear`: no answer from GitHub.
   */
  async postComment(cwd: string, url: string, comment: { commit_id: string; path: string; body: string; line?: number; side?: string; start_line?: number; start_side?: string; subject_type?: 'file' }): Promise<{ ok: true; url?: string } | { ok: false; error: string; unclear: boolean }> {
    const ref = prRef(url);
    if (!ref || !/^[0-9a-f]{40}$/.test(comment.commit_id)) return { ok: false, error: 'This is not a pull request, or a commit, Vactory can comment on.', unclear: false };
    const r = await gh(this.path, ['api', '--method', 'POST', '--hostname', ref.host, `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments`, '--input', '-'], cwd, JSON.stringify(comment));
    if (r.ok) {
      try {
        const j = JSON.parse(r.stdout);
        return { ok: true, ...(typeof j?.html_url === 'string' ? { url: j.html_url } : {}) };
      } catch {
        return { ok: true };
      }
    }
    const status = /\(HTTP (\d{3})\)/.exec(r.stderr)?.[1];
    let said = '';
    try {
      const j = JSON.parse(r.stdout);
      said = [j?.message, ...(Array.isArray(j?.errors) ? j.errors.map((e: any) => (typeof e === 'string' ? e : e?.message)) : [])].filter((x) => typeof x === 'string' && x).join(' ');
    } catch {
      /* no JSON */
    }
    return { ok: false, error: said || r.stderr.trim().replace(/^gh: /, '').slice(-600) || 'GitHub did not say why.', unclear: !status || status.startsWith('5') };
  }

  /**
   * Resolves (or unresolves) one review thread of the pull request, by its GitHub id from the last read. The
   * mutation is a constant on standard input; the only arguments are the host from the pull request's URL and
   * the thread's id (I8). Whether it took is read from GitHub's answer.
   */
  async resolveThread(cwd: string, url: string, threadId: string, resolved: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
    const ref = prRef(url);
    if (!ref || !/^[A-Za-z0-9_=-]{1,200}$/.test(threadId)) return { ok: false, error: 'This is not a review thread Vactory can resolve.' };
    const r = await gh(this.path, ['api', 'graphql', '--hostname', ref.host, '-f', `threadId=${threadId}`, '-F', 'query=@-'], cwd, resolved ? RESOLVE_THREAD : UNRESOLVE_THREAD);
    try {
      const data = JSON.parse(r.stdout)?.data;
      const thread = (resolved ? data?.resolveReviewThread : data?.unresolveReviewThread)?.thread;
      if (r.ok && thread?.isResolved === resolved) return { ok: true };
    } catch {
      /* reported below */
    }
    return { ok: false, error: r.stderr.trim().replace(/^gh: /, '').slice(-600) || 'GitHub did not say why.' };
  }

  /** The person's own last 20 reviews of the pull request (submitted ones; GitHub's order); null when GitHub cannot say. */
  async ownReviews(cwd: string, url: string): Promise<{ url: string; state: string; submittedAt: string; commit: string }[] | null> {
    const ref = prRef(url);
    const you = await this.login(cwd);
    if (!ref || !you || !LOGIN.test(you)) return null;
    const r = await gh(this.path, ['api', 'graphql', '--hostname', ref.host, '-f', `owner=${ref.owner}`, '-f', `repo=${ref.repo}`, '-F', `number=${ref.number}`, '-f', `author=${you}`, '-F', 'query=@-'], cwd, OWN_REVIEWS_QUERY);
    try {
      const nodes = r.ok ? JSON.parse(r.stdout)?.data?.repository?.pullRequest?.reviews?.nodes : null;
      if (!Array.isArray(nodes)) return null;
      return nodes.filter((n) => n && n.state !== 'PENDING').map((n) => ({ url: String(n.url ?? ''), state: String(n.state ?? ''), submittedAt: String(n.submittedAt ?? ''), commit: String(n.commit?.oid ?? '') }));
    } catch {
      return null;
    }
  }

  /** The person's GitHub login (whose comments are theirs), once per process; null while gh cannot say. */
  async login(cwd: string): Promise<string | null> {
    if (this.you) return this.you;
    const r = await gh(this.path, ['api', 'user', '--jq', '.login'], cwd);
    const login = r.ok ? r.stdout.trim() : '';
    if (/^[\w-]{1,100}$/.test(login)) this.you = login;
    return this.you ?? null;
  }

  /** gh pr ready: a draft becomes ready for review. */
  async ready(cwd: string, url: string): Promise<GitRun> {
    if (!prRef(url)) return { ok: false, stdout: '', stderr: 'This is not a pull request URL Vactory can use.' };
    return gh(this.path, ['pr', 'ready', url], cwd);
  }

  /**
   * gh pr merge, for exactly the commit the person was shown: GitHub refuses if the branch has moved
   * since (B7). Never --admin (GitHub's rules stand), never --auto, and no branch is deleted. Whether it
   * merged is read back from GitHub by the caller, not taken from this.
   */
  async merge(cwd: string, url: string, method: MergeMethod, head: string): Promise<GitRun> {
    if (!prRef(url) || !/^[0-9a-f]{40}$/.test(head)) return { ok: false, stdout: '', stderr: 'This is not a pull request Vactory can merge.' };
    return gh(this.path, ['pr', 'merge', url, `--${method}`, '--match-head-commit', head], cwd);
  }

  /** git push origin <branch>: Push in PRs (M2). Never --force; a rejected push is reported. */
  async pushBranch(cwd: string, branch: string): Promise<GitRun> {
    return git(cwd, ['push', 'origin', safeRef(branch)], 120_000);
  }
}

/**
 * Whether origin has a branch of this name, as far as this repository last saw (then it is not
 * renamed). Not "has an upstream": a branch made from origin/staging tracks staging without ever
 * having been pushed.
 */
export function isPublished(cwd: string, branch: string): Promise<boolean> {
  return refExists(cwd, `refs/remotes/origin/${branch}`);
}

/** Hooks run as part of a commit, and may run linters or tests. */
const COMMIT_TIMEOUT = 300_000;
/** Paths on standard input, each taken as it is: "a*.ts" names one file. */
const PATHS_FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const literal = (paths: string[]) => paths.map((p) => `:(literal)${p}`).join('\0');

/**
 * Commits these files as they are in the checkout, and nothing else, whatever is staged (--only). With
 * the person's git identity and hooks: never --no-verify, never --amend. A refused commit leaves the
 * index as it was.
 */
export async function commitFiles(root: string, files: ChangedFile[], message: string): Promise<{ ok: true; head: string } | { ok: false; error: string }> {
  // git commits only paths it knows: new files are announced first, without their content.
  const fresh = literal(files.filter((f) => f.status === 'untracked').map((f) => f.path));
  if (fresh) {
    const added = await git(root, ['add', '--intent-to-add', ...PATHS_FROM_STDIN], undefined, fresh);
    if (!added.ok) return { ok: false, error: added.stderr.trim() };
  }
  const before = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
  const started = Date.now();
  const paths = literal(files.flatMap((f) => (f.status === 'renamed' && f.from ? [f.from, f.path] : [f.path])));
  const r = await git(root, ['commit', '--only', '--cleanup=whitespace', '-m', message, ...PATHS_FROM_STDIN], COMMIT_TIMEOUT, paths);
  const stopped = !r.ok && Date.now() - started >= COMMIT_TIMEOUT;
  const head = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
  // Stopped in a hook that runs after the commit: it is made.
  if (r.ok || (stopped && head !== before)) return { ok: true, head };
  if (fresh) await git(root, ['restore', '--staged', ...PATHS_FROM_STDIN], undefined, fresh);
  if (stopped) return { ok: false, error: `It was stopped after ${COMMIT_TIMEOUT / 60_000} minutes. A commit hook may be waiting for something.` };
  // Hooks write to stderr; git itself says some things ("nothing to commit") on stdout, and nothing else then.
  return { ok: false, error: (r.stdout.trim() || r.stderr.trim()).slice(-4000) };
}

/** git branch -m, run from the project's folder: renames the branch even when a worktree has it checked out. */
export async function renameBranch(projectPath: string, from: string, to: string): Promise<GitRun> {
  const valid = await git(projectPath, ['check-ref-format', '--branch', safeRef(to)]);
  if (!valid.ok) return { ok: false, stdout: '', stderr: `${to} is not a valid branch name` };
  return git(projectPath, ['branch', '-m', safeRef(from), safeRef(to)]);
}

/** Remote branches of origin, for choosing the base (e.g. "staging", "main"). */
export async function remoteBranches(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']);
  return r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('origin/') && l !== 'origin/HEAD')
    .map((l) => l.slice('origin/'.length));
}

/**
 * Removes a finished worktree: unlocked first (Claude Code locks the worktrees it creates), then
 * removed without --force, so git itself refuses if anything would be lost. Branches are kept.
 */
export async function removeWorktree(projectPath: string, path: string): Promise<GitRun> {
  await git(projectPath, ['worktree', 'unlock', path]); // fails harmlessly when it is not locked
  return git(projectPath, ['worktree', 'remove', path]);
}

/** Commits on the branch that its upstream does not have; null when there is no upstream. */
export async function unpushedCommits(cwd: string): Promise<number | null> {
  const r = await git(cwd, ['rev-list', '--count', '@{upstream}..HEAD']);
  return r.ok ? Number(r.stdout.trim()) : null;
}
