/**
 * Read-only git inspection. Fixed argument lists only (no shell), and
 * repository-configured helpers that could execute commands (fsmonitor,
 * external diff, textconv) are disabled.
 */
import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { resolveInside } from './paths';

const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'color.ui=false'];

function git(root: string, args: string[]): Promise<{ stdout: string; ok: boolean }> {
  return new Promise((resolve) => {
    execFile('git', ['-C', root, ...SAFE, ...args], { maxBuffer: 20 * 1024 * 1024, timeout: 15_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, stdout) =>
      resolve({ stdout: stdout ?? '', ok: !err }),
    );
  });
}

export interface ChangedFile {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted' | 'other';
  staged: boolean;
  from?: string;
}

export interface GitStatus {
  isRepo: boolean;
  branch?: string;
  files: ChangedFile[];
}

function classify(x: string, y: string): ChangedFile['status'] {
  if (x === '?' && y === '?') return 'untracked';
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflicted';
  if (x === 'R' || y === 'R') return 'renamed';
  if (x === 'A' || y === 'A') return 'added';
  if (x === 'D' || y === 'D') return 'deleted';
  if (x === 'M' || y === 'M' || x === 'T' || y === 'T') return 'modified';
  return 'other';
}

/**
 * The project may be a subfolder of a larger repository. Porcelain paths are
 * relative to the repository root, so everything is normalized to paths
 * relative to the project, and files outside the project are left out.
 */
async function repoInfo(root: string): Promise<{ top: string; prefix: string } | null> {
  const r = await git(root, ['rev-parse', '--show-toplevel']);
  if (!r.ok || !r.stdout.trim()) return null;
  const top = await realpath(r.stdout.trim()).catch(() => r.stdout.trim());
  const prefix = relative(top, root);
  return { top, prefix: prefix ? prefix.split(sep).join('/') + '/' : '' };
}

export async function gitStatus(root: string): Promise<GitStatus> {
  const repo = await repoInfo(root);
  if (!repo) return { isRepo: false, files: [] };
  const [branch, status] = await Promise.all([
    git(repo.top, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(repo.top, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
  ]);
  const files: ChangedFile[] = [];
  const parts = status.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const repoPath = entry.slice(3);
    const from = x === 'R' || x === 'C' ? parts[++i] : undefined;
    if (!repoPath.startsWith(repo.prefix)) continue;
    const f: ChangedFile = { path: repoPath.slice(repo.prefix.length), status: classify(x, y), staged: x !== ' ' && x !== '?' };
    if (from) f.from = from.startsWith(repo.prefix) ? from.slice(repo.prefix.length) : from;
    files.push(f);
  }
  return { isRepo: true, branch: branch.ok ? branch.stdout.trim() : undefined, files };
}

const MAX_DIFF = 400_000;

export async function gitDiff(root: string, relPath: string): Promise<{ diff: string; truncated: boolean }> {
  const status = await gitStatus(root);
  const file = status.files.find((f) => f.path === relPath);
  if (!file) return { diff: '', truncated: false };
  let diff: string;
  if (file.status === 'untracked') {
    const abs = await resolveInside(root, relPath);
    const st = await stat(abs);
    const content = st.size > MAX_DIFF ? '' : await readFile(abs, 'utf8');
    diff = content.includes('\0')
      ? `Binary file ${relPath}`
      : `new file: ${relative(root, abs)}\n` + content.split('\n').map((l) => `+${l}`).join('\n');
  } else {
    const repo = (await repoInfo(root))!;
    const spec = join(repo.prefix, relPath);
    const head = await git(repo.top, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', 'HEAD', '--', spec]);
    diff = head.ok
      ? head.stdout
      : (await git(repo.top, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--', spec])).stdout; // no commits yet
  }
  return diff.length > MAX_DIFF ? { diff: diff.slice(0, MAX_DIFF), truncated: true } : { diff, truncated: false };
}

/**
 * What git can say about a set of files: the uncommitted diff, the commits that
 * touched them since a point in time, and which of them git does not track.
 * Files outside the repository (e.g. ~/.claude) are reported as untracked.
 */
export async function gitSnapshot(root: string, absPaths: string[], since: string) {
  const repo = await repoInfo(root);
  const inRepo = repo ? absPaths.filter((p) => p.startsWith(repo.top + sep)) : [];
  const outside = absPaths.filter((p) => !inRepo.includes(p));
  if (!repo || inRepo.length === 0) return { stat: '', patch: '', truncated: false, commits: [], untracked: absPaths };
  const specs = inRepo.map((p) => relative(repo.top, p));
  const [stat, patch, log, others] = await Promise.all([
    git(repo.top, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--stat', 'HEAD', '--', ...specs]),
    git(repo.top, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', 'HEAD', '--', ...specs]),
    git(repo.top, ['log', `--since=${since}`, '--format=%h%x09%cI%x09%s', '--', ...specs]),
    git(repo.top, ['ls-files', '--others', '--exclude-standard', '--', ...specs]),
  ]);
  const commits = log.stdout
    .split('\n')
    .filter(Boolean)
    .slice(0, 30)
    .map((l) => {
      const [sha, date, ...subject] = l.split('\t');
      return { sha, date, subject: subject.join('\t') };
    });
  const untrackedInRepo = others.stdout.split('\n').filter(Boolean).map((p) => join(repo.top, p));
  const MAX = 60_000;
  return {
    stat: stat.stdout.trim(),
    patch: patch.stdout.slice(0, MAX),
    truncated: patch.stdout.length > MAX,
    commits,
    untracked: [...outside, ...untrackedInRepo],
  };
}
