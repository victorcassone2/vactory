/**
 * ClaudeCodeAdapter over Claude Code's structured stdio interface:
 *
 *   claude -p --input-format stream-json --output-format stream-json --verbose
 *          --include-partial-messages --permission-prompt-tool stdio
 *
 * These are the flags the official Agent SDK uses to drive the CLI. The child
 * is the user's own installed `claude`, running in the project directory with
 * all of its normal settings, hooks, skills, CLAUDE.md, MCP servers and login.
 * Permission prompts and AskUserQuestion arrive as `can_use_tool` control
 * requests and are answered by the person through Vactory. Nothing here
 * bypasses permissions.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { Attachment } from '../../shared/attachments';
import type { ActivityEntry, Command, Question, SessionEvent } from '../../shared/session';
import {
  ALLOWED_PERMISSION_MODES,
  CONFIG_QUERIES,
  EFFORTS,
  MODEL_ALIASES,
  WORKTREE_NAME_RE,
  type ClaudeCodeAdapter,
  type ConfigQuery,
  type ClaudeCodeProcess,
  type PermissionDecision,
  type PermissionMode,
  type StartOptions,
} from './adapter';
import { SESSION_ID_RE } from './transcripts';
import { addCounts, ZERO, type PlanLimit, type TokensByModel } from '../../shared/usage';
import { mainContextWindow, messageCounts, modelId, modelTotals, normalizeAssistantContent, normalizeUserContent, planLimits, tokensSince, usageEvent } from './normalize';

/**
 * Environment variables that a parent Claude Code session sets for its own
 * children. If Vactory itself was launched from inside Claude Code, passing
 * these on would make every Vactory session look like a nested child session
 * (and would leak the parent's messaging token).
 */
const PARENT_SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
];

/**
 * In print mode Claude Code uses ANTHROPIC_API_KEY whenever it is set, which
 * would silently move billing from the person's Claude login to the API.
 * Vactory must not introduce that dependency, so the key is not passed on.
 */
const BILLING_VARS = ['ANTHROPIC_API_KEY'];

export function childEnv(base: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const k of [...PARENT_SESSION_VARS, ...BILLING_VARS]) delete env[k];
  return { ...env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', ...extra };
}

export function buildArgs(o: StartOptions): string[] {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
  ];
  if (o.forkFrom !== undefined) {
    if (o.resume || !SESSION_ID_RE.test(o.forkFrom)) throw new Error(`Invalid session to copy: ${o.forkFrom}`);
    args.push('--resume', o.forkFrom, '--fork-session');
  }
  args.push(o.resume ? '--resume' : '--session-id', o.sessionId);
  // Resuming from the main checkout re-enters the session's worktree (verified with 2.1.333).
  if (o.worktree !== undefined && !o.resume) {
    if (!WORKTREE_NAME_RE.test(o.worktree)) throw new Error(`Invalid worktree name: ${o.worktree}`);
    args.push('--worktree', o.worktree);
  }
  for (const dir of o.addDirs ?? []) {
    if (!isAbsolute(dir) || dir.includes('\0')) throw new Error(`Invalid folder to add: ${dir}`);
    args.push('--add-dir', dir); // once per folder: the flag takes several, and repeating it works (2.1.333)
  }
  if (o.ephemeral) args.push('--no-session-persistence');
  if (o.noMcp) args.push('--strict-mcp-config'); // with no --mcp-config: none at all
  if (o.permissionMode) {
    if (!(ALLOWED_PERMISSION_MODES as readonly string[]).includes(o.permissionMode)) {
      throw new Error(`Permission mode not allowed: ${o.permissionMode}`);
    }
    args.push('--permission-mode', o.permissionMode);
  }
  if (o.model) {
    if (!(MODEL_ALIASES as readonly string[]).includes(o.model)) throw new Error(`Model not allowed: ${o.model}`);
    args.push('--model', o.model);
  }
  if (o.effort) {
    if (!(EFFORTS as readonly string[]).includes(o.effort)) throw new Error(`Effort not allowed: ${o.effort}`);
    args.push('--effort', o.effort);
  }
  return args;
}

type Json = Record<string, any>;

