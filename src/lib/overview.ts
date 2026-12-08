/**
 * What the Overview shows, derived from what the page already holds. Plain functions over plain data
 * (no store, no DOM), so the rules below are tested directly (test/overview.test.ts):
 *
 * - O1: a session that needs the person is under Needs you whatever its kind: the same test as the
 *   navigation's amber dot (attention, from Vactory's live state or the session's recorded events).
 * - O2: a session is in at most one of Needs you, Running and New, in that order.
 * - O3: New is the unread runs (the navigation's count) and pull requests with new comments.
 * - O4: unknown is not zero: tickets not read are null, never an empty list.
 */
import type { SessionKind, SessionKindInfo, SessionListItem } from '../../shared/api';
import type { Attention, SessionStatus } from '../../shared/session';
import type { Observation } from '../../shared/system';
import type { TicketSummary } from '../../shared/tickets';
import { inReview, isNewComment, type PrActivity, type WorkItem, type WorkItemListed } from '../../shared/work';
import { sessionTitle } from './format';

/** What Vactory reports live about a session it holds (the store's `statuses`). */
export interface LiveStatus {
  projectId: string;
  status: SessionStatus;
  attention: Attention;
  live: boolean;
  title?: string;
  turnEndedAt?: string;
  background?: number;
}

/** One session as the Overview shows it: live state where Vactory holds it, else what the list read. */
export interface SessionRow extends SessionKindInfo {
  sessionId: string;
  title: string;
  status: SessionStatus;
  attention: Attention;
  background: number;
  /** When it last did something: its last run's end, or the transcript's last change if later. */
  at: number;
  checkout?: SessionListItem['checkout'];
  /** The branch the transcript last recorded. */
  branch?: string;
}

/** A pull request with comments the person has not seen. */
export interface PrNews {
  item: WorkItemListed;
  count: number;
  at: number;
}

const DAY = 86_400_000;

/** "Refine · ENG-42", "Check · /run-specs", "Monitor · #2921", "Improve · ENG-42"; a work session's ticket; null for Other. Without the ticket where the title starts with it. */
export function kindLabel(s: SessionKindInfo & { title?: string }): string | null {
  const ticket = s.about?.identifier && !s.title?.startsWith(`${s.about.identifier} ·`) ? s.about.identifier : undefined;
  switch (s.kind) {
    case 'work':
      return s.about?.pr ? `Monitor · #${s.about.pr}` : (ticket ?? null);
    case 'refine':
      return ticket ? `Refine · ${ticket}` : 'Refine';
    case 'check':
      return s.about?.skill ? `Check · /${s.about.skill}` : 'Check';
    case 'improve':
      return ticket ? `Improve · ${ticket}` : 'Improve';
    default:
      return null;
  }
}

/** Every session of the project the page knows about: those Vactory holds, and the most recent ones listed. */
export function sessionRows(projectId: string, statuses: Record<string, LiveStatus>, listed: SessionListItem[], kinds: Record<string, SessionKind>): SessionRow[] {
  const byId = new Map(listed.map((x) => [x.sessionId, x]));
  const ids = new Set([...listed.map((x) => x.sessionId), ...Object.keys(statuses).filter((id) => statuses[id].projectId === projectId)]);
  return [...ids].map((sessionId) => {
    const l = statuses[sessionId];
    const x = byId.get(sessionId);
    const ended = l?.turnEndedAt ? Date.parse(l.turnEndedAt) : NaN;
    return {
      sessionId,
      title: sessionTitle(x?.title, l?.title),
      kind: x?.kind ?? kinds[sessionId] ?? 'other',
      about: x?.about,
      status: l?.status ?? x?.status ?? 'idle',
      // Held sessions carry Vactory's live state; others what their recorded events say (as the list does).
      attention: l ? l.attention : (x?.attention ?? null),
      background: l?.background ?? 0,
      at: Math.max(Number.isNaN(ended) ? 0 : ended, x?.lastModified ?? 0),
      checkout: x?.checkout,
      branch: x?.gitBranch,
    };
  });
}

const isRunning = (r: SessionRow) => r.status === 'running' || r.status === 'starting' || r.background > 0;

/** Needs you, Running and New (O1–O3), each most recent first. */
export function nowGroups(rows: SessionRow[], isUnread: (sessionId: string) => boolean, prNews: PrNews[]) {
  const needsYou: SessionRow[] = [];
  const running: SessionRow[] = [];
  const fresh: SessionRow[] = [];
  for (const r of rows) {
    if (r.attention) needsYou.push(r);
    else if (isRunning(r)) running.push(r);
    else if (isUnread(r.sessionId)) fresh.push(r);
  }
  const recent = (a: { at: number }, b: { at: number }) => b.at - a.at;
  return { needsYou: needsYou.sort(recent), running: running.sort(recent), fresh: fresh.sort(recent), prNews: [...prNews].sort(recent) };
}

