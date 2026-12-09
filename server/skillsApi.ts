/**
 * The Skills screen (docs/plans/skill-tiers.md): the board of three tiers, moving items between them,
 * and adding new ones.
 */
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Tier, TierBoard, TierItem } from '../shared/skills';
import { badRequest, conflict, notFound, parseBody as body } from './errors';
import type { SessionManager } from './sessions';
import { addFiles, addMarketplace, addPlugin, installPlugin, isFileKind, marketplaces } from './skillAdd';
import { addExclude, keepExperimental, moveOnThisMac, previewLocalMove } from './skillMoves';
import { analyze, dropIncoming, fromFolder, fromLink, fromZip, incomingDir, type AddPreview } from './skillSources';
import { pendingMoves, previewReviewMove, settleSkillChanges, startReviewMove, type PromotionDeps } from './skillPromotion';
import { tierBoard } from './skillTiers';
import type { Project, Store } from './store';
import type { SystemService } from './systemApi';
import type { WorkStore } from './work';

export interface SkillsDeps {
  store: Store;
  manager: SessionManager;
  system: SystemService;
  work: WorkStore;
  home: string;
}

const TIER = z.enum(['personal', 'experimental', 'project']);
const ITEM_ID = z.string().min(1).max(2000);
const MOVE = z.object({ item: ITEM_ID, to: TIER, keepPersonal: z.boolean().default(true) }).strict();

