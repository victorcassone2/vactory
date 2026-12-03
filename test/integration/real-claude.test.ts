/**
 * Integration tests against the locally installed Claude Code (real model calls).
 * Opt-in: `npm run test:integration` (sets FACTORY_INTEGRATION=1).
 * Runs in a throwaway git repository with the person's normal Claude Code login,
 * settings and hooks — exactly what Factory does.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DecisionPayload } from '../../shared/protocol';
import { deriveStatus, type Item } from '../../shared/session';
import { StreamJsonAdapter } from '../../server/claude/streamJsonAdapter';
import { transcriptPath } from '../../server/claude/transcripts';
import { SessionManager } from '../../server/sessions';
import type { Project } from '../../server/store';
import { tempDir, waitFor } from '../helpers';

const enabled = process.env.FACTORY_INTEGRATION === '1';
const T = 180_000;

describe.skipIf(!enabled)('real Claude Code', () => {
  let dir: string;
  let project: Project;
  let manager: SessionManager;
  let sessionId: string;
  const mk = () => new SessionManager(new StreamJsonAdapter(), { eventsDir: join(dir, 'events'), factoryHome: dir });
  const st = () => manager.get(sessionId).state;
  const lastText = () => (st().items.filter((i) => i.kind === 'text').pop() as Extract<Item, { kind: 'text' }> | undefined)?.text ?? '';
  const settled = () => waitFor(() => ['completed', 'error', 'interrupted'].includes(deriveStatus(st())) && st().cli === 'idle', T - 5000, 'turn end');
  const pendingDecision = () =>
    waitFor(() => Object.values(st().components).find((c) => c.type === 'decision' && !(c.payload as DecisionPayload).resolution), T - 5000, 'decision');

  beforeAll(() => {
    dir = tempDir('factory-int-');
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.claude', 'skills', 'hello'), { recursive: true });
    writeFileSync(join(repo, 'README.md'), '# test repo\n');
    writeFileSync(
      join(repo, '.claude', 'skills', 'hello', 'SKILL.md'),
      '---\nname: hello\ndescription: Integration probe skill.\n---\nReply with exactly `HELLO SKILL: $ARGUMENTS` and nothing else. Do not use tools.\n',
    );
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'init', '--allow-empty'], { cwd: repo });
    project = { id: 'int', name: 'repo', path: repo, addedAt: '' };
    manager = mk();
  });
  afterAll(async () => {
    await manager?.shutdown();
  });

  it('starts a new session and streams a reply', async () => {
    sessionId = manager.create(project);
    await manager.send(sessionId, 'Reply with only the word PONG.');
    await settled();
    expect(deriveStatus(st())).toBe('completed');
    expect(lastText()).toContain('PONG');
    expect(st().info?.cwd).toBe(project.path);
    expect(st().info?.apiKeySource).toBe('none'); // the person's login, not an API key
    expect(await transcriptPath(project.path, sessionId)).toBeTruthy();
  }, T);

  it('asks for permission and runs the command only after it is allowed', async () => {
    await manager.send(sessionId, 'Use the Bash tool to run exactly: touch allowed-by-factory.txt — then reply DONE.');
    const d = await pendingDecision();
    expect(deriveStatus(st())).toBe('waiting_permission');
    expect(existsSync(join(project.path, 'allowed-by-factory.txt'))).toBe(false);
    await manager.decide(sessionId, d.id, { selected: ['allow'] });
    await settled();
    expect(existsSync(join(project.path, 'allowed-by-factory.txt'))).toBe(true);
  }, T);

  it('denies with feedback and the command does not run', async () => {
    await manager.send(sessionId, 'Use the Bash tool to run exactly: touch denied-by-factory.txt — if it is denied, reply with only the word ACKNOWLEDGED.');
    const d = await pendingDecision();
    await manager.decide(sessionId, d.id, { selected: [], custom: 'Do not create that file.' });
    await settled();
    expect(existsSync(join(project.path, 'denied-by-factory.txt'))).toBe(false);
    expect(st().items.find((i) => i.kind === 'permission' && i.id === (d.payload as DecisionPayload).binding?.requestId)).toMatchObject({ status: 'denied' });
  }, T);

  it('delivers an answer to AskUserQuestion through a Decision', async () => {
    await manager.send(sessionId, 'Use the AskUserQuestion tool to ask me one question, "Pick one?", with options Alpha and Beta. Then reply with only the option I chose.');
    const d = await pendingDecision();
    expect(deriveStatus(st())).toBe('waiting_input');
    expect((d.payload as DecisionPayload).options.map((o) => o.label)).toEqual(['Alpha', 'Beta']);
    await manager.decide(sessionId, d.id, { selected: ['option:1'] });
    await settled();
    expect(lastText()).toContain('Beta');
  }, T);

  it('interrupts a running turn', async () => {
    await manager.send(sessionId, 'Write a 1500-word short story about a lighthouse keeper. Do not use any tools.');
    await waitFor(() => st().items.some((i) => i.kind === 'text' && i.streaming), T - 5000, 'streaming');
    manager.interrupt(sessionId);
    await settled();
    expect(deriveStatus(st())).toBe('interrupted');
  }, T);

  it('invokes a project skill', async () => {
    await manager.send(sessionId, '/hello factory');
    await settled();
    expect(st().commands.map((c) => c.name)).toContain('hello');
    expect(lastText()).toContain('HELLO SKILL: factory');
  }, T);

  it("starts a session in Factory's default permission mode (auto)", async () => {
    const m = new SessionManager(new StreamJsonAdapter(), { eventsDir: join(dir, 'events'), factoryHome: dir, defaultPermissionMode: () => 'auto' });
    try {
      const id = m.create(project);
      await m.send(id, 'Reply with only the word AUTO.');
      await waitFor(() => m.get(id).state.lastTurn, T - 5000, 'turn end');
      expect(m.get(id).state.info?.permissionMode).toBe('auto');
      expect(m.get(id).state.lastTurn?.isError).toBe(false);
    } finally {
      await m.shutdown();
    }
  }, T);

  it('resumes the session after Factory restarts', async () => {
    await manager.shutdown();
    manager = mk(); // a fresh Factory process: only Claude Code's transcript remains
    const entry = await manager.load(project, sessionId);
    expect(entry.state.items.some((i) => i.kind === 'text' && i.text.includes('PONG'))).toBe(true);
    expect(entry.state.items.some((i) => i.kind === 'user' && i.text === '/hello factory')).toBe(true);
    await manager.send(sessionId, 'What single word did you reply with to my very first message? Reply with only that word.');
    await settled();
    expect(lastText()).toContain('PONG');
  }, T);
});
