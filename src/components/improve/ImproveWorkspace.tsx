import { Flag, GitCommitHorizontal, LoaderCircle, Paperclip, Plus, SquarePen, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useClock } from '../../lib/clock';
import { KIND_LABEL, PROCESS_POINTS, SOURCE_LABEL, STATUS_LABEL, STATUSES, type Artifact, type Experiment, type Observation } from '../../../shared/system';
import { toPayload } from '../../lib/attachments';
import { relativeTime } from '../../lib/format';
import { AttachmentList, usePendingFiles } from '../Attachments';
import { newTicket } from '../../lib/newTicket';
import {
  createExperiment,
  createObservation,
  goToArtifact,
  goToSession,
  investigateObservation,
  loadImprove,
  loadSystem,
  patchExperiment,
  patchObservation,
  selectObservation,
  setState,
  toast,
  useStore,
} from '../../lib/store';
import { CreatedTickets } from '../NewTicket';
import { experimentState } from '../system/ArtifactInspector';
import { ListPane } from '../Sidebar';

export function ImproveWorkspace() {
  useClock();
  const imp = useStore((s) => s.improve);
  const hasInventory = useStore((s) => !!s.system.inventory);

  useEffect(() => {
    void loadImprove();
    if (!hasInventory) void loadSystem();
  }, []);

  const list = imp.filter === 'open' ? imp.observations.filter((o) => o.status !== 'closed') : imp.observations;
  const selected = imp.observations.find((o) => o.id === imp.selectedId) ?? null;

  return (
    <div className={`layout ${selected && !imp.creating ? '' : 'inspector-hidden'}`} style={{ '--inspector-width': '400px' } as CSSProperties}>
      <ListPane>
        <button className="new-session" onClick={() => selectObservation(null, true)}>
          <Plus size={15} strokeWidth={2.2} /> New observation
        </button>
        <section>
          <div className="flex between" style={{ margin: '0 4px 7px 10px' }}>
            <p className="section-label" style={{ margin: 0 }}>
              Observations
            </p>
            <div className="mini-tabs" role="tablist">
              {(['open', 'all'] as const).map((f) => (
                <button key={f} role="tab" aria-selected={imp.filter === f} className={imp.filter === f ? 'active' : ''} onClick={() => setState((s) => ({ improve: { ...s.improve, filter: f } }))}>
                  {f === 'open' ? 'Open' : 'All'}
                </button>
              ))}
            </div>
          </div>
          {imp.error ? <p className="sidebar-note form-error">{imp.error}</p> : null}
          {imp.loaded && list.length === 0 ? <p className="sidebar-note">{imp.filter === 'open' ? 'No open observations.' : 'No observations yet.'} Flag one while working, or add one from QA, review or production.</p> : null}
          {list.map((o) => (
            <button key={o.id} className={`item ${o.id === imp.selectedId && !imp.creating ? 'active' : ''}`} onClick={() => selectObservation(o.id)}>
              <i className={`status-dot ${o.status === 'closed' ? '' : o.status === 'observed' ? 'amber' : 'blue'}`} />
              <span>
                <span className="item-title">{o.title}</span>
                <small className="small">
                  {STATUS_LABEL[o.status]} · {SOURCE_LABEL[o.source]} · {relativeTime(Date.parse(o.createdAt)).toLowerCase()}
                </small>
              </span>
            </button>
          ))}
        </section>
      </ListPane>
      <main className="main">
        <div className="system-scroll">
          <div className="system-inner narrow">
            {imp.creating ? <CaptureForm /> : selected ? <ObservationDetail key={selected.id} o={selected} /> : <ImproveIntro count={imp.observations.length} />}
          </div>
        </div>
      </main>
      {selected && !imp.creating ? <ImproveInspector key={selected.id} o={selected} /> : null}
    </div>
  );
}

