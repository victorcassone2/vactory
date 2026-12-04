/**
 * Read-only access to Claude Code's own session persistence
 * (~/.claude/projects/<encoded-cwd>/<session-id>.jsonl).
 *
 * Vactory does not keep its own copy of conversations. This module lists
 * sessions and replays their visible history. Claude Code documents this file
 * format as internal, so everything here is defensive: unknown lines are
 * skipped, and a format change degrades to "history unavailable" — resuming
 * still works because Claude Code itself owns the transcript.
 */
import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { SessionEvent } from '../../shared/session';
import { displayUserText, normalizeAssistantContent, normalizeUserContent, usageEvent } from './normalize';

export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

/** Claude Code replaces every non-alphanumeric character of the cwd with '-'. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

export async function projectTranscriptDir(cwd: string): Promise<string | null> {
  const base = join(claudeConfigDir(), 'projects');
  const name = encodeProjectDir(cwd);
  const direct = join(base, name);
  if (await isDir(direct)) return direct;
  // Long paths are truncated to 200 characters and suffixed with a hash.
  if (name.length > 200) {
    const prefix = name.slice(0, 200);
    const match = (await readdir(base).catch(() => [] as string[])).find((d) => d.startsWith(prefix));
    if (match) return join(base, match);
  }
  return null;
}

async function isDir(p: string) {
  return stat(p).then((s) => s.isDirectory(), () => false);
}

export interface TranscriptSummary {
  sessionId: string;
  title: string;
  lastModified: number;
  createdAt?: string;
  gitBranch?: string;
}

async function readSlice(path: string, position: number, length: number): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, position);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

function parseLines(text: string, dropFirst: boolean): any[] {
  const lines = text.split('\n');
  if (dropFirst) lines.shift(); // may be a partial line
  const out: any[] = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* partial or unknown line */
    }
  }
  return out;
}

