/**
 * The draft of a new ticket: what is in the form, until the ticket is created or the draft discarded.
 * The form writes it, and so does a session, whose reply has the draft in blocks (at the end).
 */
import type { TicketDraft, TicketSource, TicketTeam } from './tickets';

type Text = { title: string; description: string; byClaude?: boolean };

export interface NewTicketDraft extends Text {
  /** Becomes the ticket's id in Linear, so one draft is at most one ticket (T2). */
  id: string;
  projectId: string;
  source?: TicketSource;
  /** In a session: the text of the message it is about. */
  quote?: string;
  /** What it comes from, in words: "Session: Export job review". */
  from?: string;
  /** What the person wants the ticket to be about. */
  prompt: string;
  /** A team's key; '' until there is one to start from. */
  team: string;
  /** A project's id; '' for none. */
  project: string;
  assignToMe: boolean;
  /** The names of the attached files. The files themselves are only in the page: a browser keeps no large files with a draft. */
  files?: string[];
  /** Whether the attached files go into the ticket too, not only to Claude. Absent: yes. */
  filesInTicket?: boolean;
  /** When it was last changed. */
  updatedAt?: string;
  /** Another team Claude thinks fits better. Shown if it takes new tickets (suggestedTeam); only the person switches (T3). */
  suggested?: { key: string; name: string; reason: string };
  /** The text that Claude's last draft replaced, or the draft it replaced when that was undone: never lost (T5). */
  other?: Text;
  /** Claude's answer, when it was not in the expected form. */
  raw?: string;
  /** What was last sent to be created, if that failed: the ticket may exist with this text. */
  tried?: Sent;
}

/** What a ticket is made of, as far as the person can change it between two tries. `files`: the ids of the ones it gets. */
export interface Sent {
  title: string;
  description: string;
  team: string;
  files: string;
}

/** One draft per project and thing it is about, so opening the form from somewhere else never replaces another draft. */
export function draftKey(projectId: string, source?: TicketSource, quote?: string): string {
  if (!source) return `${projectId}/new`;
  if (source.kind === 'session') return `${projectId}/session/${source.sessionId}/${source.reply ? `reply/${source.reply}` : (quote ?? '').trim().slice(0, 200)}`;
  if (source.kind === 'finding') return `${projectId}/finding/${source.workItemId}/${source.findingId}`;
  if (source.kind === 'comments') return `${projectId}/comments/${source.workItemId}/${[...source.commentIds].sort().join(',')}`;
  if (source.kind === 'monitor') return `${projectId}/monitor/${source.source}/${source.ref}`;
  return `${projectId}/observation/${source.observationId}`;
}

/** Nothing the person wrote or Claude drafted: not worth keeping. */
export const isBlank = (d: NewTicketDraft) => !d.files?.length && ![d.prompt, d.title, d.description, d.other?.title, d.other?.description].some((x) => x?.trim());

const textOf = ({ title, description, byClaude }: Text): Text => ({ title, description, ...(byClaude ? { byClaude } : {}) });

/** Claude's draft goes into the form; what was there when it arrived can be brought back (T5). The team stays (T3). */
export function withGenerated(d: NewTicketDraft, r: TicketDraft): NewTicketDraft {
  const { raw: _raw, suggested: _suggested, other: _other, ...kept } = d;
  if ('raw' in r) return { ...d, raw: r.raw };
  return {
    ...kept,
    title: r.title,
    description: r.description,
    byClaude: true,
    ...(d.title.trim() || d.description.trim() ? { other: textOf(d) } : {}),
    // The person may have switched to that team while Claude was drafting.
    ...(r.team && r.team.key !== d.team ? { suggested: r.team } : {}),
  };
}

/** Undo, and undo the undo: the two texts change places. */
export function swapText(d: NewTicketDraft): NewTicketDraft {
  if (!d.other) return d;
  const { byClaude: _byClaude, ...rest } = d;
  return { ...rest, ...d.other, other: textOf(d) };
}

/** A project belongs to its team, so changing the team leaves it. */
export function withTeam(d: NewTicketDraft, team: string): NewTicketDraft {
  if (team === d.team) return d;
  const { suggested, ...rest } = d;
  return { ...rest, team, project: '', ...(suggested && suggested.key !== team ? { suggested } : {}) };
}

/** The team to suggest: one that takes new tickets (`teams`), and that the form is not on already (T3). */
export const suggestedTeam = (d: NewTicketDraft, teams: TicketTeam[] = []) => teams.find((t) => t.key === d.suggested?.key && t.key !== d.team);

/** Whether a ticket that an earlier try had already made lacks what the person changed since. */
export const changedSinceTried = (tried: Sent | undefined, now: Sent) => !!tried && (Object.keys(now) as (keyof Sent)[]).some((k) => tried[k] !== now[k]);

