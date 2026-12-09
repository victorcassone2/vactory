/**
 * Claude Code's own CLI, for changes to its records: plugins, marketplaces and MCP servers (skill-tiers
 * S-I7: never by editing its files). Fixed argument lists, no shell. FACTORY_CLAUDE_CLI_PATH stands in
 * for it in tests.
 */
import { execFile } from 'node:child_process';
import { childEnv } from './claude/streamJsonAdapter';

export interface CliRun {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export function claudeCli(args: string[], cwd: string, input?: string, timeout = 120_000): Promise<CliRun> {
  const bin = process.env.FACTORY_CLAUDE_CLI_PATH || 'claude';
  return new Promise((resolve) => {
    const child = execFile(bin, args, { cwd, timeout, maxBuffer: 10 * 1024 * 1024, env: childEnv(process.env) }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: stdout ?? '', stderr: (stderr ?? '') || (err && !stderr ? err.message : '') }),
    );
    if (input === undefined) return;
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

/** The CLI's own words when it fails, short enough for a toast. */
export function cliError(r: CliRun, what: string): Error {
  const said = `${r.stderr}\n${r.stdout}`.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ');
  return new Error(`${what}: ${said || 'Claude Code did not say why'}`);
}
