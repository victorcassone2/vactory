/**
 * PRs: a pull request's comments, reviews and review threads, as GitHub returned them (M1).
 * Vactory keeps no copy: they are read again when needed (at most once a minute per piece of work),
 * and the work item records only which comment ids were used, where and when.
 */
import { saysNothing, type MergeMethod, type OpenPr, type PrCheck, type PrComment, type PrCommentReply, type PrMerge, type PrRead, type PrReviewers } from '../shared/work';
import { git, refExists, safeRef } from './git';
import { prRef, type GitHub } from './github';

const TTL = 60_000;
const REVIEW_STATES = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'] as const;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

const FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED'];

/**
 * The checks on the latest commit, each judged by its own latest run. GitHub's overall state is not
 * used: it says FAILURE when a review bot's check was merely cancelled. A re-run is listed next to the
 * run it replaced, so only the newest of the same check, workflow and event counts.
 */
function checksOf(contexts: any[]): PrCheck[] {
  const latest = new Map<string, { at: string; check: PrCheck }>();
  for (const c of contexts) {
    const run = c?.__typename === 'CheckRun';
    const name = str(run ? c.name : c?.context);
    if (!name) continue;
    const finished = !run || c.status === 'COMPLETED';
    const said = str(run ? (finished ? c.conclusion : c.status) : c.state);
    const state: PrCheck['state'] = !finished || said === 'PENDING' || said === 'EXPECTED' ? 'running' : said === 'SUCCESS' ? 'passed' : FAILED.includes(said) ? 'failed' : 'other';
    const url = str(run ? c.detailsUrl : c.targetUrl);
    const workflow = c.checkSuite?.workflowRun;
    const key = [c.__typename, name, str(workflow?.workflow?.name), str(workflow?.event)].join('\0');
    const at = str(run ? c.startedAt : c.createdAt);
    const had = latest.get(key);
    // A run that has not started has no start time: it is the newest.
    if (!had || !at || (had.at && at >= had.at)) latest.set(key, { at, check: { name, state, said: said.toLowerCase().replace(/_/g, ' '), ...(/^https:\/\//.test(url) ? { url } : {}) } });
  }
  return [...latest.values()].map((x) => x.check);
}

function mergeOf(repository: Record<string, any>): PrMerge {
  const pr = repository.pullRequest;
  const allowed: [MergeMethod, unknown][] = [['merge', repository.mergeCommitAllowed], ['squash', repository.squashMergeAllowed], ['rebase', repository.rebaseMergeAllowed]];
  const preferred = str(repository.viewerDefaultMergeMethod).toLowerCase();
  const contexts = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  return {
    head: str(pr.headRefOid),
    mergeable: pr.mergeable === 'MERGEABLE' ? 'yes' : pr.mergeable === 'CONFLICTING' ? 'conflicts' : 'unknown',
    state: str(pr.mergeStateStatus),
    checks: checksOf(contexts?.nodes ?? []),
    checksTruncated: contexts?.pageInfo?.hasNextPage === true,
    methods: allowed.filter(([, ok]) => ok === true).map(([m]) => m).sort((a, b) => Number(b === preferred) - Number(a === preferred)),
  };
}

/** A requested reviewer as GitHub names it: a person or bot by login, a team by its name. */
const reviewerName = (r: any) => str(r?.login) || str(r?.name) || str(r?.slug);

/** Who the review is with (GraphQL's reviewRequests and latest opinionated reviews, or gh pr list's reviewRequests and latestReviews). */
function reviewersOf(requests: any[], latest: { state: unknown; author: { login?: unknown } | null }[]): PrReviewers {
  const by = (state: string) => [...new Set(latest.filter((x) => x?.state === state).map((x) => str(x.author?.login)).filter(Boolean))];
  return { requested: [...new Set(requests.map(reviewerName).filter(Boolean))], approved: by('APPROVED'), changes: by('CHANGES_REQUESTED') };
}

/** gh's JSON for one pull request (and its repository's merge settings), as Vactory shows it. A deleted account is GitHub's "ghost". */
export function normalizeActivity(repository: Record<string, any>, you: string | null, readAt: string): PrRead {
  const pr = repository.pullRequest as Record<string, any>;
  const by = (a: any) => {
    const login = str(a?.login) || 'ghost';
    return { author: login, bot: a?.__typename === 'Bot', you: !!you && login.toLowerCase() === you.toLowerCase() };
  };
  const entry = (n: any): PrCommentReply => ({ ...by(n?.author), createdAt: str(n?.createdAt), url: str(n?.url), body: str(n?.body) });
  const comments: PrComment[] = [];
  for (const n of pr.comments?.nodes ?? []) comments.push({ id: str(n.id), kind: 'comment', ...entry(n) });
  // Reviews with no text stay: an approval shows as "Approved by …" (M-D2).
  for (const n of pr.reviews?.nodes ?? []) {
    const state = REVIEW_STATES.find((s) => s === n.state) ?? 'COMMENTED';
    const commit = str(n.commit?.oid);
    comments.push({ id: str(n.id), kind: 'review', ...entry({ ...n, createdAt: n.submittedAt }), review: { state, ...(commit ? { commit } : {}) } });
  }
  // A thread is one entry: its first comment is the entry, the rest are replies.
  for (const t of pr.reviewThreads?.nodes ?? []) {
    const [first, ...replies] = t.comments?.nodes ?? [];
    if (!first) continue;
    const line = typeof t.line === 'number' ? { line: t.line } : {};
    const originalLine = typeof t.originalLine === 'number' ? { originalLine: t.originalLine } : {};
    const side = (v: unknown): 'LEFT' | 'RIGHT' | undefined => (v === 'LEFT' || v === 'RIGHT' ? v : undefined);
    const place = {
      ...(side(t.diffSide) ? { side: side(t.diffSide) } : {}),
      ...(typeof t.startLine === 'number' ? { startLine: t.startLine, ...(side(t.startDiffSide) ? { startSide: side(t.startDiffSide) } : {}) } : {}),
    };
    comments.push({ id: str(t.id), kind: 'thread', ...entry(first), thread: { path: str(t.path), ...line, ...originalLine, ...place, resolved: t.isResolved === true, outdated: t.isOutdated === true, replies: replies.map(entry) } });
  }
  // Entries with nothing to read are not shown, nor counted as new.
  const said = comments.filter((c) => !saysNothing(c));
  said.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const state = str(pr.state).toLowerCase();
  return {
    pr: {
      number: Number(pr.number),
      url: str(pr.url),
      title: str(pr.title),
      author: by(pr.author).author,
      branch: str(pr.headRefName),
      base: str(pr.baseRefName),
      state: state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : 'open',
      isDraft: pr.isDraft === true,
      ...(pr.reviewDecision ? { reviewDecision: str(pr.reviewDecision) } : {}),
      ...(pr.reviewRequests || pr.latestOpinionatedReviews ? { reviewers: reviewersOf((pr.reviewRequests?.nodes ?? []).map((n: any) => n?.requestedReviewer), pr.latestOpinionatedReviews?.nodes ?? []) } : {}),
      ...(pr.authorAssociation ? { authorAssociation: str(pr.authorAssociation) } : {}),
      ...(pr.pendingReviews?.totalCount > 0 ? { pendingReview: true as const } : {}),
      ...(/^[0-9a-f]{40}$/.test(str(pr.mergeCommit?.oid)) ? { mergeCommit: str(pr.mergeCommit.oid) } : {}),
    },
    merge: mergeOf(repository),
    comments: said,
    truncated: [pr.comments, pr.reviews, pr.reviewThreads].some((c) => c?.pageInfo?.hasNextPage === true),
    readAt,
  };
}

/** One entry of `gh pr list --json` as the Open PRs list shows it; null for what is not a pull request GitHub described. gh 2.15 names a bot by its app's name (newer versions as "app/<name>"). */
export function normalizeOpenPr(raw: Record<string, any>, you: string | null): OpenPr | null {
  const url = str(raw?.url);
  const ref = prRef(url);
  if (!ref || raw.number !== ref.number) return null;
  const author = str(raw.author?.login).replace(/^app\//, '') || 'ghost';
  return {
    number: ref.number,
    url,
    title: str(raw.title),
    author,
    you: !!you && author.toLowerCase() === you.toLowerCase(),
    isDraft: raw.isDraft === true,
    branch: str(raw.headRefName),
    base: str(raw.baseRefName),
    createdAt: str(raw.createdAt),
    ...(raw.reviewDecision ? { reviewDecision: str(raw.reviewDecision) } : {}),
    ...(Array.isArray(raw.reviewRequests) || Array.isArray(raw.latestReviews) ? { reviewers: reviewersOf(Array.isArray(raw.reviewRequests) ? raw.reviewRequests : [], Array.isArray(raw.latestReviews) ? raw.latestReviews : []) } : {}),
  };
}

/**
 * Reads of each pull request, by its URL (work can get a new one after the first was closed), kept for a
 * minute so opening, polling and acting on comments cost one query. `fresh` says whether this call asked GitHub (only then is the state observed, M6);
 * requests at the same moment share one read.
 */
export class PrActivityCache {
  private reads = new Map<string, { at: number; read: Promise<PrRead> }>();

  constructor(private readonly github: GitHub) {}

  async read(url: string, cwd: string, refresh = false): Promise<{ read: PrRead; fresh: boolean }> {
    const hit = this.reads.get(url);
    if (hit && !refresh && Date.now() - hit.at < TTL) return { read: await hit.read, fresh: false };
    const read = this.ask(url, cwd);
    const entry = { at: Date.now(), read };
    this.reads.set(url, entry);
    read.catch(() => this.reads.get(url) === entry && this.reads.delete(url));
    return { read: await read, fresh: true };
  }

  private async ask(url: string, cwd: string): Promise<PrRead> {
    const [r, you] = await Promise.all([this.github.activity(cwd, url), this.github.login(cwd)]);
    if (!r.ok) throw new Error(r.error);
    return normalizeActivity(r.repository, you, new Date().toISOString());
  }
}

/**
 * The branch against origin's copy of it, as this repository last saw origin: the commits a push would add
 * to the pull request (ahead) and the commits origin's branch has that this one lacks (behind). Commits
 * origin's copy of the pull request's `base` has are not counted as ahead: merging the base in brings them,
 * and GitHub has them already. `baseMerged`: the branch here already contains origin's base, so a conflict
 * GitHub reports on the pushed branch is resolved here; null when origin's base is not known here. `originHead`:
 * the commit origin's branch is at, as this repository last saw it. Measured by name, never by what is checked
 * out, so it holds for work in the project's folder on another branch (K5). Null when origin has no such branch.
 */
export async function branchVsOrigin(root: string, branch: string, base: string): Promise<{ ahead: number; behind: number; baseMerged: boolean | null; originHead: string } | null> {
  const b = safeRef(branch);
  if (!(await refExists(root, `refs/remotes/origin/${b}`).catch(() => false))) return null;
  const originBase = `refs/remotes/origin/${safeRef(base)}`;
  const hasBase = await refExists(root, originBase).catch(() => false);
  const count = (...refs: string[]) => git(root, ['rev-list', '--count', ...refs]).then((r) => (r.ok ? Number(r.stdout.trim()) : NaN));
  const [ahead, behind, baseMerged, head] = await Promise.all([
    count(`refs/heads/${b}`, `^refs/remotes/origin/${b}`, ...(hasBase ? [`^${originBase}`] : [])),
    count(`refs/remotes/origin/${b}`, `^refs/heads/${b}`),
    hasBase ? git(root, ['merge-base', '--is-ancestor', originBase, `refs/heads/${b}`]).then((r) => r.ok) : null,
    git(root, ['rev-parse', `refs/remotes/origin/${b}`]),
  ]);
  return Number.isFinite(ahead) && Number.isFinite(behind) && head.ok ? { ahead, behind, baseMerged, originHead: head.stdout.trim() } : null;
}
