/** "Flag observation": capture what the person noticed, tied to what they were looking at. */
import { Flag } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { setState, toast, useStore } from '../lib/store';

export type RefKind = 'session' | 'message' | 'tool' | 'abnormality' | 'component' | 'activity';
interface Target {
  kind: RefKind;
  id: string;
  label?: string;
}

let target: Target | null = null;
const listeners = new Set<() => void>();
export function flag(t: Target) {
  target = t;
  listeners.forEach((l) => l());
}

export function FlagButton({ refKind, refId, label, className }: { refKind: RefKind; refId: string; label?: string; className?: string }) {
  return (
    <button
      className={`icon-button flag-button ${className ?? ''}`.trim()}
      title="Flag observation"
      aria-label="Flag observation"
      onClick={(e) => {
        e.stopPropagation();
        flag({ kind: refKind, id: refId, label });
      }}
    >
      <Flag size={13} />
    </button>
  );
}

const KIND_LABEL: Record<RefKind, string> = {
  session: 'This session',
  message: 'Message',
  tool: 'Tool call',
  abnormality: 'Abnormality',
  component: 'Component',
  activity: 'Activity',
};

export function ObservationDialog() {
  const [t, setT] = useState<Target | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const projectId = useStore((s) => s.projectId);
  const sessionId = useStore((s) => s.activeSessionId);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const l = () => {
      setT(target);
      setNote('');
    };
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  useEffect(() => {
    if (t) ref.current?.focus();
  }, [t]);

  if (!t || !projectId) return null;
  const close = () => {
    target = null;
    setT(null);
  };
  async function save() {
    if (!note.trim()) return;
    setBusy(true);
    try {
      await api('/observations', { method: 'POST', body: { projectId, sessionId: sessionId ?? undefined, ref: { kind: t!.kind, id: t!.id, label: t!.label?.slice(0, 300) }, note } });
      toast('Observation saved');
      setState((s) => ({ observationsVersion: s.observationsVersion + 1 }));
      close();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet-backdrop" onMouseDown={close}>
      <div className="sheet" role="dialog" aria-label="Flag observation" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Flag observation</h2>
        <p className="sheet-subtitle">
          {KIND_LABEL[t.kind]}
          {t.label ? ` · ${t.label}` : ''}
        </p>
        <textarea
          ref={ref}
          className="field"
          rows={5}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What did you observe? What did you expect instead?"
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save();
          }}
        />
        <p className="sheet-hint">Saved locally to ~/.factory/observations.jsonl with the time, project, session and reference.</p>
        <div className="sheet-actions">
          <button className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !note.trim()} onClick={save}>
            Save observation
          </button>
        </div>
      </div>
    </div>
  );
}
