import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionEvent } from '../shared/session';
import { normalizeUserContent } from '../server/claude/normalize';
import { encodeProjectDir, listTranscripts } from '../server/claude/transcripts';
import { buildArgs, childEnv, StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import type { ClaudeCodeAdapter, ClaudeCodeProcess, StartOptions } from '../server/claude/adapter';
import { withChosenModel } from '../server/app';
import { FAKE_CLAUDE, launches, tempDir, waitFor } from './helpers';

describe('buildArgs', () => {
  it('uses the structured stdio interface and never bypasses permissions', () => {
    const a = buildArgs({ cwd: '/p', sessionId: 'id', resume: false });
    expect(a).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--session-id', 'id']));
    expect(a.join(' ')).not.toMatch(/dangerously|bypassPermissions/);
    expect(buildArgs({ cwd: '/p', sessionId: 'id', resume: true })).toEqual(expect.arrayContaining(['--resume', 'id']));
    expect(() => buildArgs({ cwd: '/p', sessionId: 'id', resume: true, permissionMode: 'bypassPermissions' as never })).toThrow(/not allowed/);
  });

  it('passes a chosen model and effort, and nothing else: Claude Code ignores an unknown effort with only a warning', () => {
    const a = buildArgs({ cwd: '/p', sessionId: 'id', resume: true, model: 'sonnet', effort: 'xhigh' });
    expect(a.join(' ')).toContain('--model sonnet');
    expect(a.join(' ')).toContain('--effort xhigh');
    const none = buildArgs({ cwd: '/p', sessionId: 'id', resume: false });
    expect(none).not.toContain('--model');
    expect(none).not.toContain('--effort');
    expect(() => buildArgs({ cwd: '/p', sessionId: 'id', resume: false, model: '--dangerously-skip-permissions' as never })).toThrow(/Model not allowed/);
    expect(() => buildArgs({ cwd: '/p', sessionId: 'id', resume: false, effort: 'turbo' as never })).toThrow(/Effort not allowed/);
  });
});

describe('withChosenModel', () => {
  it('gives every start the chosen model and effort, as chosen at that start, unless the start names its own', () => {
    const seen: StartOptions[] = [];
    const base: ClaudeCodeAdapter = { name: 'x', start: (o) => (seen.push(o), {} as ClaudeCodeProcess) };
    let prefs: { model?: 'opus' | 'haiku' | null; effort?: 'high' | null } = {};
    const a = withChosenModel(base, () => prefs);
    a.start({ cwd: '/p', sessionId: '1', resume: false }, () => {});
    prefs = { model: 'opus', effort: 'high' };
    a.start({ cwd: '/p', sessionId: '2', resume: true, ephemeral: true }, () => {});
    a.start({ cwd: '/p', sessionId: '3', resume: false, model: 'haiku' }, () => {});
    prefs = { model: null, effort: null };
    a.start({ cwd: '/p', sessionId: '4', resume: false }, () => {});
    expect(seen.map((o) => [o.sessionId, o.model, o.effort])).toEqual([
      ['1', undefined, undefined],
      ['2', 'opus', 'high'],
      ['3', 'haiku', 'high'],
      ['4', undefined, undefined],
    ]);
    expect(seen[1].ephemeral).toBe(true);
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

  it('counts each turn’s tokens once, by model: what the totals grew by, and a resumed session’s first turn from its own calls', async () => {
    const results = () => events.filter((e): e is Extract<SessionEvent, { t: 'result' }> => e.t === 'result');
    const turn = { 'fake-model': { input: 10, cacheWrite: 200, cacheRead: 1000, output: 5 }, 'fake-small': { input: 40, cacheWrite: 0, cacheRead: 0, output: 3 } };
    start().sendUserMessage('hello');
    await waitFor(() => results().length === 1, 8000, 'first result');
    proc.sendUserMessage('again');
    await waitFor(() => results().length === 2, 8000, 'second result');
    expect(results().map((r) => r.tokens)).toEqual([turn, turn]);
    expect(results()[0].limits).toEqual([{ window: 'seven_day', utilization: 0.16, resetsAt: expect.stringMatching(/^\d{4}-/) }]);
    await proc.stop();

    // Resumed, Claude Code starts from the session's earlier totals (500k cache reads here): they were counted before.
    events = [];
    start(true).sendUserMessage('hello');
    await waitFor(() => results().length === 1, 8000, 'first result after resume');
    proc.sendUserMessage('again');
    await waitFor(() => results().length === 2, 8000, 'second result after resume');
    // The first turn: its messages (the background model's calls are not among them); then the growth again.
    expect(results().map((r) => r.tokens)).toEqual([{ 'fake-model': turn['fake-model'] }, turn]);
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

describe('history with attachments', () => {
  it('shows the names of attachments a prompt was sent with, never their contents', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const content = [
      { type: 'text', text: 'What is in these?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BBBB' }, title: 'spec.pdf' },
      { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'notes' } },
    ];
    const [e] = normalizeUserContent(content, ts, { includePrompts: true, idPrefix: 'h' });
    expect(e).toEqual({ t: 'user', id: 'h:0', text: 'What is in these?', ts, origin: 'history', attachments: [{ kind: 'image', name: 'Image' }, { kind: 'pdf', name: 'spec.pdf' }, { kind: 'text', name: 'Document' }] });
    // A prompt that was only an image still appears.
    expect(normalizeUserContent([content[1]], ts, { includePrompts: true, idPrefix: 'h2' })).toEqual([{ t: 'user', id: 'h2:a', text: '', ts, origin: 'history', attachments: [{ kind: 'image', name: 'Image' }] }]);
    // Live output never turns blocks into prompts (Vactory records its own).
    expect(normalizeUserContent(content, ts, { includePrompts: false, idPrefix: 'l' })).toEqual([]);
  });
});

describe('session list', () => {
  it('lists a session whose first message is larger than any read window (a pasted screenshot)', async () => {
    const dir = tempDir();
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'cfg');
    try {
      const cwd = join(dir, 'proj');
      const tdir = join(dir, 'cfg', 'projects', encodeProjectDir(cwd));
      mkdirSync(tdir, { recursive: true });
      const id = '11111111-2222-4333-8444-555555555555';
      const lines = [
        { type: 'queue-operation', operation: 'enqueue' },
        { type: 'user', timestamp: '2026-12-04T05:00:00.000Z', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(700_000) } }, { type: 'text', text: 'Analyze this screenshot' }] } },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }] } },
      ];
      writeFileSync(join(tdir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      expect(await listTranscripts(cwd)).toEqual([expect.objectContaining({ sessionId: id, title: 'Analyze this screenshot', createdAt: '2026-12-04T05:00:00.000Z' })]);
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  });
});
