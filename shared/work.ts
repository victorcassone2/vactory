import type { ChangedFile } from './api';
import type { CommentOutcome } from './fixes';
import { htmlToText } from './htmlText';
import type { NoteLines } from './notes';
import { deriveStatus, pendingRequests, type Item, type SessionState } from './session';
import type { Tier, TierKind } from './skills';

/**
 * Work items: one piece of work in progress, from its first session to its pull request. A work item
 * is one checkout (a worktree, or the project's own folder on one branch) and the sessions that
 * worked or checked there. Its phase changes only by the person's action or by what GitHub reports.
 * Work is done when GitHub says its pull request is merged, or when the person closes it (B6).
 */

export type Phase = 'work' | 'review' | 'pr' | 'done';

/** The `pr` phase is PRs: the pull request is open and its review comments are watched (M-D1). */
export const PHASE_LABEL: Record<Phase, string> = { work: 'Work', review: 'Review', pr: 'PR', done: 'Done' };

/** Why a session belongs to the item. pr: a PR session, which addresses review comments on the pull request's branch. */
export type WorkSessionRole = 'work' | 'follow-up' | 'check' | 'improve' | 'pr';
export const ROLE_LABEL: Record<WorkSessionRole, string> = { work: 'Work', 'follow-up': 'Follow-up', pr: 'PR', check: 'Check', improve: 'Improve' };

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

/**
 * The description of a pull request Vactory creates: a link to the work's Linear ticket first, then the
 * person's text as it is. Text whose first line already links the ticket is left alone.
 */
export function withTicketLink(body: string, ticket: WorkTicket | undefined): string {
  if (!ticket) return body;
  if (body.trimStart().split('\n')[0].includes(ticket.url ?? ticket.identifier)) return body;
  const link = `Linear: ${ticket.url ? `[${ticket.identifier}](${ticket.url})` : ticket.identifier}`;
  return body.trim() ? `${link}\n\n${body}` : link;
}

export interface WorkSession {
  sessionId: string;
  role: WorkSessionRole;
  skill?: string;
  checkId?: string;
  /** Start Review added it to the work: it was started elsewhere (New session, a terminal), not from the work's ticket. */
  joined?: true;
  /** Started on Monitor's page (Start work on an issue), where its role alone would not say so. */
  startedIn?: 'monitor';
  createdAt: string;
}

export interface Check {
  id: string;
  skill: string;
  sessionId: string;
  startedAt: string;
  /** The code the check saw when it started: HEAD, and a fingerprint of uncommitted changes and untracked files. */
  code: { head: string; tree: string };
  /** Which of its fixes the person sent to which session, and when (F5). */
  sent?: { key: string; sessionId: string; at: string }[];
  /** Fixes the person marked resolved (dealt with, or not worth doing), by key: they leave the list until reopened. */
  resolved?: { key: string; at: string }[];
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
  /** The person's note on lines of `file` (Review › Changes): where, and the lines as they were when written. */
  lines?: NoteLines;
  status: FindingStatus;
  /** The Improve observation created from it. */
  observationId?: string;
  /** A check's fix, recorded to make a ticket of it or improve the system from it: its key in the check's report. */
  fixKey?: string;
  /** When the person sent it to a session to fix, and which (F5). */
  sent?: { sessionId: string; at: string }[];
}

/** Someone on GitHub who can be asked to review. */
export interface Person {
  login: string;
  name?: string;
  /** On how many of the person's last 50 pull requests in the repository they were asked to review, or did. Absent: none, or GitHub did not say. */
  times?: number;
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
  /** The commit GitHub says the merge made on the base branch (absent before 2026-12-10, until it is read again). */
  mergeCommit?: string;
  /** When Vactory last read the pull request from GitHub. */
  readAt?: string;
}

export interface PhaseChange {
  phase: Phase;
  at: string;
  by: 'you' | 'github';
  note?: string;
  /** Moved to wait for someone's confirmation, not to be reviewed (phase review). */
  waiting?: true;
}

