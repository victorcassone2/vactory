/**
 * Claude's work on a pull request (docs/plans/design-pass.md V10): one line per request Vactory sent a PR session,
 * newest first, saying what it was for (address comments, bring the base branch in, say what became of comments,
 * learn from them) and what came of it: Claude at work or asking, the comments' outcomes as its session reported
 * them, and the commits made on the branch after it (Observed · git). A PR session no request names is listed as
 * it is.
 */
import { CircleHelp, Flag, GitMerge, ListChecks, LoaderCircle, MessageSquare } from 'lucide-react';
import { isWorking } from '../../../shared/session';
import type { AddressedReport, CommitInfo, PrComment, WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { goToObservation, goToSession, useStore } from '../../lib/store';
import { byNewestStart, SessionLine } from '../SessionLine';
import { outcomeFor } from './Discussion';

interface Entry {
  key: string;
  sessionId: string;
  at: string;
  kind: 'address' | 'merge-base' | 'report' | 'learn';
  comments: string[];
  note?: string;
  observationId?: string;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** Address requests from before requests were recorded: told apart from a recorded one by session and time. */
const SAME_SEND_MS = 10_000;

/** Every request, newest first: the recorded ones, earlier Address requests rebuilt from where comments went, and Learn. */
function entriesOf(item: WorkItemListed): Entry[] {
  const runs: Entry[] = (item.prRuns ?? []).map((r) => ({ key: `${r.sessionId}:${r.at}`, ...r }));
  const groups = new Map<string, Entry>();
  for (const u of item.prComments?.used ?? []) {
    if (u.purpose === 'address' && runs.some((r) => r.sessionId === u.sessionId && Math.abs(Date.parse(r.at) - Date.parse(u.at)) < SAME_SEND_MS)) continue;
    const key = `${u.purpose}:${u.sessionId}:${u.at}`;
    const g = groups.get(key) ?? { key, sessionId: u.sessionId, at: u.at, kind: u.purpose, comments: [], ...(u.observationId ? { observationId: u.observationId } : {}) };
    g.comments.push(u.commentId);
    groups.set(key, g);
  }
  return [...runs, ...groups.values()].sort((a, b) => b.at.localeCompare(a.at));
}

function titleOf(e: Entry, base: string): string {
  if (e.kind === 'merge-base') return `Merge ${base} in`;
  if (e.kind === 'report') return `Ask what became of ${plural(e.comments.length, 'comment')}`;
  if (e.kind === 'learn') return `Learn from ${plural(e.comments.length, 'comment')}`;
  return e.comments.length ? `Address ${plural(e.comments.length, 'comment')}` : e.note ? `“${e.note}”` : 'A note to Claude';
}

const ICON = { address: MessageSquare, 'merge-base': GitMerge, report: ListChecks, learn: Flag } as const;

export function PrWork({ item, report, comments, commits }: { item: WorkItemListed; report: AddressedReport | null; comments: PrComment[]; commits: CommitInfo[] }) {
  const statuses = useStore((s) => s.statuses);
  const entries = entriesOf(item);
  const base = item.pr?.base ?? 'the base';
  // The requests that can bring commits, by time: each one's commits are those made before the next.
  const committing = entries.filter((e) => e.kind === 'address' || e.kind === 'merge-base').map((e) => Date.parse(e.at)).sort((a, b) => a - b);
  const named = new Set(entries.map((e) => e.sessionId));
  const others = item.sessions.filter((s) => s.role === 'pr' && !named.has(s.sessionId));
  return (
    <section className="card pr-work">
      <h3>Claude’s work on it</h3>
      {!entries.length && !others.length ? <p className="small">Nothing yet. Tick comments and choose Address to hand them to Claude.</p> : null}
      <ul className="pr-work-list">
        {entries.map((e) => {
          const st = statuses[e.sessionId];
          // Only a session's latest request is the one it is at work on now.
          const latest = entries.find((x) => x.sessionId === e.sessionId) === e;
          const working = latest && !!st && (isWorking(st.status) || !!st.background);
          const asking = latest && !!st?.attention;
          const Icon = ICON[e.kind];
          return (
            <li key={e.key} className="pr-work-item">
              <span className="pr-work-icon" aria-hidden>
                {working ? <LoaderCircle size={13} className="spin" /> : asking ? <CircleHelp size={13} className="ov-amber" /> : <Icon size={13} />}
              </span>
              <span className="pr-work-text">
                <span className="pr-work-title">
                  <b>{titleOf(e, base)}</b>
                  <span className="small">{relativeTime(Date.parse(e.at)).toLowerCase()}</span>
                </span>
                <span className="small pr-work-result">
                  {working ? 'Working…' : asking ? <span className="ov-amber">Asks you something</span> : <Result e={e} report={report} comments={comments} commits={commits} committing={committing} />}
                  {e.kind === 'learn' && e.observationId ? (
                    <button className="link" onClick={() => goToObservation(e.observationId!)}>
                      Observation
                    </button>
                  ) : (
                    <button className="link" onClick={() => void goToSession(e.sessionId)} title="Open the session">
                      Open ↗
                    </button>
                  )}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {others.length ? (
        <div className="pr-work-others">
          {byNewestStart(others).map((s) => (
            <SessionLine key={s.sessionId} sessionId={s.sessionId} label="PR session" createdAt={s.createdAt} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** What came of one request: its comments' outcomes as the session reported them, and the commits made after it. */
function Result({ e, report, comments, commits, committing }: { e: Entry; report: AddressedReport | null; comments: PrComment[]; commits: CommitInfo[]; committing: number[] }) {
  if (e.kind === 'learn') return <span>In Improve</span>;
  const parts: string[] = [];
  if (e.kind === 'address' || e.kind === 'report') {
    const outcomes = e.comments.map((id) => comments.find((c) => c.id === id)).flatMap((c) => (c ? [outcomeFor(c, report)?.outcome] : []));
    const n = (o: string) => outcomes.filter((x) => x === o).length;
    if (n('fixed')) parts.push(`${n('fixed')} fixed`);
    if (n('not-changed')) parts.push(`${n('not-changed')} left as is`);
    if (n('question')) parts.push(plural(n('question'), 'question'));
    if (e.comments.length && !outcomes.some(Boolean)) parts.push('No report');
  }
  let made: CommitInfo[] = [];
  if (e.kind === 'address' || e.kind === 'merge-base') {
    const from = Date.parse(e.at);
    const to = committing.find((t) => t > from) ?? Infinity;
    made = commits.filter((c) => Date.parse(c.date) >= from && Date.parse(c.date) < to);
    parts.push(made.length ? plural(made.length, 'commit') : 'no commits');
  }
  return (
    <span title={made.length ? `Commits on the branch after this request (Observed · git):\n${made.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`).join('\n')}` : undefined}>
      {parts.join(' · ')}
    </span>
  );
}
