/**
 * Adding skills, commands, agents and plugins from outside (docs/plans/skill-tiers.md §6.5).
 *
 * S-I5: nothing from outside runs, or reaches a tier, before the person has seen what it holds and
 * confirmed. Every download lands in a new, empty folder under FACTORY_HOME/incoming; archives cannot
 * write outside it, symbolic links are refused, and there are limits on size and file count. Vactory
 * never executes anything it downloaded; it only copies files.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { TierKind } from '../shared/skills';
import { badRequest, conflict, notFound } from './errors';
import { frontmatter } from './system/discovery';

export const LIMITS = { files: 400, bytes: 20 * 1024 * 1024 };
const posix = (p: string) => p.split(sep).join('/');
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const readJson = async (p: string): Promise<any> => {
  try {
    return JSON.parse(await readFile(p, 'utf8'));
  } catch {
    return null;
  }
};

/** One thing the person can add from what was fetched. `path`: inside the incoming folder ("" for its root). */
export interface AddCandidate {
  kind: Exclude<TierKind, 'mcp-server'> | 'marketplace';
  name: string;
  description?: string;
  path: string;
  files: { path: string; size: number }[];
  /** What would run on its own or could be run: hooks, scripts, MCP server commands. */
  runs: string[];
  allowedTools?: string;
  invocation?: 'both' | 'manual' | 'claude';
  /** A marketplace: its plugins. */
  plugins?: { name: string; description?: string }[];
}

export interface AddPreview {
  id: string;
  source: string;
  /** Where Claude Code can add a marketplace from (owner/repo, a git URL), when it came from one. */
  marketplaceSource?: string;
  candidates: AddCandidate[];
}

// ------------------------------------------------------------------ the incoming folder

export async function newIncoming(home: string): Promise<{ id: string; dir: string }> {
  const id = randomUUID().slice(0, 12);
  const dir = join(home, 'incoming', id, 'files');
  await mkdir(dir, { recursive: true });
  return { id, dir };
}

export async function incomingDir(home: string, id: string): Promise<string> {
  if (!/^[a-f0-9-]{12}$/.test(id)) throw badRequest('Invalid upload');
  const dir = join(home, 'incoming', id, 'files');
  if (!(await isDir(dir))) throw notFound('What was fetched is gone. Fetch it again.');
  return dir;
}

export const dropIncoming = (home: string, id: string) => rm(join(home, 'incoming', id), { recursive: true, force: true });

/** Refuses symbolic links, anything outside `dir`, and more than the limits allow; removes it all if so. */
export async function checkTree(dir: string): Promise<void> {
  const root = await realpath(dir);
  let files = 0;
  let bytes = 0;
  const walk = async (p: string) => {
    for (const e of await readdir(p, { withFileTypes: true })) {
      const abs = join(p, e.name);
      const st = await lstat(abs);
      if (st.isSymbolicLink()) throw badRequest(`It holds a symbolic link (${posix(relative(root, abs))}), which Vactory does not add`);
      if (!(await realpath(abs)).startsWith(root + sep)) throw badRequest('It holds a path outside its folder');
      if (st.isDirectory()) await walk(abs);
      else if (st.isFile()) {
        files++;
        bytes += st.size;
        if (files > LIMITS.files) throw badRequest(`It holds more than ${LIMITS.files} files`);
        if (bytes > LIMITS.bytes) throw badRequest(`It is larger than ${LIMITS.bytes / 1024 / 1024} MB`);
      }
    }
  };
  try {
    await walk(root);
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

// ------------------------------------------------------------------ sources

/** A folder on this Mac: copied in (links are not followed), then checked. */
export async function fromFolder(home: string, folder: string): Promise<{ id: string; dir: string }> {
  if (!(await isDir(folder))) throw badRequest('That folder does not exist');
  const inc = await newIncoming(home);
  const target = join(inc.dir, basename(folder));
  await cp(folder, target, { recursive: true, verbatimSymlinks: true, filter: (src) => !/(^|\/)(\.git|node_modules)(\/|$)/.test(src) });
  await checkTree(inc.dir);
  return inc;
}

function run(bin: string, args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => execFile(bin, args, { cwd: opts.cwd, timeout: opts.timeout ?? 60_000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err ? err.message : '') })));
}

