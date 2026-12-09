import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { resolveInside, validateProjectDir } from '../server/paths';
import { FAKE_CLAUDE, launches, tempDir, waitFor } from './helpers';

const PORT = 4399;
let factory: Awaited<ReturnType<typeof createFactory>>;
let dir: string;
let projectId: string;

function call(path: string, opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = request(
      { host: '127.0.0.1', port: PORT, path, method: opts.method ?? 'GET', headers: { host: `127.0.0.1:${PORT}`, ...(data ? { 'content-type': 'application/json' } : {}), ...opts.headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          let body: any = text;
          try {
            body = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const auth = () => ({ 'x-factory-token': factory.token, origin: `http://127.0.0.1:${PORT}` });

beforeAll(async () => {
  dir = tempDir();
  mkdirSync(join(dir, 'proj', 'docs'), { recursive: true });
  writeFileSync(join(dir, 'proj', 'docs', 'spec.md'), '# Spec');
  writeFileSync(join(dir, 'secret.txt'), 'outside');
  symlinkSync(join(dir, 'secret.txt'), join(dir, 'proj', 'escape.txt'));
  factory = await createFactory({ port: PORT, home: join(dir, 'home'), eventsDir: join(dir, 'home', 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE) });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
  expect((factory.server.address() as AddressInfo).address).toBe('127.0.0.1');
  projectId = (await call('/api/projects', { method: 'POST', headers: auth(), body: { path: join(dir, 'proj') } })).body.id;
});
afterAll(async () => {
  await factory.close();
});

describe('message attachments', () => {
  const send = async (attachments: unknown[], text = 'see attached') => {
    const created = await call(`/api/projects/${projectId}/sessions`, { method: 'POST', headers: auth() });
    return call(`/api/sessions/${created.body.sessionId}/messages`, { method: 'POST', headers: auth(), body: { text, attachments } });
  };
  const pdf = (bytes: number) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(bytes)]).toString('base64');

  it('rejects content that does not match its declared type, non-base64 data, unknown kinds and too many files', async () => {
    expect((await send([{ kind: 'image', name: 'x.png', mediaType: 'image/png', data: Buffer.from('<svg/>').toString('base64') }])).body.error).toMatch(/not a valid image\/png/);
    expect((await send([{ kind: 'pdf', name: 'x.pdf', mediaType: 'application/pdf', data: 'not base64!' }])).status).toBe(400);
    expect((await send([{ kind: 'image', name: 'x.svg', mediaType: 'image/svg+xml', data: '' }])).status).toBe(400);
    expect((await send([{ kind: 'file', name: 'a.zip', data: '' }])).status).toBe(400);
    expect((await send(Array.from({ length: 11 }, (_, i) => ({ kind: 'text', name: `${i}.txt`, text: 'x' })))).status).toBe(400);
  });
  it('accepts large attachments on the message route only', async () => {
    expect((await send([{ kind: 'pdf', name: 'big.pdf', mediaType: 'application/pdf', data: pdf(3 * 1024 * 1024) }])).status).toBe(200);
    expect((await send([{ kind: 'pdf', name: 'huge.pdf', mediaType: 'application/pdf', data: pdf(21 * 1024 * 1024) }])).body.error).toMatch(/larger than 20 MB/);
    const r = await call('/api/preferences', { method: 'PUT', headers: auth(), body: { inspectorTab: 'x'.repeat(2 * 1024 * 1024) } });
    expect(r).toMatchObject({ status: 413, body: { error: 'The request is too large' } });
  });
});

describe('HTTP access control', () => {
  it('accepts requests from Vactory itself', async () => {
    expect((await call('/api/bootstrap', { headers: auth() })).status).toBe(200);
  });
  it('answers an unknown API request with a JSON 404, never with the page', async () => {
    const r = await call(`/api/projects/${projectId}/no-such-thing`, { headers: auth() });
    expect(r.status).toBe(404);
    expect(r.body.error).toMatch(/does not know that request/);
  });
  it('rejects a foreign Host header (DNS rebinding)', async () => {
    expect((await call('/api/bootstrap', { headers: { ...auth(), host: `evil.example:${PORT}` } })).status).toBe(403);
  });
  it('rejects a foreign Origin', async () => {
    expect((await call('/api/projects', { method: 'POST', headers: { ...auth(), origin: 'https://evil.example' }, body: { path: dir } })).status).toBe(403);
  });
  it('rejects API calls without the launch token', async () => {
    expect((await call('/api/bootstrap')).status).toBe(401);
    expect((await call('/api/bootstrap', { headers: { 'x-factory-token': 'guess' } })).status).toBe(401);
  });
  it('rejects cross-site state changes even with a token', async () => {
    expect((await call('/api/projects', { method: 'POST', headers: { ...auth(), 'sec-fetch-site': 'cross-site' }, body: { path: dir } })).status).toBe(403);
  });
  it('forbids framing', async () => {
    const r = await new Promise<string | undefined>((resolve) =>
      request({ host: '127.0.0.1', port: PORT, path: '/api/bootstrap', headers: { host: `127.0.0.1:${PORT}` } }, (res) => resolve(res.headers['x-frame-options'] as string)).end(),
    );
    expect(r).toBe('DENY');
  });
});

describe('Vactory preferences', () => {
  it('accepts a starting permission mode but never bypassPermissions', async () => {
    expect((await call('/api/preferences', { method: 'PUT', headers: auth(), body: { defaultPermissionMode: 'bypassPermissions' } })).status).toBe(400);
    expect((await call('/api/preferences', { method: 'PUT', headers: auth(), body: { defaultPermissionMode: 'auto' } })).status).toBe(200);
    expect((await call('/api/bootstrap', { headers: auth() })).body.preferences.defaultPermissionMode).toBe('auto');
    expect((await call('/api/preferences', { method: 'PUT', headers: auth(), body: { defaultPermissionMode: null } })).status).toBe(200);
    expect((await call('/api/bootstrap', { headers: auth() })).body.preferences.defaultPermissionMode).toBeNull();
  });

  it('accepts a model and an effort Claude Code knows, and every session then starts with them', async () => {
    for (const bad of [{ model: 'gpt-5' }, { model: '--dangerously-skip-permissions' }, { effort: 'turbo' }, { effort: 'ultra' }]) expect((await call('/api/preferences', { method: 'PUT', headers: auth(), body: bad })).status).toBe(400);
    expect((await call('/api/preferences', { method: 'PUT', headers: auth(), body: { model: 'sonnet', effort: 'xhigh' } })).status).toBe(200);
    expect((await call('/api/bootstrap', { headers: auth() })).body.preferences).toMatchObject({ model: 'sonnet', effort: 'xhigh' });
    process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
    try {
      const created = await call(`/api/projects/${projectId}/sessions`, { method: 'POST', headers: auth() });
      await call(`/api/sessions/${created.body.sessionId}/messages`, { method: 'POST', headers: auth(), body: { text: 'hello' } });
      const launch = await waitFor(() => launches(process.env.FAKE_CLAUDE_LOG!).at(-1), 15_000, 'launch');
      expect(launch.args.join(' ')).toContain('--model sonnet');
      expect(launch.args.join(' ')).toContain('--effort xhigh');
    } finally {
      delete process.env.FAKE_CLAUDE_LOG;
    }
    expect((await call('/api/preferences', { method: 'PUT', headers: auth(), body: { model: null, effort: null } })).status).toBe(200);
    expect((await call('/api/bootstrap', { headers: auth() })).body.preferences).toMatchObject({ model: null, effort: null });
  });
});

describe('project directory restrictions', () => {
  it('serves files inside the project', async () => {
    const r = await call(`/api/projects/${projectId}/file?path=docs/spec.md`, { headers: auth() });
    expect(r.status).toBe(200);
    expect(r.body.content).toBe('# Spec');
  });
  it.each([
    ['parent traversal', '../secret.txt'],
    ['absolute path outside', '/etc/hosts'],
    ['symlink pointing outside', 'escape.txt'],
  ])('refuses %s', async (_n, p) => {
    const r = await call(`/api/projects/${projectId}/file?path=${encodeURIComponent(p)}`, { headers: auth() });
    expect(r.status).toBe(403);
  });
  it('rejects unknown projects and invalid registration paths', async () => {
    expect((await call('/api/projects/nope/file?path=a', { headers: auth() })).status).toBe(404);
    expect((await call('/api/projects', { method: 'POST', headers: auth(), body: { path: 'relative/path' } })).status).toBe(400);
    expect((await call('/api/projects', { method: 'POST', headers: auth(), body: { path: join(dir, 'missing') } })).status).toBe(400);
    expect((await call('/api/projects', { method: 'POST', headers: auth(), body: { path: '/' } })).status).toBe(400);
  });
  it('rejects malformed session ids', async () => {
    expect((await call('/api/sessions/..%2F..%2Fetc/messages', { method: 'POST', headers: auth(), body: { text: 'x' } })).status).toBe(400);
  });
  it('resolveInside and validateProjectDir', async () => {
    const root = join(dir, 'proj');
    await expect(resolveInside(root, 'docs/spec.md')).resolves.toBe(join(root, 'docs', 'spec.md'));
    await expect(resolveInside(root, `${root}-sibling/x`)).rejects.toThrow(/outside/);
    await expect(validateProjectDir('~')).rejects.toThrow(/home/);
  });
});

describe('WebSocket access control', () => {
  const open = (headers: Record<string, string>, token: string) =>
    new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${encodeURIComponent(token)}`, { headers });
      ws.on('open', () => {
        ws.close();
        resolve('open');
      });
      ws.on('error', () => resolve('rejected'));
      ws.on('unexpected-response', () => resolve('rejected'));
    });
  it('accepts our origin with the token', async () => {
    expect(await open({ origin: `http://127.0.0.1:${PORT}` }, factory.token)).toBe('open');
  });
  it('rejects a foreign origin, a missing origin, and a wrong token', async () => {
    expect(await open({ origin: 'https://evil.example' }, factory.token)).toBe('rejected');
    expect(await open({}, factory.token)).toBe('rejected');
    expect(await open({ origin: `http://127.0.0.1:${PORT}` }, 'wrong')).toBe('rejected');
  });
  it('subscribing does not start Claude Code', async () => {
    const created = await call(`/api/projects/${projectId}/sessions`, { method: 'POST', headers: auth() });
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${factory.token}`, { headers: { origin: `http://127.0.0.1:${PORT}` } });
    const first = await new Promise<any>((resolve) => {
      ws.on('open', () => ws.send(JSON.stringify({ type: 'subscribe', projectId, sessionId: created.body.sessionId })));
      ws.on('message', (m) => {
        const msg = JSON.parse(String(m));
        if (msg.type === 'snapshot') resolve(msg);
      });
    });
    ws.close();
    expect(first.state.process.state).toBe('none');
  });
});
