/**
 * Detects whether a Claude Code session is already open in another process
 * (for example in a terminal). Claude Code records each running process in
 * ~/.claude/sessions/<pid>.json. Two processes appending to one transcript
 * would corrupt the conversation, so Factory refuses to resume in that case.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { claudeConfigDir } from './transcripts';

export interface ForeignProcess {
  pid: number;
  kind?: string;
  entrypoint?: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function findForeignProcess(sessionId: string, ownPids: Set<number>): Promise<ForeignProcess | null> {
  const dir = join(claudeConfigDir(), 'sessions');
  const files = await readdir(dir).catch(() => [] as string[]);
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(await readFile(join(dir, f), 'utf8'));
      if (rec?.sessionId !== sessionId || typeof rec.pid !== 'number') continue;
      if (ownPids.has(rec.pid) || rec.pid === process.pid || !alive(rec.pid)) continue;
      return { pid: rec.pid, kind: rec.kind, entrypoint: rec.entrypoint };
    } catch {
      /* unreadable or partial record */
    }
  }
  return null;
}
