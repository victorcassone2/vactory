/**
 * Moving items between Personal and Experimental: on this Mac only, nothing in the repository changes
 * (docs/plans/skill-tiers.md §6.4). Moves to or from Project go through Review (skillPromotion.ts).
 *
 * S-I2: an Experimental item is ignored before its files are written. S-I4: the target is written and
 * checked before the source goes to the Trash; a name already in the target tier is refused.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { Tier, TierBoard, TierItem } from '../shared/skills';
import { claudeCli, cliError } from './claudeCli';
import { claudeConfigDir } from './claude/transcripts';
import { badRequest, conflict } from './errors';
import { git } from './git';

const exists = (p: string) => lstat(p).then(() => true, () => false);
const posix = (p: string) => p.split(sep).join('/');
const KIND_DIR = { skill: 'skills', command: 'commands', agent: 'agents' } as const;
type FileKind = keyof typeof KIND_DIR;

// ------------------------------------------------------------------ .git/info/exclude

/** The exclude file of the project's repository (shared by all its worktrees), and the project's place in the repository. */
async function excludeFile(root: string): Promise<{ file: string; prefix: string }> {
  const [path, prefix] = await Promise.all([git(root, ['rev-parse', '--git-path', 'info/exclude']), git(root, ['rev-parse', '--show-prefix'])]);
  if (!path.ok) throw badRequest('This project is not a git repository');
  return { file: resolve(root, path.stdout.trim()), prefix: prefix.stdout.trim() };
}

/** The patterns that name exactly this path, as Vactory writes them and as the person does (with or without "/" around). */
const sameRule = (line: string, full: string) => [`/${full}`, `/${full}/`, full, `${full}/`].includes(line.trim());

/**
 * Ignores `rel` (relative to the project) with a line in .git/info/exclude, then checks git agrees: a
 * committed .gitignore can un-ignore a path, and .git/info/exclude cannot overrule it.
 */
