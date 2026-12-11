/**
 * Reviewing someone else's pull request in PRs › Open PRs (docs/plans/review-others-prs.md): its change at
 * the review's commit, read with local git (Files changed); the person's checks, run in a checkout of that
 * commit (Checks); and Your review: drafts, the text and the decision, posted only by Submit review (R1).
 */
import { Check, ChevronDown, ChevronRight, ExternalLink, FoldVertical, Info, LoaderCircle, MessageSquarePlus, Pencil, UnfoldVertical, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EVENT_LABEL, placeLabel, prCheckIsStale, type CommentPlace, type DiffRow, type DraftComment, type PrChanges, type PrCheckReport, type PrReview, type Proposal, type ReviewEvent } from '../../../shared/prReview';
import type { PrComment, PrRead } from '../../../shared/work';
import { api, ApiError } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { loadOpenPr, loadOpenPrs, loadReviewSkills, openSessionTab, setSkillPref, toast, useStore } from '../../lib/store';
import { DiffLines, LETTER, rangePlace, rowPlace } from '../DiffView';
import { Markdown } from '../Markdown';
import { CheckCard, RunCheckMenu, useCheckReports } from '../review/CheckRun';
import { checkSkill, severityTone, suggestCheck } from '../review/ReviewChecks';
import { MenuButton, Popover } from '../Sheet';
import { EvidenceLabel } from '../viz/Evidence';
import { Discussion } from './Discussion';

const short = (sha: string) => sha.slice(0, 7);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The change at the review's commit (or the pull request's latest, before there is a review), and the review. */
export function usePrReview(number: number) {
  const projectId = useStore((s) => s.projectId);
  const [changes, setChanges] = useState<PrChanges | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    async (refresh = false) => {
      try {
        setChanges(await api<PrChanges>(`/projects/${projectId}/prs/${number}/changes${refresh ? '?refresh=1' : ''}`));
        setError(null);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [projectId, number],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const setReview = useCallback((review: PrReview | null) => setChanges((c) => (c ? { ...c, review } : c)), []);
  const base = `/projects/${projectId}/prs/${number}`;
  return { changes, error, load, setReview, base, review: changes?.review ?? null };
}
export type PrReviewState = ReturnType<typeof usePrReview>;

// ------------------------------------------------------------------ drafts

function DraftEditor({ initial = '', place, onSave, onCancel, saveLabel = 'Save draft' }: { initial?: string; place: string; onSave: (text: string) => Promise<void>; onCancel: () => void; saveLabel?: string }) {
  const [text, setText] = useState(initial);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await onSave(text);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="draft-editor">
      <div className="flex">
        <span className="small">{place}</span>
        <span className="spacer" />
        <button className="link" onClick={() => setPreview(!preview)}>
          {preview ? 'Edit' : 'Preview'}
        </button>
      </div>
      {preview ? (
        <div className="pr-preview">{text.trim() ? <Markdown text={text} /> : <p className="small">Nothing yet.</p>}</div>
      ) : (
        <textarea
          className="field"
          rows={4}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) void save();
            if (e.key === 'Escape') onCancel();
          }}
          placeholder="Markdown. A ```suggestion block proposes a change, as on GitHub."
          aria-label="Comment"
        />
      )}
      <div className="flex comment-actions">
        <span className="spacer" />
        <button className="secondary tiny" onClick={onCancel}>
          Cancel
        </button>
        <button className="primary tiny" disabled={!text.trim() || busy} onClick={() => void save()}>
          {busy ? <LoaderCircle size={11} className="spin" /> : null} {saveLabel}
        </button>
      </div>
    </div>
  );
}

