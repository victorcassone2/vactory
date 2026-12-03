import type { ComparisonPayload, VizComponent } from '../../../shared/protocol';
import { Markdown } from '../Markdown';
import { EvidenceLabel } from './Evidence';

export function Comparison({ component }: { component: VizComponent<'comparison'> }) {
  const p = component.payload as ComparisonPayload;
  return (
    <section className="card">
      <h3>{p.title}</h3>
      {p.description ? <p className="lead">{p.description}</p> : null}
      <div className="compare" style={p.items.length > 2 ? { gridTemplateColumns: `repeat(${Math.min(p.items.length, 3)}, minmax(0, 1fr))` } : undefined}>
        {p.items.map((item) => (
          <div key={item.id} className={item.tone === 'negative' ? 'negative' : item.tone === 'positive' ? 'positive' : ''}>
            <span className="small">{item.label}</span>
            {item.format === 'markdown' ? (
              <Markdown text={item.content} />
            ) : item.format === 'code' ? (
              <pre>{item.content}</pre>
            ) : item.content.length <= 14 && !item.content.includes('\n') ? (
              <strong className="big">{item.content}</strong>
            ) : (
              <div className="compare-text">{item.content}</div>
            )}
          </div>
        ))}
      </div>
      <div className="card-foot">
        <EvidenceLabel evidence={component.evidence} source={component.source} />
      </div>
    </section>
  );
}
