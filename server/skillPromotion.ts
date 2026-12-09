/**
 * Moves to or from Project go through Review (docs/plans/skill-tiers.md §2, §6.3): Vactory commits only
 * that item on a new branch, in a worktree of its own made from the base, and puts the work in Review,
 * where the person creates the pull request. Nothing is committed on the project folder's branch or on
 * any work's branch (S-I3). What is left to do on this Mac once the pull request is merged, or the work
 * abandoned, is done by `settleSkillChanges`, from what git and the files say at that moment.
 */
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Tier, TierBoard, TierItem } from '../shared/skills';
import { TIER_KIND_LABEL } from '../shared/skills';
import { closedByYou, type SkillChange, type WorkItem } from '../shared/work';
import { claudeCli, cliError } from './claudeCli';
import { claudeConfigDir } from './claude/transcripts';
import { badRequest, conflict } from './errors';
import { baseRefFor, forgetCheckouts, git } from './git';
import { worktreePath } from './sessions';
import { addExclude, copyChecked, itemPaths, mcpConfig, probePath, projectRel, refuseSameName, removeExclude, targetPath, toTrash } from './skillMoves';
import { settingsFile } from './skillTiers';
import type { WorkStore } from './work';
import { chooseWorktreeName } from './worktrees';

const exists = (p: string) => lstat(p).then(() => true, () => false);
const readJson = async (p: string): Promise<any> => JSON.parse((await readFile(p, 'utf8').catch(() => 'null')) ?? 'null');
const writeJson = (p: string, v: unknown) => mkdir(dirname(p), { recursive: true }).then(() => writeFile(p, `${JSON.stringify(v, null, 2)}\n`));
type FileKind = 'skill' | 'command' | 'agent';
const isFileKind = (k: string): k is FileKind => k === 'skill' || k === 'command' || k === 'agent';

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'item';
}

/** Where a demoted item's copy waits until the project folder no longer has it committed (§6.3 step 5). */
export const heldPath = (home: string, projectId: string, rel: string) => join(home, 'held', projectId, rel);

/** What the person is told before they confirm, and what would make the move impossible. */
export interface MovePreview {
  steps: string[];
  warnings: string[];
}

const SECRETISH = /(key|token|secret|password|passwd|bearer|auth)/i;

/** An MCP server's configuration for a committed .mcp.json: each env and header value becomes a ${NAME} reference (S-I6). */
export function forProject(name: string, cfg: any): { cfg: any; refs: string[] } {
  const refs: string[] = [];
  const out = { ...cfg };
  if (cfg.env && typeof cfg.env === 'object') {
    out.env = Object.fromEntries(Object.keys(cfg.env).map((k) => (refs.push(k), [k, `\${${k}}`])));
  }
  if (cfg.headers && typeof cfg.headers === 'object') {
    out.headers = Object.fromEntries(
      Object.keys(cfg.headers).map((h) => {
        const ref = `${name}_${h}`.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
        refs.push(ref);
        return [h, `\${${ref}}`];
      }),
    );
  }
  return { cfg: out, refs };
}

/** Why an MCP server cannot go into the repository as it is: a secret in its arguments or address. */
function mcpBlocker(cfg: any): string | null {
  const args: string[] = Array.isArray(cfg?.args) ? cfg.args.map(String) : [];
  if (args.some((a) => SECRETISH.test(a) || /=[A-Za-z0-9_\-]{20,}/.test(a))) return 'Its arguments look like they hold a secret, which would be committed';
  if (typeof cfg?.url === 'string' && /[?&][^=]*(key|token|secret|auth)/i.test(cfg.url)) return 'Its address holds a secret, which would be committed';
  return null;
}

export interface PromotionDeps {
  home: string;
  projectId: string;
  root: string;
  work: WorkStore;
}

/** The item's change, worded for the sheet, the commit and the work's title. */
function wording(item: TierItem, to: Tier) {
  const what = `${item.name} ${item.kind === 'mcp-server' ? 'MCP server' : TIER_KIND_LABEL[item.kind].toLowerCase()}`;
  return to === 'project' ? `Add the ${what} to the project` : `Take the ${what} out of the project`;
}

async function baseTracks(root: string, base: string, rel: string): Promise<boolean> {
  const r = await git(root, ['ls-tree', '-r', '--name-only', base, '--', rel]);
  return r.ok && r.stdout.trim() !== '';
}

