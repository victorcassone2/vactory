/**
 * A pull request's comments (in PRs) as discussions, shown the way Mail shows a conversation: what it is about at the top,
 * with its link to GitHub, then each message with who wrote it and when. In a long discussion the first
 * and the latest message are in full and those between fold to one line, unless they are new. A whole card
 * folds to its top line and a preview; resolved discussions and bots' summaries start that way.
 */
import { Check, ChevronDown, ChevronRight, CircleHelp, Ellipsis, Flag, LoaderCircle, Minus } from 'lucide-react';
import { useState } from 'react';
import type { AddressedReport, CommentUse, PrComment, PrCommentReply } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { goToObservation, goToSession, setAuthorHidden, toast } from '../../lib/store';
import { CreatedTickets } from '../NewTicket';
import { plainLine } from '../../lib/htmlAsText';
import { PostLine, PostView } from '../Posts';

const REVIEW_STATE: Record<NonNullable<PrComment['review']>['state'], { label: string; tone: string }> = {
  APPROVED: { label: 'Approved', tone: 'green' },
  CHANGES_REQUESTED: { label: 'Changes requested', tone: 'red' },
  COMMENTED: { label: 'Review', tone: '' },
  DISMISSED: { label: 'Dismissed review', tone: '' },
  PENDING: { label: 'Pending review', tone: 'amber' },
};

type Message = PrCommentReply & Pick<PrComment, 'review'>;

/** "app/cart.rb:42"; an outdated thread is placed by the line it was written on. */
function threadPlace(t: NonNullable<PrComment['thread']>) {
  const line = t.outdated || t.line === undefined ? t.originalLine : t.line;
  return `${t.path}${line !== undefined ? `:${line}` : ''}`;
}

/** A message on one line; a review without text by what it decided. */
const excerpt = (m: Message) => plainLine(m.body) || (m.review ? REVIEW_STATE[m.review.state].label : '');

/**
 * What became of comments sent to Claude (design-pass.md V7): the sessions' report, whether their commits are on
 * GitHub yet, and the ways on from there (ask a session that did not say, push).
 */
export interface Feedback {
  report: AddressedReport | null;
  unpushed: number | null;
  ask: (sessionId: string) => Promise<void>;
  onPush?: () => Promise<void>;
}

/** A comment's latest outcome in the report, by its link (or the link's anchor, should Claude shorten it). */
export function outcomeFor(c: Pick<PrComment, 'url'>, report: AddressedReport | null) {
  if (!report) return undefined;
  const anchor = c.url.split('#')[1];
  return report.outcomes[c.url] ?? (anchor ? Object.entries(report.outcomes).find(([k]) => k.endsWith(`#${anchor}`))?.[1] : undefined);
}

