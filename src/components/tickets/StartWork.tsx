/**
 * The handoff into development: a link to the ticket, which Claude reads in Linear, plus what the person adds (notes, images,
 * files), the skill to start with and the permission mode. Images in the ticket's description are
 * attached by default.
 */
import { LoaderCircle, Paperclip, Play } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { descriptionImages, type TicketDetail } from '../../../shared/tickets';
import { toPayload, type Pending } from '../../lib/attachments';
import { linearImageFile } from '../../lib/linearImages';
import { startTicketWork, toast, useStore } from '../../lib/store';
import { AttachmentList, usePendingFiles } from '../Attachments';
import { MODES } from '../Composer';
import { MoveBackBox, useBoardMove } from '../TicketStatus';

/** What the person prepared for each ticket, kept while this page is open. */
const drafts = new Map<string, { notes: string; files: Pending[]; dropped: string[] }>();
/** The skill and mode last used to start work, remembered in this browser. */
const LAST = 'factory.ticketWork';

function lastChoice(): { skill?: string; mode?: string } {
  try {
    return JSON.parse(localStorage.getItem(LAST) ?? '{}');
  } catch {
    return {};
  }
}

export function StartWork({ ticket }: { ticket: TicketDetail }) {
  const skills = useStore((s) => s.tickets.skills);
  const factoryDefault = useStore((s) => s.defaultPermissionMode);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const worktrees = useStore((s) => s.worktrees);
  // In the project's folder the work goes on its own branch: the one its open work already has, else Linear's name for it.
  const folderBranch = useStore((s) => {
    const open = s.work.items.find((i) => i.phase !== 'done' && i.checkout.kind === 'main' && i.ticket?.id === ticket.id);
    return (open?.checkout.kind === 'main' && open.checkout.branch) || ticket.branchName;
  });
  const saved = drafts.get(ticket.id);
  const [notes, setNotes] = useState(saved?.notes ?? '');
  const pending = usePendingFiles(saved?.files ?? []);
  const [skill, setSkill] = useState(() => lastChoice().skill ?? '');
  const [mode, setMode] = useState(() => lastChoice().mode ?? '');
  const [busy, setBusy] = useState(false);
  const [mainCheckout, setMainCheckout] = useState(false);
  const [moveTicketBack, setMoveTicketBack] = useState(false);
  const move = useBoardMove(ticket, 'working');
  const [dragging, setDragging] = useState(false);
  // Ticket images still being read from Linear: starting now would send fewer than the card shows.
  const [fetching, setFetching] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  // Ticket images the person removed stay removed; ones being fetched are not fetched twice.
  const dropped = useRef(new Set(saved?.dropped ?? []));
  const requested = useRef(new Set<string>());
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const started = useRef(false);

  useEffect(
    () => () => {
      if (!started.current) drafts.set(ticket.id, { notes: notesRef.current, files: pending.ref.current, dropped: [...dropped.current] });
    },
    [],
  );

  const images = useMemo(() => descriptionImages(ticket.description), [ticket.description]);
  useEffect(() => {
    // An image taken out of the description leaves the attachments too.
    for (const f of pending.ref.current) if (f.source && !images.some((i) => i.url === f.source)) pending.remove(f.id);
    images.forEach((img, i) => {
      if (dropped.current.has(img.url) || requested.current.has(img.url) || pending.ref.current.some((f) => f.source === img.url)) return;
      requested.current.add(img.url);
      setFetching((n) => n + 1);
      linearImageFile(img.url, img.alt.trim() || `${ticket.identifier} image ${i + 1}`)
        .then(
          (file) => pending.add([file], { source: img.url, note: 'from the ticket' }),
          (err: Error) => toast(`An image in ${ticket.identifier} could not be attached: ${err.message}`, 'error'),
        )
        .finally(() => {
          requested.current.delete(img.url);
          setFetching((n) => n - 1);
        });
    });
  }, [images]);

  const skillValue = skills.some((s) => s.name === skill) ? skill : '';
  const fromTicket = pending.files.filter((f) => f.source).length;
  const inWorktree = !!worktrees?.available && !mainCheckout;
  const defaultMode = factoryDefault ? MODES.find((m) => m.id === factoryDefault)?.label ?? factoryDefault : 'Claude Code’s setting';

  async function start() {
    setBusy(true);
    try {
      localStorage.setItem(LAST, JSON.stringify({ skill: skillValue, mode }));
      const files = pending.ref.current;
      started.current = true;
      await startTicketWork(ticket.identifier, {
        notes,
        ...(skillValue ? { skill: skillValue } : {}),
        ...(mode ? { mode } : {}),
        attachments: files.map(toPayload),
        ticketImages: files.filter((f) => f.source).length,
        checkout: inWorktree ? 'worktree' : 'main',
        moveTicketBack,
      });
      drafts.delete(ticket.id);
    } catch (err) {
      started.current = false;
      toast((err as Error).message, 'error');
      setBusy(false);
    }
  }

  return (
    <div
      className={`start-work ${dragging ? 'dropping' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        void pending.add([...e.dataTransfer.files]);
      }}
    >
      <textarea
        className="field"
        rows={4}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Anything Claude should know before it starts: decisions, constraints, where to look…"
        aria-label="Notes for Claude"
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (files.length && !e.clipboardData.types.includes('text/plain')) {
            e.preventDefault();
            void pending.add(files);
          }
        }}
      />
      <AttachmentList
        files={pending.files}
        reading={pending.reading + fetching}
        onRemove={(f) => {
          if (f.source) dropped.current.add(f.source);
          pending.remove(f.id);
        }}
      />
      <div className="flex">
        <button className="secondary bordered tiny" onClick={() => picker.current?.click()}>
          <Paperclip size={12} /> Attach
        </button>
        <span className="small">Images, PDFs or text files; drop or paste them too.</span>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void pending.add([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
      <label className="field-label" htmlFor="start-skill">
        Start with
      </label>
      <select id="start-skill" className="field-select" value={skillValue} onChange={(e) => setSkill(e.target.value)}>
        <option value="">The ticket and my notes</option>
        {skills.map((s) => (
          <option key={s.name} value={s.name}>
            /{s.name}
          </option>
        ))}
      </select>
      <label className="field-label" htmlFor="start-mode">
        Permissions
      </label>
      <select id="start-mode" className="field-select" value={mode} onChange={(e) => setMode(e.target.value)}>
        <option value="">Default ({defaultMode})</option>
        {MODES.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      {worktrees?.available ? (
        <label className="check-line">
          <input type="checkbox" checked={mainCheckout} onChange={(e) => setMainCheckout(e.target.checked)} /> Work in the main checkout instead
        </label>
      ) : worktrees ? (
        <p className="card-note">{worktrees.reason} Work starts in the project’s folder.</p>
      ) : null}
      <MoveBackBox ticket={ticket} decision={move} checked={moveTicketBack} onChange={setMoveTicketBack} />
      {skillValue && pending.files.length ? <p className="attachment-note">With attachments, /{skillValue} reaches Claude as text: skills usually still run.</p> : null}
      <button className="primary wide" disabled={busy || pending.reading > 0 || fetching > 0} onClick={() => void start()}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <Play size={13} fill="currentColor" />} Start work
      </button>
      <p className="card-note">
        Starts a new session {inWorktree ? <>in its own worktree, from <code>{worktrees?.base ?? 'the base branch'}</code>,</> : <>in {project?.name ?? 'this project'}’s folder{worktrees?.available ? <>, asking Claude to put the work on {folderBranch ? <>the branch <code>{folderBranch}</code></> : 'a branch of its own'} first,</> : null}</>} with a link to the ticket, which Claude reads in Linear
        {notes.trim() ? ', your notes' : ''}
        {pending.files.length ? ` and ${pending.files.length} file${pending.files.length > 1 ? 's' : ''}${fromTicket ? ` (${fromTicket} from the ticket)` : ''}` : ''}. The session stays linked to {ticket.identifier}
        {move?.do === 'move' || (move?.do === 'ask' && moveTicketBack) ? `, which moves from ${ticket.state.name} to ${move.to.name} in Linear` : ''}.
      </p>
    </div>
  );
}
