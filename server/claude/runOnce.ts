/**
 * One turn of Claude Code that keeps no transcript (--no-session-persistence): send one message,
 * collect Claude's reply until the turn's result, stop. Nobody is there to answer a permission
 * prompt or a question, so both are declined with a note to work from the context given. A permission
 * rule can allow a tool without a prompt, so the turn also starts without MCP servers: it only writes text.
 */
import { randomUUID } from 'node:crypto';
import type { Attachment } from '../../shared/attachments';
import type { ClaudeCodeAdapter, ClaudeCodeProcess, StartOptions } from './adapter';

export function runOnce(adapter: ClaudeCodeAdapter, options: Omit<StartOptions, 'sessionId' | 'resume' | 'ephemeral' | 'noMcp'>, prompt: string, { timeoutMs = 180_000, attachments = [] }: { timeoutMs?: number; attachments?: Attachment[] } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const texts: string[] = [];
    const handle: { proc?: ClaudeCodeProcess } = {};
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void handle.proc?.stop();
      if (err) reject(err);
      else resolve(texts.join('\n\n'));
    };
    const timer = setTimeout(() => finish(new Error('Claude Code did not answer in time.')), timeoutMs);
    timer.unref();
    handle.proc = adapter.start({ ...options, sessionId: randomUUID(), resume: false, ephemeral: true, noMcp: true }, (ev) => {
      if (ev.t === 'text') texts.push(ev.text);
      else if (ev.t === 'permission_request') handle.proc?.respondPermission(ev.requestId, { allow: false, message: 'This one-turn draft cannot use tools that need permission. Work from the context in the message.' });
      else if (ev.t === 'question_request') handle.proc?.respondQuestion(ev.requestId, null);
      else if (ev.t === 'result') finish(ev.isError ? new Error(ev.text || 'Claude Code reported an error.') : null);
      else if (ev.t === 'process' && ev.state === 'exited') finish(new Error('Claude Code exited before answering.'));
    });
    handle.proc.sendUserMessage(prompt, attachments);
  });
}
