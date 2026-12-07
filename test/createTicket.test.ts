/**
 * Creating tickets, drafting them with the create-ticket skill, and editing a title
 * (docs/plans/create-tickets.md, T1 to T8).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ServerMessage } from '../shared/api';
import { draftsIn, replyRef, type NewTicketDraft } from '../shared/newTicketDraft';
import { CREATE_SKILL, groupTickets, type TicketSource } from '../shared/tickets';
import type { WorkItem } from '../shared/work';
import { createFactory } from '../server/app';
import { buildArgs, StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { LinearClient } from '../server/linearClient';
import { inert } from '../server/reviewPrompts';
import { MemorySecret } from '../server/secrets';
import { parseTicketDraft } from '../server/ticketPrompts';
import { fakeLinear, GOOD_KEY, issue, TINY_PNG } from './fake-linear';
import { apiClient, commit, draftPrompts, FAKE_CLAUDE, git, gitRepo, launches, tempDir, waitFor } from './helpers';

// Real git, worktrees and Claude Code stand-ins: slower than unit tests, more so with the whole suite running.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const TURN = 30_000;
const PORT = 4390;
let dir: string;
let root: string;
let factory: Awaited<ReturnType<typeof createFactory>>;
let projectId: string;
let linear: ReturnType<typeof fakeLinear>;
const call = apiClient(PORT, () => factory.token);
const log = () => launches(process.env.FAKE_CLAUDE_LOG!);
const lastPrompt = () => draftPrompts(process.env.FAKE_CLAUDE_LOG!).at(-1)!;
const turnOf = (sessionId: string) => waitFor(() => factory.manager.get(sessionId).state.lastTurn, TURN, 'turn');
const ops = (name: string) => linear.state.operations.filter((o) => o.name === name);

const skill = (name: string, description: string, at = root) => {
  mkdirSync(join(at, '.claude', 'skills', name), { recursive: true });
  writeFileSync(join(at, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nDo it.\n`);
};

async function startWork(identifier: string, checkout: 'worktree' | 'main' = 'worktree') {
  const r = await call(`/projects/${projectId}/tickets/${identifier}/work`, { method: 'POST', body: { checkout } });
  expect(r.status).toBe(200);
  await turnOf(r.body.sessionId);
  return r.body as { sessionId: string; workItemId: string };
}
const items = async () => (await call(`/projects/${projectId}/work`)).body as WorkItem[];
const itemOf = async (id: string) => (await items()).find((i) => i.id === id)!;
const titleOf = async (sessionId: string) => (await call(`/projects/${projectId}/sessions?limit=50`)).body.sessions.find((s: any) => s.sessionId === sessionId)?.title as string;

beforeAll(async () => {
  dir = tempDir();
  const home = join(dir, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  root = gitRepo(dir).root;
  skill('create-ticket', 'Creates a Linear ticket.');
  skill('review-ticket', 'Review a Linear ticket before work starts.');
  skill('run-specs', 'Run the specs and verify the change.');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'skills');
  git(root, 'push', '-q', 'origin', 'staging');
  linear = fakeLinear();
  linear.state.issues.push(...[1, 2, 3, 4, 5, 6, 7].map((n) => issue(n)));
  linear.state.teams = [{ key: 'ENG', name: 'Engineering', description: 'Core systems' }, { key: 'OPS', name: 'Operations' }, { key: 'OLD', name: 'Old Team', description: 'Closed', retiredAt: '2026-09-23T00:00:00.000Z' }];
  linear.state.projects = { ENG: [{ id: 'proj-2', name: 'Upgrade', type: 'started' }, { id: 'proj-1', name: 'Bug bash', type: 'planned' }, { id: 'proj-3', name: 'Old', type: 'completed' }] };
  factory = await createFactory({ port: PORT, home, eventsDir: join(home, 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE), linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch } });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
  projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
});
afterAll(async () => {
  await factory.close();
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('editing a title', () => {
  it('saves one line, only on top of the title it was edited from', async () => {
    expect((await call('/tickets/ENG-1', { method: 'PATCH', body: { title: '  Rounding\n in checkout ', base: 'Ticket 1' } })).body.title).toBe('Rounding in checkout');
    const before = ops('VactoryUpdateTicket').length;
    expect((await call('/tickets/ENG-1', { method: 'PATCH', body: { title: 'Mine', base: 'Ticket 1' } })).status).toBe(409);
    expect((await call('/tickets/ENG-1', { method: 'PATCH', body: { title: '  ', base: 'Rounding in checkout' } })).status).toBe(400);
    expect((await call('/tickets/ENG-1', { method: 'PATCH', body: { title: 'Both', description: 'at once', base: '' } })).status).toBe(400);
    expect(ops('VactoryUpdateTicket')).toHaveLength(before);
    expect(linear.state.issues[0]).toMatchObject({ title: 'Rounding in checkout', description: '' });
  });

  it('keeps work on a ticket together when it is renamed, in Vactory or in Linear (T6)', async () => {
    const first = await startWork('ENG-2');
    const before = await itemOf(first.workItemId);
    await call('/tickets/ENG-2', { method: 'PATCH', body: { title: 'Totals are rounded wrong', base: 'Ticket 2' } });
    const second = await startWork('ENG-2');
    linear.rename(linear.state.issues[1], 'Cents go missing');
    const third = await startWork('ENG-2');
    expect([second.workItemId, third.workItemId]).toEqual([first.workItemId, first.workItemId]);
    const item = await itemOf(first.workItemId);
    expect(item.sessions).toHaveLength(3);
    expect(item.checkout).toEqual(before.checkout);
    expect(git(root, 'worktree', 'list').split('\n').filter((l) => l.includes('eng-2'))).toHaveLength(1);
    // Work in the project's folder is found by its ticket too, and keeps to itself.
    const folder = await startWork('ENG-2', 'main');
    expect(folder.workItemId).not.toBe(first.workItemId);
    linear.rename(linear.state.issues[1], 'Cents go missing again');
    expect((await startWork('ENG-2', 'main')).workItemId).toBe(folder.workItemId);
  });

  it('shows the new title on open work, its sessions and prompts; branches and finished work keep theirs (T7)', async () => {
    const refine = (await call(`/projects/${projectId}/tickets/ENG-3/refine`, { method: 'POST', body: { skill: 'review-ticket' } })).body;
    await turnOf(refine.sessionId);
    const finished = await startWork('ENG-3');
    expect((await call(`/projects/${projectId}/work/${finished.workItemId}/close`, { method: 'POST', body: {} })).status).toBe(200);
    const open = await startWork('ENG-3');
    expect(open.workItemId).not.toBe(finished.workItemId);
    const before = await itemOf(open.workItemId);
    expect(await titleOf(open.sessionId)).toBe('ENG-3 · Ticket 3');

    // Renamed in Linear: the next time Vactory reads it, also only as part of a list, its copies follow.
    linear.rename(linear.state.issues[2], 'Export writes its file twice');
    await call('/tickets?scope=unassigned');
    const after = await itemOf(open.workItemId);
    expect(after).toMatchObject({ title: 'Export writes its file twice', ticket: { title: 'Export writes its file twice', branchName: before.ticket!.branchName }, checkout: before.checkout, updatedAt: before.updatedAt });
    expect(await titleOf(open.sessionId)).toBe('ENG-3 · Export writes its file twice');
    expect(await titleOf(refine.sessionId)).toBe('ENG-3 · Export writes its file twice');
    expect((await itemOf(finished.workItemId)).title).toBe('Ticket 3');
    expect(await titleOf(finished.sessionId)).toBe('ENG-3 · Ticket 3');

    // What Claude is told about the work uses it as well.
    if (before.checkout.kind !== 'worktree') throw new Error('expected a worktree');
    commit(before.checkout.path, 'a.txt');
    await call(`/projects/${projectId}/sessions/${open.sessionId}/review`, { method: 'POST' });
    const check = await call(`/projects/${projectId}/work/${open.workItemId}/checks`, { method: 'POST', body: { skill: 'run-specs' } });
    const sessionId = check.body.sessionId ?? check.body.item?.checks.at(-1).sessionId ?? check.body.checks?.at(-1).sessionId;
    await turnOf(sessionId);
    const asked = factory.manager.get(sessionId).state.items.find((i) => i.kind === 'user') as { text: string };
    expect(asked.text).toContain('Export writes its file twice');
    expect(asked.text).not.toContain('Ticket 3');
  });
});

const newTicket = (b: Record<string, unknown> = {}) => ({ id: randomUUID(), team: 'ENG', title: 'Export writes its file twice', description: '## Problem\nTwice.', assignToMe: true, ...b });
const create = (b: Record<string, unknown>) => call(`/projects/${projectId}/tickets`, { method: 'POST', body: b });
const draft = (b: Record<string, unknown>) => call(`/projects/${projectId}/tickets/draft`, { method: 'POST', body: b });
const created = async () => (await call(`/projects/${projectId}/tickets/created`)).body as { identifier: string; source: TicketSource }[];
const shapeOf = (g: ReturnType<typeof groupTickets>) => g.first.map((x) => x.name);
const withId = (id: string) => linear.state.issues.filter((i) => i.id === id);

describe('creating a ticket', () => {
  it('offers the teams that take tickets, the usual one, and the team’s open projects', async () => {
    const teams = [{ key: 'ENG', name: 'Engineering', description: 'Core systems' }, { key: 'OPS', name: 'Operations' }];
    expect((await call(`/projects/${projectId}/tickets/new`)).body).toEqual({ teams, canGenerate: true });
    // Nothing created yet: no usual team. Then the one most of my own tickets are in, never a retired one.
    expect((await call(`/projects/${projectId}/tickets/new?usual=1`)).body.usual).toBeUndefined();
    const mine = { creator: { name: 'Me Myself' } };
    linear.state.issues.push(issue(50, { ...mine, team: { key: 'OPS', name: 'Operations' } }), issue(51, { ...mine, team: { key: 'OPS', name: 'Operations' } }), issue(52, mine));
    expect((await call(`/projects/${projectId}/tickets/new?usual=1`)).body.usual).toBe('OPS');
    linear.state.issues.push(...[53, 54, 55].map((n) => issue(n, { ...mine, team: { key: 'OLD', name: 'Old Team' } })));
    expect((await call(`/projects/${projectId}/tickets/new?usual=1`)).body.usual).toBeUndefined();
    linear.state.issues = linear.state.issues.filter((i) => Number(i.identifier.split('-')[1]) < 50);
    expect((await call('/linear/teams/ENG/projects')).body).toEqual([{ id: 'proj-1', name: 'Bug bash' }, { id: 'proj-2', name: 'Upgrade' }]);
    expect((await call('/linear/teams/..%2Fx/projects')).status).toBe(400);
  });

  it('creates exactly what the form had (T1)', async () => {
    const t = newTicket({ team: 'ENG', project: 'proj-1', title: ' Export writes\nits file twice ' });
    const r = await create(t);
    expect(r.body).toMatchObject({ existed: false, ticket: { id: t.id, title: 'Export writes its file twice', description: t.description, team: { key: 'ENG' }, assignee: { id: 'user-me' }, project: { name: 'Bug bash' }, state: { name: 'Backlog' } } });
    // In my list at once, marked as mine and new, which is how the page shows it whatever its status is.
    const listed = (await call('/tickets?scope=mine')).body.tickets.find((x: any) => x.id === t.id);
    expect(listed).toMatchObject({ creatorId: 'user-me', createdAt: expect.any(String), state: { name: 'Backlog' } });
    expect(shapeOf(groupTickets([listed], 'user-me'))).toEqual(['New']);
    expect(ops('VactoryCreateTicket').at(-1)!.variables.input).toEqual({ id: t.id, teamId: 'team-eng', title: 'Export writes its file twice', description: t.description, assigneeId: 'user-me', projectId: 'proj-1' });
    const unassigned = newTicket({ assignToMe: false, team: 'OPS' });
    expect((await create(unassigned)).body.ticket).toMatchObject({ assignee: null, team: { key: 'OPS' } });
    expect(await created()).toEqual([]); // from nothing in particular
  });

  it('refuses a retired or unknown team, an empty title and an id that is not a UUID, and sends Linear nothing', async () => {
    const before = ops('VactoryCreateTicket').length;
    expect((await create(newTicket({ team: 'OLD' }))).body.error).toMatch(/retired/);
    expect((await create(newTicket({ team: 'NOPE' }))).status).toBe(400);
    expect((await create(newTicket({ title: ' ' }))).body.error).toContain('Write a title');
    expect((await create(newTicket({ id: 'issue-1' }))).status).toBe(400);
    expect((await create(newTicket({ stateId: 'x' }))).status).toBe(400);
    expect(ops('VactoryCreateTicket')).toHaveLength(before);
  });

  it('makes one ticket from one draft: clicked twice, the answer lost, or tried again later (T2)', async () => {
    // Two clicks while Linear is slow: one request to create, whatever Linear would do with a second.
    const twice = newTicket();
    const before = ops('VactoryCreateTicket').length;
    const slow = new LinearClient(new MemorySecret(GOOD_KEY), async (u, i) => {
      await new Promise((r) => setTimeout(r, 50));
      return linear.fetch(u, i);
    });
    const [a, b] = await Promise.all([slow.create(twice), slow.create(twice)]);
    expect(a.ticket.identifier).toBe(b.ticket.identifier);
    expect(ops('VactoryCreateTicket')).toHaveLength(before + 1);
    expect((await create(twice)).body.ticket.identifier).toBe(a.ticket.identifier);
    expect(withId(twice.id)).toHaveLength(1);

    const lost = newTicket({ title: 'Lost answer' });
    linear.state.loseNextAnswer = true;
    expect(await create(lost)).toMatchObject({ status: 200, body: { existed: false, ticket: { title: 'Lost answer' } } });
    // Later, for example after a restart: the ticket as it is, and the page is told that it was there already.
    expect(await create({ ...lost, title: 'Edited since' })).toMatchObject({ status: 200, body: { existed: true, ticket: { title: 'Lost answer' } } });
    expect(withId(lost.id)).toHaveLength(1);

    const down = newTicket();
    linear.state.unreachable = true;
    expect((await create(down)).status).toBe(502);
    linear.state.unreachable = false;
    expect(withId(down.id)).toHaveLength(0);
    expect((await create(down)).body.existed).toBe(false);
  });

  it('says that trying again is safe when Linear can no longer be asked whether it made the ticket', async () => {
    const t = newTicket();
    const fetch = linear.fetch;
    let asked = 0;
    const client = new LinearClient(new MemorySecret(GOOD_KEY), async (u, i) => {
      const query = String(JSON.parse(String(i?.body)).query);
      if (query.includes('issueCreate')) linear.state.loseNextAnswer = true;
      if (query.startsWith('query VactoryTicket(') && ++asked === 2) throw new TypeError('fetch failed');
      return fetch(u, i);
    });
    await expect(client.create(t)).rejects.toThrow(/will not be created twice/);
    expect(await client.create(t)).toMatchObject({ existed: true });
    expect(withId(t.id)).toHaveLength(1);
  });
});

describe('Generate', () => {
  it('drafts with the skill, in plan mode, keeping nothing, with no tool that reaches Linear, and creates nothing (T1)', async () => {
    const [launchesBefore, creates] = [log().length, ops('VactoryCreateTicket').length];
    const r = await draft({ prompt: 'the export writes twice', team: 'ENG' });
    expect(r.body).toEqual({ title: 'BE - Export writes its file twice', description: '## Problem\nThe file is written twice.\n\n```rb\nexport!\n```\n\n## Desired outcome\nOnce.' });
    const l = log().slice(launchesBefore);
    expect(l).toHaveLength(1);
    expect(l[0].args).toEqual(expect.arrayContaining(['--no-session-persistence', '--strict-mcp-config', '--permission-mode', 'plan']));
    expect(l[0].args).not.toContain('--fork-session');
    expect(l[0].cwd).toBe(root);
    // My own words as I wrote them; the teams that take tickets, and which one the form is on.
    const asked = lastPrompt();
    expect(asked.startsWith(`/${CREATE_SKILL}\n`)).toBe(true);
    expect(asked).toContain('in my words:\nthe export writes twice\n');
    expect(asked).toContain('- ENG: Engineering (Core systems) [the form is on this team]\n- OPS: Operations\n');
    expect(asked).not.toContain('OLD');
    // A prompt for permission is declined: nobody is there to allow it.
    expect((await draft({ prompt: 'ANSWER:permission' })).body.title).toBe('deny');
    expect(ops('VactoryCreateTicket')).toHaveLength(creates);
  });

  it('leaves MCP servers on for sessions and for the System screen, which asks about them', async () => {
    for (const x of log()) expect(x.args.includes('--strict-mcp-config')).toBe(x.args.includes('--no-session-persistence'));
    // A project with no session running: System starts Claude Code for a moment to ask.
    const quiet = join(dir, 'quiet');
    mkdirSync(quiet);
    const id = (await call('/projects', { method: 'POST', body: { path: quiet } })).body.id;
    const before = log().length;
    const r = await call(`/projects/${id}/system/effective`, { method: 'POST', body: { allowProbe: true } });
    expect(JSON.stringify(r.body.effective)).toContain('docs');
    const probes = log().slice(before);
    expect(probes).toHaveLength(1);
    expect(probes[0].args).toContain('--no-session-persistence');
    expect(probes[0].args).not.toContain('--strict-mcp-config');
  });

  it('gives Claude the attached files, and tells it whether the ticket gets them', async () => {
    const big = Buffer.concat([TINY_PNG, Buffer.alloc(2 * 1024 * 1024)]).toString('base64'); // more than an ordinary request may carry
    const attachments = [{ kind: 'image', name: 'shot.png', mediaType: 'image/png', data: big }, { kind: 'text', name: 'worker @.env.log', text: 'boom' }];
    const r = await draft({ attachments, filesInTicket: true });
    expect(r.body.title).toBe('BE - Export writes its file twice');
    const asked = lastPrompt();
    expect(asked).toContain(`Use the ${CREATE_SKILL} skill`); // a message with files does not run /name by itself
    expect(asked).toContain('[image:base64:image/png] [document:text:text/plain:worker @.env.log]');
    expect(asked).toContain('Files I attached to this message: shot.png, worker \\@.env.log.');
    expect(asked).toContain('The ticket gets them too');
    await draft({ attachments: [attachments[1]] });
    expect(lastPrompt()).toContain('The ticket does not get them');
    expect((await draft({ attachments: [{ kind: 'image', name: 'x', mediaType: 'image/png', data: Buffer.from('no').toString('base64') }] })).status).toBe(400);
  });

  it('sends what is in the form already, so a draft builds on it (T5)', async () => {
    await draft({ prompt: 'see @notes.md', title: 'Mine @x', description: 'First line\n@.env', team: 'ENG' });
    expect(lastPrompt()).toContain('in my words:\nsee @notes.md\n'); // a file I name is one I mean
    expect(lastPrompt()).toContain('Title: Mine \\@x\nDescription:\n   > First line\n   > \\@.env');
  });

  it('only suggests another team that takes tickets, and never changes the team itself (T3)', async () => {
    expect((await draft({ prompt: 'ANSWER:team-OPS', team: 'ENG' })).body.team).toEqual({ key: 'OPS', name: 'Operations', reason: 'it is about the servers' });
    for (const key of ['OLD', 'NOPE', 'ENG']) expect((await draft({ prompt: `ANSWER:team-${key}`, team: 'ENG' })).body.team).toBeUndefined();
    const teams = [{ key: 'ENG', name: 'Engineering' }, { key: 'OPS', name: 'Operations' }];
    // The blocks in another order: the team's is still not part of the description.
    const text = '```ticket-title\nT\n```\n```ticket-body\nB\n```\n```ticket-team\nops - servers\n```';
    expect(parseTicketDraft(text, teams, 'ENG')).toEqual({ title: 'T', description: 'B', team: { key: 'OPS', name: 'Operations', reason: 'servers' } });
    expect((await draft({ prompt: 'ANSWER:prose' })).body).toEqual({ raw: 'I would call it: the file is written twice.' });
  });

  it('asks for something to go by, and for the skill', async () => {
    expect((await draft({})).status).toBe(400);
    const plain = join(dir, 'plain');
    mkdirSync(plain, { recursive: true });
    const other = (await call('/projects', { method: 'POST', body: { path: plain } })).body.id;
    expect((await call(`/projects/${other}/tickets/new`)).body.canGenerate).toBe(false);
    const r = await call(`/projects/${other}/tickets/draft`, { method: 'POST', body: { prompt: 'x' } });
    expect([r.status, r.body.error]).toEqual([409, expect.stringContaining(CREATE_SKILL)]);
  });
});

describe('Generate from a session', () => {
  const session = async (text: string, checkout: 'worktree' | 'main' = 'main') => {
    const r = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout } })).body as { sessionId: string };
    if (text) await call(`/sessions/${r.sessionId}/messages`, { method: 'POST', body: { text } });
    return r.sessionId;
  };
  const transcripts = () => execFileSync('find', [process.env.CLAUDE_CONFIG_DIR!, '-name', '*.jsonl'], { encoding: 'utf8' }).trim().split('\n').sort();

  it('drafts in a copy, while the session works on: it is not stopped, changed or sent anything (T4)', async () => {
    const id = await session('hello');
    await turnOf(id);
    await call(`/sessions/${id}/messages`, { method: 'POST', body: { text: 'SLOW please' } });
    const entry = factory.manager.get(id);
    await waitFor(() => entry.state.items.filter((i) => i.kind === 'user').length === 2 && entry.state.items.some((i) => i.kind === 'text' && i.streaming), TURN, 'streaming');
    const [pid, files, before] = [entry.proc!.pid, transcripts(), log().length];
    const r = await draft({ source: { kind: 'session', sessionId: id }, quote: 'It writes the file twice. @secrets.env', team: 'ENG' });
    expect(r.body.title).toBe('BE - Export writes its file twice');
    expect(lastPrompt()).toContain('our conversation before this message');
    expect(lastPrompt()).toContain('   > It writes the file twice. \\@secrets.env');
    const l = log().slice(before);
    expect(l).toHaveLength(1);
    const own = l[0].args[l[0].args.indexOf('--session-id') + 1];
    expect(l[0].args.join(' ')).toContain(`--resume ${id} --fork-session --session-id ${own}`);
    expect(own).not.toBe(id);
    expect(l[0].args).toEqual(expect.arrayContaining(['--no-session-persistence', '--strict-mcp-config', '--permission-mode', 'plan']));
    expect(entry.proc!.pid).toBe(pid);
    expect(entry.state.items.filter((i) => i.kind === 'user')).toHaveLength(2);
    expect(transcripts()).toEqual(files);
    await waitFor(() => entry.state.lastTurn && !entry.state.items.some((i) => i.kind === 'text' && i.streaming), TURN, 'its own turn');
    expect(entry.state.items.filter((i) => i.kind === 'text').at(-1)).toMatchObject({ text: expect.stringMatching(/ten\s*$/) });
  });

  it('runs where the session works, or in the project’s folder once its worktree is gone', async () => {
    const id = await session('hello', 'worktree');
    await turnOf(id);
    const wt = factory.manager.get(id).state.info!.cwd!;
    expect((await draft({ source: { kind: 'session', sessionId: id } })).status).toBe(200);
    expect(log().at(-1)!.cwd).toBe(wt);
    await call(`/sessions/${id}/stop`, { method: 'POST' });
    git(root, 'worktree', 'remove', '--force', '--force', wt);
    expect((await draft({ source: { kind: 'session', sessionId: id } })).status).toBe(200);
    expect(log().at(-1)!.cwd).toBe(root);
  });

  it('refuses a session that has not run, or is another project’s', async () => {
    const before = log().length;
    expect((await draft({ source: { kind: 'session', sessionId: await session('') } })).status).toBe(409);
    const id = await session('hello');
    await turnOf(id);
    const elsewhere = join(dir, 'elsewhere');
    skill(CREATE_SKILL, 'Creates a Linear ticket.', elsewhere);
    const other = (await call('/projects', { method: 'POST', body: { path: elsewhere } })).body.id;
    const r = await call(`/projects/${other}/tickets/draft`, { method: 'POST', body: { source: { kind: 'session', sessionId: id } } });
    expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('has not run in this project')]);
    expect((await draft({ source: { kind: 'session', sessionId: '../../etc' } })).status).toBe(400);
    expect(log()).toHaveLength(before + 1); // only the session itself
    expect(() => buildArgs({ cwd: '/p', sessionId: id, resume: false, forkFrom: '--model' })).toThrow(/Invalid session/);
  });

  it('remembers which session a ticket came from, without changing what the session is (K1)', async () => {
    const work = await startWork('ENG-5');
    const kindOf = async () => (await call(`/projects/${projectId}/sessions?limit=50`)).body.sessions.find((s: any) => s.sessionId === work.sessionId);
    const stored = async () => structuredClone(await factory.work.get(projectId, work.workItemId));
    const [before, item] = [await kindOf(), await stored()];
    const t = newTicket();
    const source = { kind: 'session', sessionId: work.sessionId };
    await create({ ...t, source });
    await create({ ...t, source }); // tried again: still one record
    const mine = (await created()).filter((c) => c.source.kind === 'session' && c.source.sessionId === work.sessionId);
    expect(mine).toEqual([{ ticketId: t.id, identifier: withId(t.id)[0].identifier, source, createdAt: expect.any(String) }]);
    expect(await kindOf()).toMatchObject({ kind: 'work', title: before.title, about: before.about });
    expect(await stored()).toEqual(item);
    const links = (await call(`/projects/${projectId}/tickets/sessions`)).body;
    expect(links.filter((l: any) => l.sessionId === work.sessionId)).toHaveLength(1);
    // Nothing of the conversation is kept with it.
    expect(Object.keys(JSON.parse(readFileSync(join(dir, 'home', 'tickets', `${projectId}.json`), 'utf8')).created[0]).sort()).toEqual(['createdAt', 'identifier', 'source', 'ticketId']);
  });
});

describe('drafts', () => {
  const kept = async (c = call) => (await c('/ticket-drafts')).body as Record<string, NewTicketDraft>;
  const keep = (key: string, d: NewTicketDraft | null, p = projectId) => call(`/projects/${p}/ticket-drafts`, { method: 'PUT', body: { key, draft: d } });
  const typed = (b: Partial<NewTicketDraft> = {}): NewTicketDraft => ({ id: randomUUID(), projectId, prompt: '', title: 'Typed', description: '', team: 'ENG', project: '', assignToMe: true, ...b });
  const ask = async (text: string) => {
    const { sessionId } = (await call(`/projects/${projectId}/sessions`, { method: 'POST', body: { checkout: 'main' } })).body as { sessionId: string };
    await call(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text } });
    await turnOf(sessionId);
    return sessionId;
  };
  const of = (all: Record<string, NewTicketDraft>, sessionId: string) => Object.values(all).filter((d) => d.source?.kind === 'session' && d.source.sessionId === sessionId);
  const settled = async <T,>(read: () => Promise<T>, ok: (v: T) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const v = await read();
      if (ok(v)) return v;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('did not settle');
  };
  const lastText = (sessionId: string) => factory.manager.get(sessionId).state.items.filter((i) => i.kind === 'text').at(-1)!;

  it('are kept as they are, however unfinished, in their own project, and every page is told', async () => {
    const told: ServerMessage[] = [];
    const off = factory.manager.onGlobal((m) => m.type === 'drafts' && told.push(m));
    const d = typed({ title: '', prompt: 'x'.repeat(900_000), description: 'é'.repeat(300_000), files: ['a.png'], other: { title: 'Before', description: '' }, tried: { title: 'a', description: 'b', team: 'ENG', files: '' } });
    expect((await keep(`${projectId}/new`, d)).status).toBe(200);
    expect((await kept())[`${projectId}/new`]).toEqual(d);
    expect((await keep(`${projectId}/new`, null)).status).toBe(200);
    expect(await kept()).toEqual({});
    expect(told).toHaveLength(2);
    await keep(`${projectId}/new`, null); // nothing there: nothing to tell
    expect(told).toHaveLength(2);
    off();
    expect((await keep('other/new', typed())).status).toBe(400);
    expect((await keep('__proto__', null)).status).toBe(400);
    expect((await keep(`${projectId}/new`, typed({ projectId: 'other' }))).status).toBe(400);
    expect((await keep(`${projectId}/new`, typed({ id: 'x' }))).status).toBe(400);
    expect(await kept()).toEqual({});
  });

  it('come from a session’s reply, with no page open, and nothing reaches Linear (T1, T9)', async () => {
    const before = linear.state.operations.length;
    const id = await ask('PUT_IN_DRAFTS TWO');
    const found = await settled(async () => of(await kept(), id), (x) => x.length === 2);
    expect(found.map((d) => d.title)).toEqual(['BE - Export writes its file twice', 'Web - Says nothing']);
    expect(found[0]).toMatchObject({ projectId, description: '## Problem\nTwice.\n\n```\nexport!\n```', byClaude: true, team: '', suggested: { key: 'OPS', reason: 'the servers' }, from: 'Session “PUT_IN_DRAFTS TWO”' });
    expect(linear.state.operations).toHaveLength(before);
    // Created from the form, the ticket is the session's, and this reply's.
    const t = await create(newTicket({ id: found[0].id, title: found[0].title, source: found[0].source }));
    expect(t.body.ticket.id).toBe(found[0].id);
    expect((await created())[0].source).toEqual(found[0].source);
    // And it can be drafted again, from a copy of the session.
    expect((await draft({ source: found[1].source, title: found[1].title })).status).toBe(200);
  });

  it('do not come from an example of the format, or from Generate', async () => {
    const before = Object.keys(await kept()).length;
    await ask('PUT_IN_DRAFTS EXAMPLE');
    await draft({ prompt: 'the export writes twice' });
    await new Promise((r) => setTimeout(r, 200));
    expect(Object.keys(await kept())).toHaveLength(before);
  });

  it('survive a restart, and one that was discarded does not come back when its session is read or continued (T9)', async () => {
    const [stays, goes] = [await ask('PUT_IN_DRAFTS'), await ask('PUT_IN_DRAFTS')];
    const all = await settled(kept, (x) => of(x, stays).length === 1 && of(x, goes).length === 1);
    await keep(Object.keys(all).find((k) => k.includes(goes))!, null);
    const live = lastText(stays);
    await factory.close();
    const home = join(dir, 'home');
    factory = await createFactory({ port: PORT, home, eventsDir: join(home, 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE), linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch } });
    await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
    const p = factory.store.getProject(projectId);
    for (const id of [stays, goes]) await factory.manager.load(p, id);
    // The conversation as read again names the same draft, so the page finds it.
    const again = lastText(stays);
    if (live.kind !== 'text' || again.kind !== 'text') throw new Error('expected text');
    expect(of(await kept(), stays)[0].source).toMatchObject({ reply: replyRef(again.messageId, draftsIn(again.text)[0]) });
    expect(again.messageId).toBe(live.messageId);
    await call(`/sessions/${goes}/messages`, { method: 'POST', body: { text: 'thanks' } });
    await turnOf(goes);
    await new Promise((r) => setTimeout(r, 200));
    const after = await kept();
    expect([of(after, stays).length, of(after, goes).length]).toEqual([1, 0]);
  });
});

describe('Generate from a finding or an observation', () => {
  it('sends the finding with its file and work, from the work’s checkout, and leaves its status to me', async () => {
    const w = await startWork('ENG-6');
    const item = await itemOf(w.workItemId);
    if (item.checkout.kind !== 'worktree') throw new Error('expected a worktree');
    commit(item.checkout.path, 'b.txt');
    await call(`/projects/${projectId}/sessions/${w.sessionId}/review`, { method: 'POST' });
    await call(`/projects/${projectId}/work/${item.id}/findings`, { method: 'POST', body: { text: 'Exports also drop rows.\n@.env says why', source: 'human-review', file: 'b.txt' } });
    const f = (await itemOf(item.id)).findings[0];
    const source = { kind: 'finding', workItemId: item.id, findingId: f.id };
    expect((await draft({ source })).status).toBe(200);
    expect(lastPrompt()).toContain(`A finding from reviewing finished work.\nThe work it was found in: Ticket 6 (ENG-6, https://linear.app/acme/issue/ENG-6)\nFile: b.txt\n   > Exports also drop rows.\n   > \\@.env says why`);
    expect(log().at(-1)).toMatchObject({ cwd: item.checkout.path, args: expect.arrayContaining(['--strict-mcp-config']) });
    expect(log().at(-1)!.args).not.toContain('--fork-session');
    await create({ ...newTicket(), source });
    expect((await created())[0].source).toEqual(source);
    expect((await itemOf(item.id)).findings[0]).toEqual(f);
    expect((await draft({ source: { ...source, findingId: 'nope' } })).status).toBe(404);
  });

  it('sends an observation with its evidence, a cause marked as a hypothesis', async () => {
    const o = (await call(`/projects/${projectId}/improve/observations`, { method: 'POST', body: { title: 'Wrong command again', evidence: 'See @log.txt', investigation: { cause: 'Maybe the README' } } })).body;
    expect((await draft({ source: { kind: 'observation', observationId: o.id } })).status).toBe(200);
    expect(lastPrompt()).toContain('What was observed:\n   > Wrong command again\n\nEvidence:\n   > See \\@log.txt\n\nPossible cause (a hypothesis):\n   > Maybe the README');
    expect((await draft({ source: { kind: 'observation', observationId: 'nope' } })).status).toBe(404);
  });
});

describe('quoted text (T8)', () => {
  it('attaches no files: Claude Code would replace @path with the file, also in a quote', () => {
    expect(inert('see @.env and (@x) and "@y", a@b.com, \\@z\n@start')).toBe('see \\@.env and (\\@x) and "\\@y", a@b.com, \\@z\n\\@start');
    expect(inert(inert('@a @b'))).toBe('\\@a \\@b');
  });
});