/** The status the person chose for the ticket when they merged, until Linear's own automation has run and it holds (B5). */
export interface TicketMove {
  to: { id: string; name: string };
  /** The ticket's status just before the merge. */
  from: { id: string; name: string };
  at: string;
  /** Absent while pending. already: the ticket had the chosen status without Vactory writing it. */
  result?: 'moved' | 'already' | 'failed';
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
  /** Only in phase review: what the work waits for, instead of being reviewed. Every move clears it (B8). */
  waiting?: { since: string; on: string };
  ticketMove?: TicketMove;
  history: PhaseChange[];
  sessions: WorkSession[];
  checks: Check[];
  findings: Finding[];
  pr?: PullRequestInfo;
  prComments?: PrCommentsRecord;
  /** What Vactory asked PR sessions to do for the pull request, oldest first (design-pass.md V10). */
  prRuns?: PrRun[];
  /** A skill, command, agent, plugin or MCP server moving to or from Project (docs/plans/skill-tiers.md §6.3). */
  skillChange?: SkillChange;
}

/** What a skill change's branch does, and what is left to do on this Mac once it is merged or abandoned. */
export interface SkillChange {
  /** The item's id on the Skills board when the change started. */
  itemId: string;
  kind: TierKind;
  name: string;
  from: Tier;
  to: Tier;
  /** A skill's, command's or agent's place in the project (".claude/skills/x"). */
  rel?: string;
  /** Personal → Project: whether the Personal copy stays when it is merged (T-D5). */
  keepPersonal?: boolean;
  /** When every step after the merge (or after it was abandoned) has run. */
  settledAt?: string;
}

/**
 * One request Vactory sent a PR session (V10): what it was for (address comments, bring the base branch in, or
 * say what became of comments), which comments went with it (ids), and the first line of the person's note.
 */
export interface PrRun {
  sessionId: string;
  at: string;
  kind: 'address' | 'merge-base' | 'report';
  comments: string[];
  note?: string;
}

