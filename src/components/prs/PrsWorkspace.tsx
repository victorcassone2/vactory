/**
 * PRs: the phase after the pull request. Its index page lists Mine first: the open pull requests of
 * Vactory's work, with what reviewers and checks say. Opened, one shows its conversation comments, reviews and review threads, as GitHub returned them
 * (Observed · GitHub; Vactory keeps no copy), read when PRs opens, on Refresh and every 5 minutes. The
 * person chooses comments and hands them, with their own notes, to a session for this step (Address), or
 * learns from them (Learn from these). Vactory posts no comments or reviews; Push, Mark ready for review
 * and Merge are its outward actions, each on the person's click. Below Mine, every other open pull request in
 * the repository, whoever opened it; one that is not Vactory's work opens read-only.
 */
import { Check, GitPullRequest, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { isBotSummary, isMerged, isNewComment, newestFirst, PHASE_LABEL, prNextStep, reviewStatus, type CommentUse, type OpenPr, type AddressedReport, type CommitInfo, type PrActivity, type PrCheck, type PrComment, type PrCommentReply, type WorkGitSummary, type WorkItem, type WorkItemListed } from '../../../shared/work';
import { api, ApiError } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime, shortAge } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import { addressComments, type AppState, goToSession, hiddenAuthors, upsertWorkItem, resolveThread, learnFromComments, loadPrActivity, loadOpenPr, loadOpenPrs, loadWork, markPrSeen, newComments, openPrsHref, pollPrs, mergedHref, setAuthorHidden, setShowMerged, showList, toast, useStore } from '../../lib/store';
import { DetailBar, IndexEmpty, IndexGroup, IndexLoading, IndexMore, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { SelectionBar, Sheet } from '../Sheet';
import { UncommittedFiles } from '../review/UncommittedFiles';
import { NextStepText, useWorkChanges } from '../review/ReviewWorkspace';
import { PrWork } from './PrWork';
import { isWorking } from '../../../shared/session';
import { TicketButton } from '../tickets/TicketPopup';
import { WorkTicketStatus } from '../TicketStatus';
import type { DraftComment, PrReview } from '../../../shared/prReview';
import { Discussion, outcomeFor, type Feedback } from './Discussion';
import { MergeCard, MergedCard } from './MergeCard';
import { MonitorCard } from '../monitor/MonitorCard';
import { FilesChanged, PrChecks, ReviewCommitStatus, usePrReview, YourReview } from './ReviewOthers';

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

const COLUMNS = { id: 'Number', title: 'Pull request', next: 'Next step', ticket: 'Ticket', checks: 'CI', time: 'Opened' };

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

const MERGED_COLUMNS = { id: 'Number', title: 'Pull request', next: 'Into', ticket: 'Ticket', checks: '', time: 'Merged' };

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

/**
 * One of Mine: its next step, written out (shared/work.ts prNextStep), its ticket, and CI in a mark. `into`:
 * among merged ones only, where the outcome would say the same each time; the branch it went into instead.
 */
function PrRow({ item, into = false }: { item: WorkItemListed; into?: boolean }) {
  const activity = useStore((s) => s.prs.activity[item.id]);
  const error = useStore((s) => s.prs.errors[item.id]);
  const fresh = useStore((s) => (item.phase === 'pr' ? newComments(s, item).length : 0));
  const working = useStore((s) => item.sessions.filter((x) => x.role !== 'improve' && s.statuses[x.sessionId] && (isWorking(s.statuses[x.sessionId].status) || s.statuses[x.sessionId].background)).length);
  const title = item.title || 'Untitled work';
  // When it was opened; for a merged one, when that was. A pull request can go back to Review and return.
  const at = item.history.findLast((h) => h.phase === item.phase)?.at ?? item.updatedAt;
  return (
    <IndexRow list="prs" id={item.id} title={title}>
      <span className="c-id">{item.pr?.number ? `#${item.pr.number}` : null}</span>
      <span className="c-title">
        {fresh ? <i className="status-dot blue" role="img" aria-label={`${fresh} new comment${fresh === 1 ? '' : 's'} since you last looked`} /> : null}
        <b>{title}</b>
      </span>
      <span className="c-next">
        {item.phase === 'done' ? (
          into ? (
            item.pr?.base
          ) : (
            'Merged'
          )
        ) : !activity ? (
          <span className="muted">{error ? 'Could not read it from GitHub' : 'Reading from GitHub…'}</span>
        ) : (
          <NextStepText step={prNextStep(activity, { uncommitted: 0, working, sent: (item.prComments?.used ?? []).filter((u) => u.purpose === 'address').map((u) => u.commentId) })} />
        )}
      </span>
      <span className="c-ticket">{item.ticket?.identifier}</span>
      <span className="c-checks">{activity && item.phase === 'pr' ? <CiMark checks={activity.merge.checks} /> : null}</span>
      <span className="c-time">{relativeTime(Date.parse(at))}</span>
    </IndexRow>
  );
}

/** The worst of the checks on the latest commit, as a mark with its words for screen readers and on hover. */
function CiMark({ checks }: { checks: PrCheck[] }) {
  const n = (state: PrCheck['state']) => checks.filter((c) => c.state === state).length;
  if (n('failed')) return <X size={14} className="ov-red" role="img" aria-label={`${n('failed')} failed`} />;
  if (n('running')) return <LoaderCircle size={13} className="spin muted" role="img" aria-label={`${n('running')} running`} />;
  return n('passed') ? <Check size={14} className="ov-green" role="img" aria-label="Passed" /> : null;
}

// ------------------------------------------------------------------ one pull request

/**
 * What became of the comments sent to PR sessions (V7): read when the page opens, when one of its PR sessions
 * changes state (a turn ending is when it reports), and when comments are sent. `ask` asks a session that did
 * not say to report, by message.
 */
function useAddressed(item: WorkItemListed) {
  const projectId = useStore((s) => s.projectId);
  const changed = useStore((s) => item.sessions.filter((x) => x.role === 'pr').map((x) => `${s.statuses[x.sessionId]?.status ?? ''}${s.statuses[x.sessionId]?.turnEndedAt ?? ''}`).join('|'));
  const sent = item.prComments?.used.length ?? 0;
  const [report, setReport] = useState<AddressedReport | null>(null);
  useEffect(() => {
    if (!sent) return setReport(null);
    let alive = true;
    void api<AddressedReport>(`/projects/${projectId}/work/${item.id}/pr/addressed`).then((r) => alive && setReport(r), () => {});
    return () => {
      alive = false;
    };
  }, [projectId, item.id, changed, sent]);
  const ask = async (sessionId: string) => {
    upsertWorkItem((await api<{ item: WorkItem }>(`/projects/${projectId}/work/${item.id}/pr/addressed`, { method: 'POST', body: { sessionId } })).item);
    toast('Asked the session what became of each comment. It answers when its turn ends.', 'info', { label: 'Open', run: () => void goToSession(sessionId) });
  };
  return { report, ask };
}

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
  /** The Address or Learn sheet, with the note it opens with. */
  const [sheet, setSheet] = useState<{ kind: 'address' | 'learn'; notes: string; purpose?: 'merge-base' } | null>(null);
  const [git, reloadGit] = useWorkGit(item);
  const push = usePush(item);
  const addressed = useAddressed(item);
  // The branch's commits, to say what each request to Claude brought (V10).
  const [changes] = useWorkChanges(item);

  // Read on opening, and again when a session's turn ends (commits change what is unpushed; GitHub is asked at most once a minute).
  useEffect(() => {
    void loadPrActivity(item.id);
  }, [item.id, turns]);
  // Just after a push GitHub is still working out whether the new head can merge: ask again shortly, a few times.
  const unknownReads = useRef(0);
  useEffect(() => {
    if (activity?.merge.mergeable !== 'unknown' || activity.pr.state !== 'open') return void (unknownReads.current = 0);
    if (unknownReads.current >= 5) return;
    const t = setTimeout(() => {
      unknownReads.current++;
      void loadPrActivity(item.id, true).catch(() => {});
    }, 4000);
    return () => clearTimeout(t);
  }, [activity?.readAt]);
  // Each read the person sees makes its comments no longer new.
  useEffect(() => {
    if (activity && document.visibilityState === 'visible') void markPrSeen(item.id).catch(() => {});
  }, [activity?.readAt]);

  return (
    <>
      <main className="main">
        {bar}
        <PrMain item={item} activity={activity} error={error} seenBefore={seenBefore} chosen={chosen} setChosen={setChosen} git={git} reloadGit={reloadGit} push={push} addressed={addressed} onSheet={(kind) => setSheet({ kind, notes: '' })} />
      </main>
      <PrPanel item={item} activity={activity} git={git} push={push} report={addressed.report} commits={changes?.commits ?? []} onAddress={(notes) => setSheet({ kind: 'address', notes, purpose: 'merge-base' })} />
      {sheet ? <AddressSheet item={item} kind={sheet.kind} initial={sheet.notes} purpose={sheet.purpose} chosen={chosen} onClose={() => setSheet(null)} onDone={() => (setChosen([]), setSheet(null))} /> : null}
    </>
  );
}

