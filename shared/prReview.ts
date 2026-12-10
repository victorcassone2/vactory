/**
 * Reviewing someone else's pull request (docs/plans/review-others-prs.md): a review of one commit, the
 * person's drafts of comments on its lines, the checks run on a checkout of it, and what was submitted.
 * Nothing others wrote is kept here (R9): the pull request and its comments stay on GitHub.
 */
import type { Check, CheckRun, CommitInfo, RangeFile } from './work';

export type Side = 'LEFT' | 'RIGHT';
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
export const EVENT_LABEL: Record<ReviewEvent, string> = { COMMENT: 'Comment', APPROVE: 'Approve', REQUEST_CHANGES: 'Request changes' };

/** GitHub's limit for one comment's text. */
export const MAX_COMMENT = 65_536;

/** Where a comment is: lines of one hunk (`line`, and `startLine` for several), or the whole file (no line). */
export interface CommentPlace {
  path: string;
  line?: number;
  side?: Side;
  startLine?: number;
  startSide?: Side;
}

export interface DraftComment extends CommentPlace {
  id: string;
  body: string;
  /** The check whose proposal it started from. */
  fromCheck?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewSubmission {
  at: string;
  event: ReviewEvent;
  commit: string;
  /** The review on GitHub. */
  url?: string;
  /** Comments on lines it carried; comments on whole files went into its text. */
  comments: number;
}

/** reviews/<project-id>.json: one per pull request until Done reviewing; then a new one may start. */
export interface PrReview {
  id: string;
  projectId: string;
  pr: { number: number; url: string; title: string; author: string; branch: string; base: string };
  /** The commit reviewed. */
  head: string;
  /** The merge-base of `head` with the base branch when the review started or was last updated: the diff is from here to `head`. */
  mergeBase: string;
  /** The review's worktree, made at the first check (R-D4). */
  checkout?: { name: string; path: string };
  /** No verdicts here (R-D11). */
  checks: Check[];
  drafts: DraftComment[];
  summary: string;
  /** Proposals the person made a draft of or dismissed, so they are not offered again; `key` names one by its place and text. */
  proposals: { checkId: string; key: string; outcome: 'drafted' | 'dismissed' | 'posted' }[];
  /** Single comments posted with Comment now (not part of a submitted review): the person's own text, where, and GitHub's link. */
  posted?: (CommentPlace & { at: string; commit: string; body: string; url?: string; fromCheck?: string })[];
  submitted: ReviewSubmission[];
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
}

/** GET /projects/:id/prs/:number/changes: the change at the review's commit (or the pull request's latest, before any review). */
export interface PrChanges {
  /** The commit shown, and where its diff starts. */
  head: string;
  mergeBase: string;
  base: string;
  files: RangeFile[];
  commits: CommitInfo[];
  /** GitHub's latest commit of the pull request, at the read this used. */
  latest: string;
  /** Commits after `head` up to `latest`; null when they cannot be counted (the branch was rewritten). */
  newer: number | null;
  /** What R-D8 warns about: files that configure Claude Code, and a first-time contributor. */
  warnings: string[];
  review: PrReview | null;
}

/** A proposal from a check, as the page shows it: where it is (R-D7) and what it says. */
export interface Proposal extends CommentPlace {
  /** The check's full explanation (e.g. Codex's), to read; `body` is the short comment to the author. */
  details?: string;
  /** Its place and text, hashed: what the person's choice about it is recorded by. */
  key: string;
  severity: string;
  body: string;
  /** Where it landed: on its lines, on its file (its line is not in the diff), or on the review (its file is not either). */
  on: 'line' | 'file' | 'review';
}

export interface PrCheckReport {
  checkId: string;
  /** Whether the last reply is the check's report: its turn ended normally and nothing of it still runs. */
  finished: boolean;
  run: CheckRun;
  /** What Claude reported, without the block of proposals. */
  excerpt?: string;
  /** Proposals not yet made a draft of or dismissed; null when the reply has no valid block. */
  proposals: Proposal[] | null;
}

// ---------------------------------------------------------------- one file's diff, as rows

export type DiffRow =
  | { kind: 'hunk'; text: string; hunk: number }
  | { kind: 'context'; oldLine: number; newLine: number; text: string; hunk: number }
  | { kind: 'add'; newLine: number; text: string; hunk: number }
  | { kind: 'del'; oldLine: number; text: string; hunk: number }
  /** "\ No newline at end of file", "Binary files … differ", a cut. */
  | { kind: 'note'; text: string; hunk: number };

/**
 * A unified diff of one file (git's, or GitHub's `patch`, which starts at the first hunk) as rows with old
 * and new line numbers. Header lines are left out; a diff cut short ends where it was cut.
 */
export function diffRows(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let hunk = -1;
  let oldLine = 0;
  let newLine = 0;
  let left = 0; // lines of the hunk still expected on each side
  let right = 0;
  for (const text of diff.split('\n')) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (h) {
      hunk++;
      oldLine = Number(h[1]);
      newLine = Number(h[3]);
      left = h[2] === undefined ? 1 : Number(h[2]);
      right = h[4] === undefined ? 1 : Number(h[4]);
      rows.push({ kind: 'hunk', text, hunk });
      continue;
    }
    if (hunk < 0) {
      if (/^Binary files .* differ$/.test(text)) rows.push({ kind: 'note', text, hunk: -1 });
      continue; // diff --git, index, ---, +++, renames, modes
    }
    if (text.startsWith('\\')) rows.push({ kind: 'note', text, hunk });
    else if (left <= 0 && right <= 0) continue; // after the last hunk's lines (a trailing newline)
    else if (text.startsWith('+')) rows.push({ kind: 'add', newLine: newLine++, text: text.slice(1), hunk }), right--;
    else if (text.startsWith('-')) rows.push({ kind: 'del', oldLine: oldLine++, text: text.slice(1), hunk }), left--;
    else rows.push({ kind: 'context', oldLine: oldLine++, newLine: newLine++, text: text.slice(1), hunk }), left--, right--;
  }
  return rows;
}

