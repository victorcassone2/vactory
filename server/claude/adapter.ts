/**
 * The boundary between Factory and Claude Code.
 *
 * Everything above this interface speaks Factory's normalized SessionEvent
 * vocabulary; everything below it knows how a particular communication
 * mechanism (stream-json over stdio today; possibly the Agent SDK or a PTY
 * later) talks to the locally installed Claude Code.
 */
import type { SessionEvent } from '../../shared/session';

/** Permission modes Factory may request. `bypassPermissions` is deliberately absent. */
export const ALLOWED_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const;
export type PermissionMode = (typeof ALLOWED_PERMISSION_MODES)[number];

export interface StartOptions {
  /** Absolute, validated project directory. Claude Code runs with this as its cwd. */
  cwd: string;
  sessionId: string;
  /** true: continue an existing Claude Code session (--resume). false: create it (--session-id). */
  resume: boolean;
  permissionMode?: PermissionMode;
  /** Extra environment for the child (e.g. FACTORY_EVENTS_FILE). */
  env?: Record<string, string>;
}

export type PermissionDecision =
  | { allow: true; suggestionIndex?: number }
  | { allow: false; message?: string };

export interface ClaudeCodeProcess {
  readonly pid: number | undefined;
  sendUserMessage(text: string): void;
  respondPermission(requestId: string, decision: PermissionDecision): void;
  /** answers: question text → selected label(s) or free text. null declines. */
  respondQuestion(requestId: string, answers: Record<string, string | string[]> | null): void;
  interrupt(): void;
  setPermissionMode(mode: PermissionMode): void;
  /** Ends the process gracefully (close stdin), escalating to signals if needed. */
  stop(): Promise<void>;
}

export interface ClaudeCodeAdapter {
  readonly name: string;
  start(options: StartOptions, onEvent: (event: SessionEvent) => void): ClaudeCodeProcess;
}
