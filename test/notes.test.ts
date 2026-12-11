/**
 * Your notes on the code (docs/plans/your-review.md): what a note quotes, and N2 — a note shows on its line
 * only while every line it quotes is still there.
 */
import { describe, expect, it } from 'vitest';
import { anchorState, fileLines, MAX_QUOTE_CHARS, notePlace, quoteOf, rowsText, type NoteLines } from '../shared/notes';
import { diffRows } from '../shared/prReview';

describe('quoteOf and fileLines', () => {
  it('reads lines as git does, and keeps at most 50 lines of 500 characters', () => {
    expect(fileLines('a\nb\n')).toEqual(['a', 'b']);
    expect(fileLines('a\nb')).toEqual(['a', 'b']);
    const lines = Array.from({ length: 80 }, (_, i) => (i === 1 ? 'x'.repeat(900) : `l${i + 1}`));
    const q = quoteOf(lines, 2, 80);
    expect(q).toHaveLength(50);
    expect(q[0]).toHaveLength(MAX_QUOTE_CHARS);
    expect(q[1]).toBe('l3');
  });
});

describe('anchorState (N2)', () => {
  const note: NoteLines = { side: 'RIGHT', line: 3, startLine: 2, quote: ['b', 'c'] };
  const at = (lines: (string | undefined)[]) => (_side: string, n: number) => lines[n - 1];
  it('holds while every quoted line is where it was', () => {
    expect(anchorState(note, at(['a', 'b', 'c', 'd']))).toBe('holds');
  });
  it('is changed when one quoted line is edited, or lines above it moved it', () => {
    expect(anchorState(note, at(['a', 'B', 'c']))).toBe('changed');
    expect(anchorState(note, at(['new', 'a', 'b', 'c']))).toBe('changed');
  });
  it('is unknown, never holds, while a line is not known here', () => {
    expect(anchorState(note, at(['a', 'b']))).toBe('unknown');
    expect(anchorState(note, at([]))).toBe('unknown');
  });
});

describe('notePlace and rowsText', () => {
  const rows = diffRows('@@ -1,3 +1,3 @@\n a\n-b\n+B\n+C\n c\n\\ No newline at end of file');
  // rows: 0 hunk, 1 a (1/1), 2 -b (old 2), 3 +B (new 2), 4 +C (new 3), 5 c (3/4), 6 note
  it('picks the new file’s lines a drag covers, first to last, in either direction', () => {
    expect(notePlace(rows, 1, 4)).toEqual({ side: 'RIGHT', startLine: 1, line: 3 });
    expect(notePlace(rows, 4, 2)).toEqual({ side: 'RIGHT', startLine: 2, line: 3 });
    expect(notePlace(rows, 3, 3)).toEqual({ side: 'RIGHT', line: 2 });
  });
  it('picks the old file’s lines only when the drag covers removed lines alone, and nothing on a hunk or note row', () => {
    expect(notePlace(rows, 2, 2)).toEqual({ side: 'LEFT', line: 2 });
    expect(notePlace(rows, 0, 0)).toBeNull();
    expect(notePlace(rows, 6, 6)).toBeNull();
  });
  it('reads the lines a place covers from the rows, or nothing when the rows do not have them all', () => {
    expect(rowsText(rows, 'RIGHT', 2, 4)).toEqual(['B', 'C', 'c']);
    expect(rowsText(rows, 'LEFT', 1, 3)).toEqual(['a', 'b', 'c']);
    expect(rowsText(rows, 'RIGHT', 4, 6)).toBeUndefined();
  });
});