/**
 * Unchanged lines a diff leaves out, before each hunk and after the last: new-file lines `from`..`to`
 * (inclusive), and `delta` to get their old-file numbers (old = new − delta). `before` is the hunk they
 * come before, or the number of hunks for the end of the file, whose `to` is known only with `total`, the
 * file's length. Empty stretches are left out; so is the end of a diff cut short (`truncated`).
 */
export interface DiffGap {
  before: number;
  from: number;
  to?: number;
  delta: number;
}
export function diffGaps(rows: DiffRow[], total?: number, truncated = false): DiffGap[] {
  // A count of 0 means the start is the line before the (empty) range.
  const hunks = rows.flatMap((r) => {
    const h = r.kind === 'hunk' ? /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(r.text) : null;
    if (!h) return [];
    const [os, oc, ns, nc] = [Number(h[1]), h[2] === undefined ? 1 : Number(h[2]), Number(h[3]), h[4] === undefined ? 1 : Number(h[4])];
    const oFirst = oc ? os : os + 1;
    const nFirst = nc ? ns : ns + 1;
    return [{ oFirst, oEnd: oFirst + oc, nFirst, nEnd: nFirst + nc }];
  });
  if (!hunks.length) return [];
  const gaps: DiffGap[] = hunks.map((h, k) => ({ before: k, from: k ? hunks[k - 1].nEnd : 1, to: h.nFirst - 1, delta: h.nFirst - h.oFirst }));
  const last = hunks[hunks.length - 1];
  if (!truncated) gaps.push({ before: hunks.length, from: last.nEnd, ...(total === undefined ? {} : { to: total }), delta: last.nEnd - last.oEnd });
  return gaps.filter((g) => g.to === undefined || g.from <= g.to);
}

/** The row a line on a side is, or -1: RIGHT is the new file (added and unchanged lines), LEFT the old one (removed and unchanged lines). */
export function rowOf(rows: DiffRow[], line: number, side: Side): number {
  return rows.findIndex((r) => (side === 'RIGHT' ? (r.kind === 'add' || r.kind === 'context') && r.newLine === line : (r.kind === 'del' || r.kind === 'context') && r.oldLine === line));
}

/**
 * Whether GitHub can take a comment at this place in this diff: a line inside a hunk on its side, and for
 * several lines, a start before the end in the same hunk. A comment on the whole file needs only the file.
 */
export function placeInDiff(rows: DiffRow[], p: CommentPlace): boolean {
  if (p.line === undefined) return p.startLine === undefined;
  const end = rowOf(rows, p.line, p.side ?? 'RIGHT');
  if (end < 0) return false;
  if (p.startLine === undefined) return true;
  const start = rowOf(rows, p.startLine, p.startSide ?? p.side ?? 'RIGHT');
  return start >= 0 && start < end && rows[start].hunk === rows[end].hunk;
}

