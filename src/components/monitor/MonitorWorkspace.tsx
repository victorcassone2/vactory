/**
 * Monitor (docs/plans/monitor.md): what staging and production report. Sentry is the first source. Its
 * index has a tab per kind of issue (Errors, Performance), filters, and Factory health: how the factory's
 * own work did once it shipped. An issue opens on its own page (MonitorIssue). What Sentry returned is
 * Observed and kept only in the page; what releases and git suggest is Inferred.
 */
import { ChevronDown, LoaderCircle, RefreshCw, Search, Settings } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { dailyEvents, ENV_LABEL, ERROR_LEVELS, issueKind, MONITOR_ENVS, MONITOR_PERIODS, MONITOR_SORTS, MONITOR_STATUSES, MONITOR_TABS, MONITOR_VIEWS, SHOWN_ENVS, splitTitle, type MonitorEnv, type MonitorHealth, type MonitorLink, type SentryIssue, type SentryLevel } from '../../../shared/monitor';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { isFresh, learnFromIssues, loadHealth, loadIssues, loadMonitor, markMonitorSeen, setFilters, showMonitorTab } from '../../lib/monitor';
import { monitorHref, openInPrs, toast, useStore } from '../../lib/store';
import { IndexGroup, IndexLoading, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { MenuButton, Popover, SelectionBar, Sheet } from '../Sheet';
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

const COLUMNS = { pick: '', title: 'Issue', trend: '14 days', events: 'Events', time: 'Last seen', first: 'First seen' };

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
        <div className="monitor-bar">
          <MonitorTabs />
          <MenuButton className="token" label={`Last ${period.replace('h', ' hours').replace('d', ' days')}`} align="left" items={MONITOR_PERIODS.map((p) => ({ label: `Last ${p.replace('h', ' hours').replace('d', ' days')}`, checked: p === period, run: () => setFilters({ period: p }) }))} />
        </div>
      }
      actions={<Actions refresh={() => loadHealth(true)} onSettings={onSettings} />}
    >
      <Health />
    </IndexPage>
  );
}

type Scope = 'new' | 'all' | 'linked';

