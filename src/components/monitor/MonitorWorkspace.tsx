/**
 * Monitor: the phase after the pull request. Its conversation comments, reviews and review threads,
 * as GitHub returned them (Observed · GitHub; Vactory keeps no copy), read when Monitor opens, on
 * Refresh and every 5 minutes. The person chooses comments and hands them, with their own notes, to a
 * session for this step (Address), or learns from them (Learn from these). Vactory posts no comments or
 * reviews; Push, Mark ready for review and Merge are its outward actions, each on the person's click.
 */
import { Ellipsis, Flag, LoaderCircle, RefreshCw, SquarePen, Upload } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import { canCommit, isNewComment, PHASE_LABEL, type CommentUse, type PrActivity, type PrComment, type PrCommentReply, type WorkGitSummary, type WorkItemListed } from '../../../shared/work';
import { api, ApiError } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import { addressComments, goToObservation, goToSession, hiddenAuthors, learnFromComments, loadMonitor, loadWork, markMonitorSeen, newComments, openReview, selectWorkItem, setAuthorHidden, toast, useStore } from '../../lib/store';
import { DoneGroup } from '../DoneGroup';
import { CreatedTickets } from '../NewTicket';
import { htmlToText, Markdown } from '../Markdown';
import { SessionLine } from '../SessionLine';
import { ListPane } from '../Sidebar';
import { UncommittedFiles } from '../review/UncommittedFiles';
import { TicketButton } from '../tickets/TicketPopup';
import { WorkTicketStatus } from '../TicketStatus';
import { EvidenceLabel } from '../viz/Evidence';
import { MergeCard, MergedCard } from './MergeCard';

/** A pull request's review decision, as GitHub reports it. */
export const DECISION: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: 'Approved', tone: 'green' },
  CHANGES_REQUESTED: { label: 'Changes requested', tone: 'red' },
  REVIEW_REQUIRED: { label: 'Review required', tone: '' },
};
const REVIEW_STATE: Record<NonNullable<PrComment['review']>['state'], { label: string; tone: string }> = {
  APPROVED: { label: 'Approved', tone: 'green' },
  CHANGES_REQUESTED: { label: 'Changes requested', tone: 'red' },
  COMMENTED: { label: 'Reviewed', tone: '' },
  DISMISSED: { label: 'Dismissed', tone: '' },
  PENDING: { label: 'Pending', tone: 'amber' },
};

