/**
 * A ticket's comments as Linear's threads, ending where the person writes the next one. Each thread is
 * a card like the discussions in PRs; resolved threads and bots' fold to one line. A comment is posted only
 * when the person sends it (I1), shows at once while it goes, and is kept until Linear has it (I3).
 */
import { ChevronDown, ChevronRight, LoaderCircle } from 'lucide-react';
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { commentThreads, type TicketComment, type TicketCommentThread, type TicketDetail } from '../../../shared/tickets';
import { dropDraft, editDraft, isSending, putDraft, sendDraft, settleDrafts, useCommentDrafts, writing, type CommentDraft } from '../../lib/commentDrafts';
import { openTicket, useStore } from '../../lib/store';
import { plainLine } from '../../lib/htmlAsText';
import { PostLine, PostTime, PostView, type PostData } from '../Posts';
import { MarkdownField } from './MarkdownField';

/** More threads than this, and the older ones fold under "Show earlier comments". */
const SHOWN = 6;

/** The thread replies go to: its first comment, or for a reply whose first comment Linear did not return, that one's id. */
const threadId = (t: TicketCommentThread) => (t.orphan ? t.root.parentId! : t.root.id);

const viaName = (via: string) => via.charAt(0).toUpperCase() + via.slice(1);

function post(c: TicketComment, me: string | undefined): PostData {
  return { author: c.author.name, bot: c.author.bot, you: !!me && c.author.id === me, createdAt: c.createdAt, body: c.body };
}

export function TicketComments({ ticket, readOnly = false, onPosted }: { ticket: TicketDetail; readOnly?: boolean; onPosted?: (t: TicketDetail) => void }) {
  const me = useStore((s) => s.tickets.connection?.viewer?.id);
  const drafts = useCommentDrafts(ticket.id);
  // The one box that is open: 'new', or the thread a reply is written in.
  const [box, setBox] = useState<string | null>(null);
  const [earlier, setEarlier] = useState(false);
  const threads = useMemo(() => commentThreads(ticket.comments), [ticket.comments]);

  useEffect(() => settleDrafts(ticket), [ticket.comments, drafts]);

  const posted = new Set(ticket.comments.map((c) => c.id));
  const sent = drafts.filter((d) => d.state !== 'writing' && !posted.has(d.id)).sort((a, b) => (a.sentAt ?? '').localeCompare(b.sentAt ?? ''));
  // A reply to a thread not on the page (Linear returned too few) is shown as a new comment rather than hidden.
  const shownThreads = new Set(threads.map(threadId));
  const loose = sent.filter((d) => !d.parentId || !shownThreads.has(d.parentId));

  if (readOnly && !threads.length) return null;
  // Past SHOWN threads the older ones fold away, but never one with a reply of the person's in it, sent or not (I3).
  const mine = new Set(drafts.flatMap((d) => (d.parentId ? [d.parentId] : [])));
  const shown = !earlier && threads.length > SHOWN ? threads.filter((t, i) => i >= threads.length - (SHOWN - 1) || mine.has(threadId(t))) : threads;
  const hidden = threads.length - shown.length;
  const sendAndShow = (d: CommentDraft) => void sendDraft(d).then((t) => t && onPosted?.(t));
  const edit = (d: CommentDraft) => {
    editDraft(d);
    setBox(d.parentId ?? 'new');
  };

  return (
    <section className="detail-section ticket-comments">
      <h2>Comments</h2>
      {ticket.moreComments ? (
        <p className="small">
          Older comments are in{' '}
          <a className="link" href={ticket.url} target="_blank" rel="noopener noreferrer">
            Linear ↗
          </a>
        </p>
      ) : null}
      {hidden ? (
        <button className="link show-earlier" onClick={() => setEarlier(true)}>
          Show {hidden} earlier comments
        </button>
      ) : null}
      <div className="ticket-threads">
        {shown.map((t) => (
          <Thread
            key={t.root.id}
            t={t}
            me={me}
            ticket={ticket}
            sent={sent.filter((d) => d.parentId === threadId(t))}
            readOnly={readOnly}
            open={box === threadId(t)}
            setOpen={(on) => setBox(on ? threadId(t) : null)}
            send={sendAndShow}
            edit={edit}
          />
        ))}
        {loose.map((d) => (
          <article key={d.id} className="discussion ticket-thread">
            <div className="discussion-posts">
              <SentPost d={d} send={sendAndShow} edit={edit} />
            </div>
          </article>
        ))}
      </div>
      {readOnly ? (
        <button className="link comment-elsewhere" onClick={() => openTicket(ticket.identifier)}>
          Comment on the ticket’s page →
        </button>
      ) : (
        <Composer ticket={ticket} open={box === 'new'} setOpen={(on) => setBox(on ? 'new' : null)} send={sendAndShow} />
      )}
    </section>
  );
}

