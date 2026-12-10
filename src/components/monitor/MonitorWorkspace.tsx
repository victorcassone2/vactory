/**
 * Monitor (docs/plans/monitor.md): what staging and production report. Sentry is the first source. Its
 * index has a tab per kind of issue (Errors, Performance), filters, and Factory health: how the factory's
 * own work did once it shipped. An issue opens on its own page (MonitorIssue). What Sentry returned is
 * Observed and kept only in the page; what releases and git suggest is Inferred.
 */
import { LoaderCircle, RefreshCw, Settings } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ENV_LABEL, ERROR_LEVELS, issueKind, MONITOR_ENVS, MONITOR_PERIODS, MONITOR_SORTS, MONITOR_STATUSES, MONITOR_TABS, MONITOR_VIEWS, type MonitorEnv, type MonitorHealth, type MonitorLink, type SentryIssue, type SentryLevel } from '../../../shared/monitor';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { isFresh, learnFromIssues, loadHealth, loadIssues, loadMonitor, markMonitorSeen, setFilters, showMonitorTab } from '../../lib/monitor';
import { monitorHref, openInPrs, toast, useStore } from '../../lib/store';
import { IndexGroup, IndexLoading, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { MonitorIssue } from './MonitorIssue';
import { MonitorSetup } from './MonitorSetup';

export function MonitorWorkspace() {
  useClock();
  const settings = useStore((s) => s.monitor.settings);
  const selected = useStore((s) => s.monitor.selected);
  const [editing, setEditing] = useState(false);
  // What was new when Monitor opened stays marked for this visit; opening it is looking (S-D5).
  const [seenBefore, setSeenBefore] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (settings === undefined) void loadMonitor();
  }, [settings]);
  useEffect(() => {
    if (settings && seenBefore === undefined) void markMonitorSeen().then(setSeenBefore);
  }, [settings, seenBefore]);

  if (settings === undefined) return <IndexOpening />;
  if (!settings || editing) return <MonitorSetup current={settings} onDone={() => setEditing(false)} />;
  if (selected)
    return (
      <div className="layout page" style={{ '--inspector-width': '340px' } as CSSProperties}>
        <MonitorIssue key={selected} id={selected} />
      </div>
    );
  return <MonitorIndex seenBefore={seenBefore ?? null} onSettings={() => setEditing(true)} />;
}

// ------------------------------------------------------------------ the index

const COLUMNS = { pick: '', level: 'Level', title: 'Issue', envs: 'Where', events: 'Events', links: 'Linked', time: 'Last seen', first: 'First seen' };
const PERF_COLUMNS = { ...COLUMNS, level: 'Kind' };

const lastSeen = (i: SentryIssue) => Math.max(...Object.values(i.envs).map((e) => Date.parse(e.lastSeen) || 0));
const firstSeen = (i: SentryIssue) => Math.min(...Object.values(i.envs).map((e) => Date.parse(e.firstSeen) || Infinity));

function MonitorIndex({ seenBefore, onSettings }: { seenBefore: string | null; onSettings: () => void }) {
  const tab = useStore((s) => s.monitor.tab);
  return tab === 'health' ? <HealthPage onSettings={onSettings} /> : <IssueList tab={tab} seenBefore={seenBefore} onSettings={onSettings} />;
}

/** Settings and Refresh, at the top right of each of Monitor's tabs. */
function Actions({ refresh, onSettings }: { refresh: () => Promise<unknown>; onSettings: () => void }) {
  const [refreshing, setRefreshing] = useState(false);
  return (
    <>
      <button
        className="icon-button"
        disabled={refreshing}
        title="Read Sentry again"
        aria-label="Refresh"
        onClick={() => {
          setRefreshing(true);
          void refresh().finally(() => setRefreshing(false));
        }}
      >
        <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
      </button>
      <button className="icon-button" title="Where Monitor reads Sentry" aria-label="Monitor settings" onClick={onSettings}>
        <Settings size={14} />
      </button>
    </>
  );
}

