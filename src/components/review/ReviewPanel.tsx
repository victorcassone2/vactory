/**
 * What the person does with work in Review besides its steps (design-pass.md D3: Review has no side rail):
 * its sessions, in a popover from the header; Send back to Work, Close work and Reflect, in the header's ⋯
 * menu, each opening a sheet; and how it ended, or that it waits for an answer, above the steps.
 */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ROLE_LABEL, workSessionOf, type WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { loadReviewSkills, moveWork, reflectOnWork, sendBack, setSkillPref, toast, useStore } from '../../lib/store';
import { canClose, canRemoveWorktree, canReopen, CloseWorkForm, removeItsWorktree, reopen } from '../CloseWork';
import { byNewestStart, SessionLine } from '../SessionLine';
import { MenuButton, Popover, Sheet, type MenuItem } from '../Sheet';
import { SkillChooser, type ChoosableSkill } from '../SkillChooser';
import { MoveBackBox, useBoardMove, useWorkTicket } from '../TicketStatus';

/** Suggested to reflect on finished work until the person chooses (by name). */
const suggestImprove = (s: ChoosableSkill) => /^(reflect|correct|retro|maintain-verification)/i.test(s.name);

/** The work's sessions, newest first, in a popover from the header. */
export function SessionsButton({ item }: { item: WorkItemListed }) {
  const working = useStore((s) => item.sessions.filter((x) => s.statuses[x.sessionId]?.status === 'running').length);
  return (
    <Popover
      title="This work’s sessions"
      label={
        <>
          Sessions <span className="count-pill">{item.sessions.length}</span>
          {working ? <LoaderCircle size={11} className="spin" /> : null}
        </>
      }
    >
      <div className="popover-sessions">
        {byNewestStart(item.sessions).map((l) => (
          <SessionLine key={l.sessionId} sessionId={l.sessionId} label={`${ROLE_LABEL[l.role]}${l.skill ? ` · /${l.skill}` : ''}`} createdAt={l.createdAt} />
        ))}
      </div>
    </Popover>
  );
}

/** The header's ⋯ menu: the ways out of Review other than a pull request, and reflecting on the work. */
export function MoreMenu({ item }: { item: WorkItemListed }) {
  const projectId = useStore((s) => s.projectId);
  const skills = useStore((s) => s.reviewSkillList);
  const pref = useStore((s) => s.improveSkills);
  const [open, setOpen] = useState<'back' | 'close' | 'reflect' | null>(null);
  useEffect(() => {
    void loadReviewSkills();
  }, [projectId]);
  const back = item.phase === 'review' || item.phase === 'pr';
  const close = canClose(item);
  const reflect = pref ? skills.filter((s) => pref.includes(s.name)) : skills.filter(suggestImprove);
  const items: MenuItem[] = [
    ...(back ? [{ label: 'Send back to Work…', hint: 'A note to the work session: more to do before a pull request', run: () => setOpen('back') }] : []),
    ...(close ? [{ label: 'Close work…', hint: 'Done, without a pull request', run: () => setOpen('close') }] : []),
    ...(canReopen(item) ? [{ label: 'Reopen work', hint: 'It goes back to Work, and its session opens', run: () => void reopen(item) }] : []),
    ...(canRemoveWorktree(item) ? [{ label: 'Remove worktree', hint: 'git worktree remove, without --force. The branch is kept.', run: () => void removeItsWorktree(item) }] : []),
    ...reflect.map((s, n) => ({ label: `Reflect with /${s.name}`, hint: 'Over this work’s sessions, in Plan mode', run: () => void reflectOnWork(item.id, s.name).catch((e: Error) => toast(e.message, 'error')), separated: n === 0 })),
    { label: 'Choose reflect skills…', run: () => setOpen('reflect'), separated: !reflect.length },
  ];
  return (
    <>
      <MenuButton icon label="More: Send back to Work, Close work, Reflect" items={items} />
      {open === 'back' ? <SendBackSheet item={item} onClose={() => setOpen(null)} /> : null}
      {open === 'close' ? (
        <Sheet title="Close work" onClose={() => setOpen(null)}>
          <CloseWorkForm item={item} onDone={() => setOpen(null)} />
        </Sheet>
      ) : null}
      {open === 'reflect' ? (
        <Sheet
          title="Skills to reflect with"
          subtitle="Improvement skills, run over this work’s sessions in Plan mode."
          onClose={() => setOpen(null)}
          actions={
            <button className="primary" onClick={() => setOpen(null)}>
              Done
            </button>
          }
        >
          <SkillChooser skills={skills} chosen={reflect.map((s) => s.name)} onChange={(names) => setSkillPref('improveSkills', names)} />
        </Sheet>
      ) : null}
    </>
  );
}

/** Back to Work: a note (and open findings) to the work session, resumed in its worktree, or to a new follow-up session there. */
function SendBackSheet({ item, onClose }: { item: WorkItemListed; onClose: () => void }) {
  const openFindings = item.findings.filter((f) => f.status === 'open');
  const [note, setNote] = useState('');
  const [chosen, setChosen] = useState<string[]>(openFindings.map((f) => f.id));
  const [newSession, setNewSession] = useState(false);
  const [moveTicketBack, setMoveTicketBack] = useState(false);
  const [busy, setBusy] = useState(false);
  const ticket = useWorkTicket(item.ticket);
  const move = useBoardMove(ticket, 'working', true);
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
    <Sheet
      title="Send back to Work"
      subtitle="For bigger rework: the work leaves Review. To fix what checks found and stay here, use the Checks step."
      onClose={onClose}
      actions={
        <>
          <button className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !note.trim()} onClick={() => void send()}>
            {busy ? <LoaderCircle size={12} className="spin" /> : null} Send back
          </button>
        </>
      }
    >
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
    </Sheet>
  );
}

/** Finished work: how it ended, above its steps. */
export function DoneBanner({ item }: { item: WorkItemListed }) {
  const at = item.history.at(-1)?.at ?? item.updatedAt;
  return (
    <div className="banner-line" role="status">
      <span>
        <b>{canReopen(item) ? 'You closed this work' : item.pr?.state === 'closed' ? 'Its pull request was closed' : 'Its pull request was merged'}</b> · {relativeTime(Date.parse(at)).toLowerCase()}
      </span>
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
  );
}

/** The wait is over and the code is fine: on to its checks and pull request. */
export function BackToReview({ item }: { item: WorkItemListed }) {
  return (
    <button className="primary tiny" onClick={() => void moveWork(item.id, 'review').catch((e: Error) => toast(e.message, 'error'))}>
      Confirmed: back to review
    </button>
  );
}
