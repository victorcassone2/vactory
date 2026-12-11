/**
 * One issue in Monitor: what Sentry says (Observed), its latest event (S-D12's fields only), and per
 * environment what shipped in the release where it first appeared (Inferred from releases and git, S3).
 * From here: link it to a ticket or work, create a ticket, start work, or learn from it (Improve).
 */
import { LoaderCircle, RefreshCw, SquarePen, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ENV_LABEL, issueKind, releaseDoubts, SHOWN_ENVS, splitTitle, type MonitorLink, type ReleaseChain, type SentryIssueDetail } from '../../../shared/monitor';
import type { WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { learnFromIssues, linkIssue, loadIssue, startWorkOnIssue, ticketFromIssue, unlink } from '../../lib/monitor';
import { goToObservation, loadWork, monitorHref, openInPrs, openTicket, openWork, toast, useStore } from '../../lib/store';
import { DetailBar } from '../IndexPage';
import { MenuButton, Sheet } from '../Sheet';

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
  const { name, message } = performance ? { name: `${issueKind(i)}${i.culprit ? ` in ${i.culprit}` : ''}`, message: '' } : splitTitle(i.title);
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
      <h1 className="ticket-title">{name}</h1>
      {message ? <IssueMessage text={message} /> : null}
      <div className="review-meta issue-meta">
        {i.level === 'fatal' || i.level === 'warning' ? <span className={`pill ${i.level === 'fatal' ? 'red' : 'amber'}`}>{i.level === 'fatal' ? 'Fatal' : 'Warning'}</span> : null}
        <span className="small">
          {performance ? 'Performance' : i.level === 'error' ? 'Error' : ''}
          {performance || i.level === 'error' ? ' · ' : ''}
          {i.status === 'ignored' ? 'Archived' : i.status === 'resolved' ? 'Resolved' : 'Unresolved'}
          {i.substatus ? `, ${i.substatus}` : ''}
        </span>
        {!performance && i.culprit ? <code className="small">{i.culprit}</code> : null}
      </div>
      <IssueActions d={d} />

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

      <FirstAppeared d={d} hasAppFrames={!performance && e?.exception ? inApp.length > 0 : null} />
    </>
  );
}

/**
 * What shipped where it first appeared (Inferred from releases and git), led by whether that is worth reading
 * (V9): when the timing or the stack trace says the release did not bring its cause, the section says why and
 * folds the list; otherwise changes that touched its stack trace come first.
 */
function FirstAppeared({ d, hasAppFrames }: { d: SentryIssueDetail; hasAppFrames: boolean | null }) {
  const doubts = releaseDoubts(d.issue, d.chains, hasAppFrames);
  const [shown, setShown] = useState(false);
  const count = d.chains.reduce((n, c) => n + c.shipped.length, 0);
  const chains = [...d.chains].sort((a, b) => SHOWN_ENVS.indexOf(a.env) - SHOWN_ENVS.indexOf(b.env));
  return (
    <section className="review-section">
      <h2>
        What shipped where it first appeared <span className="tag-hyp small">Inferred from releases and git</span>
      </h2>
      {doubts.length ? (
        <div className="banner-line first-appeared-doubt" role="note">
          <span>
            <b>Probably not where its cause shipped.</b> {doubts.join(' ')}
          </span>
        </div>
      ) : (
        <p className="small muted">The changes in the release where Sentry first saw it in each environment. A candidate, not a cause: a change can also bring an older problem to the surface.</p>
      )}
      {!d.chains.length ? (
        <p className="small muted">Sentry named no environment Monitor reads.</p>
      ) : doubts.length && !shown ? (
        <button className="link" onClick={() => setShown(true)}>
          Show what shipped anyway{count ? ` (${count})` : ''}
        </button>
      ) : (
        chains.map((c) => <Chain key={c.env} c={c} repo={d.repoUrl} />)
      )}
    </section>
  );
}

