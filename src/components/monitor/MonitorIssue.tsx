/**
 * One issue in Monitor: what Sentry says (Observed), its latest event (S-D12's fields only), and per
 * environment what shipped in the release where it first appeared (Inferred from releases and git, S3).
 * From here: link it to a ticket or work, create a ticket, start work, or learn from it (Improve).
 */
import { Flag, LoaderCircle, RefreshCw, SquarePen, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ENV_LABEL, issueKind, MONITOR_ENVS, type MonitorLink, type ReleaseChain, type SentryIssueDetail } from '../../../shared/monitor';
import type { WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { learnFromIssues, linkIssue, loadIssue, startWorkOnIssue, ticketFromIssue, unlink } from '../../lib/monitor';
import { goToObservation, loadWork, monitorHref, openInPrs, openTicket, openWork, toast, useStore } from '../../lib/store';
import { DetailBar } from '../IndexPage';
import { EnvCounts } from './MonitorWorkspace';

export function MonitorIssue({ id }: { id: string }) {
  const d = useStore((s) => s.monitor.details[id]);
  const error = useStore((s) => s.monitor.detailErrors[id]);
  // The list as stored (a new array from a selector would redraw the page without end), its ids taken here.
  const listed = useStore((s) => s.monitor.list);
  const ids = listed?.issues.map((i) => i.id) ?? [];
  const back = useStore((s) => monitorHref(s, null, s.monitor.tab));
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    void loadIssue(id);
    void loadWork();
  }, [id]);
  const refresh = async () => {
    setRefreshing(true);
    await loadIssue(id, true);
    setRefreshing(false);
  };
  return (
    <>
      <main className="main">
        <DetailBar list="monitor" href={back} ids={ids} id={id} />
        <div className="system-scroll">
          <article className="system-inner review-view monitor-issue">
            {error ? <p className="form-error">{error}</p> : null}
            {!d && !error ? <LoaderCircle size={16} className="spin" /> : null}
            {d ? <IssueMain d={d} refreshing={refreshing} refresh={() => void refresh()} /> : null}
          </article>
        </div>
      </main>
      {d ? <IssuePanel d={d} /> : <aside className="inspector" />}
    </>
  );
}

const STATE_TEXT: Record<Exclude<ReleaseChain['state'], 'linked'>, string> = {
  'no-release': 'Sentry named no release for it here.',
  'not-a-commit': 'Its release is not a commit id, so nothing can be linked from git. Releases named after commits (or a set-commits step in deploys) make this work.',
  'missing-commit': 'Its release commit is not in this checkout, even after fetching origin.',
  'no-previous-release': 'No earlier release of this environment was found in git among the releases Sentry lists, so what shipped with it is unknown.',
  'range-too-long': 'The previous release of this environment is more than 500 commits back; what shipped with it is not listed.',
};

