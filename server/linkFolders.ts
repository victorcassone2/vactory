/**
 * Every skill, command and agent in the project's folder is available to every session Vactory starts
 * in the project, also in a worktree (skill-tiers S-I1). Claude Code reads the project folder's
 * gitignored items from a worktree only while the worktree has no `.claude/skills` (or commands,
 * agents) of its own, and one committed item is enough to end that (observed with 2.1.333).
 *
 * So each worktree gets a folder of Vactory's own, outside the repository, holding a symbolic link to
 * each item of the project folder that the worktree lacks, and its sessions start with `--add-dir`
 * on it. Claude Code loads `.claude/skills`, commands and agents from added folders through links,
 * and picks up links added while a session runs (spike S1, S2). The link folder holds nothing but
 * links Vactory made, so it is the only place Vactory removes anything (S-I8).
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readlink, realpath, stat, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { git } from './git';

export const ITEM_DIRS = ['skills', 'commands', 'agents'] as const;
export type ItemKind = 'skill' | 'command' | 'agent';

/** An item in a `.claude` folder, by its path relative to the folder that holds `.claude` (with "/"). */
export interface ClaudeItem {
  kind: ItemKind;
  rel: string;
}

const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const exists = (p: string) => lstat(p).then(() => true, () => false);
const posix = (p: string) => p.split(sep).join('/');

async function markdown(dir: string, depth: number): Promise<string[]> {
  if (depth < 0) return [];
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await markdown(p, depth - 1)));
    else if (e.name.endsWith('.md') && (await isFile(p))) out.push(p);
  }
  return out;
}

/**
 * The skills (a folder with SKILL.md), commands (.md, in subfolders too: /a:b) and agents (.md) in
 * `<root>/.claude`, read the way System's discovery reads them.
 */
export async function claudeItems(root: string): Promise<ClaudeItem[]> {
  const items: ClaudeItem[] = [];
  const skills = join(root, '.claude', 'skills');
  for (const e of await readdir(skills, { withFileTypes: true }).catch(() => [])) {
    if (await isFile(join(skills, e.name, 'SKILL.md'))) items.push({ kind: 'skill', rel: `.claude/skills/${e.name}` });
  }
  for (const f of await markdown(join(root, '.claude', 'commands'), 4)) items.push({ kind: 'command', rel: posix(relative(root, f)) });
  for (const f of await markdown(join(root, '.claude', 'agents'), 1)) items.push({ kind: 'agent', rel: posix(relative(root, f)) });
  return items.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** The files under `.claude/{skills,commands,agents}` that `ref` tracks, relative to `root`. */
async function trackedAt(root: string, ref: string): Promise<Set<string>> {
  const r = await git(root, ['ls-tree', '-r', '-z', '--name-only', ref, '--', ...ITEM_DIRS.map((d) => `.claude/${d}`)]);
  return new Set(r.ok ? r.stdout.split('\0').filter(Boolean) : []);
}

function tracks(files: Set<string>, item: ClaudeItem): boolean {
  if (item.kind !== 'skill') return files.has(item.rel);
  for (const f of files) if (f.startsWith(`${item.rel}/`)) return true;
  return false;
}

/** Where a checkout's links are: one folder per checkout, under Vactory's home. */
export function linkFolderFor(factoryHome: string, projectId: string, checkout: string): string {
  const id = createHash('sha1').update(checkout).digest('hex').slice(0, 8);
  return join(factoryHome, 'links', projectId, `${basename(checkout)}-${id}`);
}

/** Every symbolic link under `dir`, without following any. */
async function linksUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) out.push(p);
    else if (e.isDirectory()) out.push(...(await linksUnder(p)));
  }
  return out;
}

/**
 * Makes `linkRoot` hold a link to each of the project folder's items that `checkout` lacks, and
 * nothing else. What a checkout has is what is on its disk; a worktree Claude Code has not created yet
 * will have what `baseRef` tracks. Returns the folders to pass with `--add-dir`: the link folder, and
 * the real folder of each linked skill, so reading a skill's own files asks nothing (spike S6).
 */
export async function syncLinks(linkRoot: string, projectPath: string, checkout: string, baseRef?: string | null): Promise<string[]> {
  const onDisk = await isDir(checkout);
  const tracked = !onDisk && baseRef ? await trackedAt(projectPath, baseRef) : null;
  const wanted = new Map<string, { target: string; item: ClaudeItem }>();
  for (const item of await claudeItems(projectPath)) {
    const has = onDisk ? await exists(join(checkout, item.rel)) : tracked !== null && tracks(tracked, item);
    if (has) continue;
    const target = await realpath(join(projectPath, item.rel)).catch(() => null);
    if (target) wanted.set(join(linkRoot, item.rel), { target, item });
  }
  for (const link of await linksUnder(join(linkRoot, '.claude'))) {
    const want = wanted.get(link);
    if (!want || (await readlink(link).catch(() => null)) !== want.target) await unlink(link).catch(() => {});
  }
  // The three folders exist from the start, so a link added later is picked up by a running session (S2).
  for (const d of ITEM_DIRS) await mkdir(join(linkRoot, '.claude', d), { recursive: true });
  for (const [link, { target }] of wanted) {
    if (await exists(link)) continue; // the same link, kept above
    await mkdir(dirname(link), { recursive: true });
    await symlink(target, link);
  }
  return [linkRoot, ...[...wanted.values()].filter((w) => w.item.kind === 'skill').map((w) => w.target)];
}