/** Factory health, a tab of its own: worked out only when it is opened, for the period chosen here (S-D11). */
function HealthPage({ onSettings }: { onSettings: () => void }) {
  const period = useStore((s) => s.monitor.filters.period);
  useEffect(() => {
    void loadHealth();
  }, [period]);
  return (
    <IndexPage
      list="monitor"
      lead={MONITOR_VIEWS.find((v) => v.id === 'health')!.lead}
      filters={
        <>
          <MonitorTabs />
          <select className="mini-select" value={period} aria-label="Period" onChange={(e) => setFilters({ period: e.target.value as typeof period })}>
            {MONITOR_PERIODS.map((p) => (
              <option key={p} value={p}>
                Last {p.replace('h', ' hours').replace('d', ' days')}
              </option>
            ))}
          </select>
        </>
      }
      actions={<Actions refresh={() => loadHealth(true)} onSettings={onSettings} />}
    >
      <Health />
    </IndexPage>
  );
}

function IssueList({ tab, seenBefore, onSettings }: { tab: 'errors' | 'performance'; seenBefore: string | null; onSettings: () => void }) {
  const list = useStore((s) => s.monitor.list);
  const loading = useStore((s) => s.monitor.loading);
  const error = useStore((s) => s.monitor.listError);
  const links = useStore((s) => s.monitor.links);
  const [onlyNew, setOnlyNew] = useState(false);
  const [onlyLinked, setOnlyLinked] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);

  useEffect(() => {
    void loadIssues();
    setChosen([]);
  }, [tab]);

  const linked = new Set(links.map((l) => l.ref));
  const rows = (list?.issues ?? []).filter((i) => (!onlyNew || isFresh(i, seenBefore)) && (!onlyLinked || linked.has(i.id)));
  const lead = MONITOR_TABS.find((t) => t.id === tab)!.lead;

  return (
    <IndexPage
      list="monitor"
      table={tab === 'performance' ? 'monitor performance' : 'monitor'}
      lead={`${lead}, in staging and production`}
      filters={
        <>
          <MonitorTabs />
          <FilterBar onlyNew={onlyNew} setOnlyNew={setOnlyNew} onlyLinked={onlyLinked} setOnlyLinked={setOnlyLinked} />
        </>
      }
      actions={<Actions refresh={() => loadIssues(true)} onSettings={onSettings} />}
    >
      {chosen.length ? <LearnBar chosen={chosen} clear={() => setChosen([])} /> : null}
      {error ? <p className="form-error index-note">{error}</p> : null}
      {!list && loading ? (
        <IndexLoading />
      ) : rows.length ? (
        <IndexGroup name={tab === 'errors' ? 'Errors' : 'Performance'} columns={tab === 'performance' ? PERF_COLUMNS : COLUMNS}>
          {rows.map((i) => (
            <IssueRow key={i.id} issue={i} fresh={isFresh(i, seenBefore)} links={links.filter((l) => l.ref === i.id)} chosen={chosen.includes(i.id)} toggle={() => setChosen((c) => (c.includes(i.id) ? c.filter((x) => x !== i.id) : [...c, i.id]))} />
          ))}
        </IndexGroup>
      ) : list ? (
        <p className="index-note">{tab === 'errors' ? 'No errors' : 'No performance issues'} for these filters in the environments Monitor reads.</p>
      ) : null}
      {list ? (
        <p className="index-note">
          Observed · Sentry, read {relativeTime(Date.parse(list.readAt))}.{' '}
          {list.truncated ? 'Sentry has more than the first 100 in an environment. ' : ''}
          <a href={list.sentryUrl} target="_blank" rel="noopener noreferrer">
            Open this search in Sentry ↗
          </a>
        </p>
      ) : null}
    </IndexPage>
  );
}