function PrMain({ item, activity, error, seenBefore, chosen, setChosen, git, reloadGit, push, addressed, onSheet }: { item: WorkItemListed; activity?: PrActivity; error?: string; seenBefore?: string; chosen: string[]; setChosen: (ids: string[]) => void; git: WorkGitSummary | null; reloadGit: () => void; push: PushState; addressed: ReturnType<typeof useAddressed>; onSheet: (kind: 'address' | 'learn') => void }) {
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
  const outcomeOf = (c: PrComment) => outcomeFor(c, addressed.report);
  // Fixed, pushed and still open on GitHub: ready to be resolved, all at once.
  const fixedAndPushed = activity && activity.unpushed === 0 ? unresolved.filter((c) => outcomeOf(c)?.outcome === 'fixed') : [];
  const [resolvingAll, setResolvingAll] = useState(false);
  // The chosen ones that are open review threads: only a thread can be resolved on GitHub.
  const resolvable = (activity?.comments ?? []).filter((c) => chosen.includes(c.id) && c.thread && !c.thread.resolved);
  async function resolveChosen() {
    setResolvingAll(true);
    try {
      for (const c of resolvable) await resolveThread(item.id, c.id, true);
      setChosen(chosen.filter((x) => !resolvable.some((c) => c.id === x)));
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setResolvingAll(false);
    }
  }
  async function resolveFixed() {
    setResolvingAll(true);
    try {
      for (const c of fixedAndPushed) await resolveThread(item.id, c.id, true);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setResolvingAll(false);
    }
  }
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

        {item.phase === 'pr' && git && !git.checkedOutInstead && git.uncommitted.length ? (
          <section className="card">
            <UncommittedFiles item={item} git={git} reload={reloadGit} push={{ run: push.run, waiting: !!activity && activity.unpushed !== 0, busy: push.busy }} />
          </section>
        ) : null}
        {push.refused ? (
          <div className="pr-blocked push-refused">
            <p>{push.refused}</p>
          </div>
        ) : null}

        {activity && item.phase === 'pr' && unresolvedIds.length + newIds.length > 0 ? (
          <div className="prs-toolbar">
            <span className="spacer" />
            {fixedAndPushed.length ? (
              <button className="secondary bordered tiny" disabled={resolvingAll} onClick={() => void resolveFixed()} title="Resolve on GitHub the threads Claude says it fixed, now that the fixes are pushed">
                {resolvingAll ? <LoaderCircle size={11} className="spin" /> : <Check size={11} />} Resolve {fixedAndPushed.length} fixed
              </button>
            ) : null}
            {unresolvedIds.length ? (
              <button className="link" onClick={() => add(unresolvedIds)}>
                Select all unresolved
              </button>
            ) : null}
            {newIds.length ? (
              <button className="link" onClick={() => add(newIds)} title="Comments since you last looked">
                Select new
              </button>
            ) : null}
          </div>
        ) : null}

        {activity ? (
          <PrComments
            comments={activity.comments}
            isNew={isNewMessage}
            used={item.prComments?.used}
            chosen={chosen}
            setChosen={setChosen}
            onResolve={item.phase === 'pr' ? (c, resolved) => resolveThread(item.id, c.id, resolved) : undefined}
            feedback={{ report: addressed.report, unpushed: activity.unpushed, ask: addressed.ask, onPush: item.phase === 'pr' ? push.run : undefined }}
          />
        ) : null}
        <SelectionBar count={chosen.length} noun={['comment chosen', 'comments chosen']} onClear={() => setChosen([])}>
          <button className="link" onClick={() => onSheet('learn')} title="An observation in Improve, and Investigate with Claude (Plan mode) over the work, from the ticket to these comments">
            Learn from these
          </button>
          <button
            className="link"
            onClick={() => newTicket({ source: { kind: 'comments', workItemId: item.id, commentIds: chosen }, from: `${chosen.length === 1 ? 'A comment' : `${chosen.length} comments`} on ${item.pr?.number ? `#${item.pr.number}` : 'the pull request'}` })}
            title="A ticket of its own, for a follow-up that does not belong in this pull request"
          >
            Create ticket
          </button>
          {item.phase === 'pr' && resolvable.length ? (
            <button className="link" disabled={resolvingAll} onClick={() => void resolveChosen()} title={resolvable.length < chosen.length ? `Resolves the ${resolvable.length} open threads on GitHub; the others are not threads` : 'Resolves them on GitHub'}>
              {resolvingAll ? <LoaderCircle size={11} className="spin" /> : null} Resolve{resolvable.length < chosen.length ? ` ${resolvable.length}` : ''}
            </button>
          ) : null}
          {item.phase === 'pr' ? (
            <button className="primary tiny" onClick={() => onSheet('address')}>
              Address…
            </button>
          ) : null}
        </SelectionBar>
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
function PrComments({ comments, isNew, used, chosen = [], setChosen, onResolve, feedback }: { comments: PrComment[]; isNew: (m: PrCommentReply) => boolean; used?: CommentUse[]; chosen?: string[]; setChosen?: (ids: string[]) => void; onResolve?: (c: PrComment, resolved: boolean) => Promise<void>; feedback?: Feedback }) {
  const hidden = useStore(hiddenAuthors);
  const [summariesShown, setSummariesShown] = useState(false);
  const { shown, groups, summaries } = commentGroups(comments, hidden);
  const hiddenCounts = hidden.map((a) => [a, comments.filter((c) => c.author === a).length] as const).filter(([, n]) => n > 0);
  const card = (c: PrComment, folded = false) => (
    <Discussion key={c.id} c={c} used={used} isNew={isNew} startFolded={folded} checked={chosen.includes(c.id)} onCheck={setChosen && ((on) => setChosen(on ? [...chosen, c.id] : chosen.filter((x) => x !== c.id)))} onResolve={c.thread && onResolve ? (resolved) => onResolve(c, resolved) : undefined} feedback={feedback} />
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

/** The rail: what stands between the pull request and Merge (with Push and Merge), then its sessions. */
function PrPanel({ item, activity, git, push, report, commits, onAddress }: { item: WorkItemListed; activity?: PrActivity; git: WorkGitSummary | null; push: PushState; report: AddressedReport | null; commits: CommitInfo[]; onAddress: (notes: string) => void }) {
  const open = item.phase === 'pr';
  return (
    <aside className="inspector" aria-label="The pull request">
      <div className="panel">
        {item.phase === 'done' && item.pr?.state === 'merged' ? <MergedCard item={item} /> : null}
        {open && activity ? <MergeCard item={item} activity={activity} git={git} push={push} onAddress={onAddress} /> : null}
        {open && !activity ? (
          <section className="card">
            <h3>Before it can merge</h3>
            <p className="small">
              <LoaderCircle size={11} className="spin" /> Reading from GitHub…
            </p>
          </section>
        ) : null}
        <PrWork item={item} report={report} comments={activity?.comments ?? []} commits={commits} />
        <MonitorCard itemId={item.id} phase={item.phase} />
      </div>
    </aside>
  );
}

type PushState = ReturnType<typeof usePush>;

/** Push (M2): git push origin <branch>, on a click, never with force. What git or GitHub refused is said where the person pushed. */
function usePush(item: WorkItemListed) {
  const projectId = useStore((s) => s.projectId);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const branch = item.pr?.branch;
  async function run() {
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
  return { run, busy, refused };
}

/** Address (the chosen comments, and a note, to the PR session) or Learn from these, in a sheet: the note is the person's, the comments go as GitHub has them. */
/** `purpose`: merge-base when it was opened to bring the base branch in (V10), so the rail can say so. */
function AddressSheet({ item, kind, initial, purpose, chosen, onClose, onDone }: { item: WorkItemListed; kind: 'address' | 'learn'; initial: string; purpose?: 'merge-base'; chosen: string[]; onClose: () => void; onDone: () => void }) {
  const [notes, setNotes] = useState(initial);
  const [newSession, setNewSession] = useState(false);
  const [busy, setBusy] = useState(false);
  const n = chosen.length;
  const what = n ? `${n} comment${n === 1 ? '' : 's'}` : 'a note';
  async function go() {
    setBusy(true);
    try {
      if (kind === 'address') await addressComments(item.id, { comments: chosen, notes, newSession, ...(purpose ? { purpose } : {}) });
      else await learnFromComments(item.id, { comments: chosen, notes });
      onDone();
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(false);
    }
  }
  return (
    <Sheet
      title={kind === 'address' ? `Address ${what}` : `Learn from ${what}`}
      subtitle={kind === 'address' ? 'The PR session gets the comments as GitHub has them, with your note first.' : 'An observation in Improve, investigated with Claude in Plan mode: where in the work this should have been caught.'}
      onClose={onClose}
      actions={
        <>
          <button className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || (kind === 'address' && !n && !notes.trim()) || (kind === 'learn' && !n)} onClick={() => void go()}>
            {busy ? <LoaderCircle size={12} className="spin" /> : null} {kind === 'address' ? 'Address' : 'Learn'}
          </button>
        </>
      }
    >
      <textarea className="field" rows={5} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={kind === 'address' ? 'Notes for Claude (optional)' : 'What do you want to understand? (optional)'} aria-label="Notes for Claude" />
      {kind === 'address' && item.sessions.some((s) => s.role === 'pr') ? (
        <label className="check-line">
          <input type="checkbox" checked={newSession} onChange={(e) => setNewSession(e.target.checked)} /> In a new session
        </label>
      ) : null}
    </Sheet>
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
              {author ? (
                <span className="small" title={listed?.createdAt ? `Opened ${new Date(listed.createdAt).toLocaleString()}` : undefined}>
                  by {listed?.you ? 'you' : author}
                  {listed?.createdAt ? `, ${shortAge(Date.parse(listed.createdAt))}` : ''}
                </span>
              ) : null}
              {url ? (
                <a className="link" href={url} target="_blank" rel="noopener noreferrer">
                  On GitHub ↗
                </a>
              ) : null}
            </div>
            <ReviewCommitStatus rv={rv} open={state === 'open'} />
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
