/**
 * Sentry, Monitor's first source: issues and their latest event, read with the person's own auth token
 * (docs/plans/monitor.md, S-D2).
 *
 * The token is kept in the macOS keychain (SecretStore) and in this process's memory, and is sent only to
 * sentry.io or an organization's region host (https://<region>.sentry.io), in the Authorization header of
 * a GET (S2). Vactory writes nothing to Sentry (S-D6).
 */
import {
  ENV_NAME_RE,
  MONITOR_ENVS,
  REGION_RE,
  SENTRY_ISSUE_ID_RE,
  SLUG_RE,
  sentryQuery,
  type MonitorEnv,
  type MonitorFilters,
  type SentryConnection,
  type SentryEvent,
  type SentryIssue,
  type SentryIssueList,
  type SentryLevel,
  type SentrySettings,
} from '../shared/monitor';
import { badRequest, HttpError, notFound } from './errors';
import type { SecretStore } from './secrets';

const HOME = 'https://sentry.io';
/** Personal auth tokens are sntryu_ followed by hex; older ones are hex only. Also what the keychain accepts. */
export const SENTRY_TOKEN_RE = /^[A-Za-z0-9_-]{20,256}$/;
const CONNECTION_TTL = 5 * 60_000;
const READ_TTL = 60_000;
/** The most Sentry returns in one page of issues. */
const PAGE = 100;

export class SentryRejected extends HttpError {
  constructor() {
    super(401, 'Sentry refused the token. Connect again with a new one.');
  }
}

/** sentry.io, or one of its subdomains, over https: nowhere else gets the token (S2). */
export function isSentryHost(u: URL): boolean {
  return u.protocol === 'https:' && (u.hostname === 'sentry.io' || /^[a-z0-9-]{1,63}\.sentry\.io$/.test(u.hostname)) && !u.port && !u.username && !u.password;
}

/** Sentry's `Link` header: whether a next page has results. */
function hasNext(link: string | null): boolean {
  return !!link && link.split(',').some((part) => /rel="next"/.test(part) && /results="true"/.test(part));
}

