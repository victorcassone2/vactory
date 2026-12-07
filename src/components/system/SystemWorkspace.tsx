import { BookOpen, CircleCheck, Cpu, Flag, ListChecks, LoaderCircle, Plug, RefreshCw, Shield, Target, Zap } from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useClock } from '../../lib/clock';
import { CATEGORIES, INVOCATION_HINT, INVOCATION_LABEL, KIND_LABEL, reportedStatus, type Artifact, type CategoryId } from '../../../shared/system';
import { relativeTime } from '../../lib/format';
import { loadImprove, loadSystem, readEffective, selectSystem, setWorkspace, toast, useStore, type SystemSelection } from '../../lib/store';
import { ArtifactInspector } from './ArtifactInspector';
import { SystemMap } from './SystemMap';
import { ListPane } from '../Sidebar';

const ICONS: Record<string, ReactNode> = {
  intent: <Target size={14} />,
  instructions: <BookOpen size={14} />,
  procedures: <ListChecks size={14} />,
  constraints: <Shield size={14} />,
  capabilities: <Plug size={14} />,
  interventions: <Zap size={14} />,
  verification: <CircleCheck size={14} />,
};

const SCOPE_ORDER = ['managed', 'local', 'project', 'nested', 'ancestor', 'user', 'plugin'];
const SCOPE_TITLE: Record<string, string> = { managed: 'Managed', local: 'Local (this checkout)', project: 'Project', nested: 'Subdirectories', ancestor: 'Parent directories', user: 'User (all projects)', plugin: 'Plugins' };

