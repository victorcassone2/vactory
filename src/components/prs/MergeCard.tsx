/**
 * Merging the pull request from PRs, instead of on GitHub: its checks one by one, what stands in the
 * way, how to merge, and where its ticket goes afterwards. The server applies the same rule (mergeGate) to
 * a fresh read and merges only the commit shown here.
 */
import { Check, Circle, CircleAlert, GitMerge, LoaderCircle, Minus, Upload, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { isWorking } from '../../../shared/session';
import { changesRequestedBy, mergeGate, reviewStatus, type MergeMethod, type PrActivity, type PrCheck, type WorkGitSummary, type WorkItemListed } from '../../../shared/work';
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

/** One line of the checklist: done (green check), to do (amber), or waiting on something else (grey ring). */
function Item({ state, children, action }: { state: 'ok' | 'todo' | 'wait'; children: ReactNode; action?: ReactNode }) {
  const Icon = state === 'ok' ? Check : state === 'todo' ? CircleAlert : Circle;
  return (
    <li className={`merge-item ${state}`}>
      <Icon size={14} className={state === 'ok' ? 'ov-green' : state === 'todo' ? 'ov-amber' : 'muted'} aria-label={state === 'ok' ? 'Done' : state === 'todo' ? 'To do' : 'Waiting'} />
      <span className="merge-item-text">
        {children}
        {action ? <span className="merge-item-action">{action}</span> : null}
      </span>
    </li>
  );
}

/**
 * Before it can merge (design-pass.md): what stands between the pull request and Merge, one line each, with
 * the way to deal with it where there is one (Push, Mark ready, ask Claude to bring the base in); then Merge,
 * the primary button only once nothing blocks it. `onAddress`: hand a note to the PR session (Address).
 */
export function MergeCard({ item, activity, git, push, onAddress }: { item: WorkItemListed; activity: PrActivity; git: WorkGitSummary | null; push: { run: () => Promise<void>; busy: boolean }; onAddress: (notes: string) => void }) {
  const ticket = useStore((s) => (item.ticket ? s.tickets.read[item.ticket.id] : undefined));
  const states = useStore((s) => (ticket ? s.tickets.states[ticket.team.key] : undefined));
  const working = useStore((s) => item.sessions.filter((x) => x.role !== 'improve' && s.statuses[x.sessionId] && (isWorking(s.statuses[x.sessionId].status) || s.statuses[x.sessionId].background)).length);
  const [method, setMethod] = useState<MergeMethod | null>(null);
  // Always starts on leaving it to Linear: where it belongs differs from ticket to ticket.
  const [to, setTo] = useState('');
  const [asking, setAsking] = useState(false);
  const [checksShown, setChecksShown] = useState(false);
  const [busy, setBusy] = useState<'merge' | 'ready' | null>(null);
  /** What the server found at its own read, when that differs from what was shown here. */
  const [refused, setRefused] = useState<{ error: string; problems: string[] } | null>(null);
  const { merge, pr } = activity;
  const uncommitted = git && !git.checkedOutInstead ? git.uncommitted.length : 0;
  const gate = mergeGate(activity, { uncommitted, working });
  const problems = [...new Set([...gate.problems, ...(refused?.problems ?? [])])];
  const how = method && merge.methods.includes(method) ? method : merge.methods[0];
  const target = states?.find((s) => s.id === to);
  const review = reviewStatus(pr);
  const why = gate.blocked?.code === 'rules' && review && review.tone !== 'green' ? `${review.label}: the base branch requires an approved review.` : gate.blocked?.error;
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  const names = (state: PrCheck['state']) => merge.checks.filter((c) => c.state === state).map((c) => c.name);
  const asked = changesRequestedBy(activity.comments);
  const conflicts = merge.mergeable === 'conflicts' || merge.state === 'DIRTY';
  const behind = merge.state === 'BEHIND';
  // GitHub judges the pushed branch: when the base is already merged in here, pushing resolves it.
  const mergedHere = !!activity.unpushed && activity.baseMerged === true;
  const bringBase = () => onAddress(`Merge origin/${pr.base} into this branch and resolve any conflicts. Where both sides changed the same thing, keep both intents and say what you chose. Then run the tests that cover what changed.`);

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
      <h3>Before it can merge</h3>
      <ul className="merge-list">
        {!merge.checks.length ? (
          <Item state="wait">No CI checks on its latest commit</Item>
        ) : (
          <Item
            state={names('failed').length ? 'todo' : names('running').length ? 'wait' : 'ok'}
            action={
              <button className="link" aria-expanded={checksShown} onClick={() => setChecksShown(!checksShown)}>
                {checksShown ? 'Hide checks' : 'Show checks'}
              </button>
            }
          >
            {names('failed').length ? `CI failed: ${names('failed').join(', ')}` : names('running').length ? `CI running: ${names('running').join(', ')}` : `CI passed · ${n(merge.checks.length, 'check')}`}
          </Item>
        )}
        {checksShown && merge.checks.length ? (
          <li>
            <ul className="merge-checks">
              {merge.checks.map((c, i) => (
                <CheckLine key={`${c.name}${i}`} check={c} />
              ))}
            </ul>
          </li>
        ) : null}
        {asked.length ? <Item state="todo">{asked.join(', ')} asked for changes</Item> : review ? <Item state={review.tone === 'green' ? 'ok' : 'wait'}>{review.label}</Item> : null}
        {conflicts || behind ? (
          <Item
            state="todo"
            action={
              mergedHere ? null : (
                <button className="link" onClick={bringBase}>
                  Ask Claude to merge {pr.base} in
                </button>
              )
            }
          >
            {mergedHere ? `${conflicts ? 'Conflicts with' : 'Behind'} ${pr.base} on GitHub: ${pr.base} is merged in here, so pushing resolves it` : conflicts ? `Conflicts with ${pr.base}` : `Behind ${pr.base}: its rules want it up to date`}
          </Item>
        ) : null}
        {uncommitted ? (
          <Item state="todo">{n(uncommitted, 'uncommitted file')}: commit them above</Item>
        ) : activity.unpushed ? (
          <Item
            state="todo"
            action={
              <button className="secondary bordered tiny" disabled={push.busy} onClick={() => void push.run()} title={`git push origin ${item.pr!.branch}, never with force`}>
                {push.busy ? <LoaderCircle size={11} className="spin" /> : <Upload size={11} />} Push
              </button>
            }
          >
            {n(activity.unpushed, 'commit')} not pushed
          </Item>
        ) : activity.unpushed === null ? (
          <Item state="wait">Vactory cannot tell whether every commit is on GitHub</Item>
        ) : (
          <Item state="ok">Everything is pushed</Item>
        )}
        {pr.isDraft ? (
          <Item
            state="todo"
            action={
              <button className="secondary bordered tiny" disabled={!!busy} onClick={() => void ready()} title="gh pr ready: its reviewers are asked on GitHub">
                {busy === 'ready' ? <LoaderCircle size={11} className="spin" /> : null} Mark ready for review
              </button>
            }
          >
            It is a draft
          </Item>
        ) : null}
        {working ? <Item state="wait">{n(working, 'session')} of this work still running</Item> : null}
      </ul>
      {refused && !asking ? <p className="form-error">{refused.error}</p> : null}
      {gate.blocked ? (
        <>
          <button className="secondary bordered wide merge-button" disabled title={why}>
            <GitMerge size={13} /> Merge into {item.pr!.base}
          </button>
          {gate.blocked.code !== 'conflicts' && gate.blocked.code !== 'unpushed' && gate.blocked.code !== 'draft' && gate.blocked.code !== 'behind' ? <p className="merge-blocked">{why}</p> : null}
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
            <button className="primary wide merge-button" onClick={() => (setRefused(null), setAsking(true))}>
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
