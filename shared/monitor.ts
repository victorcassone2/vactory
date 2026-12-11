/**
 * Monitor: what staging and production report (docs/plans/monitor.md). Sentry is its first source;
 * what it returned is shown as Observed and never stored (S1). Links Vactory works out from releases
 * and git are Inferred and never stored either (S3); links the person makes are Recorded, ids only.
 */

export type MonitorEnv = 'staging' | 'production';
export const MONITOR_ENVS: readonly MonitorEnv[] = ['staging', 'production'];
export const ENV_LABEL: Record<MonitorEnv, string> = { staging: 'Staging', production: 'Production' };

/** The tabs of Monitor. Another source, or Sentry's logs, would be another tab. */
export type MonitorTab = 'errors' | 'performance';
export const MONITOR_TABS: { id: MonitorTab; label: string; lead: string }[] = [
  { id: 'errors', label: 'Errors', lead: 'Errors and warnings Sentry grouped into issues' },
  { id: 'performance', label: 'Performance', lead: 'Slow and wasteful work Sentry found: N+1 queries, slow queries, slow HTTP calls' },
];

/** What Monitor's page shows: one of the list tabs, or Factory health (worked out only when shown). */
export type MonitorView = MonitorTab | 'health';
export const MONITOR_VIEWS: { id: MonitorView; label: string; lead: string }[] = [
  ...MONITOR_TABS,
  { id: 'health', label: 'Factory health', lead: 'How the factory’s work did once it shipped: what Sentry counts, and what releases and git suggest' },
];

export type MonitorSource = 'sentry';

export type SentryLevel = 'fatal' | 'error' | 'warning' | 'info' | 'debug';
export const ERROR_LEVELS: readonly SentryLevel[] = ['fatal', 'error', 'warning', 'info'];
export const DEFAULT_LEVELS: SentryLevel[] = ['fatal', 'error', 'warning'];

/** Sentry's categories of performance issues (checked on 2026-12-10: `issue.category:performance` finds none of them). */
export const PERFORMANCE_CATEGORIES = ['db_query', 'http_client', 'frontend', 'mobile'] as const;

export type MonitorStatus = 'unresolved' | 'regressed' | 'resolved' | 'archived' | 'all';
export const MONITOR_STATUSES: { id: MonitorStatus; label: string }[] = [
  { id: 'unresolved', label: 'Unresolved' },
  { id: 'regressed', label: 'Regressed' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'archived', label: 'Archived' },
  { id: 'all', label: 'All' },
];
export type MonitorPeriod = '24h' | '7d' | '14d' | '30d';
export const MONITOR_PERIODS: MonitorPeriod[] = ['24h', '7d', '14d', '30d'];
/** Sentry's own sort names: last seen, first seen, events. */
export type MonitorSort = 'date' | 'new' | 'freq';
export const MONITOR_SORTS: { id: MonitorSort; label: string }[] = [
  { id: 'date', label: 'Last seen' },
  { id: 'new', label: 'First seen' },
  { id: 'freq', label: 'Events' },
];

export interface MonitorFilters {
  tab: MonitorTab;
  env: MonitorEnv | 'both';
  /** Errors only; Performance shows every level. */
  levels: SentryLevel[];
  status: MonitorStatus;
  period: MonitorPeriod;
  sort: MonitorSort;
  /** The person's own Sentry search, added to the one Vactory builds. */
  q: string;
}

export const DEFAULT_FILTERS: MonitorFilters = { tab: 'errors', env: 'both', levels: DEFAULT_LEVELS, status: 'unresolved', period: '14d', sort: 'date', q: '' };

/** The Sentry search a tab and its filters stand for. The person's own text comes last, as they wrote it. */
export function sentryQuery(f: Pick<MonitorFilters, 'tab' | 'levels' | 'status' | 'q'>): string {
  const parts: string[] = [];
  if (f.status !== 'all') parts.push(`is:${f.status}`);
  if (f.tab === 'errors') {
    parts.push('issue.category:error');
    if (f.levels.length && f.levels.length < ERROR_LEVELS.length) parts.push(`level:[${f.levels.join(',')}]`);
  } else parts.push(`issue.category:[${PERFORMANCE_CATEGORIES.join(',')}]`);
  if (f.q.trim()) parts.push(f.q.trim());
  return parts.join(' ');
}

/** Which tab an issue belongs on, by Sentry's category. */
export const tabOf = (category: string): MonitorTab => ((PERFORMANCE_CATEGORIES as readonly string[]).includes(category) ? 'performance' : 'errors');

