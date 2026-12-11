/**
 * Review › Changes as the person's own review (docs/plans/your-review.md): every file of the change as it is
 * now, each opening to its diff with line numbers, where a + (or a drag) on any line writes a note there; and
 * the notes in a list above, ticked and sent in one message the person can edit, to a new session by default.
 * Notes are findings (N3): Checks lists the same ones, so they can go together with the checks' fixes.
 * A note shows under its line only while the lines it quotes are still there (N2); otherwise it says so.
 */
import { FoldVertical, MessageSquarePlus, Plus, UnfoldVertical } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { anchorState, notePlace, rowsText } from '../../../shared/notes';
import { diffRows, placeLabel, type DiffRow, type Side } from '../../../shared/prReview';
import type { Finding, RangeFile, WorkChanges, WorkItemListed } from '../../../shared/work';
import { api } from '../../lib/api';
import { addFinding, toast, useStore } from '../../lib/store';
import { CommentEditor } from '../CommentEditor';
import { DiffLines, LETTER, rowPlace } from '../DiffView';
import { SelectionBar } from '../Sheet';
import { noteId, notePick, NoteRow, SendSheet, type Choice } from './ReviewChecks';

const PLACEHOLDER = 'What should change here, and why? Markdown.';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The person's own notes: those Changes lists and writes (a check's findings stay in Checks). */
export const ownNotes = (item: WorkItemListed) => item.findings.filter((f) => f.source === 'human-review' && !f.fixKey);

/** Opens a file (`whole`: all of it) and brings a note into view once its diff has loaded. */
export type ShowNote = (f: Finding, whole?: boolean) => void;

/** "Your notes": the list to tick and send, with a general note to add. */
export function ChangeNotes({ item, choice, onShow }: { item: WorkItemListed; choice: Choice; onShow: ShowNote }) {
  const [writing, setWriting] = useState(false);
  const [sending, setSending] = useState(false);
  const notes = ownNotes(item);
  const writable = item.phase === 'review';
  const open = notes.filter((n) => n.status === 'open');
  const picked = open.filter((n) => choice.chosen.includes(noteId(n.id))).map((n) => notePick(item, n, choice.comments[noteId(n.id)]));
  if (!writable && !notes.length) return null;
  return (
    <section className="card change-notes" aria-label="Your notes">
      <div className="check-card-head">
        <b className="check-card-name">Your notes</b>
        {notes.length ? <span className="check-card-state">{open.length} open</span> : null}
        <span className="spacer" />
        {writable && !writing ? (
          <button className="link" onClick={() => setWriting(true)}>
            <Plus size={12} /> General note
          </button>
        ) : null}
      </div>
      {writing ? (
        <CommentEditor
          place="A note on the whole change"
          placeholder={PLACEHOLDER}
          saveLabel="Add note"
          onCancel={() => setWriting(false)}
          onSave={async (text) => (await addFinding(item.id, { text, source: 'human-review' }), setWriting(false))}
        />
      ) : null}
      {!notes.length && !writing ? <p className="check-card-note">Read the files below. A + on any line, or a drag over several, writes a note there. Tick the ones to fix and send them to a session.</p> : null}
      {[...notes].reverse().map((f) => (
        <NoteRow key={f.id} item={item} finding={f} choice={choice} onShow={f.file ? () => onShow(f) : undefined} />
      ))}
      {choice.editable ? (
        <SelectionBar count={picked.length} noun={['note to fix', 'notes to fix']} onClear={choice.clear}>
          <button className="primary tiny" onClick={() => setSending(true)}>
            Send to a session…
          </button>
        </SelectionBar>
      ) : null}
      {sending ? (
        <SendSheet
          item={item}
          picked={picked}
          prefer="new"
          onClose={() => setSending(false)}
          onSent={() => {
            choice.reset();
            setSending(false);
          }}
        />
      ) : null}
    </section>
  );
}

/** "Changed": every file of the change now (WorkChanges.all), each to read and write notes on. */
export function ChangedFiles({ item, changes, choice, open, setOpen }: { item: WorkItemListed; changes: WorkChanges; choice: Choice; open: Record<string, boolean>; setOpen: (o: Record<string, boolean>) => void }) {
  const files = changes.all;
  const git = changes.git;
  const base = git.baseRef;
  const uncommitted = new Set(git.uncommitted.map((f) => f.path));
  const notes = ownNotes(item);
  const totals = files.reduce((t, f) => ({ add: t.add + (f.additions ?? 0), del: t.del + (f.deletions ?? 0) }), { add: 0, del: 0 });
  // Read again when the code changes: a commit, or an edit a session made.
  const version = `${git.head ?? ''}:${git.tree ?? ''}`;
  return (
    <section className={`card ${files.length ? '' : 'card-quiet'}`}>
      <h3>
        Changed · {plural(files.length, 'file')}
        {files.length ? (
          <span className="review-totals">
            {' '}
            <span className="add">+{totals.add}</span> <span className="del">−{totals.del}</span>
          </span>
        ) : null}
      </h3>
      {!files.length ? <p className="small">Nothing changed yet against {base}.</p> : null}
      {files.map((f) => (
        <ChangeFile
          key={f.path}
          item={item}
          file={f}
          version={version}
          uncommitted={uncommitted.has(f.path)}
          notes={notes.filter((n) => n.file === f.path)}
          choice={choice}
          open={f.path in open}
          whole={!!open[f.path]}
          setView={(v) => {
            const next = { ...open };
            if (v === null) delete next[f.path];
            else next[f.path] = v === 'whole';
            setOpen(next);
          }}
        />
      ))}
      {files.length ? <p className="card-note">Against the merge-base with {base}: committed and not, as the checkout has it now.</p> : null}
    </section>
  );
}

