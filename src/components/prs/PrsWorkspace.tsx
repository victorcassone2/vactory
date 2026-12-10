/**
 * PRs: the phase after the pull request. Its index page lists Mine first: the open pull requests of
 * Vactory's work, with what reviewers and checks say. Opened, one shows its conversation comments, reviews and review threads, as GitHub returned them
 * (Observed · GitHub; Vactory keeps no copy), read when PRs opens, on Refresh and every 5 minutes. The
 * person chooses comments and hands them, with their own notes, to a session for this step (Address), or
 * learns from them (Learn from these). Vactory posts no comments or reviews; Push, Mark ready for review
 * and Merge are its outward actions, each on the person's click. Below Mine, every other open pull request in
 * the repository, whoever opened it; one that is not Vactory's work opens read-only.
 */
import { Flag, GitMerge, GitPullRequest, LoaderCircle, RefreshCw, SquarePen, Upload } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { canCommit, isBotSummary, isMerged, isNewComment, newestFirst, PHASE_LABEL, reviewStatus, type CommentUse, type OpenPr, type PrActivity, type PrCheck, type PrComment, type PrCommentReply, type WorkGitSummary, type WorkItemListed } from '../../../shared/work';
import { api, ApiError } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import { addressComments, type AppState, hiddenAuthors, resolveThread, learnFromComments, loadPrActivity, loadOpenPr, loadOpenPrs, loadWork, markPrSeen, newComments, openPrsHref, pollPrs, mergedHref, setAuthorHidden, setShowMerged, showList, toast, useStore } from '../../lib/store';
import { byNewestStart, SessionLine } from '../SessionLine';
import { DetailBar, IndexEmpty, IndexGroup, IndexLoading, IndexMore, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { UncommittedFiles } from '../review/UncommittedFiles';
import { TicketButton } from '../tickets/TicketPopup';
import { WorkTicketStatus } from '../TicketStatus';
import type { DraftComment, PrReview } from '../../../shared/prReview';
import { Discussion } from './Discussion';
import { MergeCard, MergedCard } from './MergeCard';
import { MonitorCard } from '../monitor/MonitorCard';
import { FilesChanged, PrChecks, usePrReview, YourReview } from './ReviewOthers';

/** Where a pull request's review stands (shared/work.ts reviewStatus): approved by whom, changes requested by whom, or who it waits on. */
export function ReviewState({ pr, tag = false }: { pr: Parameters<typeof reviewStatus>[0]; tag?: boolean }) {
  const s = reviewStatus(pr);
  if (!s) return null;
  return tag ? (
    <span className={`tag ${s.tone}`} title={s.title}>
      {s.label}
    </span>
  ) : (
    <span className={s.tone ? `ov-${s.tone}` : ''} title={s.title}>
      {s.label}
    </span>
  );
}
export function PrsWorkspace() {
  useClock();
  const items = useStore((s) => s.work.items);
  const selected = useStore((s) => s.work.selected);
  const opening = useStore((s) => !!s.work.selected && !s.work.loaded && !s.work.error);
  const item = items.find((i) => i.id === selected && i.pr?.url);
  const openNumber = useStore((s) => s.work.openNumber);

  // The repository's list is read from GitHub each time PRs is chosen (and on Refresh).
  useEffect(() => {
    void loadWork();
    void loadOpenPrs();
  }, []);

  const list = usePrsList();
  const mergedPage = useStore((s) => s.work.mergedPage);
  if (openNumber !== null) return <OpenPrPage number={openNumber} ids={list.others.flatMap(([, prs]) => prs.map((p) => String(p.number)))} />;
  if (mergedPage && !item) return <MergedPage page={mergedPage} merged={list.merged} />;
  if (!item) return opening ? <IndexOpening /> : <PrsIndex list={list} />;
  return (
    <div className="layout page" style={{ '--inspector-width': '340px' } as CSSProperties}>
      <PrScreen key={item.id} item={item} bar={<DetailBar list="prs" ids={list.shown.map((i) => i.id)} id={item.id} />} />
    </div>
  );
}

// ------------------------------------------------------------------ the index

/** Merged pull requests shown at the end of PRs when asked for; the rest are on pages of their own. */
const LATEST = 10;
const PAGE = 25;
const mergedAt = (i: WorkItemListed) => i.history.at(-1)?.at ?? i.updatedAt;

/** Mine (`open`), then the repository's other open pull requests in their groups (`others`), then merged ones. */
function usePrsList() {
  const items = useStore((s) => s.work.items);
  const showMerged = useStore((s) => s.work.showMerged);
  const repository = useStore((s) => s.openPrs.list);
  const groups = useStore((s) => s.openPrs.groups);
  const open = items.filter((i) => i.phase === 'pr' && i.pr?.url);
  const others = byGroup((repository?.prs ?? []).filter((p) => !open.some((i) => i.pr?.url === p.url)), groups);
  // The most recently merged first.
  const merged = items.filter(isMerged).sort((a, b) => mergedAt(b).localeCompare(mergedAt(a)));
  const latest = merged.slice(0, LATEST);
  return { open, others, merged, latest, showMerged, shown: showMerged ? [...open, ...latest] : open };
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
    <IndexPage list="prs" title="Merged" lead="Pull requests merged in this project, the most recent first">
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
          <p>Pull requests merged from PRs, or on GitHub, show up here.</p>
        </IndexEmpty>
      )}
    </IndexPage>
  );
}