/** A .zip: its listing is read first (sizes, names), then it is unpacked with macOS's unzip, then checked. */
export async function fromZip(home: string, zip: string): Promise<{ id: string; dir: string }> {
  const list = await run('/usr/bin/unzip', ['-Z', zip]); // zipinfo: type and permissions, version, system, size, text/binary, method, date, time, name
  if (!list.ok) throw badRequest('That is not a zip file Vactory can read');
  let total = 0;
  let count = 0;
  for (const line of list.stdout.split('\n')) {
    const m = /^([-dl])\S*\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s(.+)$/.exec(line);
    if (!m) continue;
    if (m[1] === 'l') throw badRequest('The zip holds a symbolic link, which Vactory does not add');
    const name = m[3];
    if (name.startsWith('/') || name.split('/').includes('..')) throw badRequest('The zip holds a path outside its folder');
    count++;
    total += Number(m[2]);
  }
  if (count > LIMITS.files || total > LIMITS.bytes) throw badRequest(`It is larger than Vactory adds (${LIMITS.files} files, ${LIMITS.bytes / 1024 / 1024} MB)`);
  const inc = await newIncoming(home);
  const r = await run('/usr/bin/unzip', ['-q', '-n', zip, '-x', '__MACOSX/*', '-d', inc.dir]);
  if (!r.ok) {
    await rm(dirname(inc.dir), { recursive: true, force: true });
    throw badRequest(`It could not be unpacked: ${r.stderr.trim().slice(0, 300)}`);
  }
  await checkTree(inc.dir);
  return inc;
}

/** A GitHub address: owner/repo, a repository, a folder (tree) or a file (blob). */
export function parseGitHub(url: string): { owner: string; repo: string; ref?: string; path: string; file: boolean } | null {
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(url.trim());
  if (short) return { owner: short[1], repo: short[2].replace(/\.git$/, ''), path: '', file: false };
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.hostname !== 'github.com' && u.hostname !== 'www.github.com') return null;
  const [owner, repo, kind, ref, ...rest] = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!owner || !repo) return null;
  if (kind && kind !== 'tree' && kind !== 'blob') return null;
  return { owner, repo: repo.replace(/\.git$/, ''), ref, path: rest.join('/'), file: kind === 'blob' };
}

