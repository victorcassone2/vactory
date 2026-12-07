/**
 * New ticket: a sheet over whatever is on screen, so a session stays where it is. The person writes the
 * ticket, or Claude fills in the form with the create-ticket skill; only Create makes a ticket (T1).
 */
import { ArrowRight, LoaderCircle, Paperclip, Sparkles, SquarePen, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { draftKey, draftName, replyRef, suggestedTeam, swapText, withTeam, type NewTicketDraft, type ReplyDraft } from '../../shared/newTicketDraft';
import { CREATE_SKILL, type TicketDetail, type TicketSource } from '../../shared/tickets';
import { api } from '../lib/api';
import { useAutoGrow } from '../lib/autoGrow';
import { closeNewTicket, createTicket, discardDraft, editDraft, filesOf, generate, keepFiles, keepReplyDraft, newTicket, openDraft, ticketsFrom } from '../lib/newTicket';
import { openTicket, showList, useStore } from '../lib/store';
import { AttachmentList, usePendingFiles } from './Attachments';
import { Markdown } from './Markdown';
import { MarkdownField } from './tickets/MarkdownField';

/** Next to a message: a ticket about it, with the whole session as context. */
export function TicketButton({ sessionId, quote, className }: { sessionId: string; quote: string; className?: string }) {
  const from = useStore((s) => s.sessions.find((x) => x.sessionId === sessionId)?.title ?? s.statuses[sessionId]?.title);
  if (!quote.trim()) return null;
  return (
    <button className={`icon-button flag-button ${className ?? ''}`.trim()} title="Create a ticket about this" aria-label="Create a ticket about this" onClick={() => newTicket({ source: { kind: 'session', sessionId }, quote, from: `A message in ${from ? `“${from}”` : 'this session'}` })}>
      <SquarePen size={13} />
    </button>
  );
}

/** The tickets created from something, each a way to open it. Nothing when there are none. */
export function CreatedTickets({ match }: { match: (s: TicketSource) => boolean }) {
  const all = useStore((s) => s.tickets.created);
  return ticketsFrom(all, match).map((c) => (
    <button key={c.ticketId} className="link created-ticket" title="The ticket created from this" onClick={() => openTicket(c.identifier)}>
      <ArrowRight size={11} /> {c.identifier}
    </button>
  ));
}

/** A ticket draft in a session's reply, in place of its blocks: where it is now, and the way there. */
export function ReplyDraftCard({ projectId, sessionId, messageId, d }: { projectId: string; sessionId: string; messageId: string; d: ReplyDraft }) {
  const [shown, setShown] = useState(false);
  const reply = replyRef(messageId, d);
  const key = draftKey(projectId, { kind: 'session', sessionId, reply });
  const kept = useStore((s) => s.newTicket.drafts[key]);
  const made = useStore((s) => s.tickets.created.find((c) => c.source.kind === 'session' && c.source.sessionId === sessionId && c.source.reply === reply));
  const session = useStore((s) => s.sessions.find((x) => x.sessionId === sessionId)?.title ?? s.statuses[sessionId]?.title);
  return (
    <div className="reply-draft">
      <div className="reply-draft-head">
        <SquarePen size={14} />
        <div>
          <b>{kept ? draftName(kept) : d.title}</b>
          {kept ? (
            <p className="small">Saved to Drafts. Nothing is in Linear until you create it.</p>
          ) : made ? (
            <p className="small">Created as {made.identifier}.</p>
          ) : (
            <p className="small reply-draft-absent">A ticket draft, not in Drafts.</p>
          )}
        </div>
        {kept ? (
          <button className="secondary bordered tiny" onClick={() => void openDraft(key)}>
            Open
          </button>
        ) : made ? (
          <button className="secondary bordered tiny" onClick={() => openTicket(made.identifier)}>
            Open {made.identifier}
          </button>
        ) : (
          <button className="secondary bordered tiny reply-draft-absent" onClick={() => keepReplyDraft({ projectId, sessionId, messageId, from: session ? `Session “${session}”` : 'A session' }, d)}>
            Add to Drafts
          </button>
        )}
      </div>
      <button className="link" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide what Claude wrote' : 'Show what Claude wrote'}
      </button>
      {shown ? <Markdown text={d.description} /> : null}
    </div>
  );
}

export function NewTicketSheet() {
  const key = useStore((s) => s.newTicket.open);
  const draft = useStore((s) => (key ? s.newTicket.drafts[key] : undefined));
  return key && draft ? <Sheet key={draft.id} at={key} d={draft} /> : null;
}

function Sheet({ at, d }: { at: string; d: NewTicketDraft }) {
  const options = useStore((s) => s.newTicket.options);
  const unavailable = useStore((s) => s.newTicket.error);
  const generating = useStore((s) => !!s.newTicket.generating[d.id]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** An earlier try had made the ticket, without what was changed since. */
  const [already, setAlready] = useState<TicketDetail | null>(null);
  const edit = (patch: Partial<NewTicketDraft>) => editDraft(at, (now) => ({ ...now, ...patch }));
  const projects = useProjects(d.team);
  // What the menu shows is what is sent: a project that is not in the list is not chosen (T1).
  const project = projects?.some((p) => p.id === d.project) ? d.project : '';
  const team = options?.teams.find((t) => t.key === d.team);
  const suggested = suggestedTeam(d, options?.teams);
  const pending = usePendingFiles(filesOf(d));
  /** Attached before the page was loaded again: their names are known, the files are gone. */
  const [lost, setLost] = useState(() => (filesOf(d) ? [] : (d.files ?? [])));
  const [dragging, setDragging] = useState(false);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const canGenerate = !!options?.canGenerate && !pending.reading && (!!d.source || pending.files.length > 0 || [d.prompt, d.title, d.description].some((x) => x.trim()));
  const inTicket = d.filesInTicket !== false;
  useAutoGrow(prompt, d.prompt, 54, 280);

  const first = useRef(true);
  useEffect(() => {
    if (!first.current) keepFiles(at, d, pending.files);
    first.current = false;
  }, [pending.files]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && closeNewTicket();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  async function create() {
    setCreating(true);
    setError(null);
    try {
      setAlready(await createTicket(at, project));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="sheet-backdrop tall" onMouseDown={(e) => e.target === e.currentTarget && closeNewTicket()}>
      <div
        className={`sheet new-ticket ${dragging ? 'dropping' : ''}`}
        role="dialog"
        aria-label="New ticket"
        aria-modal="true"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
        onDrop={(e) => {
          setDragging(false);
          // The description has already taken what was dropped on it.
          if (e.defaultPrevented || !e.dataTransfer.files.length) return;
          e.preventDefault();
          void pending.add([...e.dataTransfer.files]);
        }}
      >
        <div>
          <h2>New ticket</h2>
          {d.from ? <p className="sheet-subtitle new-ticket-from">From: {d.from}</p> : null}
        </div>
        {d.quote ? <blockquote className="new-ticket-quote">{d.quote.trim()}</blockquote> : null}

        <div className="new-ticket-generate">
          <textarea
            ref={prompt}
            className="field"
            rows={2}
            autoFocus
            onPaste={(e) => {
              const files = [...e.clipboardData.files];
              if (!files.length || e.clipboardData.types.includes('text/plain')) return;
              e.preventDefault();
              void pending.add(files);
            }}
            value={d.prompt}
            onChange={(e) => edit({ prompt: e.target.value })}
            placeholder={d.source ? 'What should the ticket be about? (optional)' : 'What should the ticket be about?'}
            aria-label="What the ticket should be about"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canGenerate) {
                e.preventDefault();
                void generate(at);
              }
            }}
          />
          <button className="secondary bordered" disabled={!canGenerate || generating} onClick={() => void generate(at)} title={`Claude fills in the title and description with the ${CREATE_SKILL} skill (⌘Enter). It creates nothing`}>
            {generating ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />} {generating ? 'Drafting…' : d.byClaude ? 'Generate again' : 'Generate'}
          </button>
        </div>
        <AttachmentList files={pending.files} reading={pending.reading} onRemove={(f) => pending.remove(f.id)} />
        <div className="flex new-ticket-files">
          <button className="secondary bordered tiny" onClick={() => picker.current?.click()}>
            <Paperclip size={12} /> Attach files
          </button>
          {pending.files.length ? (
            <label className="check-line">
              <input type="checkbox" checked={inTicket} onChange={(e) => edit({ filesInTicket: e.target.checked })} /> Put {pending.files.length === 1 ? 'it' : 'them'} in the ticket too, not only in Claude’s draft
            </label>
          ) : (
            <span className="small">Images, PDFs or text files, for Claude to draft from and for the ticket. Drop or paste them too.</span>
          )}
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
        {lost.length ? (
          <p className="sheet-hint flex">
            The page was loaded again, so {lost.length === 1 ? 'this file has' : 'these files have'} to be attached again: {lost.join(', ')}.
            <button className="link" onClick={() => (setLost([]), keepFiles(at, d, pending.files))}>
              OK
            </button>
          </p>
        ) : null}
        {generating ? (
          <p className="sheet-hint">{d.source?.kind === 'session' ? 'Claude is drafting from a copy of the session; the session itself goes on undisturbed.' : 'Claude is drafting.'} You can close this and go on: the draft is kept.</p>
        ) : options && !options.canGenerate ? (
          <p className="sheet-hint">
            Generate needs the <code>{CREATE_SKILL}</code> skill, in <code>~/.claude/skills</code> or in this project. You can write the ticket yourself.
          </p>
        ) : null}
        {d.raw ? (
          <div className="pr-raw">
            <p className="small">Claude did not answer in the expected form. Its reply:</p>
            <pre>{d.raw}</pre>
          </div>
        ) : null}

        <label className="field-label" htmlFor="new-ticket-title">
          Title
        </label>
        <input id="new-ticket-title" className="field" value={d.title} onChange={(e) => edit({ title: e.target.value })} placeholder="What is wrong, or what should change" />
        <span className="field-label">Description</span>
        <div className="description-editor">
          <MarkdownField text={d.description} setText={(fn) => editDraft(at, (now) => ({ ...now, description: fn(now.description) }))} onFiles={(files) => void pending.add(files)} minHeight={150} maxHeight={640} />
        </div>
        {d.byClaude || d.other ? (
          <p className="sheet-hint flex">
            {d.byClaude ? 'Drafted by Claude. Check it before you create the ticket.' : 'Your text, as it was.'}
            {d.other ? (
              <button className="link" onClick={() => editDraft(at, swapText)}>
                <Undo2 size={11} /> {d.other.byClaude && !d.byClaude ? 'Back to Claude’s draft' : 'Undo'}
              </button>
            ) : null}
          </p>
        ) : null}

        <div className="new-ticket-where">
          <label>
            <span className="field-label">Team</span>
            <select className="field-select" value={team ? d.team : ''} disabled={!options} onChange={(e) => editDraft(at, (now) => withTeam(now, e.target.value))}>
              {team ? null : <option value="">{options ? 'Choose a team' : unavailable ? 'Not available' : 'Reading teams…'}</option>}
              {options?.teams.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name} ({t.key})
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="field-label">Project</span>
            <select className="field-select" value={project} disabled={!projects} onChange={(e) => edit({ project: e.target.value })}>
              <option value="">No project</option>
              {projects?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="check-line">
            <input type="checkbox" checked={d.assignToMe} onChange={(e) => edit({ assignToMe: e.target.checked })} /> Assign to me
          </label>
        </div>
        {suggested ? (
          <p className="new-ticket-suggested">
            <Sparkles size={12} />
            <span>
              Claude suggests <b>{suggested.name}</b>
              {d.suggested?.reason ? `: ${d.suggested.reason}` : ''}
            </span>
            <button className="secondary bordered tiny" onClick={() => editDraft(at, (now) => withTeam(now, suggested.key))}>
              Switch
            </button>
          </p>
        ) : null}

        {unavailable ? (
          <div className="callout amber">
            <p>{unavailable}</p>
            <div className="flex">
              <button className="secondary bordered tiny" onClick={() => (closeNewTicket(), showList('tickets'))}>
                Open Tickets
              </button>
            </div>
          </div>
        ) : null}
        {error ? <p className="form-error">{error}</p> : null}
        {already ? (
          <div className="callout amber">
            <p>
              <b>{already.identifier} already exists.</b> An earlier try had created it, with the text as it was then: “{already.title}”. What you changed since is still here. Open the ticket to put it in.
            </p>
            <div className="flex">
              <button className="secondary bordered tiny" onClick={() => (closeNewTicket(), openTicket(already.identifier))}>
                Open {already.identifier}
              </button>
            </div>
          </div>
        ) : null}
        <div className="sheet-actions">
          <span className="sheet-hint new-ticket-kept">{creating && inTicket && pending.files.length ? 'Uploading the files to Linear, then creating the ticket…' : 'Kept in Drafts until you create or discard it.'}</span>
          <button className="secondary" disabled={creating} onClick={() => discardDraft(at, true)}>
            Discard
          </button>
          <button className="primary" disabled={creating || !team || !d.title.trim() || pending.reading > 0 || !!already} onClick={() => void create()}>
            {creating ? <LoaderCircle size={14} className="spin" /> : null} {team ? `Create in ${team.name}` : 'Create'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The team's open projects; null until read, or without a team. If they cannot be read, the ticket can still be created without one. */
function useProjects(team: string) {
  const [read, setRead] = useState<{ team: string; projects: { id: string; name: string }[] } | null>(null);
  useEffect(() => {
    if (!team) return;
    let current = true;
    void api<{ id: string; name: string }[]>(`/linear/teams/${encodeURIComponent(team)}/projects`).then((projects) => current && setRead({ team, projects }), () => {});
    return () => void (current = false);
  }, [team]);
  return read?.team === team ? read.projects : null;
}