function MonitorTabs() {
  const tab = useStore((s) => s.monitor.tab);
  return (
    <div className="mini-tabs" role="tablist" aria-label="What Monitor shows">
      {MONITOR_VIEWS.map((t) => (
        <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} title={t.lead} onClick={() => tab !== t.id && showMonitorTab(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

const LEVEL_LABEL: Record<SentryLevel, string> = { fatal: 'Fatal', error: 'Error', warning: 'Warning', info: 'Info', debug: 'Debug' };

function FilterBar({ onlyNew, setOnlyNew, onlyLinked, setOnlyLinked }: { onlyNew: boolean; setOnlyNew: (v: boolean) => void; onlyLinked: boolean; setOnlyLinked: (v: boolean) => void }) {
  const tab = useStore((s) => s.monitor.tab);
  const f = useStore((s) => s.monitor.filters);
  const settings = useStore((s) => s.monitor.settings);
  const [q, setQ] = useState(f.q);
  const toggleLevel = (l: SentryLevel) => setFilters({ levels: f.levels.includes(l) ? f.levels.filter((x) => x !== l) : [...f.levels, l] });
  return (
    <div className="monitor-filters">
      <select className="mini-select" value={f.env} aria-label="Environment" onChange={(e) => setFilters({ env: e.target.value as typeof f.env })}>
        <option value="both">Staging and production</option>
        {MONITOR_ENVS.filter((e) => settings?.environments[e].length).map((e) => (
          <option key={e} value={e}>
            {ENV_LABEL[e]}
          </option>
        ))}
      </select>
      {tab === 'errors' ? (
        <span className="monitor-levels" role="group" aria-label="Levels">
          {ERROR_LEVELS.map((l) => (
            <button key={l} className={`chip ${f.levels.includes(l) ? 'on' : ''}`} aria-pressed={f.levels.includes(l)} onClick={() => toggleLevel(l)}>
              {LEVEL_LABEL[l]}
            </button>
          ))}
        </span>
      ) : null}
      <select className="mini-select" value={f.status} aria-label="Status" onChange={(e) => setFilters({ status: e.target.value as typeof f.status })}>
        {MONITOR_STATUSES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <select className="mini-select" value={f.period} aria-label="Period" onChange={(e) => setFilters({ period: e.target.value as typeof f.period })}>
        {MONITOR_PERIODS.map((p) => (
          <option key={p} value={p}>
            Last {p.replace('h', ' hours').replace('d', ' days')}
          </option>
        ))}
      </select>
      <select className="mini-select" value={f.sort} aria-label="Sort" onChange={(e) => setFilters({ sort: e.target.value as typeof f.sort })}>
        {MONITOR_SORTS.map((s) => (
          <option key={s.id} value={s.id}>
            By {s.label.toLowerCase()}
          </option>
        ))}
      </select>
      <input
        className="mini-select monitor-search"
        value={q}
        placeholder="Sentry search, then Return"
        aria-label="Sentry search"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && setFilters({ q })}
        onBlur={() => q !== f.q && setFilters({ q })}
      />
      <label className="check-line">
        <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} /> New since I looked
      </label>
      <label className="check-line">
        <input type="checkbox" checked={onlyLinked} onChange={(e) => setOnlyLinked(e.target.checked)} /> Linked
      </label>
    </div>
  );
}

const LEVEL_TONE: Partial<Record<SentryLevel, string>> = { fatal: 'red', error: 'red', warning: 'amber' };

/** Where it was seen in the period, as Sentry counted it: Staging 5 · Production 2, or (`counts={false}`) the environments alone. */
export function EnvCounts({ issue, counts = true }: { issue: SentryIssue; counts?: boolean }) {
  return (
    <>
      {MONITOR_ENVS.filter((e) => issue.envs[e]).map((e) => (
        <span key={e} className={`index-chip env-${e}`} title={`${ENV_LABEL[e]}: ${issue.envs[e]!.count} events`}>
          {ENV_LABEL[e]}
          {counts ? ` ${issue.envs[e]!.count}` : ''}
        </span>
      ))}
    </>
  );
}

/** Each environment's count, on the line of its chip in Where. */
function EventCounts({ issue }: { issue: SentryIssue }) {
  return (
    <>
      {MONITOR_ENVS.filter((e) => issue.envs[e]).map((e) => (
        <span key={e} title={`${ENV_LABEL[e]}: ${issue.envs[e]!.count} events in the period`}>
          {issue.envs[e]!.count.toLocaleString()}
        </span>
      ))}
    </>
  );
}

/** Recorded links, by what they are: a ticket's key, Work, Learned. */
export function linkLabels(links: MonitorLink[]): string[] {
  const out = links.filter((l) => l.kind === 'ticket').map((l) => l.ticket!.identifier);
  if (links.some((l) => l.kind === 'work')) out.push('Work');
  if (links.some((l) => l.kind === 'observation')) out.push('Learned');
  return [...new Set(out)];
}

function IssueRow({ issue: i, fresh, links, chosen, toggle }: { issue: SentryIssue; fresh: boolean; links: MonitorLink[]; chosen: boolean; toggle: () => void }) {
  const to = useStore((s) => monitorHref(s, i.id));
  const performance = i.category !== 'error';
  return (
    <IndexRow list="monitor" id={i.id} to={to} title={i.title}>
      <span className="c-pick">
        <span
          role="checkbox"
          aria-checked={chosen}
          aria-label={`Choose ${i.shortId} to learn from`}
          tabIndex={0}
          className={`pick ${chosen ? 'on' : ''}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            toggle();
          }}
          onKeyDown={(e) => {
            if (e.key !== ' ' && e.key !== 'Enter') return;
            e.preventDefault();
            e.stopPropagation();
            toggle();
          }}
        />
      </span>
      <span className="c-level">
        <span className={`tag ${performance ? '' : (LEVEL_TONE[i.level] ?? '')}`}>{performance ? issueKind(i) : LEVEL_LABEL[i.level]}</span>
      </span>
      <span className="c-title">
        {fresh ? <i className="status-dot blue" role="img" aria-label={i.substatus === 'regressed' ? 'Regressed since you last looked' : 'New since you last looked'} /> : null}
        <b>{performance ? (i.culprit ?? i.title) : i.title}</b>
        <span className="small monitor-sub">
          {i.shortId}
          {!performance && i.culprit ? ` · ${i.culprit}` : ''}
          {i.substatus === 'regressed' ? ' · regressed' : i.substatus === 'new' ? ' · new' : ''}
        </span>
      </span>
      <span className="c-envs">
        <EnvCounts issue={i} counts={false} />
      </span>
      <span className="c-events">
        <EventCounts issue={i} />
      </span>
      <span className="c-links">{linkLabels(links).join(' · ')}</span>
      <span className="c-time">{relativeTime(lastSeen(i))}</span>
      <span className="c-first">{relativeTime(firstSeen(i))}</span>
    </IndexRow>
  );
}

function LearnBar({ chosen, clear }: { chosen: string[]; clear: () => void }) {
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  async function learn() {
    setBusy(true);
    try {
      await learnFromIssues(chosen, notes);
      clear();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="monitor-learn card">
      <b>
        {chosen.length} issue{chosen.length === 1 ? '' : 's'} chosen
      </b>
      <input className="field" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What do you want to understand? (optional)" aria-label="Notes for the investigation" />
      <button className="primary" disabled={busy} onClick={() => void learn()} title="An observation in Improve, investigated with Claude in Plan mode: where in the line this should have been caught">
        {busy ? <LoaderCircle size={13} className="spin" /> : null} Learn from these
      </button>
      <button className="link-button" onClick={clear}>
        Clear
      </button>
    </section>
  );
}

// ------------------------------------------------------------------ Factory health

/** A number that opens what it counts. */
function Count({ n, label, children, tone }: { n: number; label: string; children?: ReactNode; tone?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="health-count">
      <button className={`link-button ${tone ? `ov-${tone}` : ''}`} disabled={!n || !children} aria-expanded={open} onClick={() => setOpen(!open)}>
        <b>{n}</b> {label}
      </button>
      {open && children ? <span className="health-list">{children}</span> : null}
    </span>
  );
}

function IssueLinks({ ids }: { ids: string[] }) {
  const projectId = useStore((s) => s.projectId);
  const names = useStore((s) => s.monitor.health?.names);
  return (
    <>
      {ids.map((id) => (
        <a key={id} className="index-chip" href={`#work/${projectId}/monitor/sentry/${encodeURIComponent(id)}`} title={names?.[id]?.title}>
          {names?.[id]?.shortId ?? `#${id}`}
        </a>
      ))}
    </>
  );
}

function WorkLinks({ list }: { list: { workItemId: string; pr: number; issues?: string[] }[] }) {
  return (
    <>
      {list.map((w) => (
        <span key={w.workItemId} className="health-work">
          <button className="link-button" onClick={() => openInPrs(w.workItemId)}>
            #{w.pr}
          </button>
          {w.issues ? (
            <>
              {' → '}
              <IssueLinks ids={w.issues} />
            </>
          ) : null}
        </span>
      ))}
    </>
  );
}

function Health() {
  const health = useStore((s) => s.monitor.health);
  const error = useStore((s) => s.monitor.healthError);
  const period = useStore((s) => s.monitor.filters.period);
  if (error) return <p className="form-error index-note">Factory health: {error}</p>;
  if (!health || health.period !== period)
    return (
      <p className="small index-note">
        <LoaderCircle size={12} className="spin" /> Reading Sentry, then tracing each new issue to the release it first appeared in…
      </p>
    );
  const envs = MONITOR_ENVS.filter((e) => health.envs[e]);
  return (
    <section className="monitor-health" aria-label="Factory health">
      {envs.map((e) => (
        <EnvHealth key={e} env={e} h={health.envs[e]!} />
      ))}
      {health.fixes.length ? (
        <div className="health-env">
          <h3>Fixes</h3>
          <p className="small muted">Inferred from releases and git: whether the issue still has events on a release that contains the fix.</p>
          <div className="health-row">
            {(['still-happening', 'quiet', 'not-deployed'] as const).map((state) => {
              const ids = [...new Set(health.fixes.filter((f) => f.state === state).map((f) => f.ref))];
              return (
                <Count key={state} n={ids.length} label={state === 'still-happening' ? 'still happening after the fix' : state === 'quiet' ? 'quiet since the fix' : 'fix not deployed yet'} tone={state === 'still-happening' ? 'red' : state === 'quiet' ? 'green' : undefined}>
                  <IssueLinks ids={ids} />
                </Count>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function EnvHealth({ env, h }: { env: MonitorEnv; h: MonitorHealth['envs'][MonitorEnv] & object }) {
  return (
    <div className="health-env">
      <h3>{ENV_LABEL[env]}</h3>
      <div className="health-row">
        <span className="tag-human small">Observed</span>
        <Count n={h.errors} label="unresolved errors" />
        <Count n={h.performance} label="performance issues" />
        <Count n={h.newIssues.length} label="new" tone={h.newIssues.length ? 'blue' : undefined}>
          <IssueLinks ids={h.newIssues} />
        </Count>
        <Count n={h.regressed.length} label="regressed" tone={h.regressed.length ? 'amber' : undefined}>
          <IssueLinks ids={h.regressed} />
        </Count>
        {h.truncated ? <span className="small muted">(first 100 of each)</span> : null}
      </div>
      <div className="health-row">
        <span className="tag-hyp small">Inferred</span>
        <Count n={h.afterVactory.length} label="new after Vactory’s work shipped" tone={h.afterVactory.length ? 'amber' : undefined}>
          <IssueLinks ids={h.afterVactory} />
        </Count>
        <Count n={h.shipped.length} label="Vactory pull requests shipped here">
          <WorkLinks list={h.shipped} />
        </Count>
        <Count n={h.escapes.length} label="followed by a new issue" tone={h.escapes.length ? 'red' : undefined}>
          <WorkLinks list={h.escapes} />
        </Count>
        {h.notChecked ? <span className="small muted">{h.notChecked} new issues not checked</span> : null}
      </div>
    </div>
  );
}