export function MonitorWorkspace() {
  useClock();
  const items = useStore((s) => s.work.items);
  const loaded = useStore((s) => s.work.loaded);
  const selected = useStore((s) => s.work.selected);
  const item = items.find((i) => i.id === selected && i.pr?.url);

  useEffect(() => {
    void loadWork();
  }, []);

  return (
    <div className={`layout ${item ? '' : 'inspector-hidden'}`} style={{ '--inspector-width': '340px' } as CSSProperties}>
      <ListPane>
        <MonitorList />
      </ListPane>
      {item ? (
        <MonitorScreen key={item.id} item={item} />
      ) : (
        <main className="main">
          {loaded ? (
            <div className="empty">
              <h2>Monitor</h2>
              <p>Once a pull request is open, its review comments show up here: from people and from review bots. Choose comments to address them in a session, or to learn from them, and merge when it is ready. Vactory posts no comments to GitHub.</p>
            </div>
          ) : (
            <div className="empty">
              <LoaderCircle size={18} className="spin" />
            </div>
          )}
        </main>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ the list

function MonitorList() {
  const items = useStore((s) => s.work.items);
  const selected = useStore((s) => s.work.selected);
  const error = useStore((s) => s.work.error);
  const open = items.filter((i) => i.phase === 'pr' && i.pr?.url);
  const done = items.filter((i) => i.phase === 'done' && i.pr?.url).slice(0, 10);
  return (
    <>
      {error ? <p className="sidebar-note form-error">{error}</p> : null}
      <section>
        <p className="section-label">Open pull requests</p>
        {open.length === 0 ? <p className="sidebar-note">None open. Create a pull request from Review; its review comments show up here.</p> : null}
        {open.map((i) => (
          <PrRow key={i.id} item={i} active={i.id === selected} />
        ))}
      </section>
      <DoneGroup count={done.length}>
        {done.map((i) => (
          <PrRow key={i.id} item={i} active={i.id === selected} />
        ))}
      </DoneGroup>
    </>
  );
}

function PrRow({ item, active }: { item: WorkItemListed; active: boolean }) {
  const activity = useStore((s) => s.monitor.activity[item.id]);
  const error = useStore((s) => s.monitor.errors[item.id]);
  const fresh = useStore((s) => (item.phase === 'pr' ? newComments(s, item).length : 0));
  const decision = activity?.pr.reviewDecision ? DECISION[activity.pr.reviewDecision] : undefined;
  const detail =
    item.phase === 'done'
      ? item.pr?.state === 'closed'
        ? 'Closed'
        : 'Merged'
      : error && !activity
        ? 'Could not read it from GitHub'
        : !activity
          ? 'Reading…'
          : [activity.pr.isDraft ? 'Draft' : null, decision?.label, fresh ? `${fresh} new` : null, `${activity.comments.length} comment${activity.comments.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  return (
    <button className={`item ${active ? 'active' : ''}`} onClick={() => selectWorkItem(item.id)} title={item.title}>
      <i className={`status-dot ${fresh ? 'blue' : 'gray'}`} aria-label={fresh ? 'New comments since you last looked' : undefined} />
      <span>
        <span className="item-title">
          #{item.pr?.number} · {item.ticket ? `${item.ticket.identifier} · ` : ''}
          {item.title || 'Untitled work'}
        </span>
        <small className="small">{detail}</small>
      </span>
    </button>
  );
}

// ------------------------------------------------------------------ one pull request

/** The checkout's state now (uncommitted files, with what Commit needs), read again when a session's turn ends, the pull request is read, or on request. */
function useWorkGit(item: WorkItemListed) {
  const projectId = useStore((s) => s.projectId);
  const turns = useStore((s) => item.sessions.map((x) => s.statuses[x.sessionId]?.turnEndedAt ?? '').join('|'));
  const readAt = useStore((s) => s.monitor.activity[item.id]?.readAt);
  const [git, setGit] = useState<WorkGitSummary | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    void api<{ git: WorkGitSummary }>(`/projects/${projectId}/work/${item.id}?tree=1`).then((r) => alive && setGit(r.git), () => {});
    return () => {
      alive = false;
    };
  }, [projectId, item.id, turns, readAt, n]);
  return [git, () => setN((x) => x + 1)] as const;
}

function MonitorScreen({ item }: { item: WorkItemListed }) {
  const activity = useStore((s) => s.monitor.activity[item.id]);
  const error = useStore((s) => s.monitor.errors[item.id]);
  const turns = useStore((s) => item.sessions.map((x) => s.statuses[x.sessionId]?.turnEndedAt ?? '').join('|'));
  // What was new when the person opened the pull request stays marked while they look at it.
  const [seenBefore] = useState(item.monitor?.seenAt);
  const [chosen, setChosen] = useState<string[]>([]);

  // Read on opening, and again when a session's turn ends (commits change what is unpushed; GitHub is asked at most once a minute).
  useEffect(() => {
    void loadMonitor(item.id);
  }, [item.id, turns]);
  // Each read the person sees makes its comments no longer new.
  useEffect(() => {
    if (activity && document.visibilityState === 'visible') void markMonitorSeen(item.id).catch(() => {});
  }, [activity?.readAt]);

  return (
    <>
      <main className="main">
        <MonitorMain item={item} activity={activity} error={error} seenBefore={seenBefore} chosen={chosen} setChosen={setChosen} />
      </main>
      <MonitorPanel item={item} activity={activity} chosen={chosen} setChosen={setChosen} />
    </>
  );
}

function MonitorMain({ item, activity, error, seenBefore, chosen, setChosen }: { item: WorkItemListed; activity?: PrActivity; error?: string; seenBefore?: string; chosen: string[]; setChosen: (ids: string[]) => void }) {
  const hidden = useStore(hiddenAuthors);
  const [refreshing, setRefreshing] = useState(false);
  const pr = item.pr!;
  const number = activity?.pr.number ?? pr.number;
  const decision = activity?.pr.reviewDecision ? DECISION[activity.pr.reviewDecision] : undefined;
  const state = activity?.pr.state ?? pr.state ?? 'open';

  async function refresh() {
    setRefreshing(true);
    await loadMonitor(item.id, true).catch((e: Error) => toast(e.message, 'error'));
    setRefreshing(false);
  }

  const shown = (activity?.comments ?? []).filter((c) => !hidden.includes(c.author));
  const isNew = (c: PrComment) => isNewComment(c, seenBefore);
  const groups: { label: string; list: PrComment[] }[] = [
    { label: 'Unresolved threads', list: shown.filter((c) => c.thread && !c.thread.resolved) },
    { label: 'Reviews', list: shown.filter((c) => c.kind === 'review') },
    { label: 'Conversation', list: shown.filter((c) => c.kind === 'comment') },
  ];
  const resolved = shown.filter((c) => c.thread?.resolved);
  const hiddenCounts = hidden.map((a) => [a, (activity?.comments ?? []).filter((c) => c.author === a).length] as const).filter(([, n]) => n > 0);
  const add = (ids: string[]) => setChosen([...new Set([...chosen, ...ids])]);
  const unresolvedIds = groups[0].list.map((c) => c.id);
  const newIds = shown.filter(isNew).map((c) => c.id);

  return (
    <div className="system-scroll">
      <article className="system-inner review-view monitor-view">
        <div className="eyebrow muted ticket-eyebrow">
          <span>
            {PHASE_LABEL[item.phase]} · pull request #{number}
          </span>
          <span className="spacer" />
          <button className="icon-button" disabled={refreshing} title="Read the pull request from GitHub again" aria-label="Refresh" onClick={() => void refresh()}>
            <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
          </button>
        </div>
        <h1 className="ticket-title">{item.title || 'Untitled work'}</h1>
        <div className="review-meta">
          {item.ticket ? <TicketButton ticket={item.ticket} /> : null}
          <WorkTicketStatus ticket={item.ticket} refresh={item.phase} />
          <span className={`tag ${state === 'merged' ? 'green' : state === 'closed' ? 'red' : ''}`}>{state === 'merged' ? 'Merged' : state === 'closed' ? 'Closed' : activity?.pr.isDraft ? 'Draft' : 'Open'}</span>
          {decision ? <span className={`tag ${decision.tone}`}>{decision.label}</span> : null}
          <span className="review-branches">
            <code>{pr.branch}</code> → <code>{pr.base}</code>
          </span>
          <a className="link" href={pr.url} target="_blank" rel="noopener noreferrer">
            On GitHub ↗
          </a>
          <button className="link" onClick={() => openReview(item.id)} title="The change, its checks and findings, in Review">
            Change and checks
          </button>
        </div>
        <p className="small monitor-read">
          <EvidenceLabel evidence="observed" source={{ kind: 'github' }} />
          {activity ? ` · read ${relativeTime(Date.parse(activity.readAt)).toLowerCase()}` : ''} · no comments are posted from here
        </p>

        {error ? <p className="form-error">{error}</p> : null}
        {!activity && !error ? <LoaderCircle size={16} className="spin" /> : null}
        {activity?.truncated ? (
          <p className="notice">
            GitHub has more than Vactory read (the first 100 of each kind).{' '}
            <a href={pr.url} target="_blank" rel="noopener noreferrer">
              See them all on GitHub
            </a>
            .
          </p>
        ) : null}

        {activity ? (
          <div className="monitor-toolbar">
            <span className="small">{chosen.length ? `${chosen.length} chosen` : 'Choose comments for Claude'}</span>
            <button className="link" disabled={!unresolvedIds.length} onClick={() => add(unresolvedIds)}>
              Select unresolved
            </button>
            <button className="link" disabled={!newIds.length} onClick={() => add(newIds)} title="Comments since you last looked">
              Select new
            </button>
            {chosen.length ? (
              <button className="link" onClick={() => setChosen([])}>
                Clear
              </button>
            ) : null}
          </div>
        ) : null}

        {activity && !shown.length ? <p className="small">No comments{hiddenCounts.length ? ' from authors you have not hidden' : ''} yet.</p> : null}
        {groups.map((g) =>
          g.list.length ? (
            <section key={g.label} className="monitor-group">
              <p className="section-label">
                {g.label} · {g.list.length}
              </p>
              {g.list.map((c) => (
                <CommentCard key={c.id} c={c} item={item} isNew={isNew(c)} checked={chosen.includes(c.id)} onCheck={(on) => setChosen(on ? [...chosen, c.id] : chosen.filter((x) => x !== c.id))} />
              ))}
            </section>
          ) : null,
        )}
        {resolved.length ? (
          <details className="monitor-group">
            <summary className="section-label">{resolved.length} resolved</summary>
            {resolved.map((c) => (
              <CommentCard key={c.id} c={c} item={item} isNew={isNew(c)} checked={chosen.includes(c.id)} onCheck={(on) => setChosen(on ? [...chosen, c.id] : chosen.filter((x) => x !== c.id))} />
            ))}
          </details>
        ) : null}
        {hiddenCounts.length ? (
          <p className="notice">
            Hidden:{' '}
            {hiddenCounts.map(([a, n], i) => (
              <span key={a}>
                {i ? ', ' : ''}
                {a} ({n}){' '}
                <button className="link" onClick={() => void setAuthorHidden(a, false).catch((e: Error) => toast(e.message, 'error'))}>
                  Show
                </button>
              </span>
            ))}
          </p>
        ) : null}
      </article>
    </div>
  );
}

/** "app/cart.rb:42"; an outdated thread is placed by the line it was written on. */
function threadPlace(t: NonNullable<PrComment['thread']>) {
  const line = t.outdated || t.line === undefined ? t.originalLine : t.line;
  return `${t.path}${line !== undefined ? `:${line}` : ''}`;
}

function CommentCard({ c, item, isNew, checked, onCheck }: { c: PrComment; item: WorkItemListed; isNew: boolean; checked: boolean; onCheck: (on: boolean) => void }) {
  const [menu, setMenu] = useState(false);
  // The latest use per session and purpose: where this comment went.
  const uses = [...new Map((item.monitor?.used ?? []).filter((u) => u.commentId === c.id).map((u) => [`${u.purpose}:${u.sessionId}`, u] as const)).values()];
  const review = c.review ? REVIEW_STATE[c.review.state] : undefined;
  return (
    <div className={`comment-card ${checked ? 'chosen' : ''}`}>
      <div className="comment-head">
        <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={`Choose the comment from ${c.author}`} />
        {review ? <span className={`tag ${review.tone}`}>{review.label} by</span> : null}
        <b>{c.author}</b>
        {c.bot ? <span className="bot-label">Bot</span> : null}
        {c.you ? <span className="small">you</span> : null}
        {isNew ? <span className="new-label">new</span> : null}
        <span className="spacer" />
        <span className="small" title={c.createdAt}>
          {c.createdAt ? relativeTime(Date.parse(c.createdAt)) : ''}
        </span>
        <div className="menu-anchor">
          <button className="icon-button" style={{ width: 22, height: 22 }} aria-label={`More about ${c.author}`} onClick={() => setMenu(!menu)}>
            <Ellipsis size={13} />
          </button>
          {menu ? (
            <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
              <li>
                <button role="menuitem" onClick={() => (setMenu(false), void setAuthorHidden(c.author, true).catch((e: Error) => toast(e.message, 'error')))}>
                  <span>Hide comments from {c.author}</span>
                  <span className="menu-hint">In this project; you can show them again below the comments</span>
                </button>
              </li>
            </ul>
          ) : null}
        </div>
      </div>
      {c.thread ? (
        <p className="comment-where">
          <code>{threadPlace(c.thread)}</code>
          {c.thread.outdated ? <span className="tag"> outdated</span> : null}
        </p>
      ) : null}
      <CommentBody text={c.body} />
      {c.thread?.replies.map((r, i) => (
        <Reply key={i} r={r} />
      ))}
      <div className="comment-foot">
        <a className="link" href={c.url} target="_blank" rel="noopener noreferrer">
          On GitHub ↗
        </a>
        {uses.map((u) => (
          <UseMark key={`${u.purpose}:${u.sessionId}`} u={u} />
        ))}
        <CreatedTickets match={(s) => s.kind === 'comments' && s.commentIds.includes(c.id)} />
      </div>
    </div>
  );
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

function Reply({ r }: { r: PrCommentReply }) {
  return (
    <div className="comment-reply">
      <div className="comment-head">
        <b>{r.author}</b>
        {r.bot ? <span className="bot-label">Bot</span> : null}
        {r.you ? <span className="small">you</span> : null}
        <span className="spacer" />
        <span className="small" title={r.createdAt}>
          {relativeTime(Date.parse(r.createdAt))}
        </span>
      </div>
      <CommentBody text={r.body} />
    </div>
  );
}

/** A comment's text as Markdown, raw HTML reduced to its text, folded after about 12 lines (M-D11). Images stay links. */
function CommentBody({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!htmlToText(text).trim()) return null;
  const long = text.split('\n').length > 12 || text.length > 1200;
  return (
    <>
      <div className={`comment-body ${long && !open ? 'folded' : ''}`}>
        <Markdown text={text} htmlAsText />
      </div>
      {long ? (
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? 'Fold' : 'Show all'}
        </button>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ what the person does with the comments

function MonitorPanel({ item, activity, chosen, setChosen }: { item: WorkItemListed; activity?: PrActivity; chosen: string[]; setChosen: (ids: string[]) => void }) {
  const [notes, setNotes] = useState('');
  const [newSession, setNewSession] = useState(false);
  const [busy, setBusy] = useState<'address' | 'learn' | null>(null);
  const open = item.phase === 'pr';
  const [git, reloadGit] = useWorkGit(item);
  const continues = open && !newSession && item.sessions.some((s) => s.role === 'monitor');
  const where = item.checkout.kind === 'worktree' ? 'the work’s worktree' : `the project’s folder, asked first to switch to ${item.pr!.branch}`;

  async function act(kind: 'address' | 'learn') {
    setBusy(kind);
    try {
      if (kind === 'address') await addressComments(item.id, { comments: chosen, notes, newSession });
      else await learnFromComments(item.id, { comments: chosen, notes });
      setChosen([]);
      setNotes('');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <aside className="inspector" aria-label="Act on the comments">
      <div className="inspector-head">
        <h2>{open ? 'Handle the comments' : 'Learn from the comments'}</h2>
        <p className="small">{open ? 'Choose comments, add your context, and hand them to Claude. You answer the reviewers on GitHub.' : `The pull request is ${item.pr?.state ?? 'closed'}: its comments can still teach the system.`}</p>
      </div>
      <div className="panel">
        {item.phase === 'done' && item.pr?.state === 'merged' ? <MergedCard item={item} /> : null}
        <section className="card">
          <h3>{chosen.length ? `${chosen.length} comment${chosen.length === 1 ? '' : 's'} chosen` : 'No comments chosen'}</h3>
          <textarea className="field" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Your notes for Claude (optional). Start with /skill-name to use a skill." aria-label="Notes for Claude" />
          {open && item.sessions.some((s) => s.role === 'monitor') ? (
            <label className="check-line">
              <input type="checkbox" checked={newSession} onChange={(e) => setNewSession(e.target.checked)} /> In a new session
            </label>
          ) : null}
          <div className="flex comment-actions">
            <button className="secondary bordered tiny" disabled={!chosen.length || !!busy} onClick={() => void act('learn')} title="An observation in Improve, and Investigate with Claude (Plan mode) over the work, from the ticket to these comments">
              {busy === 'learn' ? <LoaderCircle size={11} className="spin" /> : <Flag size={11} />} Learn from these
            </button>
            <button
              className="secondary bordered tiny"
              disabled={!chosen.length}
              onClick={() => newTicket({ source: { kind: 'comments', workItemId: item.id, commentIds: chosen }, from: `${chosen.length === 1 ? 'A comment' : `${chosen.length} comments`} on ${item.pr?.number ? `#${item.pr.number}` : 'the pull request'}` })}
              title="A ticket of its own, for a follow-up that does not belong in this pull request"
            >
              <SquarePen size={11} /> Create ticket
            </button>
            <span className="spacer" />
            {open ? (
              <button className="primary tiny" disabled={(!chosen.length && !notes.trim()) || !!busy} onClick={() => void act('address')}>
                {busy === 'address' ? <LoaderCircle size={11} className="spin" /> : null} Address
              </button>
            ) : null}
          </div>
          {open ? (
            <p className="card-note">
              Address {continues ? 'continues this pull request’s Monitor session' : 'starts a Monitor session'} in {where}, with your notes first, then the comments quoted as review feedback. Claude commits what it changes; you push it here, below. Nothing is replied on GitHub.
            </p>
          ) : null}
          <p className="card-note">Learn from these records an observation in Improve and asks Claude, in Plan mode, where earlier in the line each comment should have been caught.</p>
        </section>
        {open ? <PushCard item={item} activity={activity} git={git} reloadGit={reloadGit} /> : null}
        {open && activity ? <MergeCard item={item} activity={activity} git={git} /> : null}
        <MonitorSessions item={item} />
      </div>
    </aside>
  );
}

/** Push (M2): git push origin <branch>, on a click, never with force. There while the pull request is open, also when there is nothing to push, so that it can be found and says so. With uncommitted files, the same click commits the ones the person ticks. */
function PushCard({ item, activity, git, reloadGit }: { item: WorkItemListed; activity?: PrActivity; git: WorkGitSummary | null; reloadGit: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const branch = item.pr!.branch;
  // Null: the pull request is read, but not whether origin has every commit. Push then finds out.
  const unpushed = activity?.unpushed;
  // In the project's folder, uncommitted files belong to the work only while its branch is checked out.
  const uncommitted = git && !git.checkedOutInstead ? git.uncommitted : [];
  const waiting = !!activity && unpushed !== 0;
  if (!activity && !uncommitted.length && !refused) return null;

  async function push() {
    setBusy(true);
    setRefused(null);
    try {
      await api(`/projects/${projectId}/work/${item.id}/monitor/push`, { method: 'POST' });
      toast(`Pushed ${branch} to origin`);
    } catch (err) {
      if (err instanceof ApiError && err.data?.code) setRefused(err.message);
      else toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
      void loadMonitor(item.id);
    }
  }

  return (
    <section className="card">
      <h3>Push</h3>
      {unpushed ? (
        <p className="small">
          {unpushed} commit{unpushed === 1 ? '' : 's'} on <code>{branch}</code> that origin does not have.
        </p>
      ) : unpushed === 0 && !uncommitted.length ? (
        <p className="small">
          Nothing to push: origin has every commit on <code>{branch}</code>.
        </p>
      ) : unpushed === null ? (
        <p className="small">Vactory cannot tell whether every commit here is on GitHub.</p>
      ) : null}
      {refused ? (
        <div className="pr-blocked push-refused">
          <p>{refused}</p>
        </div>
      ) : null}
      {uncommitted.length ? <UncommittedFiles item={item} git={git!} reload={reloadGit} push={{ run: push, waiting, busy }} /> : null}
      {uncommitted.some(canCommit) ? null : (
        <>
          <button className="primary wide" style={{ marginTop: 8 }} disabled={busy || !waiting} onClick={() => void push()}>
            {busy ? <LoaderCircle size={13} className="spin" /> : <Upload size={13} />} Push
          </button>
          <p className="card-note">
            Runs <code>git push origin {branch}</code> with your git credentials, never with force. The pull request updates on GitHub.
          </p>
        </>
      )}
    </section>
  );
}

function MonitorSessions({ item }: { item: WorkItemListed }) {
  const learned = new Set((item.monitor?.used ?? []).filter((u) => u.purpose === 'learn').map((u) => u.sessionId));
  const list = item.sessions.filter((s) => s.role === 'monitor' || (s.role === 'improve' && learned.has(s.sessionId)));
  return (
    <section className="card">
      <h3>Sessions</h3>
      {list.length === 0 ? <p className="small">None yet. Address starts a Monitor session; Learn from these starts an investigation.</p> : null}
      {[...list].reverse().map((l) => (
        <SessionLine key={l.sessionId} sessionId={l.sessionId} label={l.role === 'monitor' ? 'Monitor' : 'Learn'} createdAt={l.createdAt} />
      ))}
    </section>
  );
}
