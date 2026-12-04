import { ArrowDown, Copy, ExternalLink, FileText, Flag, LoaderCircle, X } from 'lucide-react';
import { MermaidDiagram } from '../Mermaid';
import { useEffect, useState, type ReactNode } from 'react';
import { KIND_LABEL, STATUS_LABEL, type ArtifactDetail, type Experiment, type Observation, type SessionLink } from '../../../shared/system';
import { api } from '../../lib/api';
import { clockTime, languageFor, relativeTime } from '../../lib/format';
import { createObservation, goToArtifact, goToObservation, goToSession, selectSystem, startArtifactSession, toast, useStore } from '../../lib/store';
import { CodeBlock, Markdown } from '../Markdown';

type Detail = ArtifactDetail & { observations: Observation[]; experiments: Experiment[]; sessions: SessionLink[] };

const REPORTABLE = new Set(['skill', 'command', 'hook', 'settings', 'mcp-server', 'plugin']);

export function ArtifactInspector({ artifactId }: { artifactId: string }) {
  const projectId = useStore((s) => s.projectId)!;
  const version = useStore((s) => s.system.version);
  const selection = useStore((s) => s.system.selection);
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'investigate' | 'improve' | null>(null);
  const [rendered, setRendered] = useState(true);
  const [file, setFile] = useState<{ path: string; content: string; binary: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    setFile(null);
    void api<Detail>(`/projects/${projectId}/system/artifacts/${encodeURIComponent(artifactId)}`).then(
      (r) => alive && setD(r),
      (e) => alive && (setError(e.message), setD(null)),
    );
    return () => {
      alive = false;
    };
  }, [projectId, artifactId, version]);

  async function start(intent: 'investigate' | 'improve') {
    setBusy(intent);
    try {
      await startArtifactSession(artifactId, intent);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function newObservation() {
    if (!d) return;
    const o = await createObservation({ title: `About ${d.artifact.name}`, source: 'other', artifacts: [artifactId] });
    goToObservation(o.id);
  }

  async function openFile(path: string) {
    try {
      const r = await api<{ path: string; content: string; binary: boolean }>(`/projects/${projectId}/system/artifacts/${encodeURIComponent(artifactId)}/file?path=${encodeURIComponent(path)}`);
      setFile(r);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  const close = () => selectSystem(selection, null);
  if (error) {
    return (
      <aside className="inspector">
        <div className="inspector-head flex between">
          <h2>Artifact</h2>
          <button className="icon-button" aria-label="Close" onClick={close}>
            <X size={14} />
          </button>
        </div>
        <div className="panel">
          <p className="form-error">{error}</p>
        </div>
      </aside>
    );
  }
  if (!d) {
    return (
      <aside className="inspector">
        <div className="panel empty">
          <LoaderCircle size={16} className="spin" />
        </div>
      </aside>
    );
  }
  const a = d.artifact;
  const declared = d.relationships.filter((r) => r.evidence === 'declared');
  const observedRel = d.relationships.filter((r) => r.evidence === 'observed');

  return (
    <aside className="inspector artifact-inspector" aria-label={`${a.name} details`}>
      <div className="inspector-head">
        <div className="flex between">
          <span className="eyebrow muted">
            {KIND_LABEL[a.kind]} · {a.scopeLabel}
          </span>
          <button className="icon-button" style={{ width: 24, height: 24 }} aria-label="Close" onClick={close}>
            <X size={14} />
          </button>
        </div>
        <h2 className="artifact-title">{a.name}</h2>
        {a.description ? <p className="lead">{a.description}</p> : null}
      </div>
      <div className="panel">
        <section className="card">
          <button className="primary wide" disabled={!!busy} onClick={() => void start('investigate')}>
            {busy === 'investigate' ? <LoaderCircle size={14} className="spin" /> : null} Investigate with Claude
          </button>
          <button className="secondary bordered" style={{ width: '100%', marginTop: 8 }} disabled={!!busy} onClick={() => void start('improve')}>
            {busy === 'improve' ? <LoaderCircle size={14} className="spin" /> : null} Improve with Claude
          </button>
          <p className="notice">Starts a Claude Code session in Plan mode with this artifact{d.observations.length ? ' and its observations' : ''} as context. Nothing changes until you approve a plan.</p>
        </section>

        <section className="card">
          <h3>Where it lives</h3>
          {a.displayPath ? (
            <div className="path-row">
              <code>{a.displayPath}</code>
              <span className="path-actions">
                <button className="icon-button" style={{ width: 24, height: 24 }} title="Copy path" aria-label="Copy path" onClick={() => void navigator.clipboard.writeText(a.path!).then(() => toast('Path copied'))}>
                  <Copy size={12} />
                </button>
                {a.readable ? (
                  <button className="icon-button" style={{ width: 24, height: 24 }} title="Open in your text editor" aria-label="Open in editor" onClick={() => void api(`/projects/${projectId}/system/artifacts/${encodeURIComponent(artifactId)}/open`, { method: 'POST' }).catch((e) => toast(e.message, 'error'))}>
                    <ExternalLink size={12} />
                  </button>
                ) : null}
              </span>
            </div>
          ) : null}
          <Line label="Scope" value={a.scopeLabel} />
          {a.loadNote ? <Line label="When it applies" value={a.loadNote} /> : null}
          {a.facts.map((f) => (
            <Line key={f.label + f.value} label={f.label} value={f.value} />
          ))}
          <p className="notice">
            <span className={`evidence ${a.basis === 'declared' ? 'evidence-declared' : 'evidence-inferred'}`}>{a.basis === 'declared' ? 'Declared' : 'Inferred'}</span>{' '}
            {a.basis === 'declared' ? 'Found where Claude Code loads configuration from.' : 'Found by file naming conventions; Claude Code does not load it as configuration.'}
          </p>
          {REPORTABLE.has(a.kind) ? (
            d.reported ? (
              <p className="notice">
                <span className={`evidence ${d.reported.status === 'reported' ? 'evidence-observed' : ''}`}>{d.reported.status === 'reported' ? 'Observed' : 'Not reported'}</span> {d.reported.detail} · read {relativeTime(Date.parse(d.reported.capturedAt)).toLowerCase()}
              </p>
            ) : (
              <p className="notice">
                Whether Claude Code actually loads it is not checked yet.{' '}
                <button className="link" onClick={() => selectSystem('engine')}>
                  Read the effective configuration
                </button>
              </p>
            )
          ) : null}
        </section>

        {d.procedure ? (
          <section className="card">
            <h3>{d.procedure.shape}</h3>
            <ol className="procedure">
              {d.procedure.steps.map((s, i) => (
                <li key={s.label} className={`procedure-step basis-${s.basis}`}>
                  <span className="procedure-label">
                    {s.label}
                    <span className={`evidence ${s.basis === 'observed' ? 'evidence-observed' : s.basis === 'declared' ? 'evidence-declared' : ''}`}>{s.basis === 'unknown' ? 'Unknown' : s.basis === 'observed' ? 'Observed' : 'Declared'}</span>
                  </span>
                  <span className="procedure-value">{s.value ?? 'Unknown — not stated in the source'}</span>
                  {i < d.procedure!.steps.length - 1 ? <ArrowDown size={12} className="procedure-arrow" /> : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <section className="card">
          <h3>Relationships</h3>
          {declared.length === 0 && observedRel.length === 0 ? <p className="small">No relationships are declared in its source, and none were observed in sessions Vactory has seen.</p> : null}
          {declared.length ? <p className="section-label" style={{ margin: '0 0 4px' }}>Declared in files</p> : null}
          {declared.map((r, i) => (
            <RelLine key={i} label={`${r.direction === 'out' ? '' : ''}${r.how} ${r.label}`} onClick={r.artifactId ? () => goToArtifact(r.artifactId!) : r.path ? () => void openFile(r.path!) : undefined} />
          ))}
          {observedRel.length ? <p className="section-label" style={{ margin: '10px 0 4px' }}>Observed in sessions</p> : null}
          {observedRel.map((r, i) => (
            <RelLine key={i} label={`${r.how} “${r.label}”`} />
          ))}
          <p className="notice">Relationships that are neither declared nor observed are unknown; Vactory does not infer them.</p>
        </section>

        {d.observed.length ? (
          <section className="card">
            <h3>Observed use</h3>
            {d.observed.map((o, i) => (
              <button key={i} className="statusline" onClick={() => void goToSession(o.sessionId)}>
                <span className="label">
                  <span>{o.what}</span>
                  <span className="detail">
                    {clockTime(o.at)} · {o.sessionTitle ?? o.sessionId.slice(0, 8)}
                  </span>
                </span>
                {o.outcome ? <span className={`value ${o.outcome === 'ok' ? 'check' : o.outcome === 'error' ? 'fail' : 'warn'}`}>{o.outcome === 'ok' ? 'OK' : o.outcome === 'error' ? 'Failed' : 'Blocked'}</span> : null}
              </button>
            ))}
          </section>
        ) : null}

        <section className="card">
          <div className="card-head">
            <h3>Observations & improvements</h3>
            <button className="link" onClick={() => void newObservation()}>
              New observation
            </button>
          </div>
          {d.observations.length + d.experiments.length + d.sessions.length === 0 ? <p className="small">None linked yet.</p> : null}
          {d.observations.map((o) => (
            <button key={o.id} className="statusline" onClick={() => goToObservation(o.id)}>
              <span className="label">
                <span>
                  <Flag size={11} /> {o.title}
                </span>
              </span>
              <span className="value">{STATUS_LABEL[o.status]}</span>
            </button>
          ))}
          {d.experiments.map((e) => (
            <button key={e.id} className="statusline" onClick={() => goToObservation(e.observationId)}>
              <span className="label">
                <span>{e.change}</span>
                <span className="detail">Experiment · {relativeTime(Date.parse(e.createdAt)).toLowerCase()}</span>
              </span>
              <span className="value">{experimentState(e)}</span>
            </button>
          ))}
          {d.sessions.map((s) => (
            <button key={s.sessionId} className="statusline" onClick={() => void goToSession(s.sessionId)}>
              <span className="label">
                <span>{s.purpose === 'improve-artifact' ? 'Improvement session' : 'Investigation session'}</span>
                <span className="detail">{relativeTime(Date.parse(s.createdAt))}</span>
              </span>
              <span className="value">Open ↗</span>
            </button>
          ))}
        </section>

        {d.source ? (
          <section className="card">
            <div className="card-head">
              <h3>Source{d.source.redacted ? ' · secrets hidden' : ''}</h3>
              {d.source.format === 'markdown' ? (
                <button className="link" onClick={() => setRendered(!rendered)}>
                  {rendered ? 'Show source' : 'Show rendered'}
                </button>
              ) : null}
            </div>
            {d.source.format === 'markdown' && rendered ? <Markdown text={d.source.text} className="file-markdown" /> : <CodeBlock code={d.source.text} language={d.source.format === 'json' ? 'json' : languageFor(a.path ?? '')} />}
            {d.source.truncated ? <p className="notice">Showing the first 512 KB.</p> : null}
          </section>
        ) : !a.readable ? (
          <section className="card">
            <h3>Source</h3>
            <p className="small">This lives in a file that also holds private data, so Vactory does not show it.</p>
          </section>
        ) : null}

        {d.files.length ? (
          <section className="card">
            <h3>Supporting files · {d.files.length}</h3>
            {d.files.map((f) => (
              <button key={f.path} className="item" onClick={() => void openFile(f.path)}>
                <FileText size={13} />
                <span className="item-title">{f.name}</span>
                {f.referenced ? <span className="evidence evidence-declared">Referenced</span> : null}
              </button>
            ))}
          </section>
        ) : null}

        {file ? (
          <section className="card">
            <div className="card-head">
              <h3 style={{ overflowWrap: 'anywhere' }}>{file.path.split('/').slice(-2).join('/')}</h3>
              <button className="link" onClick={() => setFile(null)}>
                Close
              </button>
            </div>
            {file.binary ? <p className="small">Binary file — not shown.</p> : /\.mdx?$/i.test(file.path) ? <Markdown text={file.content} className="file-markdown" /> : /\.(mmd|mermaid)$/i.test(file.path) ? <MermaidDiagram code={file.content} /> : <CodeBlock code={file.content} language={languageFor(file.path)} />}
          </section>
        ) : null}
      </div>
    </aside>
  );
}

export function experimentState(e: Experiment): string {
  if (e.decision) return e.decision === 'retain' ? 'Retained' : e.decision === 'adjust' ? 'Adjusting' : 'Reverted';
  return e.result ? 'Evaluated' : 'Proposed';
}

function Line({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="statusline">
      <span className="label">
        <span className="detail">{label}</span>
        <span>{value}</span>
      </span>
    </div>
  );
}

function RelLine({ label, onClick }: { label: string; onClick?: () => void }) {
  return onClick ? (
    <button className="statusline" onClick={onClick}>
      <span className="label">
        <span>{label}</span>
      </span>
      <span className="value">↗</span>
    </button>
  ) : (
    <div className="statusline">
      <span className="label">
        <span>{label}</span>
      </span>
    </div>
  );
}
