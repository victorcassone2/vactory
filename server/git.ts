/**
 * Git, with fixed argument lists only (no shell). Repository-configured helpers that could execute
 * commands (fsmonitor, external diff, textconv) are disabled, and git never prompts. Everything here
 * reads; the few writes (commit, push, branch rename, worktree removal) are in github.ts, on this same runner.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import type { ChangedFile } from '../shared/api';
import { fileLines } from '../shared/notes';
import type { CommitInfo, RangeFile } from '../shared/work';
import { isInside, resolveInside } from './paths';

const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'color.ui=false'];

export interface GitRun {
  stdout: string;
  ok: boolean;
  stderr: string;
}

/** The one way Vactory runs git; `input` goes on standard input. */
export function git(root: string, args: string[], timeout = 15_000, input?: string): Promise<GitRun> {
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      ['-C', root, ...SAFE, ...args],
      { maxBuffer: 20 * 1024 * 1024, timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => resolve({ stdout: stdout ?? '', ok: !err, stderr: (stderr ?? '') || (err && !stderr ? err.message : '') }),
    );
    if (input === undefined) return;
    child.stdin?.on('error', () => {}); // git ended without reading it: its exit says why
    child.stdin?.end(input);
  });
}

export interface GitStatus {
  isRepo: boolean;
  branch?: string;
  files: ChangedFile[];
}

/** A folder the project's code is checked out in: the project itself, or a linked git worktree. */
export interface Checkout {
  /** Real path. */
  path: string;
  /** The project's own folder. */
  main: boolean;
  /** Short branch name; absent when HEAD is detached. */
  branch?: string;
  head?: string;
  locked: boolean;
}

const CHECKOUTS_TTL = 3000;
const checkoutCache = new Map<string, { at: number; value: Promise<Checkout[]> }>();

/**
 * The project's folder plus every linked worktree of its repository: Claude Code's
 * `.claude/worktrees/*` and any other, such as sibling folders. Cached for a few seconds.
 */
export function projectCheckouts(projectPath: string): Promise<Checkout[]> {
  const hit = checkoutCache.get(projectPath);
  if (hit && Date.now() - hit.at < CHECKOUTS_TTL) return hit.value;
  const value = readCheckouts(projectPath);
  checkoutCache.set(projectPath, { at: Date.now(), value });
  return value;
}

/** A worktree was created or removed: every list is read again next time. */
export function forgetCheckouts() {
  checkoutCache.clear();
}

/**
 * Whether `path` is one of the project's worktrees now. A miss reads the list again, since Claude
 * Code may have created the worktree since it was cached.
 */
export async function checkoutListed(projectPath: string, path: string): Promise<boolean> {
  const listed = async () => (await projectCheckouts(projectPath)).some((c) => !c.main && c.path === path);
  if (await listed()) return true;
  forgetCheckouts();
  return listed();
}

