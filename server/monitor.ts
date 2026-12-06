/**
 * Monitor: a pull request's comments, reviews and review threads, as GitHub returned them (M1).
 * Vactory keeps no copy: they are read again when needed (at most once a minute per piece of work),
 * and the work item records only which comment ids were used, where and when.
 */
import type { PrActivity, PrComment, PrCommentReply, WorkItem } from '../shared/work';
import { git, refExists, safeRef } from './git';
import type { GitHub } from './github';

/** What GitHub said, without the local count of unpushed commits. */
export type PrRead = Omit<PrActivity, 'unpushed'>;

const TTL = 60_000;
const REVIEW_STATES = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'] as const;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** gh's JSON for one pull request, as Vactory shows it. A deleted account is GitHub's "ghost". */
export function normalizeActivity(pr: Record<string, any>, you: string | null, readAt: string): PrRead {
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
    comments.push({ id: str(n.id), kind: 'review', ...entry({ ...n, createdAt: n.submittedAt }), review: { state } });
  }
  // A thread is one entry: its first comment is the entry, the rest are replies.
  for (const t of pr.reviewThreads?.nodes ?? []) {
    const [first, ...replies] = t.comments?.nodes ?? [];
    if (!first) continue;
    const line = typeof t.line === 'number' ? { line: t.line } : {};
    const originalLine = typeof t.originalLine === 'number' ? { originalLine: t.originalLine } : {};
    comments.push({ id: str(t.id), kind: 'thread', ...entry(first), thread: { path: str(t.path), ...line, ...originalLine, resolved: t.isResolved === true, outdated: t.isOutdated === true, replies: replies.map(entry) } });
  }
  comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const state = str(pr.state).toLowerCase();
  return {
    pr: {
      number: Number(pr.number),
      url: str(pr.url),
      state: state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : 'open',
      isDraft: pr.isDraft === true,
      ...(pr.reviewDecision ? { reviewDecision: str(pr.reviewDecision) } : {}),
    },
    comments,
    truncated: [pr.comments, pr.reviews, pr.reviewThreads].some((c) => c?.pageInfo?.hasNextPage === true),
    readAt,
  };
}

/**
 * Reads of each item's pull request, kept for a minute so opening, polling and acting on comments
 * cost one query. `fresh` says whether this call asked GitHub (only then is the state observed, M6);
 * requests at the same moment share one read.
 */
export class PrActivityCache {
  private reads = new Map<string, { at: number; read: Promise<PrRead> }>();

  constructor(private readonly github: GitHub) {}

  async read(projectId: string, item: WorkItem, cwd: string, refresh = false): Promise<{ read: PrRead; fresh: boolean }> {
    const key = `${projectId}/${item.id}`;
    const hit = this.reads.get(key);
    if (hit && !refresh && Date.now() - hit.at < TTL) return { read: await hit.read, fresh: false };
    const read = this.ask(item.pr!.url!, cwd);
    const entry = { at: Date.now(), read };
    this.reads.set(key, entry);
    read.catch(() => this.reads.get(key) === entry && this.reads.delete(key));
    return { read: await read, fresh: true };
  }

  private async ask(url: string, cwd: string): Promise<PrRead> {
    const [r, you] = await Promise.all([this.github.activity(cwd, url), this.github.login(cwd)]);
    if (!r.ok) throw new Error(r.error);
    return normalizeActivity(r.pr, you, new Date().toISOString());
  }
}

/**
 * The branch against origin's copy of it, as this repository last saw origin: commits origin does not
 * have (ahead) and the reverse (behind). Measured by name, never by what is checked out, so it holds
 * for work in the project's folder on another branch (K5). Null when origin has no such branch.
 */
export async function branchVsOrigin(root: string, branch: string): Promise<{ ahead: number; behind: number } | null> {
  const b = safeRef(branch);
  if (!(await refExists(root, `refs/remotes/origin/${b}`).catch(() => false))) return null;
  const r = await git(root, ['rev-list', '--left-right', '--count', `refs/heads/${b}...refs/remotes/origin/${b}`]);
  const [ahead, behind] = r.stdout.trim().split(/\s+/).map(Number);
  return r.ok && Number.isFinite(ahead) && Number.isFinite(behind) ? { ahead, behind } : null;
}
