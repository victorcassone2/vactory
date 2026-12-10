import { spawnSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { encodeProjectDir } from '../server/claude/transcripts';
import { ImproveStore } from '../server/improve';
import { SessionManager } from '../server/sessions';
import { ViewedSessions } from '../server/viewedSessions';
import { artifactDetail, supportingFileAllowed } from '../server/system/detail';
import { discover, type Inventory } from '../server/system/discovery';
import { captureEffective } from '../server/system/effective';
import { FAKE_CLAUDE, launches, tempDir, waitFor } from './helpers';

let dir: string;
let root: string;
let inv: Inventory;
const SECRET = 'sk-super-secret-value';

function write(rel: string, text: string) {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
}

beforeAll(async () => {
  dir = tempDir();
  root = join(dir, 'proj');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
  mkdirSync(join(dir, 'claude-config', 'skills', 'review'), { recursive: true });
  writeFileSync(join(dir, 'claude-config', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Review a change.\n---\nReview it.\n');
  // Skills synced from claude.ai: the sync manifest says who provides each one.
  const synced = join(dir, 'claude-config', 'skills', 'synced', 'acct');
  for (const n of ['docx', 'my-upload', 'unlisted']) {
    mkdirSync(join(synced, n), { recursive: true });
    writeFileSync(join(synced, n, 'SKILL.md'), `---\nname: ${n}\ndescription: ${n}\n---\nBody.\n`);
  }
  writeFileSync(join(synced, 'manifest.json'), JSON.stringify({ skills: [{ name: 'docx', source: 'anthropic' }, { name: 'my-upload', source: 'user' }] }));
  // Speaks about CLAUDE.md files in general; that is not a reference to the project's CLAUDE.md.
  writeFileSync(join(dir, 'claude-config', 'CLAUDE.md'), 'Follow project-specific `CLAUDE.md` files.\n');
  write('CLAUDE.md', '# Project\nRun the specs with `/run-specs` before finishing.\nSee @docs/conventions.md for style and the [checkout spec](specs/checkout.md).\n');
  write('docs/conventions.md', '# Conventions\nUse tabs.\n');
  write('.claude/rules/api.md', '---\npaths:\n  - "app/api/**"\n---\nAPI rules.\n');
  write('.claude/skills/run-specs/SKILL.md', '---\nname: run-specs\ndescription: Run the test suite.\nargument-hint: "[path]"\n---\n1. Run `npm test`.\n2. Read the failures.\n3. Fix and rerun.\n\nSee [helpers](helpers.md).\n');
  write('.claude/skills/run-specs/helpers.md', 'Helper notes.');
  write('.claude/skills/manual-only/SKILL.md', '---\nname: manual-only\ndescription: Run by hand.\ndisable-model-invocation: true\n---\nBody.\n');
  write('.claude/skills/claude-only/SKILL.md', '---\nname: claude-only\ndescription: Background knowledge.\nuser-invocable: false\n---\nBody.\n');
  write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(npm test)'] }, env: { API_TOKEN: SECRET }, hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: `bash ${root}/scripts/check.sh` }] }] } }));
  write('scripts/check.sh', 'echo ok');
  write('.claude/settings.local.json', JSON.stringify({ permissions: { deny: ['Bash(rm -rf *)'] } }));
  write('.mcp.json', JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://example.com/mcp?key=abc', headers: { Authorization: `Bearer ${SECRET}` } } } }));
  write('packages/web/CLAUDE.md', 'Web package notes.');
  write('vendored-repo/.git/HEAD', 'ref: refs/heads/main');
  write('vendored-repo/CLAUDE.md', 'Should not be found.');
  write('.claude/worktrees/feature/CLAUDE.md', 'Another checkout; should not be found.');
  write('package.json', JSON.stringify({ scripts: { test: 'vitest run', build: 'vite build' } }));
  write('specs/checkout.md', '# Checkout spec');
  write('.github/workflows/ci.yml', 'name: CI\njobs:\n  t:\n    steps:\n      - run: npm test\n');
  write('.github/workflows/deploy.yml', 'name: Deploy\njobs:\n  d:\n    steps:\n      - run: ./deploy.sh\n');
  inv = await discover(root);
});
afterAll(() => {
  delete process.env.CLAUDE_CONFIG_DIR;
});

const find = (pred: (a: Inventory['artifacts'][number]) => boolean) => inv.artifacts.find(pred);

describe('discovery', () => {
  it('finds instructions, imports, rules, skills, settings, hooks and MCP servers where Claude Code loads them', () => {
    expect(find((a) => a.kind === 'claude-md' && a.name === 'CLAUDE.md' && a.scope === 'project')).toBeTruthy();
    expect(find((a) => a.kind === 'claude-md' && a.name === '@docs/conventions.md')?.facts).toEqual([{ label: 'Imported by', value: 'CLAUDE.md' }]);
    expect(find((a) => a.kind === 'rule')).toMatchObject({ category: 'constraints', name: 'api', facts: [{ label: 'Applies to', value: 'app/api/**' }] });
    expect(find((a) => a.kind === 'skill' && a.name === 'run-specs')).toMatchObject({ scope: 'project', category: 'procedures', description: 'Run the test suite.' });
    expect(find((a) => a.kind === 'skill' && a.name === 'review')).toMatchObject({ scope: 'user' });
    expect(find((a) => a.kind === 'settings' && a.scope === 'project')?.facts).toContainEqual({ label: 'Environment variables', value: 'API_TOKEN' });
    expect(find((a) => a.kind === 'settings' && a.scope === 'local')).toBeTruthy();
    expect(find((a) => a.kind === 'hook')).toMatchObject({ category: 'interventions', hook: { event: 'PreToolUse', matcher: 'Edit' } });
    expect(find((a) => a.kind === 'mcp-server' && a.name === 'docs')).toMatchObject({ scope: 'project', category: 'capabilities' });
  });

  it('says who can start each skill: Claude and you, only you (/name), or only Claude', () => {
    expect(find((a) => a.name === 'run-specs')).toMatchObject({ invocation: 'both', facts: expect.arrayContaining([{ label: 'Runs', value: expect.stringContaining('you can also run /run-specs') }]) });
    expect(find((a) => a.name === 'manual-only')).toMatchObject({ invocation: 'manual' });
    expect(find((a) => a.name === 'claude-only')).toMatchObject({ invocation: 'claude' });
    expect(inv.artifacts.filter((a) => a.invocation).every((a) => a.kind === 'skill' || a.kind === 'command')).toBe(true);
  });

  it("marks skills Anthropic provides (per claude.ai's sync manifest) and leaves the person's own unmarked", () => {
    const skill = (n: string) => find((a) => a.kind === 'skill' && a.name === n);
    expect(skill('docx')).toMatchObject({ provider: 'anthropic', facts: expect.arrayContaining([{ label: 'claude.ai source', value: 'anthropic' }]) });
    expect(skill('my-upload')?.provider).toBeUndefined();
    expect(skill('unlisted')?.provider).toBeUndefined(); // unknown provenance is never assumed to be Anthropic's
    expect(skill('run-specs')?.provider).toBeUndefined();
    expect(skill('review')?.provider).toBeUndefined();
    expect(inv.artifacts.filter((a) => a.provider).every((a) => a.category === 'procedures')).toBe(true);
  });

  it('loads nested CLAUDE.md lazily and skips separate repositories and worktree checkouts', () => {
    expect(find((a) => a.scope === 'nested')).toMatchObject({ name: join('packages', 'web', 'CLAUDE.md') });
    expect(find((a) => a.scope === 'nested')?.loadNote).toMatch(/Loads only when Claude reads or edits files under packages\/web/);
    expect(inv.artifacts.some((a) => a.path?.includes('vendored-repo'))).toBe(false);
    expect(inv.artifacts.some((a) => a.path?.includes('worktrees'))).toBe(false);
  });

  it('marks specs and verification as inferred by convention, and does not count deploy pipelines as verification', () => {
    expect(find((a) => a.kind === 'spec' && a.name === join('specs', 'checkout.md'))?.basis).toBe('convention');
    expect(find((a) => a.kind === 'verification' && a.name === 'package.json scripts')?.facts).toEqual([{ label: 'test', value: 'vitest run' }]);
    expect(find((a) => a.name === 'CI · CI')).toBeTruthy();
    expect(inv.artifacts.some((a) => a.name.includes('Deploy'))).toBe(false);
    expect(inv.artifacts.filter((a) => a.basis === 'convention').every((a) => a.category === 'verification' || a.category === 'intent')).toBe(true);
  });

  it('never exposes secrets from settings or MCP configuration', async () => {
    const settings = find((a) => a.kind === 'settings' && a.scope === 'project')!;
    const d = await artifactDetail(settings, inv, { states: [], effective: null });
    expect(d.source?.text).not.toContain(SECRET);
    expect(d.source?.text).toContain('API_TOKEN');
    const mcp = find((a) => a.kind === 'mcp-server')!;
    const m = await artifactDetail(mcp, inv, { states: [], effective: null });
    expect(m.source?.text).not.toContain(SECRET);
    expect(m.source?.text).not.toContain('key=abc');
  });
});

describe('artifact detail', () => {
  it('reports declared relationships in both directions, and only those', async () => {
    const claudeMd = find((a) => a.kind === 'claude-md' && a.name === 'CLAUDE.md' && a.scope === 'project')!;
    const d = await artifactDetail(claudeMd, inv, { states: [], effective: null });
    expect(d.relationships.filter((r) => r.direction === 'out').map((r) => `${r.how} ${r.label}`)).toEqual(expect.arrayContaining(['imports docs/conventions.md', 'mentions run-specs']));
    expect(d.relationships.every((r) => r.evidence === 'declared')).toBe(true);
    const skill = find((a) => a.name === 'run-specs')!;
    const s = await artifactDetail(skill, inv, { states: [], effective: null });
    expect(s.relationships).toContainEqual(expect.objectContaining({ direction: 'in', how: 'is mentioned by', label: 'CLAUDE.md' }));
    expect(s.relationships.some((r) => r.label === 'review')).toBe(false);
    expect(s.files).toEqual([expect.objectContaining({ name: 'helpers.md', referenced: true })]);
    const hook = find((a) => a.kind === 'hook')!;
    expect((await artifactDetail(hook, inv, { states: [], effective: null })).relationships).toContainEqual(expect.objectContaining({ how: 'runs', path: join(root, 'scripts', 'check.sh') }));
  });

  it('shows an incoming relationship only where the other file imports or links this one', async () => {
    const claudeMd = find((a) => a.kind === 'claude-md' && a.name === 'CLAUDE.md' && a.scope === 'project')!;
    expect(find((a) => a.kind === 'claude-md' && a.scope === 'user')).toBeTruthy();
    expect((await artifactDetail(claudeMd, inv, { states: [], effective: null })).relationships.filter((r) => r.direction === 'in')).toEqual([]);
    const spec = await artifactDetail(find((a) => a.kind === 'spec' && a.name === join('specs', 'checkout.md'))!, inv, { states: [], effective: null });
    expect(spec.relationships).toContainEqual(expect.objectContaining({ direction: 'in', how: 'is linked from', label: 'CLAUDE.md', artifactId: claudeMd.id }));
    const imported = await artifactDetail(find((a) => a.name === '@docs/conventions.md')!, inv, { states: [], effective: null });
    expect(imported.relationships).toContainEqual(expect.objectContaining({ direction: 'in', how: 'is imported by', label: 'CLAUDE.md' }));
  });

  it('builds a procedure from the source and says unknown where the source is silent', async () => {
    const d = await artifactDetail(find((a) => a.name === 'run-specs')!, inv, { states: [], effective: null });
    const steps = Object.fromEntries(d.procedure!.steps.map((s) => [s.label, s]));
    expect(steps.Input).toMatchObject({ basis: 'declared', value: '[path]' });
    expect(steps.Procedure.value).toContain('Run npm test.');
    expect(steps.Output.basis).toBe('unknown');
    const hook = await artifactDetail(find((a) => a.kind === 'hook')!, inv, { states: [], effective: null });
    expect(hook.procedure!.steps.find((s) => s.label === 'Result')?.basis).toBe('unknown');
  });

  it('allows supporting files only inside the artifact or explicitly referenced by it', async () => {
    const d = await artifactDetail(find((a) => a.name === 'run-specs')!, inv, { states: [], effective: null });
    expect(supportingFileAllowed(d, join(root, '.claude', 'skills', 'run-specs', 'helpers.md'))).toBe(true);
    expect(supportingFileAllowed(d, '/etc/hosts')).toBe(false);
    expect(supportingFileAllowed(d, join(root, 'package.json'))).toBe(false);
  });
});

describe('effective configuration', () => {
  it('reads it from a short-lived Claude Code only when allowed, keeping no server secrets', async () => {
    process.env.FAKE_CLAUDE_LOG = join(dir, 'eff-launches.jsonl');
    const adapter = new StreamJsonAdapter(FAKE_CLAUDE);
    const manager = new SessionManager(adapter, { eventsDir: join(dir, 'events'), factoryHome: dir, findForeign: async () => null });
    expect(await captureEffective({ adapter, manager, projectId: 'p', cwd: root, allowProbe: false })).toBeNull();
    const eff = await captureEffective({ adapter, manager, projectId: 'p', cwd: root, allowProbe: true });
    expect(eff).toMatchObject({ via: 'probe', settingSources: ['userSettings', 'localSettings'], defaultMode: 'default', enabledPlugins: ['demo@market'] });
    expect(eff!.permissionRules).toEqual([{ behavior: 'allow', source: 'localSettings', rule: 'Bash(npm test)' }]);
    expect(eff!.mcp).toEqual([{ name: 'docs', status: 'connected', scope: 'project', transport: 'http', host: 'example.com', tools: 1 }]);
    expect(JSON.stringify(eff)).not.toContain('secret');
    expect(launches(process.env.FAKE_CLAUDE_LOG)[0].args).toContain('--no-session-persistence');
  });
});

describe('improvement records', () => {
  it('persists observations and experiments, and imports earlier flags once', async () => {
    const home = join(dir, 'improve-home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'observations.jsonl'), JSON.stringify({ id: 'old-1', timestamp: '2026-01-01T00:00:00Z', projectId: 'p1', sessionId: 's1', note: 'Wrong test command\nIt used rspec without bundle exec', projectPath: '/x' }) + '\n');
    const a = new ImproveStore(home);
    let data = await a.get('p1');
    expect(data.observations).toEqual([expect.objectContaining({ id: 'old-1', title: 'Wrong test command', description: 'It used rspec without bundle exec', source: 'factory-session', status: 'observed' })]);
    const o = await a.createObservation('p1', { title: 'QA found a broken refund', source: 'qa', status: 'observed', artifacts: ['project:skill:x'], investigation: {} });
    await a.updateObservation('p1', o.id, { investigation: { cause: 'Spec did not cover refunds' } });
    await a.updateObservation('p1', o.id, { investigation: { learning: 'Specs need refund cases' } });
    const e = await a.createExperiment('p1', { observationId: o.id, change: 'Add refund cases to the spec template', artifacts: ['project:skill:x'] });
    await a.updateExperiment('p1', e.id, { result: 'Next two specs included refunds', decision: 'retain' });
    const b = new ImproveStore(home); // a fresh Vactory
    data = await b.get('p1');
    expect(data.observations).toHaveLength(2);
    expect(data.observations.find((x) => x.id === o.id)!.investigation).toEqual({ cause: 'Spec did not cover refunds', learning: 'Specs need refund cases' });
    expect(data.experiments[0]).toMatchObject({ decision: 'retain', result: 'Next two specs included refunds' });
    await expect(b.createExperiment('p1', { observationId: 'nope', change: 'x', artifacts: [] })).rejects.toThrow(/No such observation/);
  });
});

describe('System and Improve API', () => {
  const PORT = 4397;
  let factory: Awaited<ReturnType<typeof createFactory>>;
  let projectId: string;
  const call = (path: string, opts: { method?: string; body?: unknown } = {}) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      const req = request(
        { host: '127.0.0.1', port: PORT, path: `/api${path}`, method: opts.method ?? 'GET', headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, 'x-factory-token': factory.token, ...(data ? { 'content-type': 'application/json' } : {}) } },
        (res) => {
          let t = '';
          res.on('data', (c) => (t += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: t ? JSON.parse(t) : null }));
        },
      );
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

  beforeAll(async () => {
    process.env.FAKE_CLAUDE_LOG = join(dir, 'api-launches.jsonl');
    factory = await createFactory({ port: PORT, home: join(dir, 'api-home'), eventsDir: join(dir, 'api-home', 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE) });
    await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
    projectId = (await call('/projects', { method: 'POST', body: { path: root } })).body.id;
  });
  afterAll(async () => {
    await factory.close();
  });

  it('serves the inventory without internal roots, and artifact detail with links', async () => {
    const r = await call(`/projects/${projectId}/system`);
    expect(r.status).toBe(200);
    expect(r.body.inventory.roots).toBeUndefined();
    const skill = r.body.inventory.artifacts.find((a: any) => a.name === 'run-specs');
    const d = await call(`/projects/${projectId}/system/artifacts/${encodeURIComponent(skill.id)}`);
    expect(d.body).toMatchObject({ artifact: { name: 'run-specs' }, observations: [], experiments: [] });
    const denied = await call(`/projects/${projectId}/system/artifacts/${encodeURIComponent(skill.id)}/file?path=${encodeURIComponent('/etc/hosts')}`);
    expect(denied.status).toBe(403);
    expect((await call(`/projects/${projectId}/system/artifacts/nope`)).status).toBe(404);
  });

  it('starts investigation sessions in plan mode, links them, and never edits artifacts', async () => {
    const inv = (await call(`/projects/${projectId}/system`)).body.inventory;
    const skill = inv.artifacts.find((a: any) => a.name === 'run-specs');
    const obs = (await call(`/projects/${projectId}/improve/observations`, { method: 'POST', body: { title: 'Claude used the wrong test command', source: 'human-correction', artifacts: [skill.id] } })).body;
    expect(obs).toMatchObject({ status: 'observed', artifacts: [skill.id] });
    const s1 = (await call(`/projects/${projectId}/system/artifacts/${encodeURIComponent(skill.id)}/session`, { method: 'POST', body: { intent: 'improve' } })).body.sessionId;
    const s2 = (await call(`/projects/${projectId}/improve/observations/${obs.id}/investigate`, { method: 'POST' })).body.sessionId;
    await waitFor(() => launches(process.env.FAKE_CLAUDE_LOG!).length >= 2);
    for (const sid of [s1, s2]) expect(launches(process.env.FAKE_CLAUDE_LOG!).find((l) => l.args.includes(sid))!.args.join(' ')).toContain('--permission-mode plan');
    const improve = (await call(`/projects/${projectId}/improve`)).body;
    expect(improve.observations.find((o: any) => o.id === obs.id)).toMatchObject({ status: 'investigating', sessions: [s2] });
    expect(improve.sessions.map((s: any) => s.purpose).sort()).toEqual(['improve-artifact', 'investigate-observation']);
    const detail = (await call(`/projects/${projectId}/system/artifacts/${encodeURIComponent(skill.id)}`)).body;
    expect(detail.observations.map((o: any) => o.id)).toEqual([obs.id]);
    // Both sessions involve the skill: one was started from it, one from an observation linked to it.
    expect(detail.sessions.map((s: any) => s.sessionId).sort()).toEqual([s1, s2].sort());
  });

  describe('what an investigation receives', () => {
    const firstMessage = (sessionId: string) => factory.manager.get(sessionId).state.items.find((i) => i.kind === 'user') as { text: string; attachments?: { kind: string; name: string }[] } | undefined;
    const observe = async (fields: Record<string, unknown>) => (await call(`/projects/${projectId}/improve/observations`, { method: 'POST', body: { title: 'Checkout totals off by a cent', ...fields } })).body;
    const investigate = async (id: string, attachments?: unknown[]) => {
      const r = await call(`/projects/${projectId}/improve/observations/${id}/investigate`, { method: 'POST', body: attachments ? { attachments } : undefined });
      if (r.status !== 200) return r;
      await waitFor(() => firstMessage(r.body.sessionId), 8000, 'first message');
      return { ...r, message: firstMessage(r.body.sessionId)! };
    };
    const RULES_END = 'Say "unknown" rather than guessing.';

    it('quotes everything I wrote on the observation, not the first 1,500 characters', async () => {
      const details = `${'Customer report from Slack. '.repeat(500)}END-OF-DETAILS`;
      const evidence = `${'2026-12-06T10:00:00Z checkout total=10.01 expected=10.00\n'.repeat(300)}END-OF-EVIDENCE`;
      const cause = `${'Rounding before discount. '.repeat(100)}END-OF-CAUSE`;
      expect(details.length).toBeGreaterThan(13_000);
      expect(evidence.length).toBeGreaterThan(16_000);
      const o = await observe({ description: details, evidence, investigation: { cause } });
      const r = (await investigate(o.id)) as { message: { text: string } };
      expect(r.message.text).toContain(details);
      expect(r.message.text).toContain(evidence);
      expect(r.message.text).toContain(cause);
      expect(r.message.text.trimEnd().endsWith(RULES_END)).toBe(true);
    });

    it('cuts an over-long observation, never the questions and ground rules that close the message', async () => {
      const long = (tag: string) => `${tag} `.repeat(10_000).slice(0, 19_990);
      const o = await observe({ description: long('d'), evidence: long('e'), investigation: { actual: long('a'), expected: long('x'), cause: long('c') } });
      const r = (await investigate(o.id)) as { message: { text: string } };
      expect(r.message.text.length).toBeLessThanOrEqual(80_000);
      expect(r.message.text).toContain('…(truncated)');
      expect(r.message.text).toContain('Please investigate:\n1. What actually happened');
      expect(r.message.text.trimEnd().endsWith(RULES_END)).toBe(true);
    });

    it('sends the files I attach with the first message, as attachments, and keeps no copy', async () => {
      const marker = `slack-export-${Date.now()}`;
      const pdf = Buffer.from('%PDF-1.4\n%fake\n').toString('base64');
      const o = await observe({ evidence: 'See the attached export.' });
      const r = (await investigate(o.id, [
        { kind: 'text', name: 'slack-export.txt', text: `#incidents ${marker}: totals off by a cent` },
        { kind: 'pdf', name: 'incident.pdf', mediaType: 'application/pdf', data: pdf },
      ])) as { message: { text: string; attachments?: unknown[] } };
      expect(r.message.attachments).toEqual([{ kind: 'text', name: 'slack-export.txt' }, { kind: 'pdf', name: 'incident.pdf' }]);
      expect(r.message.text).toContain('Files I attached to this message as evidence (logs, exports, screenshots): slack-export.txt, incident.pdf.');
      // Vactory's own files never hold an attachment's contents.
      expect(spawnSync('grep', ['-rl', marker, join(dir, 'api-home')]).status).toBe(1); // 1: no file matches
      // The server checks files as it does for any message; without files, nothing is said about them.
      expect((await investigate(o.id, [{ kind: 'pdf', name: 'x.pdf', mediaType: 'application/pdf', data: Buffer.from('nope').toString('base64') }])).status).toBe(400);
      expect(((await investigate(o.id)) as { message: { text: string } }).message.text).not.toContain('Files I attached');
    });
  });

  it('validates observation input and rejects unknown fields', async () => {
    expect((await call(`/projects/${projectId}/improve/observations`, { method: 'POST', body: { title: '' } })).status).toBe(400);
    expect((await call(`/projects/${projectId}/improve/observations`, { method: 'POST', body: { title: 'x', status: 'fixed' } })).status).toBe(400);
    expect((await call(`/projects/${projectId}/improve/observations`, { method: 'POST', body: { title: 'x', rootCause: 'y' } })).status).toBe(400);
  });

  it('lists recent sessions a page at a time, and always includes sessions Vactory holds', async () => {
    const proj = join(dir, 'sessions-proj');
    mkdirSync(proj);
    const added = (await call('/projects', { method: 'POST', body: { path: proj } })).body;
    const tdir = join(dir, 'claude-config', 'projects', encodeProjectDir(added.path));
    mkdirSync(tdir, { recursive: true });
    const ids = Array.from({ length: 12 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    ids.forEach((id, i) => {
      const f = join(tdir, `${id}.jsonl`);
      writeFileSync(f, JSON.stringify({ type: 'user', message: { role: 'user', content: `prompt ${i}` }, timestamp: new Date().toISOString() }) + '\n');
      utimesSync(f, 1_700_000_000 + i, 1_700_000_000 + i);
    });
    const newestFirst = [...ids].reverse();
    const page = await call(`/projects/${added.id}/sessions?limit=10`);
    expect(page.body.sessions.map((s: any) => s.sessionId)).toEqual(newestFirst.slice(0, 10));
    expect(page.body.hasMore).toBe(true);
    const all = await call(`/projects/${added.id}/sessions?limit=20`);
    expect(all.body).toMatchObject({ sessions: expect.any(Array), hasMore: false });
    expect(all.body.sessions).toHaveLength(12);
    // The oldest session, opened in Vactory, stays listed even outside the page.
    await factory.manager.load(factory.store.getProject(added.id), ids[0]);
    const again = await call(`/projects/${added.id}/sessions?limit=10`);
    expect(again.body.sessions.map((s: any) => s.sessionId)).toEqual([...newestFirst.slice(0, 10), ids[0]]);
    expect(again.body.sessions.at(-1).lastModified).toBe(1_700_000_000_000);
  });

  it('lists the sessions opened in Work › Sessions first, most recently opened first, when asked', async () => {
    const proj = join(dir, 'viewed-proj');
    mkdirSync(proj);
    const added = (await call('/projects', { method: 'POST', body: { path: proj } })).body;
    const tdir = join(dir, 'claude-config', 'projects', encodeProjectDir(added.path));
    mkdirSync(tdir, { recursive: true });
    const ids = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`);
    ids.forEach((id, i) => {
      const f = join(tdir, `${id}.jsonl`);
      writeFileSync(f, JSON.stringify({ type: 'user', message: { role: 'user', content: `prompt ${i}` }, timestamp: new Date().toISOString() }) + '\n');
      utimesSync(f, 1_700_000_000 + i, 1_700_000_000 + i);
    });
    const list = async (query: string) => (await call(`/projects/${added.id}/sessions?${query}`)).body;
    const opened = (id: string) => call(`/projects/${added.id}/sessions/${id}/viewed`, { method: 'POST' });
    // Opened in this order: 2, then 6, then 2 again. The rest were never opened: by last activity.
    for (const i of [2, 6, 2]) {
      expect((await opened(ids[i])).status).toBe(200);
      await new Promise((r) => setTimeout(r, 5));
    }
    const page = await list('limit=4&order=viewed');
    expect(page.sessions.map((s: any) => s.sessionId)).toEqual([ids[2], ids[6], ids[7], ids[5]]);
    expect(page.hasMore).toBe(true);
    expect((await list('limit=10&order=viewed')).sessions.map((s: any) => s.sessionId)).toEqual([2, 6, 7, 5, 4, 3, 1, 0].map((i) => ids[i]));
    // Without it (Overview), by last activity only.
    expect((await list('limit=4')).sessions.map((s: any) => s.sessionId)).toEqual([7, 6, 5, 4].map((i) => ids[i]));
    // A session just started (a check, say), with no transcript yet: the newest activity, so first of those never opened…
    const started = (await call(`/projects/${added.id}/sessions`, { method: 'POST', body: { checkout: 'main' } })).body.sessionId as string;
    expect((await list('limit=4&order=viewed')).sessions.map((s: any) => s.sessionId)).toEqual([ids[2], ids[6], started, ids[7], ids[5]]);
    expect((await list('limit=4')).sessions[0].sessionId).toBe(started);
    // …and first once opened.
    await opened(started);
    expect((await list('limit=4&order=viewed')).sessions.map((s: any) => s.sessionId)).toEqual([started, ids[2], ids[6], ids[7], ids[5]]);
    // Kept on disk: Vactory started again has the same order.
    expect(await new ViewedSessions(join(dir, 'api-home')).get(added.id)).toEqual({ [ids[2]]: expect.any(Number), [ids[6]]: expect.any(Number), [started]: expect.any(Number) });
    expect((await opened('not-a-session')).status).toBe(400);
    expect((await call(`/projects/${added.id}/sessions?order=newest`)).status).toBe(400);
  });

  it('turns a flag from a Work session into an inbox observation', async () => {
    const r = await call('/observations', { method: 'POST', body: { projectId, sessionId: '11111111-1111-1111-1111-111111111111', ref: { kind: 'tool', id: 't1', label: 'Ran npm test' }, note: 'Tests ran twice\nwasted 3 minutes' } });
    expect(r.body).toMatchObject({ title: 'Tests ran twice', description: 'wasted 3 minutes', source: 'factory-session', ref: { kind: 'tool', id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' } });
  });
});