/** GitHub's contents API, through `gh` (signed in: private repositories work) or else anonymously. */
async function github(path: string): Promise<any> {
  const gh = await run(process.env.FACTORY_GH_PATH || 'gh', ['api', '-H', 'Accept: application/vnd.github+json', path]);
  if (gh.ok) return JSON.parse(gh.stdout);
  const res = await fetch(`https://api.github.com/${path}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'vactory' } }).catch(() => null);
  if (!res?.ok) throw badRequest(`GitHub did not give ${path.replace(/^repos\//, '').replace(/\/contents\/?/, ': ')}${res ? ` (${res.status})` : ''}. Is the address right, and is gh signed in for a private repository?`);
  return res.json();
}

const SAFE_NAME = /^[^/\\\0]+$/;

/** Downloads a GitHub folder (or one file) into `dest`, file by file, within the limits. */
async function downloadGitHub(g: NonNullable<ReturnType<typeof parseGitHub>>, dest: string): Promise<void> {
  const ref = g.ref ? `?ref=${encodeURIComponent(g.ref)}` : '';
  const api = (p: string) => `repos/${g.owner}/${g.repo}/contents/${p.split('/').map(encodeURIComponent).join('/')}${ref}`;
  let files = 0;
  let bytes = 0;
  const one = async (p: string, to: string) => {
    const f = await github(api(p));
    if (f.type !== 'file' || typeof f.content !== 'string') throw badRequest(`${p} could not be read from GitHub`);
    if (++files > LIMITS.files || (bytes += f.size ?? 0) > LIMITS.bytes) throw badRequest('It is larger than Vactory adds');
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, Buffer.from(f.content, 'base64'));
  };
  const folder = async (p: string, to: string, depth: number): Promise<void> => {
    if (depth > 6) throw badRequest('Its folders are nested too deeply');
    const list = await github(api(p));
    if (!Array.isArray(list)) return one(p, join(to, basename(p)));
    for (const e of list) {
      if (!SAFE_NAME.test(e.name) || e.name === '..' || e.name === '.') throw badRequest('It holds a file name Vactory does not accept');
      if (e.type === 'dir') await folder(e.path, join(to, e.name), depth + 1);
      else if (e.type === 'file') await one(e.path, join(to, e.name));
      else if (e.type === 'symlink') throw badRequest(`It holds a symbolic link (${e.path}), which Vactory does not add`);
    }
  };
  if (g.file) await one(g.path, join(dest, basename(g.path)));
  else await folder(g.path, join(dest, g.path ? basename(g.path) : g.repo), 0);
}

/**
 * A link: a GitHub repository, folder or file; a .zip; or a single .md file. A GitHub repository that is
 * a marketplace is not downloaded: Claude Code adds it by its address (marketplaceSource).
 */
export async function fromLink(home: string, url: string): Promise<{ id: string; dir: string; marketplaceSource?: string }> {
  const g = parseGitHub(url);
  if (g) {
    if (!g.file && !g.path) {
      const manifest = await github(`repos/${g.owner}/${g.repo}/contents/.claude-plugin/marketplace.json${g.ref ? `?ref=${encodeURIComponent(g.ref)}` : ''}`).catch(() => null);
      if (manifest?.content) {
        const inc = await newIncoming(home);
        await mkdir(join(inc.dir, g.repo, '.claude-plugin'), { recursive: true });
        await writeFile(join(inc.dir, g.repo, '.claude-plugin', 'marketplace.json'), Buffer.from(manifest.content, 'base64'));
        return { ...inc, marketplaceSource: `${g.owner}/${g.repo}${g.ref ? `#${g.ref}` : ''}` };
      }
    }
    const inc = await newIncoming(home);
    try {
      await downloadGitHub(g.file && basename(g.path) === 'SKILL.md' ? { ...g, path: dirname(g.path), file: false } : g, inc.dir);
    } catch (err) {
      await dropIncoming(home, inc.id);
      throw err;
    }
    await checkTree(inc.dir);
    return inc;
  }
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw badRequest('Paste a GitHub address (owner/repo, or a link to a folder or file), or a link to a .zip or .md file');
  }
  if (u.protocol !== 'https:') throw badRequest('Only https links are fetched');
  const res = await fetch(u, { redirect: 'follow', headers: { 'user-agent': 'vactory' } }).catch(() => null);
  if (!res?.ok) throw badRequest(`It could not be fetched${res ? ` (${res.status})` : ''}`);
  const size = Number(res.headers.get('content-length') ?? 0);
  if (size > LIMITS.bytes) throw badRequest('It is larger than Vactory adds');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > LIMITS.bytes) throw badRequest('It is larger than Vactory adds');
  const name = basename(u.pathname) || 'download';
  if (name.endsWith('.zip') || buf.subarray(0, 4).toString('binary') === 'PK\u0003\u0004') {
    const tmp = await newIncoming(home);
    const zip = join(dirname(tmp.dir), 'download.zip');
    await writeFile(zip, buf);
    try {
      const inc = await fromZip(home, zip);
      return inc;
    } finally {
      await dropIncoming(home, tmp.id);
    }
  }
  if (!name.endsWith('.md')) throw badRequest('Vactory adds a GitHub folder, a .zip or a .md file from a link');
  const inc = await newIncoming(home);
  await writeFile(join(inc.dir, SAFE_NAME.test(name) ? name : 'SKILL.md'), buf);
  return inc;
}

// ------------------------------------------------------------------ what it is

async function filesUnder(dir: string, base = dir): Promise<{ path: string; size: number }[]> {
  const out: { path: string; size: number }[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(abs, base)));
    else if (e.isFile()) out.push({ path: posix(relative(base, abs)), size: (await stat(abs)).size });
  }
  return out;
}

const SCRIPT = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1)$/;

