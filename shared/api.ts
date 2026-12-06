import type { Attention, SessionEvent, SessionState, SessionStatus } from './session';

export type ServerMessage =
  | { type: 'snapshot'; sessionId: string; state: SessionState }
  | { type: 'event'; sessionId: string; seq: number; event: SessionEvent }
  | { type: 'status'; projectId: string; sessionId: string; status: SessionStatus; attention: Attention; live: boolean; title?: string; turnEndedAt?: string; background?: number }
  | { type: 'error'; sessionId?: string; message: string };

export type ClientMessage =
  | { type: 'subscribe'; projectId: string; sessionId: string }
  | { type: 'unsubscribe'; sessionId: string };

export interface SessionListItem {
  sessionId: string;
  title: string;
  lastModified: number;
  status: SessionStatus;
  attention: Attention;
  live: boolean;
  gitBranch?: string;
  /** Set when the session works in a worktree rather than the project's own folder. */
  checkout?: { name: string; branch?: string };
}

export interface ChangedFile {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted' | 'other';
  staged: boolean;
  from?: string;
}

/** The folder a session works in: the project's own (main checkout), or a worktree. */
export interface CheckoutInfo {
  kind: 'main' | 'worktree';
  path: string;
  /** The worktree's folder name. */
  name?: string;
  /** false: a worktree Claude Code has not created yet (before the first message), or one that was removed. */
  exists: boolean;
}

/** GET /projects/:id/git[?session=…]: the working tree of a session's checkout, or of the project. */
export interface CheckoutStatus {
  isRepo: boolean;
  branch?: string;
  files: ChangedFile[];
  checkout: CheckoutInfo;
  /** Only without a session: whether new sessions can work in a worktree, and the branch they start from. */
  worktrees?: { available: boolean; reason?: string; base?: string };
  /** Only with a session: what Start Review needs to know (observed from git). */
  review?: {
    /** The ref changes are measured against, e.g. "origin/staging". */
    baseRef?: string;
    aheadOfBase?: number;
    onBase: boolean;
    /** Why there is nothing to review yet, or null when there is. */
    blocked: string | null;
  };
}
