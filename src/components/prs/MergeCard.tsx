/**
 * Merging the pull request from PRs, instead of on GitHub: its checks one by one, what stands in the
 * way, how to merge, and where its ticket goes afterwards. The server applies the same rule (mergeGate) to
 * a fresh read and merges only the commit shown here.
 */
import { Check, Circle, GitMerge, LoaderCircle, Minus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isWorking } from '../../../shared/session';
import { mergeGate, reviewStatus, type MergeMethod, type PrActivity, type PrCheck, type WorkGitSummary, type WorkItemListed } from '../../../shared/work';
import { ApiError } from '../../lib/api';
import { loadPrActivity, loadTeamStates, markReady, mergePullRequest, readTicket, reloadWorkItem, toast, useStore } from '../../lib/store';
import { StatusMenu } from '../TicketStatus';

const METHOD: Record<MergeMethod, string> = { merge: 'a merge commit', squash: 'one squashed commit', rebase: 'rebased commits' };
const CHECK: Record<PrCheck['state'], { icon: typeof Check; tone: string }> = {
  passed: { icon: Check, tone: 'green' },
  failed: { icon: X, tone: 'red' },
  running: { icon: LoaderCircle, tone: 'amber' },
  other: { icon: Minus, tone: '' },
};

function CheckLine({ check }: { check: PrCheck }) {
  const { icon: Icon, tone } = CHECK[check.state];
  const name = (
    <>
      <Icon size={12} className={`${tone ? `ov-${tone}` : 'muted'} ${check.state === 'running' ? 'spin' : ''}`} /> <span className="p">{check.name}</span>
    </>
  );
  return (
    <li title={`${check.name}: ${check.said}`}>
      {check.url ? (
        <a href={check.url} target="_blank" rel="noopener noreferrer">
          {name}
        </a>
      ) : (
        <span>{name}</span>
      )}
      <span className="small">{check.said}</span>
    </li>
  );
}