/** `used`: where the work's comments went (none for a pull request that is not Vactory's work). Without `onCheck`, it cannot be chosen. */
/** `onResolve`: a review thread of the person's own open pull request can be resolved, or reopened, on GitHub from here. */
export function Discussion({ c, used = [], isNew, checked = false, onCheck, startFolded = false, onResolve, feedback }: { c: PrComment; used?: CommentUse[]; isNew: (m: PrCommentReply) => boolean; checked?: boolean; onCheck?: (on: boolean) => void; startFolded?: boolean; onResolve?: (resolved: boolean) => Promise<void>; feedback?: Feedback }) {
  const [folded, setFolded] = useState(startFolded);
  const [resolving, setResolving] = useState(false);
  async function resolve() {
    setResolving(true);
    try {
      await onResolve!(!c.thread!.resolved);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setResolving(false);
    }
  }
  const [opened, setOpened] = useState<number[]>([]);
  const messages: Message[] = [c, ...(c.thread?.replies ?? [])];
  const last = messages.length - 1;
  const fresh = messages.some(isNew);
  const review = c.review ? REVIEW_STATE[c.review.state] : undefined;
  // The latest use per session and purpose: where this comment went.
  const uses = [...new Map(used.filter((u) => u.commentId === c.id).map((u) => [`${u.purpose}:${u.sessionId}`, u] as const)).values()];
  return (
    <article className={`discussion ${checked ? 'chosen' : ''}`} aria-label={c.thread ? `Discussion on ${threadPlace(c.thread)}` : `${review?.label ?? 'Comment'} by ${c.author}`}>
      <header className="discussion-head">
        {onCheck ? <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={`Choose the ${c.thread ? 'discussion' : 'comment'} from ${c.author}`} /> : null}
        <button className="discussion-fold" aria-expanded={!folded} onClick={() => setFolded(!folded)} title={folded ? 'Show it' : 'Fold it'}>
          {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          {c.thread ? <code>{threadPlace(c.thread)}</code> : <span className={`discussion-kind ${review?.tone ?? ''}`}>{review?.label ?? 'Comment'}</span>}
          {c.thread?.outdated ? <span className="discussion-tag">Outdated</span> : null}
          {c.thread?.resolved ? <span className="discussion-tag">Resolved</span> : null}
        </button>
        {/* Open, each new message says so itself. */}
        {fresh && folded ? <i className="status-dot blue" role="img" aria-label="New since you last looked" title="New since you last looked" /> : null}
        <span className="spacer" />
        {last ? <span className="discussion-count">{messages.length} comments</span> : null}
        {onResolve && c.thread ? (
          <button className="secondary bordered tiny discussion-resolve" disabled={resolving} onClick={() => void resolve()} title={c.thread.resolved ? 'Reopen this thread on GitHub' : 'Mark this thread resolved on GitHub'}>
            {resolving ? <LoaderCircle size={11} className="spin" /> : c.thread.resolved ? null : <Check size={11} />} {c.thread.resolved ? 'Unresolve' : 'Resolve'}
          </button>
        ) : null}
        <a className="link discussion-github" href={c.url} target="_blank" rel="noopener noreferrer">
          On GitHub ↗
        </a>
        <AuthorMenu author={c.author} />
      </header>
      {folded ? (
        <button className="post-line discussion-preview" onClick={() => setFolded(false)}>
          <PostLine m={messages[last]} text={excerpt(messages[last])} />
        </button>
      ) : (
        <div className="discussion-posts">
          {messages.map((m, i) =>
            i === 0 || i === last || isNew(m) || opened.includes(i) ? (
              <PostView key={i} m={m} fresh={isNew(m)} />
            ) : (
              <button key={i} className="post-line" onClick={() => setOpened([...opened, i])} title="Show this message">
                <PostLine m={m} text={excerpt(m)} />
              </button>
            ),
          )}
        </div>
      )}
      {uses.length ? (
        <footer className="discussion-foot">
          {uses.map((u) =>
            u.purpose === 'address' && feedback && u === latestAddress(uses) ? <AddressMark key={`${u.purpose}:${u.sessionId}`} u={u} c={c} feedback={feedback} /> : <UseMark key={`${u.purpose}:${u.sessionId}`} u={u} />,
          )}
        </footer>
      ) : null}
      <footer className="discussion-foot tickets">
        <CreatedTickets match={(s) => s.kind === 'comments' && s.commentIds.includes(c.id)} />
      </footer>
    </article>
  );
}

function AuthorMenu({ author }: { author: string }) {
  const [menu, setMenu] = useState(false);
  return (
    <div className="menu-anchor">
      <button className="icon-button discussion-more" aria-label={`More about ${author}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
        <Ellipsis size={14} />
      </button>
      {menu ? (
        <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
          <li>
            <button role="menuitem" onClick={() => (setMenu(false), void setAuthorHidden(author, true).catch((e: Error) => toast(e.message, 'error')))}>
              <span>Hide comments from {author}</span>
              <span className="menu-hint">In this project; you can show them again below the comments</span>
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}

const latestAddress = (uses: CommentUse[]) => uses.filter((u) => u.purpose === 'address').sort((a, b) => b.at.localeCompare(a.at))[0];

/**
 * The latest time this comment went to a PR session, and what became of it: Claude at work or asking, then what
 * it reported (fixed, left as it is, a question), whether the fix is on GitHub, and, without a report, a way to ask.
 */
function AddressMark({ u, c, feedback }: { u: CommentUse; c: PrComment; feedback: Feedback }) {
  const [busy, setBusy] = useState(false);
  const when = relativeTime(Date.parse(u.at)).toLowerCase();
  const run = feedback.report?.sessions.find((s) => s.sessionId === u.sessionId)?.run;
  const o = outcomeFor(c, feedback.report);
  const open = (
    <button className="link use-mark" onClick={() => void goToSession(u.sessionId)} title="Open the session it went to">
      Open session
    </button>
  );
  const act = (fn: () => Promise<void>) => () => {
    setBusy(true);
    void fn()
      .catch((e: Error) => toast(e.message, 'error'))
      .finally(() => setBusy(false));
  };
  if (run && (run.state === 'running' || run.state === 'background'))
    return (
      <span className="address-mark">
        <LoaderCircle size={12} className="spin" /> Sent to Claude {when}: it is working on it. {open}
      </span>
    );
  if (run?.state === 'waiting')
    return (
      <span className="address-mark ov-amber">
        <CircleHelp size={12} /> Sent to Claude {when}: it asks you something. {open}
      </span>
    );
  if (o?.outcome === 'fixed') {
    const onGitHub = feedback.unpushed === 0;
    return (
      <span className="address-mark">
        <span className="address-outcome ov-green">
          <Check size={12} /> Claude fixed it{o.commit ? ` in ${o.commit}` : ''}
        </span>
        {o.note ? <span className="address-note">{o.note}</span> : null}
        {feedback.unpushed ? (
          <>
            <span className="ov-amber">Not on GitHub yet.</span>
            {feedback.onPush ? (
              <button className="link use-mark" disabled={busy} onClick={act(feedback.onPush)}>
                Push
              </button>
            ) : null}
          </>
        ) : onGitHub && c.thread && !c.thread.resolved ? (
          <span className="muted">Pushed: resolve the thread when you agree.</span>
        ) : null}
        {open}
      </span>
    );
  }
  if (o?.outcome === 'not-changed')
    return (
      <span className="address-mark">
        <span className="address-outcome">
          <Minus size={12} /> Claude left it as it is
        </span>
        {o.note ? <span className="address-note">{o.note}</span> : null}
        {open}
      </span>
    );
  if (o?.outcome === 'question')
    return (
      <span className="address-mark">
        <span className="address-outcome ov-amber">
          <CircleHelp size={12} /> Claude has a question
        </span>
        {o.note ? <span className="address-note">{o.note}</span> : null}
        {open}
      </span>
    );
  if (run)
    return (
      <span className="address-mark muted">
        Sent to Claude {when}. Its reply does not say what became of this comment.
        <button className="link use-mark" disabled={busy} onClick={act(() => feedback.ask(u.sessionId))} title="Sends the session a message asking what it did with each comment it was sent">
          {busy ? <LoaderCircle size={11} className="spin" /> : null} Ask what it did
        </button>
        {open}
      </span>
    );
  return <UseMark u={u} />;
}

function UseMark({ u }: { u: CommentUse }) {
  const when = relativeTime(Date.parse(u.at)).toLowerCase();
  return u.purpose === 'learn' && u.observationId ? (
    <button className="link use-mark" onClick={() => goToObservation(u.observationId!)} title="The observation in Improve">
      <Flag size={10} /> Learned from · {when}
    </button>
  ) : (
    <button className="link use-mark" onClick={() => void goToSession(u.sessionId)} title="Open the session it was sent to">
      Sent to session · {when}
    </button>
  );
}
