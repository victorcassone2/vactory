/**
 * Monitor: the phase after the pull request. The index page lists the open ones, with what reviewers and
 * checks say. Opened, a pull request shows its conversation comments, reviews and review threads,
 * as GitHub returned them (Observed · GitHub; Vactory keeps no copy), read when Monitor opens, on
 * Refresh and every 5 minutes. The person chooses comments and hands them, with their own notes, to a
 * session for this step (Address), or learns from them (Learn from these). Vactory posts no comments or
 * reviews; Push, Mark ready for review and Merge are its outward actions, each on the person's click.
 */
import { Flag, GitPullRequest, LoaderCircle, RefreshCw, SquarePen, Upload } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { canCommit, isBotSummary, isMerged, isNewComment, PHASE_LABEL, type PrActivity, type PrCheck, type PrComment, type WorkGitSummary, type WorkItemListed } from '../../../shared/work';
import { api, ApiError } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import { addressComments, hiddenAuthors, learnFromComments, loadMonitor, loadWork, markMonitorSeen, newComments, openReview, pollMonitor, mergedHref, setAuthorHidden, setShowMerged, showList, toast, useStore } from '../../lib/store';
import { SessionLine } from '../SessionLine';
import { DetailBar, IndexEmpty, IndexGroup, IndexLoading, IndexMore, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { UncommittedFiles } from '../review/UncommittedFiles';
import { TicketButton } from '../tickets/TicketPopup';
import { WorkTicketStatus } from '../TicketStatus';
import { EvidenceLabel } from '../viz/Evidence';
import { Discussion } from './Discussion';
import { MergeCard, MergedCard } from './MergeCard';

/** A pull request's review decision, as GitHub reports it. */
export const DECISION: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: 'Approved', tone: 'green' },
  CHANGES_REQUESTED: { label: 'Changes requested', tone: 'red' },
  REVIEW_REQUIRED: { label: 'Review required', tone: '' },
};
export function MonitorWorkspace() {
  useClock();
  const items = useStore((s) => s.work.items);
  const selected = useStore((s) => s.work.selected);
  const opening = useStore((s) => !!s.work.selected && !s.work.loaded && !s.work.error);
  const item = items.find((i) => i.id === selected && i.pr?.url);

  useEffect(() => {
    void loadWork();
  }, []);

  const list = useMonitorList();
  const mergedPage = useStore((s) => s.work.mergedPage);
  if (mergedPage && !item) return <MergedPage page={mergedPage} merged={list.merged} />;
  if (!item) return opening ? <IndexOpening /> : <MonitorIndex list={list} />;
  return (
    <div className="layout page" style={{ '--inspector-width': '340px' } as CSSProperties}>
      <MonitorScreen key={item.id} item={item} bar={<DetailBar list="monitor" ids={list.shown.map((i) => i.id)} id={item.id} />} />
    </div>
  );
}

// ------------------------------------------------------------------ the index

/** Merged pull requests shown in Monitor's list when asked for; the rest are on pages of their own. */
const LATEST = 10;
const PAGE = 25;
const mergedAt = (i: WorkItemListed) => i.history.at(-1)?.at ?? i.updatedAt;

function useMonitorList() {
  const items = useStore((s) => s.work.items);
  const showMerged = useStore((s) => s.work.showMerged);
  const open = items.filter((i) => i.phase === 'pr' && i.pr?.url);
  // The most recently merged first.
  const merged = items.filter(isMerged).sort((a, b) => mergedAt(b).localeCompare(mergedAt(a)));
  const latest = merged.slice(0, LATEST);
  return { open, merged, latest, showMerged, shown: showMerged ? [...open, ...latest] : open };
}

const COLUMNS = { id: 'Number', title: 'Pull request', ticket: 'Ticket', review: 'Review', checks: 'Checks', comments: 'Comments', time: 'Opened' };