/** What PRs keeps about a pull request's comments: when the person last looked, and which comments went where (M1). */
export interface PrCommentsRecord {
  /** When the person last opened this pull request in PRs: later comments are new. */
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

/**
 * What became of the comments sent to PR sessions (GET …/pr/addressed, design-pass.md V7): each session's
 * state now, and by comment link, the latest outcome a session reported (Reported by Claude).
 */
export interface AddressedReport {
  sessions: { sessionId: string; run: CheckRun }[];
  outcomes: Record<string, CommentOutcome & { sessionId: string }>;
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
  /** `commit`: the commit the review was about. */
  review?: { state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'; commit?: string };
  /**
   * The thread's first comment is the entry's own author and body; the rest are replies. `line` (and
   * `startLine` for several) are on the pull request's latest diff, on `side` (and `startSide`).
   */
  thread?: { path: string; line?: number; originalLine?: number; side?: 'LEFT' | 'RIGHT'; startLine?: number; startSide?: 'LEFT' | 'RIGHT'; resolved: boolean; outdated: boolean; replies: PrCommentReply[] };
}

/** GET /projects/:id/work/:item/pr/activity: the pull request's comments as GitHub returned them at `readAt`. */
export interface PrActivity {
  /** `branch` is the head branch, `base` the one it would merge into. */
  pr: {
    number: number;
    url: string;
    title: string;
    author: string;
    branch: string;
    base: string;
    state: 'open' | 'merged' | 'closed';
    isDraft: boolean;
    reviewDecision?: string;
    reviewers?: PrReviewers;
    /** GitHub's word for the author's standing in the repository, e.g. FIRST_TIME_CONTRIBUTOR. */
    authorAssociation?: string;
    /** The person has a review of their own pending on GitHub (started on the website, not submitted). */
    pendingReview?: true;
    /** Once merged: the commit the merge made on the base branch. */
    mergeCommit?: string;
  };
  merge: PrMerge;
  /** Oldest first. */
  comments: PrComment[];
  /** GitHub had more than the first 100 of some kind. */
  truncated: boolean;
  /** Commits a push would add to the pull request: on the branch here, not on origin's branch or its base; null when origin has no such branch. */
  unpushed: number | null;
  /** The branch here already contains origin's base (as last fetched): conflicts GitHub reports on the pushed branch are resolved here, and a push resolves them there. Null when unknown. */
  baseMerged: boolean | null;
  readAt: string;
}

/** GET /projects/:id/prs/:number: a pull request read for itself, not for a piece of work (nothing is counted in a checkout). */
export type PrRead = Omit<PrActivity, 'unpushed' | 'baseMerged'>;

/** An open pull request in the project's repository, as `gh pr list` returned it (Observed). Never stored. */
export interface OpenPr {
  number: number;
  url: string;
  title: string;
  author: string;
  /** The person's own, by their GitHub login. */
  you: boolean;
  isDraft: boolean;
  branch: string;
  base: string;
  createdAt: string;
  reviewDecision?: string;
  reviewers?: PrReviewers;
}

/** GET /projects/:id/prs: the open pull requests, the most recently opened first. */
export interface OpenPrList {
  prs: OpenPr[];
  /** GitHub has more than these. */
  more: boolean;
  readAt: string;
}

export type MergeMethod = 'merge' | 'squash' | 'rebase';

/** One check on the pull request's latest commit, its latest run. other: cancelled, skipped or neutral, neither passed nor failed. */
export interface PrCheck {
  name: string;
  state: 'passed' | 'failed' | 'running' | 'other';
  /** GitHub's own word for it, e.g. "cancelled". */
  said: string;
  url?: string;
}

/** What GitHub says about merging the pull request. Branch rules and mergeability are GitHub's; checks are judged one by one. */
export interface PrMerge {
  /** The commit a merge would merge. */
  head: string;
  mergeable: 'yes' | 'conflicts' | 'unknown';
  /** GitHub's mergeStateStatus, e.g. CLEAN, BLOCKED, BEHIND. */
  state: string;
  checks: PrCheck[];
  /** GitHub has more checks than the first 100. */
  checksTruncated: boolean;
  /** The methods the repository allows; the person's default first. */
  methods: MergeMethod[];
}

/**
 * Who the review is with, as GitHub has it: those asked to review who have not since (a team by its name),
 * and each reviewer's latest approval or request for changes.
 */
export interface PrReviewers {
  requested: string[];
  approved: string[];
  changes: string[];
}

/** "alice", "alice and bob", "alice, bob and 2 more". */
function names(list: string[]): string {
  if (list.length <= 2) return list.join(' and ');
  return `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`;
}

/**
 * Where the review stands, to read at a glance: approved (by whom), changes requested (by whom), or what it
 * waits on. GitHub's decision says whether the base branch's rules are met; the reviewers say who. null:
 * nothing to say (no review required, nobody asked, no decision).
 */
export function reviewStatus(pr: { isDraft?: boolean; reviewDecision?: string; reviewers?: PrReviewers }): { label: string; tone: '' | 'green' | 'red' | 'amber'; title: string } | null {
  const r = pr.reviewers ?? { requested: [], approved: [], changes: [] };
  const d = pr.reviewDecision ?? '';
  const asked = r.requested.length ? `Asked to review: ${r.requested.join(', ')}.` : 'Nobody is asked to review it.';
  const approvals = r.approved.length ? ` Approved by ${r.approved.join(', ')}.` : '';
  if (r.changes.length) return { label: `Changes requested by ${names(r.changes)}`, tone: 'red', title: `${r.changes.join(', ')} asked for changes.${approvals} ${asked}` };
  if (d === 'CHANGES_REQUESTED') return { label: 'Changes requested', tone: 'red', title: 'A reviewer asked for changes.' };
  if (d === 'APPROVED') return { label: r.approved.length ? `Approved by ${names(r.approved)}` : 'Approved', tone: 'green', title: `The approvals the base branch requires are there.${approvals}` };
  const rules = d === 'REVIEW_REQUIRED';
  if (r.requested.length) return { label: `${r.approved.length && rules ? 'Approved, still waiting on' : 'Waiting on'} ${names(r.requested)}`, tone: 'amber', title: `${asked}${approvals}${rules ? ' The base branch requires an approval to merge.' : ''}` };
  if (rules) return r.approved.length ? { label: 'Needs another approval', tone: 'amber', title: `${approvals.trim()} The base branch’s rules require more, and nobody else is asked.` } : { label: 'Needs a reviewer', tone: 'amber', title: 'The base branch requires an approval, and nobody is asked to review it.' };
  if (r.approved.length) return { label: `Approved by ${names(r.approved)}`, tone: 'green', title: `No approval is required.${approvals}` };
  return null;
}

/** Reviewers whose latest decision asks for changes. GitHub's reviewDecision is empty where no review is required, so reviews are read one by one. */
export function changesRequestedBy(comments: PrComment[]): string[] {
  const latest = new Map<string, string>();
  for (const c of comments) if (c.review && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(c.review.state)) latest.set(c.author, c.review.state); // oldest first
  return [...latest].filter(([, s]) => s === 'CHANGES_REQUESTED').map(([a]) => a);
}

export interface MergeGate {
  /** Why it cannot be merged now; null when it can. */
  blocked: { code: string; error: string } | null;
  /** What the person should confirm first: GitHub itself may not stop any of it. */
  problems: string[];
}

/** Whether a pull request can be merged, and what to confirm first (B-D9). The page and the server use the same rule. */
export function mergeGate(a: Pick<PrActivity, 'pr' | 'merge' | 'comments' | 'unpushed'> & Partial<Pick<PrActivity, 'baseMerged'>>, local: { uncommitted: number; working: number }): MergeGate {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const problems: string[] = [];
  const names = (state: PrCheck['state']) => a.merge.checks.filter((c) => c.state === state).map((c) => c.name);
  if (names('failed').length) problems.push(`Failed: ${names('failed').join(', ')}.`);
  if (names('running').length) problems.push(`Still running: ${names('running').join(', ')}.`);
  if (a.merge.checksTruncated) problems.push('GitHub has more checks than Vactory read.');
  const asked = changesRequestedBy(a.comments);
  if (asked.length) problems.push(`Changes requested by ${asked.join(', ')}.`);
  // Unresolved review threads are not a reason to hold Merge (design-pass.md V8): the person decides what to answer.
  if (a.unpushed === null) problems.push('Vactory cannot tell whether every commit here is on GitHub.');
  if (local.uncommitted) problems.push(`${n(local.uncommitted, 'uncommitted file')} here will not be in the merge.`);
  if (local.working) problems.push(`${n(local.working, 'session')} of this work ${local.working === 1 ? 'is' : 'are'} still running.`);
  const blocked = (code: string, error: string): MergeGate => ({ blocked: { code, error }, problems });
  if (a.pr.state !== 'open') return blocked('phase', `The pull request is ${a.pr.state}.`);
  if (a.pr.isDraft) return blocked('draft', 'It is a draft. Mark it ready for review first.');
  // GitHub judges the pushed branch: when the base is already merged in here, the push is what is left to do.
  if ((a.merge.mergeable === 'conflicts' || a.merge.state === 'DIRTY') && !(a.unpushed && a.baseMerged)) return blocked('conflicts', 'It has conflicts with its base branch. Ask the PR session to merge the base into this branch and resolve them.');
  if (a.unpushed) return blocked('unpushed', `${n(a.unpushed, 'commit')} here ${a.unpushed === 1 ? 'is' : 'are'} not on GitHub. Push first.`);
  if (a.merge.state === 'BLOCKED') return blocked('rules', 'The base branch’s rules on GitHub do not allow it yet (a required review or check).');
  if (a.merge.state === 'BEHIND') return blocked('behind', 'The base branch’s rules require this branch to be up to date. Ask the PR session to merge the base into it.');
  if (a.merge.mergeable === 'unknown') return blocked('unknown', 'GitHub is still working out whether it can be merged. Try again in a moment.');
  if (!a.merge.head || !a.merge.methods.length) return blocked('unknown', 'GitHub did not say how this can be merged.');
  return { blocked: null, problems };
}

/**
 * An entry with nothing to read: a review with no text and no decision (GitHub makes one for each reply on a
 * line) or a comment that is only hidden markup, such as a bot's marker. An approval says something without text.
 */
export function saysNothing(c: Pick<PrComment, 'kind' | 'body' | 'review'>): boolean {
  if (c.kind === 'thread' || (c.review && c.review.state !== 'COMMENTED' && c.review.state !== 'PENDING')) return false;
  return !htmlToText(c.body).trim();
}

/** What a bot posts about the whole pull request rather than in answer to something: walkthroughs, review summaries, a copy of the ticket. Its own decision is not one. */
export const isBotSummary = (c: Pick<PrComment, 'kind' | 'bot' | 'review'>) => c.bot && c.kind !== 'thread' && (!c.review || c.review.state === 'COMMENTED');

/** When a discussion last had a message: its own, or its latest reply. */
export const lastActivity = (c: Pick<PrComment, 'createdAt' | 'thread'>): number => Math.max(...[c, ...(c.thread?.replies ?? [])].map((m) => Date.parse(m.createdAt) || 0));

/**
 * How a pull request's page lists discussions: the one with the latest message first (a new reply brings
 * its discussion up). Messages inside a discussion keep their order, and what is sent to Claude keeps
 * GitHub's (oldest first).
 */
export const newestFirst = <T extends Pick<PrComment, 'createdAt' | 'thread'>>(list: T[]): T[] => [...list].sort((a, b) => lastActivity(b) - lastActivity(a));

/** New since the person last looked (`seenAt`; never looked: everything is new): written, or replied to, by someone else since then. */
export function isNewComment(c: PrComment, seenAt: string | undefined): boolean {
  const others = [c, ...(c.thread?.replies ?? [])].filter((x) => !x.you);
  return others.length > 0 && (!seenAt || others.some((x) => Date.parse(x.createdAt) > Date.parse(seenAt)));
}

/** Whether Commit can take the file: not with conflicts (git would commit their markers), nor another repository inside this one. */
export const canCommit = (f: Pick<ChangedFile, 'path' | 'status'>) => f.status !== 'conflicted' && !f.path.endsWith('/');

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

/** Done because the person closed it, not because of what GitHub said: only this work can be reopened. */
export function closedByYou(item: Pick<WorkItem, 'phase' | 'history'>): boolean {
  return item.phase === 'done' && item.history.at(-1)?.by === 'you';
}

/**
 * Whether Review has the work: only once the person moved it there. Work still in Work, or closed
 * straight from it, was not promoted (or was sent back): it is found in its session.
 */
export function inReview(item: Pick<WorkItem, 'phase' | 'history'>): boolean {
  if (item.phase === 'work') return false;
  return !(closedByYou(item) && item.history.at(-2)?.phase === 'work');
}

/** Done because its pull request was merged, not closed by the person. */
export const isMerged = (item: Pick<WorkItem, 'phase' | 'pr'>) => item.phase === 'done' && item.pr?.state === 'merged';

const WORKING: WorkSessionRole[] = ['work', 'follow-up', 'pr'];

/**
 * The session doing the work now, where a note or a commit request goes: the latest work, follow-up or
 * PR session. `roles`: only those, e.g. ['work', 'follow-up'] for the work as it was done before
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
  /** The session's last reply without its fixes block, shortened. */
  excerpt?: string;
  /** Whether the last reply is the check's report: its turn ended normally and nothing of it still runs. */
  finished: boolean;
  run: CheckRun;
  /** What it proposes to fix, from its finished reply's last `fixes` block (F4); null: the reply has no valid one. */
  fixes?: Fix[] | null;
}

/** A fix a check proposes (Reported by Claude). `key` names it across reads of the same reply. */
export interface Fix {
  key: string;
  problem: string;
  fix?: string;
  details?: string;
  severity?: string;
  path?: string;
  line?: number;
}

/**
 * How a check came out (design-pass.md V1, D1): its verdict follows from its fixes, and is never set or
 * stored. `fixes`: once it finished, how many of its report's fixes are still open (not resolved), of how
 * many; null when its reply has no fix list; absent while it has not finished. `verdict`: issues while a
 * fix is open, passed once a fix list has none open, otherwise null. `stale`: it checked older code (I5).
 */
export interface CheckOutcome {
  checkId: string;
  skill: string;
  /** Its session's state, once its report was read. */
  state?: CheckRun['state'];
  fixes?: { open: number; total: number } | null;
  verdict: 'passed' | 'issues' | null;
  stale: boolean;
}

export function checkOutcome(check: Pick<Check, 'id' | 'skill' | 'resolved'>, report: Pick<CheckReport, 'finished' | 'run' | 'fixes'> | undefined, stale: boolean): CheckOutcome {
  const resolved = new Set((check.resolved ?? []).map((r) => r.key));
  const fixes = report?.finished ? (report.fixes ? { open: report.fixes.filter((f) => !resolved.has(f.key)).length, total: report.fixes.length } : null) : undefined;
  return { checkId: check.id, skill: check.skill, ...(report ? { state: report.run.state } : {}), ...(fixes !== undefined ? { fixes } : {}), verdict: fixes ? (fixes.open ? 'issues' : 'passed') : null, stale };
}

/**
 * The newest run of each skill, newest first. A check run again replaces its earlier runs in every count and
 * next step; the earlier ones stay listed, folded, as history.
 */
export function latestChecks<T extends Pick<Check, 'skill' | 'startedAt'>>(checks: T[]): T[] {
  const newest = [...checks].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return newest.filter((c, n) => newest.findIndex((x) => x.skill === c.skill) === n);
}

/** What Review's list needs of one item (GET /projects/:id/review/status): its checkout's counts, and how each check came out. */
export interface ReviewStatus {
  itemId: string;
  /** Uncommitted and untracked files; absent when git could not be read. */
  uncommitted?: number;
  /** Commits its branch has that the base does not. */
  ahead?: number;
  checks: CheckOutcome[];
  error?: string;
}

export interface NextStep {
  label: string;
  tone: '' | 'blue' | 'amber' | 'green' | 'red';
  /** It is under way: drawn with a spinner. */
  busy?: true;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const AT_WORK: CheckRun['state'][] = ['running', 'background'];

/**
 * The one thing work in Review needs next, in the order it should be done: commit, let checks finish or
 * answer them, run them again when the code changed since, decide on the fixes and notes still open, look at
 * a report with no fix list, run a first check; else it is ready for its pull request. null until read.
 */
export function reviewNextStep(item: Pick<WorkItem, 'checks' | 'findings' | 'waiting'>, status: ReviewStatus | undefined): NextStep | null {
  if (item.waiting) return { label: `Waiting: ${item.waiting.on}`, tone: '' };
  if (!status) return null;
  if (status.uncommitted) return { label: `Commit ${plural(status.uncommitted, 'file')}`, tone: 'blue' };
  const outcomes = status.checks;
  const asking = outcomes.filter((c) => c.state === 'waiting').length;
  if (asking) return { label: asking === 1 ? 'A check asks you something' : `${asking} checks ask you something`, tone: 'amber' };
  const working = outcomes.filter((c) => c.state && AT_WORK.includes(c.state)).length;
  if (working) return { label: `Checks running, ${working} of ${outcomes.length}`, tone: '', busy: true };
  if (outcomes.some((c) => c.stale)) return { label: 'Run the checks again', tone: 'amber' };
  const open = outcomes.reduce((n, c) => n + (c.fixes?.open ?? 0), 0) + item.findings.filter((f) => !f.fixKey && f.status === 'open').length;
  if (open) return { label: `Decide on ${plural(open, 'fix', 'fixes')}`, tone: 'amber' };
  const stopped = outcomes.filter((c) => c.state === 'interrupted' || c.state === 'error').length;
  if (stopped) return { label: stopped === 1 ? 'A check stopped before it finished' : `${stopped} checks stopped before they finished`, tone: 'amber' };
  const unlisted = outcomes.filter((c) => c.fixes === null).length;
  if (unlisted) return { label: unlisted === 1 ? 'Read a report with no fix list' : `Read ${unlisted} reports with no fix list`, tone: '' };
  if (!item.checks.length) return { label: 'Run a check', tone: 'blue' };
  if (status.ahead === 0) return { label: 'Nothing committed yet', tone: '' };
  return { label: 'Ready for a pull request', tone: 'green' };
}

/**
 * The one thing an open pull request of the person's work needs next, as PRs lists it: what to do about
 * comments, the code and the checks first, then whom it waits on, then Merge. `local`: uncommitted files and
 * running sessions, when known.
 */
export function prNextStep(a: Pick<PrActivity, 'pr' | 'merge' | 'comments' | 'unpushed'>, local: { uncommitted: number; working: number; sent?: string[] } = { uncommitted: 0, working: 0 }): NextStep {
  if (a.pr.state !== 'open') return { label: a.pr.state === 'merged' ? 'Merged' : 'Closed', tone: '' };
  // Comments already sent to Claude wait on its session, not on the person (V7); unresolved ones never hold Merge (V8).
  const threads = a.comments.filter((c) => c.thread && !c.thread.resolved && !local.sent?.includes(c.id)).length;
  if (threads) return { label: `Address ${plural(threads, 'comment')}`, tone: 'blue' };
  const asked = changesRequestedBy(a.comments);
  if (asked.length) return { label: `${asked.join(', ')} asked for changes`, tone: 'amber' };
  if (local.uncommitted) return { label: `Commit ${plural(local.uncommitted, 'file')}`, tone: 'blue' };
  if (a.unpushed) return { label: `Push ${plural(a.unpushed, 'commit')}`, tone: 'blue' };
  const failed = a.merge.checks.filter((c) => c.state === 'failed').length;
  if (failed) return { label: `Fix ${plural(failed, 'failing check')}`, tone: 'red' };
  if (a.merge.mergeable === 'conflicts' || a.merge.state === 'DIRTY') return { label: `Resolve conflicts with ${a.pr.base}`, tone: 'amber' };
  if (a.merge.state === 'BEHIND') return { label: `Update from ${a.pr.base}`, tone: 'amber' };
  if (a.merge.checks.some((c) => c.state === 'running')) return { label: 'CI running', tone: '', busy: true };
  if (local.working) return { label: 'A session is working on it', tone: '', busy: true };
  if (a.pr.isDraft) return { label: 'Mark ready for review', tone: 'blue' };
  const review = reviewStatus(a.pr);
  if (review && review.tone !== 'green' && a.merge.state === 'BLOCKED') return { label: review.label, tone: '' };
  const gate = mergeGate(a, local);
  if (!gate.blocked) return { label: `Merge into ${a.pr.base}`, tone: 'green' };
  return { label: review && review.tone !== 'green' ? review.label : gate.blocked.error.replace(/\..*$/, ''), tone: '' };
}

/**
 * Where a check's session stands (Observed), so a check screen can tell a check at work from one that
 * finished, waits for the person, or stopped before it finished.
 */
export interface CheckRun {
  state: 'running' | 'waiting' | 'background' | 'finished' | 'interrupted' | 'error';
  /** When it last did something: its last output while Claude Code runs, else its last entry (ISO). */
  at?: string;
  /** The tool call it is on (running), or asks permission for (waiting); only the input's short text fields. */
  step?: { name: string; input: Record<string, string> };
  /** Claude is thinking (running). */
  thinking?: boolean;
  /** How many tasks it runs in the background. */
  background?: number;
  /** The error it ended with. */
  error?: string;
}

/**
 * A check's run, from its session: `outputAt`, when Claude Code last wrote anything of its work. A turn
 * Vactory saw end says how it ended; one it did not see end (the process exited, or the session was read
 * from its transcript) is judged by what the conversation ends with: only a reply that ended its turn is a
 * finished check.
 */
export function checkRunOf(s: SessionState, outputAt = 0): CheckRun {
  const latest = s.items.reduce((m, i) => Math.max(m, Date.parse((i.kind === 'tool' && i.endedAt) || i.ts) || 0), Math.max(outputAt, Date.parse(s.lastTurn?.ts ?? '') || 0));
  const at = latest ? { at: new Date(latest).toISOString() } : {};
  const status = deriveStatus(s);
  const pending = pendingRequests(s)[0];
  if (pending) return { state: 'waiting', ...at, step: pending.kind === 'permission' ? { name: pending.toolName, input: brief(pending.input) } : { name: 'AskUserQuestion', input: {} } };
  if (status === 'running' || status === 'starting') {
    const tool = [...s.items].reverse().find((i): i is Extract<Item, { kind: 'tool' }> => i.kind === 'tool' && !i.parentToolUseId && i.status === 'running');
    return { state: 'running', ...at, ...(tool ? { step: { name: tool.name, input: brief(tool.input) } } : {}), ...(s.thinking ? { thinking: true } : {}) };
  }
  if (s.background.length) return { state: 'background', ...at, background: s.background.length };
  const n = s.items.findLastIndex((i) => i.kind === 'user' || i.kind === 'text' || (i.kind === 'tool' && !i.parentToolUseId));
  const tail = s.items[n];
  // The turn Vactory saw end is the last one: nothing of the conversation came after it.
  if (s.lastTurn && (!tail || tail.ts <= s.lastTurn.ts)) {
    if (s.lastTurn.interrupted) return { state: 'interrupted', ...at };
    if (s.lastTurn.isError) return { state: 'error', ...at, error: s.lastTurn.text || `Claude Code ended the turn with ${s.lastTurn.subtype}.` };
    return { state: 'finished', ...at };
  }
  const failed = s.items.slice(n + 1).findLast((i) => i.kind === 'notice' && i.level === 'error');
  if (failed?.kind === 'notice') return { state: 'error', ...at, error: failed.text };
  // Claude Code ran here (only a message starts it) and its turn did not end: the process stopped it.
  if (s.process.state !== 'none') return { state: 'interrupted', ...at };
  return { state: tail?.kind === 'text' && tail.endsTurn !== false ? 'finished' : 'interrupted', ...at };
}

/** A tool input's short text fields, enough to say what the call does. */
function brief(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input && typeof input === 'object' ? input : {})) if (typeof v === 'string') out[k] = v.length > 300 ? `${v.slice(0, 300)}…` : v;
  return out;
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
  /** Committed since the merge-base. */
  files: RangeFile[];
  /** What the change is now: committed and not, untracked files too, when the checkout is the work's own; else the committed files. Notes go on these. */
  all: RangeFile[];
  commits: CommitInfo[];
  /** Why changes could not be listed. */
  error?: string;
}

/** A work item as the list shows it: with whether its checkout still exists (a worktree is made by the first message). */
export type WorkItemListed = WorkItem & { checkoutExists: boolean };
