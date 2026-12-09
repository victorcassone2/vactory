/**
 * Adding what the person has seen in a preview (skillSources.ts) to a tier, and the marketplaces
 * Claude Code knows (docs/plans/skill-tiers.md §6.5). To Project is "to Experimental, then promote"
 * (T-D7): one path into the repository.
 */
import { cp, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Tier, TierBoard, TierItem, TierKind } from '../shared/skills';
import { claudeCli, cliError } from './claudeCli';
import { claudeConfigDir } from './claude/transcripts';
import { badRequest, conflict } from './errors';
import { addExclude, copyChecked, probePath, projectRel, refuseSameName, targetPath } from './skillMoves';
import type { AddCandidate } from './skillSources';

const exists = (p: string) => lstat(p).then(() => true, () => false);
const readJson = async (p: string): Promise<any> => JSON.parse((await readFile(p, 'utf8').catch(() => 'null')) ?? 'null');
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** The folder or file name an added item gets: its own name when that is a safe one, else its folder's. */
function fileName(c: AddCandidate): string {
  const own = c.name.replace(/^\//, '');
  const base = c.kind === 'skill' ? (NAME.test(own) ? own : basename(c.path)) : NAME.test(own) ? own : basename(c.path, '.md');
  if (!NAME.test(base)) throw badRequest(`“${c.name}” cannot be used as a file name`);
  return c.kind === 'skill' ? base : `${base}.md`;
}

/**
 * A skill, command or agent from the incoming folder into Personal or Experimental (ignored first,
 * S-I2). Returns where it went, relative to the project for Experimental.
 */
export async function addFiles(root: string, board: TierBoard, incoming: string, c: AddCandidate, tier: Exclude<Tier, 'project'>, kindOverride?: 'command' | 'agent'): Promise<string> {
  const kind = (c.kind === 'command' || c.kind === 'agent') && kindOverride ? kindOverride : c.kind;
  if (kind !== 'skill' && kind !== 'command' && kind !== 'agent') throw badRequest('That is not a skill, command or agent');
  const inKind = fileName({ ...c, kind });
  const probe = { kind, name: kind === 'command' ? `/${inKind.replace(/\.md$/, '')}` : c.name, tier: 'experimental' } as TierItem;
  refuseSameName(board, probe, tier);
  const target = targetPath(kind, inKind, tier, root);
  if (await exists(target)) throw conflict(`${target} already exists`);
  const rel = projectRel(kind, inKind);
  if (tier === 'experimental') await addExclude(root, rel, probePath(kind, rel));
  await mkdir(join(target, '..'), { recursive: true });
  await copyChecked(join(incoming, c.path), target);
  return rel;
}

// ------------------------------------------------------------------ plugins and marketplaces

/** Vactory's own marketplace, in a folder on this Mac, for plugins that come as a folder or a zip. */
export const LOCAL_MARKETPLACE = 'vactory-local';
const localMarketplace = (home: string) => join(home, 'plugin-marketplace');

/**
 * A plugin from a folder or zip: copied into Vactory's own marketplace, which Claude Code is told about
 * (once) or asked to read again, then installed at the tier's scope by Claude Code (S-I7).
 */
export async function addPlugin(home: string, root: string, incoming: string, c: AddCandidate, tier: Exclude<Tier, 'project'>): Promise<string> {
  if (!NAME.test(c.name)) throw badRequest(`“${c.name}” cannot be used as a plugin name`);
  const dir = localMarketplace(home);
  const manifestFile = join(dir, '.claude-plugin', 'marketplace.json');
  const manifest = (await readJson(manifestFile)) ?? { name: LOCAL_MARKETPLACE, owner: { name: 'Vactory' }, description: 'Plugins added in Vactory from a folder or a zip', plugins: [] };
  const target = join(dir, 'plugins', c.name);
  if (await exists(target)) throw conflict(`A plugin named ${c.name} was already added. Remove it from Vactory’s marketplace (${target}) first.`);
  await mkdir(join(dir, 'plugins'), { recursive: true });
  await cp(join(incoming, c.path), target, { recursive: true, errorOnExist: true, force: false });
  manifest.plugins = [...manifest.plugins.filter((p: any) => p.name !== c.name), { name: c.name, source: `./plugins/${c.name}`, ...(c.description ? { description: c.description } : {}) }];
  await mkdir(join(dir, '.claude-plugin'), { recursive: true });
  await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  const known = (await readJson(join(claudeConfigDir(), 'plugins', 'known_marketplaces.json'))) ?? {};
  const told = known[LOCAL_MARKETPLACE] ? await claudeCli(['plugin', 'marketplace', 'update', LOCAL_MARKETPLACE], root) : await claudeCli(['plugin', 'marketplace', 'add', dir], root);
  if (!told.ok) throw cliError(told, 'Claude Code could not read Vactory’s marketplace');
  const key = `${c.name}@${LOCAL_MARKETPLACE}`;
  const r = await claudeCli(['plugin', 'install', key, '--scope', tier === 'personal' ? 'user' : 'local'], root);
  if (!r.ok) throw cliError(r, `Could not install ${key}`);
  return key;
}

/** Adds a marketplace: from GitHub by its address, or a downloaded one kept in a folder of Vactory's. */
export async function addMarketplace(home: string, root: string, source: { address?: string; incoming?: string; path?: string; name?: string }): Promise<void> {
  let from = source.address;
  if (!from) {
    if (!source.incoming || source.path === undefined || !source.name || !NAME.test(source.name)) throw badRequest('Nothing to add');
    const dir = join(home, 'marketplaces', source.name);
    if (await exists(dir)) await rm(dir, { recursive: true, force: true });
    await mkdir(join(home, 'marketplaces'), { recursive: true });
    await cp(join(source.incoming, source.path), dir, { recursive: true });
    from = dir;
  }
  const r = await claudeCli(['plugin', 'marketplace', 'add', from], root);
  if (!r.ok) throw cliError(r, 'Claude Code could not add the marketplace');
}

export interface MarketplacePlugin {
  name: string;
  key: string;
  description?: string;
  /** Tiers it is installed in for this project. */
  tiers: Tier[];
}
export interface Marketplace {
  name: string;
  source: string;
  fromFolder: boolean;
  plugins: MarketplacePlugin[];
}

/** The marketplaces Claude Code knows on this Mac, with their plugins and where each is installed for this project. */
export async function marketplaces(board: TierBoard): Promise<Marketplace[]> {
  const known: Record<string, any> = (await readJson(join(claudeConfigDir(), 'plugins', 'known_marketplaces.json'))) ?? {};
  const out: Marketplace[] = [];
  for (const [name, m] of Object.entries(known)) {
    const manifest = m?.installLocation ? await readJson(join(m.installLocation, '.claude-plugin', 'marketplace.json')) : null;
    const src = m?.source ?? {};
    const source = src.repo ?? src.url ?? src.path ?? name;
    const plugins = (Array.isArray(manifest?.plugins) ? manifest.plugins : [])
      .filter((p: any) => typeof p?.name === 'string')
      .map((p: any) => {
        const key = `${p.name}@${name}`;
        return { name: p.name, key, description: typeof p.description === 'string' ? p.description : undefined, tiers: board.items.filter((i) => i.kind === 'plugin' && i.name === key).map((i) => i.tier) };
      });
    out.push({ name, source: String(source), fromFolder: src.source === 'directory' || src.source === 'file', plugins });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Installs a marketplace's plugin at a tier's scope (Project: at local scope first, then promoted). */
export async function installPlugin(root: string, key: string, tier: Exclude<Tier, 'project'>): Promise<void> {
  if (!/^[\w.-]+@[\w.-]+$/.test(key)) throw badRequest('Invalid plugin');
  const r = await claudeCli(['plugin', 'install', key, '--scope', tier === 'personal' ? 'user' : 'local'], root);
  if (!r.ok) throw cliError(r, `Could not install ${key}`);
}

export const isFileKind = (k: TierKind | 'marketplace'): k is 'skill' | 'command' | 'agent' => k === 'skill' || k === 'command' || k === 'agent';
