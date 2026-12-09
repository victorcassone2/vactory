/**
 * The Skills screen's board (docs/plans/skill-tiers.md §6.1): skills, commands, agents, plugins and
 * MCP servers in three tiers. An item's tier is read from the files and git every time, never stored
 * (T-D2): in the project's folder, committed is Project, ignored is Experimental, and neither is
 * Experimental marked "not ignored", since the next `git add -A` would commit it.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { Tier, TierBoard, TierItem, TierKind, TierMove } from '../shared/skills';
import { TIERS } from '../shared/skills';
import { claudeConfigDir } from './claude/transcripts';
import { defaultBase, git, projectCheckouts } from './git';
import { ITEM_DIRS } from './linkFolders';
import type { Artifact, Inventory } from './system/discovery';
import { tildify } from './system/discovery';

const posix = (p: string) => p.split(sep).join('/');
const readJson = async (p: string): Promise<any> => JSON.parse((await readFile(p, 'utf8').catch(() => 'null')) ?? 'null');
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);

/** What git says about the files under the project's `.claude/{skills,commands,agents}`. */
export interface GitFacts {
  isRepo: boolean;
  tracked: Set<string>;
  modified: Set<string>;
  /** Untracked and not ignored. */
  loose: Set<string>;
  /** For an ignored path: the file and line of the rule that ignores it. */
  ignoredBy: Map<string, { source: string; line: number; pattern: string }>;
}

const SPOTS = ITEM_DIRS.map((d) => `.claude/${d}`);
const list = (r: { ok: boolean; stdout: string }) => new Set(r.ok ? r.stdout.split('\0').filter(Boolean) : []);

export async function gitFacts(root: string, experimental: string[]): Promise<GitFacts> {
  const top = await git(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { isRepo: false, tracked: new Set(), modified: new Set(), loose: new Set(), ignoredBy: new Map() };
  const [tracked, modified, loose] = await Promise.all([
    git(root, ['ls-files', '-z', '--', ...SPOTS]),
    git(root, ['ls-files', '-z', '-m', '--', ...SPOTS]),
    git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...SPOTS]),
  ]);
  const ignoredBy = new Map<string, { source: string; line: number; pattern: string }>();
  if (experimental.length) {
    // -v -z: source, line, pattern and path for each ignored path; paths that are not ignored are left out.
    const r = await git(root, ['check-ignore', '-v', '-z', '--no-index', '--stdin'], 15_000, experimental.map((p) => `${p}\0`).join(''));
    const f = r.stdout.split('\0');
    for (let i = 0; i + 3 < f.length; i += 4) if (f[i + 3]) ignoredBy.set(f[i + 3], { source: f[i], line: Number(f[i + 1]), pattern: f[i + 2] });
  }
  return { isRepo: true, tracked: list(tracked), modified: list(modified), loose: list(loose), ignoredBy };
}

const under = (set: Set<string>, rel: string, dir: boolean) => (dir ? [...set].some((f) => f.startsWith(`${rel}/`)) : set.has(rel));

/** The path inside an item that git is asked about: a skill's SKILL.md, or the file itself. */
const probe = (rel: string, kind: TierKind) => (kind === 'skill' ? `${rel}/SKILL.md` : rel);

// ------------------------------------------------------------------ plugins

interface PluginRecord {
  scope?: string;
  projectPath?: string | null;
  installPath?: string;
  version?: string;
}

/** What a plugin brings, from its installed files: skills, commands, agents, hooks, MCP servers. */
async function pluginContents(dir: string | undefined): Promise<string[]> {
  if (!dir) return [];
  const count = async (sub: string, test: (name: string) => boolean) => (await readdir(join(dir, sub)).catch(() => [] as string[])).filter(test).length;
  const out: string[] = [];
  const skills = await count('skills', () => true);
  const commands = await count('commands', (n) => n.endsWith('.md'));
  const agents = await count('agents', (n) => n.endsWith('.md'));
  if (skills) out.push(`${skills} skill${skills > 1 ? 's' : ''}`);
  if (commands) out.push(`${commands} command${commands > 1 ? 's' : ''}`);
  if (agents) out.push(`${agents} agent${agents > 1 ? 's' : ''}`);
  const hooks = (await readJson(join(dir, 'hooks', 'hooks.json')))?.hooks;
  if (hooks && Object.keys(hooks).length) out.push('hooks');
  const mcp = await readJson(join(dir, '.mcp.json'));
  const servers = Object.keys(mcp?.mcpServers ?? mcp ?? {}).length;
  if (servers) out.push(`${servers} MCP server${servers > 1 ? 's' : ''}`);
  return out;
}

