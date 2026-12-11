/** Diffs: as git prints them (the Inspector's Changes and Review), and with line numbers, to comment on (Open PRs). */
import { ArrowDownFromLine, ArrowUpFromLine, ChevronsUpDown } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { diffGaps, diffRows, type CommentPlace, type DiffGap, type DiffRow } from '../../shared/prReview';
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

/** Lines one click on ↑ or ↓ shows, as on GitHub. */
const STEP = 20;

/**
 * One file's diff with old and new line numbers. With `onPick`, a line's + (or a drag over several in one
 * hunk) picks them; `below` shows what belongs under a row (drafts, discussions, an editor). With
 * `loadFile` (the new file's lines), the unchanged lines between hunks and at either end can be shown, 20
 * at a time or all, and `whole` shows the whole file. Those lines take no comment on GitHub, which takes one
 * only on a line of the diff; a note of one's own can go anywhere: with `onPickShown`, they get a + too (a drag
 * over several stays in one stretch), in the new file's numbers, and `belowShown` shows what is under one.
 * `onShown` hears which of them are shown (new-file ranges), as that changes.
 */
export function DiffLines({
  diff,
  truncated,
  onPick,
  below,
  picked,
  loadFile,
  whole = false,
  onPickShown,
  belowShown,
  pickedShown,
  onShown,
}: {
  diff: string;
  truncated: boolean;
  onPick?: (from: number, to: number, rows: DiffRow[]) => void;
  below?: (index: number, rows: DiffRow[]) => ReactNode;
  picked?: [number, number] | null;
  loadFile?: () => Promise<string[]>;
  whole?: boolean;
  onPickShown?: (from: number, to: number) => void;
  belowShown?: (line: number) => ReactNode;
  pickedShown?: [number, number] | null;
  onShown?: (ranges: [number, number][]) => void;
}) {
  const rows = useMemo(() => diffRows(diff), [diff]);
  const [lines, setLines] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [opened, setOpened] = useState<Record<number, { down: number; up: number }>>({});
  const gaps = useMemo(() => (loadFile ? diffGaps(rows, lines?.length, truncated) : []), [rows, lines, truncated, loadFile]);
  const hunks = rows.filter((r) => r.kind === 'hunk').length;
  async function file(): Promise<string[] | null> {
    if (lines) return lines;
    setLoading(true);
    try {
      const l = await loadFile!();
      setLines(l);
      setFailed(null);
      return l;
    } catch (err) {
      setFailed((err as Error).message);
      return null;
    } finally {
      setLoading(false);
    }
  }
  // Which unchanged lines are shown now: the same reckoning as gap() below.
  useEffect(() => {
    if (!onShown) return;
    const ranges: [number, number][] = [];
    for (const g of gaps) {
      const to = g.to ?? lines?.length;
      if (to === undefined || !lines) continue;
      const n = to - g.from + 1;
      const o = whole ? { down: n, up: 0 } : (opened[g.before] ?? { down: 0, up: 0 });
      if (o.down + o.up >= n) ranges.push([g.from, to]);
      else {
        if (o.down) ranges.push([g.from, g.from + o.down - 1]);
        if (o.up) ranges.push([to - o.up + 1, to]);
      }
    }
    onShown(ranges);
  }, [gaps, opened, whole, lines]);
  // The whole file, or back to the diff alone (what was shown a stretch at a time folds too).
  useEffect(() => {
    if (whole && loadFile && !lines) void file();
    if (!whole) setOpened({});
  }, [whole]);
  async function reveal(g: DiffGap, how: 'down' | 'up' | 'all') {
    const l = await file();
    if (!l) return;
    const n = (g.to ?? l.length) - g.from + 1;
    setOpened((o) => {
      const c = o[g.before] ?? { down: 0, up: 0 };
      return { ...o, [g.before]: how === 'all' ? { down: n, up: 0 } : how === 'down' ? { ...c, down: c.down + STEP } : { ...c, up: c.up + STEP } };
    });
  }
  /** The stretch of unchanged lines before a hunk (or after the last): what is shown of it, and the bar to show more. */
  function gap(g: DiffGap, header?: DiffRow) {
    const to = g.to ?? lines?.length;
    const n = to === undefined ? undefined : to - g.from + 1;
    const o = whole && n !== undefined ? { down: n, up: 0 } : (opened[g.before] ?? { down: 0, up: 0 });
    const more = (a: number, b: number) =>
      lines
        ? Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => {
            const n = a + i;
            return (
              <Fragment key={`m${n}`}>
                <div className={`dl k-more${litShown(n) ? ' picked' : ''}`} onMouseEnter={() => draggingShown.current?.gap === g.before && setDragShown({ ...draggingShown.current, to: n })}>
                  <span className="ln">{n - g.delta}</span>
                  <span className="ln">{n}</span>
                  {onPickShown ? (
                    <button
                      className="dl-add"
                      title="Write a note on this line (drag for several)"
                      aria-label={`Note on line ${n}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        startShown(g.before, n);
                      }}
                    >
                      +
                    </button>
                  ) : (
                    <span className="dl-add-space" />
                  )}
                  <span className="dl-text"> {lines[n - 1] || ' '}</span>
                </div>
                {belowShown?.(n)}
              </Fragment>
            );
          })
        : null;
    if (n !== undefined && o.down + o.up >= n) return more(g.from, to!);
    const left = n === undefined ? undefined : n - o.down - o.up;
    const up = g.before < hunks;
    const down = g.before > 0;
    return (
      <>
        {more(g.from, g.from + o.down - 1)}
        <div className="dl k-hunk dl-expand">
          <span className="dl-expand-buttons">
            {left !== undefined && left <= STEP ? (
              <button className="icon-button" disabled={loading} title={`Show ${left} more line${left === 1 ? '' : 's'}`} aria-label={`Show ${left} hidden lines`} onClick={() => void reveal(g, 'all')}>
                <ChevronsUpDown size={12} />
              </button>
            ) : (
              <>
                {down ? (
                  <button className="icon-button" disabled={loading} title="Show 20 more lines below" aria-label="Show 20 more lines below" onClick={() => void reveal(g, 'down')}>
                    <ArrowDownFromLine size={12} />
                  </button>
                ) : null}
                {up ? (
                  <button className="icon-button" disabled={loading} title="Show 20 more lines above" aria-label="Show 20 more lines above" onClick={() => void reveal(g, 'up')}>
                    <ArrowUpFromLine size={12} />
                  </button>
                ) : null}
              </>
            )}
          </span>
          <span className="dl-text">
            {header?.text ?? ''}
            {failed ? <span className="dl-expand-error"> {failed}</span> : left !== undefined ? <span className="dl-expand-count">{header ? ' · ' : ''}{left} hidden</span> : null}
          </span>
        </div>
        {to !== undefined ? more(Math.max(to - o.up + 1, g.from + o.down), to) : null}
      </>
    );
  }
  const gapBefore = (k: number) => gaps.find((g) => g.before === k);
  // The range is read when the button is let go, wherever that is: from a ref, so a release right after a move has it.
  const [drag, setDragState] = useState<[number, number] | null>(null);
  const dragging = useRef<[number, number] | null>(null);
  const setDrag = (d: [number, number] | null) => {
    dragging.current = d;
    setDragState(d);
  };
  // The same over shown unchanged lines, by their new-file numbers, within one stretch (`gap`).
  const [dragShownState, setDragShownState] = useState<{ gap: number; from: number; to: number } | null>(null);
  const draggingShown = useRef<{ gap: number; from: number; to: number } | null>(null);
  const setDragShown = (d: { gap: number; from: number; to: number } | null) => {
    draggingShown.current = d;
    setDragShownState(d);
  };
  function startShown(gap: number, n: number) {
    setDragShown({ gap, from: n, to: n });
    window.addEventListener(
      'mouseup',
      () => {
        const d = draggingShown.current;
        setDragShown(null);
        if (d) onPickShown?.(Math.min(d.from, d.to), Math.max(d.from, d.to));
      },
      { once: true },
    );
  }
  const shownRange = dragShownState ? [dragShownState.from, dragShownState.to] : (pickedShown ?? null);
  const litShown = (n: number) => !!shownRange && n >= Math.min(...shownRange) && n <= Math.max(...shownRange);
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
    <div className="diff-lines" onMouseLeave={() => (dragging.current && setDrag(null), draggingShown.current && setDragShown(null))}>
      {rows.map((r, i) => {
        const can = !!onPick && !!rowPlace(r);
        const g = r.kind === 'hunk' ? gapBefore(r.hunk) : undefined;
        if (g) return <Fragment key={i}>{gap(g, r)}</Fragment>;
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
      {gapBefore(hunks) ? gap(gapBefore(hunks)!) : null}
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
