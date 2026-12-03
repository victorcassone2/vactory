/**
 * Translation helpers from Claude Code message content (as found both in the
 * stream-json output and in on-disk transcripts) to Factory SessionEvents.
 */
import type { SessionEvent } from '../../shared/session';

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
 * person's own prompts. Live stream-json does not echo prompts Factory sent,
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
  content.forEach((b: Block, n) => {
    if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
      const { text, truncated } = toolResultText(b.content);
      out.push({ t: 'tool_result', toolUseId: b.tool_use_id, isError: b.is_error === true, text, truncated, ts });
    } else if (b?.type === 'text' && typeof b.text === 'string') {
      pushText(b.text, n);
    }
  });
  return out;
}

/** Assistant-role content: text and tool calls. Thinking blocks are not shown. */
export function normalizeAssistantContent(
  message: { id?: string; content?: unknown },
  ts: string,
  parentToolUseId: string | null,
): SessionEvent[] {
  const out: SessionEvent[] = [];
  const messageId = message.id ?? `msg-${ts}`;
  if (!Array.isArray(message.content)) return out;
  for (const b of message.content as Block[]) {
    if (b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
      out.push({ t: 'tool_use', id: b.id, name: b.name, input: b.input ?? {}, parentToolUseId, ts });
    } else if (b?.type === 'text' && typeof b.text === 'string' && parentToolUseId === null) {
      // Subagent narration (parentToolUseId set) stays inside its tool call.
      out.push({ t: 'text', messageId, text: b.text, ts });
    }
  }
  return out;
}
