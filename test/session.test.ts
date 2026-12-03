import { describe, expect, it } from 'vitest';
import { deriveStatus, emptySession, reduceSession, type SessionEvent, type SessionState } from '../shared/session';

const ts = '2026-01-01T00:00:00.000Z';
const run = (events: SessionEvent[], s: SessionState = emptySession('s', 'p')) => events.reduce(reduceSession, s);

const turnStart: SessionEvent[] = [
  { t: 'process', state: 'starting', ts },
  { t: 'process', state: 'live', pid: 1, ts },
  { t: 'user', id: 'u1', text: 'hi', ts, origin: 'factory' },
  { t: 'cli_state', state: 'running' },
];

describe('session status is derived from execution events', () => {
  it('idle → starting → running → completed', () => {
    expect(deriveStatus(emptySession('s', 'p'))).toBe('idle');
    expect(deriveStatus(run(turnStart.slice(0, 1)))).toBe('starting');
    const running = run(turnStart);
    expect(deriveStatus(running)).toBe('running');
    const done = run([{ t: 'result', subtype: 'success', isError: false, ts }, { t: 'cli_state', state: 'idle' }], running);
    expect(deriveStatus(done)).toBe('completed');
  });

  it('waiting for permission, then running again once answered', () => {
    let s = run([
      ...turnStart,
      { t: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' }, parentToolUseId: null, ts },
      { t: 'permission_request', requestId: 'r1', toolUseId: 't1', toolName: 'Bash', input: {}, suggestions: [], ts },
    ]);
    expect(deriveStatus(s)).toBe('waiting_permission');
    s = run([{ t: 'request_resolved', requestId: 'r1', outcome: 'allowed', ts }], s);
    expect(deriveStatus(s)).toBe('running');
  });

  it('waiting for user input on questions', () => {
    const s = run([...turnStart, { t: 'question_request', requestId: 'q', questions: [{ question: 'A?', options: [] }], ts }]);
    expect(deriveStatus(s)).toBe('waiting_input');
  });

  it('interrupted, and the next turn clears it', () => {
    let s = run([...turnStart, { t: 'interrupt_requested', ts }, { t: 'interrupted', ts }, { t: 'result', subtype: 'error_during_execution', isError: true, ts }, { t: 'cli_state', state: 'idle' }]);
    expect(deriveStatus(s)).toBe('interrupted');
    expect(s.lastTurn?.isError).toBe(false);
    s = run([{ t: 'cli_state', state: 'running' }], s);
    expect(deriveStatus(s)).toBe('running');
    expect(s.turnInterrupted).toBe(false);
  });

  it('a delivered message shows as running before Claude Code reports the turn (no stale outcome)', () => {
    let s = run([...turnStart, { t: 'interrupted', ts }, { t: 'result', subtype: 'error_during_execution', isError: true, ts }, { t: 'cli_state', state: 'idle' }]);
    expect(deriveStatus(s)).toBe('interrupted');
    s = run([{ t: 'user', id: 'u2', text: 'next', ts, origin: 'factory' }], s);
    expect(deriveStatus(s)).toBe('running');
    s = run([{ t: 'cli_state', state: 'running' }, { t: 'result', subtype: 'success', isError: false, ts }, { t: 'cli_state', state: 'idle' }], s);
    expect(deriveStatus(s)).toBe('completed');
    // History replay never implies a live turn.
    expect(deriveStatus(run([{ t: 'user', id: 'h', text: 'old', ts, origin: 'history' }]))).toBe('idle');
  });

  it('error when a turn fails without an interrupt', () => {
    const s = run([...turnStart, { t: 'result', subtype: 'error_during_execution', isError: true, ts }]);
    expect(deriveStatus(s)).toBe('error');
  });

  it('error when the process dies, cancelling pending requests and settling tools', () => {
    const s = run([
      ...turnStart,
      { t: 'tool_use', id: 't1', name: 'Bash', input: {}, parentToolUseId: null, ts },
      { t: 'permission_request', requestId: 'r1', toolName: 'Bash', input: {}, suggestions: [], ts },
      { t: 'process', state: 'exited', code: 3, signal: null, expected: false, ts },
    ]);
    expect(deriveStatus(s)).toBe('error');
    expect(s.items.find((i) => i.kind === 'permission')).toMatchObject({ status: 'cancelled' });
    expect(s.items.find((i) => i.kind === 'tool')).toMatchObject({ status: 'interrupted' });
  });

  it('a requested stop is not an error', () => {
    const s = run([...turnStart, { t: 'result', subtype: 'success', isError: false, ts }, { t: 'process', state: 'exited', code: 0, signal: null, expected: true, ts }]);
    expect(deriveStatus(s)).toBe('completed');
  });

  it('a failing tool call while running does not change the execution state', () => {
    const s = run([
      ...turnStart,
      { t: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' }, parentToolUseId: null, ts },
      { t: 'tool_result', toolUseId: 't1', isError: true, text: 'Exit code 1', truncated: false, ts },
    ]);
    expect(deriveStatus(s)).toBe('running');
    expect(s.items.find((i) => i.kind === 'tool')).toMatchObject({ status: 'error' });
  });
});

describe('conversation reduction', () => {
  it('streams deltas into one message and finalizes it', () => {
    const s = run([
      ...turnStart,
      { t: 'delta', messageId: 'm1', index: 0, text: 'Hel', ts },
      { t: 'delta', messageId: 'm1', index: 0, text: 'lo', ts },
      { t: 'text', messageId: 'm1', text: 'Hello', ts },
    ]);
    const texts = s.items.filter((i) => i.kind === 'text');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatchObject({ text: 'Hello', streaming: false });
  });

  it('records files changed through edit tools, but not denied or failed ones', () => {
    const s = run([
      ...turnStart,
      { t: 'tool_use', id: 'a', name: 'Edit', input: { file_path: '/p/a.ts' }, parentToolUseId: null, ts },
      { t: 'tool_result', toolUseId: 'a', isError: false, text: 'ok', truncated: false, ts },
      { t: 'tool_use', id: 'b', name: 'Write', input: { file_path: '/p/b.ts' }, parentToolUseId: null, ts },
      { t: 'tool_result', toolUseId: 'b', isError: true, text: 'nope', truncated: false, ts },
      { t: 'tool_use', id: 'c', name: 'Write', input: { file_path: '/p/c.ts' }, parentToolUseId: null, ts },
      { t: 'permission_denied', toolUseId: 'c', message: 'denied' },
      { t: 'tool_result', toolUseId: 'c', isError: false, text: '', truncated: false, ts },
    ]);
    expect(Object.keys(s.touchedFiles)).toEqual(['/p/a.ts']);
  });

  it('ignores duplicate visualization events by id', () => {
    const event = { version: 1 as const, eventId: 'dup', sessionId: 's', componentId: 'c', source: { kind: 'x' }, type: 'artifact' as const, operation: 'create' as const, payload: { path: 'a.md', kind: 'other' as const } };
    const s = run([{ t: 'viz', event }, { t: 'viz', event: { ...event, payload: { path: 'b.md', kind: 'other' as const } } }]);
    expect((s.components.c.payload as any).path).toBe('a.md');
  });
});
