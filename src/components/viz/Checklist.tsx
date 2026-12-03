import { Ban, Check, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ChecklistPayload, ItemStatus, VizComponent } from '../../../shared/protocol';
import { EvidenceLabel } from './Evidence';

const VALUE: Record<ItemStatus, { text: ReactNode; cls: string }> = {
  passed: { text: <><Check size={12} strokeWidth={2.5} /> Passed</>, cls: 'check' },
  failed: { text: 'Failed', cls: 'fail' },
  running: { text: <><LoaderCircle size={11} className="spin" /> Running</>, cls: '' },
  pending: { text: 'Pending', cls: '' },
  blocked: { text: <><Ban size={11} /> Blocked</>, cls: 'warn' },
  unknown: { text: 'Unknown', cls: '' },
};

export function Checklist({ component }: { component: VizComponent<'checklist'> }) {
  const p = component.payload as ChecklistPayload;
  const total = p.items.length || 1;
  const passed = p.items.filter((i) => i.status === 'passed').length;
  const failed = p.items.filter((i) => i.status === 'failed').length;
  return (
    <section className="card">
      <div className="card-head">
        <h3>{p.title}</h3>
        <span className="small">
          {passed} of {p.items.length} passed
        </span>
      </div>
      {passed || failed ? (
        <div className="bar" aria-hidden>
          <span className="pass" style={{ width: `${(passed / total) * 100}%` }} />
          <span className="failp" style={{ width: `${(failed / total) * 100}%` }} />
        </div>
      ) : null}
      {p.items.map((item) => (
        <div key={item.id} className="statusline">
          <span className="label">
            <span>{item.label}</span>
            {item.detail ? <span className="detail">{item.detail}</span> : null}
            {item.evidence && item.evidence !== component.evidence ? <EvidenceLabel evidence={item.evidence} /> : null}
          </span>
          <span className={`value ${VALUE[item.status].cls}`}>{VALUE[item.status].text}</span>
        </div>
      ))}
      <div className="card-foot">
        <EvidenceLabel evidence={component.evidence} source={component.source} />
      </div>
    </section>
  );
}
