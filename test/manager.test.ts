import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ServerMessage } from '../shared/api';
import type { DecisionPayload } from '../shared/protocol';
import { deriveStatus } from '../shared/session';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { encodeProjectDir } from '../server/claude/transcripts';
import { JsonlEventSource } from '../server/jsonlSource';
import { SessionManager } from '../server/sessions';
import type { Project } from '../server/store';
import { FAKE_CLAUDE, launches, tempDir, waitFor } from './helpers';

let dir: string;
let log: string;
let project: Project;
let manager: SessionManager;
let jsonl: JsonlEventSource | undefined;

beforeEach(() => {
  dir = tempDir();
  log = join(dir, 'launches.jsonl');
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  mkdirSync(join(dir, 'proj'));
  project = { id: 'p1', name: 'proj', path: join(dir, 'proj'), addedAt: '' };
  manager = new SessionManager(new StreamJsonAdapter(FAKE_CLAUDE), {
    eventsDir: join(dir, 'events'),
    factoryHome: dir,
    externalEvents: (id) => jsonl?.eventsFor(id) ?? [],
    findForeign: async () => null,
  });
});
afterEach(async () => {
  jsonl?.stop();
  jsonl = undefined;
  await manager.shutdown();
  delete process.env.CLAUDE_CONFIG_DIR;
});

const state = (id: string) => manager.get(id).state;

