/**
 * Vactory's only writes outside its own data: pushing a branch and creating a pull request, both on
 * the person's click (Create PR). Everything here runs with fixed argument lists and no shell; text
 * the person wrote reaches gh as one argument (the title) or on standard input (the body) (I8).
 * Nothing here force-pushes, resets, removes with --force or deletes a branch (I6).
 *
 * gh runs with the person's own login; Vactory keeps no GitHub token.
 */
import { execFile } from 'node:child_process';
import { git, refExists, safeRef, type GitRun } from './git';

/** gh, with a fixed argument list; `input` goes on standard input. */
function gh(cmd: string, args: string[], cwd: string, input?: string): Promise<GitRun> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      // No prompts, colours or update notices: gh answers, or fails with a message.
      { cwd, timeout: 60_000, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' } },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: stdout ?? '', stderr: (stderr ?? '') || (err && !stderr ? err.message : '') }),
    );
    child.stdin?.end(input);
  });
}

export interface PrFacts {
  url: string;
  number: number;
  state: 'open' | 'merged' | 'closed';
  isDraft: boolean;
}

function facts(json: string): PrFacts | null {
  try {
    const j = JSON.parse(json);
    if (typeof j.url !== 'string' || typeof j.number !== 'number') return null;
    const state = String(j.state ?? '').toLowerCase();
    return { url: j.url, number: j.number, state: state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : 'open', isDraft: j.isDraft === true };
  } catch {
    return null;
  }
}

export class GitHub {
  /** The GitHub CLI: FACTORY_GH_PATH, else gh on PATH. */
  constructor(private readonly path = process.env.FACTORY_GH_PATH || 'gh') {}

  /** Whether gh is installed and signed in. */
  async auth(cwd: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const r = await gh(this.path, ['auth', 'status'], cwd);
    if (r.ok) return { ok: true };
    if (/ENOENT/.test(r.stderr)) return { ok: false, error: 'The GitHub CLI (gh) is not installed. Install it, then run `gh auth login` in a terminal.' };
    return { ok: false, error: 'The GitHub CLI is not signed in. Run `gh auth login` in a terminal, then try again.' };
  }

  /** The pull request whose head is this branch, if there is one (any state). */
  async forBranch(cwd: string, branch: string): Promise<PrFacts | null> {
    const r = await gh(this.path, ['pr', 'view', safeRef(branch), '--json', 'url,number,state,isDraft'], cwd);
    return r.ok ? facts(r.stdout) : null;
  }

  /** What GitHub says about a pull request now. */
  async view(cwd: string, url: string): Promise<PrFacts | null> {
    if (!/^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)) return null;
    const r = await gh(this.path, ['pr', 'view', url, '--json', 'url,number,state,isDraft'], cwd);
    return r.ok ? facts(r.stdout) : null;
  }

  /** gh pr create: the title is one argument, the body comes on standard input. Returns the URL. */
  async create(cwd: string, pr: { base: string; head: string; title: string; body: string; draft: boolean }): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const args = ['pr', 'create', '--base', safeRef(pr.base), '--head', safeRef(pr.head), '--title', pr.title, '--body-file', '-', ...(pr.draft ? ['--draft'] : [])];
    const r = await gh(this.path, args, cwd, pr.body);
    const url = r.stdout.trim().split('\n').filter((l) => /^https:\/\//.test(l)).at(-1);
    return r.ok && url ? { ok: true, url } : { ok: false, error: r.stderr.trim().slice(-800) || 'gh pr create failed' };
  }

  /** git push -u origin <branch>. Never --force: a rejected push is reported, not overwritten. */
  async push(cwd: string, branch: string): Promise<GitRun> {
    return git(cwd, ['push', '-u', 'origin', safeRef(branch)], 120_000);
  }
}

/**
 * Whether origin has a branch of this name, as far as this repository last saw (then it is not
 * renamed). Not "has an upstream": a branch made from origin/staging tracks staging without ever
 * having been pushed.
 */
export function isPublished(cwd: string, branch: string): Promise<boolean> {
  return refExists(cwd, `refs/remotes/origin/${branch}`);
}

/** git branch -m, run from the project's folder: renames the branch even when a worktree has it checked out. */
export async function renameBranch(projectPath: string, from: string, to: string): Promise<GitRun> {
  const valid = await git(projectPath, ['check-ref-format', '--branch', safeRef(to)]);
  if (!valid.ok) return { ok: false, stdout: '', stderr: `${to} is not a valid branch name` };
  return git(projectPath, ['branch', '-m', safeRef(from), safeRef(to)]);
}

/** Remote branches of origin, for choosing the base (e.g. "staging", "main"). */
export async function remoteBranches(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']);
  return r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('origin/') && l !== 'origin/HEAD')
    .map((l) => l.slice('origin/'.length));
}

/**
 * Removes a finished worktree: unlocked first (Claude Code locks the worktrees it creates), then
 * removed without --force, so git itself refuses if anything would be lost. Branches are kept.
 */
export async function removeWorktree(projectPath: string, path: string): Promise<GitRun> {
  await git(projectPath, ['worktree', 'unlock', path]); // fails harmlessly when it is not locked
  return git(projectPath, ['worktree', 'remove', path]);
}

/** Commits on the branch that its upstream does not have; null when there is no upstream. */
export async function unpushedCommits(cwd: string): Promise<number | null> {
  const r = await git(cwd, ['rev-list', '--count', '@{upstream}..HEAD']);
  return r.ok ? Number(r.stdout.trim()) : null;
}
