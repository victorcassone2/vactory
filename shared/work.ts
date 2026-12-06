import type { ChangedFile } from './api';

/**
 * Work items: one piece of work in progress, from its first session to its pull request. A work item
 * is one checkout (a worktree, or the project's own folder on one branch) and the sessions that
 * worked or checked there. Its phase changes only by the person's action or by what GitHub reports.
 */

export type Phase = 'work' | 'review' | 'pr' | 'done';

/** The `pr` phase is Monitor: the pull request is open and its review comments are watched (M-D1). */
export const PHASE_LABEL: Record<Phase, string> = { work: 'Work', review: 'Review', pr: 'Monitor', done: 'Done' };

/** Why a session belongs to the item. monitor: addresses review comments on the pull request's branch. */
export type WorkSessionRole = 'work' | 'follow-up' | 'check' | 'improve' | 'monitor';

export type WorkCheckout =
  /** A worktree; baseRef is the branch it started from, e.g. "origin/staging", recorded when the item was created. */
  | { kind: 'worktree'; name: string; path: string; baseRef: string }
  /** The project's own folder; branch is recorded once known (Start Review), and identifies the item there. */
  | { kind: 'main'; branch?: string };

export interface WorkTicket {
  id: string;
  identifier: string;
  /** Absent for work started before work items existed (only the identifier was kept). */
  title?: string;
  url?: string;
  /** Linear's suggested git branch name. */
  branchName?: string;
}

export interface WorkSession {
  sessionId: string;
  role: WorkSessionRole;
  skill?: string;
  checkId?: string;
  createdAt: string;
}

export interface Check {
  id: string;
  skill: string;
  sessionId: string;
  startedAt: string;
  /** The code the check saw when it started: HEAD, and a fingerprint of uncommitted changes and untracked files. */
  code: { head: string; tree: string };
  /** The person's verdict. */
  verdict?: { result: 'passed' | 'issues'; at: string; note?: string };
}

export type FindingStatus = 'open' | 'addressed' | 'not-fixing';

export interface Finding {
  id: string;
  createdAt: string;
  text: string;
  source: 'check' | 'human-review';
  checkId?: string;
  /** A file from the diff the finding is about. */
  file?: string;
  status: FindingStatus;
  /** The Improve observation created from it. */
  observationId?: string;
}

export interface PullRequestInfo {
  title: string;
  body: string;
  draftedByClaude?: boolean;
  base: string;
  branch: string;
  draft: boolean;
  url?: string;
  number?: number;
  state?: 'open' | 'merged' | 'closed';
  /** When Vactory last read the pull request from GitHub. */
  readAt?: string;
}

export interface PhaseChange {
  phase: Phase;
  at: string;
  by: 'you' | 'github';
  note?: string;
}

export interface WorkItem {
  id: string;
  projectId: string;
  /** The ticket's title, or the first session's. */
  title: string;
  createdAt: string;
  updatedAt: string;
  ticket?: WorkTicket;
  checkout: WorkCheckout;
  phase: Phase;
  history: PhaseChange[];
  sessions: WorkSession[];
  checks: Check[];
  findings: Finding[];
  pr?: PullRequestInfo;
  monitor?: MonitorRecord;
}

/** What Monitor keeps about a pull request's comments: when the person last looked, and which comments went where (M1). */
export interface MonitorRecord {
  /** When the person last opened this pull request's Monitor screen: later comments are new. */
  seenAt?: string;
  /** Which comments went where; the comments themselves stay on GitHub. */
  used: CommentUse[];
}

export interface CommentUse {
  commentId: string;
  sessionId: string;
  purpose: 'address' | 'learn';
  observationId?: string;
  at: string;
}

export interface PrCommentReply {
  author: string;
  bot: boolean;
  you: boolean;
  createdAt: string;
  url: string;
  body: string;
}

