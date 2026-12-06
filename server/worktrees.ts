/**
 * Names for the worktrees Vactory asks Claude Code to create. Claude Code puts a worktree named
 * <name> in .claude/worktrees/<name>, on a new branch worktree-<name> (verified with 2.1.333).
 */
import { randomBytes } from 'node:crypto';
import type { WorkCheckout } from '../shared/work';
import { WORKTREE_NAME_RE } from './claude/adapter';
import { badRequest } from './errors';
import { baseRefFor, forgetCheckouts, projectCheckouts, refExists, worktreeSupport } from './git';
import { worktreePath } from './sessions';

function slug(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '') // accents: "é" is "e" plus a combining mark
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** "cha-1367-scoreboard-name-search": the ticket's identifier and title, at most 48 characters, cut at a word. */
export function ticketWorktreeName(identifier: string, title: string): string {
  const full = slug(`${identifier} ${title}`);
  if (full.length <= 48) return full || 'work';
  const cut = full.slice(0, 48);
  const id = slug(identifier);
  const atWord = cut.lastIndexOf('-');
  return (atWord > id.length ? cut.slice(0, atWord) : cut).replace(/-+$/, '');
}

/** "s-20261205-k3x9": a new session's worktree. */
export function sessionWorktreeName(now = new Date()): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const rand = [...randomBytes(4)].map((b) => alphabet[b % alphabet.length]).join('');
  return `s-${day}-${rand}`;
}

/**
 * The name to use. An existing worktree of that name is reused when `reuse` says so (more work on the
 * same ticket continues in its worktree); otherwise, or when only its branch is left (the worktree
 * was removed), a numbered name is chosen so Claude Code never meets a branch it did not expect.
 */
export async function chooseWorktreeName(projectPath: string, base: string, reuse: (name: string) => boolean): Promise<string> {
  forgetCheckouts(); // decide from the worktrees as they are now, not as cached
  const checkouts = await projectCheckouts(projectPath);
  for (let n = 1; n < 100; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const name = `${base.slice(0, 63 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!WORKTREE_NAME_RE.test(name)) throw new Error(`Invalid worktree name: ${name}`);
    const exists = checkouts.some((c) => !c.main && c.path === worktreePath(projectPath, name));
    if (exists) {
      if (reuse(name)) return name;
      continue;
    }
    if (!(await refExists(projectPath, `refs/heads/worktree-${name}`))) return name;
  }
  throw new Error('Could not find a free worktree name');
}

/**
 * The checkout of a new session's worktree, before Claude Code creates it: its name (chosen as
 * above), where it will be, and the base it starts from. Refused where Claude Code cannot make one.
 */
export async function newWorktreeCheckout(projectPath: string, base: string, reuse: (name: string) => boolean): Promise<Extract<WorkCheckout, { kind: 'worktree' }>> {
  const support = await worktreeSupport(projectPath);
  if (!support.available) throw badRequest(support.reason);
  const [name, baseRef] = await Promise.all([chooseWorktreeName(projectPath, base, reuse), baseRefFor(projectPath)]);
  return { kind: 'worktree', name, path: worktreePath(projectPath, name), baseRef: baseRef! };
}
