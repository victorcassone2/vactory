/**
 * Vactory's normalized view of one Claude Code session.
 *
 * The server translates raw Claude Code stream-json messages into the small
 * `SessionEvent` vocabulary below and reduces them into `SessionState`. The
 * browser receives a snapshot plus the same events and runs the same reducer,
 * so both sides always agree. Status is *derived* from events, never set by hand.
 */
import type { AttachmentMeta } from './attachments';
import { applyVizEvent, needsHuman, type ComponentMap, type VizEvent } from './protocol';
import type { PlanLimit, TokensByModel } from './usage';

export type SessionStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'waiting_permission'
  | 'waiting_input'
  | 'interrupted'
  | 'completed'
  | 'error';

export interface Command {
  name: string;
  description: string;
  argumentHint?: string;
}

export interface SessionInfo {
  model?: string;
  permissionMode?: string;
  cwd?: string;
  claudeCodeVersion?: string;
  apiKeySource?: string;
  tools?: string[];
  mcpServers?: { name: string; status: string }[];
}

export interface QuestionOption {
  label: string;
  description?: string;
  preview?: string;
}
export interface Question {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

/** `unknown`: replayed from history with no result recorded (never assume it was interrupted). */
export type ToolStatus = 'running' | 'success' | 'error' | 'denied' | 'interrupted' | 'unknown';

export type Item =
  | { kind: 'user'; id: string; text: string; ts: string; origin: 'factory' | 'history' | 'cli'; attachments?: AttachmentMeta[] }
  /** endsTurn: whether the reply ended its turn, as the transcript records it (absent when it does not say). */
  | { kind: 'text'; id: string; messageId: string; text: string; streaming: boolean; ts: string; endsTurn?: boolean }
  | {
      kind: 'tool';
      id: string;
      name: string;
      input: unknown;
      ts: string;
      parentToolUseId: string | null;
      status: ToolStatus;
      result?: string;
      resultTruncated?: boolean;
      denial?: string;
      endedAt?: string;
    }
  | {
      kind: 'permission';
      id: string; // control request id
      toolUseId?: string;
      toolName: string;
      input: unknown;
      description?: string;
      suggestions: unknown[];
      blockedPath?: string;
      reason?: string;
      ts: string;
      status: 'pending' | 'allowed' | 'denied' | 'cancelled';
      note?: string;
    }
  | {
      kind: 'question';
      id: string; // control request id
      toolUseId?: string;
      questions: Question[];
      ts: string;
      status: 'pending' | 'answered' | 'declined' | 'cancelled';
      answers?: Record<string, string | string[]>;
    }
  | { kind: 'notice'; id: string; level: 'info' | 'warning' | 'error'; text: string; ts: string };

export interface ActivityEntry {
  id: string;
  ts: string;
  kind: 'hook' | 'task' | 'retry' | 'process' | 'compact';
  label: string;
  detail?: string;
  level: 'info' | 'warning' | 'error';
}

export type ResolveOutcome = 'allowed' | 'denied' | 'answered' | 'declined' | 'cancelled';

export type SessionEvent =
  | { t: 'process'; state: 'starting' | 'live' | 'exited'; pid?: number; code?: number | null; signal?: string | null; expected?: boolean; ts: string }
  | { t: 'commands'; commands: Command[] }
  | { t: 'init'; info: SessionInfo; ts: string }
  | { t: 'cli_state'; state: 'idle' | 'running' | 'requires_action' }
  | { t: 'user'; id: string; text: string; ts: string; origin: 'factory' | 'history' | 'cli'; attachments?: AttachmentMeta[] }
  | { t: 'delta'; messageId: string; index: number; text: string; ts: string }
  | { t: 'thinking'; active: boolean }
  | { t: 'text'; messageId: string; text: string; ts: string; endsTurn?: boolean }
  | { t: 'tool_use'; id: string; name: string; input: unknown; parentToolUseId: string | null; ts: string }
  | { t: 'tool_result'; toolUseId: string; isError: boolean; text: string; truncated: boolean; ts: string }
  | {
      t: 'permission_request';
      requestId: string;
      toolUseId?: string;
      toolName: string;
      input: unknown;
      description?: string;
      suggestions: unknown[];
      blockedPath?: string;
      reason?: string;
      ts: string;
    }
  | { t: 'question_request'; requestId: string; toolUseId?: string; questions: Question[]; ts: string }
  | { t: 'request_resolved'; requestId: string; outcome: ResolveOutcome; note?: string; answers?: Record<string, string | string[]>; ts: string }
  | { t: 'permission_denied'; toolUseId: string; message: string }
  | { t: 'interrupted'; ts: string } // Claude Code confirmed the turn was interrupted
  | { t: 'interrupt_requested'; ts: string }
  /**
   * A turn ended. tokens: what the turn's model calls used, by model (sub-agents and Claude Code's own background
   * calls too), for Vactory's usage figures. limits: the plan limits Claude Code last reported in this process.
   */
  | { t: 'result'; subtype: string; isError: boolean; text?: string; ts: string; contextWindow?: number; tokens?: TokensByModel; limits?: PlanLimit[] }
  /** Everything Claude Code is running in the background right now (its full list, replaced each time). */
  | { t: 'background_tasks'; tasks: BackgroundTask[] }
  /** Token counts Claude Code reported for one model call in the main conversation. */
  | { t: 'usage'; context: number; output: number; ts: string }
  | { t: 'activity'; entry: ActivityEntry }
  | { t: 'notice'; level: 'info' | 'warning' | 'error'; text: string; ts: string }
  | { t: 'viz'; event: VizEvent }
  | { t: 'mode'; mode: string };

export interface SessionState {
  sessionId: string;
  projectId: string;
  title?: string;
  seq: number;
  process: { state: 'none' | 'starting' | 'live' | 'exited'; pid?: number; code?: number | null; signal?: string | null; expected?: boolean };
  /** Claude Code's own turn state, from session_state_changed / init / result. */
  cli: 'idle' | 'running' | 'requires_action';
  lastTurn?: { subtype: string; isError: boolean; interrupted: boolean; ts: string; text?: string };
  /**
   * How big the conversation is, as of the latest model call: everything sent to the model (new and
   * cached) plus its reply. window: the model's context window, once a live turn has reported it.
   */
  tokens?: { context: number; output: number; window?: number };
  /**
   * Commands and agents Claude started in the background. They keep going after a turn ends; when
   * one finishes, Claude Code starts a new turn by itself to report on it.
   */
  background: BackgroundTask[];
  interruptRequested: boolean;
  /** Set when Claude Code reports the current turn was interrupted. */
  turnInterrupted: boolean;
  /** Vactory delivered a message; true until Claude Code starts (or ends) the turn. */
  submitted: boolean;
  /** Claude Code is streaming a thinking block right now. */
  thinking: boolean;
  info: SessionInfo | null;
  commands: Command[];
  items: Item[];
  activity: ActivityEntry[];
  components: ComponentMap;
  appliedEventIds: Record<string, true>;
  /** Files changed through Claude's Edit/Write/NotebookEdit tools in this session (observed tool calls). */
  touchedFiles: Record<string, { tool: string; count: number; lastAt: string }>;
}

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MAX_ACTIVITY = 2000;
let noticeCounter = 0;

export function emptySession(sessionId: string, projectId: string): SessionState {
  return {
    sessionId,
    projectId,
    seq: 0,
    process: { state: 'none' },
    cli: 'idle',
    interruptRequested: false,
    turnInterrupted: false,
    submitted: false,
    thinking: false,
    info: null,
    commands: [],
    items: [],
    activity: [],
    components: {},
    appliedEventIds: {},
    touchedFiles: {},
    background: [],
  };
}

export interface BackgroundTask {
  id: string;
  description: string;
  /** e.g. local_bash (a command) or an agent */
  type?: string;
}

export function editedPath(name: string, input: unknown): string | undefined {
  if (!EDIT_TOOLS.has(name) || !input || typeof input !== 'object') return undefined;
  const i = input as Record<string, unknown>;
  const p = i.file_path ?? i.notebook_path;
  return typeof p === 'string' ? p : undefined;
}

function updateItem<K extends Item['kind']>(
  items: Item[],
  kind: K,
  id: string,
  fn: (it: Extract<Item, { kind: K }>) => Extract<Item, { kind: K }>,
): Item[] {
  const i = items.findIndex((x) => x.kind === kind && x.id === id);
  if (i < 0) return items;
  const next = items.slice();
  next[i] = fn(items[i] as Extract<Item, { kind: K }>);
  return next;
}

/** Close out anything still "in flight" — used when a turn ends or the process exits. */
function settle(items: Item[], interrupted: boolean, ts: string, cancelRequests: boolean): Item[] {
  let changed = false;
  const next = items.map((it) => {
    if (it.kind === 'text' && it.streaming) {
      changed = true;
      return { ...it, streaming: false };
    }
    if (it.kind === 'tool' && it.status === 'running' && interrupted) {
      changed = true;
      return { ...it, status: 'interrupted' as const, endedAt: ts };
    }
    if (cancelRequests && (it.kind === 'permission' || it.kind === 'question') && it.status === 'pending') {
      changed = true;
      return { ...it, status: 'cancelled' as const };
    }
    return it;
  });
  return changed ? next : items;
}

const ends = (e: { endsTurn?: boolean }) => (e.endsTurn === undefined ? {} : { endsTurn: e.endsTurn });

export function reduceSession(s: SessionState, e: SessionEvent): SessionState {
  switch (e.t) {
    case 'process': {
      if (e.state === 'starting') return { ...s, process: { state: 'starting' } };
      if (e.state === 'live') return { ...s, process: { state: 'live', pid: e.pid } };
      const items = settle(s.items, true, e.ts, true);
      const unexpected = !e.expected;
      return {
        ...s,
        cli: 'idle',
        submitted: false,
        thinking: false,
        process: { state: 'exited', pid: s.process.pid, code: e.code ?? null, signal: e.signal ?? null, expected: e.expected },
        background: [], // they end with the Claude Code process
        items: unexpected
          ? [...items, { kind: 'notice', id: `notice-${++noticeCounter}-${e.ts}`, level: 'error', text: `Claude Code exited unexpectedly (${e.signal ? `signal ${e.signal}` : `exit code ${e.code}`}).`, ts: e.ts }]
          : items,
      };
    }
    case 'commands':
      return { ...s, commands: e.commands };
    case 'init':
      return {
        ...s,
        info: { ...s.info, ...e.info },
        // Older CLIs don't emit session_state_changed; a per-turn init means a turn started.
        cli: s.cli === 'idle' ? 'running' : s.cli,
      };
    case 'cli_state': {
      const startingTurn = e.state === 'running' && s.cli === 'idle';
      return {
        ...s,
        cli: e.state,
        submitted: e.state === 'running' ? false : s.submitted,
        ...(startingTurn ? { interruptRequested: false, turnInterrupted: false } : {}),
      };
    }
    case 'user':
      return {
        ...s,
        submitted: s.submitted || e.origin === 'factory',
        title: s.title ?? (e.text || e.attachments?.map((a) => a.name).join(', ') || '').slice(0, 120),
        items: [...s.items, { kind: 'user', id: e.id, text: e.text, ts: e.ts, origin: e.origin, ...(e.attachments?.length ? { attachments: e.attachments } : {}) }],
      };
    case 'thinking':
      return s.thinking === e.active ? s : { ...s, thinking: e.active };
    case 'delta': {
      const id = `${e.messageId}:${e.index}`;
      const i = s.items.findIndex((x) => x.kind === 'text' && x.id === id);
      if (i < 0) {
        return { ...s, items: [...s.items, { kind: 'text', id, messageId: e.messageId, text: e.text, streaming: true, ts: e.ts }] };
      }
      const items = s.items.slice();
      const it = items[i] as Extract<Item, { kind: 'text' }>;
      items[i] = { ...it, text: it.text + e.text };
      return { ...s, items };
    }
    case 'text': {
      const i = s.items.findIndex((x) => x.kind === 'text' && x.messageId === e.messageId && x.streaming);
      if (i >= 0) {
        const items = s.items.slice();
        items[i] = { ...(items[i] as Extract<Item, { kind: 'text' }>), text: e.text, streaming: false, ...ends(e) };
        return { ...s, items };
      }
      const n = s.items.filter((x) => x.kind === 'text' && x.messageId === e.messageId).length;
      return { ...s, items: [...s.items, { kind: 'text', id: `${e.messageId}:f${n}`, messageId: e.messageId, text: e.text, streaming: false, ts: e.ts, ...ends(e) }] };
    }
    case 'tool_use': {
      if (s.items.some((x) => x.kind === 'tool' && x.id === e.id)) {
        return { ...s, items: updateItem(s.items, 'tool', e.id, (t) => ({ ...t, input: e.input })) };
      }
      return {
        ...s,
        items: [...s.items, { kind: 'tool', id: e.id, name: e.name, input: e.input, ts: e.ts, parentToolUseId: e.parentToolUseId, status: 'running' }],
      };
    }
    case 'tool_result': {
      const tool = s.items.find((x) => x.kind === 'tool' && x.id === e.toolUseId) as Extract<Item, { kind: 'tool' }> | undefined;
      if (!tool) return s;
      const items = updateItem(s.items, 'tool', e.toolUseId, (t) => ({
        ...t,
        status: t.status === 'denied' ? 'denied' : e.isError ? 'error' : 'success',
        result: e.text,
        resultTruncated: e.truncated,
        endedAt: e.ts,
      }));
      let touchedFiles = s.touchedFiles;
      const path = editedPath(tool.name, tool.input);
      if (path && !e.isError && tool.status !== 'denied') {
        const prev = touchedFiles[path];
        touchedFiles = { ...touchedFiles, [path]: { tool: tool.name, count: (prev?.count ?? 0) + 1, lastAt: e.ts } };
      }
      return { ...s, items, touchedFiles };
    }
    case 'permission_request':
      return {
        ...s,
        items: [
          ...s.items,
          {
            kind: 'permission',
            id: e.requestId,
            toolUseId: e.toolUseId,
            toolName: e.toolName,
            input: e.input,
            description: e.description,
            suggestions: e.suggestions,
            blockedPath: e.blockedPath,
            reason: e.reason,
            ts: e.ts,
            status: 'pending',
          },
        ],
      };
    case 'question_request':
      return {
        ...s,
        items: [...s.items, { kind: 'question', id: e.requestId, toolUseId: e.toolUseId, questions: e.questions, ts: e.ts, status: 'pending' }],
      };
    case 'request_resolved': {
      // A tool call the person denied is "denied", not "failed" (Claude Code reports it as an error result).
      const denied = e.outcome === 'denied' ? (s.items.find((x) => x.kind === 'permission' && x.id === e.requestId) as Extract<Item, { kind: 'permission' }> | undefined) : undefined;
      let items = s.items;
      if (denied?.toolUseId) items = updateItem(items, 'tool', denied.toolUseId, (t) => ({ ...t, status: 'denied', denial: e.note ? `Denied by you: ${e.note}` : 'Denied by you' }));
      items = updateItem(items, 'permission', e.requestId, (p) =>
        p.status === 'pending'
          ? { ...p, status: e.outcome === 'allowed' ? 'allowed' : e.outcome === 'denied' ? 'denied' : 'cancelled', note: e.note }
          : p,
      );
      items = updateItem(items, 'question', e.requestId, (q) =>
        q.status === 'pending'
          ? { ...q, status: e.outcome === 'answered' ? 'answered' : e.outcome === 'declined' ? 'declined' : 'cancelled', answers: e.answers }
          : q,
      );
      return { ...s, items };
    }
    case 'permission_denied':
      return { ...s, items: updateItem(s.items, 'tool', e.toolUseId, (t) => ({ ...t, status: 'denied', denial: e.message })) };
    case 'interrupted':
      return {
        ...s,
        turnInterrupted: true,
        items: [...s.items, { kind: 'notice', id: `notice-${++noticeCounter}-${e.ts}`, level: 'info', text: 'Interrupted', ts: e.ts }],
      };
    case 'interrupt_requested':
      return { ...s, interruptRequested: true };
    case 'result': {
      const interrupted = s.turnInterrupted || (s.interruptRequested && e.isError);
      return {
        ...s,
        cli: 'idle',
        submitted: false,
        thinking: false,
        interruptRequested: false,
        lastTurn: { subtype: e.subtype, isError: e.isError && !interrupted, interrupted, ts: e.ts, text: e.text },
        items: settle(s.items, interrupted, e.ts, false),
        ...(e.contextWindow && s.tokens ? { tokens: { ...s.tokens, window: e.contextWindow } } : {}),
      };
    }
    case 'background_tasks':
      return { ...s, background: e.tasks };
    case 'usage':
      return { ...s, tokens: { ...s.tokens, context: e.context, output: e.output } };
    case 'activity': {
      const activity = s.activity.length >= MAX_ACTIVITY ? s.activity.slice(-MAX_ACTIVITY + 1) : s.activity.slice();
      activity.push(e.entry);
      return { ...s, activity };
    }
    case 'notice':
      return { ...s, items: [...s.items, { kind: 'notice', id: `notice-${++noticeCounter}-${e.ts}`, level: e.level, text: e.text, ts: e.ts }] };
    case 'viz': {
      if (s.appliedEventIds[e.event.eventId]) return s;
      return {
        ...s,
        components: applyVizEvent(s.components, e.event),
        appliedEventIds: { ...s.appliedEventIds, [e.event.eventId]: true },
      };
    }
    case 'mode':
      return { ...s, info: { ...s.info, permissionMode: e.mode } };
  }
}

export function pendingRequests(s: SessionState) {
  return s.items.filter(
    (x): x is Extract<Item, { kind: 'permission' | 'question' }> =>
      (x.kind === 'permission' || x.kind === 'question') && x.status === 'pending',
  );
}

/** The single, user-facing execution state. Abnormalities are tracked separately (as components). */
export function deriveStatus(s: SessionState): SessionStatus {
  const pending = pendingRequests(s);
  if (pending.some((p) => p.kind === 'question')) return 'waiting_input';
  if (pending.some((p) => p.kind === 'permission')) return 'waiting_permission';
  if (s.process.state === 'starting') return 'starting';
  if (s.process.state === 'exited' && !s.process.expected) return 'error';
  if (s.cli !== 'idle' || s.submitted) return 'running';
  if (s.lastTurn) return s.lastTurn.interrupted ? 'interrupted' : s.lastTurn.isError ? 'error' : 'completed';
  return 'idle';
}

/**
 * What, if anything, needs the person: an abnormality that requires them (red)
 * outranks a pending decision or permission request (amber).
 */
export type Attention = 'abnormality' | 'decision' | null;
export function attentionOfComponents(components: ComponentMap): Attention {
  const comps = Object.values(components).filter(needsHuman);
  if (comps.some((c) => c.type === 'abnormality')) return 'abnormality';
  if (comps.some((c) => c.type === 'decision')) return 'decision';
  return null;
}
export function attentionOf(s: SessionState): Attention {
  const fromComponents = attentionOfComponents(s.components);
  if (fromComponents === 'abnormality') return 'abnormality';
  return pendingRequests(s).length > 0 ? 'decision' : fromComponents;
}

/** Claude is busy with a turn: working, starting, or waiting for the person's answer. */
export function isWorking(status: SessionStatus): boolean {
  return status === 'running' || status === 'starting' || status === 'waiting_permission' || status === 'waiting_input';
}

export function isLive(s: SessionState): boolean {
  return s.process.state === 'starting' || s.process.state === 'live';
}