/** What could run: hooks in frontmatter or hooks.json, scripts, MCP servers' commands. */
async function runsIn(dir: string, files: { path: string }[], fm: Record<string, unknown> = {}): Promise<string[]> {
  const runs: string[] = [];
  if (fm.hooks !== undefined) runs.push('Hooks in its frontmatter (they run on their own while it is in use)');
  const hooks = (await readJson(join(dir, 'hooks', 'hooks.json')))?.hooks;
  if (hooks && Object.keys(hooks).length) runs.push(`Hooks that run on their own: ${Object.keys(hooks).join(', ')}`);
  const mcp = await readJson(join(dir, '.mcp.json'));
  for (const [name, cfg] of Object.entries<any>(mcp?.mcpServers ?? mcp ?? {})) if (cfg && typeof cfg === 'object') runs.push(`MCP server ${name}: ${cfg.command ? [cfg.command, ...(cfg.args ?? [])].join(' ') : (cfg.url ?? 'unknown')}`);
  const scripts = files.filter((f) => SCRIPT.test(f.path)).map((f) => f.path);
  if (scripts.length) runs.push(`Scripts Claude may run: ${scripts.slice(0, 8).join(', ')}${scripts.length > 8 ? ` and ${scripts.length - 8} more` : ''}`);
  return runs;
}

function invocationOf(fm: Record<string, unknown>): AddCandidate['invocation'] {
  if (String(fm['disable-model-invocation']) === 'true') return 'manual';
  if (String(fm['user-invocable']) === 'false') return 'claude';
  return 'both';
}
const text = (v: unknown) => (Array.isArray(v) ? v.join(' ') : typeof v === 'string' && v ? v : undefined);

async function skillAt(dir: string, base: string): Promise<AddCandidate> {
  const fm = frontmatter((await readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => '')) ?? '');
  const files = await filesUnder(dir);
  return { kind: 'skill', name: text(fm.name) ?? basename(dir), description: text(fm.description), path: posix(relative(base, dir)), files, runs: await runsIn(dir, files, fm), allowedTools: text(fm['allowed-tools']), invocation: invocationOf(fm) };
}

/** What can be added from an incoming folder: a marketplace, a plugin, skills, or one command or agent. */
export async function analyze(dir: string): Promise<AddCandidate[]> {
  const top = await readdir(dir, { withFileTypes: true });
  // A download is one folder (or one file) inside the incoming folder.
  const root = top.length === 1 && top[0].isDirectory() ? join(dir, top[0].name) : dir;
  const market = await readJson(join(root, '.claude-plugin', 'marketplace.json'));
  if (market) {
    const plugins = (Array.isArray(market.plugins) ? market.plugins : []).filter((p: any) => typeof p?.name === 'string').map((p: any) => ({ name: p.name, description: typeof p.description === 'string' ? p.description : undefined }));
    return [{ kind: 'marketplace', name: String(market.name ?? basename(root)), description: typeof market.description === 'string' ? market.description : undefined, path: posix(relative(dir, root)), files: [], runs: [], plugins }];
  }
  const plugin = await readJson(join(root, '.claude-plugin', 'plugin.json'));
  if (plugin) {
    const files = await filesUnder(root);
    return [{ kind: 'plugin', name: String(plugin.name ?? basename(root)), description: typeof plugin.description === 'string' ? plugin.description : undefined, path: posix(relative(dir, root)), files, runs: await runsIn(root, files) }];
  }
  if (await isFile(join(root, 'SKILL.md'))) return [await skillAt(root, dir)];
  const found: AddCandidate[] = [];
  const walk = async (p: string, depth: number) => {
    if (depth > 3 || found.length >= 50) return;
    for (const e of await readdir(p, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const sub = join(p, e.name);
      if (await isFile(join(sub, 'SKILL.md'))) found.push(await skillAt(sub, dir));
      else await walk(sub, depth + 1);
    }
  };
  await walk(root, 0);
  if (found.length) return found;
  const md = (await filesUnder(root)).filter((f) => f.path.endsWith('.md'));
  if (md.length === 1) {
    const abs = join(root, md[0].path);
    const fm = frontmatter(await readFile(abs, 'utf8'));
    // An agent names itself and its tools or model; anything else is a command.
    const agent = !!fm.name && (fm.tools !== undefined || fm.model !== undefined);
    return [{ kind: agent ? 'agent' : 'command', name: text(fm.name) ?? basename(abs, '.md'), description: text(fm.description), path: posix(relative(dir, abs)), files: [{ path: basename(abs), size: md[0].size }], runs: [], allowedTools: text(fm['allowed-tools']), invocation: invocationOf(fm) }];
  }
  throw conflict('Vactory found no skill, command, agent or plugin in it');
}

export { isDir as folderExists };
