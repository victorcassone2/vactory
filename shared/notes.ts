/**
 * The person's own review notes on a work's code (docs/plans/your-review.md): where a note is, the lines it
 * quotes, and whether those lines are still there. Used by the server (which reads the quote) and the page
 * (which shows a note under its line only while the quote still holds).
 */
import type { DiffRow, Side } from './prReview';

/** At most this many lines of a note's range are kept as its quote, each cut at MAX_QUOTE_CHARS. */
export const MAX_QUOTE_LINES = 50;
export const MAX_QUOTE_CHARS = 500;
/** The longest range a note can be on. */
export const MAX_RANGE = 1000;

/** Where a note is in its file, and the lines it was written on (read by the server, never sent by the page). */
export interface NoteLines {
  side: Side;
  line: number;
  startLine?: number;
  quote: string[];
}

/** A file's text as lines, as git's own reading of a file has them (fileAt): the last newline ends a line. */
export function fileLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Lines `start`..`end` (1-based, inclusive) as a note's quote: at most MAX_QUOTE_LINES, each cut. */
export function quoteOf(lines: string[], start: number, end: number): string[] {
  return lines.slice(start - 1, Math.min(end, start - 1 + MAX_QUOTE_LINES)).map((l) => l.slice(0, MAX_QUOTE_CHARS));
}

/**
 * Whether a note's lines are still what it quotes: `textAt(side, n)` is line n on that side now, undefined
 * when it is not known here (not loaded, or not in the diff shown). One quoted line that differs: changed.
 */
export function anchorState(lines: NoteLines, textAt: (side: Side, n: number) => string | undefined): 'holds' | 'changed' | 'unknown' {
  const start = lines.startLine ?? lines.line;
  let unknown = false;
  for (let i = 0; i < lines.quote.length; i++) {
    const now = textAt(lines.side, start + i);
    if (now === undefined) unknown = true;
    else if (now.slice(0, MAX_QUOTE_CHARS) !== lines.quote[i]) return 'changed';
  }
  return unknown ? 'unknown' : 'holds';
}

/**
 * The lines a drag over diff rows `from`..`to` (one hunk) picks for a note: the new file's lines it covers,
 * first to last; the old file's only when it covers removed lines alone. Null when it covers no line.
 */
export function notePlace(rows: DiffRow[], from: number, to: number): { side: Side; line: number; startLine?: number } | null {
  const picked = rows.slice(Math.min(from, to), Math.max(from, to) + 1);
  const newLines = picked.flatMap((r) => (r.kind === 'add' || r.kind === 'context' ? [r.newLine] : []));
  const oldLines = picked.flatMap((r) => (r.kind === 'del' ? [r.oldLine] : []));
  const [side, lines]: [Side, number[]] = newLines.length ? ['RIGHT', newLines] : ['LEFT', oldLines];
  if (!lines.length) return null;
  const [first, last] = [Math.min(...lines), Math.max(...lines)];
  return first === last ? { side, line: last } : { side, line: last, startLine: first };
}

/** The text of the lines a place covers in a diff's rows, in order; undefined when the rows do not have them all. */
export function rowsText(rows: DiffRow[], side: Side, start: number, end: number): string[] | undefined {
  const at = new Map<number, string>();
  for (const r of rows) {
    if (side === 'RIGHT' && (r.kind === 'add' || r.kind === 'context')) at.set(r.newLine, r.text);
    if (side === 'LEFT' && (r.kind === 'del' || r.kind === 'context')) at.set(r.oldLine, r.text);
  }
  const out: string[] = [];
  for (let n = start; n <= end; n++) {
    const t = at.get(n);
    if (t === undefined) return undefined;
    out.push(t);
  }
  return out;
}