/** Per Vactory project, in preferences.json under monitor[projectId].sentry (S-D3). */
export interface SentrySettings {
  /** The organization's slug. */
  org: string;
  /** https://<region>.sentry.io, from Sentry's organization list. */
  region: string;
  /** Sentry's issue search takes project ids; the slug is for people. */
  projects: { id: string; slug: string }[];
  /** Which of Sentry's environment names count as Staging and as Production. */
  environments: Record<MonitorEnv, string[]>;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const ENV_NAME_RE = /^[\w.-]{1,64}$/;
export const REGION_RE = /^https:\/\/([a-z0-9-]{1,63}\.)?sentry\.io$/;
export const SENTRY_ISSUE_ID_RE = /^\d{1,20}$/;

export interface SentryConnection {
  status: 'connected' | 'disconnected' | 'rejected' | 'unreachable';
  /** The account the token belongs to. */
  user?: { name: string; email: string };
  error?: string;
}

/** An issue as Sentry returned it (S1). Not stored. */
export interface SentryIssue {
  id: string;
  shortId: string;
  project: string;
  permalink: string;
  title: string;
  culprit?: string;
  level: SentryLevel;
  /** error, db_query, http_client, … */
  category: string;
  /** performance_n_plus_one_db_queries, … */
  type?: string;
  status: 'unresolved' | 'resolved' | 'ignored';
  /** new, ongoing, regressed, escalating, … */
  substatus?: string;
  /** The environments it was seen in during the period, each with Sentry's numbers for it there (and on an issue's page, events per day over 14 days). */
  envs: Partial<Record<MonitorEnv, { count: number; firstSeen: string; lastSeen: string; trend?: { at: string; count: number }[] }>>;
}

export interface SentryIssueList {
  issues: SentryIssue[];
  /** Sentry has more than the first 100 in some environment. */
  truncated: boolean;
  /** Sentry's own page for the same search. */
  sentryUrl: string;
  readAt: string;
}

/** What Sentry calls a kind of performance issue, in a few words. */
const KIND: Record<string, string> = {
  performance_n_plus_one_db_queries: 'N+1 query',
  performance_n_plus_one_api_calls: 'N+1 API calls',
  performance_slow_db_query: 'Slow DB query',
  performance_consecutive_db_queries: 'Consecutive DB queries',
  performance_consecutive_http: 'Consecutive HTTP calls',
  performance_large_http_payload: 'Large HTTP payload',
  performance_http_overhead: 'HTTP overhead',
  performance_render_blocking_asset_span: 'Render-blocking asset',
  performance_uncompressed_assets: 'Uncompressed asset',
  performance_file_io_main_thread: 'File I/O on main thread',
  performance_db_main_thread: 'DB on main thread',
  performance_p95_endpoint_regression: 'Endpoint regression',
};
export const issueKind = (i: Pick<SentryIssue, 'type' | 'title'>) => (i.type && KIND[i.type]) || i.title;

/** The latest event's fields Monitor shows and Claude may receive (S-D12). */
export interface SentryEvent {
  at: string;
  release?: string;
  environment?: string;
  transaction?: string;
  traceId?: string;
  exception?: { type: string; value: string };
  frames: { file: string; line?: number; fn?: string; inApp: boolean }[];
  /** A performance issue's evidence, as Sentry names it (the offending query pattern, the repeat count). */
  evidence: { name: string; value: string }[];
  /** Without query string or fragment. */
  request?: { method: string; url: string };
}

/** Inferred (S3, S4): worked out at read time from releases and git, never stored. */
export interface ReleaseChain {
  env: MonitorEnv;
  firstRelease?: string;
  lastRelease?: string;
  state: 'linked' | 'no-release' | 'not-a-commit' | 'missing-commit' | 'no-previous-release' | 'range-too-long';
  previousRelease?: string;
  shipped: ShippedChange[];
  /** A recorded fix: the linked work's merge commit, and whether the issue went quiet after it shipped (S8). */
  fix?: { workItemId: string; mergeCommit: string; state: 'not-deployed' | 'still-happening' | 'quiet' };
}

export interface ShippedChange {
  sha: string;
  subject: string;
  pr?: number;
  branch?: string;
  workItemId?: string;
  ticket?: { identifier: string; from: 'work' | 'branch' };
  /** It changed a file an in-app stack frame names. */
  touchesStack: boolean;
}

/** Recorded (S-D8): ids only. */
export interface MonitorLink {
  id: string;
  source: MonitorSource;
  /** The source's id for the issue (Sentry's numeric id). */
  ref: string;
  shortId: string;
  at: string;
  kind: 'ticket' | 'work' | 'observation';
  ticket?: { id: string; identifier: string };
  workItemId?: string;
  observationId?: string;
  sessionId?: string;
}

export interface SentryIssueDetail {
  issue: SentryIssue;
  event: SentryEvent | null;
  chains: ReleaseChain[];
  links: MonitorLink[];
  /** Repository web URL, for links to commits (https://github.com/o/r). */
  repoUrl?: string;
  readAt: string;
}

/** GET /projects/:id/monitor/health: the period's numbers (S-D11). */
export interface MonitorHealth {
  period: MonitorPeriod;
  readAt: string;
  envs: Partial<
    Record<
      MonitorEnv,
      {
        /** Observed. */
        errors: number;
        performance: number;
        newIssues: string[];
        regressed: string[];
        /** Inferred: new issues whose first release here shipped Vactory's work. */
        afterVactory: string[];
        /** New issues whose first release was not looked at (over the cap). */
        notChecked: number;
        /** Inferred: Vactory's pull requests merged in the period that reached this environment, and those followed by a new issue in their release. */
        shipped: { workItemId: string; pr: number }[];
        escapes: { workItemId: string; pr: number; issues: string[] }[];
        truncated: boolean;
      }
    >
  >;
  /** Issues linked to Vactory work that merged, and how they did after the fix shipped (S8). */
  fixes: { ref: string; shortId: string; workItemId: string; env: MonitorEnv; state: 'not-deployed' | 'still-happening' | 'quiet' }[];
  /** What to call each issue counted above (Observed). */
  names: Record<string, { shortId: string; title: string }>;
}

/** The 40-character commit id a release version names, if it names one ("<sha>", "app@<sha>", "1.2+<sha>"). */
export function releaseCommit(version: string | undefined): string | null {
  if (!version) return null;
  const m = /(?:^|[@+:/-])([0-9a-f]{40})$/.exec(version) ?? /^([0-9a-f]{40})(?:$|[@+])/.exec(version);
  return m ? m[1] : null;
}

/** Production first, then staging: the order Monitor shows environments in (design-pass.md: production matters most). */
export const SHOWN_ENVS: readonly MonitorEnv[] = ['production', 'staging'];

/**
 * An error's title as Sentry gives it ("ScoreFailed: code=X, attempt=1"), split into the exception's name and
 * its message, for a short title over a long message. A title that does not start with a name (letters, dots,
 * colons, optionally after a [Tag]) followed by ": " is all name.
 */
export function splitTitle(title: string): { name: string; message: string } {
  const m = /^((?:\[[^\]\n]{1,40}\]\s*)?[A-Za-z_][\w.:]*):\s+([\s\S]+)$/.exec(title.trim());
  return m ? { name: m[1], message: m[2] } : { name: title.trim(), message: '' };
}