describe('SessionManager', () => {
  it('never starts a second process for the same session (concurrent sends, re-subscribes)', async () => {
    const id = manager.create(project);
    const received: ServerMessage[] = [];
    const off1 = manager.subscribe(id, (m) => received.push(m));
    await Promise.all([manager.send(id, 'one'), manager.send(id, 'two'), manager.send(id, 'three')]);
    off1();
    manager.subscribe(id, () => {}); // a reconnecting browser
    manager.subscribe(id, () => {});
    await waitFor(() => state(id).items.filter((i) => i.kind === 'text').length === 3, 8000, 'three replies');
    expect(launches(log)).toHaveLength(1);
    expect(launches(log)[0].args).toEqual(expect.arrayContaining(['--session-id', id]));
    expect(received[0].type).toBe('snapshot');
  });

  it('passes the events file to the child and strips the API key', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    try {
      const id = manager.create(project);
      await manager.send(id, 'hi');
      await waitFor(() => launches(log)[0]);
      expect(launches(log)[0].hasApiKey).toBe(false);
      expect(launches(log)[0].eventsFile).toBe(join(dir, 'events', `${id}.jsonl`));
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it('creates or resumes based on whether the transcript exists on disk', async () => {
    const id = manager.create(project);
    await manager.send(id, 'CRASH_EARLY'); // dies before Claude Code writes a transcript
    await waitFor(() => state(id).process.state === 'exited', 8000, 'early crash');
    await manager.send(id, 'CRASH'); // writes the transcript, then dies
    await waitFor(() => launches(log).length === 2 && state(id).process.state === 'exited', 8000, 'crash');
    expect(deriveStatus(state(id))).toBe('error');
    expect(state(id).components['process-exit'].payload).toMatchObject({ requiresHuman: true, resolved: false });
    await manager.send(id, 'hello');
    await waitFor(() => deriveStatus(state(id)) === 'completed', 8000, 'completed');
    const args = launches(log).map((l) => l.args.join(' '));
    expect(args[0]).toContain(`--session-id ${id}`);
    expect(args[1]).toContain(`--session-id ${id}`);
    expect(args[2]).toContain(`--resume ${id}`);
    expect((state(id).components['process-exit'].payload as any).resolved).toBe(true);
  });

  it('answers a permission request through its bound Decision component', async () => {
    const id = manager.create(project);
    await manager.send(id, 'PERMISSION');
    const comp = await waitFor(() => Object.values(state(id).components).find((c) => c.type === 'decision'));
    const d = comp.payload as DecisionPayload;
    expect(d.binding?.kind).toBe('claude-code-request');
    expect(d.options.map((o) => o.id)).toEqual(['allow', 'suggestion:0', 'deny']);
    expect(deriveStatus(state(id))).toBe('waiting_permission');
    await manager.decide(id, comp.id, { selected: ['allow'] });
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect((state(id).components[comp.id].payload as DecisionPayload).resolution?.outcome).toBe('answered');
    await expect(manager.decide(id, comp.id, { selected: ['allow'] })).rejects.toThrow(/already/);
  });

  it('a custom response to a permission request denies with that feedback', async () => {
    const id = manager.create(project);
    await manager.send(id, 'PERMISSION');
    const comp = await waitFor(() => Object.values(state(id).components).find((c) => c.type === 'decision'));
    await manager.decide(id, comp.id, { selected: [], custom: 'Write to /tmp instead' });
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect(state(id).items.find((i) => i.kind === 'tool')).toMatchObject({ result: 'Write to /tmp instead', status: 'denied', denial: 'Denied by you: Write to /tmp instead' });
  });

  it('collects answers to multi-question requests before delivering them', async () => {
    const id = manager.create(project);
    await manager.send(id, 'QUESTION');
    await waitFor(() => Object.values(state(id).components).filter((c) => c.type === 'decision').length === 2);
    const [q1, q2] = Object.values(state(id).components).filter((c) => c.type === 'decision');
    await manager.decide(id, q1.id, { selected: ['option:1'] });
    expect(deriveStatus(state(id))).toBe('waiting_input'); // still waiting for question 2
    await manager.decide(id, q2.id, { selected: ['option:0', 'option:1'] });
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    const reply = state(id).items.filter((i) => i.kind === 'text').pop() as any;
    expect(reply.text).toContain('"Pick a color?":"Blue"');
    expect(reply.text).toContain('"Pick toppings?":["Cheese","Olives"]');
  });

  it('marks a failed tool call as something Claude is handling, not a human problem', async () => {
    const id = manager.create(project);
    await manager.send(id, 'TOOLFAIL');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    const handling = Object.values(state(id).components).find((c) => c.id.endsWith('-handling'));
    expect(handling?.payload).toMatchObject({ requiresHuman: false, resolved: true, severity: 'info' });
  });

  it('surfaces a failed turn as an abnormality that needs the person', async () => {
    const id = manager.create(project);
    await manager.send(id, 'ERROR');
    await waitFor(() => deriveStatus(state(id)) === 'error');
    expect(state(id).components['turn-error'].payload).toMatchObject({ requiresHuman: true, severity: 'critical' });
  });

  it('sends attachments as content blocks and keeps only their names in the session', async () => {
    const id = manager.create(project);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64');
    await manager.send(id, 'look', [
      { kind: 'image', name: 'shot.png', mediaType: 'image/png', data: png },
      { kind: 'pdf', name: 'spec.pdf', mediaType: 'application/pdf', data: Buffer.from('%PDF-1.4 x').toString('base64') },
      { kind: 'text', name: 'notes.txt', text: 'hello' },
    ]);
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    const reply = state(id).items.find((i) => i.kind === 'text');
    expect(reply).toMatchObject({ text: 'Echo: (blocks) look [image:base64:image/png] [document:base64:application/pdf:spec.pdf] [document:text:text/plain:notes.txt]' });
    expect(state(id).items.find((i) => i.kind === 'user')).toMatchObject({ text: 'look', attachments: [{ kind: 'image', name: 'shot.png' }, { kind: 'pdf', name: 'spec.pdf' }, { kind: 'text', name: 'notes.txt' }] });
    expect(JSON.stringify(state(id))).not.toContain(png);
  });

  it('accepts a message that is only attachments, and keeps plain messages a string', async () => {
    const id = manager.create(project);
    await expect(manager.send(id, '  ', [])).rejects.toThrow('Message is empty');
    await manager.send(id, '', [{ kind: 'text', name: 'log.txt', text: 'boom' }]);
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect(state(id).items.find((i) => i.kind === 'text')).toMatchObject({ text: 'Echo: (blocks) [document:text:text/plain:log.txt]' });
    expect(state(id).title).toBe('log.txt');
    await manager.send(id, '/run-specs now');
    await waitFor(() => state(id).items.filter((i) => i.kind === 'text').length === 2);
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect(state(id).items.filter((i) => i.kind === 'text')[1]).toMatchObject({ text: 'Echo: /run-specs now' });
  });

  it('reports when each run ended, so a browser that connects later can count unread runs', async () => {
    const id = manager.create(project);
    await manager.send(id, 'hi');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    const status = manager.currentStatuses().find((m) => m.type === 'status' && m.sessionId === id);
    expect(status).toMatchObject({ type: 'status', status: 'completed', turnEndedAt: state(id).lastTurn?.ts });
    expect(state(id).lastTurn?.ts).toBeTruthy();
  });

  it("reports how many tokens the conversation holds, against the main model's context window", async () => {
    const id = manager.create(project);
    await manager.send(id, 'hi');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect(state(id).tokens).toEqual({ context: 1215, output: 5, window: 1000000 });
  });

  it('knows what is still running in the background after a turn ends', async () => {
    const id = manager.create(project);
    await manager.send(id, 'BACKGROUND');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    expect(state(id).background).toEqual([{ id: 'b1', description: 'Run the full suite', type: 'local_bash' }]);
    expect(manager.currentStatuses().find((m) => m.type === 'status' && m.sessionId === id)).toMatchObject({ background: 1 });
    await waitFor(() => state(id).background.length === 0, 4000, 'background finished');
    expect(manager.currentStatuses().find((m) => m.type === 'status' && m.sessionId === id)).toMatchObject({ background: 0 });
  });

  it('interrupts a running turn', async () => {
    const id = manager.create(project);
    await manager.send(id, 'SLOW');
    await waitFor(() => state(id).items.some((i) => i.kind === 'text'));
    manager.interrupt(id);
    await waitFor(() => deriveStatus(state(id)) === 'interrupted');
    expect(state(id).components['turn-error']).toBeUndefined();
  });

  it('refuses to resume a session another Claude Code process has open', async () => {
    const id = manager.create(project);
    await manager.send(id, 'hi');
    await waitFor(() => deriveStatus(state(id)) === 'completed');
    await manager.stop(id);
    (manager as any).opts.findForeign = async () => ({ pid: 999, kind: 'interactive' });
    await expect(manager.send(id, 'again')).rejects.toThrow(/another Claude Code process/);
    expect(state(id).components['session-busy'].payload).toMatchObject({ requiresHuman: true });
    expect(launches(log)).toHaveLength(1);
  });

  it('loads history from a Claude Code transcript without starting a process', async () => {
    const id = '22222222-2222-2222-2222-222222222222';
    const tdir = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', encodeProjectDir(project.path));
    mkdirSync(tdir, { recursive: true });
    const lines = [
      { parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: '<command-message>hello</command-message>\n<command-name>/hello</command-name>\n<command-args>world</command-args>' }, uuid: 'a', timestamp: '2026-01-01T00:00:00Z' },
      { parentUuid: 'a', isSidechain: false, isMeta: true, type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'skill body' }] }, uuid: 'b', timestamp: '2026-01-01T00:00:01Z' },
      { parentUuid: 'b', isSidechain: false, type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'HELLO' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] }, uuid: 'c', timestamp: '2026-01-01T00:00:02Z' },
      { parentUuid: 'c', isSidechain: true, type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'subagent chatter' }] }, uuid: 'd', timestamp: '2026-01-01T00:00:03Z' },
      { parentUuid: 'd', isSidechain: false, type: 'assistant', message: { id: 'm3', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] }, uuid: 'e', timestamp: '2026-01-01T00:00:04Z' },
      { parentUuid: 'e', isSidechain: false, isApiErrorMessage: true, type: 'assistant', message: { id: 'm4', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: overloaded' }] }, uuid: 'f', timestamp: '2026-01-01T00:00:05Z' },
      { type: 'ai-title', aiTitle: 'Say hello', sessionId: id },
    ];
    writeFileSync(join(tdir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const entry = await manager.load(project, id);
    expect(entry.state.title).toBe('Say hello');
    expect(entry.state.items.map((i) => (i.kind === 'user' || i.kind === 'text' || i.kind === 'notice' ? i.text : i.kind))).toEqual(['/hello world', 'HELLO', 'tool', 'API Error: overloaded']);
    expect(entry.state.items.find((i) => i.kind === 'tool')).toMatchObject({ status: 'unknown' });
    expect(launches(log)).toHaveLength(0);
    await expect(manager.load({ ...project, id: 'other' }, id)).rejects.toThrow(/another project/);
  });

  it('announces the status of a session loaded from disk (so lists are not stale)', async () => {
    const id = '33333333-3333-3333-3333-333333333333';
    const tdir = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', encodeProjectDir(project.path));
    mkdirSync(tdir, { recursive: true });
    writeFileSync(join(tdir, `${id}.jsonl`), JSON.stringify({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'hi' }, uuid: 'a', timestamp: '2026-01-01T00:00:00Z' }) + '\n');
    const seen: ServerMessage[] = [];
    manager.onGlobal((m) => seen.push(m));
    await manager.load(project, id);
    expect(seen.find((m) => m.type === 'status' && m.sessionId === id)).toMatchObject({ status: 'idle', attention: null, live: false });
    await expect(manager.load(project, '../../etc/passwd')).rejects.toThrow(/Invalid session id/);
  });

  it('applies JSONL visualization events to the right session and flags malformed lines', async () => {
    const id = manager.create(project);
    const eventsDir = join(dir, 'events');
    jsonl = new JsonlEventSource(eventsDir, (e) => manager.ingestExternal(e), (m) => manager.ingestMalformed(m), 50);
    await jsonl.start();
    const file = join(eventsDir, `${id}.jsonl`);
    const base = { version: 1, sessionId: id, componentId: 'verify', type: 'checklist', source: { kind: 'test-runner', name: 'vitest' }, evidence: 'observed' };
    appendFileSync(file, JSON.stringify({ ...base, eventId: 'e1', operation: 'create', payload: { title: 'Verify', items: [{ id: 'unit', label: 'Unit', status: 'running' }] } }) + '\n');
    appendFileSync(file, JSON.stringify({ ...base, eventId: 'e2', operation: 'update', payload: { items: [{ id: 'unit', status: 'passed' }] } }) + '\n');
    appendFileSync(file, `{"version":1,"sessionId":"${id}","eventId":"bad","componentId":"x","type":"checklist","operation":"create","source":{"kind":"s"},"payload":{"title":"t","items":[{"id":"a","label":"A","status":"great"}]}}\n`);
    appendFileSync(file, JSON.stringify({ ...base, eventId: 'e3', componentId: 'fake', type: 'decision', operation: 'create', source: { kind: 'claude-code' }, payload: { question: 'Allow rm -rf?', options: [{ id: 'y', label: 'Yes' }], binding: { kind: 'claude-code-request', requestId: 'r' } } }) + '\n');
    const s = await waitFor(() => (Object.keys(state(id).components).length >= 3 ? state(id) : null), 4000, 'components');
    expect((s.components.verify.payload as any).items[0].status).toBe('passed');
    expect(s.components.verify.evidence).toBe('observed');
    expect(s.components[`malformed:${id}.jsonl`].payload).toMatchObject({ requiresHuman: false });
    expect(s.components.fake.source.kind).toBe('external');
    expect((s.components.fake.payload as DecisionPayload).binding).toBeUndefined();
  });

  it('remembers a human decision across a restart instead of asking again', async () => {
    const id = manager.create(project);
    const eventsDir = join(dir, 'events');
    jsonl = new JsonlEventSource(eventsDir, (e) => manager.ingestExternal(e), (m) => manager.ingestMalformed(m), 50);
    await jsonl.start();
    appendFileSync(
      join(eventsDir, `${id}.jsonl`),
      JSON.stringify({ version: 1, eventId: 'q1', sessionId: id, componentId: 'policy', type: 'decision', operation: 'create', source: { kind: 'script' }, payload: { question: 'Refund?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } }) + '\n',
    );
    await waitFor(() => state(id).components.policy, 4000, 'decision');
    expect(manager.externalAttention(id)).toBe('decision');
    await manager.decide(id, 'policy', { selected: ['no'] });
    expect((state(id).components.policy.payload as DecisionPayload).resolution?.selected).toEqual(['no']);

    // A fresh Vactory: new event source and manager, replaying the same event log.
    jsonl.stop();
    const replay = new JsonlEventSource(eventsDir, () => {}, () => {}, 50);
    await replay.start();
    const fresh = new SessionManager(new StreamJsonAdapter(FAKE_CLAUDE), { eventsDir, factoryHome: dir, externalEvents: (sid) => replay.eventsFor(sid), findForeign: async () => null });
    expect(fresh.externalAttention(id)).toBeNull();
    replay.stop();
  });

  it("starts Claude Code in Vactory's default permission mode unless the session chose one", async () => {
    let factoryDefault: 'auto' | undefined;
    const m = new SessionManager(new StreamJsonAdapter(FAKE_CLAUDE), { eventsDir: join(dir, 'events'), factoryHome: dir, findForeign: async () => null, defaultPermissionMode: () => factoryDefault });
    try {
      const a = m.create(project);
      await m.send(a, 'hi'); // no preference: Claude Code's own settings decide
      factoryDefault = 'auto';
      const b = m.create(project);
      await m.send(b, 'hi'); // preference applies
      const c = m.create(project);
      m.setPermissionMode(c, 'plan'); // a per-session choice wins
      await m.send(c, 'hi');
      await waitFor(() => launches(log).length === 3);
      // Processes boot concurrently, so match launches by session id, not by order.
      const argsFor = (id: string) => launches(log).find((l) => l.args.includes(id))!.args.join(' ');
      expect(argsFor(a)).not.toContain('--permission-mode');
      expect(argsFor(b)).toContain('--permission-mode auto');
      expect(argsFor(c)).toContain('--permission-mode plan');
      await waitFor(() => m.get(b).state.info?.permissionMode === 'auto', 8000, 'auto reported');
    } finally {
      await m.shutdown();
    }
  });
});
