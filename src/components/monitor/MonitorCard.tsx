/**
 * On a piece of work's pages (Review, PRs): the Sentry issues linked to it, and, once its pull request
 * merged and shipped, whether they stopped (S8). Nothing when Monitor is not set up or nothing is linked.
 */
import { useEffect, useState } from 'react';
import { ENV_LABEL, type MonitorHealth, type MonitorLink } from '../../../shared/monitor';
import { api } from '../../lib/api';
import { useStore } from '../../lib/store';

const STATE: Record<MonitorHealth['fixes'][number]['state'], { text: string; tone: string }> = {
  'still-happening': { text: 'still happening after the fix', tone: 'ov-red' },
  quiet: { text: 'quiet since the fix shipped', tone: 'ov-green' },
  'not-deployed': { text: 'fix not deployed yet', tone: '' },
};

export function MonitorCard({ itemId, phase }: { itemId: string; phase: string }) {
  const projectId = useStore((s) => s.projectId);
  const set = useStore((s) => !!s.monitor.settings);
  const [data, setData] = useState<{ links: MonitorLink[]; fixes: MonitorHealth['fixes'] } | null>(null);
  useEffect(() => {
    if (!projectId || !set) return;
    api<{ links: MonitorLink[]; fixes: MonitorHealth['fixes'] }>(`/projects/${projectId}/work/${encodeURIComponent(itemId)}/monitor`)
      .then(setData)
      .catch(() => setData(null));
  }, [projectId, itemId, phase, set]);
  const issues = [...new Map((data?.links ?? []).map((l) => [l.ref, l.shortId])).entries()];
  if (!issues.length) return null;
  return (
    <section className="card">
      <h3>Monitor</h3>
      <ul className="monitor-links">
        {issues.map(([ref, shortId]) => {
          const fixes = data!.fixes.filter((f) => f.ref === ref);
          return (
            <li key={ref} className="monitor-link">
              <a href={`#work/${projectId}/monitor/sentry/${encodeURIComponent(ref)}`}>{shortId}</a>
              <span className="small">
                {fixes.length
                  ? fixes.map((f) => (
                      <span key={f.env} className={STATE[f.state].tone}>
                        {ENV_LABEL[f.env]}: {STATE[f.state].text}{' '}
                      </span>
                    ))
                  : <span className="muted">linked</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="small muted">Fix status is inferred from releases and git.</p>
    </section>
  );
}
