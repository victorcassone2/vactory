/**
 * Decision: a question that needs the person. When bound to a real Claude Code
 * request (permission prompt or AskUserQuestion), the answer is delivered to
 * that request; otherwise it is recorded as a human decision.
 */
import { useState } from 'react';
import type { DecisionPayload, VizComponent } from '../../../shared/protocol';
import { api } from '../../lib/api';
import { toast } from '../../lib/store';
import { Markdown } from '../Markdown';
import { EvidenceLabel } from './Evidence';

export function Decision({ component, sessionId, variant = 'card' }: { component: VizComponent<'decision'>; sessionId: string; variant?: 'focus' | 'card' }) {
  const d = component.payload as DecisionPayload;
  const isPermission = !!d.binding && d.options.some((o) => o.id === 'allow') && d.options.some((o) => o.id === 'deny');
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(body: { selected: string[]; custom?: string; decline?: boolean }) {
    setBusy(true);
    try {
      await api(`/sessions/${sessionId}/decisions/${encodeURIComponent(component.id)}`, { method: 'POST', body });
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const shell = variant === 'focus' ? 'focus-card' : 'card';
  const context = d.context ? (
    d.contextFormat === 'code' ? (
      <div className="code">{d.context}</div>
    ) : d.contextFormat === 'markdown' ? (
      <div className="decision-markdown">
        <Markdown text={d.context} />
      </div>
    ) : (
      <p className="lead">{d.context}</p>
    )
  ) : null;

  if (isPermission) {
    const allow = d.options.find((o) => o.id === 'allow')!;
    const deny = d.options.find((o) => o.id === 'deny')!;
    const suggestions = d.options.filter((o) => o.id.startsWith('suggestion:'));
    return (
      <section className={shell}>
        <div className="eyebrow amber">
          <span className="dot" /> Permission needed
        </div>
        <h3>{d.question}</h3>
        {context}
        <button className="primary wide" disabled={busy} onClick={() => submit({ selected: ['allow'] })}>
          {allow.label}
        </button>
        <div className="decision-row">
          <button className="secondary bordered" disabled={busy} onClick={() => submit({ selected: ['deny'] })}>
            {deny.label}
          </button>
        </div>
        {suggestions.length ? (
          <div className="decision-links">
            {suggestions.map((s) => (
              <button key={s.id} className="subtle-link" disabled={busy} onClick={() => submit({ selected: [s.id] })}>
                {s.label}
              </button>
            ))}
          </div>
        ) : null}
        <form
          className="custom-answer"
          onSubmit={(e) => {
            e.preventDefault();
            if (custom.trim()) void submit({ selected: [], custom });
          }}
        >
          <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Or tell Claude what to do instead, then press Return" disabled={busy} />
        </form>
      </section>
    );
  }

  const toggle = (id: string) => setSelected((s) => (d.multiSelect ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id]));
  const canSubmit = !busy && (selected.length > 0 || custom.trim().length > 0);
  return (
    <section className={shell}>
      <div className="eyebrow amber">
        <span className="dot" /> Decision needed
      </div>
      <h3>{d.question}</h3>
      {context}
      <p className="notice">{d.multiSelect ? 'Choose one or more options.' : 'Choose an option to continue.'}</p>
      <div role={d.multiSelect ? 'group' : 'radiogroup'} aria-label={d.question}>
        {d.options.map((o) => {
          const on = selected.includes(o.id);
          return (
            <button key={o.id} className={`option ${on ? 'selected' : ''}`} role={d.multiSelect ? 'checkbox' : 'radio'} aria-checked={on} disabled={busy} onClick={() => toggle(o.id)}>
              {on ? '✓ ' : ''}
              {o.label}
              {o.recommended ? <span className="recommended">Recommended</span> : null}
              {o.description ? <span className="option-desc">{o.description}</span> : null}
            </button>
          );
        })}
      </div>
      {d.allowCustom ? (
        <div className="custom-answer">
          <textarea className="field" rows={2} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Or write your own answer…" disabled={busy} />
        </div>
      ) : null}
      <button className="primary wide" style={{ marginTop: 10 }} disabled={!canSubmit} onClick={() => submit({ selected: custom.trim() ? [] : selected, custom: custom.trim() || undefined })}>
        {d.binding ? 'Send answer' : 'Confirm decision'}
      </button>
      {d.binding ? (
        <button className="subtle-link" disabled={busy} onClick={() => submit({ selected: [], decline: true })}>
          Skip this question
        </button>
      ) : (
        <div className="card-foot">
          <EvidenceLabel evidence={component.evidence} source={component.source} />
        </div>
      )}
    </section>
  );
}

/** How a decision was resolved, in a few words. */
export function resolutionText(d: DecisionPayload): string {
  const r = d.resolution;
  if (!r) return 'Pending';
  if (r.outcome === 'cancelled') return 'No longer needed';
  if (r.selected.includes('allowed')) return r.custom ? `Allowed — ${r.custom}` : 'Allowed';
  if (r.selected.includes('denied') || r.outcome === 'declined') return r.custom ? `Denied — ${r.custom}` : 'Denied';
  return r.custom ?? d.options.filter((o) => r.selected.includes(o.id)).map((o) => o.label).join(', ');
}
