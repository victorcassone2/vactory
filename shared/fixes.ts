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
  comment?: string;
}

const indent = (s: string) => s.trim().replace(/\n/g, '\n   ');

/** The message the chosen fixes go to the session in, as the page first shows it; the person can edit it all. */
export function fixMessage({ item, notes, chosen }: { item: Pick<WorkItem, 'ticket' | 'checkout'>; notes: string; chosen: ChosenFix[] }): string {
  const list = chosen
    .map((c, i) => {
      const where = c.path ? `${c.path}${c.line ? `:${c.line}` : ''}` : '';
      const head = [c.severity, where, `from ${c.from}`].filter(Boolean).join(' · ');
      return [`${i + 1}. ${head}`, `   ${indent(c.problem)}`, c.fix ? `   Fix: ${indent(c.fix)}` : '', c.comment?.trim() ? `   My comment: ${indent(c.comment)}` : ''].filter(Boolean).join('\n');
    })
    .join('\n\n');
  const branch = item.checkout.kind === 'main' && item.checkout.branch ? `\n\n${folderBranchNote(item.checkout.branch)}` : '';
  return `${notes.trim() ? `${notes.trim()}\n\n` : ''}Please fix these in this work${item.ticket ? ` (${item.ticket.identifier})` : ''}. I chose them in Review, from its checks and my own review; my comments are under each.${branch}

${list}

When you are done, say what you changed for each point, and what you verified and how.`;
}