export function createSkillsApi({ store, manager, system, work, home }: SkillsDeps): Router {
  const api = Router();
  const project = (req: Request) => store.getProject(String(req.params.projectId));
  const deps = (p: Project): PromotionDeps => ({ home, projectId: p.id, root: p.path, work });

  /** The board, after what is left of finished skill changes has been done (§6.3 step 5). */
  async function board(p: Project, refresh = false): Promise<TierBoard> {
    await settleSkillChanges(deps(p)).catch((err: Error) => console.warn(`[factory] a finished skill change could not be settled: ${err.message}`));
    return tierBoard(p.path, await system.inventory(p, refresh), pendingMoves(await work.list(p.id)));
  }

  /** The item as it is now, never as the page last saw it: its tier and paths come from a fresh read. */
  async function current(p: Project, id: string, to: Tier): Promise<{ b: TierBoard; item: TierItem; viaReview: boolean }> {
    const b = await board(p, true);
    const item = b.items.find((i) => i.id === id);
    if (!item) throw notFound('This item is no longer where it was. The board has been read again.');
    const move = item.moves.find((m) => m.to === to);
    if (!move) throw badRequest('It is already there');
    if (!move.allowed) throw conflict(move.reason ?? 'This move is not possible');
    return { b, item, viaReview: move.viaReview };
  }

  /** After a change: discovery reads again, and running worktree sessions get their links updated (S-I1). */
  async function changed(p: Project): Promise<TierBoard> {
    await manager.refreshCheckoutDirs(p).catch((err: Error) => console.warn(`[factory] links not updated: ${err.message}`));
    return board(p, true);
  }

  api.get('/projects/:projectId/skill-tiers', async (req, res) => {
    res.json(await board(project(req), req.query.refresh === '1'));
  });

  /** What a move would do, for the person to confirm; refused moves say why. */
  api.post('/projects/:projectId/skill-tiers/preview', async (req, res) => {
    const p = project(req);
    const { item: id, to, keepPersonal } = body(MOVE, req);
    const { b, item, viaReview } = await current(p, id, to);
    if (viaReview) {
      const { steps, warnings } = await previewReviewMove(deps(p), b, item, to, keepPersonal);
      return res.json({ viaReview, steps, warnings });
    }
    const others = store.listProjects().filter((x) => x.id !== p.id).map((x) => x.name);
    res.json({ viaReview, ...previewLocalMove(item, to as Exclude<Tier, 'project'>, item.tier === 'personal' ? others : []) });
  });

  /** Personal ↔ Experimental at once; to or from Project on its own branch, into Review. */
  api.post('/projects/:projectId/skill-tiers/move', async (req, res) => {
    const p = project(req);
    const { item: id, to, keepPersonal } = body(MOVE, req);
    const { b, item, viaReview } = await current(p, id, to);
    if (viaReview) {
      const r = await startReviewMove(deps(p), b, item, to, keepPersonal);
      return res.json({ board: await changed(p), workItemId: r.item.id, commitError: r.commitError });
    }
    await moveOnThisMac(p.path, b, item, to as Exclude<Tier, 'project'>);
    res.json({ board: await changed(p) });
  });

  /** An item neither committed nor ignored: ignore it where it is (T-D2). */
  api.post('/projects/:projectId/skill-tiers/keep', async (req, res) => {
    const p = project(req);
    const { item: id } = body(z.object({ item: ITEM_ID }).strict(), req);
    const item = (await board(p, true)).items.find((i) => i.id === id);
    if (!item) throw notFound('This item is no longer where it was.');
    await keepExperimental(p.path, item);
    res.json({ board: await changed(p) });
  });

  // ---------------------------------------------------------------- adding

  /** macOS's own dialog: a folder, or a .zip file. null when the person cancels. */
  function choose(what: 'folder' | 'zip'): Promise<string | null> {
    if (process.platform !== 'darwin') return Promise.resolve(null);
    const script = what === 'folder' ? 'POSIX path of (choose folder with prompt "Choose a skill, command, agent or plugin folder")' : 'POSIX path of (choose file with prompt "Choose a .zip of a skill or plugin" of type {"zip", "public.zip-archive"})';
    return new Promise((resolve) => execFile('osascript', ['-e', script], { timeout: 5 * 60_000 }, (err, stdout) => resolve(err ? null : stdout.trim().replace(/\/$/, '') || null)));
  }

  /** Where it came from, kept next to the download: a marketplace's address is never taken from the page. */
  const sourceFile = (dir: string) => join(dirname(dir), 'source.json');

  /** Fetches into a new incoming folder and says what is in it; nothing is added yet (S-I5). */
  api.post('/projects/:projectId/skill-tiers/inspect', async (req, res) => {
    const input = body(z.union([z.object({ link: z.string().trim().min(1).max(2000) }).strict(), z.object({ choose: z.enum(['folder', 'zip']) }).strict(), z.object({ path: z.string().trim().min(1).max(4000) }).strict()]), req);
    let fetched: { id: string; dir: string; marketplaceSource?: string };
    let source: string;
    if ('link' in input) {
      fetched = await fromLink(home, input.link);
      source = input.link;
    } else {
      const path = 'choose' in input ? await choose(input.choose) : input.path;
      if (!path) return res.json({ cancelled: true });
      fetched = path.toLowerCase().endsWith('.zip') ? await fromZip(home, path) : await fromFolder(home, path);
      source = path;
    }
    try {
      const candidates = await analyze(fetched.dir);
      await writeFile(sourceFile(fetched.dir), JSON.stringify({ source, marketplaceSource: fetched.marketplaceSource }));
      const preview: AddPreview = { id: fetched.id, source, ...(fetched.marketplaceSource ? { marketplaceSource: fetched.marketplaceSource } : {}), candidates };
      res.json(preview);
    } catch (err) {
      await dropIncoming(home, fetched.id);
      throw err;
    }
  });

  /**
   * Adds one thing from a preview to a tier. The incoming folder is read again, so what is added is what
   * the person saw, not what the page says. To Project: to Experimental, then promoted (T-D7).
   */
  api.post('/projects/:projectId/skill-tiers/add', async (req, res) => {
    const p = project(req);
    const input = body(z.object({ id: z.string().max(40), path: z.string().max(2000), tier: TIER, kind: z.enum(['command', 'agent']).optional() }).strict(), req);
    const dir = await incomingDir(home, input.id);
    const c = (await analyze(dir)).find((x) => x.path === input.path);
    if (!c) throw notFound('That is not in what was fetched');
    const kept = JSON.parse((await readFile(sourceFile(dir), 'utf8').catch(() => '{}')) || '{}');
    let workItemId: string | undefined;
    let commitError: string | undefined;
    if (c.kind === 'marketplace') {
      await addMarketplace(home, p.path, kept.marketplaceSource ? { address: kept.marketplaceSource } : { incoming: dir, path: c.path, name: c.name });
    } else if (c.kind === 'plugin') {
      if (input.tier === 'project') throw conflict('A plugin from a folder or a zip cannot go to Project: teammates could not reach it. Publish it as a marketplace on GitHub, then add that.');
      await addPlugin(home, p.path, dir, c, input.tier);
    } else if (isFileKind(c.kind)) {
      const b = await board(p, true);
      const rel = await addFiles(p.path, b, dir, c, input.tier === 'project' ? 'experimental' : input.tier, input.kind);
      if (input.tier === 'project') {
        const fresh = await board(p, true);
        const added = fresh.items.find((i) => i.tier === 'experimental' && i.displayPath === rel);
        if (!added) throw conflict('It was added to Experimental, but could not be found there to promote it');
        const r = await startReviewMove(deps(p), fresh, added, 'project');
        workItemId = r.item.id;
        commitError = r.commitError;
      }
    }
    await dropIncoming(home, input.id);
    res.json({ board: await changed(p), ...(workItemId ? { workItemId } : {}), ...(commitError ? { commitError } : {}) });
  });

  api.post('/projects/:projectId/skill-tiers/discard', async (req, res) => {
    const { id } = body(z.object({ id: z.string().regex(/^[a-f0-9-]{12}$/) }).strict(), req);
    await dropIncoming(home, id);
    res.json({ ok: true });
  });

  api.get('/projects/:projectId/skill-tiers/marketplaces', async (req, res) => {
    res.json(await marketplaces(await board(project(req))));
  });

  /** Claude Code adds a marketplace by its address (owner/repo, a git or https URL, a path). Never one that reads as an option. */
  api.post('/projects/:projectId/skill-tiers/marketplaces', async (req, res) => {
    const p = project(req);
    const { address } = body(z.object({ address: z.string().trim().regex(/^[^\s-][^\s]{0,499}$/, 'Enter owner/repo, a git or https address, or a path') }).strict(), req);
    await addMarketplace(home, p.path, { address });
    res.json(await marketplaces(await board(p, true)));
  });

  /** Installs a marketplace's plugin; to Project: at local scope, then promoted (T-D7). */
  api.post('/projects/:projectId/skill-tiers/install', async (req, res) => {
    const p = project(req);
    const { key, tier } = body(z.object({ key: z.string().max(300), tier: TIER }).strict(), req);
    await installPlugin(p.path, key, tier === 'project' ? 'experimental' : tier);
    let workItemId: string | undefined;
    if (tier === 'project') {
      const fresh = await board(p, true);
      const added = fresh.items.find((i) => i.kind === 'plugin' && i.tier === 'experimental' && i.name === key);
      const move = added?.moves.find((m) => m.to === 'project');
      if (!added || !move?.allowed) throw conflict(`Installed for this project, as Experimental. ${move?.reason ?? 'It could not be promoted.'}`);
      workItemId = (await startReviewMove(deps(p), fresh, added, 'project')).item.id;
    }
    res.json({ board: await changed(p), ...(workItemId ? { workItemId } : {}) });
  });

  /**
   * Write with Claude: a session in the project's folder that writes a new skill, in Experimental. The
   * folder is ignored before the session starts, so it is never committed by accident (S-I2, T-D8).
   */
  api.post('/projects/:projectId/skill-tiers/write', async (req, res) => {
    const p = project(req);
    const { name, what } = body(z.object({ name: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Use lowercase letters, digits and hyphens'), what: z.string().trim().min(1, 'Say what it should do').max(20_000) }).strict(), req);
    const b = await board(p, true);
    if (b.items.some((i) => (i.kind === 'skill' || i.kind === 'command') && i.name.replace(/^\//, '') === name)) throw conflict(`There is already a skill or command named ${name}`);
    const rel = `.claude/skills/${name}`;
    await addExclude(p.path, rel, `${rel}/SKILL.md`);
    const prompt = [
      `Write a new Claude Code skill named "${name}", in ${rel}/SKILL.md.`,
      'This folder is ignored by git: the skill is an experiment in this project, not committed. Do not commit anything, and do not change any other file.',
      '',
      'What it should do:',
      what,
      '',
      'If the skill-creator skill is available, use it. Give SKILL.md a frontmatter with the name and a description that says when to use it. Keep any supporting files in the same folder.',
    ].join('\n');
    const sessionId = await manager.startWith(p, prompt);
    res.json({ sessionId });
  });

  return api;
}
