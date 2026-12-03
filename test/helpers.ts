import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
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
