import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { descriptionImages } from '../shared/tickets';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { LinearClient } from '../server/linearClient';
import { KeychainSecret, MemorySecret } from '../server/secrets';
import { fakeLinear, GOOD_KEY, issue, stateOf, TINY_PNG } from './fake-linear';
import { FAKE_CLAUDE, launches, tempDir, waitFor } from './helpers';

describe('Linear client', () => {
  let linear: ReturnType<typeof fakeLinear>;
  let secret: MemorySecret;
  let client: LinearClient;
  beforeEach(() => {
    linear = fakeLinear();
    secret = new MemorySecret(GOOD_KEY);
    client = new LinearClient(secret, linear.fetch);
  });

  it('keeps only a key Linear accepts', async () => {
    const empty = new MemorySecret();
    const c = new LinearClient(empty, linear.fetch);
    expect(await c.connection()).toEqual({ status: 'disconnected' });
    await expect(c.connect('not a key')).rejects.toThrow(/does not look like/);
    await expect(c.connect(`lin_api_${'b'.repeat(40)}`)).rejects.toThrow('Linear did not accept this API key.');
    expect(await empty.get()).toBeNull();
    expect(await c.connect(`  ${GOOD_KEY}\n`)).toMatchObject({ status: 'connected', viewer: { name: 'Me Myself' }, organization: { urlKey: 'acme' } });
    expect(await empty.get()).toBe(GOOD_KEY);
    await c.disconnect();
    expect(await empty.get()).toBeNull();
    expect(await c.connection()).toEqual({ status: 'disconnected' });
  });

  it('says when Linear stops accepting the saved key, and when it cannot be reached', async () => {
    expect((await client.connection()).status).toBe('connected');
    linear.state.keys.clear();
    await expect(client.list('mine')).rejects.toThrow(/no longer accepts/);
    // Rejection is remembered without asking Linear again, until the person reconnects.
    const asked = linear.state.operations.length;
    expect((await client.connection()).status).toBe('rejected');
    expect(linear.state.operations.length).toBe(asked);
    const other = new LinearClient(new MemorySecret(GOOD_KEY), linear.fetch);
    linear.state.unreachable = true;
    expect(await other.connection()).toMatchObject({ status: 'unreachable', error: expect.stringContaining('could not reach Linear') });
  });

  it('lists open tickets assigned to me by default, unassigned ones on request, and finds an identifier anywhere', async () => {
    const me = { id: 'user-me', name: 'Me Myself' };
    linear.state.issues.push(
      issue(1, { assignee: me, title: 'Fix checkout rounding' }),
      issue(2, { assignee: me, state: stateOf('Done') }),
      issue(3, { title: 'Unowned import bug' }),
      issue(4, { assignee: { id: 'user-x', name: 'Someone' } }),
      issue(5, { assignee: me, title: 'Newer', updatedAt: '2026-12-04T00:00:00.000Z' }),
    );
    expect((await client.list('mine')).tickets.map((t) => t.identifier)).toEqual(['ENG-5', 'ENG-1']);
    expect((await client.list('unassigned')).tickets.map((t) => t.identifier)).toEqual(['ENG-3']);
    expect((await client.list('mine', 'checkout')).tickets.map((t) => t.identifier)).toEqual(['ENG-1']);
    expect((await client.list('unassigned', 'eng-4')).tickets.map((t) => t.identifier)).toEqual(['ENG-4']);
    expect((await client.list('mine', 'ENG-404')).tickets).toEqual([]);
    const mine = linear.state.operations.find((o) => o.name === 'VactoryTickets')!;
    expect(mine.variables.filter).toEqual({ state: { type: { nin: ['completed', 'canceled', 'duplicate'] } }, assignee: { isMe: { eq: true } } });
  });

  it('lists one team’s tickets within Mine or Unassigned, and still finds an identifier in any team', async () => {
    const me = { id: 'user-me', name: 'Me Myself' };
    const ops = { key: 'OPS', name: 'Operations' };
    linear.state.teams = [ops, { key: 'ENG', name: 'Engineering' }];
    linear.state.issues.push(issue(1, { assignee: me }), issue(2, { assignee: me, team: ops, identifier: 'OPS-2', title: 'Rotate keys' }), issue(3, { team: ops, identifier: 'OPS-3' }), issue(4));
    const ids = async (...args: Parameters<LinearClient['list']>) => (await client.list(...args)).tickets.map((t) => t.identifier);
    expect((await client.teams()).map((t) => t.key)).toEqual(['ENG', 'OPS']);
    expect(await ids('mine')).toEqual(['OPS-2', 'ENG-1']);
    expect(await ids('mine', '', 'OPS')).toEqual(['OPS-2']);
    expect(await ids('unassigned', '', 'OPS')).toEqual(['OPS-3']);
    expect(await ids('mine', 'rotate', 'ENG')).toEqual([]);
    expect(await ids('mine', 'ENG-4', 'OPS')).toEqual(['ENG-4']);
    expect(linear.state.operations.filter((o) => o.name === 'VactoryTickets')[1].variables.filter).toMatchObject({ assignee: { isMe: { eq: true } }, team: { key: { eq: 'OPS' } } });
  });

  it('never overwrites a description that changed in Linear after editing began', async () => {
    linear.state.issues.push(issue(7, { description: 'Original' }));
    const saved = await client.updateDescription('ENG-7', 'Mine', 'Original');
    expect(saved.description).toBe('Mine');
    // A refine session (or a teammate) changes it in Linear while I edit from "Mine".
    linear.state.issues[0].description = 'Theirs';
    const updates = () => linear.state.operations.filter((o) => o.name === 'VactoryUpdateTicket').length;
    const before = updates();
    await expect(client.updateDescription('ENG-7', 'Mine, edited', 'Mine')).rejects.toMatchObject({ status: 409 });
    expect(updates()).toBe(before);
    expect(linear.state.issues[0].description).toBe('Theirs');
    // Choosing to overwrite means editing from what Linear has now.
    expect((await client.updateDescription('ENG-7', 'Mine, edited', 'Theirs')).description).toBe('Mine, edited');
    // Line endings and trailing whitespace are not someone else's edit.
    expect((await client.updateDescription('ENG-7', 'Third', 'Mine, edited\r\n')).description).toBe('Third');
  });

  it('assigns an unassigned ticket to me, and never takes one someone else holds', async () => {
    linear.state.issues.push(issue(8), issue(9, { assignee: { id: 'user-x', name: 'Sam' } }));
    expect((await client.assignToMe('ENG-8')).assignee).toEqual({ id: 'user-me', name: 'Me Myself' });
    await expect(client.assignToMe('ENG-9')).rejects.toThrow('ENG-9 is already assigned to Sam.');
    expect(linear.state.issues[1].assignee.name).toBe('Sam');
  });

  it('reads Linear images with the key, never sends the key elsewhere, and refuses other hosts and non-images', async () => {
    linear.state.files.set('https://uploads.linear.app/org/a/shot.png', { bytes: TINY_PNG });
    linear.state.files.set('https://uploads.linear.app/org/b/moved.png', { bytes: TINY_PNG, redirect: 'https://signed.example.com/b?sig=1' });
    linear.state.files.set('https://uploads.linear.app/org/c/notes.txt', { bytes: Buffer.from('hello') });
    expect(await client.image('https://uploads.linear.app/org/a/shot.png')).toEqual({ mediaType: 'image/png', data: TINY_PNG.toString('base64') });
    expect((await client.image('https://uploads.linear.app/org/b/moved.png')).mediaType).toBe('image/png');
    expect(linear.state.requests.find((r) => r.url.startsWith('https://signed.example.com/'))).toMatchObject({ auth: null });
    await expect(client.image('https://evil.example.com/x.png')).rejects.toMatchObject({ status: 403 });
    await expect(client.image('https://uploads.linear.app.evil.com/x.png')).rejects.toMatchObject({ status: 403 });
    await expect(client.image('https://uploads.linear.app/org/c/notes.txt')).rejects.toMatchObject({ status: 415 });
    for (const r of linear.state.requests) if (r.auth) expect(r.url).toMatch(/^https:\/\/(api|uploads)\.linear\.app\//);
  });

  it('uploads a file the way Linear asks, and returns where it is stored', async () => {
    const url = await client.upload('shot.png', 'image/png', TINY_PNG);
    expect(url).toMatch(/^https:\/\/uploads\.linear\.app\//);
    const put = linear.state.puts[0];
    expect(put.bytes.equals(TINY_PNG)).toBe(true);
    expect(put.headers).toMatchObject({ 'content-type': 'image/png', 'x-goog-content-length-range': `0,${TINY_PNG.length}` });
    expect(put.headers.authorization).toBeUndefined();
  });

  it('finds the images a description embeds', () => {
    const md = 'See ![shot](https://uploads.linear.app/o/1/a.png) and ![](https://uploads.linear.app/o/2/b.png "title")\n![again](https://uploads.linear.app/o/1/a.png) ![ext](https://example.com/x.png)';
    expect(descriptionImages(md)).toEqual([
      { alt: 'shot', url: 'https://uploads.linear.app/o/1/a.png' },
      { alt: '', url: 'https://uploads.linear.app/o/2/b.png' },
    ]);
  });
});

describe.runIf(process.platform === 'darwin')('keychain', () => {
  let keychain: string;
  beforeAll(() => {
    keychain = join(tempDir(), 'vactory-test.keychain-db');
    execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', keychain]);
    execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'test', keychain]);
  });
  afterAll(() => {
    execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
  });

  it('saves, replaces, reads and removes the key', async () => {
    const s = new KeychainSecret('Vactory test', 'linear', keychain);
    expect(await s.get()).toBeNull();
    await s.set(GOOD_KEY);
    expect(await s.get()).toBe(GOOD_KEY);
    await s.set('lin_api_second');
    expect(await s.get()).toBe('lin_api_second');
    await expect(s.set('has "quotes"')).rejects.toThrow();
    await s.delete();
    expect(await s.get()).toBeNull();
    await s.delete(); // already gone is fine
  });
});

