import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { ViteDevServer } from 'vite';
import { apiErrorHandler, createApi } from './api';
import type { ClaudeCodeAdapter } from './claude/adapter';
import { StreamJsonAdapter } from './claude/streamJsonAdapter';
import { JsonlEventSource } from './jsonlSource';
import { baseRefFor } from './git';
import { GitHub } from './github';
import { AfterMerge, type SettleTiming } from './board';
import { ImproveStore } from './improve';
import { LinearClient } from './linearClient';
import { migrate } from './migrate';
import { MonitorStore } from './monitor';
import { ViewedSessions } from './viewedSessions';
import { monitorApi } from './monitorApi';
import { linkFolderFor, syncLinks } from './linkFolders';
import { createNewTicketsApi, keepReplyDrafts } from './newTicketsApi';
import { pullRequests } from './pullRequests';
import { KeychainSecret, type SecretStore } from './secrets';
import { SentryClient } from './sentryClient';
import { apiGuard, contentSecurityPolicy, hostGuard } from './security';
import { SessionManager } from './sessions';
import { createSkillsApi } from './skillsApi';
import { Store, type Preferences } from './store';
import { createSystemApi, makeInvestigator, SystemService } from './systemApi';
import { TicketStore } from './tickets';
import { UsageStore } from './usage';
import { createTicketsApi } from './ticketsApi';
import { WorkStore } from './work';
import { workItemContext } from './review';
import { createWorkApi, recordFolderBranches } from './workApi';
import { createPrReviewApi, ReviewStore } from './prReviews';
import { attachWebSocket } from './ws';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const smallJson = express.json({ limit: '1mb' });
const largeJson = express.json({ limit: '45mb' }); // ATTACHMENT_LIMITS.totalBytes as base64, plus text
/** Routes that carry files: messages, starting work, drafting a ticket and investigating (attachments), and files uploaded to Linear. And a draft, which is kept whatever was pasted into it. */
const LARGE_ROUTES = [/^\/projects\/[^/]+\/ticket-drafts$/, /^\/sessions\/[^/]+\/messages$/, /^\/projects\/[^/]+\/tickets\/[^/]+\/work$/, /^\/projects\/[^/]+\/tickets\/draft$/, /^\/projects\/[^/]+\/improve\/observations\/[^/]+\/investigate$/, /^\/tickets\/uploads$/];

export interface FactoryOptions {
  port: number;
  home: string;
  eventsDir: string;
  dev: boolean;
  adapter?: ClaudeCodeAdapter;
  /** Serve no UI (used by tests that only exercise the API). */
  apiOnly?: boolean;
  /** Where the Linear API key is kept (default: the login keychain) and how Linear is reached (tests). */
  linear?: { secret?: SecretStore; fetch?: typeof fetch };
  /** Where the Sentry auth token is kept (default: the login keychain) and how Sentry is reached (tests). */
  sentry?: { secret?: SecretStore; fetch?: typeof fetch };
  /** The GitHub CLI (default: FACTORY_GH_PATH, else gh on PATH). */
  gh?: string;
  /** How long Linear's own move after a merge is waited for (tests). */
  settle?: SettleTiming;
}

export function claudeVersion(path = process.env.FACTORY_CLAUDE_PATH || 'claude'): Promise<string | null> {
  return new Promise((resolve) => execFile(path, ['--version'], { timeout: 15_000 }, (err, out) => resolve(err ? null : out.trim())));
}

/** Only whether Claude Code is signed in and how; the account details are not kept. */
export function claudeAuth(path = process.env.FACTORY_CLAUDE_PATH || 'claude'): Promise<{ loggedIn: boolean; method?: string } | null> {
  return new Promise((resolve) =>
    execFile(path, ['auth', 'status'], { timeout: 15_000 }, (err, out) => {
      try {
        const j = JSON.parse(out);
        resolve({ loggedIn: j.loggedIn === true, method: typeof j.authMethod === 'string' ? j.authMethod : undefined });
      } catch {
        resolve(null);
      }
    }),
  );
}

