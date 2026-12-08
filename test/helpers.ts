import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));

export function tempDir(prefix = 'factory-test-'): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export async function waitFor<T>(fn: () => T | undefined | false | null, timeoutMs = 8000, label = 'condition'): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export function launches(logFile: string): Array<{ pid: number; args: string[]; cwd: string; hasApiKey: boolean; hasParentMarker: boolean; eventsFile?: string; stateEvents?: string }> {
  try {
    return readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

/** The messages that asked the stand-in for a ticket or a commit message, oldest first. */
export function draftPrompts(logFile: string): string[] {
  return readFileSync(`${logFile}.drafts`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

/** Runs git in `cwd` (tests only). */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * A throwaway repository with one commit on `staging`, and a bare `origin` whose HEAD is `staging`
 * (like the person's repositories), so worktrees start from origin/staging and pushes really happen.
 */
export function gitRepo(dir: string, name = 'proj'): { root: string; origin: string } {
  const origin = join(dir, `${name}-origin.git`);
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'staging', origin]);
  git(root, 'init', '-q', '-b', 'staging');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'README.md'), '# proj\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', '-u', 'origin', 'staging');
  git(root, 'remote', 'set-head', 'origin', 'staging');
  return { root: realpathSync(root), origin };
}

/** Calls Vactory's API as its own page does (host, origin and launch token). */
export function apiClient(port: number, token: () => string) {
  return (path: string, opts: { method?: string; body?: unknown } = {}) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      const req = request(
        { host: '127.0.0.1', port, path: `/api${path}`, method: opts.method ?? 'GET', headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-factory-token': token(), ...(data ? { 'content-type': 'application/json' } : {}) } },
        (res) => {
          let t = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (t += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: t ? JSON.parse(t) : null }));
        },
      );
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
}

/** Commits one new file in a checkout (tests stand in for Claude's commits). */
export function commit(cwd: string, file: string) {
  writeFileSync(join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `add ${file}`);
}
