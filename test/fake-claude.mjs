#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json ...` that speaks the same
// stdio protocol observed from Claude Code 2.1.333. Behaviour is chosen by
// keywords in the user's message. Every launch is appended to $FAKE_CLAUDE_LOG.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const sessionId = flag('--session-id') ?? flag('--resume') ?? 'unknown';
if (process.env.FAKE_CLAUDE_LOG) {
  appendFileSync(
    process.env.FAKE_CLAUDE_LOG,
    JSON.stringify({ pid: process.pid, args, cwd: process.cwd(), hasApiKey: 'ANTHROPIC_API_KEY' in process.env, hasParentMarker: 'CLAUDECODE' in process.env, eventsFile: process.env.FACTORY_EVENTS_FILE, stateEvents: process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS }) + '\n',
  );
}

let cwd = realpathSync(process.cwd());
const gitOut = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tryGit = (...a) => {
  try {
    return gitOut(...a);
  } catch {
    return null;
  }
};
const dirFor = (cwd) => (process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')) : null);

// The folder the session works in. Like Claude Code 2.1.333: --worktree <name> creates (or reopens)
// .claude/worktrees/<name> on branch worktree-<name>, from origin/HEAD or else HEAD, and refuses
// outside a git repository; --resume from the main checkout returns to the session's worktree.
if (flag('--worktree') && !flag('--resume')) {
  const name = flag('--worktree');
  if (tryGit('rev-parse', '--show-toplevel') === null) {
    process.stderr.write(`Error: Can only use --worktree in a git repository, but ${cwd} is not a git repository.\n`);
    process.exit(1);
  }
  const wt = join(cwd, '.claude', 'worktrees', name);
  if (!existsSync(wt)) {
    const base = tryGit('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD') ? 'origin/HEAD' : 'HEAD';
    gitOut('worktree', 'add', '--lock', '--no-track', '-b', `worktree-${name}`, wt, base); // no upstream, as observed
  }
  cwd = wt;
} else if (flag('--resume')) {
  for (const line of (tryGit('worktree', 'list', '--porcelain') ?? '').split('\n')) {
    const path = line.startsWith('worktree ') ? line.slice(9) : null;
    if (path && path !== cwd && dirFor(path) && existsSync(join(dirFor(path), `${sessionId}.jsonl`))) cwd = path;
  }
}

// Like Claude Code: the transcript lives in $CLAUDE_CONFIG_DIR/projects/<cwd>/<id>.jsonl,
// and --session-id refuses an id that already has one.
const transcriptDir = args.includes('--no-session-persistence') ? null : dirFor(cwd);
const transcript = transcriptDir ? join(transcriptDir, `${sessionId}.jsonl`) : null;
if (flag('--session-id') && transcript && existsSync(transcript)) {
  process.stderr.write(`Error: Session ID ${sessionId} is already in use.\n`);
  process.exit(1);
}
function record(text, type = 'user', id) {
  if (!transcript) return;
  mkdirSync(transcriptDir, { recursive: true });
  // Like Claude Code, each entry records the folder and the branch checked out there at that moment
  // (no gitBranch outside a git repository).
  const gitBranch = tryGit('rev-parse', '--abbrev-ref', 'HEAD') ?? undefined;
  const message = type === 'user' ? { role: 'user', content: text } : { role: 'assistant', id, content: [{ type: 'text', text }] };
  appendFileSync(transcript, JSON.stringify({ parentUuid: null, isSidechain: false, type, message, uuid: `${type[0]}${Date.now()}`, timestamp: new Date().toISOString(), cwd, gitBranch }) + '\n');
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sys = (subtype, extra = {}) => out({ type: 'system', subtype, session_id: sessionId, ...extra });
let n = 0;
const pending = new Map();
let interrupted = false;
let busy = false;
const queue = [];

function ask(request) {
  const id = `req-${++n}`;
  out({ type: 'control_request', request_id: id, request });
  return new Promise((resolve) => pending.set(id, resolve));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function streamText(messageId, text, delayMs = 0) {
  out({ type: 'stream_event', event: { type: 'message_start', message: { id: messageId } }, parent_tool_use_id: null });
  for (const word of text.split(/(?<= )/)) {
    if (interrupted) return false;
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word } }, parent_tool_use_id: null });
    if (delayMs) await sleep(delayMs);
  }
  out({ type: 'assistant', message: { id: messageId, model: 'fake-model', content: [{ type: 'text', text }], usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 1000, output_tokens: 5 } }, parent_tool_use_id: null });
  return true;
}