/** Every merged pull request, the most recent first, a page at a time. */
function MergedPage({ page, merged }: { page: number; merged: WorkItemListed[] }) {
  const pages = Math.max(1, Math.ceil(merged.length / PAGE));
  const at = Math.min(page, pages);
  const from = (at - 1) * PAGE;
  const list = merged.slice(from, from + PAGE);
  const newer = useStore((s) => mergedHref(s, at - 1));
  const older = useStore((s) => mergedHref(s, at + 1));
  return (
    <IndexPage list="monitor" title="Merged" lead="Pull requests merged in this project, the most recent first">
      {list.length ? (
        <>
          <IndexGroup name="Merged" columns={MERGED_COLUMNS}>
            {list.map((i) => (
              <PrRow key={i.id} item={i} into />
            ))}
          </IndexGroup>
          {pages > 1 ? (
            <nav className="index-pages" aria-label="Pages">
              {at > 1 ? <a href={newer}>‹ Newer</a> : <span />}
              <span className="small">
                {from + 1}–{from + list.length} of {merged.length}
              </span>
              {at < pages ? <a href={older}>Older ›</a> : <span />}
            </nav>
          ) : null}
        </>
      ) : (
        <IndexEmpty icon={GitPullRequest} title="Nothing merged yet">
          <p>Pull requests merged from Monitor, or on GitHub, show up here.</p>
        </IndexEmpty>
      )}
    </IndexPage>
  );
}

const MERGED_COLUMNS = { id: 'Number', title: 'Pull request', ticket: 'Ticket', review: 'Into', checks: '', comments: '', time: 'Merged' };

