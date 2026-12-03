import type { Evidence, Source } from '../../../shared/protocol';

const LABEL: Record<Evidence, string> = {
  observed: 'Observed',
  'agent-reported': 'Reported by Claude',
  inferred: 'Inferred',
  human: 'Your decision',
  unknown: 'Unverified',
};

const TITLE: Record<Evidence, string> = {
  observed: 'Derived from an actual command result, file, or process event',
  'agent-reported': 'Claude said so; not independently verified',
  inferred: 'Deduced from other signals',
  human: 'Decided by you',
  unknown: 'The source did not say how this was determined',
};

export function sourceName(s: Source): string {
  if (s.kind === 'claude-code') return 'Claude Code';
  if (s.kind === 'factory') return 'Factory';
  return s.name ? `${s.kind}: ${s.name}` : s.kind;
}

/** A quiet label stating where information came from and how much to trust it. */
export function EvidenceLabel({ evidence, source }: { evidence: Evidence; source?: Source }) {
  return (
    <span className={`evidence evidence-${evidence}`} title={TITLE[evidence]}>
      {LABEL[evidence]}
      {source ? <span className="evidence-source"> · {sourceName(source)}</span> : null}
    </span>
  );
}