type Editing = { at: 'row'; row: number; range: [number, number]; lines: NewLines } | { at: 'shown'; line: number; range: [number, number]; lines: NewLines } | { at: 'file' };
type NewLines = { side: Side; line: number; startLine?: number; seen: string[] };

function ChangeFile({ item, file, version, uncommitted, notes, choice, open, whole, setView }: { item: WorkItemListed; file: RangeFile; version: string; uncommitted: boolean; notes: Finding[]; choice: Choice; open: boolean; whole: boolean; setView: (v: 'diff' | 'whole' | null) => void }) {
  const projectId = useStore((s) => s.projectId);
  const at = `/projects/${projectId}/work/${item.id}`;
  const [diff, setDiff] = useState<{ diff: string; truncated: boolean; error?: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [fileText, setFileText] = useState<string[] | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  // Unchanged lines shown now (show more, the whole file): a note there is in view under its line.
  const [shown, setShown] = useState<[number, number][]>([]);
  const writable = item.phase === 'review';
  const readable = file.status !== 'deleted';
  // The file's lines now, read once per version: for show more, the whole file, notes off the diff, and a note's lines.
  const loadFile = useMemo(() => {
    let read: Promise<string[]> | null = null;
    return () => (read ??= api<{ lines: string[] }>(`${at}/file?path=${encodeURIComponent(file.path)}`).then((r) => r.lines));
  }, [at, file.path, version]);
  useEffect(() => {
    if (!open) return;
    setDiff(null);
    setFailed(null);
    setFileText(null);
    void api<{ diff: string; truncated: boolean; error?: string }>(`${at}/diff?path=${encodeURIComponent(file.path)}&all=1`).then(setDiff, (e: Error) => setFailed(e.message));
  }, [open, version, file.path]);
  const rows = useMemo(() => (diff ? diffRows(diff.diff) : []), [diff]);
  // Notes on lines the diff does not show are checked against the file itself.
  const offRows = notes.some((n) => n.lines?.side === 'RIGHT' && rowsText(rows, 'RIGHT', n.lines.startLine ?? n.lines.line, n.lines.line) === undefined);
  useEffect(() => {
    if (open && diff && readable && (offRows || whole) && !fileText) void loadFile().then(setFileText, () => undefined);
  }, [open, diff, offRows, whole]);

  const textAt = (side: Side, n: number) => rowsText(rows, side, n, n)?.[0] ?? (side === 'RIGHT' ? fileText?.[n - 1] : undefined);
  const state = (n: Finding) => (n.lines ? anchorState(n.lines, textAt) : 'holds');
  const onRows = (n: Finding) => !!n.lines && rowsText(rows, n.lines.side, n.lines.line, n.lines.line) !== undefined;
  const placed = notes.filter((n) => n.lines && state(n) === 'holds');
  const changed = notes.filter((n) => n.lines && state(n) === 'changed');
  const inView = (n: Finding) => n.lines!.side === 'RIGHT' && state(n) === 'holds' && shown.some(([a, b]) => n.lines!.line >= a && n.lines!.line <= b);
  const elsewhere = notes.filter((n) => n.lines && state(n) !== 'changed' && !onRows(n) && !inView(n));
  const onFile = notes.filter((n) => !n.lines);
  const card = (n: Finding, note?: ReactNode) => (
    <div key={n.id} id={`note-${n.id}`} className="change-note">
      {note}
      <NoteRow item={item} finding={n} choice={choice} />
    </div>
  );

  async function save(text: string) {
    const lines = editing && editing.at !== 'file' ? editing.lines : undefined;
    await addFinding(item.id, { text, source: 'human-review', file: file.path, ...(lines ? { lines } : {}) });
    setEditing(null);
  }
  const editor = (e: Editing) => (
    <CommentEditor place={`New note · ${e.at === 'file' ? file.path : placeLabel({ path: file.path, ...e.lines })}`} placeholder={PLACEHOLDER} saveLabel="Add note" onCancel={() => setEditing(null)} onSave={save} />
  );
  const below = (i: number, rs: DiffRow[]): ReactNode => {
    const p = rowPlace(rs[i]);
    const here = p ? placed.filter((n) => n.lines!.line === p.line && n.lines!.side === p.side) : [];
    const edit = editing?.at === 'row' && editing.row === i;
    if (!here.length && !edit) return null;
    return (
      <div className="dl-below">
        {here.map((n) => card(n))}
        {edit ? editor(editing) : null}
      </div>
    );
  };
  const belowShown = (line: number): ReactNode => {
    const here = placed.filter((n) => n.lines!.side === 'RIGHT' && n.lines!.line === line && !onRows(n));
    const edit = editing?.at === 'shown' && editing.line === line;
    if (!here.length && !edit) return null;
    return (
      <div className="dl-below">
        {here.map((n) => card(n))}
        {edit ? editor(editing) : null}
      </div>
    );
  };

  return (
    <div className="pr-file change-file">
      <div className="pr-file-head">
        <button className="file-line" onClick={() => setView(open ? null : 'diff')} aria-expanded={open} title={file.from ? `Renamed from ${file.from}` : undefined}>
          <span className={`st ${LETTER[file.status] ?? ''}`}>{LETTER[file.status] ?? '·'}</span>
          <span className="p">{file.path}</span>
          {file.additions !== undefined ? (
            <span className="mark">
              <span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span>
            </span>
          ) : null}
          {uncommitted ? <span className="tag">uncommitted</span> : null}
          {notes.length ? <span className="tag amber">{plural(notes.length, 'note')}</span> : null}
        </button>
        {readable ? (
          <button
            className="icon-button"
            title={whole ? 'Show only the changes' : 'Show the whole file'}
            aria-label={whole ? `Show only the changes in ${file.path}` : `Show the whole of ${file.path}`}
            aria-pressed={whole}
            onClick={() => setView(whole ? 'diff' : 'whole')}
          >
            {whole ? <FoldVertical size={13} /> : <UnfoldVertical size={13} />}
          </button>
        ) : null}
        {writable ? (
          <button className="icon-button" title="Write a note on the whole file" aria-label={`Note on ${file.path}`} onClick={() => (setEditing({ at: 'file' }), open ? null : setView('diff'))}>
            <MessageSquarePlus size={13} />
          </button>
        ) : null}
      </div>
      {editing?.at === 'file' ? editor(editing) : null}
      {onFile.map((n) => card(n))}
      {open
        ? [
            ...changed.map((n) => card(n, <p className="change-note-why small">Lines changed since you wrote this. They were:</p>)),
            ...elsewhere.map((n) =>
              card(
                n,
                <p className="change-note-why small">
                  On line{n.lines!.startLine ? 's' : ''} {n.lines!.startLine ? `${n.lines!.startLine}–` : ''}
                  {n.lines!.line}
                  {n.lines!.side === 'LEFT' ? ' of the base' : ', outside the changes'}
                  {n.lines!.side === 'RIGHT' && !whole ? (
                    <>
                      {' · '}
                      <button className="link" onClick={() => setView('whole')}>
                        Show the whole file
                      </button>
                    </>
                  ) : null}
                </p>,
              ),
            ),
          ]
        : null}
      {open ? (
        failed || diff?.error ? (
          <p className="form-error">{failed ?? diff?.error}</p>
        ) : diff ? (
          <DiffLines
            key={version}
            diff={diff.diff}
            truncated={diff.truncated}
            {...(readable ? { loadFile, whole } : {})}
            picked={editing?.at === 'row' ? editing.range : null}
            below={below}
            {...(writable
              ? {
                  onPick: (from: number, to: number, rs: DiffRow[]) => {
                    const p = notePlace(rs, from, to);
                    const start = p ? (p.startLine ?? p.line) : 0;
                    const seen = p ? rowsText(rs, p.side, start, p.line) : undefined;
                    if (p && seen) setEditing({ at: 'row', row: Math.max(from, to), range: [from, to], lines: { ...p, seen } });
                  },
                  onPickShown: (from: number, to: number) =>
                    void loadFile().then(
                      (lines) => setEditing({ at: 'shown', line: to, range: [from, to], lines: { side: 'RIGHT', line: to, ...(from < to ? { startLine: from } : {}), seen: lines.slice(from - 1, to) } }),
                      (e: Error) => toast(e.message, 'error'),
                    ),
                  pickedShown: editing?.at === 'shown' ? editing.range : null,
                }
              : {})}
            belowShown={belowShown}
            onShown={setShown}
          />
        ) : (
          <span className="small">Loading…</span>
        )
      ) : null}
    </div>
  );
}

/** Brings a note into view once its file has opened and its diff loaded (a few tries while it loads). */
export function scrollToNote(id: string) {
  let tries = 0;
  const go = () => {
    const el = document.getElementById(`note-${id}`);
    if (el) return el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (++tries < 20) setTimeout(go, 150);
  };
  setTimeout(go, 50);
}
