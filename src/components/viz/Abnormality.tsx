import { ArrowRight } from 'lucide-react';
import type { AbnormalityPayload, VizComponent } from '../../../shared/protocol';
import { FlagButton } from '../Observation';
import { EvidenceLabel } from './Evidence';

/** Short values (e.g. "$25.00", "500") read best large, like the mockup's Expected/Actual. */
const isShort = (s: string) => s.length <= 14 && !s.includes('\n');

export function Abnormality({ component, variant = 'card', onEvidenceRef }: { component: VizComponent<'abnormality'>; variant?: 'focus' | 'card'; onEvidenceRef?: (toolId: string) => void }) {
  const p = component.payload as AbnormalityPayload;
  const needsYou = p.requiresHuman && !p.resolved;
  const eyebrow = p.resolved
    ? { cls: 'green', text: 'Resolved' }
    : needsYou
      ? { cls: '', text: 'Needs attention' }
      : { cls: 'muted', text: 'Claude is handling this' };

  return (
    <section className={variant === 'focus' ? 'focus-card' : 'card'}>
      <div className={`eyebrow ${eyebrow.cls}`}>
        <span className="dot" /> {eyebrow.text}
        <FlagButton refKind="abnormality" refId={component.id} label={p.title} />
      </div>
      <h3>{p.title}</h3>
      {p.expected && p.actual ? (
        <div className="compare">
          <div>
            <span className="small">Expected</span>
            <strong className={isShort(p.expected) ? 'big' : ''}>{p.expected}</strong>
          </div>
          <div className={needsYou ? 'negative' : ''}>
            <span className="small">Actual</span>
            <strong className={isShort(p.actual) ? 'big' : ''}>{p.actual}</strong>
          </div>
        </div>
      ) : p.actual || p.expected ? (
        <p className="lead">{p.actual ?? `Expected: ${p.expected}`}</p>
      ) : null}
      {p.evidence?.length ? (
        <details className="evidence-list" open={needsYou && p.evidence.length === 1}>
          <summary>Supporting evidence ({p.evidence.length})</summary>
          {p.evidence.map((e, i) => (
            <div key={i}>
              <div className="detail-label">
                {e.ref?.kind === 'tool' && onEvidenceRef ? (
                  <button className="link" onClick={() => onEvidenceRef(e.ref!.id)}>
                    {e.label}
                  </button>
                ) : (
                  e.label
                )}
              </div>
              {e.content ? <div className="code">{e.content}</div> : null}
            </div>
          ))}
        </details>
      ) : null}
      {p.nextAction && !p.resolved ? (
        <div className="next-action">
          <ArrowRight size={14} />
          <div>
            {p.nextAction.label}
            {p.nextAction.description ? <p>{p.nextAction.description}</p> : null}
          </div>
        </div>
      ) : null}
      <div className="card-foot">
        <EvidenceLabel evidence={component.evidence} source={component.source} />
      </div>
    </section>
  );
}
