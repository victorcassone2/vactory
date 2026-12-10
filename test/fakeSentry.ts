/**
 * A stand-in for Sentry's REST API, as a fetch function: organizations, projects, environments, issues
 * per environment and category, an issue's details per environment, its latest event, and releases per
 * environment, from seeded state. It logs every request (method, host, path, query, whether it had a
 * token) so tests can check that Vactory only reads, only from Sentry's hosts (S2).
 */
export const GOOD_TOKEN = 'sntryu_0123456789abcdef0123456789abcdef';

export interface FakeIssue {
  id: string;
  shortId: string;
  title: string;
  culprit?: string;
  level: string;
  category: string;
  type?: string;
  status?: string;
  substatus?: string;
  project: string;
  /** By Sentry environment name. */
  envs: Record<string, { count: number; firstSeen: string; lastSeen: string; firstRelease?: string; lastRelease?: string }>;
  /** The latest event, as Sentry's API returns it. */
  event?: any;
}

export function fakeSentry() {
  const state = {
    tokens: new Set([GOOD_TOKEN]),
    orgs: [{ slug: 'acme', name: 'Acme', links: { regionUrl: 'https://us.sentry.io' } }],
    projects: [
      { id: '11', slug: 'api', name: 'API' },
      { id: '12', slug: 'web', name: 'Web' },
    ],
    environments: ['staging', 'production', 'development'],
    issues: [] as FakeIssue[],
    /** By environment name: release versions, newest first. */
    releases: {} as Record<string, string[]>,
    /** Answer every issue list with a next page that has results. */
    more: false,
    /** Answer an issue's oldest and latest event from any environment, whatever was asked. */
    eventsIgnoreEnv: false,
    /** A host the next issues list's Link header points to, to see that Vactory does not follow it. */
    linkHost: null as string | null,
    log: [] as { method: string; host: string; path: string; query: Record<string, string[]>; auth: boolean; token: string | null }[],
  };

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  const issueJson = (i: FakeIssue, env: { count: number; firstSeen: string; lastSeen: string } | null, detail = false) => {
    const e = env ?? { count: Object.values(i.envs).reduce((a, x) => a + x.count, 0), firstSeen: Object.values(i.envs).map((x) => x.firstSeen).sort()[0], lastSeen: Object.values(i.envs).map((x) => x.lastSeen).sort().at(-1) };
    return {
      id: i.id,
      shortId: i.shortId,
      title: i.title,
      culprit: i.culprit ?? null,
      level: i.level,
      issueCategory: i.category,
      issueType: i.type ?? (i.category === 'error' ? 'error' : 'performance_n_plus_one_db_queries'),
      status: i.status ?? 'unresolved',
      substatus: i.substatus ?? 'ongoing',
      count: String(e.count),
      userCount: 0,
      firstSeen: e.firstSeen,
      lastSeen: e.lastSeen,
      permalink: `https://acme.sentry.io/issues/${i.id}/`,
      project: { id: state.projects.find((p) => p.slug === i.project)?.id, slug: i.project },
      ...(detail ? { firstRelease: null, lastRelease: null } : {}),
    };
  };

  /** What Sentry's search would match, for the parts of it Vactory sends. */
  function matches(i: FakeIssue, query: string): boolean {
    const one = /(?:^|\s)issue:([\w-]+)/.exec(query)?.[1];
    if (one && one !== i.shortId) return false;
    const status = /is:(\w+)/.exec(query)?.[1];
    if (status === 'unresolved' && (i.status ?? 'unresolved') !== 'unresolved') return false;
    if (status === 'resolved' && i.status !== 'resolved') return false;
    if (status === 'archived' && i.status !== 'ignored') return false;
    if (status === 'regressed' && i.substatus !== 'regressed') return false;
    const cat = /issue\.category:(\[[^\]]*\]|\w+)/.exec(query)?.[1];
    if (cat) {
      const cats = cat.replace(/[[\]]/g, '').split(',');
      if (!cats.includes(i.category)) return false;
    }
    const levels = /level:(\[[^\]]*\]|\w+)/.exec(query)?.[1];
    if (levels && !levels.replace(/[[\]]/g, '').split(',').includes(i.level)) return false;
    return true;
  }

  /** One environment group's numbers: the sum over the names asked for, or null when it has no event there. */
  function inEnvs(i: FakeIssue, names: string[]) {
    const hit = names.map((n) => i.envs[n]).filter(Boolean);
    if (!names.length) return null;
    if (!hit.length) return null;
    const sorted = <T,>(xs: T[]) => [...xs].sort();
    return {
      count: hit.reduce((a, x) => a + x.count, 0),
      firstSeen: sorted(hit.map((x) => x.firstSeen))[0],
      lastSeen: sorted(hit.map((x) => x.lastSeen)).at(-1)!,
      firstRelease: hit.find((x) => x.firstSeen === sorted(hit.map((y) => y.firstSeen))[0])?.firstRelease,
      lastRelease: hit.find((x) => x.lastSeen === sorted(hit.map((y) => y.lastSeen)).at(-1))?.lastRelease,
    };
  }

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const auth = new Headers(init?.headers).get('authorization');
    const token = auth?.replace(/^Bearer /, '') ?? null;
    const query: Record<string, string[]> = {};
    for (const [k, v] of url.searchParams) (query[k] ??= []).push(v);
    state.log.push({ method, host: url.host, path: url.pathname, query, auth: !!auth, token });
    if (!token || !state.tokens.has(token)) return json(401, { detail: 'Invalid token' });
    if (method !== 'GET') return json(405, { detail: 'Method not allowed' });
    const p = url.pathname;
    const envs = query.environment ?? [];
    let m: RegExpExecArray | null;
    if (p === '/api/0/organizations/') return json(200, state.orgs);
    if (url.host !== 'us.sentry.io') return json(404, { detail: 'Wrong region' });
    if ((m = /^\/api\/0\/organizations\/acme\/projects\/$/.exec(p))) return json(200, state.projects);
    if ((m = /^\/api\/0\/projects\/acme\/([\w-]+)\/environments\/$/.exec(p))) return state.projects.some((x) => x.slug === m![1]) ? json(200, state.environments.map((name) => ({ id: name, name, isHidden: false }))) : json(404, {});
    if (p === '/api/0/organizations/acme/issues/') {
      const projects = (query.project ?? []).map((id) => state.projects.find((x) => x.id === id)?.slug);
      const list = state.issues.filter((i) => projects.includes(i.project) && matches(i, query.query?.[0] ?? '') && inEnvs(i, envs));
      const link = state.linkHost
        ? `<https://${state.linkHost}/api/0/organizations/acme/issues/?cursor=1>; rel="next"; results="true"; cursor="1"`
        : `<https://us.sentry.io/api/0/organizations/acme/issues/?cursor=1>; rel="next"; results="${state.more}"; cursor="1"`;
      // groupStatsPeriod=14d: events per day over 14 days, as [seconds, count] (here all on the last seen day).
      const stats = (i: FakeIssue) => {
        const e = inEnvs(i, envs)!;
        const day = (n: number) => Math.floor(Date.parse(e.lastSeen) / 86_400_000) * 86_400 - (13 - n) * 86_400;
        return query.groupStatsPeriod?.[0] === '14d' ? { stats: { '14d': Array.from({ length: 14 }, (_, n) => [day(n), n === 13 ? e.count : 0]) } } : {};
      };
      return json(
        200,
        list.map((i) => ({ ...issueJson(i, inEnvs(i, envs)), ...stats(i) })),
        { link },
      );
    }
    // As the real one was seen to (2026-12-10): an issue's details ignore `environment`, giving the issue's own numbers and releases.
    if ((m = /^\/api\/0\/organizations\/acme\/issues\/(\d+)\/$/.exec(p))) {
      const i = state.issues.find((x) => x.id === m![1]);
      if (!i) return json(404, {});
      const all = inEnvs(i, Object.keys(i.envs))!;
      return json(200, { ...issueJson(i, all, true), firstRelease: all.firstRelease ? { version: all.firstRelease } : null, lastRelease: all.lastRelease ? { version: all.lastRelease } : null });
    }
    // The oldest or latest event, in the environments asked for (unless eventsIgnoreEnv), tagged with its own environment and release.
    if ((m = /^\/api\/0\/organizations\/acme\/issues\/(\d+)\/events\/(oldest|latest)\/$/.exec(p))) {
      const i = state.issues.find((x) => x.id === m![1]);
      if (!i) return json(404, {});
      const which = m[2] as 'oldest' | 'latest';
      const names = envs.length && !state.eventsIgnoreEnv ? envs : Object.keys(i.envs);
      const hits = names.filter((n) => i.envs[n]).map((n) => ({ n, e: i.envs[n] }));
      if (!hits.length) return json(404, {});
      hits.sort((a, b) => (which === 'oldest' ? a.e.firstSeen.localeCompare(b.e.firstSeen) : b.e.lastSeen.localeCompare(a.e.lastSeen)));
      const { n, e } = hits[0];
      const release = which === 'oldest' ? e.firstRelease : e.lastRelease;
      if (which === 'latest' && !envs.length && i.event) return json(200, i.event);
      const base = i.event ?? { entries: [] };
      return json(200, { ...base, dateCreated: which === 'oldest' ? e.firstSeen : e.lastSeen, tags: [...(base.tags ?? []).filter((t: any) => t.key !== 'environment' && t.key !== 'release'), { key: 'environment', value: n }, ...(release ? [{ key: 'release', value: release }] : [])] });
    }
    // As the real one was seen to: the release list ignores `environment`.
    if (p === '/api/0/organizations/acme/releases/') {
      const versions = [...new Set(Object.values(state.releases).flat())];
      return json(200, versions.map((version) => ({ version, dateCreated: '2026-01-01T00:00:00Z', firstEvent: null })));
    }
    // Explore's aggregates: rows of release, environment and count() for every environment (the caller keeps its own).
    if (p === '/api/0/organizations/acme/events/') {
      const fields = query.field ?? [];
      if (!fields.includes('release') || !fields.includes('environment')) return json(400, { detail: 'fake Sentry: expected release and environment fields' });
      if (!['spans', 'errors'].includes(query.dataset?.[0] ?? '')) return json(400, { detail: 'fake Sentry: unknown dataset' });
      const rows = Object.entries(state.releases).flatMap(([environment, versions]) => versions.map((release) => ({ release, environment, 'count()': 10 })));
      return json(200, { data: query.dataset?.[0] === 'spans' ? rows : rows.slice(0, 1), meta: {} });
    }
    return json(404, { detail: `fake Sentry: unknown ${p}` });
  }) as typeof fetch;

  return { state, fetch: fetchImpl };
}
