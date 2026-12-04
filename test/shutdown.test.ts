import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import WebSocket from 'ws';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { FAKE_CLAUDE, launches, tempDir, waitFor } from './helpers';

/**
 * Regression: http.Server#close waits for open connections, so a browser's
 * WebSocket used to keep a stopped Vactory alive (and attached to the page)
 * indefinitely while a new Vactory took the port.
 */
it('shuts down promptly with a browser attached, dropping it and stopping Claude Code', async () => {
  const PORT = 4398;
  const dir = tempDir();
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  mkdirSync(join(dir, 'proj'));
  const factory = await createFactory({ port: PORT, home: join(dir, 'home'), eventsDir: join(dir, 'home', 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE) });
  await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
  const project = await factory.store.addProject(join(dir, 'proj'));
  const sessionId = factory.manager.create(project);
  await factory.manager.send(sessionId, 'hello');
  const pid = await waitFor(() => launches(process.env.FAKE_CLAUDE_LOG!)[0]?.pid);

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${factory.token}`, { headers: { origin: `http://127.0.0.1:${PORT}` } });
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'subscribe', projectId: project.id, sessionId }));
  const browserClosed = new Promise<void>((r) => ws.on('close', () => r()));

  const started = Date.now();
  await factory.close();
  expect(Date.now() - started).toBeLessThan(5000);
  await browserClosed;
  expect(() => process.kill(pid, 0)).toThrow(); // Claude Code process is gone
});
