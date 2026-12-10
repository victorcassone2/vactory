/**
 * The boundary between Vactory and Claude Code.
 *
 * Everything above this interface speaks Vactory's normalized SessionEvent
 * vocabulary; everything below it knows how a particular communication
 * mechanism (stream-json over stdio today; possibly the Agent SDK or a PTY
 * later) talks to the locally installed Claude Code.
 */
import type { Attachment } from '../../shared/attachments';
import type { SessionEvent } from '../../shared/session';

/** Permission modes Vactory may request. `bypassPermissions` is deliberately absent. */
export const ALLOWED_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const;
export type PermissionMode = (typeof ALLOWED_PERMISSION_MODES)[number];

/** Models Vactory may ask for, by Claude Code's aliases for the latest of each (--model; verified with 2.1.333). */
export const MODEL_ALIASES = ['fable', 'opus', 'sonnet', 'haiku'] as const;
export type ModelAlias = (typeof MODEL_ALIASES)[number];

/** Effort levels Claude Code takes (--effort). It ignores any other value with only a warning, so Vactory passes no other. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** Worktree names Vactory asks Claude Code for: they become a folder and part of a branch name. */
export const WORKTREE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface StartOptions {
  /** Absolute, validated project directory. Claude Code runs with this as its cwd. */
  cwd: string;
  sessionId: string;
  /** true: continue an existing Claude Code session (--resume). false: create it (--session-id). */
  resume: boolean;
  permissionMode?: PermissionMode;
  /** Absent: Claude Code's own settings decide, as in a terminal. */
  model?: ModelAlias;
  effort?: Effort;
  /** Extra environment for the child (e.g. FACTORY_EVENTS_FILE). */
  env?: Record<string, string>;
  /** Do not save a transcript (used for short configuration reads). */
  ephemeral?: boolean;
  /**
   * Claude Code creates (or reopens) the worktree `.claude/worktrees/<name>` and works there. Passed
   * only when creating a session: a resumed session returns to its worktree by itself.
   */
  worktree?: string;
  /**
   * Start as a copy of this session, with its conversation: Claude Code reads its transcript and
   * writes to the new session only (verified with 2.1.333, also while the original is in a turn).
   */
  forkFrom?: string;
  /** Start without MCP servers: the turn has no tool that reaches Linear or another service, whatever the person's permission rules allow (T1). */
  noMcp?: boolean;
  /** Absolute folders passed with --add-dir: in a worktree, the links to the project folder's skills it lacks (skill-tiers §6.2). */
  addDirs?: string[];
}

/** Read-only control requests that report Claude Code's effective configuration. */
export const CONFIG_QUERIES = ['get_settings', 'list_permission_rules', 'get_hooks_listing', 'mcp_status'] as const;
export type ConfigQuery = (typeof CONFIG_QUERIES)[number];

export type PermissionDecision =
  | { allow: true; suggestionIndex?: number }
  | { allow: false; message?: string };

export interface ClaudeCodeProcess {
  readonly pid: number | undefined;
  /** When Claude Code last wrote any of its work (the model's output, a tool's result, a turn's end), in ms. */
  readonly outputAt?: number;
  /** Attachments go as content blocks; without them the message stays a plain string (slash commands rely on that). */
  sendUserMessage(text: string, attachments?: Attachment[]): void;
  respondPermission(requestId: string, decision: PermissionDecision): void;
  /** answers: question text → selected label(s) or free text. null declines. */
  respondQuestion(requestId: string, answers: Record<string, string | string[]> | null): void;
  interrupt(): void;
  setPermissionMode(mode: PermissionMode): void;
  /** Asks the running Claude Code for read-only configuration information. */
  query(subtype: ConfigQuery, timeoutMs?: number): Promise<unknown>;
  /** Ends the process gracefully (close stdin), escalating to signals if needed. */
  stop(): Promise<void>;
}

export interface ClaudeCodeAdapter {
  readonly name: string;
  start(options: StartOptions, onEvent: (event: SessionEvent) => void): ClaudeCodeProcess;
}
