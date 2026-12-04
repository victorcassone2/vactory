/**
 * Linear issue links. Vactory never contacts Linear: it learns the workspace and team keys from Linear
 * issue URLs that already appear in the person's Claude Code sessions (tool output from the Linear
 * integration, links they pasted), so "ENG-1368" in a reply can link to the issue. Reading is local.
 */
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { projectTranscriptDir } from './claude/transcripts';

export interface LinearLinks {
  workspace: string;
  teams: string[];
}

const URL_RE = /https:\/\/linear\.app\/([a-z0-9-]{1,64})\/issue\/([A-Z][A-Z0-9]{0,9})-\d+/g;
const FILES = 30;
const TAIL = 2 * 1024 * 1024;

async function tail(path: string, size: number): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const length = Math.min(size, TAIL);
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, size - length);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

/** The most-linked workspace in the most recent sessions of these projects, with its team keys by frequency. */
export async function detectLinear(projectPaths: string[]): Promise<LinearLinks | null> {
  const files: { path: string; mtime: number; size: number }[] = [];
  for (const p of projectPaths) {
    const dir = await projectTranscriptDir(p);
    if (!dir) continue;
    for (const f of (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.jsonl'))) {
      const st = await stat(join(dir, f)).catch(() => null);
      if (st?.isFile()) files.push({ path: join(dir, f), mtime: st.mtimeMs, size: st.size });
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const counts = new Map<string, Map<string, number>>();
  for (const f of files.slice(0, FILES)) {
    const text = await tail(f.path, f.size).catch(() => '');
    for (const m of text.matchAll(URL_RE)) {
      const teams = counts.get(m[1]) ?? new Map<string, number>();
      teams.set(m[2], (teams.get(m[2]) ?? 0) + 1);
      counts.set(m[1], teams);
    }
  }
  const total = (t: Map<string, number>) => [...t.values()].reduce((a, b) => a + b, 0);
  const best = [...counts.entries()].sort((a, b) => total(b[1]) - total(a[1]))[0];
  if (!best) return null;
  return { workspace: best[0], teams: [...best[1].entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k) };
}
