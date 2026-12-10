import type { Attention, SessionEvent, SessionState, SessionStatus } from './session';

export type ServerMessage =
  | { type: 'snapshot'; sessionId: string; state: SessionState }
  | { type: 'event'; sessionId: string; seq: number; event: SessionEvent }
  | { type: 'status'; projectId: string; sessionId: string; status: SessionStatus; attention: Attention; live: boolean; title?: string; turnEndedAt?: string; background?: number }
  /** The drafts of new tickets changed: read them again. */
  | { type: 'drafts' }
  | { type: 'error'; sessionId?: string; message: string };

export type ClientMessage =
  | { type: 'subscribe'; projectId: string; sessionId: string }
  | { type: 'unsubscribe'; sessionId: string };

/**
 * Why Vactory started a session, from what it recorded then (never inferred from the session's
 * content): work on code, refining a ticket, a check in Review, work on the production system
 * (Improve), or no record (other: New session in the project's folder, a terminal, older sessions).
 */
export type SessionKind = 'work' | 'refine' | 'check' | 'improve' | 'other';
export const SESSION_KINDS: readonly SessionKind[] = ['work', 'refine', 'check', 'improve', 'other'];

/**
 * The screen a session was started on, from what Vactory recorded then: the tabs of Work › Sessions.
 * Sessions started anywhere else (New session, a terminal, Production system) have none.
 */
export type SessionOrigin = 'tickets' | 'review' | 'prs' | 'monitor' | 'improve';
export const SESSION_ORIGINS: readonly SessionOrigin[] = ['tickets', 'review', 'prs', 'monitor', 'improve'];

export interface SessionKindInfo {
  kind: SessionKind;
  startedIn?: SessionOrigin;
  /** What the kind is about, for the row: a ticket identifier, a skill, a work item. */
  about?: { identifier?: string; /** The ticket's title when the session started from it. */ ticketTitle?: string; skill?: string; workItemId?: string; /** A PR session's pull request number. */ pr?: number };
}

export interface SessionListItem extends SessionKindInfo {
  sessionId: string;
  /** The person's own name for it; else "ENG-42 · the ticket's title" for a session started from a ticket; else Claude Code's title or the first prompt. */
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
  /** The session worked there and the worktree is gone: it can be read, not continued. */
  removed?: boolean;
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
    /** Why Vactory started the session: Start Review is for Work and Other sessions; a check opens its work's Review. */
    kind: SessionKind;
    /** The branch Start Review would review: the worktree's, or for the project's folder the one the session last worked on. */
    branch?: string;
    /** The ref changes are measured against, e.g. "origin/staging". */
    baseRef?: string;
    aheadOfBase?: number;
    onBase: boolean;
    /** Why there is nothing to review yet, or null when there is. */
    blocked: string | null;
  };
}
