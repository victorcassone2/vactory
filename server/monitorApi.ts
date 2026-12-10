/**
 * API for Monitor (docs/plans/monitor.md): Sentry's issues for a project's staging and production, what
 * shipped in the release where each first appeared (inferred from git), the links the person makes, and
 * the way from an issue to a ticket, to work, or to Improve. Same security model as the rest of the API.
 * Sentry is read only, through SentryClient (S2, S-D6).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  DEFAULT_LEVELS,
  ERROR_LEVELS,
  MONITOR_ENVS,
  MONITOR_PERIODS,
  releaseCommit,
  SENTRY_ISSUE_ID_RE,
  SLUG_RE,
  type MonitorEnv,
  type MonitorFilters,
  type MonitorHealth,
  type MonitorLink,
  type MonitorPeriod,
  type ReleaseChain,
  type SentryIssueDetail,
  type SentrySettings,
} from '../shared/monitor';
import type { TicketSource } from '../shared/tickets';
import type { WorkItem } from '../shared/work';
import { badRequest, conflict, notFound, parseBody as body } from './errors';
import { git } from './git';
import type { ImproveStore } from './improve';
import { detectLinear, type LinearLinks } from './linear';
import type { LinearClient } from './linearClient';
import type { MonitorStore } from './monitor';
import { issueForClaude, learnEvidence, monitorWorkPrompt, ticketDescription } from './monitorPrompts';
import type { MonitorTickets } from './newTicketsApi';
import type { PullRequests } from './pullRequests';
import { hasCommit, isAncestor, originOf, releaseChain } from './releaseChain';
import type { SentryClient } from './sentryClient';
import type { SessionManager } from './sessions';
import { SentrySettingsSchema, type Project, type Store } from './store';
import { PRODUCTION, STAGING, type Investigator } from './systemApi';
import { folderBranch, startTicketWork, WorkInput } from './ticketsApi';
import type { WorkStore } from './work';
import { newWorktreeCheckout } from './worktrees';

const ITEM_ID = z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid work item');
const ISSUE_ID = z.string().regex(SENTRY_ISSUE_ID_RE, 'Invalid issue');
const PERIOD_MS: Record<MonitorPeriod, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '14d': 14 * 86_400_000, '30d': 30 * 86_400_000 };
/** A fetch of origin, at most this often per project, when a release commit is missing (S-D7). */
const FETCH_EVERY = 10 * 60_000;
/** New issues whose first release Factory health looks at, per environment; the rest are counted as not checked. */
const HEALTH_CAP = 30;

const Filters = z
  .object({
    tab: z.enum(['errors', 'performance']).default('errors'),
    env: z.enum(['both', 'staging', 'production']).default('both'),
    levels: z
      .string()
      .default(DEFAULT_LEVELS.join(','))
      .transform((s) => s.split(',').filter(Boolean))
      .pipe(z.array(z.enum(ERROR_LEVELS as [string, ...string[]]))),
    status: z.enum(['unresolved', 'regressed', 'resolved', 'archived', 'all']).default('unresolved'),
    period: z.enum(MONITOR_PERIODS as [MonitorPeriod, ...MonitorPeriod[]]).default('14d'),
    sort: z.enum(['date', 'new', 'freq']).default('date'),
    q: z.string().max(500).default(''),
  });

const LinkInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ticket'), ticket: z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Invalid ticket'), addToTicket: z.boolean().default(false) }).strict(),
  z.object({ kind: z.literal('work'), workItemId: ITEM_ID }).strict(),
]);

const firstLine = (s: string) => s.split('\n').map((l) => l.trim()).find(Boolean) ?? '';

/** Runs `fn` on each, a few at a time, so a long list does not ask Sentry everything at once. */
async function inBatches<T>(list: T[], n: number, fn: (x: T) => Promise<void>) {
  for (let i = 0; i < list.length; i += n) await Promise.all(list.slice(i, i + n).map(fn));
}

export interface MonitorDeps {
  store: Store;
  manager: SessionManager;
  work: WorkStore;
  linear: LinearClient;
  improve: ImproveStore;
  investigate: Investigator;
  sentry: SentryClient;
  monitor: MonitorStore;
  prs: PullRequests;
}

