#!/usr/bin/env node
/**
 * Emits sample Vactory visualization events (protocol v1) as JSON lines.
 * It needs nothing from Vactory except a file to append to, and changes no
 * project files or skills.
 *
 *   node scripts/emit-sample-events.mjs --session <session-id> [--cwd <project>] [--file <path>] [--delay <ms>]
 *
 * Defaults: the session comes from $FACTORY_SESSION_ID and the file from
 * $FACTORY_EVENTS_FILE (both are set for commands Claude runs inside a Vactory
 * session), else ~/.factory/events/<session>.jsonl.
 *
 * Two checklist items are genuinely observed (a file check and `git status` in
 * --cwd). Everything else is clearly labelled as simulated, with evidence
 * "unknown" — the sample never presents made-up results as verified.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const sessionId = args.session ?? process.env.FACTORY_SESSION_ID;
if (!sessionId) {
  console.error('Usage: emit-sample-events.mjs --session <session-id> [--cwd <project>] [--file <path>] [--delay <ms>]');
  process.exit(1);
}
const home = process.env.FACTORY_HOME ?? join(homedir(), '.factory');
const file = args.file ?? process.env.FACTORY_EVENTS_FILE ?? join(home, 'events', `${sessionId}.jsonl`);
const cwd = args.cwd ?? process.cwd();
const delay = Number(args.delay ?? 1200);
mkdirSync(dirname(file), { recursive: true });

const source = { kind: 'script', name: 'emit-sample-events' };
function emit(componentId, type, operation, payload, evidence) {
  const event = { version: 1, eventId: randomUUID(), sessionId, componentId, type, operation, source, timestamp: new Date().toISOString(), ...(evidence ? { evidence } : {}), ...(payload ? { payload } : {}) };
  appendFileSync(file, JSON.stringify(event) + '\n');
  console.log(`${operation.padEnd(6)} ${type.padEnd(11)} ${componentId}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Real observations about --cwd.
const readme = existsSync(join(cwd, 'README.md'));
let gitItem;
try {
  const changed = execFileSync('git', ['-C', cwd, 'status', '--porcelain'], { encoding: 'utf8' }).split('\n').filter(Boolean).length;
  gitItem = { id: 'git-clean', label: 'Git working tree clean', status: changed ? 'failed' : 'passed', detail: changed ? `${changed} changed file(s) (git status)` : 'git status reported no changes', evidence: 'observed' };
} catch {
  gitItem = { id: 'git-clean', label: 'Git working tree clean', status: 'unknown', detail: 'Not a git repository', evidence: 'observed' };
}

const checklist = 'sample-verification';
emit(checklist, 'checklist', 'create', {
  title: 'Sample verification',
  items: [
    { id: 'readme', label: 'README.md exists', status: readme ? 'passed' : 'failed', detail: `Checked ${join(cwd, 'README.md')}`, evidence: 'observed' },
    gitItem,
    { id: 'unit', label: 'Unit tests (simulated)', status: 'pending', detail: 'Simulated — this sample does not run tests', evidence: 'unknown' },
    { id: 'integration', label: 'Integration tests (simulated)', status: 'pending', detail: 'Simulated', evidence: 'unknown' },
  ],
});
await sleep(delay);
emit(checklist, 'checklist', 'update', { items: [{ id: 'unit', status: 'running' }] });
await sleep(delay);
emit(checklist, 'checklist', 'update', { items: [{ id: 'unit', status: 'passed' }, { id: 'integration', status: 'running' }] });
await sleep(delay);
emit(checklist, 'checklist', 'update', { items: [{ id: 'integration', status: 'failed', detail: 'Simulated failure: expected 200, got 500' }] });

emit('sample-comparison', 'comparison', 'create', {
  title: 'Sample: expected vs actual (simulated)',
  items: [
    { id: 'expected', label: 'Expected', content: 'HTTP 200\n{ "status": "ok" }', format: 'code', language: 'http', tone: 'neutral' },
    { id: 'actual', label: 'Actual', content: 'HTTP 500\n{ "error": "connection refused" }', format: 'code', language: 'http', tone: 'negative' },
  ],
}, 'unknown');

const abn = 'sample-abnormality';
emit(abn, 'abnormality', 'create', {
  title: 'Sample: integration test failing (simulated)',
  expected: 'GET /health returns 200',
  actual: 'GET /health returns 500',
  severity: 'info',
  requiresHuman: false,
  evidence: [{ label: 'Simulated test output', content: 'FAIL  health.test.ts > returns 200\n  expected 200, received 500' }],
}, 'unknown');
await sleep(delay * 2);
emit(abn, 'abnormality', 'update', {
  title: 'Sample: integration test still failing after 3 attempts (simulated)',
  severity: 'warning',
  requiresHuman: true,
  nextAction: { label: 'Decide how to proceed', description: 'See the sample decision.' },
});

emit('sample-decision', 'decision', 'create', {
  question: 'Sample: how should the failing integration test be handled?',
  context: 'This is a sample decision. Your answer is recorded in ~/.factory/decisions.jsonl and is not sent to Claude.',
  options: [
    { id: 'investigate', label: 'Keep investigating', description: 'Slower, but finds the root cause.', recommended: true },
    { id: 'skip', label: 'Skip the test for now', description: 'Unblocks work; leaves a known gap.' },
    { id: 'revert', label: 'Revert the change', description: 'Restores the last known good state.' },
  ],
  allowCustom: true,
});

if (readme) emit('sample-artifact', 'artifact', 'create', { path: 'README.md', title: 'Project README', kind: 'other', description: 'Referenced by the sample script' }, 'observed');
console.log(`\nWrote events to ${file}`);