function firstPrompt(entries: any[]): string | undefined {
  for (const e of entries) {
    if (e?.type !== 'user' || e.isMeta || e.isSidechain) continue;
    const c = e.message?.content;
    const raw = typeof c === 'string' ? c : Array.isArray(c) ? c.find((b: any) => b?.type === 'text')?.text : undefined;
    if (typeof raw !== 'string') continue;
    const text = displayUserText(raw);
    if (text && !/^\[Request interrupted/.test(text)) return text;
  }
  return undefined;
}

const HEAD = 256 * 1024;
const TAIL = 128 * 1024;
/** How far to look for the first prompt before treating a file as having none. */
const PROMPT_SCAN = 64 * 1024 * 1024;

/**
 * The first thing the person said, and when the session started. A single line can be megabytes
 * (a pasted image or attachment is stored inline), so the file is read line by line rather than
 * through a fixed-size window. Transcripts are append-only, so a found prompt is kept per file; a
 * file without one is read again only once it has grown.
 */
const promptCache = new Map<string, { size: number; found: { prompt: string; created?: string } | null }>();
async function firstPromptOf(path: string, size: number): Promise<{ prompt: string; created?: string } | null> {
  const hit = promptCache.get(path);
  if (hit && (hit.found || hit.size === size)) return hit.found;
  const input = createReadStream(path, { encoding: 'utf8' });
  const rl = createInterface({ input, crlfDelay: Infinity });
  let found: { prompt: string; created?: string } | null = null;
  let created: string | undefined;
  let read = 0;
  try {
    for await (const line of rl) {
      read += line.length + 1;
      if (read > PROMPT_SCAN) break;
      if (!line.trim()) continue;
      let e: any;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (!created && typeof e?.timestamp === 'string') created = e.timestamp;
      const prompt = firstPrompt([e]);
      if (prompt) {
        found = { prompt, created };
        break;
      }
    }
  } finally {
    rl.close();
    input.destroy();
  }
  promptCache.set(path, { size, found });
  return found;
}

export async function summarize(path: string, sessionId: string): Promise<TranscriptSummary | null> {
  const st = await stat(path);
  const first = await firstPromptOf(path, st.size);
  if (!first) return null; // nothing the person said; not a conversation worth listing
  // Titles are small entries near the start or the end; a line cut off by these windows is skipped.
  const head = parseLines(await readSlice(path, 0, Math.min(HEAD, st.size)), false);
  const tail = st.size > HEAD ? parseLines(await readSlice(path, Math.max(0, st.size - TAIL), TAIL), true) : head;
  let custom: string | undefined;
  let ai: string | undefined;
  for (const e of [...head, ...tail]) {
    if (e?.type === 'custom-title' && typeof e.customTitle === 'string') custom = e.customTitle;
    if (e?.type === 'ai-title' && typeof e.aiTitle === 'string') ai = e.aiTitle;
  }
  const branch = [...tail].reverse().find((e) => typeof e?.gitBranch === 'string')?.gitBranch;
  return {
    sessionId,
    title: (custom ?? ai ?? first.prompt).replace(/\s+/g, ' ').slice(0, 160),
    lastModified: st.mtimeMs,
    createdAt: first.created,
    gitBranch: branch,
  };
}

export async function listTranscripts(cwd: string, limit = 60): Promise<TranscriptSummary[]> {
  const dir = await projectTranscriptDir(cwd);
  if (!dir) return [];
  const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl') && SESSION_ID_RE.test(f.slice(0, -6)));
  const withTimes = await Promise.all(
    files.map(async (f) => ({ f, m: await stat(join(dir, f)).then((s) => s.mtimeMs, () => 0) })),
  );
  withTimes.sort((a, b) => b.m - a.m);
  const out: TranscriptSummary[] = [];
  for (const { f } of withTimes) {
    if (out.length >= limit) break;
    const s = await summarize(join(dir, f), f.slice(0, -6)).catch(() => null);
    if (s) out.push(s);
  }
  return out;
}

export async function transcriptPath(cwd: string, sessionId: string): Promise<string | null> {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  const dir = await projectTranscriptDir(cwd);
  if (!dir) return null;
  const p = join(dir, `${sessionId}.jsonl`);
  return stat(p).then((s) => (s.isFile() ? p : null), () => null);
}

/** Replays the visible main-thread conversation as Vactory SessionEvents. */
export async function readHistory(path: string): Promise<{ events: SessionEvent[]; title?: string }> {
  const events: SessionEvent[] = [];
  let custom: string | undefined;
  let ai: string | undefined;
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    // Cheap pre-filter: most lines are bookkeeping (api requests, attachments, …).
    if (!line.startsWith('{"parentUuid"') && !line.includes('-title"')) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === 'custom-title') custom = e.customTitle;
    else if (e.type === 'ai-title') ai = e.aiTitle;
    if (e.isSidechain || e.isMeta) continue;
    const ts = typeof e.timestamp === 'string' ? e.timestamp : new Date(0).toISOString();
    if (e.type === 'user') {
      events.push(...normalizeUserContent(e.message?.content, ts, { includePrompts: true, idPrefix: e.uuid ?? ts }));
    } else if (e.type === 'assistant') {
      // Claude Code writes synthetic assistant entries (e.g. "No response requested." after an
      // interrupt) that are never shown live. Keep only the ones reporting API errors.
      if (e.message?.model === '<synthetic>') {
        if (e.isApiErrorMessage) {
          const text = (e.message.content ?? []).map((b: any) => b?.text).filter(Boolean).join('\n');
          if (text) events.push({ t: 'notice', level: 'error', text, ts });
        }
        continue;
      }
      events.push(...normalizeAssistantContent(e.message ?? {}, ts, null));
      const usage = usageEvent(e.message?.usage, ts);
      if (usage) events.push(usage);
    }
  }
  return { events, title: custom ?? ai };
}