function IssueList({ tab, seenBefore, onSettings }: { tab: 'errors' | 'performance'; seenBefore: string | null; onSettings: () => void }) {
  const list = useStore((s) => s.monitor.list);
  const loading = useStore((s) => s.monitor.loading);
  const error = useStore((s) => s.monitor.listError);
  const links = useStore((s) => s.monitor.links);
  const [scope, setScope] = useState<Scope>('all');
  const [chosen, setChosen] = useState<string[]>([]);
  const [learning, setLearning] = useState(false);

  useEffect(() => {
    void loadIssues();
    setChosen([]);
  }, [tab]);

  const linked = new Set(links.map((l) => l.ref));
  const all = list?.issues ?? [];
  const counts: Record<Scope, number> = { new: all.filter((i) => isFresh(i, seenBefore)).length, all: all.length, linked: all.filter((i) => linked.has(i.id)).length };
  const rows = all.filter((i) => (scope === 'new' ? isFresh(i, seenBefore) : scope === 'linked' ? linked.has(i.id) : true));
  const lead = MONITOR_TABS.find((t) => t.id === tab)!.lead;

  return (
    <IndexPage
      list="monitor"
      table={tab === 'performance' ? 'monitor performance' : 'monitor'}
      lead={lead}
      filters={
        <>
          <div className="monitor-bar">
            <MonitorTabs />
            <div className="segmented" role="radiogroup" aria-label="Which issues">
              {(['new', 'all', 'linked'] as const).map((s) => (
                <button key={s} role="radio" aria-checked={scope === s} className={scope === s ? 'active' : ''} onClick={() => setScope(s)}>
                  {s === 'new' ? 'New since you looked' : s === 'all' ? 'All' : 'Linked'} <span className={s === 'new' && counts.new ? 'ov-blue' : 'muted'}>{list ? counts[s] : ''}</span>
                </button>
              ))}
            </div>
            <SearchField />
          </div>
          <FilterTokens />
        </>
      }
      actions={<Actions refresh={() => loadIssues(true)} onSettings={onSettings} />}
    >
      {error ? <p className="form-error index-note">{error}</p> : null}
      {!list && loading ? (
        <IndexLoading />
      ) : rows.length ? (
        <IndexGroup name={tab === 'errors' ? 'Errors' : 'Performance'} columns={COLUMNS}>
          {rows.map((i) => (
            <IssueRow key={i.id} issue={i} fresh={isFresh(i, seenBefore)} links={links.filter((l) => l.ref === i.id)} chosen={chosen.includes(i.id)} toggle={() => setChosen((c) => (c.includes(i.id) ? c.filter((x) => x !== i.id) : [...c, i.id]))} />
          ))}
        </IndexGroup>
      ) : list ? (
        <p className="index-note">{scope === 'new' ? 'Nothing new since you last looked.' : scope === 'linked' ? 'No linked issues for these filters.' : `${tab === 'errors' ? 'No errors' : 'No performance issues'} for these filters in the environments Monitor reads.`}</p>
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
      <SelectionBar count={chosen.length} noun={['issue chosen', 'issues chosen']} onClear={() => setChosen([])}>
        <button className="primary tiny" onClick={() => setLearning(true)} title="An observation in Improve, investigated with Claude in Plan mode: where in the line this should have been caught">
          Learn from these…
        </button>
      </SelectionBar>
      {learning ? (
        <LearnSheet
          ids={chosen}
          onClose={() => setLearning(false)}
          onDone={() => {
            setLearning(false);
            setChosen([]);
          }}
        />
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

/** Sentry's own search, sent on Return (or on leaving the field). */
function SearchField() {
  const f = useStore((s) => s.monitor.filters);
  const [q, setQ] = useState(f.q);
  return (
    <label className="monitor-search">
      <Search size={13} />
      <input value={q} placeholder="Search, or a Sentry query" aria-label="Sentry search" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setFilters({ q })} onBlur={() => q !== f.q && setFilters({ q })} />
    </label>
  );
}

/** The filters as tokens that each say what they are set to and open a menu to change it. */
function FilterTokens() {
  const tab = useStore((s) => s.monitor.tab);
  const f = useStore((s) => s.monitor.filters);
  const settings = useStore((s) => s.monitor.settings);
  const toggleLevel = (l: SentryLevel) => setFilters({ levels: f.levels.includes(l) ? f.levels.filter((x) => x !== l) : [...f.levels, l] });
  const period = (p: string) => `Last ${p.replace('h', ' hours').replace('d', ' days')}`;
  const levels = ERROR_LEVELS.filter((l) => f.levels.includes(l));
  return (
    <div className="monitor-tokens" role="group" aria-label="Filters">
      <MenuButton
        className="token"
        align="left"
        label={f.env === 'both' ? 'Staging and production' : ENV_LABEL[f.env]}
        items={[{ label: 'Staging and production', checked: f.env === 'both', run: () => setFilters({ env: 'both' }) }, ...SHOWN_ENVS.filter((e) => settings?.environments[e].length).map((e) => ({ label: ENV_LABEL[e], checked: f.env === e, run: () => setFilters({ env: e }) }))]}
      />
      {tab === 'errors' ? (
        <Popover className="token" align="left" label={<>{levels.length === ERROR_LEVELS.length ? 'All levels' : levels.length ? levels.map((l) => LEVEL_LABEL[l]).join(', ') : 'No level'} <ChevronDown size={11} /></>} title="Levels">
          <span className="monitor-levels" role="group" aria-label="Levels">
            {ERROR_LEVELS.map((l) => (
              <button key={l} className={`chip ${f.levels.includes(l) ? 'on' : ''}`} aria-pressed={f.levels.includes(l)} onClick={() => toggleLevel(l)}>
                {LEVEL_LABEL[l]}
              </button>
            ))}
          </span>
        </Popover>
      ) : null}
      <MenuButton className="token" align="left" label={MONITOR_STATUSES.find((s) => s.id === f.status)?.label ?? f.status} items={MONITOR_STATUSES.map((s) => ({ label: s.label, checked: s.id === f.status, run: () => setFilters({ status: s.id }) }))} />
      <MenuButton className="token" align="left" label={period(f.period)} items={MONITOR_PERIODS.map((p) => ({ label: period(p), checked: p === f.period, run: () => setFilters({ period: p }) }))} />
      <MenuButton className="token quiet" align="left" label={`Sorted by ${MONITOR_SORTS.find((s) => s.id === f.sort)?.label.toLowerCase() ?? f.sort}`} items={MONITOR_SORTS.map((s) => ({ label: `By ${s.label.toLowerCase()}`, checked: s.id === f.sort, run: () => setFilters({ sort: s.id }) }))} />
    </div>
  );
}

const LEVEL_TONE: Partial<Record<SentryLevel, string>> = { fatal: 'red', error: 'red', warning: 'amber' };

/** Recorded links, by what they are: a ticket's key, Work, Learned. */
export function linkLabels(links: MonitorLink[]): string[] {
  const out = links.filter((l) => l.kind === 'ticket').map((l) => l.ticket!.identifier);
  if (links.some((l) => l.kind === 'work')) out.push('Work');
  if (links.some((l) => l.kind === 'observation')) out.push('Learned');
  return [...new Set(out)];
}

/** Events per day over 14 days (V6: Sentry's own counts), drawn only when Sentry sent them. */
export function Sparkline({ counts }: { counts: number[] }) {
  if (!counts.length) return null;
  const max = Math.max(1, ...counts);
  const total = counts.reduce((a, n) => a + n, 0);
  const recent = counts.slice(-3).reduce((a, n) => a + n, 0);
  return (
    <span className="monitor-bars small-bars" role="img" aria-label={`${total.toLocaleString()} events over 14 days, ${recent.toLocaleString()} in the last 3`}>
      {counts.map((n, k) => (
        <i key={k} style={{ height: `${Math.max(n ? 14 : 6, (n / max) * 100)}%` }} className={n ? '' : 'none'} />
      ))}
    </span>
  );
}

function IssueRow({ issue: i, fresh, links, chosen, toggle }: { issue: SentryIssue; fresh: boolean; links: MonitorLink[]; chosen: boolean; toggle: () => void }) {
  const to = useStore((s) => monitorHref(s, i.id));
  const performance = i.category !== 'error';
  const { name, message } = performance ? { name: i.culprit ?? i.title, message: '' } : splitTitle(i.title);
  const labels = linkLabels(links);
  return (
    <IndexRow list="monitor" id={i.id} to={to} title={i.title}>
      <span className="c-pick">
        <span
          role="checkbox"
          aria-checked={chosen}
          aria-label={`Choose ${i.shortId}`}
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
      <span className="c-title">
        <span className="monitor-title-line">
          {fresh ? <i className="status-dot blue" role="img" aria-label={i.substatus === 'regressed' ? 'Regressed since you last looked' : 'New since you last looked'} /> : null}
          {performance ? <span className="pill">{issueKind(i)}</span> : i.level === 'fatal' || i.level === 'warning' ? <span className={`pill ${LEVEL_TONE[i.level]}`}>{LEVEL_LABEL[i.level]}</span> : null}
          <b>{name}</b>
          {message ? <span className="monitor-message">{message}</span> : null}
        </span>
        <span className="small monitor-sub">
          {i.shortId}
          {!performance && i.culprit ? ` · ${i.culprit}` : ''}
          {i.substatus === 'regressed' ? ' · regressed' : ''}
          {labels.length ? <span className="ov-blue"> · linked to {labels.join(', ')}</span> : null}
        </span>
      </span>
      <span className="c-trend">
        <Sparkline counts={dailyEvents(i)} />
      </span>
      <span className="c-events">
        {SHOWN_ENVS.filter((e) => i.envs[e]).map((e) => (
          <span key={e} className={e === 'production' ? 'events-production' : 'muted'} title={`${ENV_LABEL[e]}: ${i.envs[e]!.count} events in the period`}>
            {e === 'production' ? <b>{i.envs[e]!.count.toLocaleString()}</b> : i.envs[e]!.count.toLocaleString()} {ENV_LABEL[e].toLowerCase()}
          </span>
        ))}
      </span>
      <span className="c-time">{relativeTime(lastSeen(i))}</span>
      <span className="c-first">{relativeTime(firstSeen(i))}</span>
    </IndexRow>
  );
}

/** Learn from the chosen issues: an observation in Improve, investigated in Plan mode, with the person's question. */
function LearnSheet({ ids, onClose, onDone }: { ids: string[]; onClose: () => void; onDone: () => void }) {
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  async function learn() {
    setBusy(true);
    try {
      await learnFromIssues(ids, notes);
      onDone();
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(false);
    }
  }
  return (
    <Sheet
      title={`Learn from ${ids.length} issue${ids.length === 1 ? '' : 's'}`}
      subtitle="An observation in Improve, investigated with Claude in Plan mode: where in the line this should have been caught, and the smallest change that would catch it."
      onClose={onClose}
      actions={
        <>
          <button className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy} onClick={() => void learn()}>
            {busy ? <LoaderCircle size={12} className="spin" /> : null} Learn
          </button>
        </>
      }
    >
      <textarea className="field" rows={4} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What do you want to understand? (optional)" aria-label="Notes for the investigation" />
    </Sheet>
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