/** Checks that would refuse the move, and what will happen, before anything is touched. */
export async function previewReviewMove(d: PromotionDeps, board: TierBoard, item: TierItem, to: Tier, keepPersonal = true): Promise<MovePreview & { base: string }> {
  const base = await baseRefFor(d.root);
  if (!base) throw conflict('This repository has no commit to start a branch from');
  const warnings: string[] = [];
  const steps: string[] = [];
  const branchNote = `Vactory makes a branch from ${base} in a worktree of its own, commits only this change there, and puts it in Review. You create the pull request from Review.`;
  if (to === 'project') {
    if (isFileKind(item.kind)) {
      const rel = projectRel(item.kind, itemPaths(item, d.root).inKind);
      if (await baseTracks(d.root, base, rel)) throw conflict(`${base} already has ${rel}`);
      steps.push(`Commits ${rel} on a new branch.`, branchNote);
      if (item.tier === 'experimental') steps.push('Until the pull request is merged and your project folder has it, you keep using it as Experimental. Changes you make to it meanwhile are not in the pull request.');
      else steps.push(keepPersonal ? 'Your Personal copy stays, for your other projects. In this project Claude Code keeps using the Personal one, since a Personal skill comes first.' : 'When the pull request is merged, your Personal copy goes to the Trash, and your other projects no longer have it.');
    } else if (item.kind === 'plugin') {
      const settings = await readJson(join(d.root, '.claude', 'settings.json'));
      if (settings?.enabledPlugins?.[item.name] === true) throw conflict(`${item.name} is already enabled in the project’s .claude/settings.json`);
      steps.push(`Enables ${item.name} in .claude/settings.json, and declares its marketplace there, so teammates are offered it.`, branchNote);
    } else {
      const cfg = await mcpConfig(d.root, item.name, item.tier);
      const blocker = mcpBlocker(cfg);
      if (blocker) throw conflict(blocker);
      const { refs } = forProject(item.name, cfg);
      steps.push(`Adds ${item.name} to .mcp.json.`, branchNote);
      if (refs.length) warnings.push(`Its secrets are not committed: .mcp.json reads them from ${refs.map((r) => `\${${r}}`).join(', ')}, which each teammate sets in their environment.`);
      const command = typeof (cfg as any)?.command === 'string' ? (cfg as any).command : '';
      if (command.startsWith('/Users/') || command.startsWith('~')) warnings.push('Its command is in your home folder, where teammates do not have it.');
      warnings.push('Claude Code asks each teammate to approve a server from .mcp.json before it is used.');
    }
  } else {
    if (isFileKind(item.kind)) {
      const rel = projectRel(item.kind, itemPaths(item, d.root).inKind);
      if (!(await baseTracks(d.root, base, rel))) throw conflict(`${rel} is committed in your project folder’s branch, not on ${base}, so there is nothing to take out there`);
      refuseSameName(board, item, to);
      steps.push(`Removes ${rel} on a new branch.`, branchNote);
      steps.push(
        to === 'personal'
          ? 'Copies it to your Personal folder now. A Personal skill comes first, so nothing changes for you while the pull request is open.'
          : 'Keeps a copy, and ignores the path now. When your project folder no longer has it committed (after you pull the merge), Vactory puts the copy back, as Experimental.',
      );
    } else if (item.kind === 'plugin') {
      steps.push(`Installs ${item.name} for ${to === 'personal' ? 'all your projects' : 'this project only'} now, with Claude Code.`, `Removes it from .claude/settings.json on a new branch.`, branchNote);
    } else {
      refuseSameName(board, item, to);
      steps.push(`Adds ${item.name} for ${to === 'personal' ? 'all your projects' : 'this project only'} now, with Claude Code.`, `Removes it from .mcp.json on a new branch.`, branchNote);
    }
  }
  return { steps, warnings, base };
}

