/** Diffs: as git prints them (the Inspector's Changes and Review), and with line numbers, to comment on (Open PRs). */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { diffRows, type CommentPlace, type DiffRow } from '../../shared/prReview';
import { api } from '../lib/api';

/** The letter a file's change shows as, as in git status. */
export const LETTER: Record<string, string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflicted: '!', other: '·' };

export function DiffText({ diff, truncated }: { diff: string; truncated: boolean }) {
  if (!diff.trim()) return <p className="notice">No differences.</p>;
  return (
    <div className="code tall">
      {diff.split('\n').map((l, i) => (
        <span key={i} className={`line ${l.startsWith('+') && !l.startsWith('+++') ? 'diffadd' : l.startsWith('-') && !l.startsWith('---') ? 'diffdel' : l.startsWith('@@') ? 'diffhunk' : ''}`}>
          {l || ' '}
        </span>
      ))}
      {truncated ? <span className="line diffhunk">… diff truncated</span> : null}
    </div>
  );
}

/** Loads a diff from a Vactory endpoint that answers { diff, truncated }. */
export function LoadedDiff({ url }: { url: string }) {
  const [diff, setDiff] = useState<{ diff: string; truncated: boolean } | null>(null);
  useEffect(() => {
    void api<{ diff: string; truncated: boolean }>(url).then(setDiff, () => setDiff({ diff: 'Could not load the diff.', truncated: false }));
  }, [url]);
  return diff ? <DiffText {...diff} /> : null;
}

/** The place a row is on GitHub's diff: an added or unchanged line on the new side, a removed one on the old. */
export function rowPlace(r: DiffRow): { line: number; side: 'LEFT' | 'RIGHT' } | null {
  if (r.kind === 'del') return { line: r.oldLine, side: 'LEFT' };
  if (r.kind === 'add' || r.kind === 'context') return { line: r.newLine, side: 'RIGHT' };
  return null;
}

/** Lines `from`..`to` of one hunk as a comment's place (several lines: from the first to the last). */
export function rangePlace(path: string, rows: DiffRow[], from: number, to: number): CommentPlace | null {
  const [a, b] = from <= to ? [from, to] : [to, from];
  const end = rowPlace(rows[b]);
  const start = rowPlace(rows[a]);
  if (!end || !start || rows[a].hunk !== rows[b].hunk) return null;
  return a === b ? { path, ...end } : { path, line: end.line, side: end.side, startLine: start.line, startSide: start.side };
}

/**
 * One file's diff with old and new line numbers. With `onPick`, a line's + (or a drag over several in one
 * hunk) picks them; `below` shows what belongs under a row (drafts, discussions, an editor).
 */
export function DiffLines({ diff, truncated, onPick, below, picked }: { diff: string; truncated: boolean; onPick?: (from: number, to: number, rows: DiffRow[]) => void; below?: (index: number, rows: DiffRow[]) => ReactNode; picked?: [number, number] | null }) {
  const rows = useMemo(() => diffRows(diff), [diff]);
  // The range is read when the button is let go, wherever that is: from a ref, so a release right after a move has it.
  const [drag, setDragState] = useState<[number, number] | null>(null);
  const dragging = useRef<[number, number] | null>(null);
  const setDrag = (d: [number, number] | null) => {
    dragging.current = d;
    setDragState(d);
  };
  function start(i: number) {
    setDrag([i, i]);
    window.addEventListener(
      'mouseup',
      () => {
        const d = dragging.current;
        setDrag(null);
        if (d) onPick?.(d[0], d[1], rows);
      },
      { once: true },
    );
  }
  if (!rows.length) return <p className="notice">{diff.trim() ? 'No lines to show.' : 'No differences.'}</p>;
  const shown = drag ?? picked ?? null;
  const lit = (i: number) => !!shown && i >= Math.min(...shown) && i <= Math.max(...shown);
  return (
    <div className="diff-lines" onMouseLeave={() => dragging.current && setDrag(null)}>
      {rows.map((r, i) => {
        const can = !!onPick && !!rowPlace(r);
        return (
          <Fragment key={i}>
            <div className={`dl k-${r.kind}${lit(i) ? ' picked' : ''}`} onMouseEnter={() => dragging.current && rows[dragging.current[0]].hunk === r.hunk && rowPlace(r) && setDrag([dragging.current[0], i])}>
              <span className="ln">{'oldLine' in r ? r.oldLine : ''}</span>
              <span className="ln">{'newLine' in r ? r.newLine : ''}</span>
              {can ? (
                <button
                  className="dl-add"
                  title="Comment on this line (drag for several)"
                  aria-label={`Comment on line ${rowPlace(r)!.line}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    start(i);
                  }}
                >
                  +
                </button>
              ) : (
                <span className="dl-add-space" />
              )}
              <span className="dl-text">{r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : r.kind === 'context' ? ' ' : ''}{r.text || ' '}</span>
            </div>
            {below?.(i, rows)}
          </Fragment>
        );
      })}
      {truncated ? (
        <div className="dl k-note">
          <span className="ln" />
          <span className="ln" />
          <span className="dl-add-space" />
          <span className="dl-text">… diff truncated</span>
        </div>
      ) : null}
    </div>
  );
}
