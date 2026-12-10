/**
 * Linear, for the Tickets phase: the person's tickets, read and updated with their personal API key.
 *
 * The key is kept in the macOS keychain (SecretStore) and in this process's memory. It is sent
 * only to api.linear.app and uploads.linear.app, and never to the browser.
 */
import type { ImageType } from '../shared/attachments';
import {
  FINISHED_TYPES,
  IDENTIFIER_RE,
  LINEAR_UPLOAD_PREFIX,
  TO_DO_NAMES,
  type LinearConnection,
  type TicketComment,
  type TicketCommentAuthor,
  type TicketDetail,
  type TicketList,
  type TicketScope,
  type TicketState,
  type TicketSummary,
  type TicketTeam,
} from '../shared/tickets';
import { sniffImage } from './attachments';
import { badRequest, conflict, forbidden, HttpError, notFound } from './errors';
import type { SecretStore } from './secrets';

const API = 'https://api.linear.app/graphql';
const PAGE = 50;
/** The most Linear returns at once. */
const MAX_TEAMS = 250;
const MAX_PROJECTS = 250;
const CONNECTION_TTL = 5 * 60_000;
const STATES_TTL = 5 * 60_000;
/** Linear's board order: by category, then each status's own position. */
const TYPE_ORDER = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled', 'duplicate'];
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Personal API keys are lin_api_ followed by letters and digits. */
export const LINEAR_KEY_RE = /^[A-Za-z0-9_-]{20,256}$/;

const STATE = 'state { id name type color }';
const SUMMARY = `id identifier title url priority priorityLabel updatedAt createdAt creator { id } ${STATE} assignee { id name } team { key name } project { name } labels(first: 20) { nodes { name color } }`;
/** Linear returns the newest first with `first`, so the ones a long discussion leaves out are its oldest. */
const COMMENTS = 'comments(first: 250) { nodes { id body createdAt editedAt url quotedText resolvedAt parent { id } user { id name } externalUser { name displayName } botActor { name subType } } pageInfo { hasNextPage } }';
const DETAIL = `${SUMMARY} description branchName creator { name } estimate dueDate cycle { number name } parent { identifier title } children(first: 50) { nodes { identifier title ${STATE} } } ${COMMENTS}`;

/** Every request Vactory makes to Linear. Exported so a test can check them against Linear's schema. */
export const DOCUMENTS = {
  viewer: 'query VactoryViewer { viewer { id name email } organization { name urlKey } }',
  teams: 'query VactoryTeams($first: Int) { teams(first: $first) { nodes { id key name description retiredAt } } }',
  projects: 'query VactoryProjects($team: String!, $first: Int) { teams(filter: { key: { eq: $team } }, first: 1) { nodes { projects(first: $first, filter: { status: { type: { nin: ["completed", "canceled"] } } }) { nodes { id name } } } } }',
  states: 'query VactoryStates($team: String!) { teams(filter: { key: { eq: $team } }, first: 1) { nodes { states(first: 100) { nodes { id name type color position } } } } }',
  issues: `query VactoryTickets($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${SUMMARY} } pageInfo { hasNextPage } } }`,
  issue: `query VactoryTicket($id: String!) { issue(id: $id) { ${DETAIL} } }`,
  update: `mutation VactoryUpdateTicket($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${DETAIL} } } }`,
  create: `mutation VactoryCreateTicket($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${DETAIL} } } }`,
  comment: 'mutation VactoryComment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }',
  attachLink: 'mutation VactoryAttachLink($input: AttachmentCreateInput!) { attachmentCreate(input: $input) { success } }',
  upload: 'mutation VactoryUpload($contentType: String!, $filename: String!, $size: Int!) { fileUpload(contentType: $contentType, filename: $filename, size: $size) { success uploadFile { uploadUrl assetUrl headers { key value } } } }',
};

interface RawTeam {
  id: string;
  key: string;
  name: string;
  description?: string | null;
  retiredAt?: string | null;
}