/** Each open pull request with comments newer than the person's last look, from authors they have not hidden. */
export function prNews(items: WorkItemListed[], activity: Record<string, PrActivity>, hidden: string[]): PrNews[] {
  const out: PrNews[] = [];
  for (const item of items) {
    if (item.phase !== 'pr') continue;
    const fresh = (activity[item.id]?.comments ?? []).filter((c) => !hidden.includes(c.author) && isNewComment(c, item.monitor?.seenAt));
    if (!fresh.length) continue;
    const times = fresh.flatMap((c) => [c, ...(c.thread?.replies ?? [])]).filter((c) => !c.you).map((c) => Date.parse(c.createdAt));
    out.push({ item, count: fresh.length, at: Math.max(...times) });
  }
  return out;
}

/** Where each piece of work stands, by phase. `upNext` is null while the tickets are not known (O4). */
export function board(items: WorkItemListed[], tickets: TicketSummary[] | null, now = Date.now()) {
  const recent = (a: WorkItem, b: WorkItem) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  const of = (phase: WorkItem['phase']) => items.filter((i) => i.phase === phase).sort(recent);
  const lastMove = (i: WorkItem) => Date.parse(i.history.at(-1)?.at ?? i.updatedAt);
  return {
    // Assigned to the person, with no work item yet (in any phase).
    upNext: tickets === null ? null : tickets.filter((t) => !items.some((i) => i.ticket?.id === t.id || i.ticket?.identifier === t.identifier)),
    // A worktree is created by the session's first message; work that never started is not listed (as in Review).
    inWork: of('work').filter((i) => i.checkoutExists),
    inReview: of('review').filter((i) => !i.waiting),
    // In Review, but waiting for someone's confirmation rather than for the person.
    waiting: of('review').filter((i) => i.waiting),
    prs: of('pr'),
    // As Review lists it: work closed straight from Work never got there.
    doneThisWeek: of('done').filter((i) => inReview(i) && now - lastMove(i) < 7 * DAY),
  };
}

/** Checks by the person's verdict: passed, found issues, or no verdict yet. */
export function checkCounts(item: Pick<WorkItem, 'checks'>) {
  const c = { passed: 0, issues: 0, pending: 0 };
  for (const k of item.checks) c[k.verdict ? k.verdict.result : 'pending']++;
  return c;
}

export const openFindings = (item: Pick<WorkItem, 'findings'>) => item.findings.filter((f) => f.status === 'open').length;

// ------------------------------------------------------------------ activity

export type ActivityTarget = { kind: 'session'; sessionId: string } | { kind: 'work'; item: Pick<WorkItem, 'id' | 'phase' | 'history' | 'sessions'> } | { kind: 'observation'; id: string };

export type ActivityType = 'run' | 'phase' | 'check' | 'verdict' | 'finding' | 'review' | 'comments' | 'observation';

/** What kind of thing each entry is about, said first on its second line. */
export const ACTIVITY_LABEL: Record<ActivityType, string> = {
  run: 'Session',
  phase: 'Work',
  check: 'Check',
  verdict: 'Check',
  finding: 'Finding',
  review: 'Pull request',
  comments: 'Pull request',
  observation: 'Observation',
};

export interface ActivityEntry {
  key: string;
  at: number;
  type: ActivityType;
  title: string;
  /** What follows the type's label: the ticket, the session's kind and where it works, the comment count. */
  detail: string;
  tone?: 'green' | 'amber' | 'red' | 'blue';
  target: ActivityTarget;
}

const ticketOf = (i: WorkItem) => i.ticket?.identifier ?? i.title;
const prName = (i: WorkItem, a?: PrActivity) => {
  const n = a?.pr.number ?? i.pr?.number;
  return n ? `#${n}` : 'the pull request';
};

function phaseTitle(i: WorkItem, index: number): { title: string; tone?: ActivityEntry['tone'] } {
  const h = i.history[index];
  const before = i.history[index - 1];
  switch (h.phase) {
    case 'work':
      return { title: index === 0 ? 'Work started' : before.phase === 'done' ? 'Reopened' : before.waiting ? 'Back to work after waiting' : 'Sent back to work' };
    case 'review':
      if (h.by === 'github') return { title: 'Pull request closed, back in Review', tone: 'amber' };
      return { title: h.waiting ? 'Waiting for confirmation' : before?.waiting ? 'Back to review after waiting' : 'Moved to Review' };
    case 'pr':
      return { title: `Pull request ${prName(i)} opened` };
    case 'done':
      return h.by === 'github' ? { title: i.pr?.state === 'closed' ? `${prName(i)} closed` : `${prName(i)} merged`, tone: i.pr?.state === 'closed' ? undefined : 'green' } : { title: 'Marked done' };
  }
}

