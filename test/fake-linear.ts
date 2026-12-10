/**
 * A stand-in for Linear's API (api.linear.app, uploads.linear.app, and the storage uploads go to),
 * as a fetch function. It answers Vactory's own operations by name (DOCUMENTS in
 * server/linearClient.ts); test/tickets.test.ts checks those documents against Linear's schema
 * separately. It records every request so tests can see what Linear received.
 */

export const GOOD_KEY = `lin_api_${'a'.repeat(40)}`;

type Issue = Record<string, any>;

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1e0a6c40000000049454e44ae426082', 'hex');
export const TINY_PNG = PNG;

/** The statuses of each team's board, as a typical team has them (ids are per team in Linear; here one set serves all). */
export const STATES = Object.fromEntries(
  (
    [
      ['Triage', 'triage', 0],
      ['Backlog', 'backlog', 0],
      ['Todo', 'unstarted', 1],
      ['QA', 'started', 3],
      ['In Review', 'started', 2],
      ['In Progress', 'started', 1],
      ['Done', 'completed', 0],
      ['Canceled', 'canceled', 0],
      ['Duplicate', 'duplicate', 0],
    ] as const
  ).map(([name, type, position]) => [name, { id: `state-${name.toLowerCase().replace(/ /g, '-')}`, name, type, position, color: name === 'Todo' ? '#e2e2e2' : '#5e6ad2' }]),
) as Record<'Triage' | 'Backlog' | 'Todo' | 'In Progress' | 'In Review' | 'QA' | 'Done' | 'Canceled' | 'Duplicate', { id: string; name: string; type: string; position: number; color: string }>;

/** A status as an issue has it (without its place on the board). */
export const stateOf = (name: keyof typeof STATES) => {
  const { id, type, color } = STATES[name];
  return { id, name, type, color };
};

export function issue(n: number, fields: Partial<Issue> = {}): Issue {
  return {
    id: `issue-${n}`,
    identifier: `ENG-${n}`,
    title: `Ticket ${n}`,
    url: `https://linear.app/acme/issue/ENG-${n}`,
    priority: 2,
    priorityLabel: 'High',
    updatedAt: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
    state: stateOf('Todo'),
    assignee: null,
    team: { key: 'ENG', name: 'Engineering' },
    project: null,
    labels: { nodes: [] },
    description: '',
    branchName: `me/eng-${n}-ticket-${n}`,
    createdAt: new Date(Date.UTC(2026, 10, 1)).toISOString(),
    creator: { id: 'user-pat', name: 'Pat Product' },
    estimate: null,
    dueDate: null,
    cycle: null,
    parent: null,
    children: { nodes: [] },
    comments: { nodes: [] },
    ...fields,
  };
}

/** A comment as Linear returns it: by a teammate unless `fields` say otherwise. */
export function comment(id: string, fields: Record<string, any> = {}) {
  return {
    id,
    body: `Comment ${id}`,
    createdAt: new Date(Date.UTC(2026, 11, 1)).toISOString(),
    editedAt: null,
    url: `https://linear.app/acme/issue/ENG-1#comment-${id}`,
    quotedText: null,
    resolvedAt: null,
    parent: null,
    user: { id: 'user-dana', name: 'Dana Design' },
    externalUser: null,
    botActor: null,
    ...fields,
  };
}

const teamId = (key: string) => `team-${key.toLowerCase()}`;

