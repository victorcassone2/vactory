/**
 * Vactory's only writes to git remotes and GitHub: pushing a branch, creating a pull request, marking
 * it ready for review and merging it, each on the person's click. Everything here runs with fixed
 * argument lists and no shell; text the person wrote reaches gh as one argument (the title) or on
 * standard input (the body) (I8). Nothing here force-pushes, resets, removes with --force, deletes a
 * branch (I6) or merges past GitHub's rules (B7), and nothing posts comments or reviews to a pull
 * request (M2): they are only read.
 *
 * gh runs with the person's own login; Vactory keeps no GitHub token.
 */
import { execFile } from 'node:child_process';
import type { MergeMethod } from '../shared/work';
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
 * latest commit, and the methods the repository allows. Read-only. Verified with gh 2.15.0
 * (docs/plans/monitor-phase.md §3, docs/plans/board-and-merge.md §3).
 */
export const PR_ACTIVITY_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
    pullRequest(number: $number) {
      number state isDraft url headRefName reviewDecision updatedAt mergeable mergeStateStatus headRefOid
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes { __typename
        ... on CheckRun { name status conclusion startedAt detailsUrl checkSuite { workflowRun { event workflow { name } } } }
        ... on StatusContext { context state targetUrl createdAt } } } } } } }
      comments(first: 100) { pageInfo { hasNextPage } nodes { id author { login __typename } createdAt url body } }
      reviews(first: 100) { pageInfo { hasNextPage } nodes { id author { login __typename } state submittedAt url body } }
      reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { id isResolved isOutdated path line originalLine
        comments(first: 50) { nodes { id author { login __typename } createdAt url body } } } }
    }
  }
}`;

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

  /** gh pr create: the title is one argument, the body comes on standard input. Returns the URL. */
  async create(cwd: string, pr: { base: string; head: string; title: string; body: string; draft: boolean }): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const args = ['pr', 'create', '--base', safeRef(pr.base), '--head', safeRef(pr.head), '--title', pr.title, '--body-file', '-', ...(pr.draft ? ['--draft'] : [])];
    const r = await gh(this.path, args, cwd, pr.body);
    const url = r.stdout.trim().split('\n').filter((l) => /^https:\/\//.test(l)).at(-1);
    return r.ok && url ? { ok: true, url } : { ok: false, error: r.stderr.trim().slice(-800) || 'gh pr create failed' };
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

  /** git push origin <branch>: Monitor's Push (M2). Never --force; a rejected push is reported. */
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