// Like Claude Code 2.1.333, modelUsage counts up over the process: each turn adds the main model's calls and a
// small background model's (each with its context window). A resumed session can start from the totals it had
// before: Claude Code restores them when it was the last session to end in its folder; here, always.
const TURN_USAGE = { 'fake-model': { inputTokens: 10, cacheReadInputTokens: 1000, cacheCreationInputTokens: 200, outputTokens: 5 }, 'fake-small': { inputTokens: 40, outputTokens: 3 } };
const WINDOWS = { 'fake-model': 1000000, 'fake-small': 200000 };
const modelUsage = flag('--resume') ? { 'fake-model': { inputTokens: 900, cacheReadInputTokens: 500000, cacheCreationInputTokens: 40000, outputTokens: 3000, contextWindow: 1000000 } } : {};

function finish(subtype = 'success') {
  for (const [model, u] of Object.entries(TURN_USAGE)) {
    const t = (modelUsage[model] ??= { contextWindow: WINDOWS[model] });
    for (const [k, v] of Object.entries(u)) t[k] = (t[k] ?? 0) + v;
  }
  // The plan's limits, as Claude Code reports them with a model call (resetsAt in seconds).
  const resetsAt = Math.floor(Date.now() / 1000) + 3 * 86400;
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt, rateLimitType: 'seven_day', unifiedWindows: { seven_day: { utilization: 0.16, resetsAt, status: 'allowed' } } }, session_id: sessionId });
  out({ type: 'result', subtype, is_error: subtype !== 'success', result: subtype === 'success' ? 'ok' : 'boom', session_id: sessionId, modelUsage });
  sys('session_state_changed', { state: 'idle' });
}

