/**
 * Tickets: the first phase of the work. A ticket comes from the person's ticket system (Linear for
 * now), is honed there, manually or with a skill, and then starts a Claude Code session.
 * Vactory keeps no copy of tickets; it keeps only which sessions were started from which ticket.
 */

export interface TicketState {
  name: string;
  /** Linear's workflow category: triage, backlog, unstarted, started, completed, canceled. */
  type: string;
  color: string;
}

export interface TicketTeam {
  /** "ENG": what the team's identifiers start with. */
  key: string;
  name: string;
}

export interface TicketSummary {
  /** Linear's id; identifiers can change when an issue moves to another team. */
  id: string;
  identifier: string;
  title: string;
  url: string;
  state: TicketState;
  priority: number;
  priorityLabel: string;
  assignee: { id: string; name: string } | null;
  team: TicketTeam;
  project: { name: string } | null;
  labels: { name: string; color: string }[];
  updatedAt: string;
}

export interface TicketDetail extends TicketSummary {
  /** Markdown, as Linear stores it. */
  description: string;
  /** The git branch name Linear suggests (e.g. "victor/eng-123-fix-rounding"); its identifier links a pull request to the ticket. */
  branchName?: string;
  createdAt: string;
  creator: string | null;
  estimate: number | null;
  dueDate: string | null;
  cycle: { number: number; name: string | null } | null;
  parent: { identifier: string; title: string } | null;
  children: { identifier: string; title: string; state: TicketState }[];
  comments: { id: string; body: string; author: string | null; createdAt: string }[];
}

export type TicketScope = 'mine' | 'unassigned';

export interface TicketList {
  tickets: TicketSummary[];
  /** More match than were returned (the most recently updated come first). */
  more: boolean;
}

/**
 * connected: the saved key works; rejected: Linear refuses it (revoked or expired);
 * unreachable: Linear could not be asked; disconnected: no key saved.
 */
export interface LinearConnection {
  status: 'disconnected' | 'connected' | 'rejected' | 'unreachable';
  viewer?: { id: string; name: string; email: string };
  organization?: { name: string; urlKey: string };
  error?: string;
}

/**
 * Why a session was started from a ticket. Each purpose is a phase of the work: refining the
 * ticket, then building it. Later phases add purposes here.
 */
export type TicketSessionPurpose = 'refine' | 'work';

export interface TicketSessionLink {
  sessionId: string;
  ticketId: string;
  identifier: string;
  purpose: TicketSessionPurpose;
  /** The skill the session started with, if any. */
  skill?: string;
  createdAt: string;
}

/** A skill or command the person can start with /name. */
export interface TicketSkill {
  name: string;
  description: string;
  scopeLabel: string;
}

/** Files uploaded to Linear. Reading them needs the API key, so Vactory fetches them for the page. */
export const LINEAR_UPLOAD_PREFIX = 'https://uploads.linear.app/';

const IMAGE_MD = /!\[([^\]]*)\]\((https:\/\/uploads\.linear\.app\/[^\s)]+)(?:\s+"[^"]*")?\)/g;

/** Images embedded in a description, in order, each once. */
export function descriptionImages(markdown: string): { alt: string; url: string }[] {
  const seen = new Set<string>();
  const out: { alt: string; url: string }[] = [];
  for (const m of markdown.matchAll(IMAGE_MD)) {
    if (seen.has(m[2])) continue;
    seen.add(m[2]);
    out.push({ alt: m[1], url: m[2] });
  }
  return out;
}

/** "ENG-123": an identifier rather than words to search for. */
export const IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,7}$/;