/** Events per day over the last 14 days in each environment, as Sentry counted them, with the totals. */
function HowOften({ issue }: { issue: SentryIssueDetail['issue'] }) {
  const envs = SHOWN_ENVS.filter((e) => issue.envs[e]);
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
          {[...c.shipped].sort((a, b) => Number(b.touchesStack) - Number(a.touchesStack)).map((x) => {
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

/** A long message: two lines, then the rest on asking. */
function IssueMessage({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > 180;
  return (
    <p className={`issue-message ${all || !long ? 'open' : ''}`}>
      <code>{text}</code>
      {long ? (
        <button className="link" onClick={() => setAll(!all)}>
          {all ? 'Less' : 'Full message'}
        </button>
      ) : null}
    </p>
  );
}

type IssueSheet = 'fix' | 'ticket' | 'work' | 'learn' | null;

/**
 * What to do about the issue, in the header (design-pass.md): Fix it… (work of its own, the obvious step), or,
 * once it has work, opening that work; Create ticket; and the rest in More: link a ticket or work, learn from it.
 */
function IssueActions({ d }: { d: SentryIssueDetail }) {
  const items = useStore((s) => s.work.items);
  const [sheet, setSheet] = useState<IssueSheet>(null);
  const [busy, setBusy] = useState(false);
  const id = d.issue.id;
  const work = d.links.map((l) => (l.kind === 'work' && l.workItemId ? items.find((i) => i.id === l.workItemId) : undefined)).find((i) => i && i.phase !== 'done');
  const openWorkItem = (item: WorkItemListed) => (item.pr?.url ? openInPrs(item.id) : openWork(item));
  return (
    <div className="issue-actions">
      {work ? (
        <button className="primary tiny" onClick={() => openWorkItem(work)}>
          Open its work
        </button>
      ) : (
        <button className="primary tiny" onClick={() => setSheet('fix')}>
          Fix it…
        </button>
      )}
      <button
        className="secondary bordered tiny"
        disabled={busy}
        onClick={() => (setBusy(true), void ticketFromIssue(id).catch((e: Error) => toast(e.message, 'error')).finally(() => setBusy(false)))}
        title="The New ticket form, filled in from this issue: you edit it before anything reaches Linear"
      >
        {busy ? <LoaderCircle size={11} className="spin" /> : <SquarePen size={11} />} Create ticket
      </button>
      <MenuButton
        label="More"
        align="left"
        items={[
          ...(work ? [{ label: 'Fix it in new work…', run: () => setSheet('fix') }] : []),
          { label: 'Link a ticket…', hint: 'This issue is about a ticket you already have', run: () => setSheet('ticket') },
          { label: 'Link to work…', hint: 'Work in Vactory that deals with it', run: () => setSheet('work') },
          { label: 'Learn from this…', hint: 'Where it should have been caught, investigated in Plan mode', run: () => setSheet('learn'), separated: true },
        ]}
      />
      <span className="spacer" />
      <a className="link" href={d.issue.permalink} target="_blank" rel="noopener noreferrer">
        Open in Sentry ↗
      </a>
      {sheet === 'fix' ? <FixSheet d={d} onClose={() => setSheet(null)} /> : null}
      {sheet === 'ticket' ? <LinkTicketSheet id={id} onClose={() => setSheet(null)} /> : null}
      {sheet === 'work' ? <LinkWorkSheet id={id} onClose={() => setSheet(null)} /> : null}
      {sheet === 'learn' ? <LearnSheet d={d} onClose={() => setSheet(null)} /> : null}
    </div>
  );
}

/** A sheet's two buttons, and what happens while the second works. */
function useSheetAction(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onClose();
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(false);
    }
  };
  const actions = (label: string, go: () => void, disabled = false) => (
    <>
      <button className="secondary" onClick={onClose}>
        Cancel
      </button>
      <button className="primary" disabled={busy || disabled} onClick={go}>
        {busy ? <LoaderCircle size={12} className="spin" /> : null} {label}
      </button>
    </>
  );
  return { run, actions };
}

function FixSheet({ d, onClose }: { d: SentryIssueDetail; onClose: () => void }) {
  const [notes, setNotes] = useState('');
  const [inFolder, setInFolder] = useState(false);
  const { run, actions } = useSheetAction(onClose);
  const linkedTicket = d.links.find((l) => l.kind === 'ticket');
  return (
    <Sheet title="Fix it" subtitle={linkedTicket ? `Work on ${linkedTicket.ticket!.identifier}, with this issue quoted.` : 'Work of its own, with this issue quoted. To work on a ticket instead, link it first (More › Link a ticket).'} onClose={onClose} actions={actions('Start work', () => void run(() => startWorkOnIssue(d.issue.id, { notes, checkout: inFolder ? 'main' : 'worktree' })))}>
      <textarea className="field" rows={4} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes for Claude (optional)" aria-label="Notes for Claude" />
      <fieldset className="send-to">
        <legend className="field-label">Where</legend>
        <label className="check-line">
          <input type="radio" name="fix-where" checked={!inFolder} onChange={() => setInFolder(false)} /> A new worktree
        </label>
        <label className="check-line">
          <input type="radio" name="fix-where" checked={inFolder} onChange={() => setInFolder(true)} /> The project’s folder
        </label>
      </fieldset>
    </Sheet>
  );
}

function LinkTicketSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [ticket, setTicket] = useState('');
  const [addToTicket, setAddToTicket] = useState(false);
  const { run, actions } = useSheetAction(onClose);
  const go = () => ticket.trim() && void run(() => linkIssue(id, { kind: 'ticket', ticket: ticket.trim(), addToTicket }));
  return (
    <Sheet title="Link a ticket" subtitle="Kept in Vactory, as the ticket's key. Vactory writes nothing to Sentry." onClose={onClose} actions={actions('Link', go, !ticket.trim())}>
      <input className="field" autoFocus value={ticket} onChange={(e) => setTicket(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} placeholder="The ticket, e.g. ENG-123" aria-label="Ticket to link" />
      <label className="check-line">
        <input type="checkbox" checked={addToTicket} onChange={(e) => setAddToTicket(e.target.checked)} /> Also add the Sentry link to the ticket in Linear
      </label>
    </Sheet>
  );
}

function LinkWorkSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const items = useStore((s) => s.work.items);
  const [workId, setWorkId] = useState('');
  const { run, actions } = useSheetAction(onClose);
  const linkable = (i: WorkItemListed) => i.phase !== 'done' || i.pr?.url;
  return (
    <Sheet title="Link to work" subtitle="Kept in Vactory, as ids. Vactory writes nothing to Sentry." onClose={onClose} actions={actions('Link', () => void run(() => linkIssue(id, { kind: 'work', workItemId: workId })), !workId)}>
      <select className="field-select full" autoFocus value={workId} onChange={(e) => setWorkId(e.target.value)} aria-label="Work to link">
        <option value="">Choose work…</option>
        {items.filter(linkable).map((i) => (
          <option key={i.id} value={i.id}>
            {i.ticket ? `${i.ticket.identifier} · ` : ''}
            {i.title || 'Untitled work'}
            {i.pr?.number ? ` (#${i.pr.number})` : ''}
          </option>
        ))}
      </select>
    </Sheet>
  );
}

function LearnSheet({ d, onClose }: { d: SentryIssueDetail; onClose: () => void }) {
  const items = useStore((s) => s.work.items);
  const [notes, setNotes] = useState('');
  const shippedWork = [...new Set(d.chains.flatMap((c) => c.shipped.map((x) => x.workItemId).filter((x): x is string => !!x)))];
  const [confirmWork, setConfirmWork] = useState('');
  const { run, actions } = useSheetAction(onClose);
  return (
    <Sheet title="Learn from this" subtitle="An observation in Improve, investigated in Plan mode: where this should have been caught, and the smallest change that would catch it." onClose={onClose} actions={actions('Learn', () => void run(() => learnFromIssues([d.issue.id], notes, confirmWork || undefined)))}>
      <textarea className="field" rows={4} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What do you want to understand? (optional)" aria-label="Notes for the investigation" />
      {shippedWork.length ? (
        <select className="field-select full" value={confirmWork} onChange={(e) => setConfirmWork(e.target.value)} aria-label="Work to investigate with it">
          <option value="">Not linked to work</option>
          {shippedWork.map((w) => (
            <option key={w} value={w}>
              With {items.find((i) => i.id === w)?.title || 'Vactory work'} (inferred)
            </option>
          ))}
        </select>
      ) : null}
    </Sheet>
  );
}

/** The rail: what the issue is linked to in Vactory, and its facts as Sentry gave them. */
function IssuePanel({ d }: { d: SentryIssueDetail }) {
  const i = d.issue;
  const id = i.id;
  return (
    <aside className="inspector" aria-label="About the issue">
      <div className="panel">
        <section className="card">
          <h3>Linked</h3>
          {d.links.length ? (
            <ul className="monitor-links">
              {d.links.map((l) => (
                <LinkLine key={l.id} l={l} issueId={id} />
              ))}
            </ul>
          ) : (
            <p className="small muted card-lead">Nothing yet. Fix it and Create ticket link it for you.</p>
          )}
        </section>
        <section className="card">
          <h3>Details</h3>
          <dl className="kv">
            <div>
              <dt>Level</dt>
              <dd>{i.category !== 'error' ? 'Performance' : i.level}</dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd>
                {i.status === 'ignored' ? 'archived' : i.status}
                {i.substatus ? `, ${i.substatus}` : ''}
              </dd>
            </div>
            {SHOWN_ENVS.filter((e) => i.envs[e]).map((e) => (
              <div key={e}>
                <dt>{ENV_LABEL[e]}</dt>
                <dd>{i.envs[e]!.count.toLocaleString()} in 90 days</dd>
              </div>
            ))}
            <div>
              <dt>Project</dt>
              <dd>{i.project}</dd>
            </div>
          </dl>
          <p className="small muted card-note">Observed · Sentry, read {relativeTime(Date.parse(d.readAt)).toLowerCase()}</p>
        </section>
      </div>
    </aside>
  );
}