function MonitorIndex({ list: { open, merged, latest, showMerged } }: { list: ReturnType<typeof useMonitorList> }) {
  const seeAll = useStore((s) => mergedHref(s));
  const loaded = useStore((s) => s.work.loaded);
  const error = useStore((s) => s.work.error);
  const [reading, setReading] = useState(false);
  const refresh = async () => {
    setReading(true);
    await Promise.all([loadWork(), pollMonitor()]);
    setReading(false);
  };
  return (
    <IndexPage
      list="monitor"
      lead="Open pull requests, and what their reviewers and checks say"
      actions={
        open.length ? (
          <button className="icon-button" title="Read the pull requests from GitHub again" aria-label="Refresh the list" disabled={reading} onClick={() => void refresh()}>
            <RefreshCw size={14} className={reading ? 'spin' : ''} />
          </button>
        ) : null
      }
    >
      {error ? <p className="form-error">{error}</p> : null}
      {!loaded ? (
        error ? null : <IndexLoading />
      ) : (
        <>
          {open.length ? (
            <IndexGroup name="Open" columns={COLUMNS}>
              {open.map((i) => (
                <PrRow key={i.id} item={i} />
              ))}
            </IndexGroup>
          ) : (
            <IndexEmpty icon={GitPullRequest} title="No open pull requests">
              <p>Create one from Review. Its review comments then show up here, from people and from bots: address them in a session, learn from them, and merge when it is ready.</p>
              <button className="secondary bordered" onClick={() => showList('review')}>
                Open Review
              </button>
            </IndexEmpty>
          )}
          {/* Out of sight until asked for, and again the next time Monitor is chosen. */}
          {merged.length ? (
            <section className="index-group" aria-label="Merged">
              <IndexMore name="Merged" open={showMerged} toggle={() => setShowMerged(!showMerged)} />
              {showMerged ? (
                <div className="index-card">
                  {latest.map((i) => (
                    <PrRow key={i.id} item={i} />
                  ))}
                </div>
              ) : null}
              {showMerged && merged.length > latest.length ? (
                <a className="link-button index-see-all" href={seeAll}>
                  See all merged pull requests →
                </a>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </IndexPage>
  );
}

/** `into`: among merged ones only, where the outcome would say the same each time; the branch it went into instead. */
function PrRow({ item, into = false }: { item: WorkItemListed; into?: boolean }) {
  const activity = useStore((s) => s.monitor.activity[item.id]);
  const error = useStore((s) => s.monitor.errors[item.id]);
  const fresh = useStore((s) => (item.phase === 'pr' ? newComments(s, item).length : 0));
  const title = item.title || 'Untitled work';
  // When it was opened; for a merged one, when that was. A pull request can go back to Review and return.
  const at = item.history.findLast((h) => h.phase === item.phase)?.at ?? item.updatedAt;
  return (
    <IndexRow list="monitor" id={item.id} title={title}>
      <span className="c-id">{item.pr?.number ? `#${item.pr.number}` : null}</span>
      <span className="c-title">
        {fresh ? <i className="status-dot blue" role="img" aria-label="New comments since you last looked" /> : null}
        <b>{title}</b>
        {activity?.unpushed && item.phase === 'pr' ? <span className="index-chip amber">{activity.unpushed} not pushed</span> : null}
      </span>
      <span className="c-ticket">{item.ticket?.identifier}</span>
      {item.phase === 'done' ? (
        <span className="c-outcome">{into ? item.pr?.base : 'Merged'}</span>
      ) : !activity ? (
        <span className="c-outcome">{error ? 'Could not read it from GitHub' : 'Reading from GitHub…'}</span>
      ) : (
        <>
          <span className="c-review">
            <Decision pr={activity.pr} />
          </span>
          <span className="c-checks">
            <CheckSummary checks={activity.merge.checks} />
          </span>
          <span className="c-comments">
            {activity.comments.length || null}
            {fresh ? <span className="ov-blue">{fresh} new</span> : null}
          </span>
        </>
      )}
      <span className="c-time">{relativeTime(Date.parse(at))}</span>
    </IndexRow>
  );
}

function Decision({ pr }: { pr: PrActivity['pr'] }) {
  if (pr.isDraft) return <>Draft</>;
  const d = pr.reviewDecision ? DECISION[pr.reviewDecision] : undefined;
  return d ? <span className={d.tone ? `ov-${d.tone}` : ''}>{d.label}</span> : null;
}

/** The worst of the checks on the latest commit: what failed, else what still runs, else that they passed. */
function CheckSummary({ checks }: { checks: PrCheck[] }) {
  const n = (state: PrCheck['state']) => checks.filter((c) => c.state === state).length;
  if (n('failed')) return <span className="ov-red">✗ {n('failed')} failed</span>;
  if (n('running')) return <span>○ {n('running')} running</span>;
  return n('passed') ? <span className="ov-green">✓ Passed</span> : null;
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

function MonitorScreen({ item, bar }: { item: WorkItemListed; bar: ReactNode }) {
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
        {bar}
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

  const [summariesShown, setSummariesShown] = useState(false);
  const shown = (activity?.comments ?? []).filter((c) => !hidden.includes(c.author));
  const isNew = (c: PrComment) => isNewComment(c, seenBefore);
  const isNewMessage = (m: { you: boolean; createdAt: string }) => !m.you && (!seenBefore || Date.parse(m.createdAt) > Date.parse(seenBefore));
  // The discussion first; what bots say about the whole pull request last, folded.
  const said = shown.filter((c) => !isBotSummary(c));
  const unresolved = said.filter((c) => c.thread && !c.thread.resolved);
  const groups: { label: string; list: PrComment[]; folded?: true }[] = [
    { label: 'Unresolved', list: unresolved },
    { label: 'Comments', list: said.filter((c) => !c.thread) },
    { label: 'Resolved', list: said.filter((c) => c.thread?.resolved), folded: true },
  ];
  const summaries = shown.filter(isBotSummary);
  const hiddenCounts = hidden.map((a) => [a, (activity?.comments ?? []).filter((c) => c.author === a).length] as const).filter(([, n]) => n > 0);
  const add = (ids: string[]) => setChosen([...new Set([...chosen, ...ids])]);
  const unresolvedIds = unresolved.map((c) => c.id);
  const newIds = shown.filter(isNew).map((c) => c.id);
  const card = (c: PrComment, folded = false) => (
    <Discussion key={c.id} c={c} item={item} isNew={isNewMessage} startFolded={folded} checked={chosen.includes(c.id)} onCheck={(on) => setChosen(on ? [...chosen, c.id] : chosen.filter((x) => x !== c.id))} />
  );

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
            <section key={g.label} className="discussion-group" aria-label={g.label}>
              <h2 className="index-group-head">{g.label}</h2>
              {g.list.map((c) => card(c, g.folded))}
            </section>
          ) : null,
        )}
        {summaries.length ? (
          <section className="discussion-group" aria-label="Summaries from bots">
            <IndexMore name="Summaries from bots" open={summariesShown} toggle={() => setSummariesShown(!summariesShown)} title="What review bots and integrations say about the whole pull request" />
            {summariesShown ? summaries.map((c) => card(c, true)) : null}
          </section>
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
