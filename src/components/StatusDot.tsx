/** A session's or check's state as a dot; one at work shows Claude Code's own spinner instead. */
export type StatusTone = 'red' | 'amber' | 'working' | 'green' | 'gray' | 'blue' | '';

export function StatusDot({ tone, label }: { tone: StatusTone; label?: string }) {
  if (tone === 'working') return <span className="claude-spinner" role="img" aria-label={label ?? 'Working'} />;
  return <i className={`status-dot ${tone}`} {...(label ? { role: 'img', 'aria-label': label } : {})} />;
}