/**
 * Every Claude Code process Vactory starts (a session, a draft, a configuration read) uses the model and
 * effort the person chose in Vactory's settings, as they are at that start, unless the start names its own.
 * Not chosen: no flag, so Claude Code's own settings decide.
 */
export function withChosenModel(adapter: ClaudeCodeAdapter, prefs: () => Pick<Preferences, 'model' | 'effort'>): ClaudeCodeAdapter {
  return {
    name: adapter.name,
    start(options, onEvent) {
      const { model, effort } = prefs();
      return adapter.start({ ...options, model: options.model ?? model ?? undefined, effort: options.effort ?? effort ?? undefined }, onEvent);
    },
  };
}

/** Every turn of every Claude Code process Vactory starts adds its tokens to the usage figures in Settings. */
export function withUsageRecorded(adapter: ClaudeCodeAdapter, usage: UsageStore): ClaudeCodeAdapter {
  return {
    name: adapter.name,
    start(options, onEvent) {
      return adapter.start(options, (e) => {
        if (e.t === 'result' && (e.tokens || e.limits)) void usage.record(e.tokens ?? {}, e.limits);
        onEvent(e);
      });
    },
  };
}

export async function createFactory(o: FactoryOptions) {
  const token = randomBytes(32).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  await migrate(o.home); // before any store reads what an older version wrote
  const store = new Store(o.home);
  await store.load();
  const improve = new ImproveStore(o.home);
  const tickets = new TicketStore(o.home);
  const work = new WorkStore(o.home, tickets);
  const reviews = new ReviewStore(o.home);
  const linear = new LinearClient(o.linear?.secret ?? new KeychainSecret('Vactory Linear API key', 'linear'), o.linear?.fetch);
  linear.onRead = async (read) => {
    const titles = new Map(read.map((t) => [t.id, t.title]));
    await Promise.all(store.listProjects().flatMap((p) => [work.followTitles(p.id, titles), tickets.followTitles(p.id, titles)]));
  };
  const system = new SystemService();
  const usage = new UsageStore(o.home);
  await usage.load();
  const adapter = withUsageRecorded(withChosenModel(o.adapter ?? new StreamJsonAdapter(), () => store.getPreferences()), usage);
  const manager: SessionManager = new SessionManager(adapter, {
    eventsDir: o.eventsDir,
    factoryHome: o.home,
    externalEvents: (id) => jsonl.eventsFor(id),
    formerWorktrees: (projectId) => work.worktrees(projectId),
    defaultPermissionMode: () => store.getPreferences().defaultPermissionMode ?? undefined,
    onReply: (p, sessionId, messageId, text) => void keepReplyDrafts({ manager, tickets }, p, sessionId, messageId, text).catch((err: Error) => console.warn(`[factory] a ticket draft in a session could not be kept: ${err.message}`)),
    // A session must still start if its links cannot be made; it then lacks the project folder's gitignored items, as before.
    checkoutDirs: async (p, checkout, creating) =>
      syncLinks(linkFolderFor(o.home, p.id, checkout), p.path, checkout, creating ? await baseRefFor(p.path) : null).catch((err: Error) => {
        console.warn(`[factory] the project's skills could not be linked for ${checkout}: ${err.message}`);
        return [];
      }),
  });
  tickets.onDrafts = () => manager.announce({ type: 'drafts' });
  // An observation from a finding in Review, or from review comments on a pull request, is investigated with the work it was found in.
  const investigate = makeInvestigator({
    manager,
    improve,
    system,
    workContext: async (p, o) => (o.workItem ? workItemContext(p, await work.get(p.id, o.workItem.id), manager, tickets) : null),
  });
  recordFolderBranches({ store, manager, work });
  const afterMerge = new AfterMerge(linear, work, o.settle);
  void afterMerge.resume(store.listProjects().map((p) => p.id)).catch((err: Error) => console.warn(`[factory] pending ticket moves could not be read: ${err.message}`));
  const jsonl = new JsonlEventSource(
    o.eventsDir,
    (e) => manager.ingestExternal(e),
    (m) => manager.ingestMalformed(m),
  );
  await jsonl.start();

  const github = new GitHub(o.gh);
  const prs = pullRequests(work, github);
  const sentry = new SentryClient(o.sentry?.secret ?? new KeychainSecret('Vactory Sentry auth token', 'sentry'), o.sentry?.fetch);
  const monitorStore = new MonitorStore(o.home);
  const monitor = monitorApi({ store, manager, work, linear, improve, investigate, sentry, monitor: monitorStore, prs });
  const app = express();
  app.disable('x-powered-by');
  const server: Server = createServer(app);
  app.use(hostGuard(o.port));
  app.use(
    '/api',
    apiGuard(token),
    // Requests that carry files (base64) may be large; every other request stays small.
    (req: express.Request, res: express.Response, next: express.NextFunction) => (LARGE_ROUTES.some((r) => r.test(req.path)) ? largeJson : smallJson)(req, res, next),
    createSystemApi({ store, manager, improve, adapter, system, investigate }),
    createSkillsApi({ store, manager, system, work, home: o.home }),
    createTicketsApi({ store, manager, linear, tickets, system, work }),
    createNewTicketsApi({ store, manager, linear, tickets, system, work, improve, prs, adapter, monitor: monitor.tickets }),
    createWorkApi({ store, manager, work, tickets, linear, system, improve, investigate, github, prs, adapter, afterMerge, reviews, monitor: monitorStore }),
    monitor.router,
    createPrReviewApi({ store, manager, github, prs, work, reviews, system }),
    createApi({ store, manager, improve, work, tickets, reviews, viewed: new ViewedSessions(o.home), usage, claudeVersion: await claudeVersion(), claudeAuth: await claudeAuth() }),
    // An unknown API request must fail as JSON, never fall through to the page below (an HTML 200
    // reads as an empty success, e.g. when a newer page talks to a server that has not been restarted).
    (_req: express.Request, res: express.Response) => res.status(404).json({ error: 'This Vactory server does not know that request. If Vactory was updated, restart it.' }),
    apiErrorHandler,
  );

  let vite: ViteDevServer | undefined;
  if (!o.apiOnly) {
    if (o.dev) {
      const { createServer: createVite } = await import('vite');
      vite = await createVite({
        configFile: join(ROOT, 'vite.config.ts'),
        root: ROOT,
        appType: 'custom',
        server: { middlewareMode: true, hmr: { server } },
        html: { cspNonce: nonce },
      });
      app.use(vite.middlewares);
    } else {
      app.use(express.static(join(ROOT, 'dist'), { index: false }));
    }
    app.get('/{*path}', async (req, res, next) => {
      try {
        let html = await readFile(join(ROOT, o.dev ? 'index.html' : 'dist/index.html'), 'utf8');
        html = html.replace('__FACTORY_TOKEN__', token);
        if (vite) html = await vite.transformIndexHtml(req.originalUrl, html);
        res.setHeader('Content-Security-Policy', contentSecurityPolicy(o.port, nonce));
        res.setHeader('Cache-Control', 'no-store');
        res.type('html').send(html);
      } catch (err) {
        next(err);
      }
    });
  }

  const wss = attachWebSocket(server, { port: o.port, token, manager, store });

  return {
    server,
    token,
    manager,
    store,
    work,
    /**
     * Shutdown must not depend on clients disconnecting: stop accepting
     * connections first (so a reloading page cannot load from a dying server),
     * drop open sockets so browsers learn immediately, then stop Claude Code.
     */
    async close() {
      const closed = new Promise<void>((r) => server.close(() => r()));
      for (const client of wss.clients) client.terminate();
      server.closeAllConnections();
      jsonl.stop();
      await afterMerge.stop();
      await manager.shutdown();
      await vite?.close();
      await closed;
    },
  };
}
