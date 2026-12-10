/**
 * A check reads as finished only when its turn ended normally and nothing of it still runs; otherwise the
 * check screens say it is at work (on what, since when), waits for the person, or stopped before it finished.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deriveStatus, emptySession, reduceSession, type SessionEvent } from '../shared/session';
import { checkRunOf } from '../shared/work';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { encodeProjectDir } from '../server/claude/transcripts';
import { SessionManager } from '../server/sessions';
import type { Project } from '../server/store';
import { FAKE_CLAUDE, tempDir, waitFor } from './helpers';

let dir: string;
let project: Project;
let manager: SessionManager;

beforeEach(() => {
  dir = tempDir();
  process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  mkdirSync(join(dir, 'proj'));
  project = { id: 'p1', name: 'proj', path: join(dir, 'proj'), addedAt: '' };
  manager = new SessionManager(new StreamJsonAdapter(FAKE_CLAUDE), { eventsDir: join(dir, 'events'), factoryHome: dir, findForeign: async () => null });
});
afterEach(async () => {
  await manager.shutdown();
  delete process.env.CLAUDE_CONFIG_DIR;
});

// ------------------------------------------------------------------ read from the transcript (Vactory restarted)

let n = 0;
const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 11, 0, s)).toISOString();
const prompt = (text: string, s: number) => ({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: text }, uuid: `u${++n}`, timestamp: at(s) });
const say = (text: string, stop: string | null | undefined, s: number) => ({ parentUuid: null, isSidechain: false, type: 'assistant', message: { id: `m${++n}`, ...(stop === undefined ? {} : { stop_reason: stop }), content: [{ type: 'text', text }] }, uuid: `a${n}`, timestamp: at(s) });
const call = (id: string, s: number) => ({ parentUuid: null, isSidechain: false, type: 'assistant', message: { id: `m${++n}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'dropdb test' } }] }, uuid: `a${n}`, timestamp: at(s) });
const result = (id: string, s: number) => ({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'dropped' }] }, uuid: `r${++n}`, timestamp: at(s) });
const interrupted = (s: number) => ({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, uuid: `i${++n}`, timestamp: at(s) });
const apiError = (s: number) => ({ parentUuid: null, isSidechain: false, isApiErrorMessage: true, type: 'assistant', message: { id: `m${++n}`, model: '<synthetic>', content: [{ type: 'text', text: 'API Error: overloaded' }] }, uuid: `e${n}`, timestamp: at(s) });

async function replayed(lines: object[]) {
  const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const tdir = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', encodeProjectDir(project.path));
  mkdirSync(tdir, { recursive: true });
  writeFileSync(join(tdir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return manager.lastReply(project, id);
}

describe('a check read from its transcript', () => {
  it('interrupted while it wrote its final report: interrupted, and its last line is not its report', async () => {
    const r = await replayed([prompt('/interrogate #12', 0), say('Writing the final report.', 'tool_use', 10), call('t1', 11), result('t1', 12), call('t2', 13), result('t2', 14), interrupted(40)]);
    expect(r).toMatchObject({ text: 'Writing the final report.', finished: false, run: { state: 'interrupted', at: at(40) } });
  });

  it('stopped with no word of it (the process was killed): mid-call, after a mid-turn line, or before any reply', async () => {
    expect((await replayed([prompt('/check', 0), say('Running the specs.', 'tool_use', 1), call('t1', 2)])).run.state).toBe('interrupted');
    expect((await replayed([prompt('/check', 0), say('Writing the final report.', 'tool_use', 1)])).run.state).toBe('interrupted');
    expect((await replayed([prompt('/check', 0), say('The report, cut off', null, 1)])).run.state).toBe('interrupted');
    expect((await replayed([prompt('/check', 0)])).run).toMatchObject({ state: 'interrupted' });
  });

  it('finished: the reply that ended its turn, also after it was interrupted and told to continue', async () => {
    expect(await replayed([prompt('/check', 0), call('t1', 1), result('t1', 2), say('All good.', 'end_turn', 3)])).toMatchObject({ text: 'All good.', finished: true, run: { state: 'finished' } });
    const again = await replayed([prompt('/check', 0), say('Writing the final report.', 'tool_use', 1), call('t1', 2), interrupted(3), prompt('continue', 60), say('The report.', 'end_turn', 70)]);
    expect(again).toMatchObject({ text: 'The report.', finished: true, run: { state: 'finished', at: at(70) } });
  });

  it('a transcript that does not record why a reply stopped: its last reply is taken as the report, as before', async () => {
    expect((await replayed([prompt('/check', 0), say('Done.', undefined, 1)])).run.state).toBe('finished');
  });

  it('ended with an API error: an error, with what Claude Code said', async () => {
    expect((await replayed([prompt('/check', 0), say('Looking.', 'tool_use', 1), call('t1', 2), result('t1', 3), apiError(4)])).run).toMatchObject({ state: 'error', error: 'API Error: overloaded' });
    // A later turn that finished is what counts.
    expect((await replayed([prompt('/check', 0), apiError(1), prompt('continue', 2), say('Done.', 'end_turn', 3)])).run.state).toBe('finished');
  });

  it('a session Vactory cannot read is an error, not a check at work', async () => {
    expect(await manager.lastReply(project, '99999999-9999-4999-8999-999999999999')).toMatchObject({ finished: false, run: { state: 'error', error: expect.stringContaining('cannot read its session') } });
  });
});

// ------------------------------------------------------------------ live, as Claude Code runs it

const state = (id: string) => manager.get(id).state;
const run = async (id: string) => (await manager.lastReply(project, id)).run;

describe('a check Vactory runs', () => {
  it('finished when its turn ended normally', async () => {
    const id = manager.create(project);
    await manager.send(id, 'hello');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect(await manager.lastReply(project, id)).toMatchObject({ finished: true, run: { state: 'finished', at: expect.any(String) } });
  });

  it('at work: running, then interrupted (the turn Claude Code reported), with when it last wrote anything', async () => {
    const id = manager.create(project);
    await manager.send(id, 'SLOW');
    await waitFor(() => state(id).items.some((i) => i.kind === 'text'));
    const busy = await run(id);
    expect(busy.state).toBe('running');
    expect(Date.now() - Date.parse(busy.at!)).toBeLessThan(2000);
    manager.interrupt(id);
    await waitFor(() => deriveStatus(state(id)) === 'interrupted');
    expect(await manager.lastReply(project, id)).toMatchObject({ finished: false, run: { state: 'interrupted' } });
  });

  it('waiting for the person, on the call it asks permission for', async () => {
    const id = manager.create(project);
    await manager.send(id, 'PERMISSION');
    await waitFor(() => deriveStatus(state(id)) === 'waiting_permission');
    expect(await run(id)).toMatchObject({ state: 'waiting', step: { name: 'Bash', input: { command: 'touch x', description: 'Create x' } } });
  });

  it('working in the background after its turn ended: not finished until that work is done', async () => {
    const id = manager.create(project);
    await manager.send(id, 'BACKGROUND');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect(await manager.lastReply(project, id)).toMatchObject({ finished: false, run: { state: 'background', background: 1 } });
    await waitFor(() => state(id).background.length === 0, 4000, 'background finished');
    expect(await manager.lastReply(project, id)).toMatchObject({ finished: true, run: { state: 'finished' } });
  });

  it('ended with an error, or its process died mid-turn: an error', async () => {
    const a = manager.create(project);
    await manager.send(a, 'ERROR');
    await waitFor(() => deriveStatus(state(a)) === 'error');
    expect(await manager.lastReply(project, a)).toMatchObject({ finished: false, run: { state: 'error', error: expect.any(String) } });
    const b = manager.create(project);
    await manager.send(b, 'CRASH');
    await waitFor(() => state(b).process.state === 'exited', 8000, 'crash');
    expect(await run(b)).toMatchObject({ state: 'error', error: expect.stringContaining('exited unexpectedly') });
  });

  it('stopped mid-turn by Vactory (no turn end): interrupted, though an earlier turn finished', async () => {
    const id = manager.create(project);
    await manager.send(id, 'hello');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    await manager.send(id, 'SLOW');
    await waitFor(() => state(id).items.filter((i) => i.kind === 'text').length === 2 && deriveStatus(state(id)) === 'running');
    await manager.stop(id);
    await waitFor(() => state(id).process.state === 'exited');
    expect(await manager.lastReply(project, id)).toMatchObject({ finished: false, run: { state: 'interrupted' } });
    // Continue: told to go on, it finishes.
    await manager.send(id, 'Continue from where you stopped.');
    await waitFor(() => deriveStatus(state(id)) === 'completed', 8000, 'continued');
    expect((await run(id)).state).toBe('finished');
  });
});

describe('what a check at work is on', () => {
  it('the main conversation’s tool call in progress (not a sub-agent’s), or thinking; when it last wrote anything', () => {
    const ts = '2026-12-10T11:00:00.000Z';
    let s = emptySession('s', 'p');
    for (const e of [
      { t: 'process', state: 'live', pid: 1, ts },
      { t: 'cli_state', state: 'running' },
      { t: 'tool_use', id: 'a1', name: 'Agent', input: { description: 'Adversary A', prompt: 'x'.repeat(500) }, parentToolUseId: null, ts },
      { t: 'tool_use', id: 's1', name: 'Bash', input: { command: 'sub-agent work' }, parentToolUseId: 'a1', ts: '2026-12-10T11:05:00.000Z' },
    ] as SessionEvent[])
      s = reduceSession(s, e);
    const r = checkRunOf(s, Date.parse('2026-12-10T11:09:00.000Z'));
    expect(r).toMatchObject({ state: 'running', at: '2026-12-10T11:09:00.000Z', step: { name: 'Agent', input: { description: 'Adversary A' } } });
    expect(r.step!.input.prompt.length).toBeLessThan(310); // short text fields only
    s = reduceSession(reduceSession(s, { t: 'tool_result', toolUseId: 'a1', isError: false, text: 'done', truncated: false, ts }), { t: 'thinking', active: true });
    expect(checkRunOf(s)).toMatchObject({ state: 'running', thinking: true });
    expect(checkRunOf(s).step).toBeUndefined();
  });
});
