/**
 * Review: the third phase of the work. The work is done; it gets its final checks before a pull
 * request. The index page lists it, in review or waiting for someone. Opened, the main column is the
 * change itself (as git shows it) and the panel holds what the person does with it.
 */
import { ClipboardCheck, GitBranch, GitCommitHorizontal, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { inReview, PHASE_LABEL, type WorkChanges, type WorkItemListed } from '../../../shared/work';
import { api } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { checkCounts, openFindings } from '../../lib/overview';
import { loadWork, openInPrs, showList, toast, useStore } from '../../lib/store';
import { LETTER, LoadedDiff } from '../DiffView';
import { DetailBar, IndexEmpty, IndexGroup, IndexLoading, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { TicketButton } from '../tickets/TicketPopup';
import { WorkTicketStatus } from '../TicketStatus';
import { EvidenceLabel } from '../viz/Evidence';
import { ReviewChecks } from './ReviewChecks';
import { ReviewPanel } from './ReviewPanel';
import { UncommittedFiles } from './UncommittedFiles';
import { WaitingCard } from './WaitingCard';

/** The change of the selected item, read again when the code may have changed: a session's turn ended, the work moved, or a pull request was made (the branch may be renamed). */
export function useWorkChanges(item: WorkItemListed | undefined) {
  const projectId = useStore((s) => s.projectId);
  const turns = useStore((s) => (item ? item.sessions.map((x) => s.statuses[x.sessionId]?.turnEndedAt ?? '').join('|') : ''));
  const [changes, setChanges] = useState<WorkChanges | null>(null);
  const [n, setN] = useState(0);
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
    <div className="layout page" style={{ '--inspector-width': '372px' } as CSSProperties}>
      <main className="main">
        <DetailBar list="review" ids={list.shown.map((i) => i.id)} id={item.id} />
        <ReviewMain key={item.id} item={item} changes={changes} reload={reload} />
      </main>
      <ReviewPanel key={item.id} item={item} changes={changes} reload={reload} />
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

const COLUMNS = { id: 'Ticket', title: 'Work', branch: 'Branch', checks: 'Checks', findings: 'Findings', time: 'Updated' };

function ReviewIndex({ list: { reviewing, waiting } }: { list: ReturnType<typeof useReviewList> }) {
  const loaded = useStore((s) => s.work.loaded);
  const error = useStore((s) => s.work.error);
  return (
    <IndexPage
      list="review"
      lead="Final checks on finished work, before its pull request"
    >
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

/** How far the review has come; for work that waits, what for. */
function WorkRow({ item }: { item: WorkItemListed }) {
  const title = item.title || 'Untitled work';
  const where = item.checkout.kind === 'worktree' ? item.checkout.name : (item.checkout.branch ?? 'project folder');
  const findings = openFindings(item);
  return (
    <IndexRow list="review" id={item.id} title={[`${item.ticket ? `${item.ticket.identifier} · ` : ''}${title}`, where, item.waiting?.on].filter(Boolean).join('\n')}>
      <span className="c-id">{item.ticket?.identifier}</span>
      <span className="c-title">
        <b>{title}</b>
      </span>
      <span className="c-branch">
        <GitBranch size={11} /> <span>{where}</span>
      </span>
      {item.waiting ? (
        <span className="c-outcome">{item.waiting.on}</span>
      ) : (
        <>
          <span className="c-checks">
            <Checks item={item} />
          </span>
          <span className="c-findings">{findings ? <span className="ov-amber">{findings} open</span> : null}</span>
        </>
      )}
      <span className="c-time">{relativeTime(Date.parse(item.waiting?.since ?? item.updatedAt))}</span>
    </IndexRow>
  );
}

function Checks({ item }: { item: WorkItemListed }) {
  const c = checkCounts(item);
  if (!item.checks.length) return <>None yet</>;
  return (
    <>
      {/* The words go when there is no room for them. */}
      {c.passed ? (
        <span className="ov-green" title={`${c.passed} passed`}>
          ✓ {c.passed} <i>passed</i>
        </span>
      ) : null}
      {c.issues ? (
        <span className="ov-amber" title={`${c.issues} with issues`}>
          ⚠ {c.issues} <i>with issues</i>
        </span>
      ) : null}
      {c.pending ? (
        <span title={`${c.pending} without your verdict`}>
          ○ {c.pending} <i>undecided</i>
        </span>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ the change itself

function ReviewMain({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const [open, setOpen] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [tab, setTab] = useState<'changes' | 'checks'>('changes');
  const git = changes?.git;
  // Work that waits with no code has nothing to check; what it has is kept in view either way.
  const hasChange = !!changes && (changes.files.length > 0 || changes.git.uncommitted.length > 0);
  const checkable = !item.waiting || hasChange || item.checks.length > 0 || item.findings.length > 0;
  const shown = checkable ? tab : 'changes';
  const base = git?.baseRef?.replace(/^origin\//, '');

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
      <article className="system-inner review-view">
        <div className="eyebrow muted ticket-eyebrow">
          <span>
            {item.waiting ? 'Waiting for confirmation' : PHASE_LABEL[item.phase]}
            {item.checkout.kind === 'worktree' ? ` · worktree ${item.checkout.name}` : ' · project folder'}
          </span>
          <span className="spacer" />
          <button className="icon-button" title="Read the change from git again" aria-label="Reload" onClick={reload}>
            <RefreshCw size={13} />
          </button>
        </div>
        <h1 className="ticket-title">{item.title || 'Untitled work'}</h1>
        <div className="review-meta">
          {item.ticket ? <TicketButton ticket={item.ticket} /> : null}
          <WorkTicketStatus ticket={item.ticket} refresh={item.phase} />
          {git?.branch ? (
            <span className="review-branches">
              <code>{git.branch}</code> → <code>{base ?? '?'}</code>
            </span>
          ) : null}
          {git?.exists ? (
            <span className="small">
              {git.ahead ?? '?'} commit{git.ahead === 1 ? '' : 's'} ahead
              {git.behind ? `, ${git.behind} behind` : ''}
            </span>
          ) : null}
          {git?.baseRef?.startsWith('origin/') ? (
            <button className="link" disabled={fetching} onClick={() => void updateBase()} title={`Fetch ${base} from origin (git fetch origin ${base})`}>
              {fetching ? 'Updating…' : 'Update base'}
            </button>
          ) : null}
          <EvidenceLabel evidence="observed" source={{ kind: 'git' }} />
        </div>

        {item.waiting ? <WaitingCard key={item.waiting.since} item={item} /> : null}
        {item.phase === 'pr' ? (
          <p className="notice">
            Its pull request is open. Review comments, Push and the PR sessions are in{' '}
            <button className="link" onClick={() => openInPrs(item.id)}>
              PRs
            </button>
            .
          </p>
        ) : null}
        {checkable ? (
          <div className="tabs pr-tabs" role="tablist" aria-label="The work">
            {(
              [
                ['changes', `Changes${changes && !changes.error ? ` (${changes.files.length})` : ''}`],
                ['checks', `Checks${item.checks.length ? ` (${item.checks.length})` : ''}`],
              ] as const
            ).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={shown === id} className={`tab ${shown === id ? 'active' : ''}`} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {shown === 'checks' ? <ReviewChecks item={item} changes={changes} /> : <ChangesTab item={item} changes={changes} reload={reload} open={open} setOpen={setOpen} />}
      </article>
    </div>
  );
}

/** The change as git shows it: uncommitted files, the files changed against the merge-base, and the commits. */
function ChangesTab({ item, changes, reload, open, setOpen }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void; open: string | null; setOpen: (path: string | null) => void }) {
  const projectId = useStore((s) => s.projectId);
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
        <section className="card">
          <h3>
            Changes · {changes.files.length} file{changes.files.length === 1 ? '' : 's'}
            {changes.files.length ? (
              <span className="review-totals">
                {' '}
                <span className="add">+{totals.add}</span> <span className="del">−{totals.del}</span>
              </span>
            ) : null}
          </h3>
          {changes.files.length === 0 ? <p className="small">No committed changes against {base} yet.</p> : null}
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
          <p className="notice">Against the merge-base with {git?.baseRef}. Read-only.</p>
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
