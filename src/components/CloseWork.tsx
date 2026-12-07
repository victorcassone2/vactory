/**
 * Close work that ends without a pull request, and what can be done with it afterwards: reopen it, or
 * remove its worktree. Closing changes the phase, and the ticket's status if the person picks one, so it
 * first says what is in the checkout and whether Claude is still working. Used in a session's … menu and
 * in Review's panel.
 */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isWorking } from '../../shared/session';
import { closedByYou, type WorkGitSummary, type WorkItemListed } from '../../shared/work';
import { api } from '../lib/api';
import { closeWork, loadTeamStates, removeWorktree, reopenWork, toast, useStore } from '../lib/store';
import { useWorkTicket } from './TicketStatus';

/** Work that can be closed: in Work or Review. In Monitor, GitHub decides. */
export const canClose = (item: WorkItemListed) => item.phase === 'work' || item.phase === 'review';
export const canReopen = closedByYou;
export const canRemoveWorktree = (item: WorkItemListed) => item.phase === 'done' && item.checkout.kind === 'worktree' && item.checkoutExists;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What is in the work's checkout, in words. */
function contents(git: WorkGitSummary, where: string): string {
  const base = git.baseRef?.replace(/^origin\//, '') ?? 'the base branch';
  if (!git.exists) return 'Its checkout does not exist, so there is nothing here to keep.';
  if (git.ahead === undefined) return `Vactory cannot tell what is on ${git.branch ? `${git.branch}` : 'its branch'}.`;
  const there = [git.ahead ? `${count(git.ahead, 'commit')} that ${git.ahead === 1 ? 'is' : 'are'} not in ${base}` : '', git.uncommitted.length ? count(git.uncommitted.length, 'uncommitted file') : ''].filter(Boolean);
  return there.length ? `It has ${there.join(' and ')}. They stay in ${where}, and no pull request is made for them.` : `It has no commits of its own and no uncommitted files.`;
}

/** The question before closing. */
export function CloseWorkForm({ item, onDone }: { item: WorkItemListed; onDone: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const running = useStore((s) => item.sessions.filter((x) => s.statuses[x.sessionId] && (isWorking(s.statuses[x.sessionId].status) || s.statuses[x.sessionId].background)).length);
  const [git, setGit] = useState<WorkGitSummary | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ticket = useWorkTicket(item.ticket);
  const states = useStore((s) => (ticket ? s.tickets.states[ticket.team.key] : undefined));
  // Always starts on leaving it: fixed, already fixed and not worth doing end in different places.
  const [to, setTo] = useState('');
  const target = states?.find((s) => s.id === to && s.id !== ticket?.state.id);
  useEffect(() => {
    if (ticket) void loadTeamStates(ticket.team.key);
  }, [ticket?.team.key]);
  useEffect(() => {
    let alive = true;
    void api<{ git: WorkGitSummary }>(`/projects/${projectId}/work/${item.id}`).then((r) => alive && setGit(r.git), (e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [projectId, item.id]);

  async function close() {
    setBusy(true);
    try {
      await closeWork(item.id, ticket && target ? { to: target.id, from: ticket.state.id } : undefined);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      {running ? (
        <p>
          <b>Claude is still working</b> in {running === 1 ? 'a session' : `${running} sessions`} of this work. Closing does not stop it.
        </p>
      ) : null}
      {git ? <p>{contents(git, item.checkout.kind === 'worktree' ? 'its worktree' : 'the project’s folder')}</p> : error ? null : <LoaderCircle size={14} className="spin" />}
      {ticket ? (
        <label className="close-ticket">
          <span className="field-label">Then move {ticket.identifier} to</span>
          <select className="field-select" value={target ? to : ''} disabled={busy || !states} onChange={(e) => setTo(e.target.value)}>
            <option value="">Leave it where it is ({ticket.state.name})</option>
            {states
              ?.filter((s) => s.id !== ticket.state.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
        </label>
      ) : null}
      <p className="small">
        Closing moves the work to Done here{target ? `, and ${ticket!.identifier} to ${target.name} in Linear` : ''}. Files, branches{item.ticket && !target ? `, ${item.ticket.identifier}` : ''} and the session stay as they are.
      </p>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="flex">
        <span className="spacer" />
        <button className="secondary tiny" onClick={onDone}>
          Cancel
        </button>
        <button className="primary tiny" disabled={busy || (!git && !error)} onClick={() => void close()}>
          {busy ? <LoaderCircle size={12} className="spin" /> : null} Close work
        </button>
      </div>
    </>
  );
}

export const reopen = (item: WorkItemListed) => reopenWork(item.id).catch((e: Error) => toast(e.message, 'error'));
export const removeItsWorktree = (item: WorkItemListed) => removeWorktree(item.id).catch((e: Error) => toast(e.message, 'error'));