/** Events per day over the 14 days Sentry counted, summed across the environments shown; [] when it sent none. */
export function dailyEvents(issue: Pick<SentryIssue, 'envs'>): number[] {
  const byDay = new Map<string, number>();
  for (const e of Object.values(issue.envs)) for (const t of e?.trend ?? []) byDay.set(t.at.slice(0, 10), (byDay.get(t.at.slice(0, 10)) ?? 0) + t.count);
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([, n]) => n);
}

const DAY = 86_400_000;

/**
 * Why the releases where an issue first appeared are a weak lead to its cause (design-pass.md V9); none when
 * they are worth reading first. The release live when an issue first happened is where it first happened, not
 * necessarily where its cause shipped: an error that waits on traffic or data can first happen long after.
 * - Production saw it before staging: code reaches production through staging, so it did not ship with it.
 * - Its stack trace has no frame of the project's code: no change can be tied to it by file.
 * - Nothing shipped then changed a file its stack trace names.
 */
/** `hasAppFrames`: null when there is no stack trace to judge by (no event, or a performance issue). */
export function releaseDoubts(issue: Pick<SentryIssue, 'envs'>, chains: Pick<ReleaseChain, 'state' | 'shipped'>[], hasAppFrames: boolean | null): string[] {
  const out: string[] = [];
  const prod = Date.parse(issue.envs.production?.firstSeen ?? '');
  const stg = Date.parse(issue.envs.staging?.firstSeen ?? '');
  if (prod && stg && stg - prod >= DAY) {
    const days = Math.round((stg - prod) / DAY);
    out.push(`Production saw it ${days} day${days === 1 ? '' : 's'} before staging. Code reaches production through staging, so the release live when it first happened did not bring its cause.`);
  }
  const shipped = chains.flatMap((c) => (c.state === 'linked' ? c.shipped : []));
  if (hasAppFrames === false) out.push('Its stack trace has no frame of your code, so no change can be tied to it by file.');
  else if (hasAppFrames && shipped.length && !shipped.some((s) => s.touchesStack)) out.push('None of the changes shipped then touched a file its stack trace names.');
  return out;
}