export function monitorApi(deps: MonitorDeps): { router: Router; tickets: MonitorTickets } {
  const { store, manager, work, linear, improve, investigate, sentry, monitor, prs } = deps;
  const api = Router();
  const project = (req: Request) => store.getProject(String(req.params.projectId));
  const settingsOf = (p: Project): SentrySettings | null => store.getPreferences().monitor?.[p.id]?.sentry ?? null;
  const requireSettings = (p: Project): SentrySettings => {
    const s = settingsOf(p);
    if (!s) throw conflict('Monitor is not set up for this project yet: choose its Sentry organization, projects and environments.');
    return s;
  };
  const issueParam = (req: Request) => {
    const id = String(req.params.issueId);
    if (!SENTRY_ISSUE_ID_RE.test(id)) throw badRequest('Invalid issue');
    return id;
  };

  /** git fetch origin in the project's folder when a release commit is missing, at most every 10 minutes (S-D7). */
  const fetched = new Map<string, number>();
  async function fetchOrigin(p: Project): Promise<boolean> {
    if (Date.now() - (fetched.get(p.id) ?? 0) < FETCH_EVERY) return false;
    fetched.set(p.id, Date.now());
    return (await git(p.path, ['fetch', '--no-tags', '--quiet', 'origin'], 60_000)).ok;
  }

  /** Linear team keys, to read a ticket key in a branch name: the work's own tickets', and the person's setting or what Vactory found. */
  let detected: Promise<LinearLinks | null> | null = null;
  async function teamsFor(items: WorkItem[]): Promise<string[]> {
    const keys = new Set(items.flatMap((i) => (i.ticket ? [i.ticket.identifier.split('-')[0]] : [])));
    const pref = store.getPreferences().linear;
    if (pref && typeof pref === 'object') for (const t of pref.teams) keys.add(t);
    else if (pref !== null) {
      detected ??= detectLinear(store.listProjects().map((x) => x.path)).catch(() => null);
      for (const t of (await detected)?.teams ?? []) keys.add(t);
    }
    return [...keys];
  }

  async function repoUrl(p: Project): Promise<string | undefined> {
    const repo = await originOf(p.path);
    return repo ? `https://${repo}` : undefined;
  }

  /** A linked work item that merged before Vactory kept merge commits: one read of its pull request names it. */
  async function withMergeCommits(p: Project, items: WorkItem[], linked: string[]): Promise<WorkItem[]> {
    const stale = items.filter((i) => linked.includes(i.id) && i.pr?.state === 'merged' && i.pr.url && !i.pr.mergeCommit);
    if (!stale.length) return items;
    await Promise.all(stale.map((i) => prs.activityOf(p, i, true).catch(() => null)));
    return work.list(p.id);
  }

  /** One issue: what Sentry says, its latest event, and per environment what shipped where it first appeared (S3, S4, S8). */
  async function detail(p: Project, s: SentrySettings, id: string, refresh = false): Promise<SentryIssueDetail> {
    const [{ issue, facts }, event, links] = await Promise.all([sentry.issue(s, id, refresh), sentry.latestEvent(s, id, undefined, refresh), monitor.get(p.id).then((m) => m.links.filter((l) => l.source === 'sentry' && l.ref === id))]);
    const linkedWork = links.filter((l) => l.kind === 'work' && l.workItemId).map((l) => l.workItemId!);
    const items = await withMergeCommits(p, await work.list(p.id), linkedWork);
    const teams = await teamsFor(items);
    const stackFiles = event?.frames.filter((f) => f.inApp).map((f) => f.file) ?? [];
    const chains = await Promise.all(
      MONITOR_ENVS.filter((e) => facts[e]).map(async (env): Promise<ReleaseChain> => {
        const envReleases = (await sentry.releases(s, env, refresh).catch(() => [])).map((r) => r.version);
        return releaseChain({ root: p.path, env, firstRelease: facts[env]!.firstRelease, lastRelease: facts[env]!.lastRelease, envReleases, items, linkedWork, teams, stackFiles, fetch: () => fetchOrigin(p) });
      }),
    );
    return { issue, event, chains, links, repoUrl: await repoUrl(p), readAt: new Date().toISOString() };
  }

  const tickets: MonitorTickets = {
    async context(p, ref) {
      const d = await detail(p, requireSettings(p), ref);
      return issueForClaude(d.issue, d.event, d.chains);
    },
    async created(p, source, ticket) {
      await monitor.link(p.id, { source: 'sentry', ref: source.ref, shortId: source.shortId, kind: 'ticket', ticket: { id: ticket.id, identifier: ticket.identifier } });
    },
  };

  // ---------------------------------------------------------------- Sentry connection and setup

  api.get('/monitor/sentry/connection', async (req, res) => {
    res.json(await sentry.connection(req.query.refresh === '1'));
  });

  api.put('/monitor/sentry/connection', async (req, res) => {
    const { token } = body(z.object({ token: z.string().max(300) }).strict(), req);
    res.json(await sentry.connect(token));
  });

  api.delete('/monitor/sentry/connection', async (_req, res) => {
    await sentry.disconnect();
    res.json({ status: 'disconnected' });
  });

  api.get('/monitor/sentry/orgs', async (_req, res) => {
    res.json({ orgs: await sentry.organizations() });
  });

  /** The organization's region comes from Sentry's own list, never from the page. */
  async function orgOf(slug: string): Promise<{ org: string; region: string }> {
    if (!SLUG_RE.test(slug)) throw badRequest('Invalid organization');
    const o = (await sentry.organizations()).find((x) => x.slug === slug);
    if (!o) throw notFound('This token cannot see that organization.');
    return { org: o.slug, region: o.region };
  }

  api.get('/monitor/sentry/orgs/:org/projects', async (req, res) => {
    res.json({ projects: await sentry.projects(await orgOf(String(req.params.org))) });
  });

  api.get('/monitor/sentry/orgs/:org/projects/:slug/environments', async (req, res) => {
    const slug = String(req.params.slug);
    if (!SLUG_RE.test(slug)) throw badRequest('Invalid project');
    res.json({ environments: await sentry.environments(await orgOf(String(req.params.org)), slug) });
  });

  // ---------------------------------------------------------------- a project's Monitor

  api.get('/projects/:projectId/monitor', async (req, res) => {
    const p = project(req);
    res.json({ settings: settingsOf(p), ...(await monitor.get(p.id)) });
  });

  /** Where Monitor reads Sentry for this project. The region and each project are checked with Sentry first. */
  api.put('/projects/:projectId/monitor/sentry/settings', async (req, res) => {
    const p = project(req);
    const input = body(SentrySettingsSchema, req);
    const { org, region } = await orgOf(input.org);
    const known = await sentry.projects({ org, region });
    for (const x of input.projects) if (!known.some((k) => k.id === x.id && k.slug === x.slug)) throw badRequest(`Sentry has no project ${x.slug} in ${org} that this token can see.`);
    const settings: SentrySettings = { ...input, org, region };
    const all = store.getPreferences().monitor ?? {};
    await store.setPreferences({ monitor: { ...all, [p.id]: { ...all[p.id], sentry: settings } } });
    res.json({ settings });
  });

  api.delete('/projects/:projectId/monitor/sentry/settings', async (req, res) => {
    const p = project(req);
    const all = { ...(store.getPreferences().monitor ?? {}) };
    delete all[p.id];
    await store.setPreferences({ monitor: all });
    res.json({ settings: null });
  });

  api.get('/projects/:projectId/monitor/sentry/issues', async (req, res) => {
    const p = project(req);
    const r = Filters.safeParse(req.query);
    if (!r.success) throw badRequest(r.error.issues[0]?.message ?? 'Invalid filters');
    res.json(await sentry.issues(requireSettings(p), r.data as MonitorFilters, req.query.refresh === '1'));
  });

  api.get('/projects/:projectId/monitor/sentry/issues/:issueId', async (req, res) => {
    const p = project(req);
    res.json(await detail(p, requireSettings(p), issueParam(req), req.query.refresh === '1'));
  });

  api.post('/projects/:projectId/monitor/seen', async (req, res) => {
    res.json({ seenAt: await monitor.seen(project(req).id) });
  });

  /** Link an issue to a ticket or to work (S-D8). Linear is written only with addToTicket (S6). */
  api.post('/projects/:projectId/monitor/sentry/issues/:issueId/links', async (req, res) => {
    const p = project(req);
    const s = requireSettings(p);
    const id = issueParam(req);
    const input = body(LinkInput, req);
    const { issue } = await sentry.issue(s, id);
    let link: MonitorLink;
    if (input.kind === 'ticket') {
      const t = await linear.issue(input.ticket);
      link = await monitor.link(p.id, { source: 'sentry', ref: id, shortId: issue.shortId, kind: 'ticket', ticket: { id: t.id, identifier: t.identifier } });
      if (input.addToTicket) await linear.attachSentryLink(t.id, issue.permalink, `Sentry ${issue.shortId}`);
    } else {
      await work.get(p.id, input.workItemId);
      link = await monitor.link(p.id, { source: 'sentry', ref: id, shortId: issue.shortId, kind: 'work', workItemId: input.workItemId });
    }
    res.json({ link });
  });

  api.delete('/projects/:projectId/monitor/links/:linkId', async (req, res) => {
    const p = project(req);
    const linkId = String(req.params.linkId);
    if (!/^[0-9a-f-]{36}$/.test(linkId)) throw badRequest('Invalid link');
    await monitor.unlink(p.id, linkId);
    res.json({ ok: true });
  });

  /** What the New ticket form starts from for this issue; the person edits it before anything reaches Linear. */
  api.post('/projects/:projectId/monitor/sentry/issues/:issueId/ticket-draft', async (req, res) => {
    const p = project(req);
    const d = await detail(p, requireSettings(p), issueParam(req));
    const source: TicketSource = { kind: 'monitor', source: 'sentry', ref: d.issue.id, shortId: d.issue.shortId };
    res.json({ source, title: d.issue.title.slice(0, 250), description: ticketDescription(d.issue, d.event, d.chains) });
  });

  /**
   * Start work on an issue (S-D9): on its linked ticket, as Tickets does, or as work of its own. The
   * person's notes come first, then the issue quoted (S5). The link to the work is recorded.
   */
  api.post('/projects/:projectId/monitor/sentry/issues/:issueId/work', async (req, res) => {
    const p = project(req);
    const s = requireSettings(p);
    const input = body(z.object({ notes: z.string().max(20_000).default(''), checkout: z.enum(['worktree', 'main']).default('worktree') }).strict(), req);
    const d = await detail(p, s, issueParam(req));
    const text = issueForClaude(d.issue, d.event, d.chains);
    const ticketLink = d.links.find((l) => l.kind === 'ticket' && l.ticket);
    let item: WorkItem;
    let sessionId: string;
    if (ticketLink) {
      const t = await linear.issue(ticketLink.ticket!.id);
      const notes = monitorWorkPrompt(text, input.notes);
      ({ item, sessionId } = await startTicketWork({ manager, work, linear }, p, t, WorkInput.parse({ notes, checkout: input.checkout }), 'monitor'));
    } else {
      const name = `sentry-${d.issue.shortId.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 60);
      const items = await work.list(p.id);
      const wt = input.checkout === 'worktree' ? await newWorktreeCheckout(p.path, name, (n) => !items.some((i) => i.checkout.kind === 'worktree' && i.checkout.name === n)) : null;
      const branch = wt ? undefined : await folderBranch(p.path, `fix/${name}`);
      sessionId = await manager.startWith(p, monitorWorkPrompt(text, input.notes, branch), undefined, [], { worktree: wt?.name });
      item = await work.create(p.id, { title: d.issue.title.slice(0, 300), checkout: wt ?? { kind: 'main' } }, { sessionId, role: 'work', startedIn: 'monitor' });
    }
    await monitor.link(p.id, { source: 'sentry', ref: d.issue.id, shortId: d.issue.shortId, kind: 'work', workItemId: item.id, sessionId });
    res.json({ item, sessionId });
  });

  /**
   * Learn (S7, S-D10): an observation about the chosen issues, linked to a work item only when the person
   * confirmed one, and an investigation of it in Plan mode.
   */
  api.post('/projects/:projectId/monitor/sentry/learn', async (req, res) => {
    const p = project(req);
    const s = requireSettings(p);
    const input = body(z.object({ issueIds: z.array(ISSUE_ID).min(1, 'Choose the issues to learn from').max(20), notes: z.string().max(20_000).default(''), workItemId: ITEM_ID.optional() }).strict(), req);
    const list = await Promise.all([...new Set(input.issueIds)].map((id) => detail(p, s, id)));
    const item = input.workItemId ? await work.get(p.id, input.workItemId) : undefined;
    const notes = input.notes.trim();
    const production = list.some((d) => d.issue.envs.production);
    const o = await improve.createObservation(p.id, {
      title: (firstLine(notes) || list[0].issue.title).slice(0, 300),
      ...(notes ? { description: notes } : {}),
      source: production ? 'production' : 'qa',
      detectedIn: production ? PRODUCTION : STAGING,
      evidence: learnEvidence(list).slice(0, 20_000),
      ...(item ? { workItem: { id: item.id, title: (item.title || 'untitled').slice(0, 300) } } : {}),
      status: 'observed',
      artifacts: [],
      investigation: {},
    });
    const sessionId = await investigate(p, o, 'monitor');
    for (const d of list) await monitor.link(p.id, { source: 'sentry', ref: d.issue.id, shortId: d.issue.shortId, kind: 'observation', observationId: o.id, sessionId });
    res.json({ observation: o, sessionId });
  });

  /** Factory health (S-D11): the period's numbers per environment, observed and inferred, and how linked fixes did (S8). */
  api.get('/projects/:projectId/monitor/health', async (req, res) => {
    const p = project(req);
    const s = requireSettings(p);
    const period = (req.query.period ?? '14d') as MonitorPeriod;
    if (!MONITOR_PERIODS.includes(period)) throw badRequest('Invalid period');
    const refresh = req.query.refresh === '1';
    const since = Date.now() - PERIOD_MS[period];
    const { links } = await monitor.get(p.id);
    const workLinks = links.filter((l) => l.kind === 'work' && l.workItemId);
    const items = await withMergeCommits(p, await work.list(p.id), workLinks.map((l) => l.workItemId!));
    const teams = await teamsFor(items);
    const mergedAt = (i: WorkItem) => Date.parse(i.history.findLast((h) => h.phase === 'done')?.at ?? '') || 0;
    const merged = items.filter((i) => i.pr?.state === 'merged' && i.pr.mergeCommit && i.pr.number && mergedAt(i) >= since);
    const out: MonitorHealth = { period, readAt: new Date().toISOString(), envs: {}, fixes: [], names: {} };
    const releasesOf = new Map<MonitorEnv, string[]>();

    for (const env of MONITOR_ENVS.filter((e) => s.environments[e].length)) {
      const base = { env, status: 'unresolved', period, sort: 'new', q: '' } as const;
      const [errors, performance] = await Promise.all([sentry.issues(s, { ...base, tab: 'errors', levels: DEFAULT_LEVELS }, refresh), sentry.issues(s, { ...base, tab: 'performance', levels: [] }, refresh)]);
      const all = [...errors.issues, ...performance.issues];
      for (const i of all) out.names[i.id] = { shortId: i.shortId, title: i.title };
      const fresh = all.filter((i) => Date.parse(i.envs[env]?.firstSeen ?? '') >= since);
      const envReleases = (await sentry.releases(s, env, refresh).catch(() => [])).map((r) => r.version);
      releasesOf.set(env, envReleases);
      const after: string[] = [];
      const escapes = new Map<string, { workItemId: string; pr: number; issues: string[] }>();
      const checked = fresh.slice(0, HEALTH_CAP);
      await inBatches(checked, 4, async (i) => {
        // The list already says it was seen here; only its first release here is needed.
        const firstRelease = await sentry.envRelease(s, i.id, env, 'oldest', refresh).catch(() => undefined);
        if (!firstRelease) return;
        const chain = await releaseChain({ root: p.path, env, firstRelease, envReleases, items, linkedWork: [], teams, stackFiles: [], fetch: () => fetchOrigin(p) });
        const ours = chain.shipped.filter((x) => x.workItemId && x.pr);
        if (ours.length) after.push(i.id);
        for (const x of ours) {
          const e = escapes.get(x.workItemId!) ?? { workItemId: x.workItemId!, pr: x.pr!, issues: [] };
          e.issues.push(i.id);
          escapes.set(x.workItemId!, e);
        }
      });
      const envCommits = envReleases.map(releaseCommit).filter((x): x is string => !!x);
      const shipped: { workItemId: string; pr: number }[] = [];
      for (const i of merged) {
        if (!(await hasCommit(p.path, i.pr!.mergeCommit!))) continue;
        for (const r of envCommits) {
          if (await isAncestor(p.path, i.pr!.mergeCommit!, r)) {
            shipped.push({ workItemId: i.id, pr: i.pr!.number! });
            break;
          }
        }
      }
      out.envs[env] = {
        errors: errors.issues.length,
        performance: performance.issues.length,
        newIssues: fresh.map((i) => i.id),
        regressed: all.filter((i) => i.substatus === 'regressed').map((i) => i.id),
        afterVactory: after,
        notChecked: fresh.length - checked.length,
        shipped,
        escapes: [...escapes.values()],
        truncated: errors.truncated || performance.truncated,
      };
    }

    // How each linked fix did, per environment the issue was seen in (S8).
    for (const l of workLinks) {
      if (!items.some((i) => i.id === l.workItemId && i.pr?.state === 'merged' && i.pr.mergeCommit)) continue;
      for (const env of MONITOR_ENVS.filter((e) => releasesOf.has(e))) {
        const f = await sentry.issueFacts(s, { id: l.ref, shortId: l.shortId }, env, refresh).catch(() => null);
        if (!f) continue;
        const chain = await releaseChain({ root: p.path, env, firstRelease: undefined, lastRelease: f.lastRelease, envReleases: releasesOf.get(env)!, items, linkedWork: [l.workItemId!], teams, stackFiles: [], fetch: () => fetchOrigin(p) });
        if (chain.fix) out.fixes.push({ ref: l.ref, shortId: l.shortId, workItemId: l.workItemId!, env, state: chain.fix.state });
        out.names[l.ref] ??= { shortId: l.shortId, title: l.shortId };
      }
    }
    res.json(out);
  });

  /** The issues linked to a piece of work, and how its fix did where they were seen (the Monitor card on its pages). */
  api.get('/projects/:projectId/work/:item/monitor', async (req, res) => {
    const p = project(req);
    const id = String(req.params.item);
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw badRequest('Invalid work item');
    await work.get(p.id, id);
    const links = (await monitor.get(p.id)).links.filter((l) => l.workItemId === id);
    const s = settingsOf(p);
    if (!s || !links.length) return res.json({ links, fixes: [] });
    const items = await withMergeCommits(p, await work.list(p.id), [id]);
    const teams = await teamsFor(items);
    const fixes: MonitorHealth['fixes'] = [];
    for (const l of links) {
      for (const env of MONITOR_ENVS) {
        const f = await sentry.issueFacts(s, { id: l.ref, shortId: l.shortId }, env).catch(() => null);
        if (!f) continue;
        const envReleases = (await sentry.releases(s, env).catch(() => [])).map((r) => r.version);
        const chain = await releaseChain({ root: p.path, env, firstRelease: undefined, lastRelease: f.lastRelease, envReleases, items, linkedWork: [id], teams, stackFiles: [], fetch: () => fetchOrigin(p) });
        if (chain.fix) fixes.push({ ref: l.ref, shortId: l.shortId, workItemId: id, env, state: chain.fix.state });
      }
    }
    res.json({ links, fixes });
  });

  return { router: api, tickets };
}