/** Runs `fn` in a new worktree on a new branch from `base`; the worktree and branch are removed if it throws. */
async function inNewWorktree<T>(root: string, base: string, name: string, fn: (wt: string, branch: string, worktree: string) => Promise<T>): Promise<T> {
  const worktree = await chooseWorktreeName(root, `skill-${slug(name)}`, () => false);
  const wt = worktreePath(root, worktree);
  const branch = `worktree-${worktree}`;
  // Like Claude Code's own worktrees, it lives in .claude/worktrees; that must never be committed from the project folder.
  if (!(await git(root, ['check-ignore', '-q', '--no-index', '--', '.claude/worktrees/x'])).ok) await addExclude(root, '.claude/worktrees', '.claude/worktrees/x').catch(() => {});
  const made = await git(root, ['worktree', 'add', '--no-track', '-b', branch, wt, base]);
  forgetCheckouts();
  if (!made.ok) throw conflict(`Could not make a worktree: ${made.stderr.trim()}`);
  try {
    return await fn(wt, branch, worktree);
  } catch (err) {
    await git(root, ['worktree', 'remove', '--force', wt]);
    await git(root, ['branch', '-D', branch]);
    forgetCheckouts();
    throw err;
  }
}

/**
 * Starts a move to or from Project: the change on its own branch, and the work in Review. Steps on this
 * Mac that must come first (a Personal copy, an install at the new scope, a held copy) are done before
 * the branch, so nothing is lost if the branch cannot be made (S-I4).
 */
export async function startReviewMove(d: PromotionDeps, board: TierBoard, item: TierItem, to: Tier, keepPersonal = true): Promise<{ item: WorkItem; commitError?: string }> {
  const { base } = await previewReviewMove(d, board, item, to, keepPersonal);
  const title = wording(item, to);
  const change: SkillChange = { itemId: item.id, kind: item.kind, name: item.name, from: item.tier, to, ...(to === 'project' && item.tier === 'personal' ? { keepPersonal } : {}) };
  const rel = isFileKind(item.kind) ? projectRel(item.kind, itemPaths(item, d.root).inKind) : undefined;
  if (rel) change.rel = rel;

  // First, on this Mac: what the person keeps using while the pull request is open.
  if (item.tier === 'project') {
    if (isFileKind(item.kind)) {
      const source = join(d.root, rel!);
      if (to === 'personal') await copyChecked(source, targetPath(item.kind, itemPaths(item, d.root).inKind, 'personal', d.root));
      else {
        const held = heldPath(d.home, d.projectId, rel!);
        if (await exists(held)) await rm(held, { recursive: true, force: true }); // a copy left by an earlier attempt
        await mkdir(dirname(held), { recursive: true });
        await copyChecked(source, held);
        await addExclude(d.root, rel!, probePath(item.kind, rel!));
      }
    } else if (item.kind === 'plugin') {
      const r = await claudeCli(['plugin', 'install', item.name, '--scope', to === 'personal' ? 'user' : 'local'], d.root);
      if (!r.ok) throw cliError(r, `Could not install ${item.name}`);
    } else {
      const cfg = (await readJson(join(d.root, '.mcp.json')))?.mcpServers?.[item.name];
      if (!cfg) throw badRequest(`${item.name} is not in .mcp.json`);
      const r = await claudeCli(['mcp', 'add-json', item.name, '-', '--scope', to === 'personal' ? 'user' : 'local'], d.root, JSON.stringify(cfg));
      if (!r.ok) throw cliError(r, `Could not add ${item.name}`);
    }
  }

  return inNewWorktree(d.root, base, item.name.replace(/^\//, '').replace(/@.*/, ''), async (wt, _branch, worktree) => {
    const paths: string[] = [];
    if (isFileKind(item.kind)) {
      if (to === 'project') {
        await copyChecked(itemPaths(item, d.root).source, join(wt, rel!));
        await git(wt, ['add', '-f', '--', rel!]); // .git/info/exclude is shared with this worktree, and ignores it
      } else {
        const r = await git(wt, ['rm', '-r', '-q', '--', rel!]);
        if (!r.ok) throw conflict(`Could not remove ${rel}: ${r.stderr.trim()}`);
      }
      paths.push(rel!);
    } else if (item.kind === 'plugin') {
      const file = settingsFile('project', wt);
      const settings = (await readJson(file)) ?? {};
      const marketplace = item.name.split('@')[1];
      if (to === 'project') {
        settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [item.name]: true };
        const known = (await readJson(join(claudeConfigDir(), 'plugins', 'known_marketplaces.json'))) ?? {};
        const source = known[marketplace]?.source;
        if (marketplace && source && !settings.extraKnownMarketplaces?.[marketplace]) settings.extraKnownMarketplaces = { ...(settings.extraKnownMarketplaces ?? {}), [marketplace]: { source } };
      } else {
        delete settings.enabledPlugins?.[item.name];
        const stillUsed = Object.keys(settings.enabledPlugins ?? {}).some((k) => k.endsWith(`@${marketplace}`));
        if (!stillUsed && settings.extraKnownMarketplaces) delete settings.extraKnownMarketplaces[marketplace];
      }
      await writeJson(file, settings);
      await git(wt, ['add', '-f', '--', '.claude/settings.json']);
      paths.push('.claude/settings.json');
    } else {
      const file = join(wt, '.mcp.json');
      const mcp = (await readJson(file)) ?? {};
      mcp.mcpServers = mcp.mcpServers ?? {};
      if (to === 'project') {
        if (mcp.mcpServers[item.name]) throw conflict(`.mcp.json on the base already has ${item.name}`);
        mcp.mcpServers[item.name] = forProject(item.name, await mcpConfig(d.root, item.name, item.tier)).cfg;
      } else delete mcp.mcpServers[item.name];
      await writeJson(file, mcp);
      await git(wt, ['add', '-f', '--', '.mcp.json']);
      paths.push('.mcp.json');
    }
    // With the person's identity and hooks (never --no-verify). A hook that refuses leaves the change for Review's Commit.
    const commit = await git(wt, ['commit', '-q', '--cleanup=whitespace', '-m', title], 300_000);
    const commitError = commit.ok ? undefined : (commit.stdout.trim() || commit.stderr.trim()).slice(-2000) || 'The commit was refused';
    const work = await d.work.createInReview(d.projectId, { title, checkout: { kind: 'worktree', name: worktree, path: wt, baseRef: base }, skillChange: change });
    return { item: work, ...(commitError ? { commitError } : {}) };
  });
}