async function turn(text) {
  busy = true;
  interrupted = false;
  sys('session_state_changed', { state: 'running' });
  if (text.includes('CRASH_EARLY')) process.exit(4); // dies before writing anything
  record(text);
  sys('init', { cwd, model: 'fake-model', permissionMode: flag('--permission-mode') ?? 'default', claude_code_version: 'fake', apiKeySource: 'none', tools: ['Bash'], mcp_servers: [] });
  const mid = `msg-${++n}`;
  if (text.includes('CRASH')) {
    process.stderr.write('fatal: simulated crash\n');
    process.exit(3);
  }
  if (text.includes('PERMISSION')) {
    out({ type: 'assistant', message: { id: mid, content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'touch x', description: 'Create x' } }] }, parent_tool_use_id: null });
    const r = await ask({ subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', input: { command: 'touch x', description: 'Create x' }, tool_use_id: 'toolu_1', permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch x' }], behavior: 'allow', destination: 'localSettings' }] });
    const allowed = r.behavior === 'allow';
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: allowed ? `ran with ${JSON.stringify(r.updatedPermissions ?? null)}` : r.message, is_error: !allowed }] }, parent_tool_use_id: null });
    await streamText(`msg-${++n}`, allowed ? 'Allowed.' : 'Denied.');
    return finish();
  }
  if (text.includes('QUESTION')) {
    const questions = [
      { question: 'Pick a color?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false },
      { question: 'Pick toppings?', header: 'Toppings', options: [{ label: 'Cheese' }, { label: 'Olives' }], multiSelect: true },
    ];
    out({ type: 'assistant', message: { id: mid, content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions } }] }, parent_tool_use_id: null });
    const r = await ask({ subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions }, tool_use_id: 'toolu_q', requires_user_interaction: true });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q', content: JSON.stringify(r.updatedInput?.answers ?? r.message) }] }, parent_tool_use_id: null });
    await streamText(`msg-${++n}`, `Answers: ${JSON.stringify(r.updatedInput?.answers ?? null)}`);
    return finish();
  }
  if (text.includes('TOOLFAIL')) {
    out({ type: 'assistant', message: { id: mid, content: [{ type: 'tool_use', id: 'toolu_f', name: 'Bash', input: { command: 'npm test' } }] }, parent_tool_use_id: null });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_f', content: 'Exit code 1\n1 failing', is_error: true }] }, parent_tool_use_id: null });
    await streamText(`msg-${++n}`, 'Fixed it.');
    return finish();
  }
  if (text.includes('ERROR')) {
    return finish('error_during_execution');
  }
  if (text.includes('SLOW')) {
    const completed = await streamText(mid, 'one two three four five six seven eight nine ten '.repeat(3), 100);
    if (!completed) {
      out({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, parent_tool_use_id: null });
      return finish('error_during_execution');
    }
    return finish();
  }
  if (text.includes('BACKGROUND')) {
    // Like Claude Code: a command keeps running after the turn ends, then the list empties.
    sys('background_tasks_changed', { tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Run the full suite' }] });
    await streamText(mid, 'Started the suite in the background.');
    finish();
    setTimeout(() => sys('background_tasks_changed', { tasks: [] }), 400);
    return;
  }
  if (text.includes('PUT_IN_DRAFTS')) {
    // The create-ticket skill, asked for a draft in a session: the blocks, with text around them. TWO: two tickets. EXAMPLE: only the format, shown.
    const blocks = (title, team = '') => `\`\`\`ticket-title\n${title}\n\`\`\`\n${team}\`\`\`\`ticket-body\n## Problem\nTwice.\n\n\`\`\`\nexport!\n\`\`\`\n\`\`\`\``;
    const reply = text.includes('EXAMPLE')
      ? `It looks like this:\n\`\`\`\`\`\n${blocks('An example')}\n\`\`\`\`\``
      : `Here is the draft.\n\n${blocks('BE - Export writes its file twice', '```ticket-team\nOPS: the servers\n```\n')}${text.includes('TWO') ? `\n\n${blocks('Web - Says nothing')}` : ''}\n\nCheck the cause with:\n\`\`\`sh\nls\n\`\`\``;
    const id = `msg_${sessionId.slice(0, 8)}_${Date.now()}`;
    await streamText(id, reply);
    record(reply, 'assistant', id);
    return finish();
  }
  if (text.includes('```ticket-title')) {
    // A ticket draft, following the answer contract; the body has its own code block. ANSWER:x chooses what is special about it.
    if (process.env.FAKE_CLAUDE_LOG) appendFileSync(`${process.env.FAKE_CLAUDE_LOG}.drafts`, `${JSON.stringify(text)}\n`);
    const special = /ANSWER:([\w-]+)/.exec(text)?.[1] ?? '';
    const team = special.startsWith('team-') ? `\`\`\`ticket-team\n${special.slice(5)}: it is about\nthe servers\n\`\`\`\n` : '';
    const body = '```ticket-body\n## Problem\nThe file is written twice.\n\n```rb\nexport!\n```\n\n## Desired outcome\nOnce.\n```';
    if (special === 'prose') await streamText(mid, 'I would call it: the file is written twice.');
    else if (special === 'permission') {
      const r = await ask({ subtype: 'can_use_tool', tool_name: 'mcp__linear__save_issue', display_name: 'Linear', input: { title: 'x' }, tool_use_id: 'toolu_t', permission_suggestions: [] });
      await streamText(mid, `\`\`\`ticket-title\n${r.behavior}\n\`\`\`\n${body}`);
    } else await streamText(mid, `\`\`\`ticket-title\nBE - Export writes its file twice\n\`\`\`\n${team}${body}`);
    return finish();
  }
  if (text.includes('```commit-message')) {
    if (process.env.FAKE_CLAUDE_LOG) appendFileSync(`${process.env.FAKE_CLAUDE_LOG}.drafts`, `${JSON.stringify(text)}\n`);
    await streamText(mid, text.includes('PROSE') ? 'I would say: it rounds.' : 'Here it is.\n```commit-message\nRound totals per line (ENG-17)\n\nThe \\@rounded rows were off by a cent.\n```');
    return finish();
  }
  if (text.includes('```pr-title')) {
    // A pull request draft, following the answer contract; the body has its own code block.
    if (process.env.FAKE_CLAUDE_LOG) appendFileSync(`${process.env.FAKE_CLAUDE_LOG}.drafts`, `${JSON.stringify(text)}\n`);
    await streamText(mid, 'Here is the draft.\n```pr-title\nAdd name search to the scoreboard\n```\n```pr-body\n## Summary\nSearch players by name.\n\n```ts\nsearchPlayers("ann")\n```\n\n## Verification\nunknown\n```');
    return finish();
  }
  if (text.includes('```fixes')) {
    // A check in Review: a report, the verdict line, then the fixes ($FAKE_CLAUDE_FIXES, JSON; default none).
    const reply = `Echo: ${text.split('\n')[0]}\n\n- major: something to fix\n\nVerdict: found issues\n\n\`\`\`fixes\n${process.env.FAKE_CLAUDE_FIXES ?? '[]'}\n\`\`\``;
    await streamText(mid, reply);
    record(reply, 'assistant', mid);
    return finish();
  }
  if (process.env.FAKE_CLAUDE_ADDRESSED && text.includes('fenced `addressed` block')) {
    // Review comments sent by Address, or the question what became of them: the report ($FAKE_CLAUDE_ADDRESSED, JSON).
    const reply = `Done with the comments.\n\n\`\`\`addressed\n${process.env.FAKE_CLAUDE_ADDRESSED}\n\`\`\``;
    await streamText(mid, reply);
    record(reply, 'assistant', mid);
    return finish();
  }
  if (text.includes('```review-comments')) {
    // A check of someone else's pull request: a report, then the proposals ($FAKE_CLAUDE_REVIEW, JSON; default none).
    if (process.env.FAKE_CLAUDE_LOG) appendFileSync(`${process.env.FAKE_CLAUDE_LOG}.drafts`, `${JSON.stringify(text)}\n`);
    const reply = `Checked the pull request in ${cwd}.\n\n- major: something to look at\n\n\`\`\`review-comments\n${process.env.FAKE_CLAUDE_REVIEW ?? '[]'}\n\`\`\``;
    await streamText(mid, reply);
    record(reply, 'assistant', mid);
    return finish();
  }
  const branch = /BRANCH:([\w./-]+)/.exec(text)?.[1];
  if (branch) {
    // Claude switches the folder to the work's branch (creating it if needed); the next entry records it.
    if (tryGit('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`) === null) gitOut('switch', '-q', '-c', branch);
    else gitOut('switch', '-q', branch);
    await streamText(mid, `On ${branch}.`);
    record(`On ${branch}.`, 'assistant');
    return finish();
  }
  if (text.includes('commit the outstanding changes')) {
    gitOut('add', '-A');
    gitOut('commit', '-q', '-m', 'Commit the outstanding changes');
    await streamText(mid, 'Committed.');
    return finish();
  }
  await streamText(mid, `Echo: ${text}`);
  finish();
}

async function drain() {
  while (queue.length) {
    await turn(queue.shift());
    busy = false;
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.type === 'control_request' && m.request.subtype === 'initialize') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [{ name: 'hello', description: 'Probe skill (project)', argumentHint: '' }] } } });
    } else if (m.type === 'control_request' && m.request.subtype === 'interrupt') {
      interrupted = true;
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { still_queued: [] } } });
    } else if (m.type === 'control_request' && ['get_settings', 'list_permission_rules', 'get_hooks_listing', 'mcp_status'].includes(m.request.subtype)) {
      const canned = {
        get_settings: { effective: { permissions: { defaultMode: 'default' }, enabledPlugins: { 'demo@market': true } }, sources: [{ source: 'userSettings', settings: {} }, { source: 'localSettings', settings: {} }] },
        list_permission_rules: { state: { rules: [{ behavior: 'allow', source: 'localSettings', rule: 'Bash(npm test)' }] } },
        get_hooks_listing: { hooks: [{ event: 'PreToolUse', matcher: 'Edit', source: 'projectSettings', type: 'command', commandText: 'echo check' }] },
        mcp_status: { mcpServers: [{ name: 'docs', status: 'connected', scope: 'project', transport: 'http', urlHost: 'example.com', tools: [{ name: 'a' }], config: { headers: { Authorization: 'secret' } } }] },
      }[m.request.subtype];
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: canned } });
    } else if (m.type === 'control_request' && m.request.subtype === 'set_permission_mode') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { mode: m.request.mode } } });
    } else if (m.type === 'control_response') {
      pending.get(m.response.request_id)?.(m.response.response);
      pending.delete(m.response.request_id);
    } else if (m.type === 'user') {
      const c = m.message.content;
      // Content blocks (attachments): echo what arrived, so tests can see each block's shape.
      const describe = (b) => (b.type === 'text' ? b.text : `[${b.type}:${b.source?.type}:${b.source?.media_type}${b.title ? `:${b.title}` : ''}]`);
      queue.push(typeof c === 'string' ? c : Array.isArray(c) ? `(blocks) ${c.map(describe).join(' ')}` : '');
      if (!busy) void drain();
    }
  }
});
process.stdin.on('end', () => process.exit(0));
