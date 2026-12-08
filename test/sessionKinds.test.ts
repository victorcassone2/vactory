/**
 * Session kinds (docs/plans/session-kinds.md).
 * K1: a session's kind comes only from a record Vactory wrote when it started the session; with no record, Other.
 * K2: that a session needs the person is known whatever tab the list shows.
 * K3: the filter applies before paging.
 * K4: Start Review is offered and accepted only for Work and Other sessions; a check opens its work's Review.
 * K5: a project-folder session is reviewed by the branch its transcript last recorded.
 * K6: work started from a ticket in the project's folder keeps one branch from Start work to the pull request.
 * K7: the list's tabs go by the screen a session was started on, as Vactory recorded it; a session started anywhere else is only in All,
 *     and nothing puts a session in another tab: not being open, nor needing the person.
 * K-D3: the blue unread count counts Work and Other sessions only.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { MemorySecret } from '../server/secrets';
import { kindLabel } from '../src/lib/overview';
import { fakeLinear, GOOD_KEY, issue } from './fake-linear';
import { apiClient, commit, FAKE_CLAUDE, git, gitRepo, tempDir, waitFor } from './helpers';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const TURN = 30_000;
const PORT = 4392;
let dir: string;
let home: string;
let root: string;
let factory: Awaited<ReturnType<typeof createFactory>>;
let projectId: string;
const call = apiClient(PORT, () => factory.token);

async function start() {
  const linear = fakeLinear();
  linear.state.issues.push(issue(42, { title: 'Rounding in checkout' }), issue(43, { title: 'Second ticket' }), issue(44, { title: 'Third ticket' }), issue(45, { title: 'Fourth ticket' }));
  factory = await createFactory({
    port: PORT,
    home,
    eventsDir: join(home, 'events'),
    dev: false,
    apiOnly: true,
    adapter: new StreamJsonAdapter(FAKE_CLAUDE),
    linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch },
  });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
}

const turn = (sessionId: string) => waitFor(() => factory.manager.get(sessionId).state.lastTurn, TURN, 'turn');
/** Sends a message to a session Vactory holds, and waits for that run to end. */
async function run(sessionId: string, text: string) {
  const ended = factory.manager.get(sessionId).state.lastTurn?.ts;
  await call(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text } });
  await waitFor(() => factory.manager.get(sessionId).state.lastTurn?.ts !== ended, TURN, 'turn');
}
/** Like waitFor, for a condition read asynchronously. */
async function until<T>(fn: () => Promise<T | undefined | false | null>, label: string): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > TURN) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const list = async (query = '') => (await call(`/projects/${projectId}/sessions?limit=500${query}`)).body as { sessions: any[]; hasMore: boolean };
const ids = (l: { sessions: any[] }) => l.sessions.map((s) => s.sessionId);