/** What to call a draft in a list: its title, else what the person asked for or wrote, else what it is about. */
export const draftName = (d: NewTicketDraft) =>
  [d.title, d.prompt, d.description, d.quote, d.from, d.files?.[0]].map((x) => x?.trim().split('\n')[0].replace(/^[#>*\s-]+/, '')).find(Boolean)?.slice(0, 200) ?? 'Untitled';

// ---------------------------------------------------------------- a draft in Claude's reply

/** A draft as Claude writes it: the blocks ticket-title, ticket-body and perhaps ticket-team. */
export interface ReplyDraft {
  title: string;
  description: string;
  team?: { key: string; reason: string };
}

const TICKET_BLOCK = /^(`{3,})ticket-(title|team|body)\s*$/;
const FENCE = /^ {0,3}(`{3,})[^`]*$/;
const CLOSING = /^ {0,3}(`{3,})\s*$/;

/** The line that closes the code block opened at `at`; -1 when nothing does. */
function closing(lines: string[], at: number, ticks: number): number {
  return lines.findIndex((l, i) => i > at && (CLOSING.exec(l)?.[1].length ?? 0) >= ticks);
}

/**
 * A description has code blocks of its own. With four backticks around it they cannot be confused; with
 * three, it goes on to the last line that can close it, so none of it is lost.
 */
function closingBody(lines: string[], at: number, ticks: number): number {
  if (ticks > 3) return closing(lines, at, ticks);
  const next = lines.findIndex((l, i) => i > at && TICKET_BLOCK.test(l));
  return lines.slice(0, next < 0 ? lines.length : next).findLastIndex((l, i) => i > at && CLOSING.test(l));
}

/** The draft whose title block is at `at`, and the line after it. null when it is not complete. */
function draftAt(lines: string[], at: number): { draft: ReplyDraft; end: number } | null {
  const found: { title?: string; team?: string; body?: string } = {};
  let end = at;
  for (let i = at; i < lines.length; i++) {
    const [, ticks, name] = (TICKET_BLOCK.exec(lines[i]) ?? []) as [string?, string?, ('title' | 'team' | 'body')?];
    if (!ticks || !name) {
      if (lines[i].trim()) break;
      continue;
    }
    if (found[name] !== undefined) break; // the next ticket's
    const close = (name === 'body' ? closingBody : closing)(lines, i, ticks.length);
    if (close < 0) break;
    found[name] = lines.slice(i + 1, close).join('\n').trim();
    end = close + 1;
    i = close;
  }
  const title = found.title?.split('\n')[0].trim().slice(0, 250);
  if (!title || !found.body) return null;
  const [, key, reason = ''] = /^([A-Za-z][A-Za-z0-9]*)\s*(?:[:–—-]\s*)?([\s\S]*)$/.exec(found.team ?? '') ?? [];
  return { draft: { title, description: found.body, ...(key ? { team: { key: key.toUpperCase(), reason: reason.replace(/\s+/g, ' ').trim().slice(0, 300) } } : {}) }, end };
}

/** A reply as its text and the ticket drafts in it, in order. Blocks inside another code block are an example, not a draft. */
export function splitReply(text: string): (string | ReplyDraft)[] {
  if (!text.includes('```ticket-title')) return [text];
  const lines = text.split('\n');
  const out: (string | ReplyDraft)[] = [];
  let from = 0;
  const prose = (to: number) => {
    const t = lines.slice(from, to).join('\n');
    if (t.trim()) out.push(t);
  };
  for (let i = 0; i < lines.length; i++) {
    const d = TICKET_BLOCK.exec(lines[i])?.[2] === 'title' ? draftAt(lines, i) : null;
    if (d) {
      prose(i);
      out.push(d.draft);
      from = d.end;
      i = d.end - 1;
      continue;
    }
    const fence = FENCE.exec(lines[i]);
    if (fence) i = Math.max(i, closing(lines, i, fence[1].length));
  }
  prose(lines.length);
  return out;
}

export const draftsIn = (text: string) => splitReply(text).filter((x) => typeof x !== 'string');

/** Which draft of which reply: the same live and when the conversation is read again, so a draft is recognized without storing it twice. */
export function replyRef(messageId: string, d: ReplyDraft): string {
  let h = 0;
  for (const c of `${d.title}\n${d.description}`) h = (Math.imul(31, h) + c.codePointAt(0)!) | 0;
  return `${messageId}.${(h >>> 0).toString(36)}`;
}

/** The form for a draft in a session's reply. The team is the form's to start on (T3). */
export function fromReply(at: { id: string; projectId: string; sessionId: string; messageId: string; from: string }, d: ReplyDraft): { key: string; draft: NewTicketDraft } {
  const source: TicketSource = { kind: 'session', sessionId: at.sessionId, reply: replyRef(at.messageId, d) };
  return {
    key: draftKey(at.projectId, source),
    draft: {
      id: at.id,
      projectId: at.projectId,
      source,
      from: at.from,
      prompt: '',
      title: d.title,
      description: d.description,
      byClaude: true,
      team: '',
      project: '',
      assignToMe: true,
      updatedAt: new Date().toISOString(),
      ...(d.team ? { suggested: { ...d.team, name: d.team.key } } : {}),
    },
  };
}
