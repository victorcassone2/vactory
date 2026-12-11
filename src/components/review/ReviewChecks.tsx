/**
 * Review's Checks tab (docs/plans/review-fixes.md, design-pass.md): where the checks stand in a line, Run a
 * check, one card per skill (its newest run; earlier runs folded) with the fixes its report proposes, and the
 * person's notes in the same kind of rows. Ticked fixes and notes, with their comments, make one message the
 * person sees and can edit in the Send sheet before it goes, as it is, to the work session (F1, F2). The work
 * stays in Review (F3). A check's verdict follows from its fixes (V1): nothing here sets one.
 */
import { LoaderCircle, Plus, RotateCw, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fixMessage, type ChosenFix } from '../../../shared/fixes';
import { checkIsStale, checkOutcome, latestChecks, workSessionOf, type Check, type CheckReport, type Finding, type Fix, type WorkChanges, type WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import { addFinding, goToObservation, goToSession, improveFromFinding, loadReviewSkills, presentStatus, resolveFix, runCheck, sendFixes, setFindingStatus, setSkillPref, toast, useStore } from '../../lib/store';
import { IndexMore } from '../IndexPage';
import { Markdown } from '../Markdown';
import { CreatedTickets } from '../NewTicket';
import { MenuButton, SelectionBar, Sheet, type MenuItem } from '../Sheet';
import type { ChoosableSkill } from '../SkillChooser';
import { CheckCard, RunCheckMenu } from './CheckRun';

/** Suggested as checks until the person chooses. */
export const suggestCheck = (s: ChoosableSkill) => /\b(verify|verification|review|specs?|tests?|statechart|blast|interrogate|lint|pull requests?)\b/i.test(`${s.name} ${s.description}`);

/** A skill as Run a check lists it: where a plugin's or a command's comes from goes in its hint. */
export const checkSkill = (s: ChoosableSkill & { source?: string }) => (s.source === 'yours' ? s : { ...s, description: `${s.description || 'Command'} · ${s.source === 'plugin' ? s.scopeLabel : 'reported by Claude Code'}` });

/** A severity's colour: red for what blocks, amber for what should be fixed, grey for the rest. Its words always show too. */
export const severityTone = (severity: string) => (/blocker|critical|major|high|p0|p1/i.test(severity) ? 'red' : /p2|medium|minor/i.test(severity) ? 'amber' : '');

/** What can be ticked: a check's fix, or one of the person's notes (a finding). */
const fixId = (checkId: string, key: string) => `fix:${checkId}:${key}`;
const noteId = (findingId: string) => `note:${findingId}`;

/** What is ticked and commented on, kept while the tab is open. */
interface Choice {
  chosen: string[];
  comments: Record<string, string>;
  toggle: (id: string, on: boolean) => void;
  comment: (id: string, text: string) => void;
  /** Ticking is for work in Review; elsewhere the tab only shows. */
  editable: boolean;
}

type Picked = { id: string; fix: ChosenFix; ref: { checkId: string; key: string } | { findingId: string } };

/** `reports`: the checks' reports as the work's page read them (its steps count from the same ones). */
export function ReviewChecks({ item, changes, reports }: { item: WorkItemListed; changes: WorkChanges | null; reports: Record<string, CheckReport> }) {
  const projectId = useStore((s) => s.projectId);
  const skills = useStore((s) => s.reviewSkillList);
  const pref = useStore((s) => s.reviewSkills);
  const [chosen, setChosen] = useState<string[]>([]);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [earlierShown, setEarlierShown] = useState(false);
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
  const latest = useMemo(() => latestChecks(item.checks), [item.checks]);
  const earlier = useMemo(() => [...item.checks].filter((c) => !latest.includes(c)).sort((a, b) => b.startedAt.localeCompare(a.startedAt)), [item.checks, latest]);
  const notes = item.findings.filter((f) => !f.fixKey);
  const staleOf = (c: Check) => checkIsStale(c, changes?.git);
  const outcomes = latest.map((c) => checkOutcome(c, reports[c.id], staleOf(c)));
  const stale = done ? [] : latest.filter(staleOf);
  const openNotes = notes.filter((n) => n.status === 'open').length;
  const withFixes = outcomes.filter((o) => o.fixes?.open);
  const toDecide = withFixes.reduce((n, o) => n + o.fixes!.open, 0) + openNotes;

  // What is ticked, in the order the page lists it; a fix no longer open, or no longer in its check's report, is left out.
  const picked = useMemo(() => {
    const out: Picked[] = [];
    for (const c of [...latest, ...earlier])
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
  }, [latest, earlier, reports, notes, chosen, comments, item.checks]);

  const run = async (skill: string) => void (await runCheck(item.id, skill));
  const lastRun = (skill: string) => {
    const c = latest.find((x) => x.skill === skill);
    return c ? relativeTime(Date.parse(c.startedAt)).toLowerCase() : undefined;
  };
  const card = (c: Check) => <ReviewCheckCard key={c.id} item={item} check={c} report={reports[c.id]} stale={staleOf(c)} choice={choice} again={done ? undefined : () => run(c.skill)} />;
  const summary = !latest.length
    ? ''
    : toDecide
      ? `${toDecide} to decide on: ${[...withFixes.map((o) => `${o.fixes!.open} from ${o.skill}`), ...(openNotes ? [`${openNotes} from your notes`] : [])].join(', ')}`
      : outcomes.every((o) => o.verdict === 'passed')
        ? 'Nothing left to fix'
        : '';

  return (
    <div className="review-checks">
      {stale.length ? <StaleBanner count={stale.length} all={latest.length} run={() => Promise.all(stale.map((c) => runCheck(item.id, c.skill))).then(() => undefined)} /> : null}
      <div className="checks-head">
        <h2>Checks</h2>
        {summary ? <span className="small">{summary}</span> : null}
        <span className="spacer" />
        {done ? null : <RunCheckMenu skills={skills.map(checkSkill)} pref={pref} suggest={suggestCheck} lastRun={lastRun} onChoose={(names) => setSkillPref('reviewSkills', names)} run={run} primary={!latest.length} />}
      </div>
      {!latest.length ? <p className="small checks-empty">{done ? 'No checks were run.' : 'No checks yet. Each runs in its own Claude Code session in this work’s checkout, reports what it found, and proposes fixes for you to choose from.'}</p> : null}
      {latest.map(card)}
      {earlier.length ? (
        <section className="checks-earlier" aria-label="Earlier runs">
          <IndexMore name="Earlier runs" count={earlier.length} open={earlierShown} toggle={() => setEarlierShown(!earlierShown)} title="Checks run again since: the newest run of each skill is the one that counts" />
          {earlierShown ? earlier.map(card) : null}
        </section>
      ) : null}
      <YourNotes item={item} notes={notes} changes={changes} choice={choice} />
      {editable ? (
        <SelectionBar count={picked.length} noun={['chosen to fix', 'chosen to fix']} onClear={() => setChosen([])}>
          <button className="primary tiny" onClick={() => setSending(true)}>
            Send to {workSessionOf(item) ? 'work session' : 'a new session'}…
          </button>
        </SelectionBar>
      ) : null}
      {sending ? (
        <SendSheet
          item={item}
          picked={picked}
          onClose={() => setSending(false)}
          onSent={() => {
            setChosen([]);
            setComments({});
            setSending(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** Checks that ran on older code (I5), with the one way to bring them up to date. */
function StaleBanner({ count, all, run }: { count: number; all: number; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const which = count < all ? `${count} of ${all} checks` : all === 1 ? 'This check' : all === 2 ? 'Both checks' : `All ${all} checks`;
  const again = count === 1 ? 'Run it again' : count === 2 ? 'Run both again' : `Run ${count} again`;
  return (
    <div className="banner-line amber" role="status">
      <TriangleAlert size={15} />
      <span>
        {which} ran before the latest changes to the code, so what {count === 1 ? 'it' : 'they'} found may be out of date.
      </span>
      <button className="secondary bordered tiny" disabled={busy} onClick={() => (setBusy(true), void run().catch((e: Error) => toast(e.message, 'error')).finally(() => setBusy(false)))}>
        {busy ? <LoaderCircle size={12} className="spin" /> : <RotateCw size={12} />} {again}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ a check

function ReviewCheckCard({ item, check, report, stale, choice, again }: { item: WorkItemListed; check: Check; report?: CheckReport; stale: boolean; choice: Choice; again?: () => Promise<void> }) {
  return (
    <CheckCard skill={check.skill} sessionId={check.sessionId} startedAt={check.startedAt} run={report?.run} excerpt={report?.excerpt} finished={!!report?.finished} stale={stale} staleText="The code changed after this check: a commit, or an edit to a file." again={again}>
      {report?.finished ? (
        report.fixes === null || report.fixes === undefined ? (
          <p className="check-card-note">This report has no fix list.{again ? ' Run it again to get one.' : ''}</p>
        ) : report.fixes.length === 0 ? (
          <p className="check-card-note ov-green">Nothing to fix.</p>
        ) : (
          <FixList item={item} check={check} fixes={report.fixes} choice={choice} />
        )
      ) : null}
    </CheckCard>
  );
}

/** A check's fixes: the open ones, then those the person resolved, folded until asked for. */
function FixList({ item, check, fixes, choice }: { item: WorkItemListed; check: Check; fixes: Fix[]; choice: Choice }) {
  const [showResolved, setShowResolved] = useState(false);
  const resolved = new Set((check.resolved ?? []).map((r) => r.key));
  const open = fixes.filter((f) => !resolved.has(f.key));
  const done = fixes.filter((f) => resolved.has(f.key));
  const ids = open.map((f) => fixId(check.id, f.key));
  const all = ids.length > 0 && ids.every((id) => choice.chosen.includes(id));
  return (
    <div className="fix-list">
      <div className="fix-list-head">
        <span>
          {open.length} open{done.length ? ` · ${done.length} resolved` : ''}
        </span>
        {done.length ? (
          <button className="link" aria-expanded={showResolved} onClick={() => setShowResolved(!showResolved)}>
            {showResolved ? 'Hide resolved' : 'Show resolved'}
          </button>
        ) : null}
        <span className="spacer" />
        {choice.editable && open.length > 1 ? (
          <button className="link" onClick={() => ids.forEach((id) => choice.toggle(id, !all))}>
            {all ? 'Untick all' : 'Select all open'}
          </button>
        ) : null}
      </div>
      {open.map((f) => (
        <FixRow key={f.key} item={item} check={check} fix={f} choice={choice} />
      ))}
      {!open.length ? <p className="check-card-note">{done.length === 1 ? 'Its fix is resolved.' : `All ${done.length} of its fixes are resolved.`}</p> : null}
      {showResolved
        ? done.map((f) => (
            <div key={f.key} className="fix-row resolved">
              <span className="fix-row-body">
                <span className="fix-problem">{f.problem}</span>
                {f.path ? <code className="fix-where">{`${f.path}${f.line ? `:${f.line}` : ''}`}</code> : null}
              </span>
              {item.phase !== 'done' ? (
                <button className="link" onClick={() => void resolveFix(item.id, check.id, f.key, false).catch((e: Error) => toast(e.message, 'error'))}>
                  Reopen
                </button>
              ) : null}
            </div>
          ))
        : null}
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

function FixRow({ item, check, fix, choice }: { item: WorkItemListed; check: Check; fix: Fix; choice: Choice }) {
  const id = fixId(check.id, fix.key);
  const ticked = choice.chosen.includes(id);
  const [details, setDetails] = useState(false);
  const recorded = item.findings.find((f) => f.checkId === check.id && f.fixKey === fix.key);
  const sent = check.sent?.filter((s) => s.key === fix.key);
  const where = fix.path ? `${fix.path}${fix.line ? `:${fix.line}` : ''}` : null;
  const comment = choice.comments[id] ?? '';

  /** Making a ticket of it, or improving from it, records it as a finding first (once). */
  async function asFinding(): Promise<Finding> {
    if (recorded) return recorded;
    const text = [fix.problem, fix.fix ? `Fix: ${fix.fix}` : '', fix.details ?? ''].filter(Boolean).join('\n\n');
    const saved = await addFinding(item.id, { text, source: 'check', checkId: check.id, fixKey: fix.key, ...(fix.path ? { file: fix.path } : {}) });
    return saved.findings.find((f) => f.checkId === check.id && f.fixKey === fix.key)!;
  }
  const actions = useFindingActions(item, asFinding, fix.problem);
  const menu: MenuItem[] = [
    ...(item.phase !== 'done'
      ? [
          {
            label: 'Resolve',
            hint: 'Dealt with, or not worth doing: it leaves the list',
            run: () => {
              choice.toggle(id, false);
              void resolveFix(item.id, check.id, fix.key, true).catch((e: Error) => toast(e.message, 'error'));
            },
          },
        ]
      : []),
    ...actions.items(recorded),
  ];

  return (
    <div className={`fix-row ${ticked ? 'chosen' : ''}`}>
      {choice.editable ? <input type="checkbox" className="fix-check" checked={ticked} onChange={(e) => choice.toggle(id, e.target.checked)} aria-label={`Fix: ${fix.problem}`} /> : null}
      <div className="fix-row-body">
        <span className="fix-row-title">
          {fix.severity ? <span className={`pill ${severityTone(fix.severity)}`}>{fix.severity}</span> : null}
          <span className="fix-problem">{fix.problem}</span>
        </span>
        {where ? <code className="fix-where">{where}</code> : null}
        {fix.fix ? <span className="fix-fix">Fix: {fix.fix}</span> : null}
        {details && fix.details ? (
          <div className="proposal-details">
            <Markdown text={fix.details} />
          </div>
        ) : null}
        {choice.editable && ticked ? <input className="field fix-comment" value={comment} onChange={(e) => choice.comment(id, e.target.value)} placeholder="Comment for Claude, sent with this fix (optional)" aria-label="Your comment" /> : null}
        {sent?.length || recorded ? (
          <span className="fix-row-meta">
            <SentLabel sent={sent} />
            {recorded ? <CreatedTickets match={(s) => s.kind === 'finding' && s.workItemId === item.id && s.findingId === recorded.id} /> : null}
          </span>
        ) : null}
      </div>
      <div className="fix-row-tools">
        {fix.details ? (
          <button className="link" onClick={() => setDetails(!details)} aria-expanded={details}>
            {details ? 'Hide details' : 'Details'}
          </button>
        ) : null}
        {actions.busy ? <LoaderCircle size={13} className="spin" /> : <MenuButton icon label="More for this fix" items={menu} />}
      </div>
    </div>
  );
}

/** Create ticket and Improve the system on a note or a check's fix (recorded as a finding when first used), as menu items. */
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
  const items = (finding?: Finding): MenuItem[] => [
    { label: 'Create ticket', hint: 'A ticket of its own, for something that does not belong in this pull request', run: () => void ticket(), separated: true },
    finding?.observationId ? { label: 'Open in Improve', run: () => goToObservation(finding.observationId!) } : { label: 'Improve the system', hint: 'An observation, investigated with Claude: where it came from', disabled: busy, run: () => void improve() },
  ];
  return { busy, items };
}

// ------------------------------------------------------------------ the person's notes

function YourNotes({ item, notes, changes, choice }: { item: WorkItemListed; notes: Finding[]; changes: WorkChanges | null; choice: Choice }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const done = item.phase === 'done';
  const files = changes?.files.map((f) => f.path) ?? [];
  const open = notes.filter((f) => f.status === 'open').length;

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
    <section className="check-card" aria-label="Your notes">
      <div className="check-card-head">
        <b className="check-card-name">Your notes</b>
        {notes.length ? <span className="check-card-state">{open} open</span> : null}
        <span className="spacer" />
        {done || draft !== null ? null : (
          <button className="link" onClick={() => setDraft('')}>
            <Plus size={12} /> Add a note
          </button>
        )}
      </div>
      {draft !== null ? (
        <div className="finding-form">
          <textarea className="field" rows={3} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What is wrong, and where?" aria-label="Your note" />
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
      {notes.length === 0 && draft === null ? <p className="check-card-note">Notes of your own to fix go here, in the same list as the checks’ fixes.</p> : null}
      {[...notes].reverse().map((f) => (
        <NoteRow key={f.id} item={item} finding={f} choice={choice} />
      ))}
    </section>
  );
}

const STATUS_WORD: Record<Finding['status'], string> = { open: 'Open', addressed: 'Addressed', 'not-fixing': 'Not fixing' };

function NoteRow({ item, finding, choice }: { item: WorkItemListed; finding: Finding; choice: Choice }) {
  const id = noteId(finding.id);
  const ticked = choice.chosen.includes(id);
  const check = finding.checkId ? item.checks.find((c) => c.id === finding.checkId) : undefined;
  const open = finding.status === 'open';
  const comment = choice.comments[id] ?? '';
  const actions = useFindingActions(item, async () => finding, finding.text);
  const status = (to: Finding['status']) => () => {
    if (to !== 'open') choice.toggle(id, false);
    void setFindingStatus(item.id, finding.id, to).catch((err: Error) => toast(err.message, 'error'));
  };
  const menu: MenuItem[] = [
    ...(item.phase !== 'done'
      ? open
        ? [
            { label: 'Mark addressed', run: status('addressed') },
            { label: 'Mark not fixing', run: status('not-fixing') },
          ]
        : [{ label: 'Reopen', run: status('open') }]
      : []),
    ...actions.items(finding),
  ];
  return (
    <div className={`fix-row ${ticked ? 'chosen' : ''} ${open ? '' : 'resolved'}`}>
      {choice.editable && open ? <input type="checkbox" className="fix-check" checked={ticked} onChange={(e) => choice.toggle(id, e.target.checked)} aria-label={`Fix: ${finding.text.slice(0, 80)}`} /> : null}
      <div className="fix-row-body">
        <span className="fix-row-title">
          {open ? null : <span className="pill">{STATUS_WORD[finding.status]}</span>}
          <span className="fix-problem">{finding.text}</span>
        </span>
        <span className="fix-row-meta small">
          {check ? `From /${check.skill}` : 'Your note'}
          {finding.file ? (
            <>
              {' · '}
              <code>{finding.file}</code>
            </>
          ) : (
            ' · no particular file'
          )}
          <SentLabel sent={finding.sent} />
          <CreatedTickets match={(s) => s.kind === 'finding' && s.workItemId === item.id && s.findingId === finding.id} />
        </span>
        {choice.editable && ticked ? <input className="field fix-comment" value={comment} onChange={(e) => choice.comment(id, e.target.value)} placeholder="Comment for Claude, sent with this note (optional)" aria-label="Your comment" /> : null}
      </div>
      <div className="fix-row-tools">{actions.busy ? <LoaderCircle size={13} className="spin" /> : <MenuButton icon label="More for this note" items={menu} />}</div>
    </div>
  );
}

// ------------------------------------------------------------------ the message

/**
 * The Send sheet (F1): the message made from what is ticked and its comments, in one field the person can
 * edit. What they see is what the session gets; Reset makes it again from the choice. Where it goes: the work
 * session, resumed, or a new follow-up session in the checkout (always, when the work has none).
 */
function SendSheet({ item, picked, onClose, onSent }: { item: WorkItemListed; picked: Picked[]; onClose: () => void; onSent: () => void }) {
  const made = useMemo(() => fixMessage({ item, notes: '', chosen: picked.map((p) => p.fix) }), [item, picked]);
  const [text, setText] = useState(made);
  const [newSession, setNewSession] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const work = workSessionOf(item);
  const status = useStore((s) => (work ? s.statuses[work.sessionId] : undefined));
  const toNew = newSession || !work;
  useEffect(() => {
    box.current?.setSelectionRange(0, 0);
    box.current?.scrollTo(0, 0);
  }, []);

  async function send() {
    if (busy || !text.trim()) return;
    setBusy(true);
    try {
      await sendFixes(item.id, {
        text,
        fixes: picked.flatMap((p) => ('checkId' in p.ref ? [p.ref] : [])),
        findings: picked.flatMap((p) => ('findingId' in p.ref ? [p.ref.findingId] : [])),
        newSession: toNew,
      });
      onSent();
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(false);
    }
  }

  return (
    <Sheet
      wide
      title={`Send ${picked.length} to ${toNew ? 'a new follow-up session' : 'the work session'}`}
      subtitle="The session gets exactly this message. The work stays in Review."
      onClose={onClose}
      actions={
        <>
          <span className="small sheet-actions-note">Run the checks again when the session is done.</span>
          <button className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !text.trim()} onClick={() => void send()} title="⌘↩">
            {busy ? <LoaderCircle size={12} className="spin" /> : null} Send
          </button>
        </>
      }
    >
      <div className="flex between">
        <label className="field-label" htmlFor="fix-message" style={{ margin: 0 }}>
          Message
        </label>
        {text !== made ? (
          <button className="link" onClick={() => setText(made)} title="Make it again from what is ticked and your comments; your edits are lost">
            Reset to the chosen fixes
          </button>
        ) : (
          <span className="small">Edit anything: this is what is sent.</span>
        )}
      </div>
      <textarea
        ref={box}
        id="fix-message"
        className="field mono fix-message"
        autoFocus
        rows={Math.min(22, Math.max(8, text.split('\n').length + 1))}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.metaKey && (e.preventDefault(), void send())}
      />
      {work ? (
        <fieldset className="send-to">
          <legend className="field-label">Send to</legend>
          <label className="check-line">
            <input type="radio" name="send-to" checked={!newSession} onChange={() => setNewSession(false)} /> The work session
            <span className="small">{status ? ` · ${presentStatus(status.status, status.attention, status.background).label.toLowerCase()}` : ''}</span>
          </label>
          <label className="check-line">
            <input type="radio" name="send-to" checked={newSession} onChange={() => setNewSession(true)} /> A new follow-up session
          </label>
        </fieldset>
      ) : (
        <p className="small">This work has no work session: a new follow-up session starts in its checkout.</p>
      )}
    </Sheet>
  );
}