export async function addExclude(root: string, rel: string, probe: string): Promise<void> {
  const { file, prefix } = await excludeFile(root);
  const full = `${prefix}${rel}`;
  const text = (await readFile(file, 'utf8').catch(() => '')) ?? '';
  const lines = text.split('\n');
  if (!lines.some((l) => sameRule(l, full))) {
    await writeFile(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}/${full}\n`);
  }
  if (!(await git(root, ['check-ignore', '-q', '--no-index', '--', probe])).ok) {
    await removeExclude(root, rel);
    throw conflict(`The project’s .gitignore keeps ${rel} from being ignored, so it would be committed. Change the .gitignore first.`);
  }
}

/** Removes the lines that name exactly `rel`; a broader rule (a folder, a wildcard, the .gitignore) is left alone. */
export async function removeExclude(root: string, rel: string): Promise<void> {
  const { file, prefix } = await excludeFile(root);
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text == null) return;
  const kept = text.split('\n').filter((l) => !sameRule(l, `${prefix}${rel}`));
  if (kept.length !== text.split('\n').length) await writeFile(file, kept.join('\n'));
}

// ------------------------------------------------------------------ files

/** Every file under `p` (or `p` itself) with its content hash, relative to `p`. */
async function fingerprint(p: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (abs: string, rel: string) => {
    const st = await lstat(abs);
    if (st.isDirectory()) for (const name of await readdir(abs)) await walk(join(abs, name), rel ? `${rel}/${name}` : name);
    else out.set(rel, st.isSymbolicLink() ? `link` : createHash('sha1').update(await readFile(abs)).digest('hex'));
  };
  await walk(p, '');
  return out;
}

async function sameContent(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([fingerprint(a), fingerprint(b)]);
  return x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);
}

/** Copies, refusing to overwrite anything, then checks every file arrived unchanged (S-I4). */
export async function copyChecked(from: string, to: string): Promise<void> {
  if (await exists(to)) throw conflict(`${to} already exists`);
  await cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
  if (!(await sameContent(from, to))) throw new Error(`The copy at ${to} does not match ${from}; nothing was removed`);
}

/** Moves to the Trash with macOS's own `trash`, so the person can put it back (FACTORY_TRASH_PATH stands in for it in tests). */
export function toTrash(path: string): Promise<void> {
  const bin = process.env.FACTORY_TRASH_PATH || '/usr/bin/trash';
  return new Promise((ok, fail) => execFile(bin, [path], { timeout: 30_000 }, (err, _o, stderr) => (err ? fail(new Error(`Could not move ${path} to the Trash: ${String(stderr).trim() || err.message}`)) : ok())));
}

/** Where a skill, command or agent lives: the folder or file to move, and its path inside its kind's folder (a command keeps its namespace folders). */
export function itemPaths(item: TierItem, root: string): { source: string; inKind: string } {
  if (!item.file || !(item.kind in KIND_DIR)) throw badRequest('This item has no files to move');
  const kind = item.kind as FileKind;
  const source = kind === 'skill' ? dirname(item.file) : item.file;
  const base = item.tier === 'personal' ? join(claudeConfigDir(), KIND_DIR[kind]) : join(root, '.claude', KIND_DIR[kind]);
  const inKind = kind === 'skill' ? basename(source) : posix(relative(base, source));
  if (inKind.startsWith('..')) throw badRequest('This item is not where its kind is kept');
  return { source, inKind };
}

/** In the project: `.claude/<kind>/<inKind>`; for Personal: the Claude Code folder's `<kind>/<inKind>`. */
export function targetPath(kind: FileKind, inKind: string, tier: Tier, root: string): string {
  return tier === 'personal' ? join(claudeConfigDir(), KIND_DIR[kind], inKind) : join(root, '.claude', KIND_DIR[kind], inKind);
}
export const projectRel = (kind: FileKind, inKind: string) => `.claude/${KIND_DIR[kind]}/${inKind}`;
export const probePath = (kind: FileKind, rel: string) => (kind === 'skill' ? `${rel}/SKILL.md` : rel);

/** Refuses a move into a tier that already has an item of that name (Claude Code would pick one of them). */
export function refuseSameName(board: TierBoard, item: TierItem, to: Tier) {
  const space = (k: string) => (k === 'agent' ? 'agent' : k === 'skill' || k === 'command' ? 'slash' : k);
  const clash = board.items.find((o) => o.tier === to && space(o.kind) === space(item.kind) && o.name.replace(/^\//, '') === item.name.replace(/^\//, ''));
  if (clash) throw conflict(`${to === 'personal' ? 'Personal' : to === 'experimental' ? 'Experimental' : 'Project'} already has ${clash.kind === 'mcp-server' ? 'an MCP server' : `a ${clash.kind}`} named ${clash.name}`);
}

// ------------------------------------------------------------------ moves on this Mac

/** Claude Code's JSON for an MCP server, with its secrets: read here, sent only to the CLI on stdin (S-I6). */
export async function mcpConfig(root: string, name: string, tier: Tier): Promise<unknown> {
  const file = process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : join(process.env.HOME ?? '', '.claude.json');
  const global = JSON.parse((await readFile(file, 'utf8').catch(() => 'null')) ?? 'null');
  const cfg = tier === 'personal' ? global?.mcpServers?.[name] : global?.projects?.[root]?.mcpServers?.[name];
  if (!cfg) throw badRequest(`The MCP server ${name} was not found in Claude Code’s configuration`);
  return cfg;
}

/**
 * Personal ↔ Experimental. Files: the rule first (to Experimental), then a checked copy, then the source
 * to the Trash and its rule removed (from Experimental). Plugins and MCP servers: Claude Code's CLI
 * adds at the new scope first, then removes at the old one.
 */
export async function moveOnThisMac(root: string, board: TierBoard, item: TierItem, to: 'personal' | 'experimental'): Promise<void> {
  if (item.tier === 'project' || item.tier === to) throw badRequest('That move is not on this Mac');
  refuseSameName(board, item, to);
  const scope = (t: Tier) => (t === 'personal' ? 'user' : 'local');
  if (item.kind === 'plugin') {
    const add = await claudeCli(['plugin', 'install', item.name, '--scope', scope(to)], root);
    if (!add.ok) throw cliError(add, `Could not install ${item.name} for ${to === 'personal' ? 'all your projects' : 'this project'}`);
    if (item.plugin && !item.plugin.enabled) await claudeCli(['plugin', 'disable', item.name, '--scope', scope(to)], root);
    const rm = await claudeCli(['plugin', 'uninstall', item.name, '--scope', scope(item.tier)], root);
    if (!rm.ok) throw cliError(rm, `Installed at the new place, but could not remove it from the old one`);
    return;
  }
  if (item.kind === 'mcp-server') {
    const cfg = await mcpConfig(root, item.name, item.tier);
    const add = await claudeCli(['mcp', 'add-json', item.name, '-', '--scope', scope(to)], root, JSON.stringify(cfg));
    if (!add.ok) throw cliError(add, `Could not add ${item.name}`);
    const rm = await claudeCli(['mcp', 'remove', item.name, '--scope', scope(item.tier)], root);
    if (!rm.ok) throw cliError(rm, `Added at the new place, but could not remove it from the old one`);
    return;
  }
  const kind = item.kind as FileKind;
  const { source, inKind } = itemPaths(item, root);
  const target = targetPath(kind, inKind, to, root);
  const rel = projectRel(kind, inKind);
  if (await exists(target)) throw conflict(`${target} already exists`);
  if (to === 'experimental') await addExclude(root, rel, probePath(kind, rel));
  await copyChecked(source, target);
  await toTrash(source);
  if (item.tier === 'experimental') await removeExclude(root, rel);
}

/** "Keep experimental" for an item neither committed nor ignored: ignore it where it is. */
export async function keepExperimental(root: string, item: TierItem): Promise<void> {
  if (!item.notIgnored) throw badRequest('Only an item that is neither committed nor ignored can be kept this way');
  const kind = item.kind as FileKind;
  const rel = projectRel(kind, itemPaths(item, root).inKind);
  await addExclude(root, rel, probePath(kind, rel));
}

/** What a move on this Mac will do, for the sheet the person confirms. `others`: the person's other projects in Vactory. */
export function previewLocalMove(item: TierItem, to: 'personal' | 'experimental', others: string[]): { steps: string[]; warnings: string[] } {
  const steps: string[] = [];
  const warnings: string[] = [];
  const lose = others.length ? `Your other projects (${others.join(', ')}) no longer have it.` : 'Your other projects no longer have it.';
  if (item.kind === 'plugin') {
    steps.push(to === 'experimental' ? `Claude Code installs ${item.name} for this project only, then uninstalls it for all your projects.` : `Claude Code installs ${item.name} for all your projects, then uninstalls it for this project only.`);
    if (to === 'experimental') warnings.push(lose);
    steps.push('Sessions that are running get it at their next start.');
  } else if (item.kind === 'mcp-server') {
    steps.push(to === 'experimental' ? `Claude Code adds ${item.name} for this project only, then removes it for all your projects.` : `Claude Code adds ${item.name} for all your projects, then removes it for this project only.`);
    if (to === 'experimental') warnings.push(lose);
  } else {
    const where = `.claude/${KIND_DIR[item.kind as FileKind]}`;
    if (to === 'experimental') {
      steps.push(`Ignores it with a line in .git/info/exclude, so it is never committed, then copies it into this project’s ${where}.`, 'The Personal copy goes to the Trash once the copy is checked.');
      warnings.push(lose);
    } else {
      steps.push(`Copies it to your Personal ${KIND_DIR[item.kind as FileKind]} folder, where every project on this Mac has it.`, 'The project’s copy goes to the Trash once the copy is checked, and its line in .git/info/exclude is removed.');
    }
    steps.push('Sessions in worktrees get the change too (skills at once, commands and agents at their next start).');
  }
  return { steps, warnings };
}
