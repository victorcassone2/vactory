/**
 * The pull request: its branch, base, title and description, created on the person's click only.
 * Vactory pushes and runs gh with fixed arguments. Uncommitted files are committed first, next to it.
 */
import { ExternalLink, GitPullRequestArrow, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { BoardResult } from '../../../shared/board';
import type { WorkChanges, WorkItem, WorkItemListed } from '../../../shared/work';
import { api, ApiError } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { followToMonitor, moveWork, reportBoard, toast, upsertWorkItem, useStore } from '../../lib/store';
import { Markdown } from '../Markdown';
import { EvidenceLabel } from '../viz/Evidence';
import { ReviewersField } from './ReviewersField';
import { COMMIT_MESSAGE } from './UncommittedFiles';

interface PrDefaults {
  exists: boolean;
  branch?: string;
  upstream?: boolean;
  suggestedBranch?: string;
  base?: string;
  bases?: string[];
  template?: string | null;
}
interface Draft {
  title: string;
  body: string;
  draftedByClaude?: boolean;
  /** GitHub logins to ask for a review. */
  reviewers?: string[];
}
/** Problems Create PR stopped on, and what the person can do about each. */
type Blocked = { code: string; error: string; files?: { path: string; status: string }[]; problems?: string[]; steps?: string[] };

const DRAFT_KEY = (id: string) => `factory.prDraft.${id}`;
const DRAFT_PR = 'factory.prAsDraft';

function loadDraft(id: string): Draft {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY(id)) ?? 'null') ?? { title: '', body: '' };
  } catch {
    return { title: '', body: '' };
  }
}

