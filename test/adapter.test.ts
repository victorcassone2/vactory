import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionEvent } from '../shared/session';
import { buildArgs, childEnv, StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import type { ClaudeCodeProcess } from '../server/claude/adapter';
import { FAKE_CLAUDE, launches, tempDir, waitFor } from './helpers';

describe('buildArgs', () => {
  it('uses the structured stdio interface and never bypasses permissions', () => {
    const a = buildArgs({ cwd: '/p', sessionId: 'id', resume: false });
    expect(a).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--session-id', 'id']));
    expect(a.join(' ')).not.toMatch(/dangerously|bypassPermissions/);
    expect(buildArgs({ cwd: '/p', sessionId: 'id', resume: true })).toEqual(expect.arrayContaining(['--resume', 'id']));
    expect(() => buildArgs({ cwd: '/p', sessionId: 'id', resume: true, permissionMode: 'bypassPermissions' as never })).toThrow(/not allowed/);
  });
});

describe('childEnv', () => {
  it('drops API-key billing and parent-session markers, enables state events', () => {
    const env = childEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'sk', CLAUDECODE: '1', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_CONFIG_DIR: '/c' }, { FACTORY_SESSION_ID: 'x' });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE_MESSAGING_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe('/c'); // user configuration is preserved
    expect(env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS).toBe('1');
    expect(env.FACTORY_SESSION_ID).toBe('x');
  });
});

describe('StreamJsonAdapter (against a protocol-faithful fake CLI)', () => {
  let dir: string;
  let log: string;
  let events: SessionEvent[];
  let proc: ClaudeCodeProcess;

  beforeEach(() => {
    dir = tempDir();
    log = join(dir, 'launches.jsonl');
    process.env.FAKE_CLAUDE_LOG = log;
    events = [];
  });
  afterEach(async () => {
    await proc?.stop();
  });

  const start = (resume = false) => {
    proc = new StreamJsonAdapter(FAKE_CLAUDE).start({ cwd: dir, sessionId: '11111111-1111-1111-1111-111111111111', resume }, (e) => events.push(e));
    return proc;
  };
  const find = <T extends SessionEvent['t']>(t: T, pred: (e: Extract<SessionEvent, { t: T }>) => boolean = () => true) =>
    events.find((e): e is Extract<SessionEvent, { t: T }> => e.t === t && pred(e as Extract<SessionEvent, { t: T }>));

  it('starts in the project directory, streams a reply, and reports commands', async () => {
    start().sendUserMessage('hello');
    await waitFor(() => find('result'), 8000, 'result');
    expect(launches(log)[0].cwd).toBe(dir);
    expect(launches(log)[0].stateEvents).toBe('1');
    expect(find('commands')?.commands.map((c) => c.name)).toContain('hello');
    expect(events.filter((e) => e.t === 'delta').length).toBeGreaterThan(0);
    expect(find('text')?.text).toBe('Echo: hello');
    expect(find('cli_state', (e) => e.state === 'running')).toBeTruthy();
  });

  it('delivers an allow decision (with a selected suggestion) to the pending request', async () => {
    start().sendUserMessage('PERMISSION');
    const req = await waitFor(() => find('permission_request'), 8000, 'permission request');
    expect(req.toolName).toBe('Bash');
    expect(req.suggestions).toHaveLength(1);
    proc.respondPermission(req.requestId, { allow: true, suggestionIndex: 0 });
    await waitFor(() => find('result'));
    expect(find('request_resolved')?.outcome).toBe('allowed');
    expect(find('tool_result')?.text).toContain('addRules');
    expect(() => proc.respondPermission(req.requestId, { allow: true })).toThrow(/no longer pending/);
  });

  it('delivers a deny decision with the person\'s message', async () => {
    start().sendUserMessage('PERMISSION');
    const req = await waitFor(() => find('permission_request'));
    proc.respondPermission(req.requestId, { allow: false, message: 'Use a temp dir instead' });
    await waitFor(() => find('result'));
    expect(find('tool_result')).toMatchObject({ isError: true, text: 'Use a temp dir instead' });
  });

  it('delivers answers to AskUserQuestion', async () => {
    start().sendUserMessage('QUESTION');
    const q = await waitFor(() => find('question_request'));
    expect(q.questions.map((x) => x.question)).toEqual(['Pick a color?', 'Pick toppings?']);
    proc.respondQuestion(q.requestId, { 'Pick a color?': 'Blue', 'Pick toppings?': ['Cheese', 'Olives'] });
    await waitFor(() => find('result'));
    expect(find('text', (t) => t.text.startsWith('Answers'))?.text).toContain('"Pick a color?":"Blue"');
  });

  it('interrupts a streaming turn', async () => {
    start().sendUserMessage('SLOW');
    await waitFor(() => find('delta'));
    proc.interrupt();
    await waitFor(() => find('result'));
    expect(find('interrupt_requested')).toBeTruthy();
    expect(find('interrupted')).toBeTruthy();
    expect(find('result')?.subtype).toBe('error_during_execution');
  });

  it('reports an unexpected exit with stderr, and cancels pending requests', async () => {
    start().sendUserMessage('CRASH');
    const exit = await waitFor(() => find('process', (p) => p.state === 'exited'));
    expect(exit).toMatchObject({ code: 3, expected: false });
    expect(find('activity', (a) => a.entry.kind === 'process')?.entry.detail).toContain('simulated crash');
  });

  it('a requested stop is an expected exit', async () => {
    start();
    await proc.stop();
    expect(find('process', (p) => p.state === 'exited')?.expected).toBe(true);
  });

  it('reports a missing executable instead of crashing', async () => {
    proc = new StreamJsonAdapter(join(dir, 'no-such-claude')).start({ cwd: dir, sessionId: 'x', resume: false }, (e) => events.push(e));
    await waitFor(() => find('process', (p) => p.state === 'exited'));
    expect(find('notice')?.text).toMatch(/Could not start Claude Code/);
  });
});
