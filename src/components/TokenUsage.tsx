import { useEffect, useState, type KeyboardEvent } from 'react';
import { modelLabel, totalTokens, type PlanLimit, type UsageReport } from '../../shared/usage';
import { api } from '../lib/api';
import { formatTokens } from '../lib/format';

/** Plan limits by Claude Code's window names; others are not shown. */
const LIMIT_NAMES: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
  seven_day_opus: 'Weekly Opus limit',
  seven_day_sonnet: 'Weekly Sonnet limit',
};

const localDay = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const weekday = (key: string) => localDay(key).toLocaleDateString(undefined, { weekday: 'short' });
const longDay = (key: string) => localDay(key).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const share = (part: number, whole: number) => {
  const p = whole ? (100 * part) / whole : 0;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
};
const resets = (l: PlanLimit) =>
  new Date(l.resetsAt).toLocaleString(undefined, l.window === 'five_hour' ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** Settings: what Vactory's own runs used each day this week, by model, and how much of the plan's limits is gone. */
export function TokenUsage() {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The day the line under the chart is about: the one pointed at, else today. */
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    api<UsageReport>('/usage').then(setReport, (err: Error) => setError(err.message));
  }, []);

  if (!report) return <div className="setting-block usage">{error ? <p className="sheet-hint">{error}</p> : null}</div>;

  const days = report.days.map((d) => {
    const models = Object.entries(d.models)
      .map(([id, c]) => ({ id, total: totalTokens(c) }))
      .sort((a, b) => b.total - a.total);
    return { date: d.date, models, total: models.reduce((s, m) => s + m.total, 0), counted: !report.since || d.date >= report.since };
  });
  const week = days.reduce((s, d) => s + d.total, 0);
  const max = Math.max(...days.map((d) => d.total));
  const byModel = new Map<string, number>();
  for (const d of days) for (const m of d.models) byModel.set(m.id, (byModel.get(m.id) ?? 0) + m.total);
  const models = [...byModel].sort((a, b) => b[1] - a[1]);
  const today = days.length - 1;
  const shown = days[picked ?? today];
  const dayName = (i: number) => (i === today ? 'Today' : weekday(days[i].date));
  const limits = report.limits.filter((l) => LIMIT_NAMES[l.window]);
  const move = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    setPicked((p) => Math.min(today, Math.max(0, (p ?? today) + step)));
  };

  return (
    <div className="setting-block usage">
      <div className="setting">
        <span className="setting-label">Tokens used by Vactory</span>
        <span className="usage-total">
          {formatTokens(week)} <span>{report.since ? `since ${report.since === days[today].date ? 'today' : weekday(report.since)}` : 'in 7 days'}</span>
        </span>
      </div>
      <div
        className="usage-chart"
        tabIndex={0}
        role="group"
        aria-label={`Tokens by day: ${days.map((d, i) => `${dayName(i)} ${d.counted ? formatTokens(d.total) : 'not counted'}`).join(', ')}`}
        onKeyDown={move}
        onMouseLeave={() => setPicked(null)}
        onBlur={() => setPicked(null)}
      >
        {days.map((d, i) => (
          <div key={d.date} className={`usage-day${d === shown ? ' shown' : ''}${d.counted ? '' : ' uncounted'}`} onMouseEnter={() => setPicked(i)}>
            <div className="usage-plot">{d.total ? <span className="usage-bar" style={{ height: `${Math.max(3, (100 * d.total) / max)}%` }} /> : null}</div>
            <span className="usage-day-label">{dayName(i)}</span>
          </div>
        ))}
      </div>
      <p className="usage-readout" aria-live="polite">
        {!shown.counted ? (
          `${longDay(shown.date)}: not counted. Counting began ${longDay(report.since!)}.`
        ) : (
          <>
            <strong>{formatTokens(shown.total)}</strong> {shown === days[today] ? 'today' : `on ${longDay(shown.date)}`}
            {shown.models.map((m) => ` · ${modelLabel(m.id)} ${formatTokens(m.total)}`).join('')}
          </>
        )}
      </p>
      {models.length ? (
        <ul className="usage-models" aria-label="Tokens by model in 7 days">
          {models.map(([id, total]) => (
            <li key={id}>
              <span className="usage-model">{modelLabel(id)}</span>
              <span className="usage-track">
                <span style={{ width: `${(100 * total) / week}%` }} />
              </span>
              <span className="usage-figure">
                {formatTokens(total)} <span>{share(total, week)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {limits.length ? (
        <p className="sheet-hint">
          {limits.map((l) => `${LIMIT_NAMES[l.window]} ${Math.round(l.utilization * 100)}% used, resets ${resets(l)}`).join(' · ')}. Your plan counts all your Claude use, not only Vactory’s.
        </p>
      ) : null}
    </div>
  );
}