/** The work's pull request; in Review, the form for a new one, also when the last one was closed without merging. */
export function PullRequestCard({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const wantsOne = item.phase === 'review' && !item.waiting && (!item.pr?.url || item.pr.state === 'closed');
  return (
    <>
      {item.pr?.url ? <OpenPullRequest item={item} /> : null}
      {wantsOne ? <NewPullRequest item={item} changes={changes} reload={reload} /> : null}
    </>
  );
}

function NewPullRequest({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const [defaults, setDefaults] = useState<PrDefaults | null>(null);
  const [draft, setDraftState] = useState<Draft>(() => loadDraft(item.id));
  const [branch, setBranch] = useState('');
  const [base, setBase] = useState('');
  const [asDraft, setAsDraft] = useState(() => localStorage.getItem(DRAFT_PR) === '1');
  const [preview, setPreview] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [raw, setRaw] = useState<string | null>(null);
  const setDraft = (change: Partial<Draft>) =>
    setDraftState((d) => {
      const next = { ...d, ...change };
      localStorage.setItem(DRAFT_KEY(item.id), JSON.stringify(next));
      return next;
    });
  /** Typed into Reviewers and not chosen yet. */
  const [reviewer, setReviewer] = useState('');

  useEffect(() => {
    void api<PrDefaults>(`/projects/${projectId}/work/${item.id}/pr`).then((d) => {
      setDefaults(d);
      setBranch(d.suggestedBranch ?? d.branch ?? '');
      setBase(d.base ?? d.bases?.[0] ?? '');
    }, () => setDefaults({ exists: false }));
  }, [projectId, item.id]);

  async function draftWithClaude() {
    setDrafting(true);
    setRaw(null);
    try {
      const r = await api<{ title?: string; body?: string; raw?: string }>(`/projects/${projectId}/work/${item.id}/pr/draft`, { method: 'POST' });
      if (r.title !== undefined) setDraft({ title: r.title, body: r.body ?? '', draftedByClaude: true });
      else setRaw(r.raw ?? '');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setDrafting(false);
    }
  }

  async function createPr(confirm = false) {
    setCreating(true);
    setBlocked(null);
    try {
      localStorage.setItem(DRAFT_PR, asDraft ? '1' : '0');
      const reviewers = draft.reviewers ?? [];
      const r = await api<{ item: WorkItem; url: string; steps: string[]; reviewError?: string; board?: BoardResult }>(`/projects/${projectId}/work/${item.id}/pr`, {
        method: 'POST',
        body: { title: draft.title, body: draft.body, base, branch, draft: asDraft, draftedByClaude: !!draft.draftedByClaude, reviewers, confirm },
      });
      upsertWorkItem(r.item);
      localStorage.removeItem(DRAFT_KEY(item.id));
      followToMonitor(item.id);
      const openPr = () => void window.open(r.url, '_blank', 'noopener,noreferrer');
      if (!r.reviewError) {
        openPr();
        toast(r.steps.join(' · '));
      }
      // Only when it did not go as the steps say: usually the ticket is already there.
      if (r.board && (r.board.result === 'failed' || r.board.result === 'moved')) reportBoard(r.item.ticket?.id, r.board);
      // Last, and without the new tab, which would hide it.
      if (r.reviewError) toast(`The pull request is open, but ${r.reviewError}`, 'error', { label: 'Open it', run: openPr });
    } catch (err) {
      if (err instanceof ApiError && err.data?.code) {
        setBlocked(err.data as unknown as Blocked);
        if (err.data.code === 'uncommitted') reload(); // the change lists them, to commit there
      } else toast((err as Error).message, 'error');
    } finally {
      setCreating(false);
    }
  }

  if (!defaults) return null;
  if (!defaults.exists) return null;
  // What it stopped on is done once the change has no uncommitted files.
  const committed = blocked?.code === 'uncommitted' && changes?.git.uncommitted.length === 0;
  const renaming = !!defaults.branch && branch.trim() !== defaults.branch;
  return (
    <section className="card">
      <div className="card-head">
        <h3>{item.pr?.url ? 'New pull request' : 'Pull request'}</h3>
        <button className="link" disabled={drafting} onClick={() => void draftWithClaude()} title="One turn of Claude Code in Plan mode, saving no session">
          {drafting ? <LoaderCircle size={11} className="spin" /> : <Sparkles size={11} />} Draft with Claude
        </button>
      </div>
      <label className="field-label" htmlFor="pr-branch">
        Branch
      </label>
      <input id="pr-branch" className="field mono" value={branch} disabled={defaults.upstream} onChange={(e) => setBranch(e.target.value)} spellCheck={false} />
      {defaults.upstream ? (
        <p className="card-note">Already on the remote, so it keeps its name.</p>
      ) : renaming ? (
        <p className="card-note">
          Renames <code>{defaults.branch}</code>, which was never pushed{item.ticket?.branchName === branch.trim() ? '; Linear links a pull request to the ticket by this name' : ''}.
        </p>
      ) : null}
      <label className="field-label" htmlFor="pr-base">
        Into
      </label>
      <select id="pr-base" className="field-select" value={base} onChange={(e) => setBase(e.target.value)}>
        {(defaults.bases?.length ? defaults.bases : [base]).map((b) => (
          <option key={b} value={b}>
            {b}
          </option>
        ))}
      </select>
      <label className="field-label" htmlFor="pr-title">
        Title
      </label>
      <input id="pr-title" className="field" value={draft.title} onChange={(e) => setDraft({ title: e.target.value })} placeholder="What this pull request does" />
      <div className="flex between" style={{ marginTop: 8 }}>
        <span className="field-label" style={{ margin: 0 }}>
          Description
        </span>
        <button className="link" onClick={() => setPreview(!preview)}>
          {preview ? 'Edit' : 'Preview'}
        </button>
      </div>
      {preview ? (
        <div className="pr-preview">{draft.body.trim() ? <Markdown text={draft.body} /> : <p className="small">Nothing yet.</p>}</div>
      ) : (
        <textarea className="field mono" rows={9} value={draft.body} onChange={(e) => setDraft({ body: e.target.value })} placeholder={defaults.template ? `Markdown. The repository’s template is ${defaults.template}.` : 'Markdown'} aria-label="Description" />
      )}
      {draft.draftedByClaude ? (
        <p className="card-note">Drafted by Claude: edit before creating.</p>
      ) : null}
      {raw !== null ? (
        <div className="pr-raw">
          <p className="small">Claude did not answer in the expected form. Its reply:</p>
          <pre>{raw}</pre>
        </div>
      ) : null}
      <ReviewersField itemId={item.id} chosen={draft.reviewers ?? []} onChange={(reviewers) => setDraft({ reviewers })} typed={reviewer} onType={setReviewer} />
      <label className="check-line">
        <input type="checkbox" checked={asDraft} onChange={(e) => setAsDraft(e.target.checked)} /> Create as a draft
      </label>
      {blocked && !committed ? <BlockedNote blocked={blocked} onConfirm={() => void createPr(true)} /> : null}
      <button className="primary wide" style={{ marginTop: 10 }} disabled={creating || !draft.title.trim() || !branch.trim() || !base || !!reviewer.trim()} onClick={() => void createPr()}>
        {creating ? <LoaderCircle size={14} className="spin" /> : <GitPullRequestArrow size={13} />} Create pull request
      </button>
      <p className="card-note">
        {renaming ? 'Renames the branch, then ' : ''}pushes <code>{branch.trim() || '…'}</code> to origin (never with force) and creates the pull request with your GitHub CLI login{draft.reviewers?.length ? `, then asks ${draft.reviewers.join(', ')} to review it` : ''}.
      </p>
    </section>
  );
}

function BlockedNote({ blocked, onConfirm }: { blocked: Blocked; onConfirm: () => void }) {
  return (
    <div className="pr-blocked">
      <p>{blocked.error}</p>
      {blocked.files?.length ? (
        <ul>
          {blocked.files.slice(0, 12).map((f) => (
            <li key={f.path}>
              <code>{f.path}</code> <span className="small">{f.status}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {blocked.problems?.length ? (
        <ul>
          {blocked.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {blocked.steps?.length ? <p className="small">Done before it stopped: {blocked.steps.join(' · ')}</p> : null}
      {blocked.code === 'uncommitted' ? (
        <button className="secondary bordered tiny" onClick={() => document.getElementById(COMMIT_MESSAGE)?.focus()}>
          Commit them
        </button>
      ) : null}
      {blocked.code === 'confirm' ? (
        <button className="secondary bordered tiny" onClick={onConfirm}>
          Create anyway
        </button>
      ) : null}
    </div>
  );
}

function OpenPullRequest({ item }: { item: WorkItemListed }) {
  const projectId = useStore((s) => s.projectId);
  const [busy, setBusy] = useState(false);
  const pr = item.pr!;
  const open = pr.state !== 'merged' && pr.state !== 'closed';

  async function refresh(quiet = false) {
    setBusy(true);
    try {
      upsertWorkItem(await api<WorkItem>(`/projects/${projectId}/work/${item.id}/pr/refresh`, { method: 'POST' }));
    } catch (err) {
      if (!quiet) toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  // Read from GitHub when the work is opened.
  useEffect(() => {
    if (item.phase !== 'done' && open) void refresh(true);
  }, [item.id]);

  return (
    <section className="card">
      <div className="card-head">
        <h3>Pull request{pr.number ? ` #${pr.number}` : ''}</h3>
        <button className="icon-button" style={{ width: 24, height: 24 }} disabled={busy} title="Read it from GitHub again" aria-label="Refresh" onClick={() => void refresh()}>
          <RefreshCw size={12} className={busy ? 'spin' : ''} />
        </button>
      </div>
      <p className="pr-title-line">{pr.title}</p>
      <p className="small">
        <span className={`tag ${pr.state === 'merged' ? 'green' : pr.state === 'closed' ? 'red' : ''}`}>{pr.state === 'merged' ? 'Merged' : pr.state === 'closed' ? 'Closed' : pr.draft ? 'Draft' : 'Open'}</span> <code>{pr.branch}</code> → <code>{pr.base}</code>
      </p>
      <p className="small">
        <EvidenceLabel evidence="observed" source={{ kind: 'github' }} />
        {pr.readAt ? ` · read ${relativeTime(Date.parse(pr.readAt)).toLowerCase()}` : ''}
      </p>
      <a className="secondary bordered tiny pr-link" href={pr.url} target="_blank" rel="noopener noreferrer">
        <ExternalLink size={12} /> Open on GitHub
      </a>
      {item.phase === 'review' && open ? (
        <>
          <button className="primary wide" style={{ marginTop: 10 }} onClick={() => void moveWork(item.id, 'pr').catch((e: Error) => toast(e.message, 'error'))}>
            Back to Monitor
          </button>
          <p className="card-note">Its pull request is still open. Push new commits, and merge, in Monitor.</p>
        </>
      ) : null}
      {item.phase === 'review' && pr.state === 'closed' ? <p className="card-note">Closed without merging, so the work is not done. Create a new pull request below (one that was reopened is found), or close the work.</p> : null}
    </section>
  );
}