/** A conversation comment, review or review thread on the pull request, as GitHub returned it (Observed). Never stored. */
export interface PrComment extends PrCommentReply {
  /** GitHub's node id (a thread's own id for a thread). */
  id: string;
  kind: 'comment' | 'review' | 'thread';
  review?: { state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING' };
  /** The thread's first comment is the entry's own author and body; the rest are replies. */
  thread?: { path: string; line?: number; originalLine?: number; resolved: boolean; outdated: boolean; replies: PrCommentReply[] };
}

/** GET /projects/:id/work/:item/monitor: the pull request's comments as GitHub returned them at `readAt`. */
export interface PrActivity {
  pr: { number: number; url: string; state: 'open' | 'merged' | 'closed'; isDraft: boolean; reviewDecision?: string };
  /** Oldest first. */
  comments: PrComment[];
  /** GitHub had more than the first 100 of some kind. */
  truncated: boolean;
  /** Commits on the branch that origin does not have (origin/<branch>..refs/heads/<branch>); null when origin has no such branch. */
  unpushed: number | null;
  readAt: string;
}

/** New since the person last looked (`seenAt`; never looked: everything is new): written, or replied to, by someone else since then. */
export function isNewComment(c: PrComment, seenAt: string | undefined): boolean {
  const others = [c, ...(c.thread?.replies ?? [])].filter((x) => !x.you);
  return others.length > 0 && (!seenAt || others.some((x) => Date.parse(x.createdAt) > Date.parse(seenAt)));
}

/** What git says about an item's checkout now (GET /projects/:id/work/:item). All observed. */
export interface WorkGitSummary {
  /** false: the checkout is gone (a removed worktree) or is not a git repository. */
  exists: boolean;
  branch?: string;
  head?: string;
  /** The ref changes are measured against, e.g. "origin/staging". */
  baseRef?: string;
  /** Commits on the branch that the base does not have, and the reverse. */
  ahead?: number;
  behind?: number;
  /** Uncommitted and untracked files. */
  uncommitted: Pick<ChangedFile, 'path' | 'status'>[];
  /** The project's folder has another branch checked out now (this one), so its uncommitted files are not listed. */
  checkedOutInstead?: string;
  /** A fingerprint of the uncommitted changes now; with `head`, what a check's verdict is compared with. */
  tree?: string;
}

const WORKING: WorkSessionRole[] = ['work', 'follow-up', 'monitor'];

/**
 * The session doing the work now, where a note or a commit request goes: the latest work, follow-up or
 * Monitor session. `roles`: only those, e.g. ['work', 'follow-up'] for the work as it was done before
 * the pull request.
 */
export function workSessionOf(item: Pick<WorkItem, 'sessions'>, roles: WorkSessionRole[] = WORKING): WorkSession | undefined {
  return [...item.sessions].reverse().find((s) => roles.includes(s.role));
}

/** A check's verdict applies to the code it checked: stale once HEAD or the working tree differs (I5). */
export function checkIsStale(check: Check, git: WorkGitSummary | undefined): boolean {
  return !!git?.exists && (check.code.head !== git.head || (git.tree !== undefined && check.code.tree !== git.tree));
}

/** What Claude reported in a check session, as far as Vactory can read it. Reported by Claude, not verified. */
export interface CheckReport {
  checkId: string;
  /** The session's last reply, shortened. */
  excerpt?: string;
  /** Whether the session has finished a turn. */
  finished: boolean;
}

/** A skill or command that can run as a check or a reflection. */
export interface ReviewSkill {
  name: string;
  description: string;
  /** Where it comes from: one of your skills (System's list), an enabled plugin's, or a command Claude Code reported. */
  source: 'yours' | 'plugin' | 'claude-code';
  scopeLabel?: string;
}

export interface CommitInfo {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

/** A file changed between two commits. */
export interface RangeFile {
  path: string;
  status: ChangedFile['status'];
  /** A rename's source. */
  from?: string;
  additions?: number;
  deletions?: number;
}

/** GET /projects/:id/work/:item/changes: the branch against the merge-base with its base. All observed. */
export interface WorkChanges {
  git: WorkGitSummary;
  files: RangeFile[];
  commits: CommitInfo[];
  /** Why changes could not be listed. */
  error?: string;
}

/** A work item as the list shows it: with whether its checkout still exists (a worktree is made by the first message). */
export type WorkItemListed = WorkItem & { checkoutExists: boolean };
