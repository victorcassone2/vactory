import { ArrowLeft, Check, FileText, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { needsHuman, type AbnormalityPayload, type ArtifactPayload, type DecisionPayload, type VizComponent } from '../../shared/protocol';
import { attentionOf, deriveStatus, EDIT_TOOLS, isLive, type ActivityEntry, type Item, type SessionState } from '../../shared/session';
import { api } from '../lib/api';
import { clockTime, describeTool, describeToolInProgress, languageFor, shortPath } from '../lib/format';
import { presentStatus, setInspector, setState, useStore, type InspectorTab } from '../lib/store';
import { ToolStep } from './Conversation';
import { CodeBlock, Markdown } from './Markdown';
import { flag } from './Observation';
import { Abnormality } from './viz/Abnormality';
import { Checklist } from './viz/Checklist';
import { Comparison } from './viz/Comparison';
import { Decision, resolutionText } from './viz/Decision';
import { EvidenceLabel } from './viz/Evidence';

type Tool = Extract<Item, { kind: 'tool' }>;

const TABS: { id: InspectorTab; label: string }[] = [
  { id: 'context', label: 'Context' },
  { id: 'activity', label: 'Activity' },
  { id: 'changes', label: 'Changes' },
  { id: 'artifacts', label: 'Artifacts' },
];

export function Inspector({ sessionId }: { sessionId: string }) {
  const state = useStore((s) => s.sessionStates[sessionId]);
  const tab = useStore((s) => s.inspectorTab);
  const width = useStore((s) => s.inspectorWidth);
  const attention = state ? attentionOf(state) : null;
  const p = state ? presentStatus(deriveStatus(state), attention) : null;

  function startResize(e: React.PointerEvent) {
    const startX = e.clientX;
    const startW = width;
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.max(280, Math.min(720, startW + (startX - ev.clientX)));
      setState({ inspectorWidth: w });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      setInspector({ inspectorWidth: w });
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  return (
    <aside className="inspector" aria-label="Inspector">
      <div className="resize-handle" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize inspector" />
      <div className="inspector-head">
        <div className="flex between">
          <h2>Inspector</h2>
          {p ? <span className={`small ${p.tone === 'red' ? 'fail' : p.tone === 'amber' ? 'warn' : ''}`}>{p.label}</span> : null}
        </div>
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setInspector({ inspectorTab: t.id })}>
              {t.label}
              {t.id === 'context' && attention && tab !== 'context' ? <span className={`dot ${attention === 'abnormality' ? 'red' : 'amber'}`} /> : null}
            </button>
          ))}
        </div>
      </div>
      <div className="panel">
        {!state ? null : tab === 'context' ? (
          <ContextView state={state} />
        ) : tab === 'activity' ? (
          <ActivityView state={state} />
        ) : tab === 'changes' ? (
          <ChangesView state={state} />
        ) : tab === 'artifacts' ? (
          <ArtifactsView state={state} />
        ) : tab === 'project' ? (
          <ProjectFilesView />
        ) : (
          <ObservationsView />
        )}
      </div>
      <div className="inspector-footer">
        <span>{state ? (isLive(state) || state.info ? 'Live Claude Code events' : 'From Claude Code’s transcript') : ''}</span>
        <button className="secondary tiny" onClick={() => flag({ kind: 'session', id: sessionId, label: state?.title })}>
          Flag observation
        </button>
      </div>
    </aside>
  );
}

function Card({ title, aside, children }: { title?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      {title ? (
        aside ? (
          <div className="card-head">
            <h3>{title}</h3>
            {aside}
          </div>
        ) : (
          <h3>{title}</h3>
        )
      ) : null}
      {children}
    </section>
  );
}

function Line({ label, detail, value, cls, onClick }: { label: ReactNode; detail?: ReactNode; value?: ReactNode; cls?: string; onClick?: () => void }) {
  const content = (
    <>
      <span className="label">
        <span>{label}</span>
        {detail ? <span className="detail">{detail}</span> : null}
      </span>
      {value !== undefined ? <span className={`value ${cls ?? ''}`}>{value}</span> : null}
    </>
  );
  return onClick ? (
    <button className="statusline" onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="statusline">{content}</div>
  );
}

// ------------------------------------------------------------------ Context

/** Most urgent first: Claude blocked on you, then problems that need you, then other decisions. */
function urgency(c: VizComponent): number {
  if (c.type === 'decision') return (c.payload as DecisionPayload).binding ? 0 : 3;
  const p = c.payload as AbnormalityPayload;
  return p.severity === 'critical' ? 1 : 2;
}

