/**
 * Fixes in Review (docs/plans/review-fixes.md): what a check proposes to fix, read from the last `fixes` block
 * of its reply (F4), and the message that takes the fixes the person chose to a session, which they can edit
 * before it is sent as it is (F1).
 */
import type { Fix, WorkItem } from './work';

const BLOCK = /```fixes[^\n]*\n([\s\S]*?)\n```/g;
const MAX_FIXES = 50;
const MAX_TEXT = 8000;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const clipped = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

/**
 * The fixes in a check's reply: the last fenced `fixes` block, valid JSON only (null otherwise: none are
 * guessed). Entries without a problem are left out; texts are clipped; at most 50.
 */
export function parseFixes(reply: string): Omit<Fix, 'key'>[] | null {
  const blocks = [...reply.matchAll(BLOCK)];
  if (!blocks.length) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(blocks.at(-1)![1]);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const out: Omit<Fix, 'key'>[] = [];
  for (const x of raw.slice(0, MAX_FIXES)) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const problem = text(o.problem);
    if (!problem) continue;
    const fix = text(o.fix);
    const details = text(o.details);
    const severity = text(o.severity).slice(0, 20);
    const path = text(o.path).replace(/^\.?\//, '').slice(0, 4096);
    const line = Number.isInteger(o.line) && (o.line as number) > 0 ? (o.line as number) : undefined;
    out.push({
      problem: clipped(problem),
      ...(fix ? { fix: clipped(fix) } : {}),
      ...(details ? { details: clipped(details) } : {}),
      ...(severity ? { severity } : {}),
      ...(path ? { path } : {}),
      ...(path && line ? { line } : {}),
    });
  }
  return out;
}

/** The report without its block of fixes, for reading. */
export function withoutFixes(reply: string): string {
  return reply.replace(BLOCK, '').trim();
}

/** For work in the project's own folder: the folder may have moved on to other work since (K5). */
export function folderBranchNote(branch: string): string {
  return `This work is in the project's own folder (not a worktree), on its branch \`${branch}\`. Before you change any code, switch to it (\`git switch ${branch}\`) and stay on it. If the folder has uncommitted changes from other work, ask me what to do with them first: they would come along to the branch.`;
}

/** One thing the person chose to fix: a check's fix, or their own review note. `from`: "/run-specs", or "my review note". */
export interface ChosenFix {
  from: string;
  problem: string;
  fix?: string;
  severity?: string;
  path?: string;
  line?: number;
  /** The first line, for a note on several. */
  startLine?: number;
  /** On removed lines: the numbers are the base's. */
  old?: true;
  /** The lines as they were when the note was written. */
  quote?: string[];
  comment?: string;
}

const indent = (s: string) => s.trim().replace(/\n/g, '\n   ');

/** At most this many quoted lines go in the message; the session can read the rest. */
const QUOTED = 20;

/** A note's lines as a fenced block, one backtick longer than any run of them in the code. */
function quoted(c: ChosenFix): string {
  const shown = c.quote!.slice(0, QUOTED);
  const total = c.line !== undefined ? c.line - (c.startLine ?? c.line) + 1 : c.quote!.length;
  const fence = '`'.repeat(Math.max(3, ...shown.map((l) => Math.max(0, ...(l.match(/`+/g) ?? []).map((r) => r.length + 1)))));
  const more = total > shown.length ? `\n   … ${total - shown.length} more line${total - shown.length === 1 ? '' : 's'}` : '';
  return `   The lines when I wrote this:\n   ${fence}\n${shown.map((l) => `   ${l}`).join('\n')}\n   ${fence}${more}`;
}

/** The message the chosen fixes go to the session in, as the page first shows it; the person can edit it all. */
export function fixMessage({ item, notes, chosen }: { item: Pick<WorkItem, 'ticket' | 'checkout'>; notes: string; chosen: ChosenFix[] }): string {
  const list = chosen
    .map((c, i) => {
      const lines = c.line ? `:${c.startLine ? `${c.startLine}–` : ''}${c.line}${c.old ? ' (removed lines)' : ''}` : '';
      const where = c.path ? `${c.path}${lines}` : '';
      const head = [c.severity, where, `from ${c.from}`].filter(Boolean).join(' · ');
      return [`${i + 1}. ${head}`, `   ${indent(c.problem)}`, c.quote?.length ? quoted(c) : '', c.fix ? `   Fix: ${indent(c.fix)}` : '', c.comment?.trim() ? `   My comment: ${indent(c.comment)}` : ''].filter(Boolean).join('\n');
    })
    .join('\n\n');
  const branch = item.checkout.kind === 'main' && item.checkout.branch ? `\n\n${folderBranchNote(item.checkout.branch)}` : '';
  return `${notes.trim() ? `${notes.trim()}\n\n` : ''}Please fix these in this work${item.ticket ? ` (${item.ticket.identifier})` : ''}. I chose them in Review, from its checks and my own review; my comments are under each.${branch}

${list}

When you are done, say what you changed for each point, and what you verified and how.`;
}

// ------------------------------------------------------------------ what became of review comments (design-pass.md V7)

/** What a PR session says became of one review comment it was sent: fixed (in a commit), left as it is, or a question back. */
export interface CommentOutcome {
  /** The comment's link, as the list of comments in the message gave it. */
  comment: string;
  outcome: 'fixed' | 'not-changed' | 'question';
  commit?: string;
  note?: string;
}

const ADDRESSED = /```addressed[^\n]*\n([\s\S]*?)\n```/g;
const OUTCOMES = ['fixed', 'not-changed', 'question'] as const;

/** The last fenced `addressed` block of a reply, valid JSON only (null otherwise: nothing is guessed). Entries without a link or a known outcome are left out. */
export function parseAddressed(reply: string): CommentOutcome[] | null {
  const blocks = [...reply.matchAll(ADDRESSED)];
  if (!blocks.length) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(blocks.at(-1)![1]);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const out: CommentOutcome[] = [];
  for (const x of raw.slice(0, 200)) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const comment = text(o.comment).slice(0, 500);
    const outcome = OUTCOMES.find((k) => k === text(o.outcome));
    if (!comment || !outcome) continue;
    const commit = /^[0-9a-f]{7,40}$/i.test(text(o.commit)) ? text(o.commit).slice(0, 12) : '';
    const note = text(o.note);
    out.push({ comment, outcome, ...(commit ? { commit } : {}), ...(note ? { note: note.length > 600 ? `${note.slice(0, 600)}…` : note } : {}) });
  }
  return out;
}

/** The reply without its `addressed` block, for reading. */
export const withoutAddressed = (reply: string) => reply.replace(ADDRESSED, '').trim();

/** What to ask for at the end of a message that sends review comments to a session: one entry per comment, by its link. */
export const ADDRESSED_ASK = `- End your reply with a fenced \`addressed\` block, so I can see what became of each comment: a JSON list with one entry per comment above, \`{"comment": "<its link from the list>", "outcome": "fixed" | "not-changed" | "question", "commit": "<the short hash of the commit with the fix, when fixed>", "note": "<one sentence: what you changed, or why not, or what you need to know>"}\`.`;