/** Moves still open: their board items show "In Review". */
export function pendingMoves(items: WorkItem[]) {
  return items.filter((i) => i.skillChange && i.phase !== 'done').map((i) => ({ itemId: i.skillChange!.itemId, workItemId: i.id, to: i.skillChange!.to, title: i.title }));
}

const merged = (i: WorkItem) => i.phase === 'done' && !closedByYou(i);

/**
 * What is left on this Mac after a skill change's work is done, run each time the board is read, from
 * what git and the files say then (the person pulls a merge in their own time):
 * - added to Project from Experimental: the exclude line goes once the project folder has it committed;
 * - added from Personal without keeping it: the Personal copy goes to the Trash at the merge;
 * - taken out to Experimental: the held copy goes back once the folder no longer has it committed.
 * Work closed without a merge undoes what was done in advance (the exclude line, the held copy).
 */
export async function settleSkillChanges(d: PromotionDeps): Promise<void> {
  for (const w of await d.work.list(d.projectId)) {
    const c = w.skillChange;
    if (!c || c.settledAt || w.phase !== 'done') continue;
    let settled = true;
    if (c.rel && isFileKind(c.kind)) {
      const tracked = (await git(d.root, ['ls-files', '--', c.rel])).stdout.trim() !== '';
      const held = heldPath(d.home, d.projectId, c.rel);
      if (!merged(w)) {
        if (c.from === 'project' && c.to === 'experimental') {
          if (tracked) await removeExclude(d.root, c.rel);
          await rm(held, { recursive: true, force: true });
        }
      } else if (c.to === 'project') {
        if (c.from === 'experimental') {
          if (tracked) await removeExclude(d.root, c.rel);
          else settled = false;
        }
        if (c.from === 'personal' && c.keepPersonal === false) {
          const inKind = c.rel.split('/').slice(2).join('/');
          const personal = targetPath(c.kind, inKind, 'personal', d.root);
          if (await exists(personal)) await toTrash(personal);
        }
      } else if (c.from === 'project' && c.to === 'experimental') {
        if (tracked) settled = false;
        else {
          if (!(await exists(join(d.root, c.rel))) && (await exists(held))) await copyChecked(held, join(d.root, c.rel));
          await rm(held, { recursive: true, force: true });
        }
      }
    }
    if (settled) await d.work.update(d.projectId, w.id, (i) => (i.skillChange!.settledAt = new Date().toISOString()), { touch: false });
  }
}