const REVIEW_VERB: Record<string, { verb: string; tone?: ActivityEntry['tone'] }> = {
  APPROVED: { verb: 'approved', tone: 'green' },
  CHANGES_REQUESTED: { verb: 'requested changes on', tone: 'red' },
  COMMENTED: { verb: 'reviewed' },
};

/** What happened lately, newest first: work moving, checks, findings, pull request reviews and comments, observations, session runs. */
export function activity(input: { items: WorkItemListed[]; prActivity: Record<string, PrActivity>; hidden: string[]; observations: Observation[]; sessions: SessionRow[]; limit?: number }): ActivityEntry[] {
  const out: ActivityEntry[] = [];
  const add = (e: ActivityEntry) => Number.isFinite(e.at) && e.at > 0 && out.push(e);

  for (const i of input.items) {
    // As on the board: work whose worktree was never created (no message sent) has not happened.
    if (i.phase === 'work' && !i.checkoutExists) continue;
    const work = { kind: 'work' as const, item: i };
    const name = ticketOf(i);
    i.history.forEach((h, n) => add({ key: `${i.id}:phase:${n}`, at: Date.parse(h.at), type: 'phase', ...phaseTitle(i, n), detail: name, target: work }));
    for (const c of i.checks) {
      add({ key: `${c.id}:start`, at: Date.parse(c.startedAt), type: 'check', title: `/${c.skill} started`, detail: name, target: { kind: 'session', sessionId: c.sessionId } });
      if (c.verdict) add({ key: `${c.id}:verdict`, at: Date.parse(c.verdict.at), type: 'verdict', title: c.verdict.result === 'passed' ? `/${c.skill} passed` : `/${c.skill} found issues`, tone: c.verdict.result === 'passed' ? 'green' : 'amber', detail: name, target: work });
    }
    for (const f of i.findings) add({ key: `${f.id}:finding`, at: Date.parse(f.createdAt), type: 'finding', title: f.text, tone: f.status === 'open' ? 'amber' : undefined, detail: name, target: work });

    const a = input.prActivity[i.id];
    if (!a) continue;
    // Reviews one by one; comments and threads grouped per author, at the latest.
    const byAuthor = new Map<string, { count: number; at: number; fresh: boolean }>();
    for (const c of a.comments) {
      if (c.you || input.hidden.includes(c.author)) continue;
      const at = Date.parse(c.createdAt);
      const v = c.kind === 'review' && c.review ? REVIEW_VERB[c.review.state] : undefined;
      if (v) {
        add({ key: `${c.id}:review`, at, type: 'review', title: `${c.author} ${v.verb} ${prName(i, a)}`, tone: v.tone, detail: name, target: work });
        continue;
      }
      if (c.kind === 'review') continue; // an empty review state (dismissed, pending) says nothing new
      const g = byAuthor.get(c.author) ?? { count: 0, at: 0, fresh: false };
      byAuthor.set(c.author, { count: g.count + 1, at: Math.max(g.at, at), fresh: g.fresh || (i.phase === 'pr' && isNewComment(c, i.monitor?.seenAt)) });
    }
    for (const [author, g] of byAuthor) {
      add({ key: `${i.id}:comments:${author}`, at: g.at, type: 'comments', title: `${author} commented on ${prName(i, a)}`, detail: `${g.count} comment${g.count === 1 ? '' : 's'} · ${name}`, tone: g.fresh ? 'blue' : undefined, target: work });
    }
  }

  for (const o of input.observations) add({ key: `${o.id}:observation`, at: Date.parse(o.createdAt), type: 'observation', title: o.title, detail: o.status === 'closed' ? 'Closed' : 'Open', target: { kind: 'observation', id: o.id } });

  for (const s of input.sessions) {
    // Running and waiting sessions are under Now; here, when each last did something. An outcome is said
    // only when Vactory saw it (a session it holds); otherwise the transcript says when, not how it ended.
    if (s.attention || isRunning(s)) continue;
    const outcome = s.status === 'error' ? 'Ended with an error' : s.status === 'interrupted' ? 'Interrupted' : null;
    const where = s.checkout?.name ?? (s.branch ? `on ${s.branch}` : null);
    add({ key: `${s.sessionId}:run`, at: s.at, type: 'run', title: s.title, detail: [outcome, kindLabel(s), where].filter(Boolean).join(' · '), tone: s.status === 'error' ? 'red' : undefined, target: { kind: 'session', sessionId: s.sessionId } });
  }

  return out.sort((a, b) => b.at - a.at).slice(0, input.limit ?? 30);
}

/** "Today", "Yesterday", or the date, for grouping the activity by day (local time). */
export function dayLabel(at: number, now = Date.now()): string {
  const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const diff = Math.round((day(now) - day(at)) / DAY);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { weekday: diff < 7 ? 'long' : undefined, month: 'short', day: 'numeric' });
}
