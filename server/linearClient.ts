/**
 * Linear, for the Tickets phase: the person's tickets, read and updated with their personal API key.
 *
 * The key is kept in the macOS keychain (SecretStore) and in this process's memory. It is sent
 * only to api.linear.app and uploads.linear.app, and never to the browser.
 */
import type { ImageType } from '../shared/attachments';
import { IDENTIFIER_RE, LINEAR_UPLOAD_PREFIX, type LinearConnection, type TicketDetail, type TicketList, type TicketScope, type TicketSummary, type TicketTeam } from '../shared/tickets';
import { sniffImage } from './attachments';
import { conflict, forbidden, HttpError, notFound } from './errors';
import type { SecretStore } from './secrets';

const API = 'https://api.linear.app/graphql';
const PAGE = 50;
/** The most Linear returns at once. */
const MAX_TEAMS = 250;
const CONNECTION_TTL = 5 * 60_000;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Personal API keys are lin_api_ followed by letters and digits. */
export const LINEAR_KEY_RE = /^[A-Za-z0-9_-]{20,256}$/;

const STATE = 'state { name type color }';
const SUMMARY = `id identifier title url priority priorityLabel updatedAt ${STATE} assignee { id name } team { key name } project { name } labels(first: 20) { nodes { name color } }`;
const DETAIL = `${SUMMARY} description branchName createdAt creator { name } estimate dueDate cycle { number name } parent { identifier title } children(first: 50) { nodes { identifier title ${STATE} } } comments(first: 100) { nodes { id body createdAt user { name } } }`;

/** Every request Vactory makes to Linear. Exported so a test can check them against Linear's schema. */
export const DOCUMENTS = {
  viewer: 'query VactoryViewer { viewer { id name email } organization { name urlKey } }',
  teams: 'query VactoryTeams($first: Int) { teams(first: $first) { nodes { key name } } }',
  issues: `query VactoryTickets($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${SUMMARY} } pageInfo { hasNextPage } } }`,
  issue: `query VactoryTicket($id: String!) { issue(id: $id) { ${DETAIL} } }`,
  update: `mutation VactoryUpdateTicket($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${DETAIL} } } }`,
  upload: 'mutation VactoryUpload($contentType: String!, $filename: String!, $size: Int!) { fileUpload(contentType: $contentType, filename: $filename, size: $size) { success uploadFile { uploadUrl assetUrl headers { key value } } } }',
};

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
  createdAt?: string;
  creator?: { name: string } | null;
  estimate?: number | null;
  dueDate?: string | null;
  cycle?: { number: number; name: string | null } | null;
  parent?: { identifier: string; title: string } | null;
  children?: { nodes: TicketDetail['children'] };
  comments?: { nodes: { id: string; body: string; createdAt: string; user: { name: string } | null }[] };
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
  };
}

function detail(i: RawIssue): TicketDetail {
  return {
    ...summary(i),
    description: i.description ?? '',
    ...(i.branchName ? { branchName: i.branchName } : {}),
    createdAt: i.createdAt ?? i.updatedAt,
    creator: i.creator?.name ?? null,
    estimate: i.estimate ?? null,
    dueDate: i.dueDate ?? null,
    cycle: i.cycle ? { number: i.cycle.number, name: i.cycle.name ?? null } : null,
    parent: i.parent ? { identifier: i.parent.identifier, title: i.parent.title } : null,
    children: i.children?.nodes ?? [],
    comments: (i.comments?.nodes ?? []).map((c) => ({ id: c.id, body: c.body, author: c.user?.name ?? null, createdAt: c.createdAt })).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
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
    this.conn = { at: Date.now(), value: { status: 'connected', viewer: d.viewer, organization: d.organization } };
    return this.conn.value;
  }

  async disconnect(): Promise<void> {
    await this.secret.delete();
    this.key = null;
    this.conn = null;
  }

  private async me() {
    const c = await this.connection();
    if (c.status === 'rejected') throw new LinearRejected();
    if (c.status !== 'connected') throw new HttpError(503, c.error ?? 'Linear is not connected.');
    return c.viewer!;
  }

  // ---------------------------------------------------------------- tickets

  /** Every team the key can see, by name. */
  async teams(): Promise<TicketTeam[]> {
    const d = await this.gql<{ teams: { nodes: TicketTeam[] } }>(DOCUMENTS.teams, { first: MAX_TEAMS });
    return d.teams.nodes.map(({ key, name }) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Open tickets (not completed or canceled), most recently updated first; `team` is a team's key. An identifier finds that ticket wherever it is. */
  async list(scope: TicketScope, query = '', team = ''): Promise<TicketList> {
    const q = query.trim();
    if (IDENTIFIER_RE.test(q)) {
      try {
        const d = await this.gql<{ issue: RawIssue | null }>(DOCUMENTS.issue, { id: q.toUpperCase() });
        return { tickets: d.issue ? [summary(d.issue)] : [], more: false };
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) return { tickets: [], more: false };
        throw err;
      }
    }
    const filter: Record<string, unknown> = {
      state: { type: { nin: ['completed', 'canceled'] } },
      assignee: scope === 'mine' ? { isMe: { eq: true } } : { null: true },
      ...(team ? { team: { key: { eq: team } } } : {}),
      ...(q ? { searchableContent: { contains: q } } : {}),
    };
    const d = await this.gql<{ issues: { nodes: RawIssue[]; pageInfo: { hasNextPage: boolean } } }>(DOCUMENTS.issues, { filter, first: PAGE });
    return { tickets: d.issues.nodes.map(summary), more: d.issues.pageInfo.hasNextPage };
  }

  async issue(idOrKey: string): Promise<TicketDetail> {
    const d = await this.gql<{ issue: RawIssue | null }>(DOCUMENTS.issue, { id: idOrKey });
    if (!d.issue) throw notFound('Linear has no such ticket, or this key cannot see it.');
    return detail(d.issue);
  }

  private async update(id: string, input: Record<string, unknown>): Promise<TicketDetail> {
    const d = await this.gql<{ issueUpdate: { success: boolean; issue: RawIssue | null } }>(DOCUMENTS.update, { id, input });
    if (!d.issueUpdate.success || !d.issueUpdate.issue) throw new HttpError(502, 'Linear did not save the change.');
    return detail(d.issueUpdate.issue);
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

  /** Takes an unassigned ticket. A ticket someone else holds is never taken from them. */
  async assignToMe(idOrKey: string): Promise<TicketDetail> {
    const me = await this.me();
    const current = await this.issue(idOrKey);
    if (current.assignee?.id === me.id) return current;
    if (current.assignee) throw conflict(`${current.identifier} is already assigned to ${current.assignee.name}.`);
    return this.update(current.id, { assigneeId: me.id });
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