export function MergeCard({ item, activity, git }: { item: WorkItemListed; activity: PrActivity; git: WorkGitSummary | null }) {
  const ticket = useStore((s) => (item.ticket ? s.tickets.read[item.ticket.id] : undefined));
  const states = useStore((s) => (ticket ? s.tickets.states[ticket.team.key] : undefined));
  const working = useStore((s) => item.sessions.filter((x) => x.role !== 'improve' && s.statuses[x.sessionId] && (isWorking(s.statuses[x.sessionId].status) || s.statuses[x.sessionId].background)).length);
  const [method, setMethod] = useState<MergeMethod | null>(null);
  // Always starts on leaving it to Linear: where it belongs differs from ticket to ticket.
  const [to, setTo] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<'merge' | 'ready' | null>(null);
  /** What the server found at its own read, when that differs from what was shown here. */
  const [refused, setRefused] = useState<{ error: string; problems: string[] } | null>(null);
  const { merge, pr } = activity;
  const gate = mergeGate(activity, { uncommitted: git?.uncommitted.length ?? 0, working });
  const problems = [...new Set([...gate.problems, ...(refused?.problems ?? [])])];
  const how = method && merge.methods.includes(method) ? method : merge.methods[0];
  const target = states?.find((s) => s.id === to);
  // Branch rules that wait on a review say whose.
  const review = reviewStatus(pr);
  const why = gate.blocked?.code === 'rules' && review && review.tone !== 'green' ? `${review.label}: the base branch requires an approved review.` : gate.blocked?.error;

  useEffect(() => {
    if (ticket) void loadTeamStates(ticket.team.key);
  }, [ticket?.team.key]);
  // What the person agreed to was about that commit.
  useEffect(() => setAsking(false), [merge.head]);

  async function mergeNow() {
    setBusy('merge');
    try {
      await mergePullRequest(item.id, { head: merge.head, method: how, accepted: problems, ...(target ? { ticketState: target.id } : {}) });
    } catch (err) {
      const data = err instanceof ApiError ? (err.data as { problems?: string[] } | undefined) : undefined;
      setRefused({ error: (err as Error).message, problems: data?.problems ?? [] });
      if (!data?.problems) setAsking(false);
      void loadPrActivity(item.id, true).catch(() => {});
    } finally {
      setBusy(null);
    }
  }

  async function ready() {
    setBusy('ready');
    await markReady(item.id).catch((e: Error) => toast(e.message, 'error'));
    setBusy(null);
  }

  return (
    <section className="card merge-card">
      <h3>Merge</h3>
      {merge.checks.length ? (
        <ul className="merge-checks">
          {merge.checks.map((c, i) => (
            <CheckLine key={`${c.name}${i}`} check={c} />
          ))}
        </ul>
      ) : (
        <p className="small">
          <Circle size={10} /> No checks on its latest commit.
        </p>
      )}
      {gate.blocked?.code === 'draft' ? (
        <button className="secondary bordered wide" disabled={!!busy} onClick={() => void ready()} title="gh pr ready: its reviewers are asked on GitHub">
          {busy === 'ready' ? <LoaderCircle size={12} className="spin" /> : null} Mark ready for review
        </button>
      ) : null}
      {problems.length && !asking ? (
        <ul className="merge-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {refused && !asking ? <p className="form-error">{refused.error}</p> : null}
      {gate.blocked ? (
        <>
          <button className="primary wide" style={{ marginTop: 10 }} disabled title={why}>
            <GitMerge size={13} /> Merge into {item.pr!.base}
          </button>
          <p className="merge-blocked">{why}</p>
        </>
      ) : (
        <>
          {merge.methods.length > 1 ? (
            <>
              <label className="field-label" htmlFor="merge-method">
                As
              </label>
              <select id="merge-method" className="field-select" value={how} disabled={!!busy} onChange={(e) => setMethod(e.target.value as MergeMethod)}>
                {merge.methods.map((m) => (
                  <option key={m} value={m}>
                    {METHOD[m]}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          {ticket ? (
            <>
              <label className="field-label" htmlFor="merge-ticket">
                Then move {ticket.identifier} to
              </label>
              <select id="merge-ticket" className="field-select" value={to} disabled={!!busy || !states} onChange={(e) => setTo(e.target.value)}>
                <option value="">Leave it to Linear (now {ticket.state.name})</option>
                {states?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          {asking ? (
            <div className="pr-blocked merge-confirm">
              <p>
                Merge #{pr.number} into <code>{item.pr!.base}</code>, as {METHOD[how]}, at <code>{merge.head.slice(0, 7)}</code>
                {target ? (
                  <>
                    , then move {ticket!.identifier} to <b>{target.name}</b>
                  </>
                ) : null}
                ? This cannot be undone here, and may deploy.
              </p>
              {problems.length ? (
                <ul>
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              ) : null}
              <div className="flex">
                <span className="spacer" />
                <button className="secondary tiny" disabled={!!busy} onClick={() => setAsking(false)}>
                  Cancel
                </button>
                <button className="primary tiny" disabled={!!busy} onClick={() => void mergeNow()}>
                  {busy === 'merge' ? <LoaderCircle size={12} className="spin" /> : null} {problems.length ? 'Merge anyway' : 'Merge'}
                </button>
              </div>
            </div>
          ) : (
            <button className="primary wide" style={{ marginTop: 10 }} onClick={() => (setRefused(null), setAsking(true))}>
              <GitMerge size={13} /> Merge into {item.pr!.base}
              {target ? `, then ${target.name}` : ''}…
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** After the merge: where the ticket is, as Linear and the person's choice leave it. */
export function MergedCard({ item }: { item: WorkItemListed }) {
  const ticket = useStore((s) => (item.ticket ? s.tickets.read[item.ticket.id] : undefined));
  const move = item.ticketMove;
  const pending = !!move && !move.result;
  const mergedAt = Date.parse(item.history.at(-1)?.at ?? '');

  // The chosen status is put in place in the background, after Linear's own move.
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void reloadWorkItem(item.id), 2500);
    return () => clearInterval(timer);
  }, [item.id, pending]);
  // Linear may move the ticket itself within seconds of the merge: read it again while that can happen, and once it is settled.
  useEffect(() => {
    if (!item.ticket) return;
    void readTicket(item.ticket.id);
    if (Date.now() - mergedAt > 30_000) return;
    const timers = [5000, 12_000, 25_000].map((ms) => setTimeout(() => void readTicket(item.ticket!.id), ms));
    return () => timers.forEach(clearTimeout);
  }, [item.id, pending]);

  if (!item.ticket) return null;
  return (
    <section className="card">
      <h3>{item.ticket.identifier} in Linear</h3>
      {pending ? (
        <p className="small">
          <LoaderCircle size={11} className="spin" /> Moves to {move.to.name} once Linear has reacted to the merge (up to half a minute).
        </p>
      ) : move?.result === 'failed' ? (
        <p className="form-error">
          You chose {move.to.name}. {move.note ?? 'It could not be moved.'}
        </p>
      ) : move ? (
        <p className="small">{move.result === 'moved' ? `Moved to ${move.to.name}, as you chose.` : `In ${move.to.name}, as you chose: Linear moved it there itself.`}</p>
      ) : (
        <p className="small">Left to Linear. It is shown as Linear has it now.</p>
      )}
      {ticket ? <StatusMenu ticket={ticket} /> : null}
    </section>
  );
}