export interface NewTicket {
  /** Chosen by the form, so that trying again cannot create a second ticket (T2). */
  id: string;
  /** The team's key. */
  team: string;
  title: string;
  description: string;
  assignToMe: boolean;
  /** A project's id. */
  project?: string;
}

interface RawIssue {
  id: string;
  identifier: string;
  title: string;
  url: string;
  priority: number;
  priorityLabel: string;
  updatedAt: string;
  state: TicketSummary['state'];
  assignee: { id: string; name: string } | null;
  team: TicketTeam;
  project: { name: string } | null;
  labels?: { nodes: { name: string; color: string }[] };
  description?: string | null;
  branchName?: string | null;
  createdAt: string;
  creator?: { id: string; name?: string } | null;
  estimate?: number | null;
  dueDate?: string | null;
  cycle?: { number: number; name: string | null } | null;
  parent?: { identifier: string; title: string } | null;
  children?: { nodes: TicketDetail['children'] };
  comments?: { nodes: RawComment[]; pageInfo?: { hasNextPage: boolean } };
}

interface RawComment {
  id: string;
  body: string;
  createdAt: string;
  editedAt?: string | null;
  url?: string | null;
  quotedText?: string | null;
  resolvedAt?: string | null;
  parent?: { id: string } | null;
  user?: { id: string; name: string } | null;
  externalUser?: { name: string; displayName?: string | null } | null;
  botActor?: { name?: string | null; subType?: string | null } | null;
}

/** A person in Linear; else someone writing through an integration (Slack); else the bot credited; else nobody recorded (a deleted account). */
function commentAuthor(c: RawComment): TicketCommentAuthor {
  if (c.user) return { name: c.user.name, id: c.user.id };
  const via = c.botActor?.subType ?? undefined;
  if (c.externalUser) return { name: c.externalUser.displayName || c.externalUser.name, ...(via ? { via } : {}) };
  if (c.botActor) return { name: c.botActor.name || via || 'A bot', bot: true };
  return { name: 'Someone' };
}

function toComment(c: RawComment): TicketComment {
  return {
    id: c.id,
    body: c.body,
    createdAt: c.createdAt,
    ...(c.editedAt ? { editedAt: c.editedAt } : {}),
    ...(c.url ? { url: c.url } : {}),
    author: commentAuthor(c),
    ...(c.parent ? { parentId: c.parent.id } : {}),
    ...(c.quotedText ? { quotedText: c.quotedText } : {}),
    ...(c.resolvedAt ? { resolvedAt: c.resolvedAt } : {}),
  };
}

function summary(i: RawIssue): TicketSummary {
  return {
    id: i.id,
    identifier: i.identifier,
    title: i.title,
    url: i.url,
    state: i.state,
    priority: i.priority,
    priorityLabel: i.priorityLabel,
    assignee: i.assignee ? { id: i.assignee.id, name: i.assignee.name } : null,
    team: { key: i.team.key, name: i.team.name },
    project: i.project ? { name: i.project.name } : null,
    labels: i.labels?.nodes ?? [],
    updatedAt: i.updatedAt,
    createdAt: i.createdAt,
    creatorId: i.creator?.id ?? null,
  };
}

function detail(i: RawIssue): TicketDetail {
  return {
    ...summary(i),
    description: i.description ?? '',
    ...(i.branchName ? { branchName: i.branchName } : {}),
    creator: i.creator?.name ?? null,
    estimate: i.estimate ?? null,
    dueDate: i.dueDate ?? null,
    cycle: i.cycle ? { number: i.cycle.number, name: i.cycle.name ?? null } : null,
    parent: i.parent ? { identifier: i.parent.identifier, title: i.parent.title } : null,
    children: i.children?.nodes ?? [],
    comments: (i.comments?.nodes ?? []).map(toComment).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    ...(i.comments?.pageInfo?.hasNextPage ? { moreComments: true as const } : {}),
  };
}

/** Line endings and trailing whitespace are not edits. */
const sameText = (a: string | undefined, b: string | undefined) => (a ?? '').replace(/\r\n/g, '\n').trimEnd() === (b ?? '').replace(/\r\n/g, '\n').trimEnd();