function IssueMain({ d, refreshing, refresh }: { d: SentryIssueDetail; refreshing: boolean; refresh: () => void }) {
  const { issue: i, event: e } = d;
  const performance = i.category !== 'error';
  const inApp = e?.frames.filter((f) => f.inApp) ?? [];
  const others = e?.frames.filter((f) => !f.inApp) ?? [];
  return (
    <>
      <div className="eyebrow muted ticket-eyebrow">
        <span>
          Sentry · {i.shortId} · {i.project}
        </span>
        <span className="spacer" />
        <button className="icon-button" disabled={refreshing} title="Read Sentry again" aria-label="Refresh" onClick={refresh}>
          <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
        </button>
      </div>
      <h1 className="ticket-title">{performance ? `${issueKind(i)}${i.culprit ? ` in ${i.culprit}` : ''}` : i.title}</h1>
      <div className="review-meta">
        <span className={`tag ${!performance && (i.level === 'error' || i.level === 'fatal') ? 'red' : !performance && i.level === 'warning' ? 'amber' : ''}`}>{performance ? 'Performance' : i.level}</span>
        <span className="tag">
          {i.status === 'ignored' ? 'archived' : i.status}
          {i.substatus ? ` · ${i.substatus}` : ''}
        </span>
        <EnvCounts issue={i} />
        <a className="link" href={i.permalink} target="_blank" rel="noopener noreferrer">
          Open in Sentry ↗
        </a>
      </div>
      {!performance && i.culprit ? <p className="small muted">{i.culprit}</p> : null}
      <p className="small muted">Observed · Sentry, read {relativeTime(Date.parse(d.readAt))}</p>

      <HowOften issue={i} />

      <section className="review-section">
        <h2>Latest event</h2>
        {!e ? (
          <p className="small muted">Sentry returned no event.</p>
        ) : (
          <>
            <p className="small muted">
              {relativeTime(Date.parse(e.at))}
              {e.environment ? ` · ${e.environment}` : ''}
              {e.release ? (
                <>
                  {' · release '}
                  <Commit sha={e.release} repo={d.repoUrl} />
                </>
              ) : null}
              {e.transaction ? ` · ${e.transaction}` : ''}
            </p>
            {e.request ? (
              <p className="small">
                <code>
                  {e.request.method} {e.request.url}
                </code>
              </p>
            ) : null}
            {e.exception ? (
              <pre className="monitor-exception">
                <b>{e.exception.type}</b>: {e.exception.value}
              </pre>
            ) : null}
            {e.evidence.length ? (
              <dl className="monitor-evidence">
                {e.evidence.map((x, n) => (
                  <div key={n}>
                    <dt>{x.name}</dt>
                    <dd>
                      <code>{x.value}</code>
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {inApp.length ? (
              <ol className="monitor-frames">
                {inApp.map((f, n) => (
                  <li key={n}>
                    <code>
                      {f.file}
                      {f.line ? `:${f.line}` : ''}
                    </code>{' '}
                    {f.fn ? <span className="small muted">{f.fn}</span> : null}
                  </li>
                ))}
              </ol>
            ) : e.exception ? (
              <p className="small muted">No frame is marked as your code (in-app); Sentry places it in {i.culprit ?? 'a library'}.</p>
            ) : null}
            {others.length ? (
              <details className="monitor-others">
                <summary className="small">{others.length} frames outside your code</summary>
                <ol className="monitor-frames">
                  {others.map((f, n) => (
                    <li key={n}>
                      <code>
                        {f.file}
                        {f.line ? `:${f.line}` : ''}
                      </code>{' '}
                      {f.fn ? <span className="small muted">{f.fn}</span> : null}
                    </li>
                  ))}
                </ol>
              </details>
            ) : null}
          </>
        )}
      </section>

      <section className="review-section">
        <h2>
          What shipped where it first appeared <span className="tag-hyp small">Inferred from releases and git</span>
        </h2>
        <p className="small muted">The changes in the release where Sentry first saw it in each environment. A candidate, not a cause: a change can also surface something older.</p>
        {d.chains.length ? d.chains.map((c) => <Chain key={c.env} c={c} repo={d.repoUrl} />) : <p className="small muted">Sentry named no environment Monitor reads.</p>}
      </section>
    </>
  );
}

/** Events per day over the last 14 days in each environment, as Sentry counted them, with the totals. */
function HowOften({ issue }: { issue: SentryIssueDetail['issue'] }) {
  const envs = MONITOR_ENVS.filter((e) => issue.envs[e]);
  if (!envs.length) return null;
  return (
    <section className="review-section">
      <h2>How often</h2>
      {envs.map((e) => {
        const n = issue.envs[e]!;
        const trend = n.trend ?? [];
        const max = Math.max(1, ...trend.map((t) => t.count));
        const fortnight = trend.reduce((a, t) => a + t.count, 0);
        const today = trend.at(-1)?.count ?? 0;
        return (
          <div key={e} className="monitor-often">
            <span className="monitor-often-env">{ENV_LABEL[e]}</span>
            {trend.length ? (
              <span className="monitor-bars" role="img" aria-label={`${ENV_LABEL[e]}: events per day over 14 days`}>
                {trend.map((t) => (
                  <i key={t.at} style={{ height: `${Math.max(t.count ? 12 : 4, (t.count / max) * 100)}%` }} className={t.count ? '' : 'none'} title={`${new Date(t.at).toLocaleDateString()}: ${t.count.toLocaleString()} event${t.count === 1 ? '' : 's'}`} />
                ))}
              </span>
            ) : null}
            <span className="small">
              {trend.length ? (
                <>
                  <b>{today.toLocaleString()}</b> today · <b>{fortnight.toLocaleString()}</b> in 14 days ·{' '}
                </>
              ) : null}
              <b>{n.count.toLocaleString()}</b> in 90 days · first {relativeTime(Date.parse(n.firstSeen)).toLowerCase()}, last {relativeTime(Date.parse(n.lastSeen)).toLowerCase()}
            </span>
          </div>
        );
      })}
    </section>
  );
}

function Commit({ sha, repo }: { sha: string; repo?: string }) {
  const short = /^[0-9a-f]{40}$/.test(sha) ? sha.slice(0, 8) : sha;
  return repo && /^[0-9a-f]{40}$/.test(sha) ? (
    <a href={`${repo}/commit/${sha}`} target="_blank" rel="noopener noreferrer">
      <code>{short}</code>
    </a>
  ) : (
    <code>{short}</code>
  );
}

function Chain({ c, repo }: { c: ReleaseChain; repo?: string }) {
  const items = useStore((s) => s.work.items);
  return (
    <div className="monitor-chain">
      <h3>
        {ENV_LABEL[c.env]}
        <span className="small muted">
          {' '}
          · first seen in {c.firstRelease ? <Commit sha={c.firstRelease} repo={repo} /> : 'an unknown release'}
          {c.previousRelease ? (
            <>
              {', after '}
              <Commit sha={c.previousRelease} repo={repo} />
            </>
          ) : null}
        </span>
      </h3>
      {c.state !== 'linked' ? <p className="small muted">{STATE_TEXT[c.state]}</p> : !c.shipped.length ? <p className="small muted">git shows no change between the two releases.</p> : null}
      {c.shipped.length ? (
        <ul className="monitor-shipped">
          {c.shipped.map((x) => {
            const item = items.find((i) => i.id === x.workItemId);
            return (
              <li key={x.sha}>
                {x.pr ? (
                  repo ? (
                    <a href={`${repo}/pull/${x.pr}`} target="_blank" rel="noopener noreferrer">
                      #{x.pr}
                    </a>
                  ) : (
                    <span>#{x.pr}</span>
                  )
                ) : (
                  <Commit sha={x.sha} repo={repo} />
                )}{' '}
                <span>{x.subject}</span>
                {x.ticket ? (
                  <button className="index-chip" onClick={() => openTicket(x.ticket!.identifier)} title={x.ticket.from === 'branch' ? 'Read from the branch name' : 'The ticket of Vactory’s work'}>
                    {x.ticket.identifier}
                  </button>
                ) : null}
                {item ? (
                  <button className="index-chip blue" onClick={() => (item.pr?.url ? openInPrs(item.id) : openWork(item))}>
                    Vactory work
                  </button>
                ) : null}
                {x.touchesStack ? <span className="index-chip amber">changed a file in the stack trace</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {c.fix ? (
        <p className={`small ${c.fix.state === 'still-happening' ? 'ov-red' : c.fix.state === 'quiet' ? 'ov-green' : ''}`}>
          The linked fix ({c.fix.mergeCommit.slice(0, 8)}):{' '}
          {c.fix.state === 'still-happening' ? 'the issue still has events on a release that contains it.' : c.fix.state === 'quiet' ? 'shipped here, and the issue has had no event on a release that contains it.' : 'not in a release here yet.'}
        </p>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ the side panel

function LinkLine({ l, issueId }: { l: MonitorLink; issueId: string }) {
  const items = useStore((s) => s.work.items);
  const item = l.workItemId ? items.find((i) => i.id === l.workItemId) : undefined;
  const label = l.kind === 'ticket' ? l.ticket!.identifier : l.kind === 'work' ? `Work: ${item?.title || 'untitled'}` : 'Observation in Improve';
  const open = () => (l.kind === 'ticket' ? openTicket(l.ticket!.identifier) : l.kind === 'work' && item ? (item.pr?.url ? openInPrs(item.id) : openWork(item)) : l.observationId ? goToObservation(l.observationId) : undefined);
  return (
    <li className="monitor-link">
      <button className="link-button" onClick={open}>
        {label}
      </button>
      <span className="small muted">{relativeTime(Date.parse(l.at))}</span>
      <span className="spacer" />
      <button className="icon-button" title="Remove this link (only in Vactory)" aria-label="Remove link" onClick={() => void unlink(issueId, l.id).catch((e: Error) => toast(e.message, 'error'))}>
        <Trash2 size={12} />
      </button>
    </li>
  );
}

function IssuePanel({ d }: { d: SentryIssueDetail }) {
  const items = useStore((s) => s.work.items);
  const [ticket, setTicket] = useState('');
  const [addToTicket, setAddToTicket] = useState(false);
  const [workId, setWorkId] = useState('');
  const [notes, setNotes] = useState('');
  const [inFolder, setInFolder] = useState(false);
  const [learnNotes, setLearnNotes] = useState('');
  const shippedWork = [...new Set(d.chains.flatMap((c) => c.shipped.map((x) => x.workItemId).filter((x): x is string => !!x)))];
  const [confirmWork, setConfirmWork] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const id = d.issue.id;
  const linkedTicket = d.links.find((l) => l.kind === 'ticket');

  async function act(kind: string, fn: () => Promise<unknown>) {
    setBusy(kind);
    try {
      await fn();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }
  const spin = (kind: string, icon: ReactNode = null) => (busy === kind ? <LoaderCircle size={11} className="spin" /> : icon);
  const linkable = (i: WorkItemListed) => i.phase !== 'done' || i.pr?.url;

  return (
    <aside className="inspector" aria-label="The issue">
      <div className="panel">
        <section className="card">
          <h3>Track it</h3>
          <p className="small muted card-lead">{linkedTicket ? `Tracked in ${linkedTicket.ticket!.identifier}.` : 'A ticket in Linear about this issue, filled in from it for you to edit. Nothing starts.'}</p>
          <div className="flex comment-actions">
            <button className="primary tiny" disabled={!!busy} onClick={() => void act('ticket-draft', () => ticketFromIssue(id))} title="The New ticket form, filled in from this issue: you edit it before anything reaches Linear">
              {spin('ticket-draft', <SquarePen size={11} />)} Create ticket
            </button>
          </div>
          <div className="inline-row">
            <input className="field" value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="Or link a ticket, e.g. ENG-123" aria-label="Ticket to link" onKeyDown={(e) => e.key === 'Enter' && ticket.trim() && void act('ticket', () => linkIssue(id, { kind: 'ticket', ticket: ticket.trim(), addToTicket }).then(() => setTicket('')))} />
            <button className="secondary bordered tiny" disabled={!ticket.trim() || !!busy} onClick={() => void act('ticket', () => linkIssue(id, { kind: 'ticket', ticket: ticket.trim(), addToTicket }).then(() => setTicket('')))}>
              {spin('ticket')} Link
            </button>
          </div>
          {ticket.trim() ? (
            <label className="check-line small">
              <input type="checkbox" checked={addToTicket} onChange={(e) => setAddToTicket(e.target.checked)} /> Also add the Sentry link to the ticket in Linear
            </label>
          ) : null}
        </section>

        <section className="card">
          <h3>Fix it</h3>
          <p className="small muted card-lead">{linkedTicket ? `Work on ${linkedTicket.ticket!.identifier}, with this issue quoted.` : 'Work of its own, with this issue quoted. Link a ticket to work on that instead.'}</p>
          <textarea className="field" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes for Claude (optional)" aria-label="Notes for Claude" />
          <label className="check-line">
            <input type="checkbox" checked={inFolder} onChange={(e) => setInFolder(e.target.checked)} /> Work in the project’s folder instead
          </label>
          <div className="flex comment-actions">
            <span className="spacer" />
            <button className="primary tiny" disabled={!!busy} onClick={() => void act('start', () => startWorkOnIssue(id, { notes, checkout: inFolder ? 'main' : 'worktree' }))}>
              {spin('start')} Start work
            </button>
          </div>
        </section>

        <section className="card">
          <h3>Learn</h3>
          <p className="small muted card-lead">An observation in Improve, investigated in Plan mode: where this should have been caught, and the smallest change that would catch it.</p>
          <textarea className="field" rows={3} value={learnNotes} onChange={(e) => setLearnNotes(e.target.value)} placeholder="What do you want to understand? (optional)" aria-label="Notes for the investigation" />
          {shippedWork.length ? (
            <select className="field-select" value={confirmWork} onChange={(e) => setConfirmWork(e.target.value)} aria-label="Work to investigate with it">
              <option value="">Not linked to work</option>
              {shippedWork.map((w) => (
                <option key={w} value={w}>
                  With {items.find((i) => i.id === w)?.title || 'Vactory work'} (inferred)
                </option>
              ))}
            </select>
          ) : null}
          <div className="flex comment-actions">
            <span className="spacer" />
            <button className="secondary bordered tiny" disabled={!!busy} onClick={() => void act('learn', () => learnFromIssues([id], learnNotes, confirmWork || undefined))}>
              {spin('learn', <Flag size={11} />)} Learn from this
            </button>
          </div>
        </section>

        <section className="card">
          <h3>Linked</h3>
          {d.links.length ? (
            <ul className="monitor-links">
              {d.links.map((l) => (
                <LinkLine key={l.id} l={l} issueId={id} />
              ))}
            </ul>
          ) : (
            <p className="small muted card-lead">Nothing yet.</p>
          )}
          <div className="inline-row">
            <select className="field-select" value={workId} onChange={(e) => setWorkId(e.target.value)} aria-label="Work to link">
              <option value="">Work…</option>
              {items.filter(linkable).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.ticket ? `${i.ticket.identifier} · ` : ''}
                  {i.title || 'Untitled work'}
                  {i.pr?.number ? ` (#${i.pr.number})` : ''}
                </option>
              ))}
            </select>
            <button className="secondary bordered tiny" disabled={!workId || !!busy} onClick={() => void act('work-link', () => linkIssue(id, { kind: 'work', workItemId: workId }).then(() => setWorkId('')))}>
              {spin('work-link')} Link
            </button>
          </div>
          <p className="small muted card-note">Links are kept in Vactory, as ids. Vactory writes nothing to Sentry.</p>
        </section>
      </div>
    </aside>
  );
}