function Thread({ t, me, ticket, sent, readOnly, open, setOpen, send, edit }: {
  t: TicketCommentThread;
  me: string | undefined;
  ticket: TicketDetail;
  sent: CommentDraft[];
  readOnly: boolean;
  open: boolean;
  setOpen: (on: boolean) => void;
  send: (d: CommentDraft) => void;
  edit: (d: CommentDraft) => void;
}) {
  const comments = [t.root, ...t.replies];
  const resolved = !!t.root.resolvedAt;
  const bots = comments.every((c) => c.author.bot);
  const [folded, setFolded] = useState(resolved || bots);
  const [opened, setOpened] = useState<string[]>([]);
  // A reply being sent or written is never folded away.
  const isFolded = folded && !sent.length && !open;
  const last = comments.length - 1;
  const head = resolved || bots || t.root.quotedText || t.orphan;

  return (
    <article className="discussion ticket-thread" aria-label={t.root.quotedText ? 'Comment on the description' : `Comment by ${t.root.author.name}`}>
      {head ? (
        <header className="discussion-head">
          {resolved || bots ? (
            <button className="discussion-fold" aria-expanded={!isFolded} onClick={() => setFolded(!isFolded)} title={isFolded ? 'Show it' : 'Fold it'}>
              {isFolded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              <span className="discussion-kind">{resolved ? 'Resolved' : 'Bot'}</span>
            </button>
          ) : null}
          {t.root.quotedText ? (
            <span className="thread-about" title={t.root.quotedText}>
              On the description: <q>{t.root.quotedText}</q>
            </span>
          ) : null}
          {t.orphan ? <span className="thread-about">In reply to an earlier comment</span> : null}
          <span className="spacer" />
          {isFolded && last ? <span className="discussion-count">{comments.length} comments</span> : null}
          {t.orphan ? (
            <a className="link discussion-github" href={t.root.url ?? ticket.url} target="_blank" rel="noopener noreferrer">
              In Linear ↗
            </a>
          ) : null}
        </header>
      ) : null}
      {isFolded ? (
        <button className="post-line discussion-preview" onClick={() => setFolded(false)}>
          <PostLine m={post(comments[last], me)} />
        </button>
      ) : (
        <div className="discussion-posts">
          {comments.map((c, i) =>
            i === 0 || i === last || opened.includes(c.id) ? (
              <CommentPost key={c.id} c={c} me={me} />
            ) : (
              <button key={c.id} className="post-line" onClick={() => setOpened([...opened, c.id])} title="Show this comment">
                <PostLine m={post(c, me)} />
              </button>
            ),
          )}
          {sent.map((d) => (
            <SentPost key={d.id} d={d} send={send} edit={edit} />
          ))}
        </div>
      )}
      {readOnly || isFolded ? null : <Composer ticket={ticket} parentId={threadId(t)} open={open} setOpen={setOpen} send={send} />}
    </article>
  );
}

function CommentPost({ c, me }: { c: TicketComment; me: string | undefined }) {
  return (
    <PostView
      m={post(c, me)}
      linearImages
      labels={
        <>
          {c.author.via ? <span className="small">via {viaName(c.author.via)}</span> : null}
          {c.editedAt ? (
            <span className="small" title={`Edited ${new Date(c.editedAt).toLocaleString()}`}>
              · edited
            </span>
          ) : null}
        </>
      }
      time={<PostTime at={c.createdAt} url={c.url} />}
    />
  );
}

/** A comment the person sent that Linear does not have yet: on its way, or not sent, with what to do. */
function SentPost({ d, send, edit }: { d: CommentDraft; send: (d: CommentDraft) => void; edit: (d: CommentDraft) => void }) {
  const name = useStore((s) => s.tickets.connection?.viewer?.name ?? 'You');
  const sending = isSending(d);
  return (
    <PostView
      className={`sent ${sending ? 'sending' : 'not-sent'}`}
      m={{ author: name, you: true, createdAt: d.sentAt ?? '', body: d.text }}
      linearImages
      time={
        sending ? (
          <span className="small flex">
            <LoaderCircle size={11} className="spin" /> Sending…
          </span>
        ) : (
          <span className="small not-sent-label">Not sent</span>
        )
      }
    >
      {sending ? null : (
        <div className="post-retry">
          <span className="small">{d.state === 'failed' ? d.error : 'The page was closed while it was sending.'}</span>
          <button className="link" onClick={() => send(d)}>
            Try again
          </button>
          <button className="link" onClick={() => edit(d)}>
            Edit
          </button>
        </div>
      )}
    </PostView>
  );
}

/** The box for a new comment (no `parentId`) or a reply: one line until it is opened, then the Markdown editor. */
function Composer({ ticket, parentId, open, setOpen, send }: { ticket: TicketDetail; parentId?: string; open: boolean; setOpen: (on: boolean) => void; send: (d: CommentDraft) => void }) {
  const viewer = useStore((s) => s.tickets.connection?.viewer?.name);
  const draft = useCommentDrafts(ticket.id).find((d) => d.state === 'writing' && d.parentId === parentId);
  const [uploading, setUploading] = useState(0);
  const reply = !!parentId;
  const text = draft?.text ?? '';

  /** Always on the draft as it is now: an upload can finish after more was typed. */
  function setText(fn: (cur: string) => string) {
    const d = writing(ticket.id, parentId);
    const next = fn(d?.text ?? '');
    if (d) {
      if (next) putDraft({ ...d, text: next });
      else dropDraft(d.id);
    } else if (next) putDraft({ id: crypto.randomUUID(), ticketId: ticket.id, ...(parentId ? { parentId } : {}), text: next, state: 'writing' });
  }

  function submit() {
    const d = writing(ticket.id, parentId);
    if (!d?.text.trim() || uploading) return;
    send(d);
    setOpen(false);
  }

  function close() {
    if (draft) dropDraft(draft.id);
    setOpen(false);
  }

  if (!open) {
    return (
      <div className={reply ? 'thread-foot' : 'comment-new'}>
        {reply ? (
          <button className="link" onClick={() => setOpen(true)} title={draft ? plainLine(draft.text) : undefined}>
            {draft ? 'Continue your reply' : 'Reply'}
          </button>
        ) : (
          <button className="comment-closed" onClick={() => setOpen(true)}>
            {draft ? <span className="comment-draft">Draft · {plainLine(draft.text)}</span> : 'Add a comment…'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className={`comment-editor ${reply ? 'thread-foot' : 'comment-new'}`} onKeyDown={(e: KeyboardEvent) => e.key === 'Escape' && !text.trim() && !uploading && close()}>
      <MarkdownField
        text={text}
        setText={setText}
        onUploading={setUploading}
        onSubmit={submit}
        autoFocus
        minHeight={72}
        maxHeight={420}
        label={reply ? 'Reply (Markdown)' : 'Comment (Markdown)'}
        placeholder={reply ? 'Reply…' : 'Add a comment… Markdown; paste or drop files.'}
      />
      <div className="editor-actions">
        <span className="small">
          Posted to Linear as {viewer ?? 'you'}. People following {ticket.identifier} are notified.
        </span>
        <span className="spacer" />
        <button className="secondary" onClick={close}>
          {text.trim() ? 'Discard' : 'Cancel'}
        </button>
        <button className="primary" disabled={!text.trim() || uploading > 0} onClick={submit} title="⌘Enter">
          {reply ? 'Reply' : 'Comment'}
        </button>
      </div>
    </div>
  );
}