/** Linear refuses the saved key. Never a 401: to the page, a 401 means Vactory itself restarted. */
export class LinearRejected extends HttpError {
  constructor() {
    super(503, 'Linear no longer accepts the saved API key (it may have been revoked). Connect Linear again.');
  }
}

export class LinearClient {
  private key: string | null | undefined;
  private conn: { at: number; value: LinearConnection } | null = null;
  private teamStates = new Map<string, { at: number; value: TicketState[] }>();
  private creating = new Map<string, Promise<{ ticket: TicketDetail; existed: boolean }>>();
  private commenting = new Map<string, Promise<TicketDetail>>();
  /** Told of every ticket read or saved, before the caller gets it: Vactory's copies of a title follow it (T7). */
  onRead?: (tickets: Pick<TicketSummary, 'id' | 'title'>[]) => Promise<void>;

  constructor(
    private readonly secret: SecretStore,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async savedKey(): Promise<string | null> {
    if (this.key === undefined) this.key = await this.secret.get();
    return this.key;
  }

  private async request(url: string, init: RequestInit, timeoutMs = 20_000): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new HttpError(502, `Vactory could not reach Linear (${(err as Error).message}).`);
    }
  }

  /** `key` is a candidate being connected; otherwise the saved key is used, and a refusal marks it rejected. */
  private async gql<T>(query: string, variables: Record<string, unknown>, key?: string): Promise<T> {
    const apiKey = key ?? (await this.savedKey());
    if (!apiKey) throw new HttpError(503, 'Linear is not connected.');
    const res = await this.request(API, { method: 'POST', headers: { 'content-type': 'application/json', authorization: apiKey }, body: JSON.stringify({ query, variables }) });
    const body = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string; extensions?: { code?: string; type?: string } }[] } | null;
    const err = body?.errors?.[0];
    if (res.status === 401 || err?.extensions?.code === 'AUTHENTICATION_ERROR' || err?.extensions?.type === 'authentication error') {
      if (!key) this.conn = { at: Date.now(), value: { status: 'rejected', error: new LinearRejected().message } };
      throw new LinearRejected();
    }
    if (res.status === 429 || err?.extensions?.code === 'RATELIMITED') throw new HttpError(503, 'Linear is limiting requests right now. Try again in a minute.');
    if (err) {
      if (/not found/i.test(err.message)) throw notFound('Linear has no such ticket, or this key cannot see it.');
      throw new HttpError(502, `Linear: ${err.message}`);
    }
    if (!res.ok || !body?.data) throw new HttpError(502, `Linear answered ${res.status}.`);
    return body.data;
  }

  // ---------------------------------------------------------------- connection

  async connection(refresh = false): Promise<LinearConnection> {
    let key: string | null;
    try {
      key = await this.savedKey();
    } catch (err) {
      return { status: 'disconnected', error: (err as Error).message };
    }
    if (!key) return { status: 'disconnected' };
    if (!refresh && this.conn && (this.conn.value.status === 'rejected' || Date.now() - this.conn.at < CONNECTION_TTL)) return this.conn.value;
    try {
      const d = await this.gql<{ viewer: { id: string; name: string; email: string }; organization: { name: string; urlKey: string } }>(DOCUMENTS.viewer, {});
      this.conn = { at: Date.now(), value: { status: 'connected', viewer: d.viewer, organization: d.organization } };
    } catch (err) {
      if (err instanceof LinearRejected) return this.conn!.value;
      return { status: 'unreachable', error: (err as Error).message }; // not kept: the next look asks again
    }
    return this.conn.value;
  }

  /** Checks the key with Linear before keeping it; a key Linear refuses is never saved. */
  async connect(apiKey: string): Promise<LinearConnection> {
    const key = apiKey.trim();
    if (!LINEAR_KEY_RE.test(key)) throw new HttpError(400, 'That does not look like a Linear API key (lin_api_…).');
    let d: { viewer: { id: string; name: string; email: string }; organization: { name: string; urlKey: string } };
    try {
      d = await this.gql(DOCUMENTS.viewer, {}, key);
    } catch (err) {
      if (err instanceof LinearRejected) throw new HttpError(400, 'Linear did not accept this API key.');
      throw err;
    }
    await this.secret.set(key);
    this.key = key;
    this.teamStates.clear(); // the key may be for another workspace
    this.conn = { at: Date.now(), value: { status: 'connected', viewer: d.viewer, organization: d.organization } };
    return this.conn.value;
  }

  async disconnect(): Promise<void> {
    await this.secret.delete();
    this.key = null;
    this.conn = null;
    this.teamStates.clear();
  }

  private async me() {
    const c = await this.connection();
    if (c.status === 'rejected') throw new LinearRejected();
    if (c.status !== 'connected') throw new HttpError(503, c.error ?? 'Linear is not connected.');
    return c.viewer!;
  }

  // ---------------------------------------------------------------- tickets

  private async rawTeams(): Promise<RawTeam[]> {
    return (await this.gql<{ teams: { nodes: RawTeam[] } }>(DOCUMENTS.teams, { first: MAX_TEAMS })).teams.nodes;
  }

  /** Every team the key can see, by name. */
  async teams(): Promise<TicketTeam[]> {
    return (await this.rawTeams())
      .map(({ key, name, description, retiredAt }) => ({ key, name, ...(description ? { description } : {}), ...(retiredAt ? { retired: true as const } : {}) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The key of the team most of the person's own tickets are in (the 50 last changed); undefined if they created none. */
  async usualTeam(): Promise<string | undefined> {
    const d = await this.gql<{ issues: { nodes: RawIssue[] } }>(DOCUMENTS.issues, { filter: { creator: { isMe: { eq: true } } }, first: PAGE });
    const counts = new Map<string, number>();
    for (const i of d.issues.nodes) counts.set(i.team.key, (counts.get(i.team.key) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  }

  /** A team's projects that are not finished, by name. */
  async projects(team: string): Promise<{ id: string; name: string }[]> {
    const d = await this.gql<{ teams: { nodes: { projects: { nodes: { id: string; name: string }[] } }[] } }>(DOCUMENTS.projects, { team, first: MAX_PROJECTS });
    if (!d.teams.nodes[0]) throw notFound(`Linear has no team ${team}, or this key cannot see it.`);
    return d.teams.nodes[0].projects.nodes.map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Creates a ticket, at most once per `id` (T2): two requests at the same moment share one, a ticket that
   * already has the id is returned as it is (`existed`), and when creating fails in any way, Linear is
   * asked whether it has the ticket, since an answer can get lost after the ticket was made.
   */
  create(input: NewTicket): Promise<{ ticket: TicketDetail; existed: boolean }> {
    const running = this.creating.get(input.id);
    if (running) return running;
    const p = this.createOnce(input).finally(() => this.creating.delete(input.id));
    this.creating.set(input.id, p);
    return p;
  }

  private async createOnce({ id, team, title, description, assignToMe, project }: NewTicket): Promise<{ ticket: TicketDetail; existed: boolean }> {
    const find = () =>
      this.issue(id).catch((err) => {
        if (err instanceof HttpError && err.status === 404) return null;
        throw err;
      });
    const made = await find();
    if (made) return { ticket: made, existed: true };
    const t = (await this.rawTeams()).find((x) => x.key === team);
    if (!t) throw badRequest(`Linear has no team ${team}, or this key cannot see it.`);
    if (t.retiredAt) throw badRequest(`${t.name} is retired in Linear and takes no new tickets.`);
    const input = { id, teamId: t.id, title, description, ...(assignToMe ? { assigneeId: (await this.me()).id } : {}), ...(project ? { projectId: project } : {}) };
    try {
      const d = await this.gql<{ issueCreate: { success: boolean; issue: RawIssue | null } }>(DOCUMENTS.create, { input });
      if (!d.issueCreate.success || !d.issueCreate.issue) throw new HttpError(502, 'Linear did not create the ticket.');
      return { ticket: (await this.read([detail(d.issueCreate.issue)]))[0], existed: false };
    } catch (err) {
      const after = await find().catch(() => {
        throw new HttpError(502, `${(err as Error).message} Vactory could not check whether the ticket was created. You can try again: it will not be created twice.`);
      });
      if (after) return { ticket: after, existed: false };
      throw err;
    }
  }

  /** A team's statuses, in the order of its board. Kept for a few minutes. */
  async states(team: string): Promise<TicketState[]> {
    const hit = this.teamStates.get(team);
    if (hit && Date.now() - hit.at < STATES_TTL) return hit.value;
    const d = await this.gql<{ teams: { nodes: { states: { nodes: (TicketState & { position: number })[] } }[] } }>(DOCUMENTS.states, { team });
    if (!d.teams.nodes[0]) throw notFound(`Linear has no team ${team}, or this key cannot see it.`);
    const rank = (t: string) => (TYPE_ORDER.includes(t) ? TYPE_ORDER.indexOf(t) : TYPE_ORDER.length);
    const value = d.teams.nodes[0].states.nodes
      .sort((a, b) => rank(a.type) - rank(b.type) || a.position - b.position)
      .map(({ id, name, type, color }) => ({ id, name, type, color }));
    this.teamStates.set(team, { at: Date.now(), value });
    return value;
  }

  /** Open tickets (not completed, canceled or duplicates), most recently updated first; `team` is a team's key. An identifier finds that ticket wherever it is. */
  async list(scope: TicketScope, query = '', team = ''): Promise<TicketList> {
    const q = query.trim();
    if (IDENTIFIER_RE.test(q)) {
      try {
        const d = await this.gql<{ issue: RawIssue | null }>(DOCUMENTS.issue, { id: q.toUpperCase() });
        return { tickets: await this.read(d.issue ? [summary(d.issue)] : []), more: false };
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) return { tickets: [], more: false };
        throw err;
      }
    }
    const filter: Record<string, unknown> = {
      state: { type: { nin: FINISHED_TYPES } },
      assignee: scope === 'mine' ? { isMe: { eq: true } } : { null: true },
      ...(team ? { team: { key: { eq: team } } } : {}),
      ...(q ? { searchableContent: { contains: q } } : {}),
    };
    const ask = (f: object) => this.gql<{ issues: { nodes: RawIssue[]; pageInfo: { hasNextPage: boolean } } }>(DOCUMENTS.issues, { filter: f, first: PAGE });
    const all = (await ask(filter)).issues;
    if (!all.pageInfo.hasNextPage) return { tickets: await this.read(all.nodes.map(summary)), more: false };
    // Cut off: a ticket to do that was updated long ago must not be missing because others were updated since.
    const toDo = (await ask({ ...filter, state: { type: { nin: FINISHED_TYPES }, or: TO_DO_NAMES.map((name) => ({ name: { eqIgnoreCase: name } })) } })).issues;
    const tickets = new Map([...all.nodes, ...toDo.nodes].map((i) => [i.id, summary(i)]));
    return { tickets: (await this.read([...tickets.values()])).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), more: true, ...(toDo.pageInfo.hasNextPage ? { moreToDo: true } : {}) };
  }

  /** Copies that could not follow are no reason to fail the read; the next one tries again. */
  private async read<T extends TicketSummary>(tickets: T[]): Promise<T[]> {
    await this.onRead?.(tickets).catch((err: Error) => console.warn(`[factory] ticket titles could not be updated: ${err.message}`));
    return tickets;
  }

  async issue(idOrKey: string): Promise<TicketDetail> {
    const d = await this.gql<{ issue: RawIssue | null }>(DOCUMENTS.issue, { id: idOrKey });
    if (!d.issue) throw notFound('Linear has no such ticket, or this key cannot see it.');
    return (await this.read([detail(d.issue)]))[0];
  }

  private async update(id: string, input: Record<string, unknown>): Promise<TicketDetail> {
    const d = await this.gql<{ issueUpdate: { success: boolean; issue: RawIssue | null } }>(DOCUMENTS.update, { id, input });
    if (!d.issueUpdate.success || !d.issueUpdate.issue) throw new HttpError(502, 'Linear did not save the change.');
    return (await this.read([detail(d.issueUpdate.issue)]))[0];
  }

  /**
   * Saves a description edited from `base`. If Linear's description is no longer `base` (someone, or a
   * refine session, changed it meanwhile), nothing is written: newer text is never silently replaced.
   */
  async updateDescription(idOrKey: string, description: string, base: string): Promise<TicketDetail> {
    const current = await this.issue(idOrKey);
    if (sameText(current.description, description)) return current;
    if (!sameText(current.description, base)) throw conflict('The description changed in Linear since you started editing.');
    return this.update(current.id, { description });
  }

  /** Saves a title edited from `base`, by the same rule as the description. */
  async updateTitle(idOrKey: string, title: string, base: string): Promise<TicketDetail> {
    const current = await this.issue(idOrKey);
    if (current.title === title) return current;
    if (!sameText(current.title, base)) throw conflict('The title changed in Linear since you started editing.');
    return this.update(current.id, { title });
  }

  /**
   * Posts a comment, or a reply to the thread whose first comment is `parentId`, at most once per `id`
   * (I2): two requests at the same moment share one, a comment the ticket already has is not posted
   * again, and when posting fails in any way the ticket is read again, since an answer can get lost
   * after Linear made the comment. Returns the ticket as it is then.
   */
  addComment(idOrKey: string, input: { id: string; body: string; parentId?: string }): Promise<TicketDetail> {
    const running = this.commenting.get(input.id);
    if (running) return running;
    const p = this.commentOnce(idOrKey, input).finally(() => this.commenting.delete(input.id));
    this.commenting.set(input.id, p);
    return p;
  }

  private async commentOnce(idOrKey: string, { id, body, parentId }: { id: string; body: string; parentId?: string }): Promise<TicketDetail> {
    const ticket = await this.issue(idOrKey);
    const has = (t: TicketDetail) => t.comments.some((c) => c.id === id);
    if (has(ticket)) return ticket;
    // Replies are one level deep: the parent is a thread's first comment, never a reply (I4).
    const threads = new Set(ticket.comments.map((c) => c.parentId ?? c.id));
    if (parentId && !threads.has(parentId)) throw badRequest('That thread is not on this ticket.');
    try {
      const d = await this.gql<{ commentCreate: { success: boolean } }>(DOCUMENTS.comment, { input: { id, issueId: ticket.id, body, ...(parentId ? { parentId } : {}) } });
      if (!d.commentCreate.success) throw new HttpError(502, 'Linear did not post the comment.');
    } catch (err) {
      if (err instanceof LinearRejected) throw err;
      const after = await this.issue(ticket.id).catch(() => {
        throw new HttpError(502, `${(err as Error).message} Vactory could not check whether the comment was posted. You can try again: it will not be posted twice.`);
      });
      if (has(after)) return after;
      throw err;
    }
    return this.issue(ticket.id);
  }

  /** Takes an unassigned ticket. A ticket someone else holds is never taken from them. */
  /** A Sentry issue's link on a ticket (Monitor's *Also add the Sentry link to the ticket*, S6): its URL and title only. */
  async attachSentryLink(idOrKey: string, url: string, title: string): Promise<void> {
    if (!/^https:\/\/([a-z0-9-]{1,63}\.)?sentry\.io\/[^\s]*$/.test(url)) throw badRequest('Only a link to sentry.io can be added from Monitor.');
    const t = await this.issue(idOrKey);
    const d = await this.gql<{ attachmentCreate: { success: boolean } }>(DOCUMENTS.attachLink, { input: { issueId: t.id, url, title: title.slice(0, 250) } });
    if (!d.attachmentCreate.success) throw new HttpError(502, 'Linear did not add the link.');
  }

  async assignToMe(idOrKey: string): Promise<TicketDetail> {
    const me = await this.me();
    const current = await this.issue(idOrKey);
    if (current.assignee?.id === me.id) return current;
    if (current.assignee) throw conflict(`${current.identifier} is already assigned to ${current.assignee.name}.`);
    return this.update(current.id, { assigneeId: me.id });
  }

  /**
   * Moves a ticket to another of its team's statuses, if it still has the one the person was shown
   * (`from`, B4); otherwise nothing is written. Linear has no compare-and-set: a change made in the
   * moment between the read and the write is not seen.
   */
  async setState(idOrKey: string, to: string, from: string): Promise<TicketDetail> {
    const current = await this.issue(idOrKey);
    if (current.state.id === to) return current;
    if (current.state.id !== from) throw conflict(`${current.identifier} is in ${current.state.name} now: it was moved in Linear meanwhile.`);
    await this.requireState(current, to);
    return this.update(current.id, { stateId: to });
  }

  /** Moves a ticket whatever its status is now: only for the status chosen at a merge, after Linear's own move (B5). */
  async moveTo(idOrKey: string, to: string): Promise<TicketDetail> {
    return this.update(idOrKey, { stateId: to });
  }

  /** The status, if the ticket's team has it. */
  async requireState(ticket: Pick<TicketDetail, 'identifier' | 'team'>, id: string): Promise<TicketState> {
    const s = (await this.states(ticket.team.key)).find((x) => x.id === id);
    if (!s) throw badRequest(`${ticket.identifier}’s team has no such status.`);
    return s;
  }

  // ---------------------------------------------------------------- files

  /** Uploads a file to Linear's storage and returns the URL to embed in Markdown. */
  async upload(filename: string, contentType: string, bytes: Buffer): Promise<string> {
    const d = await this.gql<{ fileUpload: { success: boolean; uploadFile: { uploadUrl: string; assetUrl: string; headers: { key: string; value: string }[] } | null } }>(DOCUMENTS.upload, {
      contentType,
      filename,
      size: bytes.length,
    });
    const f = d.fileUpload.uploadFile;
    if (!d.fileUpload.success || !f || !f.uploadUrl.startsWith('https://') || !f.assetUrl.startsWith(LINEAR_UPLOAD_PREFIX)) throw new HttpError(502, 'Linear did not accept the upload.');
    const headers = new Headers({ 'content-type': contentType, 'cache-control': 'public, max-age=31536000' });
    for (const h of f.headers) headers.set(h.key, h.value);
    const put = await this.request(f.uploadUrl, { method: 'PUT', headers, body: new Uint8Array(bytes) }, 120_000);
    if (!put.ok) throw new HttpError(502, `The upload to Linear failed (${put.status}).`);
    return f.assetUrl;
  }

  /**
   * An image uploaded to Linear, for the page to show (Linear requires the key to read uploads).
   * The key goes only to uploads.linear.app; a redirect target is fetched without it.
   */
  async image(url: string): Promise<{ mediaType: ImageType; data: string }> {
    if (!url.startsWith(LINEAR_UPLOAD_PREFIX)) throw forbidden('Only files uploaded to Linear can be fetched.');
    const key = await this.savedKey();
    if (!key) throw new HttpError(503, 'Linear is not connected.');
    let res = await this.request(url, { headers: { authorization: key }, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      const next = location ? new URL(location, url) : null;
      if (!next || next.protocol !== 'https:') throw new HttpError(502, 'Linear sent the image somewhere Vactory does not follow.');
      res = await this.request(next.href, { redirect: 'error' });
    }
    if (!res.ok) throw new HttpError(502, `Linear answered ${res.status} for this image.`);
    if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) throw new HttpError(413, 'This image is too large to show.');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'This image is too large to show.');
    const mediaType = sniffImage(buf);
    if (!mediaType) throw new HttpError(415, 'This file is not a PNG, JPEG, GIF or WebP image.');
    return { mediaType, data: buf.toString('base64') };
  }
}
