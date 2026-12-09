/**
 * What the person does with work in Review: run checks, record findings, send it back to Work, and
 * create the pull request. Each card says where its information comes from.
 */
import { Archive, CornerUpLeft, Flag, LoaderCircle, Plus, SquarePen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { checkIsStale, ROLE_LABEL, workSessionOf, type Check, type CheckReport, type Finding, type WorkChanges, type WorkItemListed } from '../../../shared/work';
import { api } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import { addFinding, goToObservation, goToSession, improveFromFinding, loadReviewSkills, moveWork, reflectOnWork, runCheck, sendBack, setCheckVerdict, setFindingStatus, setSkillPref, toast, useStore } from '../../lib/store';
import { CreatedTickets } from '../NewTicket';
import { canClose, canRemoveWorktree, canReopen, CloseWorkForm, removeItsWorktree, reopen } from '../CloseWork';
import { Markdown } from '../Markdown';
import { SessionLine, useSessionStatus } from '../SessionLine';
import { SkillButtons, type ChoosableSkill } from '../SkillChooser';
import { MoveBackBox, useBoardMove, useWorkTicket } from '../TicketStatus';
import { EvidenceLabel } from '../viz/Evidence';
import { PullRequestCard } from './PullRequestCard';

/** Suggested as checks until the person chooses. */
export const suggestCheck = (s: ChoosableSkill) => /\b(verify|verification|review|specs?|tests?|statechart|blast|interrogate|lint|pull requests?)\b/i.test(`${s.name} ${s.description}`);
/** Suggested to reflect on finished work until the person chooses (by name). */
const suggestImprove = (s: ChoosableSkill) => /^(reflect|correct|retro|maintain-verification)/i.test(s.name);

/** A finding being written: from a check's Found issues (pre-filled with Claude's report), or the person's own note. */
type Draft = { text: string; checkId?: string };


export function ReviewPanel({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sendBackWith, setSendBackWith] = useState<string[] | null>(null);
  const hasChange = !!changes && (changes.files.length > 0 || changes.git.uncommitted.length > 0);
  // Work that waits with no code has nothing to check; what it has is kept in view either way.
  const reviewable = !item.waiting || hasChange || item.checks.length > 0 || item.findings.length > 0;
  return (
    <aside className="inspector" aria-label={item.waiting ? 'When the answer comes' : 'Review the work'}>
      {item.waiting ? (
        <div className="inspector-head">
          <h2>When the answer comes</h2>
          <p className="small">Send it back with the answer, or close it when nothing is left to do.</p>
        </div>
      ) : null}
      <div className="panel">
        {item.phase === 'done' ? <DoneCard item={item} /> : null}
        {item.waiting && hasChange ? <BackToReviewCard item={item} /> : null}
        {/* Waiting, the answer is what comes next; otherwise the pull request, and the checks before it. */}
        {item.waiting ? <EndCards item={item} sendBackWith={sendBackWith} setSendBackWith={setSendBackWith} /> : null}
        <PullRequestCard item={item} changes={changes} reload={reload} />
        {reviewable ? <ChecksCard item={item} changes={changes} onIssues={setDraft} /> : null}
        {item.waiting ? null : <EndCards item={item} sendBackWith={sendBackWith} setSendBackWith={setSendBackWith} />}
        <ReflectCard item={item} />
        <WorkSessions item={item} />
        {/* Last; a new one from a check's Found issues takes the focus, which brings it into view. */}
        {reviewable ? <FindingsCard item={item} changes={changes} draft={draft} setDraft={setDraft} onFix={(id) => setSendBackWith([id])} /> : null}
      </div>
    </aside>
  );
}

/** Send back to Work, and Close work: the ways out of Review other than a pull request. Side by side; the one chosen opens in their place. */
function EndCards({ item, sendBackWith, setSendBackWith }: { item: WorkItemListed; sendBackWith: string[] | null; setSendBackWith: (ids: string[] | null) => void }) {
  const [closing, setClosing] = useState(false);
  const [sending, setSending] = useState(false);
  const back = item.phase === 'review' || item.phase === 'pr';
  const close = canClose(item);
  const openFindings = item.findings.filter((f) => f.status === 'open').map((f) => f.id);
  if (!back && !close) return null;
  // A finding's Fix in Work opens Send back with it.
  if (back && (sending || sendBackWith))
    return <SendBackCard key={sendBackWith?.join() ?? ''} item={item} preset={sendBackWith ?? openFindings} onClose={() => (setSending(false), setSendBackWith(null))} />;
  if (close && closing)
    return (
      <section className="card">
        <h3>Close work</h3>
        <CloseWorkForm item={item} onDone={() => setClosing(false)} />
      </section>
    );
  return (
    <section className="card end-actions">
      {back ? (
        <button className="secondary bordered" onClick={() => setSending(true)}>
          <CornerUpLeft size={13} /> Send back to Work
        </button>
      ) : null}
      {close ? (
        <button className="secondary bordered" onClick={() => setClosing(true)} title="Done, without a pull request">
          <Archive size={13} /> Close work
        </button>
      ) : null}
    </section>
  );
}

/** The wait is over and the code is fine: on to its checks and pull request. */
function BackToReviewCard({ item }: { item: WorkItemListed }) {
  return (
    <section className="card">
      <button className="primary wide" onClick={() => void moveWork(item.id, 'review').catch((e: Error) => toast(e.message, 'error'))}>
        Confirmed: back to review
      </button>
      <p className="card-note">For its checks and pull request.{item.ticket ? ` ${item.ticket.identifier} moves to review in Linear, unless it is already further.` : ''}</p>
    </section>
  );
}

/** Finished work: how it ended, and what is left to tidy up. */
function DoneCard({ item }: { item: WorkItemListed }) {
  const at = item.history.at(-1)?.at ?? item.updatedAt;
  return (
    <section className="card">
      <h3>{canReopen(item) ? 'You closed this work' : item.pr?.state === 'closed' ? 'The pull request was closed' : 'The pull request was merged'}</h3>
      <p className="small">{relativeTime(Date.parse(at))}</p>
      <div className="flex done-actions">
        {canReopen(item) ? (
          <button className="secondary bordered tiny" onClick={() => void reopen(item)} title="It goes back to Work, and its session opens">
            Reopen work
          </button>
        ) : null}
        {canRemoveWorktree(item) ? (
          <button className="secondary bordered tiny" onClick={() => void removeItsWorktree(item)} title="git worktree remove, without --force: refused if anything would be lost. The branch is kept.">
            Remove worktree
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** Back to Work: a note (and open findings) to the work session, resumed in its worktree, or to a new follow-up session there. */
function SendBackCard({ item, preset, onClose }: { item: WorkItemListed; preset: string[]; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [chosen, setChosen] = useState<string[]>(preset);
  const [newSession, setNewSession] = useState(false);
  const [moveTicketBack, setMoveTicketBack] = useState(false);
  const [busy, setBusy] = useState(false);
  const ticket = useWorkTicket(item.ticket);
  const move = useBoardMove(ticket, 'working', true);
  const openFindings = item.findings.filter((f) => f.status === 'open');
  const hasWorkSession = !!workSessionOf(item);

  async function send() {
    setBusy(true);
    try {
      await sendBack(item.id, { note, findings: chosen, newSession: newSession || !hasWorkSession, moveTicketBack });
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h3>Send back to Work</h3>
      <textarea className="field" rows={4} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder={item.waiting ? 'The answer, and what to do now' : 'What needs to change before a pull request?'} aria-label="Note for Claude" />
      {openFindings.length ? (
        <div className="skill-chooser">
          {openFindings.map((f) => (
            <label key={f.id} className="skill-option">
              <input type="checkbox" checked={chosen.includes(f.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, f.id] : chosen.filter((x) => x !== f.id))} />
              <span className="small">{f.text.length > 160 ? `${f.text.slice(0, 160)}…` : f.text}</span>
            </label>
          ))}
        </div>
      ) : null}
      {hasWorkSession ? (
        <label className="check-line">
          <input type="checkbox" checked={newSession} onChange={(e) => setNewSession(e.target.checked)} /> Start a new follow-up session instead
        </label>
      ) : null}
      <MoveBackBox ticket={ticket} decision={move} checked={moveTicketBack} onChange={setMoveTicketBack} />
      <div className="flex" style={{ marginTop: 10 }}>
        <span className="spacer" />
        <button className="secondary tiny" onClick={onClose}>
          Cancel
        </button>
        <button className="primary tiny" disabled={busy || !note.trim()} onClick={() => void send()}>
          {busy ? <LoaderCircle size={12} className="spin" /> : null} Send back
        </button>
      </div>
      <p className="card-note">
        {newSession || !hasWorkSession ? 'A new session starts in the same ' : 'Your note goes to the session that did the work, in the same '}
        {item.checkout.kind === 'worktree' ? 'worktree' : 'folder'}. The work moves back to Work{ticket && move?.do === 'move' ? `, and ${ticket.identifier} to ${move.to.name}` : ''}.
      </p>
    </section>
  );
}

function WorkSessions({ item }: { item: WorkItemListed }) {
  return (
    <section className="card">
      <h3>Sessions</h3>
      {item.sessions.map((l) => (
        <SessionLine key={l.sessionId} sessionId={l.sessionId} label={`${ROLE_LABEL[l.role]}${l.skill ? ` · /${l.skill}` : ''}`} createdAt={l.createdAt} />
      ))}
    </section>
  );
}

// ------------------------------------------------------------------ checks

function ChecksCard({ item, changes, onIssues }: { item: WorkItemListed; changes: WorkChanges | null; onIssues: (d: Draft) => void }) {
  const projectId = useStore((s) => s.projectId);
  const skills = useStore((s) => s.reviewSkillList);
  const pref = useStore((s) => s.reviewSkills);
  const [reports, setReports] = useState<Record<string, CheckReport>>({});
  // Read again when a check session finishes a turn.
  const turns = useStore((s) => item.checks.map((c) => s.statuses[c.sessionId]?.turnEndedAt ?? '').join('|'));

  useEffect(() => {
    void loadReviewSkills();
  }, [projectId]);
  useEffect(() => {
    if (!item.checks.length) return;
    let alive = true;
    void api<CheckReport[]>(`/projects/${projectId}/work/${item.id}/checks`).then((list) => alive && setReports(Object.fromEntries(list.map((r) => [r.checkId, r]))), () => {});
    return () => {
      alive = false;
    };
  }, [projectId, item.id, item.checks.length, turns]);

  const rows = [...item.checks].reverse().map((c) => <CheckRow key={c.id} item={item} check={c} report={reports[c.id]} stale={checkIsStale(c, changes?.git)} onIssues={onIssues} />);
  if (item.phase === 'done') {
    return rows.length ? (
      <section className="card">
        <h3>Checks</h3>
        {rows}
      </section>
    ) : null;
  }
  return (
    <SkillButtons
      title="Checks"
      intro={`Each starts its own session in this work’s ${item.checkout.kind === 'worktree' ? 'worktree' : 'folder'}. Claude reports; you decide whether it passed.`}
      skills={skills.map((s) => (s.source === 'yours' ? s : { ...s, description: `${s.description || 'Command'} · ${s.source === 'plugin' ? s.scopeLabel : 'reported by Claude Code'}` }))}
      pref={pref}
      suggest={suggestCheck}
      suggestNote="Suggested because they mention verifying, reviewing, specs, tests or pull requests."
      emptyHint="that verify or review a change."
      onChoose={(names) => setSkillPref('reviewSkills', names)}
      run={async (skill) => void (await runCheck(item.id, skill))}
    >
      {rows}
    </SkillButtons>
  );
}

function CheckRow({ item, check, report, stale, onIssues }: { item: WorkItemListed; check: Check; report?: CheckReport; stale: boolean; onIssues: (d: Draft) => void }) {
  const p = useSessionStatus(check.sessionId);
  const [expanded, setExpanded] = useState(false);
  const verdict = check.verdict;
  async function decide(result: 'passed' | 'issues') {
    await setCheckVerdict(item.id, check.id, result).catch((e: Error) => toast(e.message, 'error'));
    // Found issues: record them as a finding, starting from what Claude reported.
    if (result === 'issues') onIssues({ text: report?.excerpt ?? '', checkId: check.id });
  }
  return (
    <div className="check-row">
      <div className="flex">
        <i className={`status-dot ${p.tone}`} />
        <b>/{check.skill}</b>
        <span className="small">
          {p.label === 'Idle' ? '' : `${p.label} · `}
          {relativeTime(Date.parse(check.startedAt)).toLowerCase()}
        </span>
        <span className="spacer" />
        <button className="link" onClick={() => void goToSession(check.sessionId)}>
          Open ↗
        </button>
      </div>
      {stale ? <p className="check-stale">Code changed since this check</p> : null}
      {report?.excerpt ? (
        <>
          <div className={`check-report ${expanded ? '' : 'clamped'}`} onClick={() => setExpanded(true)} title={expanded ? undefined : 'Show all'}>
            <Markdown text={report.excerpt} />
          </div>
          <EvidenceLabel evidence="agent-reported" />
        </>
      ) : null}
      {verdict ? (
        <p className="small">
          <span className={`tag ${verdict.result === 'passed' ? 'green' : 'red'}`}>{verdict.result === 'passed' ? 'Passed' : 'Found issues'}</span> <EvidenceLabel evidence="human" />{' '}
          {item.phase !== 'done' ? (
            <button className="link" onClick={() => void decide(verdict.result === 'passed' ? 'issues' : 'passed')}>
              Change
            </button>
          ) : null}
        </p>
      ) : report?.finished ? (
        <div className="flex check-verdict">
          <button className="secondary bordered tiny" onClick={() => void decide('passed')}>
            Passed
          </button>
          <button className="secondary bordered tiny" onClick={() => void decide('issues')}>
            Found issues
          </button>
          <EvidenceLabel evidence="human" />
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ findings and the improvement loop

const FINDING_STATUS: Record<Finding['status'], string> = { open: 'Open', addressed: 'Addressed', 'not-fixing': 'Not fixing' };

function FindingsCard({ item, changes, draft, setDraft, onFix }: { item: WorkItemListed; changes: WorkChanges | null; draft: Draft | null; setDraft: (d: Draft | null) => void; onFix: (id: string) => void }) {
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const done = item.phase === 'done';
  const files = changes?.files.map((f) => f.path) ?? [];

  async function save() {
    if (!draft) return;
    setBusy(true);
    try {
      await addFinding(item.id, { text: draft.text, source: draft.checkId ? 'check' : 'human-review', ...(draft.checkId ? { checkId: draft.checkId } : {}), ...(file ? { file } : {}) });
      setDraft(null);
      setFile('');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h3>Findings{item.findings.length ? ` · ${item.findings.filter((f) => f.status === 'open').length} open` : ''}</h3>
        {done || draft ? null : (
          <button className="link" onClick={() => setDraft({ text: '' })}>
            <Plus size={11} /> Add a review note
          </button>
        )}
      </div>
      {draft ? (
        <div className="finding-form">
          <p className="small">{draft.checkId ? `From /${item.checks.find((c) => c.id === draft.checkId)?.skill}: edit Claude’s report down to the issue.` : 'Your own review note.'}</p>
          <textarea className="field" rows={5} autoFocus value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} placeholder="What is wrong, and where?" aria-label="Finding" />
          {files.length ? (
            <select className="field-select" value={file} onChange={(e) => setFile(e.target.value)} aria-label="File">
              <option value="">No particular file</option>
              {files.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          ) : null}
          <div className="flex" style={{ marginTop: 8 }}>
            <span className="spacer" />
            <button className="secondary tiny" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button className="primary tiny" disabled={busy || !draft.text.trim()} onClick={() => void save()}>
              Record finding
            </button>
          </div>
        </div>
      ) : null}
      {item.findings.length === 0 && !draft ? <p className="small">None yet. Found issues on a check, or a review note of your own, adds one.</p> : null}
      {[...item.findings].reverse().map((f) => (
        <FindingRow key={f.id} item={item} finding={f} onFix={onFix} />
      ))}
    </section>
  );
}

function FindingRow({ item, finding, onFix }: { item: WorkItemListed; finding: Finding; onFix: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const check = finding.checkId ? item.checks.find((c) => c.id === finding.checkId) : undefined;
  const editable = item.phase !== 'done';
  return (
    <div className={`finding-row ${finding.status}`}>
      <p className="finding-text">{finding.text}</p>
      <p className="small">
        {check ? `From /${check.skill}` : 'Your review note'}
        {finding.file ? <> · <code>{finding.file}</code></> : null}
      </p>
      <div className="flex finding-actions">
        <select className="mini-select" value={finding.status} disabled={!editable} aria-label="Status" onChange={(e) => void setFindingStatus(item.id, finding.id, e.target.value as Finding['status']).catch((err: Error) => toast(err.message, 'error'))}>
          {Object.entries(FINDING_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <span className="spacer" />
        {editable && finding.status === 'open' && (item.phase === 'review' || item.phase === 'pr') ? (
          <button className="link" onClick={() => onFix(finding.id)}>
            Fix in Work
          </button>
        ) : null}
        <CreatedTickets match={(s) => s.kind === 'finding' && s.workItemId === item.id && s.findingId === finding.id} />
        <button className="link" title="A ticket of its own, for something real that does not belong in this pull request" onClick={() => newTicket({ source: { kind: 'finding', workItemId: item.id, findingId: finding.id }, from: `Finding: ${finding.text.trim().split('\n')[0].slice(0, 120)}` })}>
          <SquarePen size={11} /> Create ticket
        </button>
        {finding.observationId ? (
          <button className="link" onClick={() => goToObservation(finding.observationId!)}>
            <Flag size={11} /> In Improve
          </button>
        ) : (
          <button
            className="link"
            disabled={busy}
            title="Record it as an observation about the production system, and investigate with Claude (plan mode) where it originated"
            onClick={async () => {
              setBusy(true);
              await improveFromFinding(item.id, finding.id).catch((e: Error) => toast(e.message, 'error'));
              setBusy(false);
            }}
          >
            {busy ? <LoaderCircle size={11} className="spin" /> : <Flag size={11} />} Improve the system
          </button>
        )}
      </div>
    </div>
  );
}

/** Reflect on this work: the person's improvement skills over the work's sessions, in plan mode. */
function ReflectCard({ item }: { item: WorkItemListed }) {
  const skills = useStore((s) => s.reviewSkillList);
  const pref = useStore((s) => s.improveSkills);
  return (
    <SkillButtons
      title="Reflect on this work"
      intro="Runs an improvement skill over this work’s sessions, in Plan mode: how the work went, and what to change in the system."
      skills={skills}
      pref={pref}
      suggest={suggestImprove}
      suggestNote="Suggested by their names."
      emptyHint="that reflect on work or improve the system."
      onChoose={(names) => setSkillPref('improveSkills', names)}
      run={(skill) => reflectOnWork(item.id, skill)}
    />
  );
}