const clip = (s: unknown, n: number): string => {
  const t = typeof s === 'string' ? s : s == null ? '' : String(s);
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const str = (s: unknown): string => (typeof s === 'string' ? s : '');

const LEVELS: SentryLevel[] = ['fatal', 'error', 'warning', 'info', 'debug'];

/** One issue from Sentry's list, with its numbers in one environment group. */
/** Sentry's events per day over 14 days (`groupStatsPeriod=14d`), as [unix seconds, count] pairs; empty when it sent none. */
function trendOf(raw: any): { at: string; count: number }[] {
  const series: unknown[] = Array.isArray(raw?.stats?.['14d']) ? raw.stats['14d'] : [];
  return series.flatMap((p) => (Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number' ? [{ at: new Date(p[0] * 1000).toISOString(), count: p[1] }] : []));
}

function issueOf(raw: any, env: MonitorEnv | null): SentryIssue {
  const trend = env ? trendOf(raw) : [];
  const level = LEVELS.includes(raw?.level) ? raw.level : 'error';
  const status = raw?.status === 'resolved' || raw?.status === 'ignored' ? raw.status : 'unresolved';
  return {
    id: String(raw.id),
    shortId: clip(raw.shortId, 100),
    project: clip(raw.project?.slug, 100),
    permalink: str(raw.permalink),
    title: clip(raw.title, 500),
    ...(raw.culprit ? { culprit: clip(raw.culprit, 300) } : {}),
    level,
    category: clip(raw.issueCategory ?? 'error', 50),
    ...(raw.issueType ? { type: clip(raw.issueType, 100) } : {}),
    status,
    ...(raw.substatus ? { substatus: clip(raw.substatus, 50) } : {}),
    envs: env ? { [env]: { count: Number(raw.count) || 0, firstSeen: str(raw.firstSeen), lastSeen: str(raw.lastSeen), ...(trend.length ? { trend } : {}) } } : {},
  };
}

/** A URL without its query string or fragment: those can carry what people typed (S-D12). */
function bareUrl(u: unknown): string {
  const s = str(u);
  try {
    const x = new URL(s);
    return clip(`${x.origin}${x.pathname}`, 500);
  } catch {
    return clip(s.split(/[?#]/)[0], 500);
  }
}

/** The latest event, reduced to the fields Monitor shows and Claude may receive (S-D12). */
export function eventOf(raw: any): SentryEvent {
  const tag = (k: string) => (Array.isArray(raw?.tags) ? raw.tags.find((t: any) => t?.key === k)?.value : undefined);
  const entries: any[] = Array.isArray(raw?.entries) ? raw.entries : [];
  const exc = entries.find((e) => e?.type === 'exception')?.data?.values;
  const main = Array.isArray(exc) && exc.length ? exc[exc.length - 1] : null;
  const rawFrames: any[] = Array.isArray(main?.stacktrace?.frames) ? [...main.stacktrace.frames].reverse() : []; // most recent call first
  const frame = (f: any) => ({ file: clip(f?.filename || f?.absPath || f?.module || '?', 300), ...(typeof f?.lineNo === 'number' ? { line: f.lineNo } : {}), ...(f?.function ? { fn: clip(f.function, 200) } : {}), inApp: f?.inApp === true });
  const frames = [...rawFrames.filter((f) => f?.inApp === true).slice(0, 15).map(frame), ...rawFrames.filter((f) => f?.inApp !== true).slice(0, 10).map(frame)];
  const req = entries.find((e) => e?.type === 'request')?.data;
  const evidence: any[] = Array.isArray(raw?.occurrence?.evidenceDisplay) ? raw.occurrence.evidenceDisplay : [];
  const release = tag('release') ?? raw?.release?.version;
  return {
    at: str(raw?.dateCreated),
    ...(release ? { release: clip(release, 200) } : {}),
    ...(tag('environment') ? { environment: clip(tag('environment'), 64) } : {}),
    ...(tag('transaction') ? { transaction: clip(tag('transaction'), 300) } : {}),
    ...(raw?.contexts?.trace?.trace_id ? { traceId: clip(raw.contexts.trace.trace_id, 64) } : {}),
    ...(main ? { exception: { type: clip(main.type, 200), value: clip(main.value, 2000) } } : {}),
    frames,
    evidence: evidence.slice(0, 8).map((e) => ({ name: clip(e?.name, 100), value: clip(e?.value, 1000) })),
    ...(req?.url ? { request: { method: clip(req.method || 'GET', 10), url: bareUrl(req.url) } } : {}),
  };
}

export interface SentryIssueFacts {
  firstSeen: string;
  lastSeen: string;
  /** Events in the last 90 days, in this environment group. */
  count: number;
  /** Events per day over the last 14 days, oldest first, when Sentry gave them. */
  trend?: { at: string; count: number }[];
  firstRelease?: string;
  lastRelease?: string;
}

/** How far back an issue's numbers in one environment group go. */
const FACTS_PERIOD = '90d';
/** A short id as Sentry writes them (API-1A, BACKEND-7T), before it goes into a search. */
const SHORT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

export class SentryClient {
  private token: string | null | undefined;
  private conn: { at: number; value: SentryConnection } | null = null;
  private reads = new Map<string, { at: number; value: Promise<{ body: any; more: boolean }> }>();

  constructor(
    private readonly secret: SecretStore,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async savedToken(): Promise<string | null> {
    if (this.token === undefined) this.token = await this.secret.get();
    return this.token;
  }

  /** One GET. `token` is a candidate being connected; otherwise the saved one, and a refusal marks it rejected. */
  private async get(url: URL, token?: string): Promise<{ body: any; more: boolean }> {
    if (!isSentryHost(url)) throw new HttpError(400, `Vactory sends the Sentry token only to sentry.io, not ${url.host}.`);
    const t = token ?? (await this.savedToken());
    if (!t) throw new HttpError(503, 'Sentry is not connected.');
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method: 'GET', headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      throw new HttpError(502, `Vactory could not reach Sentry (${(err as Error).message}).`);
    }
    if (res.status === 401) {
      if (!token) this.conn = { at: Date.now(), value: { status: 'rejected', error: new SentryRejected().message } };
      throw new SentryRejected();
    }
    if (res.status === 403) throw new HttpError(403, 'Sentry refused this read: the token may lack a scope (org:read, project:read, event:read), or you are not a member of this organization or project.');
    if (res.status === 404) throw notFound('Sentry has no such thing, or this token cannot see it.');
    if (res.status === 429) throw new HttpError(503, 'Sentry asked to slow down. Try again in a minute.');
    if (!res.ok) throw new HttpError(502, `Sentry answered ${res.status}.`);
    const body = await res.json().catch(() => {
      throw new HttpError(502, 'Sentry answered with something that is not JSON.');
    });
    return { body, more: hasNext(res.headers.get('link')) };
  }

  /** A GET, shared and kept for a minute unless `refresh`. */
  private cached(url: URL, refresh = false): Promise<{ body: any; more: boolean }> {
    const key = url.toString();
    const hit = this.reads.get(key);
    if (!refresh && hit && Date.now() - hit.at < READ_TTL) return hit.value;
    const value = this.get(url);
    this.reads.set(key, { at: Date.now(), value });
    value.catch(() => this.reads.delete(key));
    return value;
  }

  private url(s: Pick<SentrySettings, 'region'>, path: string, params: [string, string][] = []): URL {
    if (!REGION_RE.test(s.region)) throw badRequest('The Sentry region is not a sentry.io address.');
    const u = new URL(`/api/0/${path}`, s.region);
    for (const [k, v] of params) u.searchParams.append(k, v);
    return u;
  }

  // ---------------------------------------------------------------- connection

  async connection(refresh = false): Promise<SentryConnection> {
    let token: string | null;
    try {
      token = await this.savedToken();
    } catch (err) {
      return { status: 'disconnected', error: (err as Error).message };
    }
    if (!token) return { status: 'disconnected' };
    if (!refresh && this.conn && (this.conn.value.status === 'rejected' || Date.now() - this.conn.at < CONNECTION_TTL)) return this.conn.value;
    try {
      await this.get(new URL('/api/0/organizations/', HOME));
      this.conn = { at: Date.now(), value: { status: 'connected' } };
    } catch (err) {
      if (err instanceof SentryRejected) return this.conn!.value;
      return { status: 'unreachable', error: (err as Error).message };
    }
    return this.conn.value;
  }

  /** Checks the token with Sentry before keeping it; a token Sentry refuses is never saved. */
  async connect(input: string): Promise<SentryConnection> {
    const token = input.trim();
    if (!SENTRY_TOKEN_RE.test(token)) throw badRequest('That does not look like a Sentry auth token (sntryu_…).');
    try {
      await this.get(new URL('/api/0/organizations/', HOME), token);
    } catch (err) {
      if (err instanceof SentryRejected) throw badRequest('Sentry did not accept this token.');
      throw err;
    }
    await this.secret.set(token);
    this.token = token;
    this.reads.clear();
    this.conn = { at: Date.now(), value: { status: 'connected' } };
    return this.conn.value;
  }

  async disconnect(): Promise<void> {
    await this.secret.delete();
    this.token = null;
    this.conn = null;
    this.reads.clear();
  }

  // ---------------------------------------------------------------- setup

  /** The organizations the token can see, each with the region its API lives in. */
  async organizations(): Promise<{ slug: string; name: string; region: string }[]> {
    const { body } = await this.get(new URL('/api/0/organizations/', HOME));
    return (Array.isArray(body) ? body : [])
      .filter((o: any) => SLUG_RE.test(str(o?.slug)))
      .map((o: any) => ({ slug: o.slug, name: clip(o.name || o.slug, 200), region: REGION_RE.test(str(o?.links?.regionUrl)) ? o.links.regionUrl : HOME }));
  }

  async projects(s: Pick<SentrySettings, 'org' | 'region'>): Promise<{ id: string; slug: string; name: string }[]> {
    if (!SLUG_RE.test(s.org)) throw badRequest('Invalid organization');
    const { body } = await this.get(this.url(s, `organizations/${s.org}/projects/`, [['per_page', '100']]));
    return (Array.isArray(body) ? body : []).filter((p: any) => SLUG_RE.test(str(p?.slug)) && /^\d{1,20}$/.test(String(p?.id))).map((p: any) => ({ id: String(p.id), slug: p.slug, name: clip(p.name || p.slug, 200) }));
  }

  async environments(s: Pick<SentrySettings, 'org' | 'region'>, project: string): Promise<string[]> {
    if (!SLUG_RE.test(s.org) || !SLUG_RE.test(project)) throw badRequest('Invalid project');
    const { body } = await this.get(this.url(s, `projects/${s.org}/${project}/environments/`, [['visibility', 'visible']]));
    return (Array.isArray(body) ? body : []).map((e: any) => str(e?.name)).filter((n: string) => ENV_NAME_RE.test(n));
  }

  // ---------------------------------------------------------------- issues

  private scope(s: SentrySettings, env: MonitorEnv): [string, string][] {
    return [...s.projects.map((p): [string, string] => ['project', p.id]), ...s.environments[env].map((e): [string, string] => ['environment', e])];
  }

  /** The issues for a tab and its filters, one read per environment group, merged by issue (S-D5). */
  async issues(s: SentrySettings, f: MonitorFilters, refresh = false): Promise<SentryIssueList> {
    const envs = MONITOR_ENVS.filter((e) => (f.env === 'both' || f.env === e) && s.environments[e].length);
    const query = sentryQuery(f);
    const reads = await Promise.all(
      envs.map((env) => this.cached(this.url(s, `organizations/${s.org}/issues/`, [...this.scope(s, env), ['query', query], ['statsPeriod', f.period], ['groupStatsPeriod', '14d'], ['sort', f.sort], ['limit', String(PAGE)]]), refresh).then((r) => ({ env, ...r }))),
    );
    const byId = new Map<string, SentryIssue>();
    for (const r of reads) {
      for (const raw of Array.isArray(r.body) ? r.body : []) {
        if (!SENTRY_ISSUE_ID_RE.test(String(raw?.id))) continue;
        const one = issueOf(raw, r.env);
        const had = byId.get(one.id);
        byId.set(one.id, had ? { ...had, envs: { ...had.envs, ...one.envs } } : one);
      }
    }
    const nums = (i: SentryIssue) => Object.values(i.envs);
    const key: Record<MonitorFilters['sort'], (i: SentryIssue) => number> = {
      date: (i) => Math.max(...nums(i).map((e) => Date.parse(e.lastSeen) || 0)),
      new: (i) => Math.max(...nums(i).map((e) => Date.parse(e.firstSeen) || 0)),
      freq: (i) => nums(i).reduce((a, e) => a + e.count, 0),
    };
    const issues = [...byId.values()].sort((a, b) => key[f.sort](b) - key[f.sort](a));
    const web = new URL(`https://${s.org}.sentry.io/issues/`);
    for (const p of s.projects) web.searchParams.append('project', p.id);
    for (const e of envs.flatMap((x) => s.environments[x])) web.searchParams.append('environment', e);
    web.searchParams.set('query', query);
    web.searchParams.set('statsPeriod', f.period);
    return { issues, truncated: reads.some((r) => r.more), sentryUrl: web.toString(), readAt: new Date().toISOString() };
  }

  /**
   * One issue, with its numbers and releases in each environment group it was seen in. Sentry's issue
   * details ignore `environment` (seen 2026-12-10: a staging-only issue came back with production numbers),
   * so they give only what the issue is; each environment's part comes from sources that are split by it.
   */
  async issue(s: SentrySettings, id: string, refresh = false): Promise<{ issue: SentryIssue; facts: Partial<Record<MonitorEnv, SentryIssueFacts>> }> {
    if (!SENTRY_ISSUE_ID_RE.test(id)) throw badRequest('Invalid issue');
    const all = await this.cached(this.url(s, `organizations/${s.org}/issues/${id}/`), refresh);
    const issue = issueOf(all.body, null);
    if (!s.projects.some((p) => p.slug === issue.project)) throw notFound('This issue is not in the Sentry projects Monitor reads for this project.');
    const facts: Partial<Record<MonitorEnv, SentryIssueFacts>> = {};
    await Promise.all(
      MONITOR_ENVS.map(async (env) => {
        const f = await this.issueFacts(s, issue, env, refresh).catch(() => null);
        if (!f) return;
        facts[env] = f;
        issue.envs[env] = { count: f.count, firstSeen: f.firstSeen, lastSeen: f.lastSeen, ...(f.trend ? { trend: f.trend } : {}) };
      }),
    );
    return { issue, facts };
  }

  /**
   * The issue in one environment group: its numbers there, from the issues search (split by environment,
   * as the list is), and its first and last release there; null when it has no event there in 90 days.
   */
  async issueFacts(s: SentrySettings, issue: Pick<SentryIssue, 'id' | 'shortId'>, env: MonitorEnv, refresh = false): Promise<SentryIssueFacts | null> {
    if (!SENTRY_ISSUE_ID_RE.test(issue.id) || !SHORT_ID_RE.test(issue.shortId) || !s.environments[env].length) return null;
    const { body } = await this.cached(this.url(s, `organizations/${s.org}/issues/`, [...this.scope(s, env), ['query', `issue:${issue.shortId}`], ['statsPeriod', FACTS_PERIOD], ['groupStatsPeriod', '14d'], ['limit', '1']]), refresh);
    const row = (Array.isArray(body) ? body : []).find((r: any) => String(r?.id) === issue.id);
    if (!row || !(Number(row.count) > 0)) return null;
    const [firstRelease, lastRelease] = await Promise.all([this.envRelease(s, issue.id, env, 'oldest', refresh), this.envRelease(s, issue.id, env, 'latest', refresh)]);
    const trend = trendOf(row);
    return { count: Number(row.count), firstSeen: str(row.firstSeen), lastSeen: str(row.lastSeen), ...(trend.length ? { trend } : {}), ...(firstRelease ? { firstRelease } : {}), ...(lastRelease ? { lastRelease } : {}) };
  }

  /**
   * The release of the issue's oldest or latest event in one environment group. Taken only when the event's
   * own environment is one of the group's names: whether Sentry honors `environment` here is not known.
   */
  async envRelease(s: SentrySettings, id: string, env: MonitorEnv, which: 'oldest' | 'latest', refresh = false): Promise<string | undefined> {
    if (!SENTRY_ISSUE_ID_RE.test(id) || !s.environments[env].length) return undefined;
    const r = await this.cached(this.url(s, `organizations/${s.org}/issues/${id}/events/${which}/`, s.environments[env].map((e): [string, string] => ['environment', e])), refresh).catch(() => null);
    const ev = eventOf(r?.body ?? {});
    return ev.environment && s.environments[env].includes(ev.environment) && ev.release ? ev.release : undefined;
  }

  /** The issue's latest event (in one environment group, if given), reduced to S-D12's fields. */
  async latestEvent(s: SentrySettings, id: string, env?: MonitorEnv, refresh = false): Promise<SentryEvent | null> {
    if (!SENTRY_ISSUE_ID_RE.test(id)) throw badRequest('Invalid issue');
    const r = await this.cached(this.url(s, `organizations/${s.org}/issues/${id}/events/latest/`, env ? s.environments[env].map((e): [string, string] => ['environment', e]) : []), refresh).catch((err) => {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    });
    return r ? eventOf(r.body) : null;
  }

  /**
   * The releases that ran in an environment group: spans and error events counted by release and environment,
   * keeping only rows of the group's names. Sentry's release list ignores `environment` (seen 2026-12-10: a
   * release that only ran in staging was listed for production), so it is not used.
   */
  async releases(s: SentrySettings, env: MonitorEnv, refresh = false): Promise<{ version: string }[]> {
    const names = s.environments[env];
    if (!names.length) return [];
    const reads = await Promise.all(
      (['spans', 'errors'] as const).map((dataset) =>
        this.cached(
          this.url(s, `organizations/${s.org}/events/`, [
            ['dataset', dataset],
            ['field', 'release'],
            ['field', 'environment'],
            ['field', 'count()'],
            ...s.projects.map((p): [string, string] => ['project', p.id]),
            ...names.map((e): [string, string] => ['environment', e]),
            ['statsPeriod', FACTS_PERIOD],
            ['sort', '-count()'],
            ['per_page', '100'],
          ]),
          refresh,
        ).catch(() => null),
      ),
    );
    const versions = new Set<string>();
    for (const r of reads) for (const row of Array.isArray(r?.body?.data) ? r!.body.data : []) if (names.includes(str(row?.environment)) && str(row?.release)) versions.add(clip(row.release, 200));
    return [...versions].map((version) => ({ version }));
  }
}