/** The Messages-API block Claude Code accepts for each attachment (verified with the real CLI). */
function contentBlock(a: Attachment): Json {
  if (a.kind === 'image') return { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } };
  if (a.kind === 'pdf') return { type: 'document', source: { type: 'base64', media_type: a.mediaType, data: a.data }, title: a.name };
  return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: a.text }, title: a.name };
}
const now = () => new Date().toISOString();
let activityCounter = 0;
const activity = (e: Omit<ActivityEntry, 'id' | 'ts'>): SessionEvent => ({
  t: 'activity',
  entry: { id: `act-${Date.now()}-${++activityCounter}`, ts: now(), ...e },
});

function clip(s: unknown, n = 4000): string | undefined {
  if (s == null || s === '') return undefined;
  const str = typeof s === 'string' ? s : JSON.stringify(s);
  return str.length > n ? `${str.slice(0, n)}…` : str;
}

export class StreamJsonAdapter implements ClaudeCodeAdapter {
  readonly name = 'stream-json';
  constructor(private readonly claudePath = process.env.FACTORY_CLAUDE_PATH || 'claude') {}

  start(options: StartOptions, onEvent: (event: SessionEvent) => void): ClaudeCodeProcess {
    return new StreamJsonProcess(this.claudePath, options, onEvent);
  }
}

class StreamJsonProcess implements ClaudeCodeProcess {
  private child: ChildProcessWithoutNullStreams;
  private buf = '';
  private stopping = false;
  private exited = false;
  private exitPromise: Promise<void>;
  /** can_use_tool requests awaiting the person: id → original tool input. */
  private pending = new Map<string, { toolName: string; input: Json; suggestions: unknown[] }>();
  private stderrTail = '';
  /** Our own control requests awaiting a response. */
  private queries = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private currentMessageId: string | null = null;
  outputAt?: number;
  /**
   * Tokens by model as of the last result: Claude Code's modelUsage counts up over the process, so a turn's
   * tokens are what grew since. null until that is known (see turnTokens).
   */
  private totals: TokensByModel | null = null;
  /** The model calls since the last result, main conversation and sub-agents: message id → model and usage. */
  private calls = new Map<string, { model: string; usage: unknown }>();
  /** The plan limits Claude Code last reported, by window. */
  private limits = new Map<string, PlanLimit>();