/** "src/a.ts:12", "src/a.ts:10–14 (old)", "src/a.ts". */
export function placeLabel(p: CommentPlace): string {
  if (p.line === undefined) return p.path;
  const lines = p.startLine !== undefined ? `${p.startLine}–${p.line}` : String(p.line);
  return `${p.path}:${lines}${p.side === 'LEFT' ? ' (old)' : ''}`;
}

// ---------------------------------------------------------------- what a check proposes (R-D7)

const MAX_PROPOSALS = 50;
const MAX_PROPOSAL_TEXT = 8000;

/** The report without its block of proposals, for reading. */
export function withoutProposals(text: string): string {
  return text.replace(/```review-comments[^\n]*\n[\s\S]*?\n```/g, '').trim();
}

/**
 * The proposals in a check's reply: the last fenced `review-comments` block, valid JSON only (null
 * otherwise). Each is placed where GitHub can take it in this diff (`rowsOf`: a changed file's rows,
 * undefined for a file the change does not have): on its lines, else on its file, else on the review.
 * Texts are clipped; at most 50.
 */
export function parseReviewComments(text: string, rowsOf: (path: string) => DiffRow[] | undefined): Omit<Proposal, 'key'>[] | null {
  const blocks = [...text.matchAll(/```review-comments[^\n]*\n([\s\S]*?)\n```/g)];
  if (!blocks.length) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(blocks.at(-1)![1]);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const int = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined);
  const side = (v: unknown): Side | undefined => (v === 'LEFT' || v === 'RIGHT' ? v : undefined);
  const out: Omit<Proposal, 'key'>[] = [];
  for (const x of raw.slice(0, MAX_PROPOSALS)) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const body = typeof o.text === 'string' ? o.text.trim() : typeof o.body === 'string' ? o.body.trim() : '';
    if (!body) continue;
    const clipped = body.length > MAX_PROPOSAL_TEXT ? `${body.slice(0, MAX_PROPOSAL_TEXT)}…` : body;
    const severity = typeof o.severity === 'string' ? o.severity.slice(0, 20) : '';
    const more = typeof o.details === 'string' && o.details.trim() ? o.details.trim() : '';
    const details = more ? { details: more.length > MAX_PROPOSAL_TEXT ? `${more.slice(0, MAX_PROPOSAL_TEXT)}…` : more } : {};
    const path = typeof o.path === 'string' ? o.path.replace(/^\.?\//, '') : '';
    const rows = path ? rowsOf(path) : undefined;
    if (!rows) {
      out.push({ path: '', severity, body: path ? `${path}: ${clipped}` : clipped, ...details, on: 'review' });
      continue;
    }
    const place: CommentPlace = { path, line: int(o.line), side: side(o.side) ?? 'RIGHT' };
    const start = int(o.start_line ?? o.startLine);
    if (start !== undefined && start !== place.line) Object.assign(place, { startLine: start, startSide: side(o.start_side ?? o.startSide) ?? place.side });
    if (place.line !== undefined && placeInDiff(rows, place)) out.push({ ...place, severity, body: clipped, ...details, on: 'line' });
    else if (place.line !== undefined && placeInDiff(rows, { path, line: place.line, side: place.side })) out.push({ path, line: place.line, side: place.side, severity, body: clipped, ...details, on: 'line' });
    else out.push({ path, severity, body: place.line !== undefined ? `(line ${place.line}) ${clipped}` : clipped, ...details, on: 'file' });
  }
  return out;
}

// ---------------------------------------------------------------- R-D8

/** Files that configure Claude Code in a checkout: its settings (with hooks), skills, agents and instructions, MCP servers, files copied into worktrees. */
export const CLAUDE_CONFIG = /(^|\/)(\.claude\/|CLAUDE(\.local)?\.md$)|^\.mcp\.json$|^\.worktreeinclude$/;

/** GitHub's word for an author who has not contributed to the repository before. */
export const FIRST_TIME = ['FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'NONE'];

/** Whether a check is about another commit than the review's now (R7). */
export const prCheckIsStale = (check: Pick<Check, 'code'>, review: Pick<PrReview, 'head'>) => check.code.head !== review.head;

/** Whether Open PRs lists it under Reviewing (R-D9): drafts, or checks since its last submission. */
export function isReviewing(r: PrReview): boolean {
  if (r.doneAt) return false;
  const last = r.submitted.at(-1)?.at ?? '';
  return r.drafts.length > 0 || r.checks.some((c) => c.startedAt > last);
}