/** The page's store (src/lib/store.ts), loaded without a browser: only its pure functions are used. */
async function clientStore() {
  const g = globalThis as any;
  g.document ??= { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible', title: '' };
  g.localStorage ??= { getItem: () => null, setItem: () => {} };
  return import('../src/lib/store');
}

/** What `claude` in a terminal does: Vactory never saw the session start, and has no record of it. */
function terminalSession(cwd: string, text = 'terminal work'): string {
  const sessionId = randomUUID();
  execFileSync('node', [FAKE_CLAUDE, '-p', '--session-id', sessionId], { cwd, input: `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`, env: process.env, encoding: 'utf8' });
  return sessionId;
}

beforeAll(async () => {
  dir = tempDir();
  home = join(dir, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  root = gitRepo(dir).root;
  for (const [name, description] of [
    ['review-ticket', 'Review a Linear ticket before work starts.'],
    ['run-specs', 'Run the specs and verify the change.'],
  ]) {
    mkdirSync(join(root, '.claude', 'skills', name), { recursive: true });
    writeFileSync(join(root, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nDo it.\n`);
  }
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'skills');
  git(root, 'push', '-q', 'origin', 'staging');
  await start();
  projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
});
afterAll(async () => {
  await factory.close();
  delete process.env.CLAUDE_CONFIG_DIR;
});

/** One session of each kind, started the way Vactory starts them (filled by the first test). */
const s: Record<'work' | 'refine' | 'check' | 'improve' | 'terminal' | 'folder' | 'both' | 'waiting', string> = {} as any;
let workItemId: string;

describe('kinds (K1)', () => {
  it('labels each session by what Vactory recorded when it started it', async () => {
    const w = (await call(`/projects/${projectId}/tickets/ENG-42/work`, { method: 'POST', body: { checkout: 'worktree' } })).body;
    s.work = w.sessionId;
    workItemId = w.workItemId;
    await turn(s.work);
    const r = (await call(`/projects/${projectId}/tickets/ENG-42/refine`, { method: 'POST', body: { skill: 'review-ticket' } })).body;
    s.refine = r.sessionId;
    await turn(s.refine);
    // A check needs the work in Review.
    const item = (await call(`/projects/${projectId}/work/${workItemId}`)).body.item;
    commit(item.checkout.path, 'a.ts');
    expect((await call(`/projects/${projectId}/sessions/${s.work}/review`, { method: 'POST' })).body.phase).toBe('review');
    s.check = (await call(`/projects/${projectId}/work/${workItemId}/checks`, { method: 'POST', body: { skill: 'run-specs' } })).body.sessionId;
    await turn(s.check);
    const obs = (await call(`/projects/${projectId}/improve/observations`, { method: 'POST', body: { title: 'Claude used the wrong test command' } })).body;
    s.improve = (await call(`/projects/${projectId}/improve/observations/${obs.id}/investigate`, { method: 'POST' })).body.sessionId;
    await turn(s.improve);
    s.terminal = terminalSession(root);
    // New session in the project's folder: no record (K-D2).
    s.folder = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout: 'main' } })).body.sessionId;
    await call(`/sessions/${s.folder}/messages`, { method: 'POST', body: { text: 'ad hoc' } });
    await turn(s.folder);

    const byId = new Map((await list()).sessions.map((x) => [x.sessionId, x]));
    expect(byId.get(s.work)).toMatchObject({ kind: 'work', about: { identifier: 'ENG-42', workItemId } });
    expect(byId.get(s.refine)).toMatchObject({ kind: 'refine', about: { identifier: 'ENG-42', skill: 'review-ticket' } });
    expect(byId.get(s.check)).toMatchObject({ kind: 'check', about: { identifier: 'ENG-42', skill: 'run-specs', workItemId } });
    expect(byId.get(s.improve)).toMatchObject({ kind: 'improve' });
    expect(byId.get(s.terminal)).toMatchObject({ kind: 'other' });
    expect(byId.get(s.terminal).about).toBeUndefined();
    expect(byId.get(s.folder)).toMatchObject({ kind: 'other' });
  });

  it('titles a session by the ticket it was started from, unless the person named it', async () => {
    const titles = async (limit = 500) => Object.fromEntries((await call(`/projects/${projectId}/sessions?limit=${limit}`)).body.sessions.map((x: any) => [x.sessionId, x]));
    const t = await titles();
    const ticket = `ENG-42 · ${(await factory.work.get(projectId, workItemId)).ticket!.title}`;
    expect([s.work, s.check, s.refine].map((id) => t[id].title)).toEqual([ticket, ticket, ticket]);
    for (const id of [s.improve, s.terminal, s.folder]) expect(t[id].title).not.toContain('ENG-42 ·');
    // The second line says what kind it is, without repeating the ticket.
    expect([s.work, s.check, s.refine].map((id) => kindLabel(t[id]))).toEqual([null, 'Check · /run-specs', 'Refine']);
    const transcript = (await factory.manager.transcriptOf(factory.store.getProject(projectId), s.work))!;
    const before = readFileSync(transcript, 'utf8');
    appendFileSync(transcript, `${JSON.stringify({ type: 'custom-title', customTitle: 'Mine', sessionId: s.work })}\n`);
    try {
      expect((await titles())[s.work].title).toBe('Mine');
      expect((await titles(1))[s.work].title).toBe('Mine'); // held by Vactory, whether or not the page reaches it
    } finally {
      writeFileSync(transcript, before);
    }
  });

  it('gives a session recorded both as a check and as work the kind Check (K-D1)', async () => {
    s.both = terminalSession(root, 'old data');
    const createdAt = new Date().toISOString();
    await factory.work.update(projectId, workItemId, (i) => i.sessions.push({ sessionId: s.both, role: 'work', createdAt }, { sessionId: s.both, role: 'check', skill: 'run-specs', createdAt }));
    expect((await list()).sessions.find((x) => x.sessionId === s.both)).toMatchObject({ kind: 'check' });
  });

  it('filters by the screen a session was started on, and refuses an unknown one (K7)', async () => {
    // Start work and refining are both on the ticket.
    expect(ids(await list('&startedIn=tickets')).sort()).toEqual([s.work, s.refine].sort());
    expect(ids(await list('&startedIn=review')).sort()).toEqual([s.check, s.both].sort());
    expect(ids(await list('&startedIn=monitor'))).toEqual([]);
    expect(ids(await list('&startedIn=improve'))).toEqual([s.improve]);
    // A terminal session and New session are only in All.
    expect(ids(await list()).sort()).toEqual([s.work, s.refine, s.check, s.both, s.improve, s.terminal, s.folder].sort());
    for (const q of ['bogus', '', 'all', 'review,tickets', 'review&startedIn=tickets']) expect((await call(`/projects/${projectId}/sessions?startedIn=${q}`)).status).toBe(400);
  });
});

describe('needs you (K2)', () => {
  it('shows a session waiting for a permission in its own tab and All only', async () => {
    const w = (await call(`/projects/${projectId}/tickets/ENG-43/work`, { method: 'POST', body: { checkout: 'worktree', notes: 'PERMISSION' } })).body;
    s.waiting = w.sessionId;
    await waitFor(() => factory.manager.get(w.sessionId).state.items.some((i) => i.kind === 'permission' && i.status === 'pending'), TURN, 'permission');
    for (const q of ['', '&startedIn=tickets']) expect((await list(q)).sessions.find((x) => x.sessionId === w.sessionId)).toMatchObject({ kind: 'work', attention: 'decision' });
    for (const q of ['review', 'monitor', 'improve']) expect(ids(await list(`&startedIn=${q}`))).not.toContain(w.sessionId);
    const perm = factory.manager.get(w.sessionId).state.items.find((i) => i.kind === 'permission')!;
    await call(`/sessions/${w.sessionId}/decisions/request:${perm.id}`, { method: 'POST', body: { selected: ['allow'] } });
    await turn(w.sessionId);
    expect(ids(await list('&startedIn=review'))).not.toContain(w.sessionId);
    expect(ids(await list('&startedIn=tickets'))).toContain(w.sessionId);
  });
});

describe('unread (K-D3)', () => {
  /** The page's store, with the statuses the server broadcasts and the kinds it reports, as the page holds them. */
  async function pageState(seen: Record<string, string>) {
    const store = await clientStore();
    const statuses = Object.fromEntries(
      factory.manager.currentStatuses().flatMap((m) => (m.type === 'status' ? [[m.sessionId, { projectId: m.projectId, status: m.status, attention: m.attention, live: m.live, turnEndedAt: m.turnEndedAt, background: m.background }]] : [])),
    );
    const kinds = (await call('/session-kinds')).body;
    return { store, state: { ...store.getState(), projectId, workspace: 'work' as const, workList: 'sessions' as const, activeSessionId: null, statuses, kinds, seen } };
  }

  it('reports the kind of every session Vactory holds', async () => {
    const kinds = (await call('/session-kinds')).body;
    expect(kinds).toMatchObject({ [s.work]: 'work', [s.refine]: 'refine', [s.check]: 'check', [s.improve]: 'improve', [s.folder]: 'other' });
    expect(kinds[s.terminal]).toBeUndefined(); // never opened in Vactory: no status to count
  });

  it('counts a finished run in a work session, not in a check session', async () => {
    const before = await pageState({});
    const seen = Object.fromEntries(Object.entries(before.state.statuses).map(([id, st]: [string, any]) => [id, st.turnEndedAt]));
    const unread = (st: any) => Object.keys(st.statuses).filter((id) => before.store.isUnread(st, id));
    // Before anything is seen: only the Work and Other sessions Vactory holds count.
    expect(unread(before.state).sort()).toEqual([s.work, s.folder, s.waiting].sort());
    expect(before.store.unreadCount(before.state, projectId)).toBe(3);
    for (const [id, text] of [[s.check, 'again'], [s.refine, 'again'], [s.improve, 'again']]) {
      const ended = factory.manager.get(id).state.lastTurn?.ts;
      await call(`/sessions/${id}/messages`, { method: 'POST', body: { text } });
      await waitFor(() => factory.manager.get(id).state.lastTurn?.ts !== ended, TURN, 'turn');
    }
    const checked = await pageState(seen);
    expect(checked.store.unreadCount(checked.state, projectId)).toBe(0);
    const ended = factory.manager.get(s.work).state.lastTurn?.ts;
    await call(`/sessions/${s.work}/messages`, { method: 'POST', body: { text: 'again' } });
    await waitFor(() => factory.manager.get(s.work).state.lastTurn?.ts !== ended, TURN, 'turn');
    const after = await pageState(seen);
    expect(Object.keys(after.state.statuses).filter((id) => after.store.isUnread(after.state, id))).toEqual([s.work]);
    expect(after.store.unreadCount(after.state, projectId)).toBe(1);
  });
});

describe('Start Review by kind (K4)', () => {
  const startReview = (sessionId: string) => call(`/projects/${projectId}/sessions/${sessionId}/review`, { method: 'POST' });
  const reviewFacts = async (sessionId: string) => (await call(`/projects/${projectId}/git?session=${sessionId}&review=1`)).body.review;

  it('refuses refining and improvement sessions, and says why', async () => {
    const refine = await startReview(s.refine);
    expect(refine.status).toBe(409);
    expect(refine.body.error).toBe('This session refines a ticket; there is no code of its own to review.');
    expect(await reviewFacts(s.refine)).toMatchObject({ kind: 'refine', blocked: refine.body.error });
    const improve = await startReview(s.improve);
    expect(improve.status).toBe(409);
    expect(improve.body.error).toBe('This session works on the production system, not on code to review.');
    expect(await reviewFacts(s.improve)).toMatchObject({ kind: 'improve', blocked: improve.body.error });
  });

  it('opens a check’s work, and never moves it into Review', async () => {
    const r = await startReview(s.check);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: workItemId, phase: 'review' });
    expect(await reviewFacts(s.check)).toMatchObject({ kind: 'check', blocked: null });
    // Sent back to Work: the check still only opens it.
    expect((await call(`/projects/${projectId}/work/${workItemId}/phase`, { method: 'POST', body: { to: 'work' } })).body.phase).toBe('work');
    const again = await startReview(s.check);
    expect(again.body).toMatchObject({ id: workItemId, phase: 'work' });
    // The work session moves it.
    expect((await startReview(s.work)).body).toMatchObject({ id: workItemId, phase: 'review' });
    expect(await reviewFacts(s.work)).toMatchObject({ kind: 'work' });
  });
});

describe('a project-folder session’s branch (K5)', () => {
  /** A New session in the project's folder that runs once on `branch` and commits there; the folder then goes back to staging. */
  async function folderSessionOn(branch: string, file: string) {
    git(root, 'checkout', '-q', '-b', branch);
    try {
      const sessionId = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout: 'main' } })).body.sessionId;
      await call(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: `work on ${branch}` } });
      await turn(sessionId);
      commit(root, file);
      return sessionId;
    } finally {
      git(root, 'checkout', '-q', 'staging');
    }
  }

  it('reviews the branch the session worked on, not the folder’s current one, without its uncommitted files', async () => {
    const sessionId = await folderSessionOn('feature-a', 'feature-a.ts');
    writeFileSync(join(root, 'loose.txt'), 'not feature-a’s\n');
    try {
      expect((await call(`/projects/${projectId}/git?session=${sessionId}&review=1`)).body.review).toMatchObject({ kind: 'other', branch: 'feature-a', aheadOfBase: 1, onBase: false, blocked: null });
      const item = (await call(`/projects/${projectId}/sessions/${sessionId}/review`, { method: 'POST' })).body;
      expect(item).toMatchObject({ phase: 'review', checkout: { kind: 'main', branch: 'feature-a' } });
      expect((await call(`/projects/${projectId}/work/${item.id}`)).body.git).toMatchObject({ branch: 'feature-a', ahead: 1, uncommitted: [], checkedOutInstead: 'staging' });
    } finally {
      execFileSync('rm', [join(root, 'loose.txt')]);
    }
  });

  it('refuses when that branch no longer exists, rather than measuring another (K-D5)', async () => {
    const sessionId = await folderSessionOn('feature-b', 'feature-b.ts');
    git(root, 'branch', '-q', '-D', 'feature-b');
    const blocked = 'The branch this session worked on, feature-b, no longer exists here.';
    expect((await call(`/projects/${projectId}/git?session=${sessionId}&review=1`)).body.review).toMatchObject({ kind: 'other', branch: 'feature-b', blocked });
    const r = await call(`/projects/${projectId}/sessions/${sessionId}/review`, { method: 'POST' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe(blocked);
  });
});

describe('a ticket’s work in the project’s folder (K6)', () => {
  const startWork = async (ticket: string, notes = '') => (await call(`/projects/${projectId}/tickets/${ticket}/work`, { method: 'POST', body: { checkout: 'main', notes } })).body;
  const firstMessage = (sessionId: string) => (factory.manager.get(sessionId).state.items.find((i) => i.kind === 'user') as { text: string }).text;
  const itemOf = (sessionId: string) => factory.work.bySession(projectId, sessionId);
  let eng44: string;

  it('asks Claude for the ticket’s branch, records it when the run ends, and keeps it after the folder moves on', async () => {
    const w = await startWork('ENG-44', 'BRANCH:me/eng-44-ticket-44');
    eng44 = w.sessionId;
    try {
      await turn(eng44);
      expect(firstMessage(eng44)).toContain('on its own branch, `me/eng-44-ticket-44`. Before you change any code, create it from `origin/staging` (`git switch -c me/eng-44-ticket-44 origin/staging`)');
      expect(await until(async () => ((await itemOf(eng44))?.checkout as { branch?: string } | undefined)?.branch, 'branch recorded')).toBe('me/eng-44-ticket-44');
      commit(root, 'eng-44.ts'); // Claude's work, on the branch
    } finally {
      git(root, 'checkout', '-q', 'staging');
    }
    // The folder moved on, and the session runs again there: the work keeps its branch.
    await run(eng44, 'anything else?');
    expect((await itemOf(eng44))!.checkout).toEqual({ kind: 'main', branch: 'me/eng-44-ticket-44' });
    const item = (await call(`/projects/${projectId}/sessions/${eng44}/review`, { method: 'POST' })).body;
    expect(item).toMatchObject({ phase: 'review', checkout: { kind: 'main', branch: 'me/eng-44-ticket-44' } });
    expect((await call(`/projects/${projectId}/work/${item.id}`)).body.git).toMatchObject({ branch: 'me/eng-44-ticket-44', ahead: 1, checkedOutInstead: 'staging' });
    // More work on the ticket goes back to that branch.
    const again = await startWork('ENG-44');
    await turn(again.sessionId);
    expect(again.workItemId).toBe(item.id);
    expect(firstMessage(again.sessionId)).toContain('on its own branch, `me/eng-44-ticket-44`. Before you change any code, switch to it (`git switch me/eng-44-ticket-44`)');
  });

  it('records nothing while the work stays on the base branch', async () => {
    const w = await startWork('ENG-45');
    await turn(w.sessionId);
    await new Promise((r) => setTimeout(r, 500)); // recording happens just after the run ends
    expect((await itemOf(w.sessionId))!.checkout).toEqual({ kind: 'main' });
    const r = await call(`/projects/${projectId}/sessions/${w.sessionId}/review`, { method: 'POST' });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('This session works on staging itself.');
  });

  it('never gives a branch to a second open piece of work (I9)', async () => {
    const w = await startWork('ENG-45');
    try {
      await turn(w.sessionId);
      await run(w.sessionId, 'BRANCH:me/eng-44-ticket-44'); // the third ticket's branch
      await new Promise((r) => setTimeout(r, 500));
      expect((await itemOf(w.sessionId))!.checkout).toEqual({ kind: 'main' });
      const r = await call(`/projects/${projectId}/sessions/${w.sessionId}/review`, { method: 'POST' });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('Another piece of work, “Third ticket”, is already on me/eng-44-ticket-44.');
    } finally {
      git(root, 'checkout', '-q', 'staging');
    }
  });
});

describe('paging (K3)', () => {
  it('fills a page with matching sessions when newer ones were started elsewhere', async () => {
    for (let i = 0; i < 3; i++) terminalSession(root, `newer ${i}`);
    // A fresh Vactory holds no session in memory, so only paging decides what is listed.
    await factory.close();
    await start();
    const all = (await list()).sessions;
    expect(all.slice(0, 3).map((x) => x.startedIn)).toEqual([undefined, undefined, undefined]);
    const matching = all.filter((x) => x.startedIn === 'tickets').map((x) => x.sessionId);
    expect(matching.length).toBeGreaterThan(2);
    const page = (await call(`/projects/${projectId}/sessions?limit=2&startedIn=tickets`)).body;
    expect(ids(page)).toEqual(matching.slice(0, 2));
    expect(page.hasMore).toBe(true);
    const whole = (await call(`/projects/${projectId}/sessions?limit=${matching.length}&startedIn=tickets`)).body;
    expect(ids(whole)).toEqual(matching);
    expect(whole.hasMore).toBe(false);
  });

  it('reports a session not in memory that needs the person (its recorded events) on every tab, and lists it only in its own (K2, K7)', async () => {
    // A hook asked a question in a refine session; Vactory has not opened that session since.
    appendFileSync(
      join(home, 'events', `${s.refine}.jsonl`),
      JSON.stringify({ version: 1, eventId: 'q1', sessionId: s.refine, componentId: 'policy', type: 'decision', operation: 'create', source: { kind: 'script' }, payload: { question: 'Refund?', options: [{ id: 'yes', label: 'Yes' }] } }) + '\n',
    );
    await factory.close();
    await start();
    const { needsYou, getState } = await clientStore();
    for (const tab of ['', 'tickets', 'review', 'monitor', 'improve']) {
      const page = (await call(`/projects/${projectId}/sessions?limit=500${tab ? `&startedIn=${tab}` : ''}`)).body;
      expect(page.waiting).toEqual([s.refine]);
      const row = page.sessions.find((x: any) => x.sessionId === s.refine);
      if (tab === '' || tab === 'tickets') expect(row).toMatchObject({ kind: 'refine', attention: 'decision' });
      else expect(row).toBeUndefined();
      // The amber dot on Sessions, until Vactory holds the session: its status then says it.
      const state = { ...getState(), projectId, sessions: page.sessions, sessionsWaiting: page.waiting, statuses: {} };
      expect(needsYou(state, projectId)).toBe(true);
      expect(needsYou({ ...state, statuses: { [s.refine]: { projectId, status: 'idle', attention: null, live: false } } }, projectId)).toBe(false);
    }
  });
});

describe('where a session was started (K7)', () => {
  const startedIn = async (id: string) => (await list()).sessions.find((x) => x.sessionId === id)?.startedIn;
  const post = async (path: string, body: object = {}) => {
    const r = await call(`/projects/${projectId}${path}`, { method: 'POST', body });
    expect(r.status).toBe(200);
    return r.body;
  };
  const inReview = async () => (await factory.work.get(projectId, workItemId)).phase === 'review' || (await post(`/work/${workItemId}/phase`, { to: 'review' }));

  it('Review: a follow-up, a reflection, and a finding investigated from there; Improve: the same observation investigated again', async () => {
    await inReview();
    const reflect = (await post(`/work/${workItemId}/reflect`, { skill: 'run-specs' })).sessionId;
    await turn(reflect);
    await post(`/work/${workItemId}/findings`, { text: 'Empty cart is not handled', source: 'human-review' });
    const finding = (await factory.work.get(projectId, workItemId)).findings.at(-1)!;
    const f = await post(`/work/${workItemId}/findings/${finding.id}/improve`);
    await turn(f.sessionId);
    const again = (await post(`/improve/observations/${f.observation.id}/investigate`)).sessionId;
    await turn(again);
    const followUp = (await post(`/work/${workItemId}/send-back`, { note: 'Handle the empty cart', newSession: true })).sessionId;
    await turn(followUp);
    expect([await startedIn(reflect), await startedIn(f.sessionId), await startedIn(followUp), await startedIn(again)]).toEqual(['review', 'review', 'review', 'improve']);
    // A reflection's title is not the ticket's, so its second line names it.
    expect(kindLabel((await list()).sessions.find((x) => x.sessionId === reflect))).toBe('Improve · ENG-42');
    // The note sent to the session that did the work leaves it where it was started.
    await inReview();
    const sent = (await post(`/work/${workItemId}/send-back`, { note: 'One more thing' })).sessionId;
    expect(sent).toBe(followUp);
    expect(await startedIn(s.work)).toBe('tickets');
  });

  it('only All: New session, also after Start Review, and a terminal session that joins a ticket’s work', async () => {
    const plain = (await post('/sessions', { checkout: 'worktree' })).sessionId;
    await run(plain, 'no ticket');
    expect(await startedIn(plain)).toBeUndefined();
    commit(((await factory.work.bySession(projectId, plain))!.checkout as { path: string }).path, 'plain.ts');
    await post(`/sessions/${plain}/review`);
    expect(await startedIn(plain)).toBeUndefined();

    const item = await factory.work.get(projectId, workItemId);
    const joined = terminalSession((item.checkout as { path: string }).path, 'in the ticket’s worktree');
    expect((await post(`/sessions/${joined}/review`)).id).toBe(workItemId);
    const row = (await list()).sessions.find((x) => x.sessionId === joined);
    expect(row).toMatchObject({ kind: 'work', about: { identifier: 'ENG-42' } });
    expect(row.startedIn).toBeUndefined();
  });

  it('only All: a session about a part of the production system', async () => {
    const { inventory } = (await call(`/projects/${projectId}/system`)).body;
    const skill = inventory.artifacts.find((a: any) => a.name === 'run-specs' || a.title === 'run-specs' || /run-specs/.test(a.path ?? ''));
    const id = (await post(`/system/artifacts/${encodeURIComponent(skill.id)}/session`, { intent: 'improve' })).sessionId;
    await turn(id);
    const row = (await list()).sessions.find((x) => x.sessionId === id);
    expect(row.kind).toBe('improve');
    expect(row.startedIn).toBeUndefined();
  });

  it('the page opens on All, and offers the others', async () => {
    const { SESSION_FILTERS, getState } = await clientStore();
    expect(getState().sessionFilter).toBe('all');
    expect(SESSION_FILTERS.map((f) => f.label)).toEqual(['All', 'Tickets', 'Review', 'Monitor', 'Improve']);
  });
});

describe('a ticket’s own list of sessions', () => {
  it('has those that refine it and every session of its work, and no others', async () => {
    // A ticket created from a session does not make the session the ticket's.
    expect((await call(`/projects/${projectId}/tickets`, { method: 'POST', body: { id: randomUUID(), team: 'ENG', title: 'Found on the way', assignToMe: true, source: { kind: 'session', sessionId: s.folder } } })).status).toBe(200);
    const links = (await call(`/projects/${projectId}/tickets/sessions`)).body as any[];
    const purpose = (id: string) => links.filter((l) => l.sessionId === id && l.identifier === 'ENG-42').map((l) => l.purpose);
    expect([s.refine, s.work, s.check].map(purpose)).toEqual([['refine'], ['work'], ['check']]);
    expect(links.filter((l) => l.identifier === 'ENG-42').map((l) => l.purpose)).toEqual(expect.arrayContaining(['improve', 'follow-up']));
    for (const id of [s.improve, s.terminal, s.folder]) expect(links.some((l) => l.sessionId === id)).toBe(false);
  });
});