async function readCheckouts(projectPath: string): Promise<Checkout[]> {
  const main: Checkout = { path: projectPath, main: true, locked: false };
  const r = await git(projectPath, ['worktree', 'list', '--porcelain', '-z']);
  if (!r.ok) return [main];
  const out: Checkout[] = [main];
  for (const record of r.stdout.split('\0\0')) {
    const fields = record.split('\0');
    const listed = fields.find((f) => f.startsWith('worktree '))?.slice(9);
    if (!listed) continue;
    const path = await realpath(listed).catch(() => listed);
    const branch = fields.find((f) => f.startsWith('branch '))?.slice(7).replace(/^refs\/heads\//, '');
    const head = fields.find((f) => f.startsWith('HEAD '))?.slice(5);
    if (path === projectPath) {
      Object.assign(main, { branch, head });
      continue;
    }
    if (isInside(path, projectPath)) continue; // the repository a project in a subfolder belongs to
    out.push({ path, main: false, branch, head, locked: fields.some((f) => f === 'locked' || f.startsWith('locked ')) });
  }
  return out;
}

/** Whether a ref exists, e.g. refs/heads/<branch>, or refs/remotes/origin/<branch>. */
export async function refExists(root: string, ref: string): Promise<boolean> {
  return (await git(root, ['rev-parse', '--verify', '--quiet', safeRef(ref)])).ok;
}

/** How a checkout is named in the UI: the worktree's folder name. */
export const checkoutName = (path: string) => basename(path);

/**
 * The branch work is based on and reviewed against: the remote's default branch (origin/HEAD), or
 * else the project's current branch, which is what Claude Code bases a new worktree on when there
 * is no origin/HEAD (observed with 2.1.333). null: not a repository, or no branch checked out.
 */
export async function defaultBase(projectPath: string): Promise<{ ref: string; branch: string } | null> {
  const origin = await git(projectPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  const ref = origin.stdout.trim();
  if (origin.ok && ref.startsWith('origin/')) return { ref, branch: baseBranchOf(ref) };
  const head = await git(projectPath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = head.stdout.trim();
  return head.ok && branch ? { ref: branch, branch } : null;
}

/** "origin/staging" → "staging": the branch name a base ref stands for. */
export const baseBranchOf = (ref: string) => ref.replace(/^origin\//, '');

/** What a new worktree starts from, as a ref to measure its changes against: the default base, else the current commit. */
export async function baseRefFor(projectPath: string): Promise<string | null> {
  const base = await defaultBase(projectPath);
  if (base) return base.ref;
  const head = await git(projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  return head.ok ? head.stdout.trim() : null;
}

/** Whether Claude Code can create a worktree here (verified: it refuses outside a git repository). */
export async function worktreeSupport(projectPath: string): Promise<{ available: true } | { available: false; reason: string }> {
  if (!(await repoInfo(projectPath))) return { available: false, reason: 'This project is not a git repository, so Claude Code cannot create a worktree for it.' };
  if (!(await git(projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD'])).ok) return { available: false, reason: 'This repository has no commits yet, so there is nothing to base a worktree on.' };
  return { available: true };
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
  const [branch, status, checkouts] = await Promise.all([
    git(repo.top, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(repo.top, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    projectCheckouts(root),
  ]);
  // Another checkout inside this one (.claude/worktrees/x when that folder is not ignored) is not a change here.
  const others = new Set(checkouts.filter((c) => !c.main).map((c) => c.path));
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
    if (x === '?' && repoPath.endsWith('/') && others.has(join(repo.top, repoPath.slice(0, -1)))) continue;
    const f: ChangedFile = { path: repoPath.slice(repo.prefix.length), status: classify(x, y), staged: x !== ' ' && x !== '?' };
    if (from) f.from = from.startsWith(repo.prefix) ? from.slice(repo.prefix.length) : from;
    files.push(f);
  }
  return { isRepo: true, branch: branch.ok ? branch.stdout.trim() : undefined, files };
}

const MAX_DIFF = 400_000;

/** `status`: the folder's status, when the caller already has it. */
export async function gitDiff(root: string, relPath: string, status?: GitStatus): Promise<{ diff: string; truncated: boolean }> {
  status ??= await gitStatus(root);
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

// ---------------------------------------------------------------- review: a branch against its base

/**
 * Refs Vactory passes to git: branch names as git allows them, never starting with "-" (which git
 * would read as an option). Anything else is refused before it reaches an argument list.
 */
export function safeRef(ref: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(ref) || ref.includes('..') || ref.endsWith('.lock') || ref.endsWith('/') || ref.includes('//')) {
    throw new Error(`Not a usable git ref: ${ref}`);
  }
  return ref;
}

/** Where HEAD is, and how it relates to the base: all observed from git. */
export interface BranchFacts {
  branch?: string;
  head?: string;
  /** Commits on HEAD that the base does not have, and the reverse; absent when the base is unknown here. */
  ahead?: number;
  behind?: number;
  /** HEAD is the base branch itself (or detached), so there is no branch to review. */
  onBase: boolean;
  uncommitted: ChangedFile[];
  /** The folder has another branch checked out (what it is), so uncommitted files are not this branch's. */
  checkedOutInstead?: string;
}

/**
 * `branch`: measure that branch rather than what is checked out (a work item in the project's folder
 * whose branch is no longer checked out there); its uncommitted files are then unknown, so none are
 * listed. `status`: the folder's status, when the caller already has it.
 */
export async function branchFacts(root: string, baseRef: string | undefined, branch?: string, status?: GitStatus): Promise<BranchFacts | null> {
  status ??= await gitStatus(root);
  if (!status.isRepo) return null;
  const elsewhere = !!branch && branch !== status.branch;
  const headRef = elsewhere ? `refs/heads/${safeRef(branch)}` : 'HEAD';
  const head = await git(root, ['rev-parse', '--verify', '--quiet', headRef]);
  const current = elsewhere ? branch : status.branch;
  const facts: BranchFacts = { branch: current, head: head.ok ? head.stdout.trim() : undefined, onBase: false, uncommitted: elsewhere ? [] : status.files, ...(elsewhere ? { checkedOutInstead: status.branch } : {}) };
  facts.onBase = current === 'HEAD' || (!!baseRef && current === baseBranchOf(baseRef));
  if (baseRef && facts.head) {
    const r = await git(root, ['rev-list', '--left-right', '--count', `${safeRef(baseRef)}...${headRef}`]);
    if (r.ok) {
      const [behind, ahead] = r.stdout.trim().split(/\s+/).map(Number);
      Object.assign(facts, { ahead, behind });
    }
  }
  return facts;
}

const NO_HELPERS = ['--no-color', '--no-ext-diff', '--no-textconv'];
const STATUS: Record<string, ChangedFile['status']> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'added', T: 'modified', U: 'conflicted' };

export async function mergeBase(root: string, baseRef: string, headRef = 'HEAD'): Promise<string | null> {
  const r = await git(root, ['merge-base', safeRef(baseRef), safeRef(headRef)]);
  return r.ok ? r.stdout.trim() : null;
}

/** The refs a range is between: two commits, or (`to` left out) a commit and the working tree's tracked files. */
const range = (from: string, to?: string) => (to === undefined ? [safeRef(from)] : [safeRef(from), safeRef(to)]);

/** Files changed between two commits (or a commit and the working tree), and the source of each rename. */
async function nameStatus(root: string, from: string, to?: string): Promise<RangeFile[]> {
  const names = await git(root, ['diff', ...NO_HELPERS, '--relative', '-M', '--name-status', '-z', ...range(from, to)]);
  const files: RangeFile[] = [];
  const parts = names.stdout.split('\0');
  for (let i = 0; i < parts.length - 1; ) {
    const code = parts[i++];
    if (!code) continue;
    const renamed = code[0] === 'R' || code[0] === 'C';
    const from = renamed ? parts[i++] : undefined;
    const path = parts[i++];
    files.push({ path, status: STATUS[code[0]] ?? 'other', ...(renamed && code[0] === 'R' ? { from } : {}) });
  }
  return files;
}

/** Files changed between two commits (or, `to` left out, a commit and the working tree), with line counts (binary files have none). */
export async function changedFiles(root: string, from: string, to?: string): Promise<RangeFile[]> {
  const [files, nums] = await Promise.all([nameStatus(root, from, to), git(root, ['diff', ...NO_HELPERS, '--relative', '-M', '--numstat', '-z', ...range(from, to)])]);
  // numstat -z: "added\tdeleted\tpath\0", or for a rename "added\tdeleted\t\0from\0to\0".
  const n = nums.stdout.split('\0');
  for (let i = 0; i < n.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(n[i]);
    if (!m) continue;
    const path = m[3] === '' ? n[(i += 2)] : m[3];
    const f = files.find((x) => x.path === path);
    if (f && m[1] !== '-') Object.assign(f, { additions: Number(m[1]), deletions: Number(m[2]) });
  }
  return files;
}

/** One file's diff between two commits (or, `to` left out, a commit and the working tree), for a file the range changes. */
export async function diffFile(root: string, from: string, to: string | undefined, path: string): Promise<{ diff: string; truncated: boolean }> {
  const listed = (await nameStatus(root, from, to)).find((f) => f.path === path);
  if (!listed) return { diff: '', truncated: false };
  const r = await git(root, ['diff', ...NO_HELPERS, '--relative', '-M', ...range(from, to), '--', ...(listed.from ? [listed.from] : []), path]);
  return r.stdout.length > MAX_DIFF ? { diff: r.stdout.slice(0, MAX_DIFF), truncated: true } : { diff: r.stdout, truncated: false };
}

const MAX_FILE = 2_000_000;

/**
 * A file's lines at a commit, read from git's objects (nothing is checked out). An error for a file the
 * commit does not have, a binary one, or one too big to show.
 */
export async function fileAt(root: string, ref: string, path: string): Promise<{ lines: string[] } | { error: string }> {
  const size = await git(root, ['cat-file', '-s', `${safeRef(ref)}:${path}`]);
  if (!size.ok) return { error: 'The commit does not have this file.' };
  if (Number(size.stdout) > MAX_FILE) return { error: 'The file is too big to show whole.' };
  const r = await git(root, ['cat-file', 'blob', `${safeRef(ref)}:${path}`]);
  if (!r.ok) return { error: 'git could not read the file.' };
  if (r.stdout.includes('\0')) return { error: 'It is a binary file.' };
  return { lines: fileLines(r.stdout) };
}

/** A file's lines in a checkout's working tree, with fileAt's limits. `path` is relative to `root` and must stay inside it. */
export async function worktreeFile(root: string, path: string): Promise<{ lines: string[] } | { error: string }> {
  const abs = await resolveInside(root, path);
  const st = await stat(abs).catch(() => null);
  if (!st?.isFile()) return { error: 'The working tree does not have this file.' };
  if (st.size > MAX_FILE) return { error: 'The file is too big to show whole.' };
  const text = await readFile(abs, 'utf8');
  if (text.includes('\0')) return { error: 'It is a binary file.' };
  return { lines: fileLines(text) };
}

/** A new file's lines as a diff with one hunk, as git would print it, so it reads like any other file's. */
export function addedDiff(lines: string[]): string {
  return lines.length ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n` : '';
}

/** Commits reachable from `to` but not `from`, newest first (at most 200). */
export async function commits(root: string, from: string, to: string): Promise<CommitInfo[]> {
  const r = await git(root, ['log', '--max-count=200', '--format=%H%x1f%s%x1f%an%x1f%cI%x1e', `${safeRef(from)}..${safeRef(to)}`]);
  if (!r.ok) return [];
  return r.stdout
    .split('\x1e')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [sha, subject, author, date] = l.split('\x1f');
      return { sha, subject, author, date };
    });
}

/** A short summary of a range ("3 files changed, 40 insertions(+)…"), for prompts. */
export async function diffStat(root: string, from: string, to: string): Promise<string> {
  const r = await git(root, ['diff', ...NO_HELPERS, '--relative', '-M', '--stat=120', safeRef(from), safeRef(to)]);
  return r.stdout.trim();
}

/**
 * The whole change since `from`, committed and not, in the checkout's working tree (tracked files), as a
 * diff for a prompt: at most `max` characters.
 */
export async function changeDiff(root: string, from: string, max = 40_000): Promise<{ diff: string; truncated: boolean }> {
  const r = await git(root, ['diff', ...NO_HELPERS, '--relative', '-M', safeRef(from)]);
  return r.stdout.length > max ? { diff: r.stdout.slice(0, max), truncated: true } : { diff: r.stdout, truncated: false };
}

/** The last commit messages the person wrote on this branch, newest first; anyone's, when none are theirs. */
export async function ownCommitMessages(root: string, n = 8): Promise<string[]> {
  const email = (await git(root, ['config', 'user.email'])).stdout.trim();
  const log = async (...by: string[]) => (await git(root, ['log', `-${n}`, '--no-merges', '--format=%B%x00', ...by])).stdout.split('\0').map((m) => m.trim()).filter(Boolean);
  const own = email ? await log('--fixed-strings', '--regexp-ignore-case', `--author=<${email}>`) : [];
  return own.length ? own : log();
}

/**
 * A fingerprint of everything uncommitted: the diff against HEAD, and each untracked file's path and
 * content. Two equal fingerprints at the same HEAD mean the working tree did not change. Untracked
 * files are the ones the status lists, so another checkout or repository inside this one is left out
 * (a folder git cannot hash); `files` is that status, when the caller already has it.
 */
export async function treeFingerprint(root: string, files?: ChangedFile[]): Promise<string> {
  const [diff, listed] = await Promise.all([git(root, ['diff', ...NO_HELPERS, '--binary', 'HEAD']), files ?? gitStatus(root).then((s) => s.files)]);
  const untracked = listed
    .filter((f) => f.status === 'untracked' && !f.path.endsWith('/'))
    .map((f) => f.path)
    .sort()
    .slice(0, 2000);
  const hashes = untracked.length ? (await git(root, ['hash-object', '--no-filters', '--', ...untracked])).stdout : '';
  return createHash('sha256').update(diff.stdout).update('\0').update(untracked.join('\0')).update('\0').update(hashes).digest('hex').slice(0, 16);
}

/** Updates origin/<branch> from the remote: only when the person asks (Update base). */
export async function fetchBranch(root: string, branch: string): Promise<{ ok: boolean; error?: string }> {
  const r = await git(root, ['fetch', '--no-tags', 'origin', safeRef(branch)], 60_000);
  return r.ok ? { ok: true } : { ok: false, error: r.stderr.trim().slice(-500) || 'git fetch failed' };
}
