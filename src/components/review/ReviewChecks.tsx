/**
 * Review's Checks tab (docs/plans/review-fixes.md): run checks, read what each reported, and choose what to fix.
 * Each check lists the fixes its report proposes (F4); the person's own notes come after them. Ticked ones,
 * with the person's comments, make a message they can edit before it goes, as it is, to the work session (F1,
 * F2). The work stays in Review (F3).
 */
import { Check as CheckIcon, Ellipsis, Flag, LoaderCircle, Plus, SquarePen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { fixMessage, type ChosenFix } from '../../../shared/fixes';
import { checkIsStale, workSessionOf, type Check, type CheckReport, type Finding, type Fix, type WorkChanges, type WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import { addFinding, goToObservation, goToSession, improveFromFinding, loadReviewSkills, resolveFix, runCheck, sendFixes, sessionHref, setCheckVerdict, setFindingStatus, setSkillPref, toast, useStore } from '../../lib/store';
import { Markdown } from '../Markdown';
import { CreatedTickets } from '../NewTicket';
import { SkillButtons, type ChoosableSkill } from '../SkillChooser';
import { StatusDot } from '../StatusDot';
import { EvidenceLabel } from '../viz/Evidence';
import { CheckRunDetail, checkRunLabel, ReportText, useCheckReports } from './CheckRun';

/** Suggested as checks until the person chooses. */
export const suggestCheck = (s: ChoosableSkill) => /\b(verify|verification|review|specs?|tests?|statechart|blast|interrogate|lint|pull requests?)\b/i.test(`${s.name} ${s.description}`);

/** What can be ticked: a check's fix, or one of the person's notes (a finding). */
const fixId = (checkId: string, key: string) => `fix:${checkId}:${key}`;
const noteId = (findingId: string) => `note:${findingId}`;

/** What the ticking is about, kept while the tab is open: the choice, comments, notes, and the message once edited. */
interface Choice {
  chosen: string[];
  comments: Record<string, string>;
  toggle: (id: string, on: boolean) => void;
  comment: (id: string, text: string) => void;
  /** Ticking is for work in Review; elsewhere the tab only shows. */
  editable: boolean;
}

export function ReviewChecks({ item, changes }: { item: WorkItemListed; changes: WorkChanges | null }) {
  const projectId = useStore((s) => s.projectId);
  const skills = useStore((s) => s.reviewSkillList);
  const pref = useStore((s) => s.reviewSkills);
  const reports = useCheckReports<CheckReport>(`/projects/${projectId}/work/${item.id}/checks`, item.checks);
  const [chosen, setChosen] = useState<string[]>([]);
  const [comments, setComments] = useState<Record<string, string>>({});
  const composer = useRef<HTMLElement>(null);
  useEffect(() => {
    void loadReviewSkills();
  }, [projectId]);

  const done = item.phase === 'done';
  const editable = item.phase === 'review';
  const choice: Choice = {
    chosen,
    comments,
    editable,
    toggle: (id, on) => setChosen((c) => (on ? [...c.filter((x) => x !== id), id] : c.filter((x) => x !== id))),
    comment: (id, text) => setComments((c) => ({ ...c, [id]: text })),
  };
  const checks = useMemo(() => [...item.checks].reverse(), [item.checks]);
  const notes = item.findings.filter((f) => !f.fixKey);

  // What is ticked, in the order the page lists it; a fix no longer in its check's report is left out.
  const picked = useMemo(() => {
    const out: { id: string; fix: ChosenFix; ref: { checkId: string; key: string } | { findingId: string } }[] = [];
    for (const c of checks)
      for (const f of reports[c.id]?.fixes ?? []) {
        const id = fixId(c.id, f.key);
        if (chosen.includes(id) && !c.resolved?.some((r) => r.key === f.key)) out.push({ id, ref: { checkId: c.id, key: f.key }, fix: { from: `/${c.skill}`, problem: f.problem, fix: f.fix, severity: f.severity, path: f.path, line: f.line, comment: comments[id] } });
      }
    for (const n of notes) {
      const id = noteId(n.id);
      const check = n.checkId ? item.checks.find((c) => c.id === n.checkId) : undefined;
      if (chosen.includes(id) && n.status === 'open') out.push({ id, ref: { findingId: n.id }, fix: { from: check ? `/${check.skill}` : 'my review note', problem: n.text, path: n.file, comment: comments[id] } });
    }
    return out;
  }, [checks, reports, notes, chosen, comments, item.checks]);

  const run = async (skill: string) => void (await runCheck(item.id, skill));
  const rows = checks.map((c) => <CheckBlock key={c.id} item={item} check={c} report={reports[c.id]} stale={checkIsStale(c, changes?.git)} choice={choice} again={done ? undefined : () => run(c.skill)} />);

  return (
    <div className="review-checks">
      {done ? (
        rows.length ? (
          <section className="card">
            <h3>Checks</h3>
            {rows}
          </section>
        ) : null
      ) : (
        <SkillButtons
          title="Checks"
          intro="Each runs in its own Claude Code session in this work’s checkout, reports, and proposes fixes. You choose which fixes go to the work session."
          skills={skills.map((s) => (s.source === 'yours' ? s : { ...s, description: `${s.description || 'Command'} · ${s.source === 'plugin' ? s.scopeLabel : 'reported by Claude Code'}` }))}
          pref={pref}
          suggest={suggestCheck}
          emptyHint="that verify or review a change."
          onChoose={(names) => setSkillPref('reviewSkills', names)}
          run={run}
        >
          {rows}
        </SkillButtons>
      )}
      <YourNotes item={item} notes={notes} changes={changes} choice={choice} />
      {editable && picked.length ? (
        <>
          <Composer
            ref={composer}
            item={item}
            picked={picked}
            onSent={() => {
              setChosen([]);
              setComments({});
            }}
          />
          <div className="fix-bar">
            <span>
              {picked.length} chosen to fix
            </span>
            <button className="link" onClick={() => composer.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
              Review the message ↓
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ a check

function CheckBlock({ item, check, report, stale, choice, again }: { item: WorkItemListed; check: Check; report?: CheckReport; stale: boolean; choice: Choice; again?: () => Promise<void> }) {
  const p = checkRunLabel(report?.run);
  const href = useStore((s) => sessionHref(s, check.sessionId));
  const verdict = check.verdict;
  const decide = (result: 'passed' | 'issues') => void setCheckVerdict(item.id, check.id, result).catch((e: Error) => toast(e.message, 'error'));
  return (
    <div className="check-row">
      <div className="flex">
        <StatusDot tone={p.tone} />
        <b>/{check.skill}</b>
        <span className="small">
          {p.label ? `${p.label} · ` : ''}
          started {relativeTime(Date.parse(check.startedAt)).toLowerCase()}
        </span>
        <span className="spacer" />
        <a className="link" href={href} target="_blank" rel="noopener">
          Open ↗
        </a>
      </div>
      {stale ? <p className="check-stale">Code changed since this check</p> : null}
      {report ? <CheckRunDetail run={report.run} excerpt={report.excerpt} sessionId={check.sessionId} stale={stale} again={again} /> : null}
      {report?.finished && report.excerpt ? (
        <>
          <ReportText text={report.excerpt} />
          <EvidenceLabel evidence="agent-reported" />
        </>
      ) : null}
      {verdict ? (
        <p className="small">
          <span className={`tag ${verdict.result === 'passed' ? 'green' : 'red'}`}>{verdict.result === 'passed' ? 'Passed' : 'Found issues'}</span> <EvidenceLabel evidence="human" />{' '}
          {item.phase !== 'done' ? (
            <button className="link" onClick={() => decide(verdict.result === 'passed' ? 'issues' : 'passed')}>
              Change
            </button>
          ) : null}
        </p>
      ) : report?.finished ? (
        <div className="flex check-verdict">
          <button className="secondary bordered tiny" onClick={() => decide('passed')}>
            Passed
          </button>
          <button className="secondary bordered tiny" onClick={() => decide('issues')}>
            Found issues
          </button>
          <EvidenceLabel evidence="human" />
        </div>
      ) : null}
      {report?.finished ? (
        report.fixes === null || report.fixes === undefined ? (
          <p className="small">No fixes listed: its reply has no fixes block{again ? '. Run it again to get them.' : '.'}</p>
        ) : report.fixes.length === 0 ? (
          <p className="small">It proposes nothing to fix.</p>
        ) : (
          <FixList item={item} check={check} fixes={report.fixes} choice={choice} />
        )
      ) : null}
    </div>
  );
}

/** A check's fixes: the open ones, then those the person resolved, folded until asked for. */
function FixList({ item, check, fixes, choice }: { item: WorkItemListed; check: Check; fixes: Fix[]; choice: Choice }) {
  const [showResolved, setShowResolved] = useState(false);
  const resolved = new Set((check.resolved ?? []).map((r) => r.key));
  const open = fixes.filter((f) => !resolved.has(f.key));
  const done = fixes.filter((f) => resolved.has(f.key));
  return (
    <div className="fixes">
      {open.map((f) => (
        <FixCard key={f.key} item={item} check={check} fix={f} choice={choice} />
      ))}
      {!open.length ? <p className="small">{done.length === 1 ? 'Its fix is resolved.' : `All ${done.length} of its fixes are resolved.`}</p> : null}
      {done.length ? (
        <>
          <button className="link-button small" aria-expanded={showResolved} onClick={() => setShowResolved(!showResolved)}>
            {showResolved ? 'Hide' : 'Show'} {done.length} resolved
          </button>
          {showResolved
            ? done.map((f) => (
                <div key={f.key} className="fix-resolved small">
                  <span className="fix-resolved-text">
                    {f.path ? <code>{`${f.path}${f.line ? `:${f.line}` : ''}`}</code> : null} {f.problem}
                  </span>
                  <button className="link" onClick={() => void resolveFix(item.id, check.id, f.key, false).catch((e: Error) => toast(e.message, 'error'))}>
                    Reopen
                  </button>
                </div>
              ))
            : null}
        </>
      ) : null}
    </div>
  );
}

/** When a fix or note last went to a session (F5). */
function SentLabel({ sent }: { sent?: { sessionId: string; at: string }[] }) {
  const last = sent?.at(-1);
  if (!last) return null;
  return (
    <button className="link sent-label" title="Open the session it went to" onClick={() => void goToSession(last.sessionId)}>
      Sent to session · {relativeTime(Date.parse(last.at)).toLowerCase()}
    </button>
  );
}

function FixCard({ item, check, fix, choice }: { item: WorkItemListed; check: Check; fix: Fix; choice: Choice }) {
  const id = fixId(check.id, fix.key);
  const ticked = choice.chosen.includes(id);
  const [details, setDetails] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const [hidden, setHidden] = useState(false);
  const recorded = item.findings.find((f) => f.checkId === check.id && f.fixKey === fix.key);
  const sent = check.sent?.filter((s) => s.key === fix.key);
  const where = fix.path ? `${fix.path}${fix.line ? `:${fix.line}` : ''}` : null;
  const comment = choice.comments[id] ?? '';
  // The comment goes with the fix, so its box shows while the fix is ticked, unless the person hid it (its text stays, and is sent).
  const showComment = choice.editable && ticked && (commenting || (!!comment && !hidden));

  /** Making a ticket of it, or improving from it, records it as a finding first (once). */
  async function asFinding(): Promise<Finding> {
    if (recorded) return recorded;
    const text = [fix.problem, fix.fix ? `Fix: ${fix.fix}` : '', fix.details ?? ''].filter(Boolean).join('\n\n');
    const saved = await addFinding(item.id, { text, source: 'check', checkId: check.id, fixKey: fix.key, ...(fix.path ? { file: fix.path } : {}) });
    return saved.findings.find((f) => f.checkId === check.id && f.fixKey === fix.key)!;
  }

  return (
    <div className={`fix-card ${ticked ? 'chosen' : ''}`}>
      <label className="fix-head">
        {choice.editable ? <input type="checkbox" checked={ticked} onChange={(e) => choice.toggle(id, e.target.checked)} aria-label="Fix this" /> : null}
        <span className="fix-body">
          <span className="flex">
            {fix.severity ? <span className={`tag ${/blocker|major|p0|p1/i.test(fix.severity) ? 'red' : ''}`}>{fix.severity}</span> : null}
            {where ? <code className="proposal-where">{where}</code> : null}
          </span>
          <span className="fix-problem">{fix.problem}</span>
          {fix.fix ? <span className="fix-fix">Fix: {fix.fix}</span> : null}
        </span>
      </label>
      {details && fix.details ? (
        <div className="proposal-details">
          <Markdown text={fix.details} />
        </div>
      ) : null}
      {showComment ? (
        <textarea className="field" rows={2} autoFocus={commenting && !comment} value={comment} onChange={(e) => choice.comment(id, e.target.value)} placeholder="Your comment for Claude, sent with this fix" aria-label="Your comment" />
      ) : null}
      <div className="flex finding-actions">
        <SentLabel sent={sent} />
        {recorded ? <CreatedTickets match={(s) => s.kind === 'finding' && s.workItemId === item.id && s.findingId === recorded.id} /> : null}
        {comment && ticked && !showComment ? (
          <button className="link" title="Your comment is kept and sent with this fix" onClick={() => (setHidden(false), setCommenting(true))}>
            Your comment
          </button>
        ) : null}
        <span className="spacer" />
        {fix.details ? (
          <button className="link" onClick={() => setDetails(!details)} aria-expanded={details}>
            {details ? 'Hide details' : 'Details'}
          </button>
        ) : null}
        {item.phase !== 'done' ? (
          <button
            className="link"
            title="Dealt with, or not worth doing: it leaves the list (Show resolved brings it back)"
            onClick={() => {
              choice.toggle(id, false);
              void resolveFix(item.id, check.id, fix.key, true).catch((e: Error) => toast(e.message, 'error'));
            }}
          >
            <CheckIcon size={12} /> Resolve
          </button>
        ) : null}
        <FixMenu
          item={item}
          finding={recorded}
          asFinding={asFinding}
          title={fix.problem}
          comment={
            choice.editable
              ? showComment
                ? { label: 'Hide comment', run: () => (setHidden(true), setCommenting(false)) }
                : { label: comment ? 'Show comment' : 'Add comment', run: () => (setHidden(false), setCommenting(true), choice.toggle(id, true)) }
              : null
          }
        />
      </div>
    </div>
  );
}

/** Create ticket and Improve the system, for a note or a check's fix (recorded as a finding when first used). */
/** A fix's ⋯ menu: its comment for Claude, Create ticket, and Improve the system. */
function FixMenu({ item, finding, asFinding, title, comment }: { item: WorkItemListed; finding?: Finding; asFinding: () => Promise<Finding>; title: string; comment: { label: string; run: () => void } | null }) {
  const [open, setOpen] = useState(false);
  const { busy, improve, ticket } = useFindingActions(item, asFinding, title);
  const pick = (run: () => void) => () => (setOpen(false), run());
  return (
    <div className="menu-anchor">
      <button className="icon-button" aria-label="More for this fix" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {busy ? <LoaderCircle size={13} className="spin" /> : <Ellipsis size={14} />}
      </button>
      {open ? (
        <ul className="menu" role="menu" onMouseLeave={() => setOpen(false)}>
          {comment ? (
            <li>
              <button role="menuitem" onClick={pick(comment.run)}>
                <span>{comment.label}</span>
                <span className="menu-hint">Sent with this fix when it is ticked</span>
              </button>
            </li>
          ) : null}
          <li>
            <button role="menuitem" onClick={pick(() => void ticket())}>
              <span>
                <SquarePen size={11} /> Create ticket
              </span>
              <span className="menu-hint">A ticket of its own, for something that does not belong in this pull request</span>
            </button>
          </li>
          <li>
            {finding?.observationId ? (
              <button role="menuitem" onClick={pick(() => goToObservation(finding.observationId!))}>
                <span>
                  <Flag size={11} /> In Improve
                </span>
              </button>
            ) : (
              <button role="menuitem" disabled={busy} onClick={pick(() => void improve())}>
                <span>
                  <Flag size={11} /> Improve the system
                </span>
                <span className="menu-hint">An observation, investigated with Claude: where it originated</span>
              </button>
            )}
          </li>
        </ul>
      ) : null}
    </div>
  );
}

/** Create ticket and Improve the system on a note or a check's fix (recorded as a finding when first used). */
function useFindingActions(item: WorkItemListed, asFinding: () => Promise<Finding>, title: string) {
  const [busy, setBusy] = useState(false);
  async function improve() {
    setBusy(true);
    try {
      await improveFromFinding(item.id, (await asFinding()).id);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function ticket() {
    try {
      const f = await asFinding();
      newTicket({ source: { kind: 'finding', workItemId: item.id, findingId: f.id }, from: `Finding: ${title.trim().split('\n')[0].slice(0, 120)}` });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }
  return { busy, improve, ticket };
}

function FindingLinks({ item, finding, asFinding, title }: { item: WorkItemListed; finding?: Finding; asFinding: () => Promise<Finding>; title: string }) {
  const { busy, improve, ticket } = useFindingActions(item, asFinding, title);
  return (
    <>
      {finding ? <CreatedTickets match={(s) => s.kind === 'finding' && s.workItemId === item.id && s.findingId === finding.id} /> : null}
      <button className="link" title="A ticket of its own, for something real that does not belong in this pull request" onClick={() => void ticket()}>
        <SquarePen size={11} /> Create ticket
      </button>
      {finding?.observationId ? (
        <button className="link" onClick={() => goToObservation(finding.observationId!)}>
          <Flag size={11} /> In Improve
        </button>
      ) : (
        <button className="link" disabled={busy} title="Record it as an observation about the production system, and investigate with Claude (plan mode) where it originated" onClick={() => void improve()}>
          {busy ? <LoaderCircle size={11} className="spin" /> : <Flag size={11} />} Improve the system
        </button>
      )}
    </>
  );
}

// ------------------------------------------------------------------ the person's notes

const FINDING_STATUS: Record<Finding['status'], string> = { open: 'Open', addressed: 'Addressed', 'not-fixing': 'Not fixing' };

function YourNotes({ item, notes, changes, choice }: { item: WorkItemListed; notes: Finding[]; changes: WorkChanges | null; choice: Choice }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const done = item.phase === 'done';
  const files = changes?.files.map((f) => f.path) ?? [];

  async function save() {
    if (draft === null) return;
    setBusy(true);
    try {
      await addFinding(item.id, { text: draft, source: 'human-review', ...(file ? { file } : {}) });
      setDraft(null);
      setFile('');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (done && !notes.length) return null;
  return (
    <section className="card">
      <div className="card-head">
        <h3>Your notes{notes.length ? ` · ${notes.filter((f) => f.status === 'open').length} open` : ''}</h3>
        {done || draft !== null ? null : (
          <button className="link" onClick={() => setDraft('')}>
            <Plus size={11} /> Add a note
          </button>
        )}
      </div>
      {draft !== null ? (
        <div className="finding-form">
          <textarea className="field" rows={4} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What is wrong, and where?" aria-label="Your note" />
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
            <button className="primary tiny" disabled={busy || !draft.trim()} onClick={() => void save()}>
              Add note
            </button>
          </div>
        </div>
      ) : null}
      {notes.length === 0 && draft === null ? <p className="small">Notes of your own to fix go here, with the checks’ fixes.</p> : null}
      {[...notes].reverse().map((f) => (
        <NoteRow key={f.id} item={item} finding={f} choice={choice} />
      ))}
    </section>
  );
}

function NoteRow({ item, finding, choice }: { item: WorkItemListed; finding: Finding; choice: Choice }) {
  const id = noteId(finding.id);
  const ticked = choice.chosen.includes(id);
  const check = finding.checkId ? item.checks.find((c) => c.id === finding.checkId) : undefined;
  const open = finding.status === 'open';
  const comment = choice.comments[id] ?? '';
  return (
    <div className={`finding-row ${finding.status}`}>
      <label className="fix-head">
        {choice.editable && open ? <input type="checkbox" checked={ticked} onChange={(e) => choice.toggle(id, e.target.checked)} aria-label="Fix this" /> : null}
        <span className="fix-body">
          <span className="finding-text">{finding.text}</span>
          <span className="small">
            {check ? `From /${check.skill}` : 'Your note'}
            {finding.file ? (
              <>
                {' '}
                · <code>{finding.file}</code>
              </>
            ) : null}
          </span>
        </span>
      </label>
      {choice.editable && ticked ? <textarea className="field" rows={2} value={comment} onChange={(e) => choice.comment(id, e.target.value)} placeholder="Your comment for Claude, sent with this note" aria-label="Your comment" /> : null}
      <div className="flex finding-actions">
        <select className="mini-select" value={finding.status} disabled={item.phase === 'done'} aria-label="Status" onChange={(e) => void setFindingStatus(item.id, finding.id, e.target.value as Finding['status']).catch((err: Error) => toast(err.message, 'error'))}>
          {Object.entries(FINDING_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <SentLabel sent={finding.sent} />
        <span className="spacer" />
        <FindingLinks item={item} finding={finding} asFinding={async () => finding} title={finding.text} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ the message

type Picked = { id: string; fix: ChosenFix; ref: { checkId: string; key: string } | { findingId: string } };

/**
 * Notes for Claude, and the message as it will be sent (F1): made from what is ticked until the person edits it;
 * then it is theirs, and Rebuild from the choice makes it again.
 */
function Composer({ item, picked, onSent, ref }: { item: WorkItemListed; picked: Picked[]; onSent: () => void; ref: Ref<HTMLElement> }) {
  const [notes, setNotes] = useState('');
  const [edited, setEdited] = useState<string | null>(null);
  const [newSession, setNewSession] = useState(false);
  const [busy, setBusy] = useState(false);
  const hasWorkSession = !!workSessionOf(item);
  const made = useMemo(() => fixMessage({ item, notes, chosen: picked.map((p) => p.fix) }), [item, notes, picked]);
  const text = edited ?? made;

  async function send() {
    setBusy(true);
    try {
      await sendFixes(item.id, {
        text,
        fixes: picked.flatMap((p) => ('checkId' in p.ref ? [p.ref] : [])),
        findings: picked.flatMap((p) => ('findingId' in p.ref ? [p.ref.findingId] : [])),
        newSession: newSession || !hasWorkSession,
      });
      setNotes('');
      setEdited(null);
      onSent();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card fix-composer" ref={ref}>
      <h3>Fix {picked.length === 1 ? 'this' : `these ${picked.length}`}</h3>
      <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={edited === null ? 'Notes for Claude, before the list (optional)' : 'You edited the message: change it there'} aria-label="Notes for Claude" disabled={edited !== null} />
      <div className="flex fix-message-head">
        <span className="small">The message, as it will be sent{edited !== null ? ' (edited)' : ''}</span>
        <span className="spacer" />
        {edited !== null ? (
          <button className="link" onClick={() => setEdited(null)} title="Make it again from what is ticked, your comments and notes; your edits are lost">
            Rebuild from the choice
          </button>
        ) : null}
      </div>
      <textarea className="field mono fix-message" rows={Math.min(24, Math.max(8, text.split('\n').length + 1))} value={text} onChange={(e) => setEdited(e.target.value)} aria-label="The message for the session" />
      {hasWorkSession ? (
        <label className="check-line">
          <input type="checkbox" checked={newSession} onChange={(e) => setNewSession(e.target.checked)} /> In a new follow-up session instead
        </label>
      ) : (
        <p className="small">This work has no work session: a new follow-up session starts in its checkout.</p>
      )}
      <div className="flex" style={{ marginTop: 10 }}>
        <span className="small">The work stays in Review. Run the checks again when the session is done.</span>
        <span className="spacer" />
        <button className="primary tiny" disabled={busy || !text.trim()} onClick={() => void send()}>
          {busy ? <LoaderCircle size={12} className="spin" /> : null} Send to the session
        </button>
      </div>
    </section>
  );
}
