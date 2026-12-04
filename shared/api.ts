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
}
