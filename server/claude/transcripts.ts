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

/**
 * The folder Claude Code keeps a cwd's transcripts in. Names longer than 200 characters are cut to
 * 200 and suffixed with a hash of the path (observed with 2.1.333). Checkouts of one repository
 * (the main checkout and its worktrees) often share those 200 characters, so the hash is computed
 * rather than matched by prefix, which could pick another checkout's folder.
 */
export function transcriptDirName(cwd: string): string {
  const name = encodeProjectDir(cwd);
  if (name.length <= 200) return name;
  let h = 0;
  for (let i = 0; i < cwd.length; i++) h = (Math.imul(31, h) + cwd.charCodeAt(i)) | 0;
  return `${name.slice(0, 200)}-${Math.abs(h).toString(36)}`;
}

export async function projectTranscriptDir(cwd: string): Promise<string | null> {
  const dir = join(claudeConfigDir(), 'projects', transcriptDirName(cwd));
  return (await isDir(dir)) ? dir : null;
}

async function isDir(p: string) {
  return stat(p).then((s) => s.isDirectory(), () => false);
}

export interface TranscriptSummary {
  sessionId: string;
  /** The checkout the session works in: the folder whose transcripts hold it. */
  cwd: string;
  title: string;
  /** The title is the person's own (/rename), not generated or the first prompt. */
  renamed: boolean;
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

export async function summarize(path: string, sessionId: string, cwd: string): Promise<TranscriptSummary | null> {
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
    cwd,
    title: (custom ?? ai ?? first.prompt).replace(/\s+/g, ' ').slice(0, 160),
    renamed: custom !== undefined,
    lastModified: st.mtimeMs,
    createdAt: first.created,
    gitBranch: branch,
  };
}

/**
 * The text of Claude's last reply in the main conversation, from the end of the transcript only: a
 * glance, not a replay. undefined when the end holds none (for example one long tool result).
 */
export async function lastReplyText(path: string): Promise<string | undefined> {
  const size = (await stat(path)).size;
  const entries = parseLines(await readSlice(path, Math.max(0, size - TAIL), Math.min(TAIL, size)), size > TAIL);
  for (const e of entries.reverse()) {
    if (e?.type !== 'assistant' || e.isSidechain || !Array.isArray(e.message?.content)) continue;
    const text = e.message.content
      .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
      .map((b: any) => b.text)
      .join('\n')
      .trim();
    if (text) return text;
  }
  return undefined;
}

/**
 * The most recent sessions across checkouts (a project's main checkout and its worktrees): Claude
 * Code keeps each cwd's transcripts in its own folder. `include`: only sessions it accepts are read
 * and counted, so a page fills with matching sessions (K3). `viewedAt` (session id → when the person
 * last opened it): those opened come first, most recently opened first, and the rest follow by last change.
 */
export async function listTranscripts(cwds: string | string[], limit = 60, include?: (sessionId: string) => boolean, viewedAt?: Record<string, number>): Promise<TranscriptSummary[]> {
  const files: { path: string; id: string; cwd: string; m: number }[] = [];
  for (const cwd of new Set(typeof cwds === 'string' ? [cwds] : cwds)) {
    const dir = await projectTranscriptDir(cwd);
    if (!dir) continue;
    const names = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.jsonl') && SESSION_ID_RE.test(f.slice(0, -6)));
    files.push(...(await Promise.all(names.map(async (f) => ({ path: join(dir, f), id: f.slice(0, -6), cwd, m: await stat(join(dir, f)).then((s) => s.mtimeMs, () => 0) })))));
  }
  const opened = (id: string) => viewedAt?.[id] ?? -1;
  files.sort((a, b) => opened(b.id) - opened(a.id) || b.m - a.m);
  const out: TranscriptSummary[] = [];
  for (const f of files) {
    if (out.length >= limit) break;
    if (include && !include(f.id)) continue;
    const s = await summarize(f.path, f.id, f.cwd).catch(() => null);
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

/** Where Claude Code stored a session, among these checkouts, and which checkout it works in. */
export async function findTranscript(cwds: string[], sessionId: string): Promise<{ path: string; cwd: string } | null> {
  for (const cwd of new Set(cwds)) {
    const path = await transcriptPath(cwd, sessionId);
    if (path) return { path, cwd };
  }
  return null;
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
