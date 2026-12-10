/**
 * What the person does with work in Review, beside the change and its checks: create the pull request, send
 * it back to Work or close it, see its sessions, and reflect on it. Each card says where its information comes from.
 */
import { Archive, CornerUpLeft, LoaderCircle } from 'lucide-react';
import { MonitorCard } from '../monitor/MonitorCard';
import { useEffect, useState } from 'react';
import { ROLE_LABEL, workSessionOf, type WorkChanges, type WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { loadReviewSkills, moveWork, reflectOnWork, sendBack, setSkillPref, toast, useStore } from '../../lib/store';
import { canClose, canRemoveWorktree, canReopen, CloseWorkForm, removeItsWorktree, reopen } from '../CloseWork';
import { byNewestStart, SessionLine } from '../SessionLine';
import { SkillButtons, type ChoosableSkill } from '../SkillChooser';
import { MoveBackBox, useBoardMove, useWorkTicket } from '../TicketStatus';
import { PullRequestCard } from './PullRequestCard';

/** Suggested to reflect on finished work until the person chooses (by name). */
const suggestImprove = (s: ChoosableSkill) => /^(reflect|correct|retro|maintain-verification)/i.test(s.name);

export function ReviewPanel({ item, changes, reload }: { item: WorkItemListed; changes: WorkChanges | null; reload: () => void }) {
  const hasChange = !!changes && (changes.files.length > 0 || changes.git.uncommitted.length > 0);
  return (
    <aside className="inspector" aria-label={item.waiting ? 'When the answer comes' : 'Review the work'}>
      {item.waiting ? (
        <div className="inspector-head">
          <h2>When the answer comes</h2>
        </div>
      ) : null}
      <div className="panel">
        {item.phase === 'done' ? <DoneCard item={item} /> : null}
        {item.waiting && hasChange ? <BackToReviewCard item={item} /> : null}
        {/* Waiting, the answer is what comes next; otherwise the pull request, the other ways out, the sessions. Checks and fixes are in the Checks tab. */}
        {item.waiting ? <EndCards item={item} /> : null}
        <PullRequestCard item={item} changes={changes} reload={reload} />
        {item.waiting ? null : <EndCards item={item} />}
        <MonitorCard itemId={item.id} phase={item.phase} />
        <WorkSessions item={item} />
        <ReflectCard item={item} />
      </div>
    </aside>
  );
}

/** Send back to Work, and Close work: the ways out of Review other than a pull request. Side by side; the one chosen opens in their place. */
function EndCards({ item }: { item: WorkItemListed }) {
  const [closing, setClosing] = useState(false);
  const [sending, setSending] = useState(false);
  const back = item.phase === 'review' || item.phase === 'pr';
  const close = canClose(item);
  const openFindings = item.findings.filter((f) => f.status === 'open').map((f) => f.id);
  if (!back && !close) return null;
  if (back && sending) return <SendBackCard item={item} preset={openFindings} onClose={() => setSending(false)} />;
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
    </section>
  );
}

function WorkSessions({ item }: { item: WorkItemListed }) {
  return (
    <section className="card">
      <h3>Sessions</h3>
      {byNewestStart(item.sessions).map((l) => (
        <SessionLine key={l.sessionId} sessionId={l.sessionId} label={`${ROLE_LABEL[l.role]}${l.skill ? ` · /${l.skill}` : ''}`} createdAt={l.createdAt} />
      ))}
    </section>
  );
}

/** Reflect on this work: the person's improvement skills over the work's sessions, in plan mode. */
function ReflectCard({ item }: { item: WorkItemListed }) {
  const projectId = useStore((s) => s.projectId);
  const skills = useStore((s) => s.reviewSkillList);
  const pref = useStore((s) => s.improveSkills);
  useEffect(() => {
    void loadReviewSkills();
  }, [projectId]);
  return (
    <SkillButtons
      title="Reflect on this work"
      skills={skills}
      pref={pref}
      suggest={suggestImprove}
      emptyHint="that reflect on work or improve the system."
      onChoose={(names) => setSkillPref('improveSkills', names)}
      run={(skill) => reflectOnWork(item.id, skill)}
    />
  );
}
