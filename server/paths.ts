/**
 * Filesystem containment. Every path Vactory reads on the person's behalf is
 * resolved (following symlinks) and must stay inside a registered project.
 */
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, resolve, sep } from 'node:path';
import { badRequest, forbidden, notFound } from './errors';

export function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** Resolves `p` (absolute, or relative to `root`) and guarantees the real path is inside `root`. */
export async function resolveInside(root: string, p: string): Promise<string> {
  if (typeof p !== 'string' || !p || p.includes('\0')) throw badRequest('Invalid path');
  const lexical = resolve(isAbsolute(p) ? p : resolve(root, p));
  if (!isInside(root, lexical)) throw forbidden('Path is outside the project');
  let real: string;
  try {
    real = await realpath(lexical);
  } catch {
    throw notFound('File not found');
  }
  if (!isInside(root, real)) throw forbidden('Path resolves outside the project');
  return real;
}

/** The folder, if it exists on disk now (git's list of worktrees is cached, and one can be removed at any time); else the other one. */
export const folderOr = (path: string, other: string) => stat(path).then((s) => (s.isDirectory() ? path : other), () => other);

/** Validates a directory the person wants to register as a project. Returns its real path. */
export async function validateProjectDir(input: string): Promise<string> {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw badRequest('Enter a folder path.');
  let p = input.trim();
  if (p === '~' || p.startsWith('~/')) p = homedir() + p.slice(1);
  if (!isAbsolute(p)) throw badRequest('Use an absolute path, for example /Users/you/code/app.');
  let real: string;
  try {
    real = await realpath(p);
  } catch {
    throw badRequest('That folder does not exist.');
  }
  if (!(await stat(real)).isDirectory()) throw badRequest('That path is not a folder.');
  if (real === sep || real === (await realpath(homedir()))) throw badRequest('Choose a project folder, not the root or home folder.');
  return real;
}