describe('Tickets API', () => {
  const PORT = 4396;
  let dir: string;
  let root: string;
  let factory: Awaited<ReturnType<typeof createFactory>>;
  let linear: ReturnType<typeof fakeLinear>;
  let projectId: string;
  const responses: string[] = [];
  const call = (path: string, opts: { method?: string; body?: unknown } = {}) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      const req = request(
        { host: '127.0.0.1', port: PORT, path: `/api${path}`, method: opts.method ?? 'GET', headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, 'x-factory-token': factory.token, ...(data ? { 'content-type': 'application/json' } : {}) } },
        (res) => {
          let t = '';
          res.on('data', (c) => (t += c));
          res.on('end', () => {
            responses.push(t);
            resolve({ status: res.statusCode ?? 0, body: t ? JSON.parse(t) : null });
          });
        },
      );
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  const firstMessage = (sessionId: string) => factory.manager.get(sessionId).state.items.find((i) => i.kind === 'user') as { text: string; attachments?: { kind: string; name: string }[] };

  beforeAll(async () => {
    dir = tempDir();
    root = join(dir, 'proj');
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
    process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
    mkdirSync(join(root, '.claude', 'skills', 'review-ticket'), { recursive: true });
    writeFileSync(join(root, '.claude', 'skills', 'review-ticket', 'SKILL.md'), '---\nname: review-ticket\ndescription: Review a Linear ticket before work starts.\n---\nReview it.\n');
    mkdirSync(join(root, '.claude', 'skills', 'background'), { recursive: true });
    writeFileSync(join(root, '.claude', 'skills', 'background', 'SKILL.md'), '---\nname: background\ndescription: Knowledge.\nuser-invocable: false\n---\nBody.\n');
    linear = fakeLinear();
    linear.state.issues.push(
      issue(42, {
        title: 'Rounding in checkout',
        assignee: { id: 'user-me', name: 'Me Myself' },
        description: 'Totals are off by a cent.\n\n![screenshot](https://uploads.linear.app/org/9/shot.png)',
      }),
      issue(43),
    );
    factory = await createFactory({
      port: PORT,
      home: join(dir, 'home'),
      eventsDir: join(dir, 'home', 'events'),
      dev: false,
      apiOnly: true,
      adapter: new StreamJsonAdapter(FAKE_CLAUDE),
      linear: { secret: new MemorySecret(), fetch: linear.fetch },
    });
    await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
    projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
  });
  afterAll(async () => {
    await factory.close();
    delete process.env.CLAUDE_CONFIG_DIR;
  });

  it('connects, lists and shows tickets, and never sends the API key to the page', async () => {
    expect((await call('/linear/connection')).body).toEqual({ status: 'disconnected' });
    expect((await call('/tickets')).status).toBe(503);
    expect((await call('/linear/connection', { method: 'PUT', body: { apiKey: `lin_api_${'z'.repeat(40)}` } })).status).toBe(400);
    expect((await call('/linear/connection', { method: 'PUT', body: { apiKey: GOOD_KEY } })).body).toMatchObject({ status: 'connected', organization: { name: 'Acme' } });
    expect((await call('/tickets')).body.tickets.map((t: any) => t.identifier)).toEqual(['ENG-42']);
    expect((await call('/tickets?scope=unassigned')).body.tickets.map((t: any) => t.identifier)).toEqual(['ENG-43']);
    expect((await call('/linear/teams')).body).toEqual([{ key: 'ENG', name: 'Engineering' }]);
    expect((await call('/tickets?scope=mine&team=ENG')).body.tickets).toHaveLength(1);
    expect((await call('/tickets?scope=mine&team=OPS')).body.tickets).toEqual([]);
    const t = (await call('/tickets/ENG-42')).body;
    expect(t).toMatchObject({ identifier: 'ENG-42', description: expect.stringContaining('off by a cent'), creator: 'Pat Product' });
    expect((await call('/tickets/ENG-404')).status).toBe(404);
    expect((await call(`/tickets/${encodeURIComponent('../projects')}`)).status).toBe(400);
    expect(responses.some((r) => r.includes(GOOD_KEY))).toBe(false);
  });

  it('saves descriptions only from the version being edited, and assigns', async () => {
    const ok = await call('/tickets/ENG-43', { method: 'PATCH', body: { description: 'Better', base: '' } });
    expect(ok.body.description).toBe('Better');
    expect((await call('/tickets/ENG-43', { method: 'PATCH', body: { description: 'Mine', base: 'Stale' } })).status).toBe(409);
    expect((await call('/tickets/ENG-43/assign', { method: 'POST' })).body.assignee).toEqual({ id: 'user-me', name: 'Me Myself' });
  });

  it('uploads images, PDFs and text to Linear (larger than ordinary requests may be), checking what they are', async () => {
    const big = Buffer.concat([TINY_PNG, Buffer.alloc(2 * 1024 * 1024)]);
    const r = await call('/tickets/uploads', { method: 'POST', body: { name: 'big.png', mediaType: 'image/png', data: big.toString('base64') } });
    expect(r.status).toBe(200);
    expect(r.body.url).toMatch(/^https:\/\/uploads\.linear\.app\//);
    const upload = (name: string, mediaType: string, b: Buffer) => call('/tickets/uploads', { method: 'POST', body: { name, mediaType, data: b.toString('base64') } });
    for (const [name, type, bytes] of [['spec.pdf', 'application/pdf', '%PDF-1.7 …'], ['worker.log', 'text/plain', 'naïve\n']] as const) {
      expect((await upload(name, type, Buffer.from(bytes))).body.url).toContain(name);
      expect(linear.state.puts.at(-1)).toMatchObject({ headers: { 'content-type': type }, bytes: Buffer.from(bytes) });
    }
    for (const [name, type, b] of [['x.pdf', 'application/pdf', Buffer.from('not a pdf')], ['x.log', 'text/plain', Buffer.from([0xff, 0xfe, 0x00])], ['nul.txt', 'text/plain', Buffer.from('a\0b')], ['x.zip', 'application/zip', Buffer.from('PK')]] as const) expect((await upload(name, type, b)).status).toBe(400);
    const fake = await call('/tickets/uploads', { method: 'POST', body: { name: 'fake.png', mediaType: 'image/png', data: Buffer.from('not a png').toString('base64') } });
    expect(fake.status).toBe(400);
    expect((await call('/tickets/image?url=https%3A%2F%2Fexample.com%2Fx.png')).status).toBe(403);
  });

  it('offers the skills the person can start, not ones only Claude uses', async () => {
    const skills = (await call(`/projects/${projectId}/tickets/skills`)).body;
    expect(skills.map((s: any) => s.name)).toEqual(['review-ticket']);
  });

  it('refines in a separate plan-mode session started with the skill and the ticket, linked to it', async () => {
    const link = (await call(`/projects/${projectId}/tickets/ENG-42/refine`, { method: 'POST', body: { skill: 'review-ticket' } })).body;
    expect(link).toMatchObject({ ticketId: 'issue-42', identifier: 'ENG-42', purpose: 'refine', skill: 'review-ticket', sessionId: expect.any(String) });
    await waitFor(() => launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(link.sessionId)));
    expect(launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(link.sessionId))!.args.join(' ')).toContain('--permission-mode plan');
    const text = firstMessage(link.sessionId).text;
    expect(text.startsWith('/review-ticket ENG-42\n')).toBe(true);
    expect(text).toContain('Ticket ENG-42: Rounding in checkout\nhttps://linear.app/acme/issue/ENG-42\n');
    expect(text).toContain("Read the ticket and its comments in Linear before you start. If you can't reach Linear, stop and tell me.");
    expect(text).not.toContain('Totals are off by a cent.'); // Claude reads the description in Linear
    expect((await call(`/projects/${projectId}/tickets/ENG-42/refine`, { method: 'POST', body: { skill: 'background' } })).status).toBe(400);
    expect((await call(`/projects/${projectId}/tickets/ENG-42/refine`, { method: 'POST', body: { skill: 'clear' } })).status).toBe(400);
  });

  it('starts work with my notes, files and chosen mode, tied to the ticket', async () => {
    const png = TINY_PNG.toString('base64');
    const r = await call(`/projects/${projectId}/tickets/ENG-42/work`, {
      method: 'POST',
      body: { notes: 'Start with the tax module.', skill: 'review-ticket', mode: 'acceptEdits', ticketImages: 1, attachments: [{ kind: 'image', name: 'screenshot', mediaType: 'image/png', data: png }, { kind: 'text', name: 'log.txt', text: 'boom' }] },
    });
    expect(r.body).toMatchObject({ purpose: 'work', identifier: 'ENG-42', skill: 'review-ticket' });
    await waitFor(() => launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(r.body.sessionId)));
    expect(launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(r.body.sessionId))!.args.join(' ')).toContain('--permission-mode acceptEdits');
    const m = firstMessage(r.body.sessionId);
    expect(m.text.startsWith('/review-ticket ENG-42\n')).toBe(true);
    expect(m.text).toContain('Notes from me before you start:\nStart with the tax module.');
    expect(m.text).toContain("An image from the ticket's description is attached to this message.");
    expect(m.text).not.toContain('Totals are off by a cent.');
    expect(m.attachments).toEqual([{ kind: 'image', name: 'screenshot' }, { kind: 'text', name: 'log.txt' }]);
    // Without a skill, notes or files the message is just the link to the ticket.
    const plain = (await call(`/projects/${projectId}/tickets/ENG-43/work`, { method: 'POST', body: {} })).body;
    expect(firstMessage(plain.sessionId).text).toMatch(/^Let's start work on Linear ticket ENG-43: Ticket 43\nhttps:\/\/linear\.app\/acme\/issue\/ENG-43\n\nRead the ticket and its comments in Linear before you start\. If you can't reach Linear, stop and tell me\./);
    expect((await call(`/projects/${projectId}/tickets/ENG-42/work`, { method: 'POST', body: { mode: 'bypassPermissions' } })).status).toBe(400);
    expect((await call(`/projects/${projectId}/tickets/ENG-42/work`, { method: 'POST', body: { attachments: [{ kind: 'image', name: 'x', mediaType: 'image/png', data: Buffer.from('nope').toString('base64') }] } })).status).toBe(400);
    const links = (await call(`/projects/${projectId}/tickets/sessions`)).body;
    expect(links.map((l: any) => `${l.identifier}:${l.purpose}`)).toEqual(['ENG-43:work', 'ENG-42:work', 'ENG-42:refine']);
  });
});