function ImproveIntro({ count }: { count: number }) {
  return (
    <div className="empty" style={{ height: 'auto', paddingTop: '10vh' }}>
      <h2>Work on how the work gets done</h2>
      <p>Observe → investigate → experiment → evaluate → learn.</p>
      <p className="small" style={{ maxWidth: 460 }}>
        An observation is a signal that something about the production system may deserve a closer look. Not every defect means the system should change; investigate first, then decide.
      </p>
      <button className="primary" style={{ marginTop: 8 }} onClick={() => selectObservation(null, true)}>
        New observation
      </button>
      {count ? <p className="small">Or choose one of the {count} observations on the left.</p> : null}
    </div>
  );
}

// ------------------------------------------------------------------ capture

function CaptureForm() {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState<keyof typeof SOURCE_LABEL>('other');
  const [detectedIn, setDetectedIn] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const o = await createObservation({ title, description: description.trim() || undefined, source, detectedIn: detectedIn.trim() || undefined, evidence: evidence.trim() || undefined });
      selectObservation(o.id);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="capture" onSubmit={(e) => (e.preventDefault(), void save())}>
      <h1>New observation</h1>
      <p className="small">Capture it quickly; details can come later during investigation.</p>
      <label className="field-label">What did you notice?</label>
      <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Claude ran the specs with the wrong command again" />
      <label className="field-label">Details (optional)</label>
      <textarea className="field" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What happened, in your words" />
      <div className="capture-row">
        <div>
          <label className="field-label">Source</label>
          <select className="field-select" value={source} onChange={(e) => setSource(e.target.value as keyof typeof SOURCE_LABEL)}>
            {Object.entries(SOURCE_LABEL)
              .filter(([k]) => k !== 'factory-session')
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label className="field-label">Detected during (optional)</label>
          <input list="process-points" value={detectedIn} onChange={(e) => setDetectedIn(e.target.value)} placeholder="e.g. QA" />
          <datalist id="process-points">
            {PROCESS_POINTS.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>
      </div>
      <label className="field-label">Evidence (optional)</label>
      <textarea className="field" rows={2} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Links, ticket numbers, logs, test output" />
      <div className="sheet-actions">
        <button type="button" className="secondary" onClick={() => selectObservation(null)}>
          Cancel
        </button>
        <button className="primary" disabled={busy || !title.trim()}>
          Save observation
        </button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ detail

/** A text field that saves itself when you leave it. */
function AutoField({ label, tag, value, placeholder, rows = 2, onSave }: { label: string; tag?: ReactNode; value?: string; placeholder: string; rows?: number; onSave: (v: string) => Promise<unknown> }) {
  const [v, setV] = useState(value ?? '');
  const [saved, setSaved] = useState(false);
  const last = useRef(value ?? '');
  useEffect(() => {
    setV(value ?? '');
    last.current = value ?? '';
  }, [value]);
  return (
    <div className="auto-field">
      <label className="field-label">
        {label}
        {tag}
        {saved ? <span className="saved">Saved</span> : null}
      </label>
      <textarea
        className="field"
        rows={rows}
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onBlur={async () => {
          if (v === last.current) return;
          try {
            await onSave(v);
            last.current = v;
            setSaved(true);
            setTimeout(() => setSaved(false), 1500);
          } catch (err) {
            toast((err as Error).message, 'error');
          }
        }}
      />
    </div>
  );
}

/**
 * Investigate with Claude, with files for its first message: logs, Slack exports, screenshots, PDFs.
 * They go to Claude as attachments and are not kept by Vactory, so they are added here, each time.
 */
function InvestigateWithFiles({ busy, onInvestigate }: { busy: boolean; onInvestigate: (files: ReturnType<typeof usePendingFiles>['files']) => void }) {
  const pending = usePendingFiles();
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={`investigate-files ${dragging ? 'dropping' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        void pending.add([...e.dataTransfer.files]);
      }}
    >
      <div className="detail-actions">
        <button className="primary" disabled={busy || pending.reading > 0} onClick={() => onInvestigate(pending.files)}>
          {busy ? <LoaderCircle size={14} className="spin" /> : null} Investigate with Claude
        </button>
        <span className="small">
          Starts a session in Plan mode with this observation (all of it), its linked artifacts{pending.files.length ? ' and the files below' : ''}. Claude looks at the production system, not just the defect, separates facts from hypotheses, and proposes changes for you to approve.
        </span>
      </div>
      <AttachmentList files={pending.files} reading={pending.reading} onRemove={(f) => pending.remove(f.id)} />
      <div className="flex">
        <button className="secondary bordered tiny" onClick={() => picker.current?.click()}>
          <Paperclip size={12} /> Attach files
        </button>
        <span className="small">Logs, Slack exports, screenshots or PDFs, for the investigation. Drop them here. They go to Claude with its first message; Vactory keeps no copy.</span>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void pending.add([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}

const Hyp = () => <span className="tag-hyp">Hypothesis</span>;
const Yours = () => <span className="tag-human">Your evaluation</span>;

function ObservationDetail({ o }: { o: Observation }) {
  const [title, setTitle] = useState(o.title);
  const [busy, setBusy] = useState(false);
  const save = (patch: Record<string, unknown>) => patchObservation(o.id, patch);
  const inv = (k: string) => (v: string) => save({ investigation: { [k]: v || undefined } });
  const top = (k: string) => (v: string) => save({ [k]: v || undefined });

  async function investigate(files: Parameters<typeof toPayload>[0][] = []) {
    setBusy(true);
    try {
      await investigateObservation(o.id, files.map(toPayload));
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="observation-detail">
      <div className="eyebrow muted">
        <Flag size={11} /> {SOURCE_LABEL[o.source]} · {new Date(o.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
        {o.detectedIn ? ` · detected during ${o.detectedIn}` : ''}
      </div>
      <input
        className="title-input"
        value={title}
        aria-label="Title"
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => title.trim() && title !== o.title && void save({ title: title.trim() })}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      {o.ref?.sessionId ? (
        <button className="subtle-link" onClick={() => void goToSession(o.ref!.sessionId!)}>
          Flagged in a session{o.ref.label ? `: “${o.ref.label.slice(0, 80)}”` : ''} ↗
        </button>
      ) : null}

      <div className="status-row" role="radiogroup" aria-label="Status">
        {STATUSES.map((s) => (
          <button key={s} role="radio" aria-checked={o.status === s} className={o.status === s ? 'active' : ''} onClick={() => void save({ status: s })}>
            {STATUS_LABEL[s]}
          </button>
        ))}
      </div>
      {o.status === 'closed' ? <AutoField label="Why it was closed" value={o.closedReason} placeholder="e.g. Isolated occurrence; no change to the system needed" onSave={top('closedReason')} rows={1} /> : null}

      <InvestigateWithFiles key={o.id} busy={busy} onInvestigate={(files) => void investigate(files)} />
      <div className="flex">
        <button className="secondary bordered tiny" onClick={() => newTicket({ source: { kind: 'observation', observationId: o.id }, from: `Observation: ${o.title}` })}>
          <SquarePen size={12} /> Create ticket
        </button>
        <span className="small">If it turns out to be work on the product, not on how the work gets done.</span>
        <CreatedTickets match={(s) => s.kind === 'observation' && s.observationId === o.id} />
      </div>

      <section className="detail-section">
        <h2>Observation</h2>
        <AutoField label="What was observed" value={o.description} placeholder="What happened, in your words" onSave={top('description')} rows={3} />
        <AutoField label="Evidence" value={o.evidence} placeholder="What supports our understanding: links, logs, test output, examples" onSave={top('evidence')} />
        <AutoField label="Detected during" value={o.detectedIn} placeholder="Where in the process it was noticed (e.g. code review, QA)" onSave={top('detectedIn')} rows={1} />
      </section>

      <section className="detail-section">
        <h2>Investigation</h2>
        <p className="small">Fill in what you learn, when you learn it. Nothing here is filled in automatically.</p>
        <AutoField label="Actual condition" value={o.investigation.actual} placeholder="What actually happened" onSave={inv('actual')} />
        <AutoField label="Expected or target condition" value={o.investigation.expected} placeholder="What should have happened" onSave={inv('expected')} />
        <AutoField label="Potential cause" tag={<Hyp />} value={o.investigation.cause} placeholder="What might explain the deviation" onSave={inv('cause')} />
        <AutoField label="Where it may have originated" tag={<Hyp />} value={o.investigation.originatedIn} placeholder="Can differ from where it was detected: intent, spec, instructions, a skill, a missing check…" onSave={inv('originatedIn')} rows={1} />
        <AutoField label="Proposed experiment" value={o.investigation.experiment} placeholder="What change could we try?" onSave={inv('experiment')} />
        <AutoField label="Evaluation method" value={o.investigation.evaluation} placeholder="How will we know whether the change helped?" onSave={inv('evaluation')} />
        <AutoField label="Result" tag={<Yours />} value={o.investigation.result} placeholder="What happened after the change" onSave={inv('result')} />
        <AutoField label="Learning" value={o.investigation.learning} placeholder="What did we learn?" onSave={inv('learning')} />
      </section>
    </article>
  );
}

// ------------------------------------------------------------------ inspector: artifacts, experiments, sessions

function ImproveInspector({ o }: { o: Observation }) {
  const inventory = useStore((s) => s.system.inventory);
  // Select stable arrays and derive locally: a selector returning a new array each time makes React re-render forever.
  const allExperiments = useStore((s) => s.improve.experiments);
  const allSessions = useStore((s) => s.improve.sessions);
  const experiments = useMemo(() => allExperiments.filter((e) => e.observationId === o.id), [allExperiments, o.id]);
  const sessionLinks = useMemo(() => allSessions.filter((x) => x.observationId === o.id), [allSessions, o.id]);
  const [picking, setPicking] = useState(false);
  const [recording, setRecording] = useState(false);
  const byId = new Map((inventory?.artifacts ?? []).map((a) => [a.id, a]));

  return (
    <aside className="inspector" aria-label="Observation links">
      <div className="inspector-head">
        <h2>Production system</h2>
        <p className="small">The artifacts this might involve, and experiments to improve them.</p>
      </div>
      <div className="panel">
        <section className="card">
          <div className="card-head">
            <h3>Affected artifacts</h3>
            <button className="link" onClick={() => setPicking(!picking)}>
              {picking ? 'Done' : 'Link artifact'}
            </button>
          </div>
          {o.artifacts.length === 0 && !picking ? <p className="small">None linked. Link the CLAUDE.md, skill, rule or hook this might involve.</p> : null}
          {o.artifacts.map((id) => {
            const a = byId.get(id);
            return (
              <div key={id} className="statusline">
                <button className="label link-like" onClick={() => a && goToArtifact(id)} disabled={!a}>
                  <span>{a ? a.name : 'No longer found in the configuration'}</span>
                  <span className="detail">{a ? `${KIND_LABEL[a.kind]} · ${a.scopeLabel}` : id}</span>
                </button>
                <button className="icon-button" style={{ width: 22, height: 22 }} aria-label="Unlink" title="Unlink" onClick={() => void patchObservation(o.id, { artifacts: o.artifacts.filter((x) => x !== id) })}>
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {picking ? <ArtifactPicker exclude={o.artifacts} onPick={(id) => void patchObservation(o.id, { artifacts: [...o.artifacts, id] })} /> : null}
        </section>

        <section className="card">
          <div className="card-head">
            <h3>Improvement records</h3>
            <button className="link" onClick={() => setRecording(true)}>
              Record an experiment
            </button>
          </div>
          {experiments.length === 0 && !recording ? <p className="small">No experiments yet. A proposed change is not an improvement until there is evidence it helped.</p> : null}
          {recording ? <ExperimentForm o={o} onDone={() => setRecording(false)} /> : null}
          {experiments.map((e) => (
            <ExperimentCard key={e.id} e={e} names={byId} />
          ))}
        </section>

        <section className="card">
          <h3>Investigation sessions</h3>
          {sessionLinks.length === 0 ? <p className="small">None yet. Investigate with Claude starts one.</p> : null}
          {sessionLinks.map((s) => (
            <button key={s.sessionId} className="statusline" onClick={() => void goToSession(s.sessionId)}>
              <span className="label">
                <span>Investigation session</span>
                <span className="detail">{relativeTime(Date.parse(s.createdAt))}</span>
              </span>
              <span className="value">Open ↗</span>
            </button>
          ))}
        </section>
      </div>
    </aside>
  );
}

function ArtifactPicker({ exclude, onPick }: { exclude: string[]; onPick: (id: string) => void }) {
  const inventory = useStore((s) => s.system.inventory);
  const [q, setQ] = useState('');
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    // Name matches first (prefix before substring), then kind, then path; ties keep discovery order.
    const rank = (a: Artifact) => {
      const name = a.name.toLowerCase();
      if (!t) return 0;
      if (name.startsWith(t)) return 0;
      if (name.includes(t)) return 1;
      if (KIND_LABEL[a.kind].toLowerCase().includes(t)) return 2;
      if ((a.displayPath ?? '').toLowerCase().includes(t)) return 3;
      return -1;
    };
    return (inventory?.artifacts ?? [])
      .filter((a) => !exclude.includes(a.id))
      .map((a) => ({ a, r: rank(a) }))
      .filter((m) => m.r >= 0)
      .sort((x, y) => x.r - y.r)
      .slice(0, 8)
      .map((m) => m.a);
  }, [q, inventory, exclude]);
  return (
    <div className="picker">
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search skills, CLAUDE.md, rules, hooks…" />
      {!inventory ? <p className="small">Discovering the production system…</p> : !matches.length ? <p className="small">No discovered artifact matches “{q.trim()}”.</p> : null}
      {matches.map((a) => (
        <button key={a.id} className="item" onClick={() => onPick(a.id)}>
          <span>
            <span className="item-title">{a.name}</span>
            <small className="small">
              {KIND_LABEL[a.kind]} · {a.scopeLabel}
            </small>
          </span>
        </button>
      ))}
    </div>
  );
}

function ExperimentForm({ o, onDone }: { o: Observation; onDone: () => void }) {
  const [change, setChange] = useState(o.investigation.experiment ?? '');
  const [rationale, setRationale] = useState(o.investigation.cause ? `Addresses the hypothesis: ${o.investigation.cause}` : '');
  const [expected, setExpected] = useState('');
  const [evaluationMethod, setEvaluationMethod] = useState(o.investigation.evaluation ?? '');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await createExperiment({ observationId: o.id, change, rationale: rationale || undefined, expected: expected || undefined, evaluationMethod: evaluationMethod || undefined, artifacts: o.artifacts });
      if (o.status === 'observed' || o.status === 'investigating') await patchObservation(o.id, { status: 'experimenting' });
      onDone();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="experiment-form" onSubmit={(e) => (e.preventDefault(), void save())}>
      <label className="field-label">What will change</label>
      <textarea className="field" rows={2} autoFocus value={change} onChange={(e) => setChange(e.target.value)} placeholder="e.g. Add the exact spec command to the run-specs skill" />
      <label className="field-label">Why</label>
      <textarea className="field" rows={2} value={rationale} onChange={(e) => setRationale(e.target.value)} />
      <label className="field-label">Expected improvement</label>
      <textarea className="field" rows={1} value={expected} onChange={(e) => setExpected(e.target.value)} placeholder="What should be different afterwards" />
      <label className="field-label">How it will be evaluated</label>
      <textarea className="field" rows={1} value={evaluationMethod} onChange={(e) => setEvaluationMethod(e.target.value)} placeholder="What we will look for in future sessions" />
      <p className="notice">Affects the {o.artifacts.length || 'no'} artifact{o.artifacts.length === 1 ? '' : 's'} linked to this observation.</p>
      <div className="sheet-actions">
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
        <button className="primary" disabled={busy || !change.trim()}>
          Record experiment
        </button>
      </div>
    </form>
  );
}

function ExperimentCard({ e, names }: { e: Experiment; names: Map<string, { name: string }> }) {
  const [busy, setBusy] = useState(false);
  const save = (patch: Record<string, unknown>) => patchExperiment(e.id, patch);
  return (
    <div className="experiment">
      <div className="flex between">
        <strong>{e.change}</strong>
        <span className={`small ${e.decision === 'retain' ? 'check' : e.decision === 'revert' ? 'fail' : ''}`}>{experimentState(e)}</span>
      </div>
      <p className="small">
        Recorded {relativeTime(Date.parse(e.createdAt)).toLowerCase()}
        {e.artifacts.length ? ` · ${e.artifacts.map((id) => names.get(id)?.name ?? 'missing artifact').join(', ')}` : ''}
      </p>
      {e.rationale ? <p className="small">Why: {e.rationale}</p> : null}
      {e.expected ? <p className="small">Expected: {e.expected}</p> : null}
      {e.evaluationMethod ? <p className="small">Evaluation: {e.evaluationMethod}</p> : null}
      <AutoField label="Observed result" tag={<Yours />} value={e.result} placeholder="What actually happened in later sessions?" onSave={(v) => save({ result: v || undefined })} />
      <div className="status-row small-row" role="radiogroup" aria-label="Decision">
        {(['retain', 'adjust', 'revert'] as const).map((d) => (
          <button key={d} role="radio" aria-checked={e.decision === d} className={e.decision === d ? 'active' : ''} disabled={!e.result} title={e.result ? undefined : 'Record the observed result first'} onClick={() => void save({ decision: e.decision === d ? null : d })}>
            {d === 'retain' ? 'Retain' : d === 'adjust' ? 'Adjust' : 'Revert'}
          </button>
        ))}
      </div>
      <div className="git-evidence">
        <button
          className="link"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await patchExperiment(e.id, {}, true).catch((err) => toast(err.message, 'error'));
            setBusy(false);
          }}
        >
          <GitCommitHorizontal size={12} /> {e.git ? 'Capture Git evidence again' : 'Capture Git evidence'}
        </button>
        {e.git ? (
          <div className="small">
            <p>Captured {relativeTime(Date.parse(e.git.capturedAt)).toLowerCase()}.</p>
            {e.git.commits.length ? <p>Commits since recorded: {e.git.commits.map((c) => `${c.sha} ${c.subject}`).join('; ')}</p> : <p>No commits to these files since the experiment was recorded.</p>}
            {e.git.stat ? <pre className="raw">{e.git.stat}</pre> : <p>No uncommitted changes to these files.</p>}
            {e.git.untracked.length ? <p>Not tracked by git: {e.git.untracked.map((p) => p.split('/').slice(-3).join('/')).join(', ')}</p> : null}
            {e.git.patch ? (
              <details>
                <summary>Diff{e.git.truncated ? ' (truncated)' : ''}</summary>
                <div className="code tall">
                  {e.git.patch.split('\n').map((l, i) => (
                    <span key={i} className={`line ${l.startsWith('+') && !l.startsWith('+++') ? 'diffadd' : l.startsWith('-') && !l.startsWith('---') ? 'diffdel' : ''}`}>
                      {l || ' '}
                    </span>
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
