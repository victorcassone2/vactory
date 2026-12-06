import type { ChangedFile } from './api';

/**
 * Work items: one piece of work in progress, from its first session to its pull request. A work item
 * is one checkout (a worktree, or the project's own folder on one branch) and the sessions that
 * worked or checked there. Its phase changes only by the person's action or by what GitHub reports.
 */

export type Phase = 'work' | 'review' | 'pr' | 'done';

export const PHASE_LABEL: Record<Phase, string> = { work: 'Work', review: 'Review', pr: 'Pull request', done: 'Done' };

/** Why a session belongs to the item. */
export type WorkSessionRole = 'work' | 'follow-up' | 'check' | 'improve';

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

/** The session doing the work: the latest work or follow-up session (where a note or a commit request goes). */
export function workSessionOf(item: Pick<WorkItem, 'sessions'>): WorkSession | undefined {
  return [...item.sessions].reverse().find((s) => s.role === 'work' || s.role === 'follow-up');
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