/** The settings file each tier declares plugins in. */
export function settingsFile(tier: Tier, root: string, claudeDir = claudeConfigDir()): string {
  return tier === 'personal' ? join(claudeDir, 'settings.json') : tier === 'experimental' ? join(root, '.claude', 'settings.local.json') : join(root, '.claude', 'settings.json');
}
const SCOPE_TIER: Record<string, Tier> = { user: 'personal', local: 'experimental', project: 'project' };

async function plugins(root: string): Promise<TierItem[]> {
  const claudeDir = claudeConfigDir();
  const installed: Record<string, PluginRecord[]> = (await readJson(join(claudeDir, 'plugins', 'installed_plugins.json')))?.plugins ?? {};
  const markets: Record<string, any> = (await readJson(join(claudeDir, 'plugins', 'known_marketplaces.json'))) ?? {};
  const out: TierItem[] = [];
  for (const tier of TIERS) {
    const enabled: Record<string, unknown> = (await readJson(settingsFile(tier, root, claudeDir)))?.enabledPlugins ?? {};
    // An install record counts for this project only: user scope, or local/project scope recorded for this folder.
    const records = Object.entries(installed).flatMap(([key, recs]) => (recs ?? []).filter((r) => SCOPE_TIER[r.scope ?? 'user'] === tier && (tier === 'personal' || r.projectPath === root)).map((r) => [key, r] as const));
    const keys = new Set([...Object.keys(enabled), ...records.map(([k]) => k)]);
    for (const key of keys) {
      const record = records.find(([k]) => k === key)?.[1];
      const anyRecord = record ?? installed[key]?.[0];
      const marketplace = key.split('@')[1] ?? '';
      const manifest = anyRecord?.installPath ? await readJson(join(anyRecord.installPath, '.claude-plugin', 'plugin.json')) : null;
      const source = markets[marketplace]?.source;
      const on = enabled[key] === true;
      out.push({
        id: `plugin:${tier}:${key}`,
        artifactId: `plugin:plugin:${key}`,
        kind: 'plugin',
        name: key,
        description: manifest?.description,
        tier,
        why: tier === 'personal' ? 'In ~/.claude/settings.json' : tier === 'experimental' ? 'In .claude/settings.local.json' : 'In .claude/settings.json',
        plugin: {
          marketplace,
          version: anyRecord?.version,
          enabled: on,
          installed: !!anyRecord?.installPath && (await isDir(anyRecord.installPath)),
          contents: await pluginContents(anyRecord?.installPath),
          fromFolder: source?.source === 'directory' || source?.source === 'file',
        },
        moves: [],
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ board

/** Same name, same namespace: skills and commands share one (/name), agents have their own. */
function clashes(items: TierItem[]) {
  const space = (i: TierItem) => (i.kind === 'agent' ? 'agent' : i.kind === 'skill' || i.kind === 'command' ? 'slash' : null);
  const key = (i: TierItem) => `${space(i)}:${i.name.replace(/^\//, '')}`;
  const groups = new Map<string, TierItem[]>();
  for (const i of items) if (space(i)) groups.set(key(i), [...(groups.get(key(i)) ?? []), i]);
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const i of g) {
      const other = g.find((o) => o !== i)!;
      // Documented: a Personal skill wins over a project one; a project agent wins over a Personal one; a skill over a command.
      let wins: 'this' | 'other' | undefined;
      const projectFolder = (t: Tier) => t !== 'personal';
      if (i.kind === 'skill' && other.kind === 'skill' && i.tier !== other.tier && (i.tier === 'personal' || other.tier === 'personal')) wins = i.tier === 'personal' ? 'this' : 'other';
      else if (i.kind === 'agent' && other.kind === 'agent' && projectFolder(i.tier) !== projectFolder(other.tier)) wins = projectFolder(i.tier) ? 'this' : 'other';
      else if (i.kind !== other.kind && i.tier === other.tier) wins = i.kind === 'skill' ? 'this' : 'other';
      i.sameName = { tier: other.tier, kind: other.kind, ...(wins ? { wins } : {}) };
    }
  }
}

/** Where each item may go, and why not. Every move to or from Project goes through Review (§2). */
function movesFor(i: TierItem, isRepo: boolean): TierMove[] {
  return TIERS.filter((t) => t !== i.tier).map((to) => {
    const viaReview = to === 'project' || i.tier === 'project';
    const no = (reason: string): TierMove => ({ to, allowed: false, viaReview, reason });
    if (i.pending) return no('A move of this item is already in Review');
    if (viaReview && !isRepo) return no('This project is not a git repository');
    if (i.kind === 'plugin' && to === 'project' && i.plugin?.fromFolder) return no('Its marketplace is a folder on this Mac, which teammates cannot reach');
    if (i.kind === 'plugin' && !i.plugin?.installed && to !== 'project') return no('It is not installed on this Mac');
    return { to, allowed: true, viaReview };
  });
}

export interface PendingMove {
  itemId: string;
  workItemId: string;
  to: Tier;
  title: string;
}

/**
 * The board for a project: System's discovery supplies the items and their descriptions; git, the
 * settings files and Claude Code's plugin records decide the tiers.
 */
export async function tierBoard(root: string, inv: Inventory, pending: PendingMove[] = []): Promise<TierBoard> {
  const own = inv.artifacts.filter((a) => (a.kind === 'skill' || a.kind === 'command' || a.kind === 'agent') && !a.provider && (a.scope === 'user' || a.scope === 'project') && a.path);
  const inFolder = own.filter((a) => a.scope === 'project').map((a) => ({ a, rel: posix(relative(root, a.kind === 'skill' ? a.dir! : a.path!)) }));
  const facts = await gitFacts(root, inFolder.map(({ a, rel }) => probe(rel, a.kind as TierKind)));
  const items: TierItem[] = [];
  const base = (a: Artifact, tier: Tier, why: string, extra: Partial<TierItem> = {}): TierItem => ({
    // Short and unique: relative to the project for its own items, ~ for Personal ones.
    id: `${a.kind}:${tier}:${a.kind === 'skill' ? a.displayPath?.replace(/\/SKILL\.md$/, '') : a.displayPath}`,
    kind: a.kind as TierKind,
    name: a.name,
    description: a.description,
    invocation: a.invocation,
    tier,
    why,
    displayPath: a.kind === 'skill' ? a.displayPath?.replace(/\/SKILL\.md$/, '') : a.displayPath,
    file: a.path,
    artifactId: a.id,
    moves: [],
    ...extra,
  });
  for (const a of own.filter((x) => x.scope === 'user')) items.push(base(a, 'personal', `In ${tildify(a.kind === 'skill' ? a.dir! : a.path!).replace(/\/[^/]+$/, '')}`));
  for (const { a, rel } of inFolder) {
    const dir = a.kind === 'skill';
    if (!facts.isRepo) items.push(base(a, 'project', 'In the project (not a git repository)'));
    else if (under(facts.tracked, rel, dir)) items.push(base(a, 'project', 'Committed', under(facts.modified, rel, dir) || under(facts.loose, rel, dir) ? { changed: true } : {}));
    else if (under(facts.loose, rel, dir)) items.push(base(a, 'experimental', 'Not committed, and not ignored', { notIgnored: true }));
    else {
      const rule = facts.ignoredBy.get(probe(rel, a.kind as TierKind));
      items.push(base(a, 'experimental', rule ? `Ignored by ${rule.source}, line ${rule.line}` : 'Ignored'));
    }
  }
  items.push(...(await plugins(root)));
  for (const a of inv.artifacts.filter((x) => x.kind === 'mcp-server' && (x.scope === 'user' || x.scope === 'local' || x.scope === 'project'))) {
    const tier = SCOPE_TIER[a.scope];
    const transport = a.facts.find((f) => f.label === 'Transport')?.value ?? 'unknown';
    const target = a.facts.find((f) => f.label === 'Host' || f.label === 'Command')?.value;
    const off = a.facts.some((f) => f.label === 'Status' && /disabled/i.test(f.value));
    items.push({
      id: `mcp-server:${tier}:${a.name}`,
      artifactId: a.id,
      kind: 'mcp-server',
      name: a.name,
      description: off ? `${a.description} · disabled for this project` : a.description,
      tier,
      why: tier === 'project' ? 'In .mcp.json' : tier === 'experimental' ? 'In ~/.claude.json, for this project' : 'In ~/.claude.json',
      mcp: { transport, target },
      moves: [],
    });
  }
  for (const p of pending) {
    const i = items.find((x) => x.id === p.itemId);
    if (i) i.pending = { workItemId: p.workItemId, to: p.to, title: p.title };
  }
  clashes(items);
  for (const i of items) i.moves = movesFor(i, facts.isRepo);
  const provided = { anthropic: 0, plugin: 0, organization: 0 };
  for (const a of inv.artifacts) if (a.provider && (a.kind === 'skill' || a.kind === 'command' || a.kind === 'agent')) provided[a.provider]++;
  const main = (await projectCheckouts(root)).find((c) => c.main);
  const baseRef = await defaultBase(root);
  return {
    items,
    provided,
    isRepo: facts.isRepo,
    ...(baseRef && main?.branch && main.branch !== baseRef.branch ? { folderBranch: main.branch, base: baseRef.branch } : {}),
    readAt: new Date().toISOString(),
  };
}
