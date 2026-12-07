/**
 * Review: the third phase of the work. The work is done; it gets its final checks before a pull
 * request. The list groups work by phase; the main column is the change itself (as git shows it);
 * the panel holds what the person does with it.
 */
import { GitBranch, GitCommitHorizontal, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { inReview, PHASE_LABEL, type WorkChanges, type WorkItemListed } from '../../../shared/work';
import { api } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { loadWork, openMonitor, openTicket, selectWorkItem, showList, toast, useStore } from '../../lib/store';
import { LETTER, LoadedDiff } from '../DiffView';
import { ListPane } from '../Sidebar';
import { WorkTicketStatus } from '../TicketStatus';
import { EvidenceLabel } from '../viz/Evidence';
import { ReviewPanel } from './ReviewPanel';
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
  const loaded = useStore((s) => s.work.loaded);
  const selected = useStore((s) => s.work.selected);
  // Work is in Review only once the person moved it there, whatever link or earlier selection names it.
  const item = items.find((i) => i.id === selected && inReview(i));
  const [changes, reload] = useWorkChanges(item);

  useEffect(() => {
    void loadWork();
  }, []);

  return (
    <div className={`layout ${item ? '' : 'inspector-hidden'}`} style={{ '--inspector-width': '372px' } as CSSProperties}>
      <ListPane>
        <ReviewList />
      </ListPane>
      <main className="main">
        {!loaded ? (
          <div className="empty">
            <LoaderCircle size={18} className="spin" />
          </div>
        ) : !item ? (
          <ReviewIntro />
        ) : (
          <ReviewMain key={item.id} item={item} changes={changes} reload={reload} />
        )}
      </main>
      {item ? <ReviewPanel key={item.id} item={item} changes={changes} /> : null}
    </div>
  );
}

function ReviewIntro() {
  return (
    <div className="empty">
      <h2>Review</h2>
      <p>Work that is done gets its final checks here, before a pull request. Open a session and choose Start Review by its message box, or pick work on the left.</p>
    </div>
  );
}

// ------------------------------------------------------------------ the list

/**
 * Work still in Work, or closed straight from it, is in Sessions: only the person moves work here. Work
 * with an open pull request is in Monitor; Review links there.
 */
const GROUPS: { key: string; label: string; has: (i: WorkItemListed) => boolean; max?: number }[] = [
  { key: 'review', label: 'In review', has: (i) => i.phase === 'review' && !i.waiting },
  { key: 'waiting', label: 'Waiting for confirmation', has: (i) => !!i.waiting },
  { key: 'done', label: 'Done', has: (i) => i.phase === 'done' && inReview(i), max: 10 },
];

function ReviewList() {
  const items = useStore((s) => s.work.items);
  const selected = useStore((s) => s.work.selected);
  const error = useStore((s) => s.work.error);
  const prs = items.filter((i) => i.phase === 'pr').length;
  return (
    <>
      {error ? <p className="sidebar-note form-error">{error}</p> : null}
      {prs ? (
        <button className="sidebar-note link review-to-monitor" onClick={() => showList('monitor')}>
          {prs} pull request{prs === 1 ? '' : 's'} open: in Monitor →
        </button>
      ) : null}
      {items.some((i) => i.phase === 'review' && !i.waiting) ? null : <p className="sidebar-note">Nothing in review. Start Review in a session brings its work here.</p>}
      {GROUPS.map((g) => {
        const list = items.filter(g.has).slice(0, g.max);
        if (!list.length) return null;
        return (
          <section key={g.key}>
            <p className="section-label">{g.label}</p>
            {list.map((i) => (
              <WorkRow key={i.id} item={i} active={i.id === selected} />
            ))}
          </section>
        );
      })}
    </>
  );
}

function WorkRow({ item, active }: { item: WorkItemListed; active: boolean }) {
  const title = `${item.ticket ? `${item.ticket.identifier} · ` : ''}${item.title || 'Untitled work'}`;
  const where = item.checkout.kind === 'worktree' ? item.checkout.name : (item.checkout.branch ?? 'project folder');
  return (
    <button className={`item ${active ? 'active' : ''}`} onClick={() => selectWorkItem(item.id)} title={`${title}\n${where}`}>
      <span>
        <span className="item-title">{title}</span>
        {item.waiting ? (
          <small className="small">
            {relativeTime(Date.parse(item.waiting.since))} · {item.waiting.on}
          </small>
        ) : (
          <small className="small">
            {relativeTime(Date.parse(item.updatedAt))} · <GitBranch size={10} /> {where}
          </small>
        )}
      </span>
    </button>
  );
}

// ------------------------------------------------------------------ the change itself

function ReviewMain({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const [open, setOpen] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const git = changes?.git;
  const base = git?.baseRef?.replace(/^origin\//, '');
  const diffUrl = (path: string, uncommitted = false) => `/projects/${projectId}/work/${item.id}/diff?path=${encodeURIComponent(path)}${uncommitted ? '&uncommitted=1' : ''}`;
  const totals = useMemo(() => (changes?.files ?? []).reduce((t, f) => ({ add: t.add + (f.additions ?? 0), del: t.del + (f.deletions ?? 0) }), { add: 0, del: 0 }), [changes]);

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
          {item.ticket ? (
            <button className="ticket-chip" onClick={() => openTicket(item.ticket!.identifier)} title="Open the ticket">
              {item.ticket.identifier}
            </button>
          ) : null}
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
            Its pull request is open. Review comments, Push and the Monitor sessions are in{' '}
            <button className="link" onClick={() => openMonitor(item.id)}>
              Monitor
            </button>
            .
          </p>
        ) : null}
        {!changes ? <LoaderCircle size={16} className="spin" /> : null}
        {changes?.error ? <p className="form-error">{changes.error}</p> : null}
        {git?.checkedOutInstead ? (
          <p className="notice">
            The project’s folder has <code>{git.checkedOutInstead}</code> checked out now, so uncommitted files of <code>{git.branch}</code> cannot be shown.
          </p>
        ) : null}

        {git?.uncommitted.length ? (
          <section className="card review-uncommitted">
            <h3>
              <TriangleAlert size={14} /> Uncommitted · {git.uncommitted.length}
            </h3>
            <p className="small">Not in the pull request until they are committed.</p>
            {git.uncommitted.map((f) => (
              <div key={f.path}>
                <button className="file-line" onClick={() => setOpen(open === `u:${f.path}` ? null : `u:${f.path}`)}>
                  <span className={`st ${LETTER[f.status] ?? ''}`}>{LETTER[f.status] ?? '·'}</span>
                  <span className="p">{f.path}</span>
                </button>
                {open === `u:${f.path}` ? <LoadedDiff url={diffUrl(f.path, true)} /> : null}
              </div>
            ))}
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
      </article>
    </div>
  );
}