export function SystemWorkspace() {
  useClock();
  const sys = useStore((s) => s.system);
  const improveLoaded = useStore((s) => s.improve.loaded);
  const observations = useStore((s) => s.improve.observations);
  const inv = sys.inventory;

  useEffect(() => {
    if (!inv && !sys.loading) void loadSystem();
    if (!improveLoaded) void loadImprove();
  }, []);

  // Skills Anthropic, plugins or the organization provide are assumed, so lists and counts show the person's own.
  const visible = useMemo(() => inv?.artifacts.filter((a) => !a.provider) ?? null, [inv]);
  // No inventory means unknown, not zero: counts stay hidden until discovery has answered.
  const counts = useMemo(() => {
    if (!visible) return null;
    const c: Record<string, number> = {};
    for (const a of visible) c[a.category] = (c[a.category] ?? 0) + 1;
    return c;
  }, [visible]);
  const obsCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of observations) if (o.status !== 'closed') for (const id of o.artifacts) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  }, [observations]);

  const select = (s: SystemSelection) => selectSystem(sys.selection === s && !sys.artifactId ? null : s);
  const engineLabel = sys.effective ? `read ${relativeTime(Date.parse(sys.effective.capturedAt)).toLowerCase()}` : 'execution engine';

  return (
    <div className={`layout ${sys.artifactId ? '' : 'inspector-hidden'}`} style={{ '--inspector-width': '440px' } as CSSProperties}>
      <ListPane>
        <section>
          <div className="flex between" style={{ marginRight: 4 }}>
            <p className="section-label" style={{ marginBottom: 7 }}>
              Production system
            </p>
            <button className="icon-button" style={{ width: 24, height: 24 }} title="Discover again (after configuration changes)" aria-label="Refresh" onClick={() => void loadSystem(true).then(() => toast('Production system re-discovered'))}>
              {sys.loading ? <LoaderCircle size={12} className="spin" /> : <RefreshCw size={12} />}
            </button>
          </div>
          {CATEGORIES.map((c) => (
            <button key={c.id} className={`item ${sys.selection === c.id ? 'active' : ''}`} onClick={() => selectSystem(c.id)}>
              {ICONS[c.id]}
              <span className="item-title">{c.label}</span>
              {counts ? <span className="item-count">{counts[c.id] ?? 0}</span> : null}
            </button>
          ))}
        </section>
        <section>
          <p className="section-label">Execution</p>
          <button className={`item ${sys.selection === 'engine' ? 'active' : ''}`} onClick={() => selectSystem('engine')}>
            <Cpu size={14} />
            <span>
              <span className="item-title">Claude Code</span>
              <small className="small">{sys.effective ? `Effective configuration · ${relativeTime(Date.parse(sys.effective.capturedAt)).toLowerCase()}` : 'Effective configuration not read'}</small>
            </span>
          </button>
          <button className={`item ${sys.selection === 'loop' ? 'active' : ''}`} onClick={() => selectSystem('loop')}>
            <Flag size={14} />
            <span className="item-title">Improvement loop</span>
          </button>
        </section>
        {inv ? (
          <section className="system-notes">
            <p className="section-label">What Vactory can’t see</p>
            {inv.notes.map((n) => (
              <p key={n} className="sidebar-note">
                {n}
              </p>
            ))}
            {inv.git?.linkedWorktrees.length && !inv.git.isLinkedWorktree ? (
              <p className="sidebar-note">This repository has {inv.git.linkedWorktrees.length} linked worktree{inv.git.linkedWorktrees.length > 1 ? 's' : ''}. Each has its own checkout of the project configuration; untracked local files are not shared.</p>
            ) : null}
          </section>
        ) : null}
      </ListPane>

      <main className="main">
        <div className="system-scroll">
          <div className="system-inner">
            <header className="system-head">
              <h1>Production system</h1>
              <p className="small">
                What shapes Claude Code’s work in this project.{' '}
                {inv && visible ? `${visible.length} artifacts discovered ${relativeTime(Date.parse(inv.generatedAt)).toLowerCase()}, read-only.` : sys.loading ? 'Discovering…' : ''}
              </p>
              {sys.error ? <p className="form-error">{sys.error}</p> : null}
            </header>
            <SystemMap counts={counts} selection={sys.selection} onSelect={select} engineLabel={engineLabel} />
            {!sys.selection ? (
              <p className="system-hint">Select a part of the map to see the actual artifacts behind it.</p>
            ) : sys.selection === 'engine' ? (
              <EnginePanel />
            ) : sys.selection === 'outcomes' ? (
              <TextPanel title="Outcomes" body="Outcomes are what sessions actually produce: code changes, test results and the behaviour of the software. In Vactory they are visible in the Work workspace (conversation, Activity and Changes). When an outcome is not what it should be, capture an observation." action={['Go to Work', () => setWorkspace('work')]} />
            ) : sys.selection === 'loop' ? (
              <TextPanel title="Improvement loop" body="Observe → investigate → experiment → evaluate → learn. Observations captured during work, review, QA or production are investigated in Improve; experiments change parts of this system through ordinary Claude Code sessions, and their results are evaluated before a change counts as an improvement." action={['Go to Improve', () => setWorkspace('improve')]} />
            ) : inv ? (
              <CategoryPanel
                category={sys.selection as CategoryId}
                artifacts={inv.artifacts.filter((a) => a.category === sys.selection && !a.provider)}
                provided={inv.artifacts.filter((a) => a.category === sys.selection && a.provider)}
                selectedId={sys.artifactId}
                obsCount={obsCount}
              />
            ) : null}
          </div>
        </div>
      </main>
      {sys.artifactId ? <ArtifactInspector artifactId={sys.artifactId} /> : null}
    </div>
  );
}

function TextPanel({ title, body, action }: { title: string; body: string; action: [string, () => void] }) {
  return (
    <section className="system-panel">
      <h2>{title}</h2>
      <p className="lead">{body}</p>
      <button className="secondary bordered" style={{ marginTop: 12 }} onClick={action[1]}>
        {action[0]}
      </button>
    </section>
  );
}

