/**
 * A ticket's comments as Linear's threads, posting one at most once, and the ticket's latest session
 * (docs/plans/ticket-comments.md, I2, I4, I5, I6).
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveStatus } from '../shared/session';
import { commentThreads, type LatestTicketSession, type TicketComment, type TicketDetail } from '../shared/tickets';
import { createFactory } from '../server/app';
import { findTranscript, lastReplyText } from '../server/claude/transcripts';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { MemorySecret } from '../server/secrets';
import { comment, fakeLinear, GOOD_KEY, issue } from './fake-linear';
import { apiClient, FAKE_CLAUDE, git, gitRepo, tempDir, waitFor } from './helpers';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const PORT = 4388;
let dir: string;
let root: string;
let factory: Awaited<ReturnType<typeof createFactory>>;
let projectId: string;
let linear: ReturnType<typeof fakeLinear>;
const call = apiClient(PORT, () => factory.token);
const posts = () => linear.state.operations.filter((o) => o.name === 'VactoryComment');
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

beforeAll(async () => {
  dir = tempDir();
  const home = join(dir, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  root = gitRepo(dir).root;
  mkdirSync(join(root, '.claude', 'skills', 'review-ticket'), { recursive: true });
  writeFileSync(join(root, '.claude', 'skills', 'review-ticket', 'SKILL.md'), '---\nname: review-ticket\ndescription: Review a Linear ticket.\n---\nDo it.\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'skill');
  linear = fakeLinear();
  linear.state.issues.push(
    // Linear returns the newest first.
    issue(1, {
      comments: {
        nodes: [
          comment('reply-2', { createdAt: at(5), parent: { id: 'root-a' }, user: { id: 'user-me', name: 'Me Myself' } }),
          comment('slack', { createdAt: at(4), user: null, externalUser: { name: 'Lee Long', displayName: 'Lee' }, botActor: { name: 'Slack', subType: 'slack' } }),
          comment('bot', { createdAt: at(3), user: null, botActor: { name: 'GitHub', subType: 'github' } }),
          comment('gone', { createdAt: at(2), user: null }),
          comment('inline', { createdAt: at(2), quotedText: 'round half to even', resolvedAt: at(6) }),
          comment('reply-1', { createdAt: at(1), parent: { id: 'root-a' } }),
          comment('root-a', { createdAt: at(0) }),
        ],
        pageInfo: { hasNextPage: false },
      },
    }),
    // Its first comment is older than those Linear returned.
    issue(2, { comments: { nodes: [comment('late-reply', { createdAt: at(9), parent: { id: 'old-root' } })], pageInfo: { hasNextPage: true } } }),
    ...[3, 4, 5, 6].map((n) => issue(n)),
  );
  factory = await createFactory({ port: PORT, home, eventsDir: join(home, 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE), linear: { secret: new MemorySecret(GOOD_KEY), fetch: linear.fetch } });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
  projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
});
afterAll(async () => {
  await factory.close();
  delete process.env.CLAUDE_CONFIG_DIR;
});

describe('reading comments', () => {
  it('credits each comment to who wrote it, and keeps what an inline comment quotes', async () => {
    const t = (await call('/tickets/ENG-1')).body as TicketDetail;
    const by = (id: string) => t.comments.find((c) => c.id === id)!;
    expect(t.comments.map((c) => c.id)).toEqual(['root-a', 'reply-1', 'gone', 'inline', 'bot', 'slack', 'reply-2']);
    expect(by('root-a').author).toEqual({ name: 'Dana Design', id: 'user-dana' });
    expect(by('slack').author).toEqual({ name: 'Lee', via: 'slack' });
    expect(by('bot').author).toEqual({ name: 'GitHub', bot: true });
    expect(by('gone').author).toEqual({ name: 'Someone' });
    expect(by('inline')).toMatchObject({ quotedText: 'round half to even', resolvedAt: at(6), url: expect.stringContaining('#comment-inline') });
    expect(by('reply-1').parentId).toBe('root-a');
    expect(t.moreComments).toBeUndefined();
  });

  it('says when Linear has older comments than it returned', async () => {
    expect(((await call('/tickets/ENG-2')).body as TicketDetail).moreComments).toBe(true);
  });
});

describe('threads', () => {
  const c = (id: string, minute: number, parentId?: string): TicketComment => ({ id, body: id, createdAt: at(minute), author: { name: 'x' }, ...(parentId ? { parentId } : {}) });

  it('puts every reply under its first comment, in the order written, whatever order they come in', () => {
    const threads = commentThreads([c('r2', 5, 'a'), c('b', 2), c('r1', 1, 'a'), c('a', 0)]);
    expect(threads.map((t) => [t.root.id, ...t.replies.map((r) => r.id)])).toEqual([['a', 'r1', 'r2'], ['b']]);
  });

  it('never drops a reply whose first comment is missing: it starts a thread of its own (I5)', () => {
    const threads = commentThreads([c('a', 0), c('late', 9, 'old'), c('later', 10, 'old')]);
    expect(threads.map((t) => [t.root.id, t.orphan ?? false, ...t.replies.map((r) => r.id)])).toEqual([
      ['a', false],
      ['late', true, 'later'],
    ]);
    expect(commentThreads([])).toEqual([]);
  });
});

describe('posting a comment', () => {
  it('posts it, by the id the page chose, and answers with the ticket as Linear has it then', async () => {
    const id = randomUUID();
    const r = await call('/tickets/ENG-3/comments', { method: 'POST', body: { id, body: 'Should this apply to refunds?' } });
    expect(r.status).toBe(200);
    expect((r.body as TicketDetail).comments).toEqual([expect.objectContaining({ id, body: 'Should this apply to refunds?', author: { name: 'Me Myself', id: 'user-me' } })]);
    expect(posts().at(-1)!.variables.input).toEqual({ id, issueId: 'issue-3', body: 'Should this apply to refunds?' });
  });

  it('posts one comment however often the same one is sent: at once, again, or after a lost answer (I2)', async () => {
    const before = posts().length;
    const id = randomUUID();
    const send = () => call('/tickets/ENG-4/comments', { method: 'POST', body: { id, body: 'Once.' } });
    // Slow enough that both are read before either is posted.
    linear.state.delay = 40;
    const both = await Promise.all([send(), send()]);
    linear.state.delay = 0;
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await send()).status).toBe(200);
    expect(posts().length - before).toBe(1);

    linear.state.loseNextAnswer = true;
    const lost = randomUUID();
    const r = await call('/tickets/ENG-4/comments', { method: 'POST', body: { id: lost, body: 'The answer gets lost.' } });
    expect(r.status).toBe(200);
    expect((r.body as TicketDetail).comments.filter((c) => c.id === lost)).toHaveLength(1);
    expect(linear.state.issues.find((i) => i.id === 'issue-4')!.comments.nodes).toHaveLength(2);
  });

  it('replies to a thread by its first comment, and refuses a reply or another ticket’s comment as the thread (I4)', async () => {
    const id = randomUUID();
    const r = await call('/tickets/ENG-1/comments', { method: 'POST', body: { id, body: 'Yes, same rule.', parentId: 'root-a' } });
    expect(r.status).toBe(200);
    const threads = commentThreads((r.body as TicketDetail).comments);
    expect(threads[0].replies.map((c) => c.id)).toEqual(['reply-1', 'reply-2', id]);

    const before = posts().length;
    // reply-1 is a reply, not a thread; root-b is not on this ticket.
    for (const parentId of ['reply-1', 'root-b']) {
      const bad = await call('/tickets/ENG-1/comments', { method: 'POST', body: { id: randomUUID(), body: 'Hm', parentId } });
      expect(bad.status, parentId).toBe(400);
      expect(bad.body.error).toBe('That thread is not on this ticket.');
    }
    expect(posts().length).toBe(before);
  });

  it('refuses an empty comment, one too long, and an id the page did not choose properly', async () => {
    const before = posts().length;
    for (const body of [
      { id: randomUUID(), body: '  \n ' },
      { id: randomUUID(), body: 'x'.repeat(100_001) },
      { id: 'not-a-uuid', body: 'Hi' },
      { id: randomUUID(), body: 'Hi', extra: true },
    ]) {
      expect((await call('/tickets/ENG-3/comments', { method: 'POST', body })).status).toBe(400);
    }
    expect(posts().length).toBe(before);
  });
});

describe('the latest session', () => {
  const latest = async (key: string) => (await call(`/projects/${projectId}/tickets/${key}/latest-session`)).body as LatestTicketSession | null;
  const turnOf = (sessionId: string) => waitFor(() => factory.manager.get(sessionId).state.lastTurn, 30_000, 'turn');

  it('reads Claude’s last reply from the end of a transcript', async () => {
    const path = join(dir, 'reply.jsonl');
    const line = (o: object) => JSON.stringify(o) + '\n';
    writeFileSync(
      path,
      line({ type: 'user', message: { role: 'user', content: 'Go' } }) +
        line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done: the rule is in.' }] } }) +
        line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'A subagent.' }] } }) +
        line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } }),
    );
    expect(await lastReplyText(path)).toBe('Done: the rule is in.');
  });

  it('is none for a ticket without sessions, and never another ticket’s (I6)', async () => {
    expect(await latest('issue-6')).toBeNull();
  });

  it('is the session that did something last, not the one started last', async () => {
    const refine = (await call(`/projects/${projectId}/tickets/ENG-5/refine`, { method: 'POST', body: { skill: 'review-ticket' } })).body;
    await turnOf(refine.sessionId);
    expect(await latest('issue-5')).toMatchObject({ sessionId: refine.sessionId, purpose: 'refine', skill: 'review-ticket', excerpt: expect.stringMatching(/^Echo: /) });

    const work = (await call(`/projects/${projectId}/tickets/ENG-5/work`, { method: 'POST', body: { checkout: 'main' } })).body;
    await turnOf(work.sessionId);
    // By its identifier too.
    expect(await latest('ENG-5')).toMatchObject({ sessionId: work.sessionId, purpose: 'work' });

    // The refine session is used again, later: it is the latest, though the work started after it.
    const found = await findTranscript([root], refine.sessionId);
    const soon = new Date(Date.now() + 60_000);
    utimesSync(found!.path, soon, soon);
    const again = await latest('issue-5');
    expect(again!.sessionId).toBe(refine.sessionId);
    expect(Math.abs(Date.parse(again!.lastActivity) - soon.getTime())).toBeLessThan(1_000);

    // A session at work is active now.
    utimesSync(found!.path, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    await call(`/sessions/${work.sessionId}/messages`, { method: 'POST', body: { text: 'SLOW please' } });
    await waitFor(() => deriveStatus(factory.manager.get(work.sessionId).state) === 'running' || null, 10_000, 'running');
    const now = await latest('issue-5');
    expect(now!.sessionId).toBe(work.sessionId);
    expect(Math.abs(Date.parse(now!.lastActivity) - Date.now())).toBeLessThan(5_000);
    expect(await latest('issue-6')).toBeNull();
  });
});
