/**
 * Review: the third phase of the work. The work is done; it gets its final checks before a pull
 * request. The index page lists it with its next step (shared/work.ts reviewNextStep). Opened, it is one
 * column (design-pass.md D3): a header with its actions, then three steps, each saying where it stands:
 * Changes (commit them), Checks (what they found, and what to fix), Pull request.
 */
import { Check as CheckIcon, ClipboardCheck, GitCommitHorizontal, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { checkIsStale, checkOutcome, inReview, latestChecks, reviewNextStep, type CheckReport, type NextStep, type ReviewStatus, type WorkChanges, type WorkItemListed } from '../../../shared/work';
import { api } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { loadWork, openInPrs, showList, toast, useStore } from '../../lib/store';
import { useReviewStatus } from '../../lib/useReviewStatus';
import { LETTER, LoadedDiff } from '../DiffView';
import { DetailBar, IndexEmpty, IndexGroup, IndexLoading, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { MonitorCard } from '../monitor/MonitorCard';
import { TicketButton } from '../tickets/TicketPopup';
import { WorkTicketStatus } from '../TicketStatus';
import { useCheckReports } from './CheckRun';
import { PullRequestCard } from './PullRequestCard';
import { ReviewChecks } from './ReviewChecks';
import { BackToReview, DoneBanner, MoreMenu, SessionsButton } from './ReviewPanel';
import { UncommittedFiles } from './UncommittedFiles';
import { WaitingCard } from './WaitingCard';

/** The change of the selected item, read again when the code may have changed: a session's turn ended, the work moved, or a pull request was made (the branch may be renamed). */
export function useWorkChanges(item: WorkItemListed | undefined) {
  const projectId = useStore((s) => s.projectId);
  const turns = useStore((s) => (item ? item.sessions.map((x) => s.statuses[x.sessionId]?.turnEndedAt ?? '').join('|') : ''));
  const [changes, setChanges] = useState<WorkChanges | null>(null);
  const [n, setN] = useState(0);
  // A commit or an edit made outside Vactory (a terminal, an editor) ends no session's turn: coming back to the window reads git again.
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && setN((x) => x + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  useEffect(() => {
    if (!item || !projectId) return setChanges(null);
    let alive = true;
    void api<WorkChanges>(`/projects/${projectId}/work/${item.id}/changes`).then(
      (c) => alive && setChanges(c),
      (err: Error) => alive && setChanges({ git: { exists: false, uncommitted: [] }, files: [], commits: [], error: err.message }),
    );
    return () => {
      alive = false;
    };
  }, [projectId, item?.id, item?.phase, item?.pr?.url, turns, n]);
  return [changes, () => setN((x) => x + 1)] as const;
}

export function ReviewWorkspace() {
  useClock();
  const items = useStore((s) => s.work.items);
  const selected = useStore((s) => s.work.selected);
  const opening = useStore((s) => !!s.work.selected && !s.work.loaded && !s.work.error);
  // Work is in Review only once the person moved it there, whatever link or earlier selection names it.
  const item = items.find((i) => i.id === selected && inReview(i));
  const [changes, reload] = useWorkChanges(item);

  useEffect(() => {
    void loadWork();
  }, []);

  const list = useReviewList();
  if (!item) return opening ? <IndexOpening /> : <ReviewIndex list={list} />;
  return (
    <div className="layout page inspector-hidden">
      <main className="main">
        <DetailBar list="review" ids={list.shown.map((i) => i.id)} id={item.id} />
        <ReviewMain key={item.id} item={item} changes={changes} reload={reload} />
      </main>
    </div>
  );
}

// ------------------------------------------------------------------ the index

/**
 * Work still in Work is in Sessions: only the person moves work here. It leaves for PRs with its pull
 * request; work closed without one is found in its session.
 */
function useReviewList() {
  const items = useStore((s) => s.work.items);
  const reviewing = items.filter((i) => i.phase === 'review' && !i.waiting);
  const waiting = items.filter((i) => i.waiting);
  return { reviewing, waiting, shown: [...reviewing, ...waiting] };
}

const COLUMNS = { id: 'Ticket', title: 'Work', next: 'Next step', checks: 'Checks', time: 'Updated' };

function ReviewIndex({ list: { reviewing, waiting } }: { list: ReturnType<typeof useReviewList> }) {
  const loaded = useStore((s) => s.work.loaded);
  const error = useStore((s) => s.work.error);
  useReviewStatus();
  return (
    <IndexPage list="review" lead="Finished work, before its pull request">
      {error ? <p className="form-error">{error}</p> : null}
      {!loaded ? (
        error ? null : <IndexLoading />
      ) : (
        <>
          {reviewing.length ? (
            <IndexGroup name="In review" columns={COLUMNS}>
              {reviewing.map((i) => (
                <WorkRow key={i.id} item={i} />
              ))}
            </IndexGroup>
          ) : (
            <IndexEmpty icon={ClipboardCheck} title="Nothing in review">
              <p>When a session’s work is done, choose Start Review by its message box. The work comes here for its checks.</p>
              <button className="secondary bordered" onClick={() => showList('sessions')}>
                Open Sessions
              </button>
            </IndexEmpty>
          )}
          {waiting.length ? (
            <IndexGroup name="Waiting for confirmation" heading count={waiting.length} columns={COLUMNS}>
              {waiting.map((i) => (
                <WorkRow key={i.id} item={i} />
              ))}
            </IndexGroup>
          ) : null}
        </>
      )}
    </IndexPage>
  );
}

/** One next step, in its colour, with a spinner while it is under way. */
export function NextStepText({ step }: { step: NextStep | null }) {
  if (!step) return <span className="muted">…</span>;
  return (
    <span className={`next-step ${step.tone ? `ov-${step.tone}` : ''}`}>
      {step.busy ? <LoaderCircle size={11} className="spin" /> : step.tone && step.tone !== 'green' ? <i className={`status-dot ${step.tone}`} /> : step.tone === 'green' ? <CheckIcon size={12} /> : null}
      {step.label}
    </span>
  );
}

function WorkRow({ item }: { item: WorkItemListed }) {
  const status = useStore((s) => s.reviewStatus[item.id]);
  const title = item.title || 'Untitled work';
  return (
    <IndexRow list="review" id={item.id} title={[`${item.ticket ? `${item.ticket.identifier} · ` : ''}${title}`, item.waiting?.on].filter(Boolean).join('\n')}>
      <span className="c-id">{item.ticket?.identifier}</span>
      <span className="c-title">
        <b>{title}</b>
      </span>
      <span className="c-next">
        <NextStepText step={reviewNextStep(item, status)} />
      </span>
      <span className="c-checks">{item.waiting ? null : <ChecksSummary item={item} status={status} />}</span>
      <span className="c-time">{relativeTime(Date.parse(item.waiting?.since ?? item.updatedAt))}</span>
    </IndexRow>
  );
}

/** How the item's checks came out, in a few words: how many ran, and whether any is out of date. */
function ChecksSummary({ item, status }: { item: WorkItemListed; status: ReviewStatus | undefined }) {
  const latest = latestChecks(item.checks);
  if (!latest.length) return <span className="muted">None yet</span>;
  const outcomes = status?.checks ?? [];
  const passed = outcomes.filter((o) => o.verdict === 'passed').length;
  const stale = outcomes.some((o) => o.stale);
  return (
    <>
      {latest.length} run{passed ? ` · ${passed} passed` : ''}
      {stale ? <span className="ov-amber"> · out of date</span> : null}
    </>
  );
}

// ------------------------------------------------------------------ one piece of work

type Step = 'changes' | 'checks' | 'pr';

function ReviewMain({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const reports = useCheckReports<CheckReport>(`/projects/${projectId}/work/${item.id}/checks`, item.checks);
  const [step, setStep] = useState<Step>('changes');
  const [fetching, setFetching] = useState(false);
  const git = changes?.git;
  const base = git?.baseRef?.replace(/^origin\//, '');
  const hasChange = !!changes && (changes.files.length > 0 || changes.git.uncommitted.length > 0);
  // Work that waits with no code has nothing to check; what it has is kept in view either way.
  const checkable = !item.waiting || hasChange || item.checks.length > 0 || item.findings.length > 0;
  const shown: Step = checkable ? step : 'changes';
  const uncommitted = git && !git.checkedOutInstead ? git.uncommitted.length : 0;

  // The page and its Checks step count from the same reports and the same read of git.
  const latest = useMemo(() => latestChecks(item.checks), [item.checks]);
  const outcomes = latest.map((c) => checkOutcome(c, reports[c.id], checkIsStale(c, git)));
  const status: ReviewStatus | undefined = changes && !changes.error ? { itemId: item.id, uncommitted, ...(git?.ahead !== undefined ? { ahead: git.ahead } : {}), checks: outcomes } : undefined;
  const next = reviewNextStep(item, status);
  const ready = next?.tone === 'green' && item.phase === 'review';

  // Opened, it shows the step that needs the person: Changes while there is something to commit, else Checks.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !changes) return;
    opened.current = true;
    if (!uncommitted && git?.ahead && item.phase === 'review') setStep(ready ? 'pr' : 'checks');
  }, [changes]);

  async function updateBase() {
    setFetching(true);
    try {
      await api(`/projects/${projectId}/work/${item.id}/fetch`, { method: 'POST' });
      reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setFetching(false);
    }
  }

  return (
    <div className="system-scroll">
      <article className="system-inner review-view work-page">
        <header className="work-head">
          <div className="work-head-text">
            <h1 className="ticket-title">{item.title || 'Untitled work'}</h1>
            <div className="review-meta">
              {item.ticket ? <TicketButton ticket={item.ticket} /> : null}
              <WorkTicketStatus ticket={item.ticket} refresh={item.phase} />
              {git?.branch ? (
                <span className="review-branches" title={`${item.checkout.kind === 'worktree' ? `Worktree ${item.checkout.name}` : 'The project’s folder'} · Observed · git`}>
                  <code>{git.branch}</code> → <code>{base ?? '?'}</code>
                </span>
              ) : null}
              {git?.exists ? (
                <span className="small">
                  {git.ahead ? `${git.ahead} commit${git.ahead === 1 ? '' : 's'} ahead` : 'Nothing committed yet'}
                  {git.behind ? ` · ${git.behind} behind` : ''}
                </span>
              ) : null}
              {git?.baseRef?.startsWith('origin/') && git.behind ? (
                <button className="link" disabled={fetching} onClick={() => void updateBase()} title={`Fetch ${base} from origin (git fetch origin ${base})`}>
                  {fetching ? 'Updating…' : 'Update base'}
                </button>
              ) : null}
              <button className="icon-button" title="Read the change from git again" aria-label="Reload" onClick={reload}>
                <RefreshCw size={12} />
              </button>
            </div>
          </div>
          <div className="work-head-actions">
            <SessionsButton item={item} />
            <MoreMenu item={item} />
            {item.phase === 'review' && !item.waiting && shown !== 'pr' ? (
              <button className={ready ? 'primary tiny' : 'secondary bordered tiny'} onClick={() => setStep('pr')}>
                {item.pr?.url && item.pr.state !== 'closed' ? 'Pull request' : 'Create pull request…'}
              </button>
            ) : null}
          </div>
        </header>

        {item.phase === 'done' ? <DoneBanner item={item} /> : null}
        {item.waiting ? (
          <>
            <WaitingCard key={item.waiting.since} item={item} />
            {hasChange ? (
              <div className="banner-line">
                <span>The answer came, and the code is right?</span>
                <BackToReview item={item} />
              </div>
            ) : null}
          </>
        ) : null}
        {item.phase === 'pr' ? (
          <div className="banner-line" role="status">
            <span>Its pull request is open. Review comments, Push and Merge are in PRs.</span>
            <button className="secondary bordered tiny" onClick={() => openInPrs(item.id)}>
              Open in PRs
            </button>
          </div>
        ) : null}

        {checkable ? (
          <div className="steps" role="tablist" aria-label="Steps">
            <StepTab id="changes" shown={shown} pick={setStep} title="Changes" {...changesStep(changes, uncommitted)} />
            <StepTab id="checks" shown={shown} pick={setStep} title="Checks" {...checksStep(item, outcomes, reports)} />
            <StepTab id="pr" shown={shown} pick={setStep} title="Pull request" {...prStep(item, uncommitted, git?.ahead, ready)} />
          </div>
        ) : null}

        {shown === 'checks' ? (
          <ReviewChecks item={item} changes={changes} reports={reports} />
        ) : shown === 'pr' ? (
          <>
            <PullRequestCard item={item} changes={changes} reload={reload} onCommit={() => setStep('changes')} />
            <MonitorCard itemId={item.id} phase={item.phase} />
          </>
        ) : (
          <ChangesTab item={item} changes={changes} reload={reload} />
        )}
      </article>
    </div>
  );
}

type StepState = { mark: ReactNode; tone: '' | 'blue' | 'amber' | 'green' | 'red'; status: string };

function StepTab({ id, shown, pick, title, mark, tone, status }: { id: Step; shown: Step; pick: (s: Step) => void; title: string } & StepState) {
  return (
    <button role="tab" aria-selected={shown === id} className={`step ${shown === id ? 'active' : ''}`} onClick={() => pick(id)}>
      <span className={`step-mark ${tone}`} aria-hidden>
        {mark}
      </span>
      <span className="step-text">
        <b>{title}</b>
        <span>{status}</span>
      </span>
    </button>
  );
}

const done: ReactNode = <CheckIcon size={11} strokeWidth={3} />;

function changesStep(changes: WorkChanges | null, uncommitted: number): StepState {
  if (!changes) return { mark: <LoaderCircle size={11} className="spin" />, tone: '', status: 'Reading git…' };
  if (changes.error) return { mark: '!', tone: 'red', status: 'Could not be read' };
  if (uncommitted) return { mark: uncommitted, tone: 'blue', status: `${uncommitted} file${uncommitted === 1 ? '' : 's'} to commit` };
  if (changes.files.length) return { mark: done, tone: 'green', status: `All committed · ${changes.files.length} file${changes.files.length === 1 ? '' : 's'}` };
  return { mark: null, tone: '', status: 'No changes yet' };
}

function checksStep(item: WorkItemListed, outcomes: ReturnType<typeof checkOutcome>[], reports: Record<string, CheckReport>): StepState {
  const notes = item.findings.filter((f) => !f.fixKey && f.status === 'open').length;
  if (!outcomes.length) return notes ? { mark: notes, tone: 'amber', status: `None run yet · ${notes} note${notes === 1 ? '' : 's'} open` } : { mark: null, tone: '', status: 'None run yet' };
  if (outcomes.some((o) => !reports[o.checkId])) return { mark: <LoaderCircle size={11} className="spin" />, tone: '', status: 'Reading…' };
  const asking = outcomes.some((o) => o.state === 'waiting');
  if (asking) return { mark: '?', tone: 'amber', status: 'A check asks you something' };
  if (outcomes.some((o) => o.state === 'running' || o.state === 'background')) return { mark: <LoaderCircle size={11} className="spin" />, tone: 'blue', status: 'Running' };
  const open = outcomes.reduce((n, o) => n + (o.fixes?.open ?? 0), 0) + notes;
  const stale = outcomes.some((o) => o.stale);
  if (open) return { mark: open, tone: 'amber', status: `${open} to decide${stale ? ' · out of date' : ''}` };
  if (stale) return { mark: '!', tone: 'amber', status: 'Out of date' };
  if (outcomes.every((o) => o.verdict === 'passed')) return { mark: done, tone: 'green', status: 'Nothing to fix' };
  return { mark: '!', tone: 'amber', status: 'See what they reported' };
}

function prStep(item: WorkItemListed, uncommitted: number, ahead: number | undefined, ready: boolean): StepState {
  if (item.pr?.url && item.pr.state !== 'closed') return { mark: done, tone: 'green', status: `${item.pr.number ? `#${item.pr.number} ` : ''}${item.pr.state === 'merged' ? 'merged' : 'open'}` };
  if (!ahead && uncommitted) return { mark: null, tone: '', status: 'Needs a commit first' };
  return { mark: null, tone: ready ? 'green' : '', status: ready ? 'Ready to create' : 'Not created yet' };
}

/** The change as git shows it: uncommitted files (with the commit box above them), the files changed against the merge-base, and the commits. */
function ChangesTab({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const [open, setOpen] = useState<string | null>(null);
  const git = changes?.git;
  const base = git?.baseRef?.replace(/^origin\//, '');
  const diffUrl = (path: string) => `/projects/${projectId}/work/${item.id}/diff?path=${encodeURIComponent(path)}`;
  const totals = useMemo(() => (changes?.files ?? []).reduce((t, f) => ({ add: t.add + (f.additions ?? 0), del: t.del + (f.deletions ?? 0) }), { add: 0, del: 0 }), [changes]);
  return (
    <>
      {!changes ? <LoaderCircle size={16} className="spin" /> : null}
      {changes?.error ? <p className="form-error">{changes.error}</p> : null}
      {git?.checkedOutInstead ? (
        <p className="notice">
          The project’s folder has <code>{git.checkedOutInstead}</code> checked out now, so uncommitted files of <code>{git.branch}</code> cannot be shown.
        </p>
      ) : null}

      {git?.uncommitted.length ? (
        <section className="card">
          <UncommittedFiles key={item.id} item={item} git={git} reload={reload} />
        </section>
      ) : null}

      {changes && !changes.error ? (
        <section className={`card ${changes.files.length ? '' : 'card-quiet'}`}>
          <h3>
            Committed · {changes.files.length} file{changes.files.length === 1 ? '' : 's'}
            {changes.files.length ? (
              <span className="review-totals">
                {' '}
                <span className="add">+{totals.add}</span> <span className="del">−{totals.del}</span>
              </span>
            ) : null}
          </h3>
          {changes.files.length === 0 ? <p className="small">Nothing yet. Once you commit, the change against {base} shows here.</p> : null}
          {changes.files.map((f) => (
            <div key={f.path}>
              <button className="file-line" onClick={() => setOpen(open === f.path ? null : f.path)} title={f.from ? `Renamed from ${f.from}` : undefined}>
                <span className={`st ${LETTER[f.status] ?? ''}`}>{LETTER[f.status] ?? '·'}</span>
                <span className="p">{f.path}</span>
                {f.additions !== undefined ? (
                  <span className="mark">
                    <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
                  </span>
                ) : null}
              </button>
              {open === f.path ? <LoadedDiff url={diffUrl(f.path)} /> : null}
            </div>
          ))}
          {changes.files.length ? <p className="card-note">Against the merge-base with {git?.baseRef}. Read-only.</p> : null}
        </section>
      ) : null}

      {changes?.commits.length ? (
        <section className="card">
          <h3>Commits · {changes.commits.length}</h3>
          {changes.commits.map((c) => (
            <div key={c.sha} className="commit-line" title={`${c.sha}\n${c.author}, ${c.date}`}>
              <GitCommitHorizontal size={13} />
              <code>{c.sha.slice(0, 7)}</code>
              <span className="p">{c.subject}</span>
              <span className="small">{relativeTime(Date.parse(c.date))}</span>
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}