  constructor(claudePath: string, private readonly o: StartOptions, private readonly emit: (e: SessionEvent) => void) {
    const args = buildArgs(o);
    this.emit({ t: 'process', state: 'starting', ts: now() });
    this.child = spawn(claudePath, args, {
      cwd: o.cwd,
      env: childEnv(process.env, o.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.exitPromise = new Promise((resolve) => {
      const done = (code: number | null, signal: NodeJS.Signals | null, error?: Error) => {
        if (this.exited) return;
        this.exited = true;
        for (const q of this.queries.values()) q.reject(new Error('Claude Code exited'));
        this.queries.clear();
        for (const id of this.pending.keys()) this.emit({ t: 'request_resolved', requestId: id, outcome: 'cancelled', ts: now() });
        this.pending.clear();
        if (error) this.emit({ t: 'notice', level: 'error', text: `Could not start Claude Code (${claudePath}): ${error.message}`, ts: now() });
        if (this.stderrTail.trim() && !this.stopping && code !== 0) {
          this.emit(activity({ kind: 'process', label: 'Claude Code stderr before exit', detail: this.stderrTail.slice(-4000), level: 'error' }));
        }
        this.emit({ t: 'process', state: 'exited', code, signal, expected: this.stopping || (code === 0 && !error), ts: now() });
        resolve();
      };
      this.child.on('error', (err) => done(null, null, err));
      this.child.on('exit', (code, signal) => done(code, signal));
    });
    this.child.stdin.on('error', () => {}); // EPIPE after exit is reported via 'exit'
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (d: string) => this.onStdout(d));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-8000);
    });
    if (this.child.pid) this.emit({ t: 'process', state: 'live', pid: this.child.pid, ts: now() });
    this.write({ type: 'control_request', request_id: `init-${randomUUID()}`, request: { subtype: 'initialize' } });
  }

  get pid() {
    return this.child.pid;
  }

  private write(obj: Json) {
    if (this.exited || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  sendUserMessage(text: string, attachments: Attachment[] = []): void {
    const content: string | Json[] = attachments.length ? [...(text ? [{ type: 'text', text }] : []), ...attachments.map(contentBlock)] : text;
    this.write({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: this.o.sessionId });
  }

  respondPermission(requestId: string, d: PermissionDecision): void {
    const req = this.pending.get(requestId);
    if (!req) throw new Error('This request is no longer pending.');
    let response: Json;
    if (d.allow) {
      response = { behavior: 'allow', updatedInput: req.input };
      if (d.suggestionIndex !== undefined) {
        const s = req.suggestions[d.suggestionIndex];
        if (!s) throw new Error('Unknown permission suggestion.');
        response.updatedPermissions = [s];
      }
    } else {
      response = { behavior: 'deny', message: d.message?.trim() || 'The user denied this action.' };
    }
    this.pending.delete(requestId);
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.emit({
      t: 'request_resolved',
      requestId,
      outcome: d.allow ? 'allowed' : 'denied',
      note: d.allow ? (d.suggestionIndex !== undefined ? 'Always allowed' : undefined) : d.message,
      ts: now(),
    });
  }

  respondQuestion(requestId: string, answers: Record<string, string | string[]> | null): void {
    const req = this.pending.get(requestId);
    if (!req) throw new Error('This request is no longer pending.');
    const response = answers
      ? { behavior: 'allow', updatedInput: { ...req.input, answers } }
      : { behavior: 'deny', message: 'The user declined to answer.' };
    this.pending.delete(requestId);
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.emit({ t: 'request_resolved', requestId, outcome: answers ? 'answered' : 'declined', answers: answers ?? undefined, ts: now() });
  }

  interrupt(): void {
    this.emit({ t: 'interrupt_requested', ts: now() });
    this.write({ type: 'control_request', request_id: `int-${randomUUID()}`, request: { subtype: 'interrupt' } });
  }

  setPermissionMode(mode: PermissionMode): void {
    if (!(ALLOWED_PERMISSION_MODES as readonly string[]).includes(mode)) throw new Error(`Permission mode not allowed: ${mode}`);
    this.write({ type: 'control_request', request_id: `mode-${randomUUID()}`, request: { subtype: 'set_permission_mode', mode } });
  }

  query(subtype: ConfigQuery, timeoutMs = 15_000): Promise<unknown> {
    if (!(CONFIG_QUERIES as readonly string[]).includes(subtype)) return Promise.reject(new Error(`Not a configuration query: ${subtype}`));
    if (this.exited) return Promise.reject(new Error('Claude Code is not running'));
    const id = `q-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.queries.delete(id);
        reject(new Error(`Claude Code did not answer ${subtype}`));
      }, timeoutMs);
      timer.unref();
      this.queries.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.write({ type: 'control_request', request_id: id, request: { subtype } });
    });
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    this.stopping = true;
    this.child.stdin.end();
    const timeout = (ms: number) => new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms).unref());
    if ((await Promise.race([this.exitPromise, timeout(3000)])) === 'timeout') {
      this.child.kill('SIGTERM');
      if ((await Promise.race([this.exitPromise, timeout(3000)])) === 'timeout') this.child.kill('SIGKILL');
    }
    await this.exitPromise;
  }

  // ------------------------------------------------------------ inbound

  private onStdout(chunk: string) {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: Json;
      try {
        msg = JSON.parse(line);
      } catch {
        this.emit(activity({ kind: 'process', label: 'Unparseable output from Claude Code', detail: clip(line, 500), level: 'warning' }));
        continue;
      }
      try {
        this.handle(msg);
      } catch (err) {
        this.emit(activity({ kind: 'process', label: 'Could not interpret a Claude Code message', detail: clip(`${(err as Error).message}\n${line}`, 1000), level: 'warning' }));
      }
    }
  }

  private handle(m: Json) {
    const ts = typeof m.timestamp === 'string' ? m.timestamp : now();
    // Streamed output (a sub-agent's and thinking too), messages and results: not keep-alives or control replies.
    if (m.type === 'stream_event' || m.type === 'assistant' || m.type === 'user' || m.type === 'result') this.outputAt = Date.now();
    switch (m.type) {
      case 'control_request':
        return this.onControlRequest(m);
      case 'control_cancel_request':
        if (this.pending.delete(m.request_id)) {
          this.emit({ t: 'request_resolved', requestId: m.request_id, outcome: 'cancelled', ts });
        }
        return;
      case 'control_response': {
        const r = m.response ?? {};
        const waiting = this.queries.get(r.request_id);
        if (waiting) {
          this.queries.delete(r.request_id);
          if (r.subtype === 'error') waiting.reject(new Error(String(r.error ?? 'Claude Code rejected the request')));
          else waiting.resolve(r.response ?? {});
          return;
        }
        if (r.subtype === 'error') {
          this.emit(activity({ kind: 'process', label: 'Claude Code rejected a control request', detail: clip(r.error), level: 'warning' }));
          return;
        }
        const body = r.response ?? {};
        if (Array.isArray(body.commands)) {
          const commands: Command[] = body.commands
            .filter((c: Json) => typeof c?.name === 'string')
            .map((c: Json) => ({ name: c.name, description: String(c.description ?? ''), argumentHint: c.argumentHint || undefined }));
          this.emit({ t: 'commands', commands });
        }
        if (typeof body.mode === 'string') this.emit({ t: 'mode', mode: body.mode });
        return;
      }
      case 'system':
        return this.onSystem(m, ts);
      case 'stream_event': {
        if (m.parent_tool_use_id) return;
        const ev = m.event ?? {};
        if (ev.type === 'message_start') this.currentMessageId = ev.message?.id ?? null;
        else if (ev.type === 'content_block_start') this.emit({ t: 'thinking', active: ev.content_block?.type === 'thinking' });
        else if (ev.type === 'message_stop') this.emit({ t: 'thinking', active: false });
        else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && this.currentMessageId) {
          this.emit({ t: 'delta', messageId: this.currentMessageId, index: ev.index ?? 0, text: ev.delta.text ?? '', ts });
        }
        return;
      }
      case 'assistant': {
        const msg = m.message ?? {};
        if (typeof msg.id === 'string' && typeof msg.model === 'string' && msg.model !== '<synthetic>' && msg.usage) this.calls.set(msg.id, { model: msg.model, usage: msg.usage });
        for (const e of normalizeAssistantContent(msg, ts, m.parent_tool_use_id ?? null)) this.emit(e);
        const usage = m.parent_tool_use_id ? null : usageEvent(m.message?.usage, ts); // a sub-agent's calls have their own context
        if (usage) this.emit(usage);
        return;
      }
      case 'user':
        for (const e of normalizeUserContent(m.message?.content, ts, { includePrompts: false, idPrefix: m.uuid ?? ts })) this.emit(e);
        return;
      case 'result':
        this.emit({
          t: 'result',
          subtype: String(m.subtype ?? 'unknown'),
          isError: m.is_error === true || (typeof m.subtype === 'string' && m.subtype.startsWith('error')),
          text: m.is_error ? clip(m.result ?? m.errors, 4000) : undefined,
          ts,
          contextWindow: mainContextWindow(m.modelUsage),
          ...this.turnTokens(m.modelUsage),
          ...(this.limits.size ? { limits: [...this.limits.values()] } : {}),
        });
        return;
      case 'rate_limit_event': {
        for (const l of planLimits(m.rate_limit_info)) this.limits.set(l.window, l);
        const status = m.rate_limit_info?.status;
        if (status && status !== 'allowed') {
          this.emit(activity({ kind: 'retry', label: `Usage limit status: ${status}`, detail: clip(m.rate_limit_info), level: 'warning' }));
        }
        return;
      }
      default:
        return; // keep_alive and future message types
    }
  }

  /**
   * The tokens of the turn a result ends, by model. modelUsage counts from the process's start, so after the
   * first result a turn is what grew since the last. A new session starts from nothing. A resumed one may not:
   * Claude Code then restores the session's earlier totals, but only if it was the last session to end in its
   * folder (seen with 2.1.333), so its first turn is counted from its messages instead, whose output counts are
   * those at the start of each message. A result without modelUsage counts nothing; the next one includes it.
   */
  private turnTokens(modelUsage: unknown): { tokens?: TokensByModel } {
    const now = modelTotals(modelUsage);
    if (!now) return {};
    let tokens: TokensByModel;
    if (this.totals) tokens = tokensSince(now, this.totals);
    else if (!this.o.resume && this.o.forkFrom === undefined) tokens = tokensSince(now, {});
    else {
      const calls: TokensByModel = {};
      for (const { model, usage } of this.calls.values()) calls[modelId(model)] = addCounts(calls[modelId(model)] ?? ZERO, messageCounts(usage));
      tokens = tokensSince(calls, {});
    }
    this.totals = now;
    this.calls.clear();
    return Object.keys(tokens).length ? { tokens } : {};
  }

  private onSystem(m: Json, ts: string) {
    switch (m.subtype) {
      case 'init':
        this.emit({
          t: 'init',
          info: {
            model: m.model,
            permissionMode: m.permissionMode,
            cwd: m.cwd,
            claudeCodeVersion: m.claude_code_version,
            apiKeySource: m.apiKeySource,
            tools: Array.isArray(m.tools) ? m.tools : undefined,
            mcpServers: Array.isArray(m.mcp_servers) ? m.mcp_servers.map((s: Json) => ({ name: String(s.name), status: String(s.status) })) : undefined,
          },
          ts,
        });
        return;
      case 'session_state_changed':
        if (m.state === 'idle' || m.state === 'running' || m.state === 'requires_action') this.emit({ t: 'cli_state', state: m.state });
        return;
      case 'permission_denied':
        if (typeof m.tool_use_id === 'string') this.emit({ t: 'permission_denied', toolUseId: m.tool_use_id, message: String(m.message ?? 'Denied by permission rules') });
        return;
      case 'hook_response': {
        const ok = m.outcome === 'success' && (m.exit_code === 0 || m.exit_code === undefined);
        this.emit(
          activity({
            kind: 'hook',
            label: `${m.hook_name ?? m.hook_event ?? 'Hook'}${ok ? '' : ` — ${m.outcome ?? `exit ${m.exit_code}`}`}`,
            detail: clip([m.stderr, m.stdout, m.output].filter(Boolean).join('\n')),
            level: ok ? 'info' : 'warning',
          }),
        );
        return;
      }
      case 'background_tasks_changed':
        this.emit({
          t: 'background_tasks',
          tasks: (Array.isArray(m.tasks) ? m.tasks : []).map((x: Json) => ({ id: String(x.task_id ?? x.id ?? ''), description: String(x.description ?? x.task_id ?? 'Background task'), type: typeof x.task_type === 'string' ? x.task_type : undefined })),
        });
        return;
      case 'task_started':
        this.emit(activity({ kind: 'task', label: `Background task started: ${m.description ?? m.task_id}`, level: 'info' }));
        return;
      case 'task_notification':
        this.emit(
          activity({
            kind: 'task',
            label: m.summary ?? `Background task ${m.status}`,
            detail: m.output_file ? `Output: ${m.output_file}` : undefined,
            level: m.status === 'completed' ? 'info' : 'warning',
          }),
        );
        return;
      case 'api_retry':
        this.emit(activity({ kind: 'retry', label: `Retrying API request${m.attempt ? ` (attempt ${m.attempt})` : ''}`, detail: clip(m.error ?? m.message), level: 'warning' }));
        return;
      case 'compact_boundary':
        this.emit(activity({ kind: 'compact', label: 'Conversation compacted', level: 'info' }));
        this.emit({ t: 'notice', level: 'info', text: 'Conversation compacted', ts });
        return;
      default:
        return; // status, thinking_tokens, hook_started, task_updated, …
    }
  }

  private onControlRequest(m: Json) {
    const req = m.request ?? {};
    const requestId: string = m.request_id;
    if (req.subtype !== 'can_use_tool') {
      // Vactory registers no SDK hooks or MCP servers, so it cannot serve other requests.
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: `Vactory does not handle ${req.subtype}` } });
      return;
    }
    const input: Json = req.input && typeof req.input === 'object' ? req.input : {};
    const suggestions: unknown[] = Array.isArray(req.permission_suggestions) ? req.permission_suggestions : [];
    this.pending.set(requestId, { toolName: req.tool_name, input, suggestions });
    const ts = now();
    if (req.tool_name === 'AskUserQuestion' && Array.isArray(input.questions)) {
      const questions: Question[] = input.questions.map((q: Json) => ({
        question: String(q.question ?? ''),
        header: q.header,
        multiSelect: q.multiSelect === true,
        options: Array.isArray(q.options) ? q.options.map((o: Json) => ({ label: String(o.label ?? ''), description: o.description, preview: o.preview })) : [],
      }));
      this.emit({ t: 'question_request', requestId, toolUseId: req.tool_use_id, questions, ts });
      return;
    }
    this.emit({
      t: 'permission_request',
      requestId,
      toolUseId: req.tool_use_id,
      toolName: String(req.display_name ?? req.tool_name ?? 'tool'),
      input,
      description: req.description,
      suggestions,
      blockedPath: req.blocked_path,
      reason: req.decision_reason,
      ts,
    });
  }
}