const MERGED_COLUMNS = { id: 'Number', title: 'Pull request', ticket: 'Ticket', review: 'Into', checks: '', comments: '', time: 'Merged' };

function PrsIndex({ list: { open, others, merged, latest, showMerged } }: { list: ReturnType<typeof usePrsList> }) {
  const seeAll = useStore((s) => mergedHref(s));
  const loaded = useStore((s) => s.work.loaded);
  const error = useStore((s) => s.work.error);
  const repository = useStore((s) => s.openPrs.list);
  const repositoryError = useStore((s) => s.openPrs.error);
  const all = repository?.prs[0]?.url.replace(/\/pull\/\d+$/, '/pulls');
  const none = !open.length && !!repository && others.every(([, prs]) => !prs.length);
  const [reading, setReading] = useState(false);
  const refresh = async () => {
    setReading(true);
    await Promise.all([loadWork(), pollPrs(), loadOpenPrs()]);
    setReading(false);
  };
  return (
    <IndexPage
      list="prs"
      lead="Your work’s pull requests first, with what reviewers and checks say; then every other open pull request in this repository"
      actions={
        <button className="icon-button" title="Read the pull requests from GitHub again" aria-label="Refresh the list" disabled={reading} onClick={() => void refresh()}>
          <RefreshCw size={14} className={reading ? 'spin' : ''} />
        </button>
      }
    >
      {error ? <p className="form-error">{error}</p> : null}
      {!loaded ? (
        error ? null : <IndexLoading />
      ) : (
        <>
          {open.length ? (
            <IndexGroup name="Mine" heading count={open.length} columns={COLUMNS}>
              {open.map((i) => (
                <PrRow key={i.id} item={i} />
              ))}
            </IndexGroup>
          ) : null}
          {/* Anyone's, in the repository: columns of their own. */}
          <div className="open-prs">
            {repositoryError ? <p className="form-error">{repositoryError}</p> : null}
            {!repository
              ? repositoryError
                ? null
                : <IndexLoading />
              : others.map(([name, prs]) =>
                  prs.length ? (
                    <IndexGroup key={name} name={name} heading count={prs.length} columns={OPEN_COLUMNS}>
                      {prs.map((pr) => (
                        <OpenPrRow key={pr.number} pr={pr} />
                      ))}
                    </IndexGroup>
                  ) : null,
                )}
            {repository?.more ? (
              <p className="index-note">
                Only the 100 most recently opened are listed.{' '}
                <a href={all} target="_blank" rel="noopener noreferrer">
                  See them all on GitHub ↗
                </a>
              </p>
            ) : null}
          </div>
          {none ? (
            <IndexEmpty icon={GitPullRequest} title="No open pull requests">
              <p>Create one from Review. Its review comments then show up here, from people and from bots: address them in a session, learn from them, and merge when it is ready.</p>
              <button className="secondary bordered" onClick={() => showList('review')}>
                Open Review
              </button>
            </IndexEmpty>
          ) : null}
          {/* Out of sight until asked for, and again the next time PRs is chosen. */}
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
  const activity = useStore((s) => s.prs.activity[item.id]);
  const error = useStore((s) => s.prs.errors[item.id]);
  const fresh = useStore((s) => (item.phase === 'pr' ? newComments(s, item).length : 0));
  const title = item.title || 'Untitled work';
  // When it was opened; for a merged one, when that was. A pull request can go back to Review and return.
  const at = item.history.findLast((h) => h.phase === item.phase)?.at ?? item.updatedAt;
  return (
    <IndexRow list="prs" id={item.id} title={title}>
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
  return <ReviewState pr={pr} />;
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
  const readAt = useStore((s) => s.prs.activity[item.id]?.readAt);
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

function PrScreen({ item, bar }: { item: WorkItemListed; bar: ReactNode }) {
  const activity = useStore((s) => s.prs.activity[item.id]);
  const error = useStore((s) => s.prs.errors[item.id]);
  const turns = useStore((s) => item.sessions.map((x) => s.statuses[x.sessionId]?.turnEndedAt ?? '').join('|'));
  // What was new when the person opened the pull request stays marked while they look at it.
  const [seenBefore] = useState(item.prComments?.seenAt);
  const [chosen, setChosen] = useState<string[]>([]);

  // Read on opening, and again when a session's turn ends (commits change what is unpushed; GitHub is asked at most once a minute).
  useEffect(() => {
    void loadPrActivity(item.id);
  }, [item.id, turns]);
  // Each read the person sees makes its comments no longer new.
  useEffect(() => {
    if (activity && document.visibilityState === 'visible') void markPrSeen(item.id).catch(() => {});
  }, [activity?.readAt]);

  return (
    <>
      <main className="main">
        {bar}
        <PrMain item={item} activity={activity} error={error} seenBefore={seenBefore} chosen={chosen} setChosen={setChosen} />
      </main>
      <PrPanel item={item} activity={activity} chosen={chosen} setChosen={setChosen} />
    </>
  );
}

function PrMain({ item, activity, error, seenBefore, chosen, setChosen }: { item: WorkItemListed; activity?: PrActivity; error?: string; seenBefore?: string; chosen: string[]; setChosen: (ids: string[]) => void }) {
  const hidden = useStore(hiddenAuthors);
  const [refreshing, setRefreshing] = useState(false);
  const pr = item.pr!;
  const number = activity?.pr.number ?? pr.number;
  const state = activity?.pr.state ?? pr.state ?? 'open';

  async function refresh() {
    setRefreshing(true);
    await loadPrActivity(item.id, true).catch((e: Error) => toast(e.message, 'error'));
    setRefreshing(false);
  }

  const { shown, unresolved } = commentGroups(activity?.comments ?? [], hidden);
  const isNewMessage = (m: { you: boolean; createdAt: string }) => !m.you && (!seenBefore || Date.parse(m.createdAt) > Date.parse(seenBefore));
  const add = (ids: string[]) => setChosen([...new Set([...chosen, ...ids])]);
  const unresolvedIds = unresolved.map((c) => c.id);
  const newIds = shown.filter((c) => isNewComment(c, seenBefore)).map((c) => c.id);

  return (
    <div className="system-scroll">
      <article className="system-inner review-view prs-view">
        <div className="eyebrow muted ticket-eyebrow">
          <span>
            {item.phase === 'pr' ? 'Pull request' : `${PHASE_LABEL[item.phase]} · pull request`} #{number}
          </span>
          <span className="review-branches eyebrow-branches">
            <code>{pr.branch}</code> → <code>{pr.base}</code>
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
          {activity && state === 'open' && !activity.pr.isDraft ? <ReviewState pr={activity.pr} tag /> : null}
          <a className="link" href={pr.url} target="_blank" rel="noopener noreferrer">
            On GitHub ↗
          </a>
        </div>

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
          <div className="prs-toolbar">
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

        {activity ? <PrComments comments={activity.comments} isNew={isNewMessage} used={item.prComments?.used} chosen={chosen} setChosen={setChosen} onResolve={item.phase === 'pr' ? (c, resolved) => resolveThread(item.id, c.id, resolved) : undefined} /> : null}
      </article>
    </div>
  );
}

/** The comments shown, from authors not hidden: the discussion in its groups first, what bots say about the whole pull request last. */
function commentGroups(comments: PrComment[], hidden: string[]) {
  const shown = newestFirst(comments.filter((c) => !hidden.includes(c.author)));
  const said = shown.filter((c) => !isBotSummary(c));
  const unresolved = said.filter((c) => c.thread && !c.thread.resolved);
  const groups: { label: string; list: PrComment[]; folded?: true }[] = [
    { label: 'Unresolved', list: unresolved },
    { label: 'Comments', list: said.filter((c) => !c.thread) },
    { label: 'Resolved', list: said.filter((c) => c.thread?.resolved), folded: true },
  ];
  return { shown, unresolved, groups, summaries: shown.filter(isBotSummary) };
}

/**
 * A pull request's comments as discussions, in their groups; bots' summaries folded; and whose are hidden. With
 * `setChosen` (the pull request of a piece of work), each can be chosen for Claude.
 */
function PrComments({ comments, isNew, used, chosen = [], setChosen, onResolve }: { comments: PrComment[]; isNew: (m: PrCommentReply) => boolean; used?: CommentUse[]; chosen?: string[]; setChosen?: (ids: string[]) => void; onResolve?: (c: PrComment, resolved: boolean) => Promise<void> }) {
  const hidden = useStore(hiddenAuthors);
  const [summariesShown, setSummariesShown] = useState(false);
  const { shown, groups, summaries } = commentGroups(comments, hidden);
  const hiddenCounts = hidden.map((a) => [a, comments.filter((c) => c.author === a).length] as const).filter(([, n]) => n > 0);
  const card = (c: PrComment, folded = false) => (
    <Discussion key={c.id} c={c} used={used} isNew={isNew} startFolded={folded} checked={chosen.includes(c.id)} onCheck={setChosen && ((on) => setChosen(on ? [...chosen, c.id] : chosen.filter((x) => x !== c.id)))} onResolve={c.thread && onResolve ? (resolved) => onResolve(c, resolved) : undefined} />
  );
  return (
    <>
      {!shown.length ? <p className="small">No comments{hiddenCounts.length ? ' from authors you have not hidden' : ''} yet.</p> : null}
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
    </>
  );
}

// ------------------------------------------------------------------ what the person does with the comments

function PrPanel({ item, activity, chosen, setChosen }: { item: WorkItemListed; activity?: PrActivity; chosen: string[]; setChosen: (ids: string[]) => void }) {
  const [notes, setNotes] = useState('');
  const [newSession, setNewSession] = useState(false);
  const [busy, setBusy] = useState<'address' | 'learn' | null>(null);
  const open = item.phase === 'pr';
  const [git, reloadGit] = useWorkGit(item);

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
    <aside className="inspector" aria-label="The pull request">
      <div className="panel">
        {item.phase === 'done' && item.pr?.state === 'merged' ? <MergedCard item={item} /> : null}
        <MonitorCard itemId={item.id} phase={item.phase} />
        {open && activity ? <MergeCard item={item} activity={activity} git={git} /> : null}
        {open && !activity ? (
          <section className="card">
            <h3>Merge</h3>
            <button className="primary wide" disabled>
              <GitMerge size={13} /> Merge into {item.pr!.base}
            </button>
            <p className="small">Reading from GitHub…</p>
          </section>
        ) : null}
        <section className="card">
          <h3>{chosen.length ? `${chosen.length} comment${chosen.length === 1 ? '' : 's'} chosen` : 'No comments chosen'}</h3>
          <textarea className="field" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes for Claude (optional)" aria-label="Notes for Claude" />
          {open && item.sessions.some((s) => s.role === 'pr') ? (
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
        </section>
        {open ? <PushCard item={item} activity={activity} git={git} reloadGit={reloadGit} /> : null}
        <PrSessions item={item} />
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
      await api(`/projects/${projectId}/work/${item.id}/pr/push`, { method: 'POST' });
      toast(`Pushed ${branch} to origin`);
    } catch (err) {
      if (err instanceof ApiError && err.data?.code) setRefused(err.message);
      else toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
      void loadPrActivity(item.id);
    }
  }

  return (
    <section className="card">
      <h3>Push</h3>
      {unpushed ? (
        <p className="small">
          {unpushed} commit{unpushed === 1 ? '' : 's'} to push
        </p>
      ) : unpushed === 0 && !uncommitted.length ? (
        <p className="small">Nothing to push</p>
      ) : null}
      {refused ? (
        <div className="pr-blocked push-refused">
          <p>{refused}</p>
        </div>
      ) : null}
      {uncommitted.length ? <UncommittedFiles item={item} git={git!} reload={reloadGit} push={{ run: push, waiting, busy }} /> : null}
      {uncommitted.some(canCommit) ? null : (
        <>
          <button className="primary wide" style={{ marginTop: 8 }} disabled={busy || !waiting} onClick={() => void push()} title={`git push origin ${branch}, never with force`}>
            {busy ? <LoaderCircle size={13} className="spin" /> : <Upload size={13} />} Push
          </button>
        </>
      )}
    </section>
  );
}

function PrSessions({ item }: { item: WorkItemListed }) {
  const learned = new Set((item.prComments?.used ?? []).filter((u) => u.purpose === 'learn').map((u) => u.sessionId));
  const list = item.sessions.filter((s) => s.role === 'pr' || (s.role === 'improve' && learned.has(s.sessionId)));
  return (
    <section className="card">
      <h3>Sessions</h3>
      {list.length === 0 ? <p className="small">None yet.</p> : null}
      {byNewestStart(list).map((l) => (
        <SessionLine key={l.sessionId} sessionId={l.sessionId} label={l.role === 'pr' ? 'PR' : 'Learn'} createdAt={l.createdAt} />
      ))}
    </section>
  );
}

// ------------------------------------------------------------------ below Mine: every other open pull request in the repository

type Groups = AppState['openPrs']['groups'];

/**
 * Requested from you (GitHub asks the person, or their team), Reviewing (drafts, or checks since the last
 * submission, R-D9), Ready for review, Drafts: the order of the list, and of the arrows on a pull request's
 * page. A pull request is in the first group it fits; only its place changes.
 */
function byGroup(prs: OpenPr[], groups: Groups) {
  const requested = prs.filter((p) => groups?.requested?.includes(p.number));
  const reviewing = prs.filter((p) => !requested.includes(p) && groups?.reviewing.includes(p.number));
  const rest = prs.filter((p) => !requested.includes(p) && !reviewing.includes(p));
  return [
    ['Requested from you', requested],
    ['Reviewing', reviewing],
    ['Ready for review', rest.filter((p) => !p.isDraft)],
    ['Drafts', rest.filter((p) => p.isDraft)],
  ] as const;
}

const OPEN_COLUMNS = { id: 'Number', title: 'Pull request', author: 'Author', review: 'Review', time: 'Opened' };

function OpenPrRow({ pr }: { pr: OpenPr }) {
  const to = useStore((s) => openPrsHref(s, pr.number));
  return (
    <IndexRow list="prs" id={String(pr.number)} to={to} title={pr.title}>
      <span className="c-id">#{pr.number}</span>
      <span className="c-title">
        <b>{pr.title || 'Untitled'}</b>
      </span>
      <span className="c-author">{pr.you ? 'You' : pr.author}</span>
      <span className="c-review">{pr.isDraft ? null : <ReviewState pr={pr} />}</span>
      <span className="c-time">{relativeTime(Date.parse(pr.createdAt))}</span>
    </IndexRow>
  );
}

/**
 * One open pull request. Vactory's own work opens as it does in Mine, with everything that can be done
 * there; anyone else's, read-only. Which one it is waits for the list (or the read) and the work.
 * `ids`: the pull requests below Mine, in the list's order, for the arrows.
 */
function OpenPrPage({ number, ids }: { number: number; ids: string[] }) {
  const list = useStore((s) => s.openPrs.list);
  const listError = useStore((s) => s.openPrs.error);
  const read = useStore((s) => s.openPrs.activity[number]);
  const workKnown = useStore((s) => s.work.loaded || !!s.work.error);
  const href = useStore((s) => openPrsHref(s));
  const url = list?.prs.find((p) => p.number === number)?.url ?? read?.pr.url;
  const item = useStore((s) => (url ? s.work.items.find((i) => i.pr?.url === url) : undefined));
  const bar = <DetailBar list="prs" href={href} ids={ids} id={String(number)} />;
  if (!workKnown || (!list && !listError && !read)) return <IndexOpening />;
  if (item)
    return (
      <div className="layout page" style={{ '--inspector-width': '340px' } as CSSProperties}>
        <PrScreen key={item.id} item={item} bar={bar} />
      </div>
    );
  return <OpenPrScreen key={number} number={number} bar={bar} />;
}

/**
 * Someone else's pull request: its state and comments (Conversation), its change at the commit reviewed
 * (Files changed), the person's checks of it (Checks), and Your review, which Submit review posts to GitHub.
 * Nothing is new here: Vactory does not keep when the person last looked.
 */
function OpenPrScreen({ number, bar }: { number: number; bar: ReactNode }) {
  const read = useStore((s) => s.openPrs.activity[number]);
  const error = useStore((s) => s.openPrs.errors[number]);
  const listed = useStore((s) => s.openPrs.list?.prs.find((p) => p.number === number));
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<'conversation' | 'files' | 'checks'>('conversation');
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  const rv = usePrReview(number);
  const [summary, setSummary] = useState('');
  const savedSummary = rv.review?.summary;
  // The text as last saved, once the review is read; what the person types meanwhile stays theirs.
  useEffect(() => {
    if (savedSummary !== undefined) setSummary((cur) => cur || savedSummary);
  }, [savedSummary]);
  useEffect(() => {
    void loadOpenPr(number);
  }, [number]);

  async function refresh() {
    setRefreshing(true);
    await Promise.all([loadOpenPr(number, true).catch((e: Error) => toast(e.message, 'error')), rv.load(true)]);
    setRefreshing(false);
  }

  /** A check's proposal for the review as a whole goes into the text, saved at once. */
  async function addToSummary(text: string) {
    const next = summary.trim() ? `${summary.trim()}\n\n${text}` : text;
    setSummary(next);
    if (rv.changes) {
      const r = await api<PrReview | null>(`${rv.base}/review/summary`, { method: 'PUT', body: { head: rv.changes.head, summary: next } });
      if (r) rv.setReview(r);
    }
  }

  function goToDraft(d: DraftComment) {
    setTab('files');
    if (!openFiles.includes(d.path)) setOpenFiles([...openFiles, d.path]);
    setTimeout(() => document.getElementById(`draft-${d.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
  }

  const pr = read?.pr;
  const state = pr?.state ?? 'open';
  const url = pr?.url ?? listed?.url;
  const author = pr?.author ?? listed?.author;
  const branch = pr?.branch ?? listed?.branch;
  const base = pr?.base ?? listed?.base;
  const files = rv.changes?.files.length;
  const checks = rv.review?.checks.length ?? 0;
  return (
    <div className="layout page" style={{ '--inspector-width': '340px' } as CSSProperties}>
      <main className="main">
        {bar}
        <div className="system-scroll">
          <article className="system-inner review-view prs-view">
            <div className="eyebrow muted ticket-eyebrow">
              <span>Pull request #{number}</span>
              {branch ? (
                <span className="review-branches eyebrow-branches">
                  <code>{branch}</code> → <code>{base}</code>
                </span>
              ) : null}
              <span className="spacer" />
              <button className="icon-button" disabled={refreshing} title="Read the pull request from GitHub again" aria-label="Refresh" onClick={() => void refresh()}>
                <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
              </button>
            </div>
            <h1 className="ticket-title">{pr?.title ?? listed?.title ?? `#${number}`}</h1>
            <div className="review-meta">
              <span className={`tag ${state === 'merged' ? 'green' : state === 'closed' ? 'red' : ''}`}>{state === 'merged' ? 'Merged' : state === 'closed' ? 'Closed' : (pr?.isDraft ?? listed?.isDraft) ? 'Draft' : 'Open'}</span>
              {pr && state === 'open' && !pr.isDraft ? <ReviewState pr={pr} tag /> : null}
              {author ? <span className="small">by {listed?.you ? 'you' : author}</span> : null}
              {url ? (
                <a className="link" href={url} target="_blank" rel="noopener noreferrer">
                  On GitHub ↗
                </a>
              ) : null}
            </div>
            {read?.pr.pendingReview ? <p className="notice">You have a review of this pull request pending on GitHub, started on the website. Submit or discard it there before you submit one from here.</p> : null}
            <div className="tabs pr-tabs" role="tablist" aria-label="The pull request">
              {(
                [
                  ['conversation', 'Conversation'],
                  ['files', `Files changed${files !== undefined ? ` (${files})` : ''}`],
                  ['checks', `Checks${checks ? ` (${checks})` : ''}`],
                ] as const
              ).map(([id, label]) => (
                <button key={id} role="tab" aria-selected={tab === id} className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
                  {label}
                </button>
              ))}
            </div>
            {tab === 'conversation' ? (
              <>
                {error ? <p className="form-error">{error}</p> : null}
                {!read && !error ? <LoaderCircle size={16} className="spin" /> : null}
                {read?.truncated ? (
                  <p className="notice">
                    GitHub has more than Vactory read (the first 100 of each kind).{' '}
                    <a href={read.pr.url} target="_blank" rel="noopener noreferrer">
                      See them all on GitHub
                    </a>
                    .
                  </p>
                ) : null}
                {read ? <PrComments comments={read.comments} isNew={() => false} /> : null}
              </>
            ) : tab === 'files' ? (
              <FilesChanged rv={rv} read={read} open={openFiles} setOpen={setOpenFiles} />
            ) : (
              <PrChecks rv={rv} onSummary={(t) => void addToSummary(t).catch((e: Error) => toast(e.message, 'error'))} />
            )}
          </article>
        </div>
      </main>
      <YourReview number={number} rv={rv} read={read} mine={!!listed?.you} summary={summary} setSummary={setSummary} onGo={goToDraft} />
    </div>
  );
}