function CategoryPanel({ category, artifacts, provided, selectedId, obsCount }: { category: CategoryId; artifacts: Artifact[]; provided: Artifact[]; selectedId: string | null; obsCount: Map<string, number> }) {
  const meta = CATEGORIES.find((c) => c.id === category)!;
  const effective = useStore((s) => s.system.effective);
  // Opening a provided artifact (e.g. from a relationship) reveals the rest of them.
  const [showProvided, setShowProvided] = useState(() => provided.some((a) => a.id === selectedId));
  const groups = [
    ...SCOPE_ORDER.map((scope) => [SCOPE_TITLE[scope], artifacts.filter((a) => a.scope === scope)] as const),
    ...(showProvided ? PROVIDERS.map((p) => [PROVIDER_TITLE[p], provided.filter((a) => a.provider === p)] as const) : []),
  ].filter(([, list]) => list.length);
  const providedSummary = PROVIDERS.map((p) => [p, provided.filter((a) => a.provider === p).length] as const)
    .filter(([, n]) => n)
    .map(([p, n]) => `${n} ${PROVIDER_SUMMARY[p]}`)
    .join(' · ');
  const inferred = artifacts.length > 0 && artifacts.every((a) => a.basis === 'convention');
  return (
    <section className="system-panel">
      <div className="flex between">
        <h2>{meta.label}</h2>
        <span className="small">{meta.role}</span>
      </div>
      <p className="small" style={{ marginTop: 2 }}>
        {inferred ? 'Found by common file naming conventions (inferred) — Claude Code has no dedicated configuration for these.' : `Found where Claude Code loads configuration from (${meta.examples.toLowerCase()}).`}
      </p>
      {artifacts.length === 0 ? <p className="system-hint">{provided.length ? 'None of your own were found for this project.' : 'Nothing of this kind was found for this project.'}</p> : null}
      {groups.map(([title, list]) => (
        <div key={title} className="artifact-group">
          <p className="section-label" style={{ marginLeft: 0 }}>
            {title}
          </p>
          {list.map((a) => {
            const reported = effective ? reportedStatus(a, effective) : undefined;
            const loaded = reported ? reported.status === 'reported' : null;
            const n = obsCount.get(a.id) ?? 0;
            return (
              <button key={a.id} className={`artifact-item ${selectedId === a.id ? 'active' : ''}`} onClick={() => selectSystem(category, a.id)}>
                <span className="artifact-main">
                  <span className="artifact-name">
                    {a.name}
                    <span className="artifact-kind">{KIND_LABEL[a.kind]}</span>
                    {a.invocation ? (
                      <span className={`invocation ${a.invocation}`} title={INVOCATION_HINT[a.invocation]}>
                        {INVOCATION_LABEL[a.invocation]}
                      </span>
                    ) : null}
                  </span>
                  {a.description ? <span className="artifact-desc">{a.description}</span> : null}
                </span>
                <span className="artifact-side">
                  {n ? (
                    <span className="artifact-obs" title={`${n} open observation${n > 1 ? 's' : ''}`}>
                      <Flag size={11} /> {n}
                    </span>
                  ) : null}
                  {a.basis === 'convention' ? <span className="evidence evidence-inferred">Inferred</span> : loaded === true ? <span className="evidence evidence-observed">Loaded</span> : loaded === false ? <span className="evidence">Not reported</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      ))}
      {provided.length ? (
        <p className="provided-note">
          {showProvided ? 'Showing' : 'Not listed'}: {providedSummary}.{' '}
          <button className="link" onClick={() => setShowProvided(!showProvided)}>
            {showProvided ? 'Hide' : 'Show'}
          </button>
        </p>
      ) : null}
    </section>
  );
}

const PROVIDERS = ['anthropic', 'plugin', 'organization'] as const;
const PROVIDER_TITLE: Record<(typeof PROVIDERS)[number], string> = { anthropic: 'Provided by Anthropic', plugin: 'Bundled with plugins', organization: 'Provided by your organization' };
const PROVIDER_SUMMARY: Record<(typeof PROVIDERS)[number], string> = { anthropic: 'provided by Anthropic (claude.ai)', plugin: 'bundled with plugins', organization: 'provided by your organization' };

function EnginePanel() {
  const eff = useStore((s) => s.system.effective);
  const live = useStore((s) => s.system.liveSession);
  const [busy, setBusy] = useState(false);
  const [needsProbe, setNeedsProbe] = useState(false);

  async function read(allowProbe: boolean) {
    setBusy(true);
    try {
      const r = await readEffective(allowProbe);
      setNeedsProbe(r === 'needs-probe');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const bySource = (rules: { source: string }[]) => [...new Set(rules.map((r) => r.source))];
  return (
    <section className="system-panel">
      <div className="flex between">
        <h2>Claude Code · effective configuration</h2>
        {eff ? <span className="evidence evidence-observed">Reported by Claude Code</span> : null}
      </div>
      <p className="small" style={{ marginTop: 2 }}>
        What Claude Code itself reports as in effect: the merged result of all the files above. This is observed, not inferred from files.
      </p>
      <div className="flex" style={{ marginTop: 12, flexWrap: 'wrap' }}>
        <button className="primary" disabled={busy} onClick={() => void read(false)}>
          {busy ? <LoaderCircle size={14} className="spin" /> : null}
          {eff ? 'Read again' : 'Read from Claude Code'}
        </button>
        {live ? <span className="small">Uses the running session in this project.</span> : null}
      </div>
      {needsProbe ? (
        <div className="alert amber" style={{ marginTop: 12 }}>
          <b>No Claude Code session is running in this project.</b>
          <p>Vactory can start Claude Code briefly (no transcript is saved) to ask it. Your SessionStart hooks will run, as they do for any session.</p>
          <button className="inline-action" disabled={busy} onClick={() => void read(true)}>
            Start Claude Code briefly and read it →
          </button>
        </div>
      ) : null}
      {eff ? (
        <div className="effective">
          <p className="small">
            Read {relativeTime(Date.parse(eff.capturedAt)).toLowerCase()} {eff.via === 'session' ? 'from a running session' : 'from a short-lived Claude Code process'}.
          </p>
          <EffBlock title="Settings in use" lines={[...eff.settingSources.map((s) => [s, '']), ...(eff.defaultMode ? [['Default permission mode', eff.defaultMode]] : [])] as [string, string][]} />
          <EffBlock title={`Permission rules · ${eff.permissionRules.length}`} lines={eff.permissionRules.map((r) => [`${r.behavior} · ${r.rule}`, r.source] as [string, string])} empty="No permission rules." note={bySource(eff.permissionRules).length > 1 ? 'Rules from all sources are combined.' : undefined} />
          <EffBlock title={`Hooks · ${eff.hooks.length}`} lines={eff.hooks.map((h) => [`${h.event}${h.matcher ? ` · ${h.matcher}` : ''}`, h.plugin ?? h.source] as [string, string])} empty="No hooks." />
          <EffBlock title={`MCP servers · ${eff.mcp.length}`} lines={eff.mcp.map((m) => [`${m.name}${m.host ? ` · ${m.host}` : ''}`, `${m.status}${m.scope ? ` · ${m.scope}` : ''}`] as [string, string])} empty="No MCP servers." />
          <EffBlock title={`Skills and commands · ${eff.commands.length}`} lines={Object.entries(eff.commands.reduce<Record<string, number>>((acc, c) => ((acc[c.source ?? 'built-in'] = (acc[c.source ?? 'built-in'] ?? 0) + 1), acc), {})).map(([k, v]) => [k, String(v)] as [string, string])} />
          {eff.errors.length ? <p className="notice">Not reported: {eff.errors.join('; ')}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function EffBlock({ title, lines, empty, note }: { title: string; lines: [string, string][]; empty?: string; note?: string }) {
  return (
    <div className="card">
      <h3>{title}</h3>
      {lines.length === 0 && empty ? <p className="small">{empty}</p> : null}
      {lines.map(([l, v], i) => (
        <div key={i} className="statusline">
          <span className="label">
            <span>{l}</span>
          </span>
          {v ? <span className="value">{v}</span> : null}
        </div>
      ))}
      {note ? <p className="notice">{note}</p> : null}
    </div>
  );
}