export function fakeLinear() {
  const viewer = { id: 'user-me', name: 'Me Myself', email: 'me@example.com' };
  const state = {
    keys: new Set([GOOD_KEY]),
    viewer,
    issues: [] as Issue[],
    teams: [{ key: 'ENG', name: 'Engineering' }] as { key: string; name: string; description?: string; retiredAt?: string }[],
    /** Projects by team key. */
    projects: {} as Record<string, { id: string; name: string; type: string }[]>,
    /** The status the teams' new tickets start in. */
    startIn: 'Backlog' as keyof typeof STATES,
    /** The next create or comment is made, but the connection drops before its answer arrives. */
    loseNextAnswer: false,
    /** Each team's statuses, in no particular order, as Linear returns them. */
    states: Object.values(STATES) as { id: string; name: string; type: string; position: number; color: string }[],
    /** GraphQL operations received: name, variables and the Authorization header. */
    operations: [] as { name: string; variables: any; auth: string | null }[],
    /** Every request, with its Authorization header. */
    requests: [] as { method: string; url: string; auth: string | null }[],
    puts: [] as { url: string; headers: Record<string, string>; bytes: Buffer }[],
    files: new Map<string, { bytes: Buffer; redirect?: string }>(),
    /** Where each upload URL's file can be read once it has been put there. */
    uploads: new Map<string, string>(),
    unreachable: false,
    /** Links added to tickets (attachmentCreate). */
    attachments: [] as { issueId: string; url: string; title: string }[],
    /** Milliseconds each answer takes, as a real Linear's do: requests then overlap. */
    delay: 0,
  };

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const find = (id: string) => state.issues.find((i) => i.id === id || i.identifier === id);

  /** Like Linear: the branch name it suggests is made from the title, so it changes with it. */
  function rename(i: Issue, title: string) {
    i.title = title;
    i.branchName = `me/${i.identifier.toLowerCase()}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  }

  function graphql(name: string, v: any) {
    switch (name) {
      case 'VactoryViewer':
        return { viewer, organization: { name: 'Acme', urlKey: 'acme' } };
      case 'VactoryTeams':
        return { teams: { nodes: state.teams.slice(0, v.first).map((t) => ({ id: teamId(t.key), description: null, retiredAt: null, ...t })) } };
      case 'VactoryProjects':
        return { teams: { nodes: state.teams.some((t) => t.key === v.team) ? [{ projects: { nodes: (state.projects[v.team] ?? []).filter((p) => !['completed', 'canceled'].includes(p.type)).map(({ id, name }) => ({ id, name })) } }] : [] } };
      case 'VactoryCreateTicket': {
        const { id, teamId: tid, title, description = '', assigneeId, projectId, ...rest } = v.input;
        if (Object.keys(rest).length) throw new Error(`Unexpected input ${Object.keys(rest)}`);
        // What real Linear says to an id it already has is not known; that it makes no second ticket is what matters here.
        if (state.issues.some((i) => i.id === id)) throw new Error('Argument Validation Error - id already exists');
        const team = state.teams.find((t) => teamId(t.key) === tid);
        if (!team || team.retiredAt) throw new Error('Argument Validation Error - teamId');
        const n = 100 + state.issues.length;
        const project = Object.values(state.projects).flat().find((p) => p.id === projectId);
        const made = issue(n, {
          id, title, description, identifier: `${team.key}-${n}`, url: `https://linear.app/acme/issue/${team.key}-${n}`, state: stateOf(state.startIn), team: { key: team.key, name: team.name },
          creator: { id: viewer.id, name: viewer.name }, assignee: assigneeId === viewer.id ? { id: viewer.id, name: viewer.name } : null, project: project ? { name: project.name } : null, updatedAt: new Date().toISOString(), createdAt: new Date().toISOString(),
        });
        state.issues.push(made);
        if (state.loseNextAnswer) {
          state.loseNextAnswer = false;
          throw new TypeError('fetch failed');
        }
        return { issueCreate: { success: true, issue: made } };
      }
      case 'VactoryAttachLink': {
        const { issueId, url, title, ...rest } = v.input;
        if (Object.keys(rest).length) throw new Error(`Unexpected input ${Object.keys(rest)}`);
        if (!find(issueId)) throw new Error('Entity not found: Issue');
        state.attachments.push({ issueId, url, title });
        return { attachmentCreate: { success: true } };
      }
      case 'VactoryComment': {
        const { id, issueId, body, parentId, ...rest } = v.input;
        if (Object.keys(rest).length) throw new Error(`Unexpected input ${Object.keys(rest)}`);
        const i = find(issueId);
        if (!i) throw new Error('Entity not found: Issue');
        // As for tickets, what real Linear says to an id it already has is not known; that it posts nothing twice is what matters.
        if (state.issues.some((x) => x.comments.nodes.some((c: any) => c.id === id))) throw new Error('Argument Validation Error - id already exists');
        if (parentId && !i.comments.nodes.some((c: any) => c.id === parentId && !c.parent)) throw new Error('Argument Validation Error - parentId');
        // Newest first, as Linear returns them.
        i.comments.nodes.unshift(comment(id, { body, createdAt: new Date().toISOString(), url: `${i.url}#comment-${id}`, parent: parentId ? { id: parentId } : null, user: { id: viewer.id, name: viewer.name } }));
        if (state.loseNextAnswer) {
          state.loseNextAnswer = false;
          throw new TypeError('fetch failed');
        }
        return { commentCreate: { success: true } };
      }
      case 'VactoryStates':
        return { teams: { nodes: state.teams.some((t) => t.key === v.team) ? [{ states: { nodes: state.states.map((s) => ({ ...s })) } }] : [] } };
      case 'VactoryTickets': {
        const f = v.filter ?? {};
        let list = state.issues.filter((i) => !(f.state?.type?.nin ?? []).includes(i.state.type));
        if (f.state?.or) list = list.filter((i) => f.state.or.some((c: any) => c.name.eqIgnoreCase.toLowerCase() === i.state.name.toLowerCase()));
        if (f.assignee?.isMe?.eq) list = list.filter((i) => i.assignee?.id === viewer.id);
        if (f.creator?.isMe?.eq) list = list.filter((i) => i.creator?.name === viewer.name);
        if (f.assignee?.null) list = list.filter((i) => !i.assignee);
        if (f.team?.key?.eq) list = list.filter((i) => i.team.key === f.team.key.eq);
        const q = f.searchableContent?.contains;
        if (q) list = list.filter((i) => `${i.title} ${i.description}`.toLowerCase().includes(String(q).toLowerCase()));
        list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return { issues: { nodes: list.slice(0, v.first), pageInfo: { hasNextPage: list.length > v.first } } };
      }
      case 'VactoryTicket': {
        const i = find(v.id);
        if (!i) throw new Error('Entity not found: Issue');
        return { issue: i };
      }
      case 'VactoryUpdateTicket': {
        const i = find(v.id);
        if (!i) throw new Error('Entity not found: Issue');
        if ('description' in v.input) i.description = v.input.description;
        if ('title' in v.input) rename(i, v.input.title);
        if ('assigneeId' in v.input) i.assignee = v.input.assigneeId === viewer.id ? { id: viewer.id, name: viewer.name } : { id: v.input.assigneeId, name: 'Someone' };
        if ('stateId' in v.input) {
          const s = state.states.find((x) => x.id === v.input.stateId);
          if (!s) throw new Error('Argument Validation Error - stateId');
          i.state = { id: s.id, name: s.name, type: s.type, color: s.color };
        }
        i.updatedAt = new Date().toISOString();
        return { issueUpdate: { success: true, issue: i } };
      }
      case 'VactoryUpload': {
        const n = state.uploads.size + 1;
        const uploadUrl = `https://storage.example.com/put/${n}?sig=1`;
        const assetUrl = `https://uploads.linear.app/org/${n}/${encodeURIComponent(v.filename)}`;
        state.uploads.set(uploadUrl, assetUrl);
        return { fileUpload: { success: true, uploadFile: { uploadUrl, assetUrl, headers: [{ key: 'x-goog-content-length-range', value: `0,${v.size}` }] } } };
      }
    }
    throw new Error(`Unknown operation ${name}`);
  }

  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const auth = headers.get('authorization');
    state.requests.push({ method, url, auth });
    if (state.unreachable) throw new TypeError('fetch failed');

    if (url === 'https://api.linear.app/graphql') {
      const { query, variables } = JSON.parse(String(init.body));
      const name = /^(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? '?';
      state.operations.push({ name, variables, auth });
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
      if (!auth || !state.keys.has(auth)) return json(401, { errors: [{ message: 'Authentication required, not authenticated', extensions: { code: 'AUTHENTICATION_ERROR', type: 'authentication error' } }] });
      try {
        return json(200, { data: graphql(name, variables) });
      } catch (err) {
        if (err instanceof TypeError) throw err; // the connection dropped
        return json(200, { errors: [{ message: (err as Error).message, extensions: { code: 'INVALID_INPUT' } }] });
      }
    }
    if (url.startsWith('https://storage.example.com/put/') && method === 'PUT') {
      const bytes = Buffer.from(new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()));
      state.puts.push({ url, headers: Object.fromEntries(headers.entries()), bytes });
      const asset = state.uploads.get(url);
      if (asset) state.files.set(asset, { bytes });
      return new Response(null, { status: 200 });
    }
    if (url.startsWith('https://uploads.linear.app/')) {
      if (!auth || !state.keys.has(auth)) return new Response('unauthorized', { status: 401 });
      const f = state.files.get(url);
      if (!f) return new Response('not found', { status: 404 });
      if (f.redirect) return new Response(null, { status: 302, headers: { location: f.redirect } });
      return new Response(new Uint8Array(f.bytes), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    if (url.startsWith('https://signed.example.com/')) {
      const f = [...state.files.values()].find((x) => x.redirect === url);
      return f ? new Response(new Uint8Array(f.bytes), { status: 200 }) : new Response('not found', { status: 404 });
    }
    return new Response('unexpected request', { status: 500 });
  };

  return { state, fetch, rename };
}