function DraftCard({ draft, rv }: { draft: DraftComment; rv: PrReviewState }) {
  const [editing, setEditing] = useState(false);
  async function remove() {
    try {
      rv.setReview(await api<PrReview>(`${rv.base}/review/drafts/${draft.id}`, { method: 'DELETE' }));
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }
  if (editing)
    return (
      <DraftEditor
        initial={draft.body}
        place={`Draft · ${placeLabel(draft)}`}
        onCancel={() => setEditing(false)}
        onSave={async (body) => {
          rv.setReview(await api<PrReview>(`${rv.base}/review/drafts/${draft.id}`, { method: 'PATCH', body: { body } }));
          setEditing(false);
        }}
      />
    );
  return (
    <div className="draft-card" id={`draft-${draft.id}`}>
      <div className="flex">
        <span className="tag amber">Draft</span>
        <span className="small">{draft.startLine !== undefined ? placeLabel(draft).replace(/^.*:/, 'lines ') : draft.line !== undefined ? '' : 'on the file'}</span>
        {draft.fromCheck ? <span className="small">from a check</span> : null}
        <span className="spacer" />
        <button className="icon-button" title="Edit" aria-label="Edit the draft" onClick={() => setEditing(true)}>
          <Pencil size={12} />
        </button>
        <button className="icon-button" title="Delete the draft" aria-label="Delete the draft" onClick={() => void remove()}>
          <X size={12} />
        </button>
      </div>
      <Markdown text={draft.body} />
    </div>
  );
}

/** Saves a new draft at a place of the review's commit; the first one starts the review (R2). */
async function addDraft(rv: PrReviewState, place: CommentPlace, body: string, proposal?: { checkId: string; key: string }) {
  rv.setReview(await api<PrReview>(`${rv.base}/review/drafts`, { method: 'POST', body: { head: rv.changes!.head, ...place, body, ...(proposal ? { proposal } : {}) } }));
}

// ------------------------------------------------------------------ Files changed

/**
 * The files at the review's commit, folded until opened. GitHub's discussions show under their line only
 * when the review is on GitHub's latest commit, where their lines are; otherwise they stay in Conversation.
 */
export function FilesChanged({ rv, read, open, setOpen }: { rv: PrReviewState; read?: PrRead; open: string[]; setOpen: (paths: string[]) => void }) {
  const c = rv.changes;
  const totals = useMemo(() => (c?.files ?? []).reduce((t, f) => ({ add: t.add + (f.additions ?? 0), del: t.del + (f.deletions ?? 0) }), { add: 0, del: 0 }), [c]);
  if (rv.error) return <p className="form-error">{rv.error}</p>;
  if (!c) return <LoaderCircle size={16} className="spin" />;
  const threads = read && read.merge.head === c.head ? read.comments.filter((x) => x.thread && !x.thread.outdated && x.thread.line !== undefined) : [];
  const toggle = (path: string) => setOpen(open.includes(path) ? open.filter((p) => p !== path) : [...open, path]);
  return (
    <section className="pr-files">
      <p className="small">
        {plural(c.files.length, 'file')} <span className="add">+{totals.add}</span> <span className="del">−{totals.del}</span> · at <code>{short(c.head)}</code> against the merge-base with <code>{c.base}</code>. Nothing is checked out to read it. <EvidenceLabel evidence="observed" source={{ kind: 'git' }} />
      </p>
      {c.files.map((f) => (
        <PrFile key={f.path} rv={rv} file={f} open={open.includes(f.path)} toggle={() => toggle(f.path)} threads={threads.filter((x) => x.thread!.path === f.path)} />
      ))}
      {c.commits.length ? (
        <p className="small pr-commits">
          {plural(c.commits.length, 'commit')}: {c.commits.slice(0, 5).map((x) => x.subject).join(' · ')}
          {c.commits.length > 5 ? ' · …' : ''}
        </p>
      ) : null}
    </section>
  );
}

function PrFile({ rv, file, open, toggle, threads }: { rv: PrReviewState; file: PrChanges['files'][number]; open: boolean; toggle: () => void; threads: PrComment[] }) {
  const [diff, setDiff] = useState<{ diff: string; truncated: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ row: number | null; place: CommentPlace; range: [number, number] | null } | null>(null);
  const [whole, setWhole] = useState(false);
  const head = rv.changes!.head;
  // A deleted file has no new version to show more of.
  const expandable = file.status !== 'deleted';
  const loadFile = useCallback(async () => (await api<{ lines: string[] }>(`${rv.base}/file?path=${encodeURIComponent(file.path)}&head=${head}`)).lines, [rv.base, file.path, head]);
  const drafts = (rv.review?.drafts ?? []).filter((d) => d.path === file.path);
  useEffect(() => {
    if (!open) return;
    setDiff(null);
    void api<{ diff: string; truncated: boolean }>(`${rv.base}/diff?path=${encodeURIComponent(file.path)}&head=${head}`).then(setDiff, (e: Error) => setFailed(e.message));
  }, [open, head, file.path]);

  const editor = (place: CommentPlace) => (
    <DraftEditor
      place={`New comment · ${placeLabel(place)}`}
      onCancel={() => setEditing(null)}
      onSave={async (body) => {
        await addDraft(rv, place, body);
        setEditing(null);
      }}
    />
  );
  const below = (i: number, rows: DiffRow[]): ReactNode => {
    const at = rowPlace(rows[i]);
    const here = (p: { line?: number; side?: string }) => !!at && p.line === at.line && (p.side ?? 'RIGHT') === at.side;
    const ds = drafts.filter((d) => d.line !== undefined && here(d));
    const ts = threads.filter((t) => here({ line: t.thread!.line, side: t.thread!.side }));
    const edit = editing?.row === i;
    if (!ds.length && !ts.length && !edit) return null;
    return (
      <div className="dl-below">
        {ts.map((t) => (
          <Discussion key={t.id} c={t} isNew={() => false} startFolded={t.thread!.resolved} />
        ))}
        {ds.map((d) => (
          <DraftCard key={d.id} draft={d} rv={rv} />
        ))}
        {edit ? editor(editing!.place) : null}
      </div>
    );
  };

  return (
    <div className="pr-file">
      <div className="pr-file-head">
        <button className="file-line" onClick={toggle} aria-expanded={open} title={file.from ? `Renamed from ${file.from}` : undefined}>
          <span className={`st ${LETTER[file.status] ?? ''}`}>{LETTER[file.status] ?? '·'}</span>
          <span className="p">{file.path}</span>
          {file.additions !== undefined ? (
            <span className="mark">
              <span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span>
            </span>
          ) : null}
          {drafts.length ? <span className="tag amber">{plural(drafts.length, 'draft')}</span> : null}
        </button>
        {expandable ? (
          <button
            className="icon-button"
            title={whole ? 'Show only the changes' : 'Show the whole file'}
            aria-label={whole ? `Show only the changes in ${file.path}` : `Show the whole of ${file.path}`}
            aria-pressed={whole}
            onClick={() => {
              setWhole(!whole);
              if (!open) toggle();
            }}
          >
            {whole ? <FoldVertical size={13} /> : <UnfoldVertical size={13} />}
          </button>
        ) : null}
        <button className="icon-button" title="Comment on the whole file" aria-label={`Comment on ${file.path}`} onClick={() => setEditing({ row: null, place: { path: file.path }, range: null })}>
          <MessageSquarePlus size={13} />
        </button>
      </div>
      {editing?.row === null ? editor(editing.place) : null}
      {drafts
        .filter((d) => d.line === undefined)
        .map((d) => (
          <DraftCard key={d.id} draft={d} rv={rv} />
        ))}
      {open ? (
        failed ? (
          <p className="form-error">{failed}</p>
        ) : diff ? (
          <DiffLines
            diff={diff.diff}
            truncated={diff.truncated}
            {...(expandable ? { loadFile, whole } : {})}
            picked={editing?.range ?? null}
            below={below}
            onPick={(from, to, rows) => {
              const place = rangePlace(file.path, rows, from, to);
              if (place) setEditing({ row: Math.max(from, to), place, range: [from, to] });
            }}
          />
        ) : (
          <LoaderCircle size={14} className="spin" />
        )
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ Checks

/**
 * R-D8's warning, then the checks: one card per check (the shared CheckCard), each with what it proposes. No
 * verdicts here (R-D11). Run a check starts one (V3); nothing is posted from a check without a click (V4).
 */
export function PrChecks({ rv, onSummary }: { rv: PrReviewState; onSummary: (text: string) => void }) {
  const projectId = useStore((s) => s.projectId);
  const skills = useStore((s) => s.reviewSkillList);
  const pref = useStore((s) => s.reviewSkills);
  const checks = rv.review?.checks ?? [];
  const handled = (rv.review?.proposals ?? []).length;
  const reports = useCheckReports<PrCheckReport>(`${rv.base}/review/checks`, checks, handled);
  useEffect(() => {
    void loadReviewSkills();
  }, [projectId]);
  const c = rv.changes;
  if (!c) return rv.error ? <p className="form-error">{rv.error}</p> : <LoaderCircle size={16} className="spin" />;
  const run = async (skill: string) => {
    const r = await api<{ review: PrReview; sessionId: string }>(`${rv.base}/review/checks`, { method: 'POST', body: { skill, head: c.head } });
    rv.setReview(r.review);
    toast(`/${skill} is checking the pull request in its own session.`, 'info', { label: 'Open', run: () => openSessionTab(r.sessionId) });
  };
  const newest = [...checks].reverse();
  const proposed = newest.reduce((n, x) => n + (reports[x.id]?.proposals?.length ?? 0), 0);
  const lastRun = (skill: string) => {
    const x = newest.find((k) => k.skill === skill);
    return x ? relativeTime(Date.parse(x.startedAt)).toLowerCase() : undefined;
  };
  return (
    <div className="review-checks">
      {c.warnings.length ? (
        <div className="notice warn-notice">
          <b>Before you run a check:</b>
          {c.warnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
        </div>
      ) : null}
      <div className="checks-head">
        <h2>Checks</h2>
        {proposed ? <span className="small">{plural(proposed, 'comment')} proposed</span> : null}
        <span className="spacer" />
        <RunCheckMenu skills={skills.map(checkSkill)} pref={pref} suggest={suggestCheck} lastRun={lastRun} onChoose={(names) => setSkillPref('reviewSkills', names)} run={run} primary={!checks.length} />
      </div>
      <p className="small checks-safety">
        <Info size={13} /> Checks run this pull request’s code on your Mac, in a checkout of {short(c.head)} with no branch, in your default permission mode. Nothing is posted to GitHub until you choose.
      </p>
      {newest.map((x) => (
        <PrCheckCard key={x.id} rv={rv} check={x} report={reports[x.id]} onSummary={onSummary} again={() => run(x.skill)} />
      ))}
    </div>
  );
}

/** What became of a check's proposals once none is left to decide on. */
function handledText(handled: PrReview['proposals']): string {
  const n = (outcome: PrReview['proposals'][number]['outcome']) => handled.filter((p) => p.outcome === outcome).length;
  const parts = [n('drafted') ? `${n('drafted')} in your review` : '', n('posted') ? `${n('posted')} posted` : '', n('dismissed') ? `${n('dismissed')} dismissed` : ''].filter(Boolean);
  return `${handled.length === 1 ? 'Its proposed comment is' : `All ${handled.length} of its proposed comments are`} dealt with: ${parts.join(', ')}.`;
}

function PrCheckCard({ rv, check, report, onSummary, again }: { rv: PrReviewState; check: PrReview['checks'][number]; report?: PrCheckReport; onSummary: (text: string) => void; again: () => Promise<void> }) {
  const stale = !!rv.review && prCheckIsStale(check, rv.review);
  const handled = (rv.review?.proposals ?? []).filter((p) => p.checkId === check.id);
  return (
    <CheckCard
      skill={check.skill}
      sessionId={check.sessionId}
      startedAt={check.startedAt}
      run={report?.run}
      excerpt={report?.excerpt}
      finished={!!report?.finished}
      stale={stale}
      staleText="Your review moved to another commit since this check"
      meta={<> · on {short(check.code.head)}</>}
      again={again}
    >
      {report?.finished && report.proposals === null ? <p className="check-card-note">This report has no proposed comments. Run it again to get them.</p> : null}
      {report?.finished && report.proposals?.length === 0 ? <p className={`check-card-note ${handled.length ? '' : 'ov-green'}`}>{handled.length ? handledText(handled) : 'It proposes no comments.'}</p> : null}
      {stale && report?.proposals?.length ? <p className="check-card-note">Its {plural(report.proposals.length, 'proposed comment')} were about an earlier commit. Run it again on this one.</p> : null}
      {!stale && report?.proposals?.length ? report.proposals.map((x) => <ProposalCard key={x.key} rv={rv} checkId={check.id} proposal={x} onSummary={onSummary} />) : null}
    </CheckCard>
  );
}

/**
 * One proposed comment (D4): where it goes, the short comment in a box to edit, the check's full explanation
 * under Details. Add to review keeps it as a draft for Submit review; Dismiss drops it; Comment now, in ⋯,
 * posts it on its line at once (GitHub's single comment). Nothing is posted without a click (V4).
 */
function ProposalCard({ rv, checkId, proposal: x, onSummary }: { rv: PrReviewState; checkId: string; proposal: Proposal; onSummary: (text: string) => void }) {
  const [text, setText] = useState(x.body);
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState<'post' | 'draft' | 'dismiss' | null>(null);
  const where = x.on === 'review' ? 'For your review’s text (its file is not in the change)' : x.on === 'file' ? `${x.path} (the whole file; its line is not in the diff)` : placeLabel(x);
  const place: CommentPlace = x.on === 'line' ? { path: x.path, line: x.line, side: x.side, startLine: x.startLine, startSide: x.startSide } : { path: x.path };
  const mark = async (outcome: 'drafted' | 'dismissed') => rv.setReview(await api<PrReview>(`${rv.base}/review/proposals`, { method: 'POST', body: { checkId, key: x.key, outcome } }));
  async function act(kind: 'post' | 'draft' | 'dismiss') {
    setBusy(kind);
    try {
      if (kind === 'dismiss') await mark('dismissed');
      else if (x.on === 'review') {
        onSummary(text.trim());
        await mark('drafted');
      } else if (kind === 'draft') await addDraft(rv, place, text.trim(), { checkId, key: x.key });
      else {
        const r = await api<{ review: PrReview; url?: string }>(`${rv.base}/review/comment`, { method: 'POST', body: { head: rv.changes!.head, ...place, body: text.trim(), proposal: { checkId, key: x.key } } });
        rv.setReview(r.review);
        toast(`Commented on ${placeLabel(place)}`, 'info', r.url ? { label: 'Open', run: () => window.open(r.url, '_blank', 'noopener') } : undefined);
      }
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="proposal-row">
      <div className="fix-row-title">
        {x.severity ? <span className={`pill ${severityTone(x.severity)}`}>{x.severity}</span> : null}
        <code className="fix-where">{where}</code>
        <span className="spacer" />
        {x.details ? (
          <button className="link" onClick={() => setDetails(!details)} aria-expanded={details}>
            {details ? 'Hide details' : 'Details'}
          </button>
        ) : null}
      </div>
      {details && x.details ? (
        <div className="proposal-details">
          <Markdown text={x.details} />
        </div>
      ) : null}
      <textarea className="field" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Comment on ${where}`} />
      <div className="flex comment-actions">
        <button className="link muted-link" disabled={!!busy} onClick={() => void act('dismiss')}>
          Dismiss
        </button>
        <span className="spacer" />
        {x.on === 'review' ? null : <MenuButton icon label="More for this comment" items={[{ label: 'Comment now', hint: `Posts it on ${placeLabel(place)} on GitHub at once, on its own`, disabled: !!busy || !text.trim(), run: () => void act('post') }]} />}
        <button className="secondary bordered tiny" disabled={!!busy || !text.trim()} onClick={() => void act('draft')} title={x.on === 'review' ? 'Into your review’s text, sent by Submit review' : 'A draft, sent with your other drafts by Submit review'}>
          {busy === 'draft' || busy === 'post' ? <LoaderCircle size={11} className="spin" /> : null} {x.on === 'review' ? 'Add to your text' : 'Add to review'}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Your review

/**
 * The commit reviewed and what came since (Update to latest, R-D5); the drafts; the text and the decision;
 * Submit review (R1, R2); what was submitted from here; Done reviewing (R-D12).
 */
export function YourReview({ number, rv, read, mine, summary, setSummary, onGo }: { number: number; rv: PrReviewState; read?: PrRead; mine: boolean; summary: string; setSummary: (s: string) => void; onGo: (d: DraftComment) => void }) {
  const [event, setEvent] = useState<ReviewEvent>('COMMENT');
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState<'submit' | 'update' | 'done' | null>(null);
  const [ask, setAsk] = useState<{ kind: 'newer' | 'done'; text: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [historyShown, setHistoryShown] = useState(false);
  const c = rv.changes;
  const r = rv.review;
  const drafts = r?.drafts ?? [];
  const open = (read?.pr.state ?? 'open') === 'open';
  const saved = r?.summary ?? '';
  useEffect(() => {
    if (mine) setEvent('COMMENT');
  }, [mine]);

  async function saveSummary() {
    if (!c || summary === saved) return;
    try {
      const x = await api<PrReview | null>(`${rv.base}/review/summary`, { method: 'PUT', body: { head: c.head, summary, submitted: r?.submitted.length ?? 0 } });
      if (x) rv.setReview(x);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  async function submit(confirmNewer = false, onHead?: string) {
    if (!c) return;
    setBusy('submit');
    setProblem(null);
    try {
      const x = await api<{ review: PrReview; submission: { url?: string } }>(`${rv.base}/review/submit`, { method: 'POST', body: { event, summary, head: onHead ?? c.head, drafts: drafts.map((d) => ({ id: d.id, updatedAt: d.updatedAt })), confirmNewer } });
      // Ready for the next review: no text, Comment, the editor (sent drafts are gone from the review itself).
      setAsk(null);
      setSummary('');
      setEvent('COMMENT');
      setPreview(false);
      rv.setReview(x.review);
      toast(`${EVENT_LABEL[event] === 'Comment' ? 'Review' : EVENT_LABEL[event]} submitted on GitHub`, 'info', x.submission.url ? { label: 'Open', run: () => window.open(x.submission.url, '_blank', 'noopener') } : undefined);
      void loadOpenPr(number, true).catch(() => {});
      void loadOpenPrs();
    } catch (err) {
      const code = err instanceof ApiError ? err.data?.code : undefined;
      // The author pushed while you reviewed. With no line drafts nothing belongs to the old commit: move, then submit.
      if (code === 'newer' && !drafts.length) {
        setBusy(null);
        const head = await update(true);
        if (head) return void (await submit(false, head));
      }
      if (code === 'newer') setAsk({ kind: 'newer', text: (err as Error).message });
      else setProblem((err as Error).message);
      if (code === 'drafts' || code === 'moved') void rv.load();
    } finally {
      setBusy(null);
    }
  }

  /** Update to latest. `quiet`: done without asking (no drafts), so a refusal only leaves the banner. The new commit, or null. */
  async function update(quiet = false): Promise<string | null> {
    setBusy('update');
    try {
      const x = await api<PrReview>(`${rv.base}/review/update`, { method: 'POST' });
      setAsk(null); // a "newer commit" question was about the commit just left
      await rv.load(true);
      return x.head;
    } catch (err) {
      if (!quiet) toast((err as Error).message, 'error');
      return null;
    } finally {
      setBusy(null);
    }
  }

  // With no line drafts, nothing ties the review to its commit: it follows the pull request's latest, once per new commit.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!c || c.head === c.latest || drafts.length || !open || busy || followed.current === c.latest) return;
    followed.current = c.latest;
    void update(true);
  }, [c?.head, c?.latest, drafts.length, open, busy]);

  async function done(confirm = false) {
    setBusy('done');
    try {
      await api(`${rv.base}/review/done`, { method: 'POST', body: { confirm } });
      setAsk(null);
      setSummary('');
      await rv.load();
      void loadOpenPrs();
    } catch (err) {
      if (err instanceof ApiError && err.data?.code === 'drafts') setAsk({ kind: 'done', text: err.message });
      else toast((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  const needsText = event === 'REQUEST_CHANGES' || (event === 'COMMENT' && !drafts.length);
  return (
    <aside className="inspector" aria-label="Your review">
      <div className="inspector-head review-head">
        <h2>Your review</h2>
        <Popover className="icon-button" title="How your review works" label={<Info size={14} />}>
          <p className="small popover-text">Drafts stay here until you submit. Submit review posts them, your text and your decision to GitHub in one request, with your login. Comments on a whole file go into your text, under the file’s name.</p>
        </Popover>
      </div>
      <div className="panel">
        {!c ? (
          rv.error ? <p className="form-error">{rv.error}</p> : <LoaderCircle size={16} className="spin" />
        ) : (
          <>
            <section className="card">
              {c.head === c.latest ? (
                <p className="small review-commit">
                  <Check size={12} className="ov-green" /> On <code>{short(c.head)}</code>, the latest commit
                </p>
              ) : (
                <>
                  <p className="small review-commit">
                    On <code>{short(c.head)}</code>. {c.newer === null ? 'The author rewrote the pull request since.' : `${plural(c.newer, 'newer commit')} on GitHub.`}
                  </p>
                  <button className="secondary bordered tiny" disabled={!!drafts.length || busy === 'update' || !open} title={drafts.length ? 'Your drafts’ lines belong to this commit: submit or delete them first. Without drafts, the review follows the latest commit by itself.' : 'Review the latest commit instead'} onClick={() => void update()}>
                    {busy === 'update' ? <LoaderCircle size={11} className="spin" /> : null} Update to latest
                  </button>
                </>
              )}
            </section>

            <section className="card">
              <h3>{drafts.length ? `${plural(drafts.length, 'comment')} to post` : 'No comments yet'}</h3>
              {drafts.length ? (
                drafts.map((d) => (
                  <button key={d.id} className="draft-line" onClick={() => onGo(d)} title={d.body}>
                    <code>{placeLabel(d)}</code>
                    <span>{d.body.split('\n')[0]}</span>
                  </button>
                ))
              ) : (
                <p className="small">Use + on a line in Files changed, or Add to review on what a check proposes.</p>
              )}
            </section>

            {open ? (
              <section className="card">
                <h3>Decision</h3>
                <div className="segmented" role="radiogroup" aria-label="Decision">
                  {(['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const).map((e) => (
                    <button key={e} role="radio" aria-checked={event === e} className={event === e ? 'active' : ''} disabled={mine && e !== 'COMMENT'} title={mine && e !== 'COMMENT' ? 'GitHub does not let the author approve or request changes' : undefined} onClick={() => setEvent(e)}>
                      {e === 'REQUEST_CHANGES' ? 'Changes' : EVENT_LABEL[e]}
                    </button>
                  ))}
                </div>
                <div className="card-head review-text-head">
                  <label className="field-label" htmlFor={`review-text-${number}`}>
                    {event === 'REQUEST_CHANGES' ? 'What has to change' : 'Overall comment'} {needsText ? null : <span className="muted">(optional)</span>}
                  </label>
                  <button className="link" onClick={() => setPreview(!preview)}>
                    {preview ? 'Edit' : 'Preview'}
                  </button>
                </div>
                {preview ? (
                  <div className="pr-preview">{summary.trim() ? <Markdown text={summary} /> : <p className="small">Nothing yet.</p>}</div>
                ) : (
                  <textarea id={`review-text-${number}`} className="field" rows={4} value={summary} onChange={(e) => setSummary(e.target.value)} onBlur={() => void saveSummary()} placeholder="Markdown" />
                )}
                {problem ? <p className="form-error">{problem}</p> : null}
                {ask?.kind === 'newer' ? (
                  <div className="notice">
                    {ask.text}
                    <div className="flex comment-actions">
                      <span className="spacer" />
                      <button className="secondary tiny" onClick={() => setAsk(null)}>
                        Cancel
                      </button>
                      <button className="secondary tiny" disabled={!!drafts.length || busy !== null} title={drafts.length ? 'Submit or delete your drafts first: their lines belong to this commit' : 'Review the latest commit instead, then submit'} onClick={() => void update()}>
                        {busy === 'update' ? <LoaderCircle size={11} className="spin" /> : null} Update to latest
                      </button>
                      <button className="primary tiny" disabled={busy !== null} onClick={() => void submit(true)}>
                        Submit anyway
                      </button>
                    </div>
                  </div>
                ) : (
                  <button className="primary submit-review" disabled={busy === 'submit' || (needsText && !summary.trim())} title={needsText && !summary.trim() ? (event === 'REQUEST_CHANGES' ? 'Say what has to change' : 'Write a comment, on a line or here') : undefined} onClick={() => void submit()}>
                    {busy === 'submit' ? <LoaderCircle size={12} className="spin" /> : null} Submit review{drafts.length ? ` · ${plural(drafts.length, 'comment')}` : ''}
                  </button>
                )}
                <p className="card-note">
                  Posts {drafts.length ? `${plural(drafts.length, 'comment')} and ` : ''}your decision to GitHub, as you, on {short(c.head)}.
                </p>
              </section>
            ) : (
              <p className="notice">The pull request is {read?.pr.state}: GitHub takes no review of it.</p>
            )}

            {r?.submitted.length || r?.posted?.length ? (
              <section className="card">
                <button className="index-group-head index-more" aria-expanded={historyShown} onClick={() => setHistoryShown(!historyShown)}>
                  {historyShown ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Submitted from here <span className="ov-count">{(r.submitted.length ?? 0) + (r.posted?.length ?? 0)}</span>
                </button>
                {historyShown ? [...r.submitted.map((x) => ({ at: x.at, url: x.url, label: `${EVENT_LABEL[x.event]} · ${plural(x.comments, 'comment')} · on ${short(x.commit)}` })), ...(r.posted ?? []).map((x) => ({ at: x.at, url: x.url, label: `Comment · ${placeLabel(x)}` }))]
                  .sort((a, b) => b.at.localeCompare(a.at))
                  .map((x) => (
                    <div key={x.at} className="flex small">
                      <span>
                        {x.label} · {relativeTime(Date.parse(x.at)).toLowerCase()}
                      </span>
                      <span className="spacer" />
                      {x.url ? (
                        <a className="link" href={x.url} target="_blank" rel="noopener noreferrer" aria-label="On GitHub">
                          <ExternalLink size={11} />
                        </a>
                      ) : null}
                    </div>
                  )) : null}
              </section>
            ) : null}

            {r ? (
              <section className="card">
                {!open && r.checkout ? <p className="small">The pull request is {read?.pr.state}. Done reviewing removes the review’s worktree.</p> : null}
                {ask?.kind === 'done' ? (
                  <div className="notice">
                    {ask.text}
                    <div className="flex comment-actions">
                      <span className="spacer" />
                      <button className="secondary tiny" onClick={() => setAsk(null)}>
                        Keep reviewing
                      </button>
                      <button className="primary tiny" disabled={busy === 'done'} onClick={() => void done(true)}>
                        Done reviewing
                      </button>
                    </div>
                  </div>
                ) : (
                  <button className="link muted-link" disabled={busy === 'done'} onClick={() => void done()} title="Removes the review’s worktree (never with --force) and its refs. What you submitted stays recorded.">
                    {busy === 'done' ? <LoaderCircle size={11} className="spin" /> : null} Done reviewing: remove its checkout
                  </button>
                )}
              </section>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}
