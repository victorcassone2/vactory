/**
 * Translation helpers from Claude Code message content (as found both in the
 * stream-json output and in on-disk transcripts) to Vactory SessionEvents.
 */
import type { AttachmentMeta } from '../../shared/attachments';
import type { SessionEvent } from '../../shared/session';
import { addCounts, totalTokens, ZERO, type PlanLimit, type TokenCounts, type TokensByModel } from '../../shared/usage';

export const MAX_RESULT_CHARS = 50_000;

type Block = { type?: string; [k: string]: unknown };

export function toolResultText(content: unknown): { text: string; truncated: boolean } {
  let text: string;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((b: Block) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : b?.type === 'image' ? '[image]' : ''))
      .filter(Boolean)
      .join('\n');
  } else text = content == null ? '' : JSON.stringify(content);
  if (text.length > MAX_RESULT_CHARS) return { text: text.slice(0, MAX_RESULT_CHARS), truncated: true };
  return { text, truncated: false };
}

const INTERRUPT_RE = /^\[Request interrupted by user/;

/** Rewrites Claude Code's slash-command wrapper into what the person typed. */
export function displayUserText(text: string): string | null {
  const name = /<command-name>([^<]*)<\/command-name>/.exec(text)?.[1];
  if (name) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
    return args ? `${name.trim()} ${args}` : name.trim();
  }
  const bash = /<bash-input>([\s\S]*?)<\/bash-input>/.exec(text)?.[1];
  if (bash) return `! ${bash.trim()}`;
  if (/^<(local-command-|bash-std|system-reminder|command-message)/.test(text.trim())) return null;
  return text;
}

/**
 * User-role content: tool results, interrupt markers, and (for transcripts) the
 * person's own prompts. Live stream-json does not echo prompts Vactory sent,
 * so `includePrompts` is only true when replaying history.
 */
export function normalizeUserContent(
  content: unknown,
  ts: string,
  opts: { includePrompts: boolean; idPrefix: string },
): SessionEvent[] {
  const out: SessionEvent[] = [];
  const pushText = (raw: string, n: number) => {
    if (INTERRUPT_RE.test(raw.trim())) {
      out.push({ t: 'interrupted', ts });
      return;
    }
    if (!opts.includePrompts) return;
    const text = displayUserText(raw);
    if (text && text.trim()) out.push({ t: 'user', id: `${opts.idPrefix}:${n}`, text, ts, origin: 'history' });
  };
  if (typeof content === 'string') {
    pushText(content, 0);
    return out;
  }
  if (!Array.isArray(content)) return out;
  const attachments: AttachmentMeta[] = [];
  content.forEach((b: Block, n) => {
    if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
      const { text, truncated } = toolResultText(b.content);
      out.push({ t: 'tool_result', toolUseId: b.tool_use_id, isError: b.is_error === true, text, truncated, ts });
    } else if (b?.type === 'text' && typeof b.text === 'string') {
      pushText(b.text, n);
    } else if (b?.type === 'image') {
      attachments.push({ kind: 'image', name: 'Image' });
    } else if (b?.type === 'document') {
      const title = typeof b.title === 'string' && b.title ? b.title : null;
      attachments.push((b.source as { media_type?: string } | undefined)?.media_type === 'application/pdf' ? { kind: 'pdf', name: title ?? 'PDF' } : { kind: 'text', name: title ?? 'Document' });
    }
  });
  // Attachments belong to the prompt they were sent with (names only; contents stay in Claude Code's transcript).
  if (attachments.length && opts.includePrompts) {
    const last = [...out].reverse().find((e): e is Extract<SessionEvent, { t: 'user' }> => e.t === 'user');
    if (last) last.attachments = attachments;
    else out.push({ t: 'user', id: `${opts.idPrefix}:a`, text: '', ts, origin: 'history', attachments });
  }
  return out;
}

/** A model call's size: everything sent (new, cached and newly cached input) plus the reply. */
export function usageEvent(u: any, ts: string): SessionEvent | null {
  if (!u || typeof u !== 'object') return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const input = n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens);
  if (!input) return null;
  return { t: 'usage', context: input + n(u.output_tokens), output: n(u.output_tokens), ts };
}

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** One model call's tokens, from a message's usage (Messages API names). */
export function messageCounts(u: any): TokenCounts {
  return { input: count(u?.input_tokens), cacheWrite: count(u?.cache_creation_input_tokens), cacheRead: count(u?.cache_read_input_tokens), output: count(u?.output_tokens) };
}

