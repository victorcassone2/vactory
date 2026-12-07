/**
 * Tickets: the first phase of the work. A ticket comes from the person's ticket system (Linear for
 * now), is honed there, manually or with a skill, and then starts a Claude Code session.
 * Vactory keeps no copy of tickets; it keeps only which sessions were started from which ticket.
 */

export interface TicketState {
  id: string;
  name: string;
  /** Linear's workflow category: triage, backlog, unstarted, started, completed, canceled, duplicate. */
  type: string;
  color: string;
}

/** Categories of tickets nobody works on any more; every other ticket is open. */
export const FINISHED_TYPES = ['completed', 'canceled', 'duplicate'];

export interface TicketTeam {
  /** "ENG": what the team's identifiers start with. */
  key: string;
  name: string;
  /** What the team says it does, if it says. */
  description?: string;
  /** It keeps its tickets but takes no new ones. */
  retired?: true;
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
  createdAt: string;
  /** Who created it, by id; null when nobody did (an integration). */
  creatorId: string | null;
}

export interface TicketDetail extends TicketSummary {
  /** Markdown, as Linear stores it. */
  description: string;
  /** The git branch name Linear suggests (e.g. "victor/eng-123-fix-rounding"); its identifier links a pull request to the ticket. */
  branchName?: string;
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
  /** Most recently updated first. */
  tickets: TicketSummary[];
  /** More match than were returned. Tickets to do or in progress are then asked for on their own, so others never crowd them out. */
  more: boolean;
  /** Even of the tickets to do or in progress there are more than were returned. */
  moreToDo?: boolean;
}

/** The statuses of work that needs doing, in the order the list shows them. Teams name them alike; each has its own status. */
const TO_DO: { key: string; names: string[] }[] = [
  { key: 'todo', names: ['Todo', 'To Do'] },
  { key: 'in progress', names: ['In Progress'] },
];
export const TO_DO_NAMES = TO_DO.flatMap((g) => g.names);
/** The other open statuses, work not started before work nearly finished. */
const REST_ORDER = ['unstarted', 'triage', 'backlog', 'started'];

export interface TicketGroup {
  key: string;
  name: string;
  color: string;
  tickets: TicketSummary[];
}

/** How long a ticket the person created is listed as new. */
const NEW_FOR = 7 * 24 * 3600_000;
const NOT_STARTED = ['triage', 'backlog', 'unstarted'];

/**
 * The list by status: what needs doing (Todo, then In Progress), and the rest, each group keeping the
 * list's order. A team's new tickets often start in Triage or Backlog, which are in the rest: ones `me`
 * created this week come first of all, as New, until work on them starts or they are in Todo.
 */
export function groupTickets(tickets: TicketSummary[], me?: string, now = Date.now()): { first: TicketGroup[]; rest: TicketGroup[] } {
  const groups = new Map<string, TicketGroup & { type: string }>();
  const fresh: TicketSummary[] = [];
  for (const t of tickets) {
    const name = t.state.name.trim();
    const toDo = TO_DO.find((g) => g.names.some((n) => n.toLowerCase() === name.toLowerCase()))?.key;
    if (!toDo && me && t.creatorId === me && NOT_STARTED.includes(t.state.type) && now - Date.parse(t.createdAt) < NEW_FOR) {
      fresh.push(t);
      continue;
    }
    const key = toDo ?? name.toLowerCase();
    const g = groups.get(key) ?? { key, name, color: t.state.color, type: t.state.type, tickets: [] };
    g.tickets.push(t);
    groups.set(key, g);
  }
  const rank = (type: string) => (REST_ORDER.includes(type) ? REST_ORDER.indexOf(type) : REST_ORDER.length);
  const plain = ({ key, name, color, tickets: list }: TicketGroup): TicketGroup => ({ key, name, color, tickets: list });
  return {
    first: [...(fresh.length ? [{ key: 'new', name: 'New', color: 'var(--blue)', tickets: fresh }] : []), ...TO_DO.flatMap((g) => groups.get(g.key) ?? []).map(plain)],
    rest: [...groups.values()].filter((g) => !TO_DO.some((x) => x.key === g.key)).sort((a, b) => rank(a.type) - rank(b.type) || a.name.localeCompare(b.name)).map(plain),
  };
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
  /** The ticket's title then; absent on sessions started before it was recorded. */
  title?: string;
  purpose: TicketSessionPurpose;
  /** The skill the session started with, if any. */
  skill?: string;
  createdAt: string;
}

/** The skill that says how to write a ticket. Vactory's Generate runs it, and the person can in any session. */
export const CREATE_SKILL = 'create-ticket';

/** What a new ticket is about, when it does not start from nothing. */
export type TicketSource =
  /** `reply`: Claude wrote the draft in this reply of the session (replyRef in newTicketDraft.ts). */
  | { kind: 'session'; sessionId: string; reply?: string }
  | { kind: 'finding'; workItemId: string; findingId: string }
  | { kind: 'comments'; workItemId: string; commentIds: string[] }
  | { kind: 'observation'; observationId: string };

/** A ticket created in Vactory from something in this project. The ticket itself is in Linear. */
export interface CreatedTicket {
  ticketId: string;
  identifier: string;
  source: TicketSource;
  createdAt: string;
}

/** What the New ticket form needs to know before it can be filled in. */
export interface NewTicketOptions {
  /** The teams that take new tickets. */
  teams: TicketTeam[];
  /** The key of the team most of the person's own tickets are in, when asked for. */
  usual?: string;
  /** Whether the create-ticket skill can run in this project. */
  canGenerate: boolean;
}

/** Claude's draft. `raw`: it did not answer in the expected form. `team`: one it thinks fits better than the form's, for the person to decide. */
export type TicketDraft = { title: string; description: string; team?: { key: string; name: string; reason: string } } | { raw: string };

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