function ContextView({ state }: { state: SessionState }) {
  const comps = Object.values(state.components);
  const reveal = (toolId: string) => {
    setState({ focusToolId: toolId });
    setInspector({ inspectorTab: 'activity' });
  };
  const needs = comps.filter(needsHuman).sort((a, b) => urgency(a) - urgency(b) || a.createdAt.localeCompare(b.createdAt));
  const handling = comps.filter((c) => c.type === 'abnormality' && !(c.payload as AbnormalityPayload).requiresHuman && !(c.payload as AbnormalityPayload).resolved);
  const views = comps.filter((c) => c.type === 'checklist' || c.type === 'comparison').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const decided = comps
    .filter((c) => c.type === 'decision' && (c.payload as DecisionPayload).resolution && (c.payload as DecisionPayload).resolution!.outcome !== 'cancelled')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 4);
  const status = deriveStatus(state);
  const running = status === 'running' || status === 'starting';

  return (
    <>
      {needs.map((c, i) =>
        c.type === 'decision' ? (
          <Decision key={c.id} component={c as VizComponent<'decision'>} sessionId={state.sessionId} variant={i === 0 ? 'focus' : 'card'} />
        ) : (
          <Abnormality key={c.id} component={c as VizComponent<'abnormality'>} variant={i === 0 ? 'focus' : 'card'} onEvidenceRef={reveal} />
        ),
      )}
      {needs.length === 0 && running ? (
        <Card title="Session status">
          <div className="alert green" style={{ margin: 0 }}>
            <b>● Running normally</b>
            <p>No human action currently required.</p>
          </div>
        </Card>
      ) : null}
      {needs.length === 0 && !running && handling.length === 0 && views.length === 0 ? (
        <Card title="Session status">
          <p className="small">{state.items.length === 0 ? 'Waiting for your first message.' : 'Nothing needs your attention.'}</p>
          <p className="notice">Checklists, comparisons, decisions and abnormalities appear here when the session produces relevant events.</p>
        </Card>
      ) : null}
      {handling.map((c) => (
        <Abnormality key={c.id} component={c as VizComponent<'abnormality'>} onEvidenceRef={reveal} />
      ))}
      {views.map((c) => (c.type === 'checklist' ? <Checklist key={c.id} component={c as VizComponent<'checklist'>} /> : <Comparison key={c.id} component={c as VizComponent<'comparison'>} />))}
      {decided.length ? (
        <Card title="Recent decisions">
          {decided.map((c) => {
            const d = c.payload as DecisionPayload;
            return <Line key={c.id} label={d.question} detail={<EvidenceLabel evidence={c.evidence} />} value={resolutionText(d)} />;
          })}
        </Card>
      ) : null}
      <SessionFacts state={state} />
    </>
  );
}

function SessionFacts({ state }: { state: SessionState }) {
  const i = state.info;
  if (!i) return null;
  const auth = i.apiKeySource === 'none' || !i.apiKeySource ? 'Your Claude login' : `API key (${i.apiKeySource})`;
  // Only real failures; connectors that were never signed in to are not this session's problem.
  const failedMcp = (i.mcpServers ?? []).filter((m) => m.status === 'failed');
  return (
    <Card title="Session">
      {i.model ? <Line label="Model" value={i.model} /> : null}
      {i.permissionMode ? <Line label="Permissions" value={i.permissionMode} /> : null}
      <Line label="Signed in with" value={auth} />
      {i.claudeCodeVersion ? <Line label="Claude Code" value={i.claudeCodeVersion} /> : null}
      {failedMcp.length ? <Line label="MCP servers failed" value={failedMcp.map((m) => m.name).join(', ')} cls="fail" /> : null}
    </Card>
  );
}

// ------------------------------------------------------------------ Activity

type Row = { ts: string; tool?: Tool; entry?: ActivityEntry };

const TOOL_VALUE: Record<Tool['status'], { text: ReactNode; cls: string }> = {
  success: { text: <Check size={12} strokeWidth={2.5} />, cls: 'check' },
  error: { text: 'Failed', cls: 'fail' },
  denied: { text: 'Denied', cls: '' },
  running: { text: <LoaderCircle size={11} className="spin" />, cls: '' },
  interrupted: { text: 'Interrupted', cls: '' },
  unknown: { text: 'No result', cls: '' },
};
const ENTRY_KIND: Record<ActivityEntry['kind'], string> = { hook: 'Hook', task: 'Task', retry: 'Retry', process: 'Process', compact: 'Compact' };