/** Model ids without Claude Code's context marker: "claude-opus-5-5[1m]" → "claude-opus-5-5". */
export function modelId(id: string): string {
  return id.replace(/\[[^\]]*\]$/, '');
}

/** A result's modelUsage: the tokens of every model this process has used so far, as counts. null if it has none. */
export function modelTotals(modelUsage: unknown): TokensByModel | null {
  if (!modelUsage || typeof modelUsage !== 'object') return null;
  const out: TokensByModel = {};
  for (const [id, u] of Object.entries(modelUsage as Record<string, any>)) {
    const c = { input: count(u?.inputTokens), cacheWrite: count(u?.cacheCreationInputTokens), cacheRead: count(u?.cacheReadInputTokens), output: count(u?.outputTokens) };
    out[modelId(id)] = out[modelId(id)] ? addCounts(out[modelId(id)], c) : c;
  }
  return out;
}

/** What grew from `before` to `after`, by model; models that did not grow are left out. */
export function tokensSince(after: TokensByModel, before: TokensByModel): TokensByModel {
  const out: TokensByModel = {};
  for (const [id, a] of Object.entries(after)) {
    const b = before[id] ?? ZERO;
    const d = { input: Math.max(0, a.input - b.input), cacheWrite: Math.max(0, a.cacheWrite - b.cacheWrite), cacheRead: Math.max(0, a.cacheRead - b.cacheRead), output: Math.max(0, a.output - b.output) };
    if (totalTokens(d)) out[id] = d;
  }
  return out;
}

/** The plan limits in a rate_limit_event: each window with its share used and when it resets. */
export function planLimits(info: any): PlanLimit[] {
  const windows: Record<string, any> = info?.unifiedWindows && typeof info.unifiedWindows === 'object' ? info.unifiedWindows : typeof info?.rateLimitType === 'string' ? { [info.rateLimitType]: info } : {};
  return Object.entries(windows)
    .filter(([, w]) => typeof w?.utilization === 'number' && Number.isFinite(w.utilization) && typeof w?.resetsAt === 'number' && Number.isFinite(w.resetsAt))
    .map(([window, w]) => ({ window, utilization: w.utilization, resetsAt: new Date(w.resetsAt * 1000).toISOString() }));
}

/**
 * The context window of the model that carried the conversation. A turn can also use small models
 * in the background (titles, summaries), so it is the one with by far the most input.
 */
export function mainContextWindow(modelUsage: unknown): number | undefined {
  if (!modelUsage || typeof modelUsage !== 'object') return undefined;
  const input = (u: any) => (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
  const main = Object.values(modelUsage as Record<string, any>).sort((a, b) => input(b) - input(a))[0];
  return typeof main?.contextWindow === 'number' ? main.contextWindow : undefined;
}

/**
 * Assistant-role content: text and tool calls. Thinking blocks are not shown. A transcript records each
 * entry's stop_reason: "tool_use" mid-turn, null for a message cut off, anything else where the turn ended.
 */
export function normalizeAssistantContent(
  message: { id?: string; content?: unknown; stop_reason?: unknown },
  ts: string,
  parentToolUseId: string | null,
): SessionEvent[] {
  const out: SessionEvent[] = [];
  const messageId = message.id ?? `msg-${ts}`;
  if (!Array.isArray(message.content)) return out;
  const r = message.stop_reason;
  const ends = r === null || typeof r === 'string' ? { endsTurn: r !== null && r !== 'tool_use' } : {};
  for (const b of message.content as Block[]) {
    if (b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
      out.push({ t: 'tool_use', id: b.id, name: b.name, input: b.input ?? {}, parentToolUseId, ts });
    } else if (b?.type === 'text' && typeof b.text === 'string' && parentToolUseId === null) {
      // Subagent narration (parentToolUseId set) stays inside its tool call.
      out.push({ t: 'text', messageId, text: b.text, ts, ...ends });
    }
  }
  return out;
}