function ActivityView({ state }: { state: SessionState }) {
  const focus = useStore((s) => s.focusToolId);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useMemo(() => {
    const r: Row[] = [...state.items.filter((i): i is Tool => i.kind === 'tool').map((tool) => ({ ts: tool.ts, tool })), ...state.activity.map((entry) => ({ ts: entry.ts, entry }))];
    const filtered = errorsOnly ? r.filter((x) => (x.tool ? x.tool.status === 'error' || x.tool.status === 'denied' : x.entry!.level !== 'info')) : r;
    return filtered.sort((a, b) => b.ts.localeCompare(a.ts));
  }, [state.items, state.activity, errorsOnly]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    setOpen(focus);
    requestAnimationFrame(() => ref.current?.querySelector(`[data-row="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'center' }));
    setState({ focusToolId: null });
  }, [focus]);
  const root = state.info?.cwd;

  return (
    <div ref={ref}>
      <Card
        title="Execution activity"
        aside={
          <label className="toggle">
            <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> Errors only
          </label>
        }
      >
        {rows.length === 0 ? <p className="small">No activity yet.</p> : null}
        {rows.map((r) => {
          const id = r.tool?.id ?? r.entry!.id;
          const isOpen = open === id;
          if (r.tool) {
            const d = r.tool.status === 'running' ? describeToolInProgress(r.tool, root) : describeTool(r.tool, root);
            const v = TOOL_VALUE[r.tool.status];
            return (
              <div key={id} data-row={id}>
                <Line label={`${clockTime(r.ts)} · ${d.verb} ${d.target}`.trim()} detail={r.tool.parentToolUseId ? 'inside a delegated task' : undefined} value={v.text} cls={v.cls} onClick={() => setOpen(isOpen ? null : id)} />
                {isOpen ? (
                  <div className="activity-detail">
                    <ToolStep tool={r.tool} root={root} compact />
                  </div>
                ) : null}
              </div>
            );
          }
          const e = r.entry!;
          return (
            <div key={id} data-row={id}>
              <Line label={`${clockTime(r.ts)} · ${e.label}`} value={ENTRY_KIND[e.kind]} cls={e.level === 'error' ? 'fail' : e.level === 'warning' ? 'warn' : ''} onClick={e.detail ? () => setOpen(isOpen ? null : id) : undefined} />
              {isOpen && e.detail ? (
                <div className="activity-detail">
                  <pre className="raw">{e.detail}</pre>
                </div>
              ) : null}
            </div>
          );
        })}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Changes

interface GitStatus {
  isRepo: boolean;
  branch?: string;
  files: { path: string; status: string; staged: boolean }[];
}
const LETTER: Record<string, string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflicted: '!', other: '·' };

function ChangesView({ state }: { state: SessionState }) {
  const projectId = useStore((s) => s.projectId)!;
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const [git, setGit] = useState<GitStatus | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const root = project?.path ?? '';
  const touched = Object.entries(state.touchedFiles);
  const touchedRel = new Set(touched.map(([p]) => shortPath(p, root)));
  const load = () => void api<GitStatus>(`/projects/${projectId}/git`).then(setGit, () => setGit(null));
  useEffect(load, [projectId, state.lastTurn?.ts, touched.length]);

  return (
    <>
      <Card title={`Edited by Claude in this session${touched.length ? ` · ${touched.length}` : ''}`}>
        {touched.length === 0 ? <p className="small">None yet.</p> : null}
        {touched.map(([p, info]) => {
          const rel = shortPath(p, root);
          const inTree = !!git?.files.some((f) => f.path === rel);
          return (
            <div key={p}>
              <button className="file-line" disabled={!inTree} onClick={() => setOpen(open === rel ? null : rel)} title={inTree ? 'Show diff' : 'No uncommitted changes'}>
                <span className="st" />
                <span className="p">{rel}</span>
                <span className="mark">
                  {info.tool}
                  {info.count > 1 ? ` ×${info.count}` : ''}
                </span>
              </button>
              {open === rel ? <Diff projectId={projectId} path={rel} /> : null}
            </div>
          );
        })}
        <p className="notice">Observed from Edit and Write tool calls. Files changed by shell commands appear only in the working tree below.</p>
      </Card>
      <Card
        title={git?.isRepo ? `Working tree${git.branch ? ` · ${git.branch}` : ''} · ${git.files.length} file${git.files.length === 1 ? '' : 's'}` : 'Working tree'}
        aside={
          <button className="icon-button" style={{ width: 24, height: 24 }} title="Refresh" aria-label="Refresh" onClick={load}>
            <RefreshCw size={12} />
          </button>
        }
      >
        {git && !git.isRepo ? <p className="small">This project is not a git repository.</p> : null}
        {git?.isRepo && git.files.length === 0 ? <p className="small">No uncommitted changes.</p> : null}
        {git?.files.map((f) => (
          <div key={f.path}>
            <button className="file-line" onClick={() => setOpen(open === f.path ? null : f.path)}>
              <span className={`st ${LETTER[f.status] ?? ''}`}>{LETTER[f.status] ?? '·'}</span>
              <span className="p">{f.path}</span>
              {touchedRel.has(f.path) ? <span className="mark">this session</span> : null}
            </button>
            {open === f.path ? <Diff projectId={projectId} path={f.path} /> : null}
          </div>
        ))}
        <p className="notice">Read-only. Factory never changes your files.</p>
      </Card>
    </>
  );
}

function Diff({ projectId, path }: { projectId: string; path: string }) {
  const [diff, setDiff] = useState<{ diff: string; truncated: boolean } | null>(null);
  useEffect(() => {
    void api<{ diff: string; truncated: boolean }>(`/projects/${projectId}/git/diff?path=${encodeURIComponent(path)}`).then(setDiff, () => setDiff({ diff: 'Could not load the diff.', truncated: false }));
  }, [projectId, path]);
  if (!diff) return null;
  if (!diff.diff.trim()) return <p className="notice">No differences.</p>;
  return (
    <div className="code tall">
      {diff.diff.split('\n').map((l, i) => (
        <span key={i} className={`line ${l.startsWith('+') && !l.startsWith('+++') ? 'diffadd' : l.startsWith('-') && !l.startsWith('---') ? 'diffdel' : l.startsWith('@@') ? 'diffhunk' : ''}`}>
          {l || ' '}
        </span>
      ))}
      {diff.truncated ? <span className="line diffhunk">… diff truncated</span> : null}
    </div>
  );
}

// ------------------------------------------------------------------ Artifacts & project files

const DOC_EXT = /\.(md|mdx|txt|html?|json|ya?ml|csv|log|xml|rst|adoc)$/i;

function useConfigFiles(projectId: string | null) {
  const [files, setFiles] = useState<{ path: string; kind: string }[] | null>(null);
  useEffect(() => {
    if (projectId) void api<{ path: string; kind: string }[]>(`/projects/${projectId}/config`).then(setFiles, () => setFiles([]));
  }, [projectId]);
  return files;
}

function FileItem({ title, meta, onClick }: { title: string; meta?: ReactNode; onClick: () => void }) {
  return (
    <button className="item" onClick={onClick}>
      <FileText size={14} />
      <span>
        <span className="item-title">{title}</span>
        {meta ? <small className="small">{meta}</small> : null}
      </span>
    </button>
  );
}

function ArtifactsView({ state }: { state: SessionState }) {
  const projectId = useStore((s) => s.projectId)!;
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const [viewing, setViewing] = useState<string | null>(null);
  const config = useConfigFiles(projectId);
  const root = project?.path ?? '';
  const declared = Object.values(state.components).filter((c): c is VizComponent<'artifact'> => c.type === 'artifact');
  const declaredPaths = new Set(declared.map((c) => (c.payload as ArtifactPayload).path));
  const written = state.items
    .filter((i): i is Tool => i.kind === 'tool' && EDIT_TOOLS.has(i.name) && i.status === 'success')
    .map((t) => shortPath((t.input as { file_path?: string })?.file_path, root))
    .filter((p, i, all) => p && DOC_EXT.test(p) && all.indexOf(p) === i && !declaredPaths.has(p));

  if (viewing) return <FileViewer projectId={projectId} path={viewing} onBack={() => setViewing(null)} />;
  return (
    <>
      <Card title="Session artifacts">
        {declared.length === 0 && written.length === 0 ? <p className="small">Documents Claude writes in this session, and files referenced through artifact events, appear here.</p> : null}
        {declared.map((c) => {
          const a = c.payload as ArtifactPayload;
          return (
            <FileItem
              key={c.id}
              title={a.title ?? a.path}
              meta={
                <>
                  {a.kind !== 'other' ? `${a.kind} · ` : ''}
                  {a.title ? `${a.path} · ` : ''}
                  <EvidenceLabel evidence={c.evidence} source={c.source} />
                </>
              }
              onClick={() => setViewing(a.path)}
            />
          );
        })}
        {written.map((p) => (
          <FileItem key={p} title={p} meta={<EvidenceLabel evidence="observed" source={{ kind: 'claude-code', name: 'written in this session' }} />} onClick={() => setViewing(p)} />
        ))}
      </Card>
      <Card title="Project configuration">
        {config?.length === 0 ? <p className="small">No Claude Code configuration files in this project.</p> : null}
        {config?.map((f) => <FileItem key={f.path} title={f.path} meta={f.kind} onClick={() => setViewing(f.path)} />)}
        <p className="notice">Configuration stays in the project, not in the UI.</p>
      </Card>
    </>
  );
}

function ProjectFilesView() {
  const projectId = useStore((s) => s.projectId)!;
  const [viewing, setViewing] = useState<string | null>(null);
  const config = useConfigFiles(projectId);
  if (viewing) return <FileViewer projectId={projectId} path={viewing} onBack={() => setViewing(null)} />;
  return (
    <Card title="Production system">
      <p className="small">The project’s Claude Code configuration, read-only. Factory observes these files and never changes them.</p>
      <div style={{ marginTop: 8 }}>
        {config?.length === 0 ? <p className="small">No CLAUDE.md, settings, skills, commands or MCP configuration found.</p> : null}
        {config?.map((f) => <FileItem key={f.path} title={f.path} meta={f.kind} onClick={() => setViewing(f.path)} />)}
      </div>
    </Card>
  );
}

function ObservationsView() {
  const projectId = useStore((s) => s.projectId);
  const version = useStore((s) => s.observationsVersion);
  const sessions = useStore((s) => s.sessions);
  const [list, setList] = useState<{ id: string; timestamp: string; note: string; sessionId?: string; ref?: { kind: string; label?: string } }[] | null>(null);
  useEffect(() => {
    if (projectId) void api<NonNullable<typeof list>>(`/observations?projectId=${projectId}`).then(setList, () => setList([]));
  }, [projectId, version]);
  return (
    <Card title="Observations">
      {list?.length === 0 ? <p className="small">No observations yet. Flag a problem to capture it for later improvement.</p> : null}
      {list?.map((o) => {
        const session = sessions.find((s) => s.sessionId === o.sessionId)?.title;
        return (
          <div key={o.id} className="observation">
            <div className="meta">
              {new Date(o.timestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              {session ? ` · ${session}` : ''}
              {o.ref?.label && o.ref.kind !== 'session' ? ` · ${o.ref.label}` : ''}
            </div>
            <div className="note">{o.note}</div>
          </div>
        );
      })}
      <p className="notice">Stored locally in ~/.factory/observations.jsonl.</p>
    </Card>
  );
}

function FileViewer({ projectId, path, onBack }: { projectId: string; path: string; onBack: () => void }) {
  const [file, setFile] = useState<{ path: string; size: number; binary: boolean; truncated: boolean; content: string; isDirectory: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState(false);
  useEffect(() => {
    void api<NonNullable<typeof file>>(`/projects/${projectId}/file?path=${encodeURIComponent(path)}`).then(setFile, (e) => setError(e.message));
  }, [projectId, path]);
  const isMd = /\.mdx?$/i.test(path);
  return (
    <section className="card">
      <div className="flex between">
        <button className="secondary tiny" onClick={onBack}>
          <ArrowLeft size={12} /> Back
        </button>
        {isMd && file ? (
          <button className="secondary tiny" onClick={() => setSource(!source)}>
            {source ? 'Rendered' : 'Source'}
          </button>
        ) : null}
      </div>
      <div className="file-title">{file?.path ?? path}</div>
      {error ? <p className="form-error">{error}</p> : null}
      {file?.isDirectory ? <p className="small">This is a folder.</p> : null}
      {file?.binary ? <p className="small">Binary file ({file.size.toLocaleString()} bytes) — not shown.</p> : null}
      {file && !file.binary && !file.isDirectory ? isMd && !source ? <Markdown text={file.content} className="file-markdown" /> : <CodeBlock code={file.content} language={languageFor(path)} /> : null}
      {file?.truncated ? <p className="notice">Showing the first 1 MB.</p> : null}
    </section>
  );
}
