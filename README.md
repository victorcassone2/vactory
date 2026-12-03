# Factory

A local visual workspace for **your own Claude Code installation**.

Claude Code is the execution engine. Factory is a visual management layer on top of it: it shows what is happening, surfaces what needs you, and lets you answer permission prompts and questions, interrupt, and record observations. It is not another agent and it does not call any model itself.

Normal operation is quiet. When something needs you, a permission prompt, a question from Claude, or a real abnormality, it is unmistakable.

---

## Quick start

Requirements: macOS, Node.js 20+, and Claude Code installed and signed in (`claude auth status`).

```sh
npm install
npm run dev        # http://127.0.0.1:4317  (hot-reloading UI)
# or
npm start          # builds the UI once, then serves it (recommended for daily use)
```

Open <http://127.0.0.1:4317>, add a project folder, and start or resume a session.

Stopping Factory (Ctrl+C) stops its Claude Code processes gracefully. Conversations are kept by Claude Code, so you can continue in the terminal with `claude --resume <session-id>`. The session menu (`…`) copies that command.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `FACTORY_PORT` | `4317` | Port (always bound to 127.0.0.1) |
| `FACTORY_HOME` | `~/.factory` | Factory's own data (see below) |
| `FACTORY_CLAUDE_PATH` | `claude` on `PATH` | Claude Code executable |

**Factory settings** (gear icon in the header) has one setting: **Start sessions in**, the permission mode Factory starts or resumes Claude Code in, unless you choose a mode for that session in the composer. The default, *Claude Code’s own setting*, passes no flag, so your settings decide exactly as in a terminal. The setting is stored in `~/.factory/preferences.json` (`defaultPermissionMode`) and never changes Claude Code's settings. `bypassPermissions` is not accepted.

`npm install` uses `legacy-peer-deps` (see `.npmrc`). npm 10.9 crashes while resolving vitest's optional peer dependencies, and every peer this project needs is a direct dependency anyway.

---

## Architecture

```
┌──────────────────────────── Layer 3: Factory (this repo) ────────────────────────────┐
│  Browser UI (React)  ⇄  WebSocket + HTTP (127.0.0.1)  ⇄  Node server                 │
│                                                          ├─ SessionManager            │
│                                                          ├─ NativeVisualizer          │
│                                                          ├─ JSONL event source        │
│                                                          └─ ClaudeCodeAdapter ──┐     │
└─────────────────────────────────────────────────────────────────────────────────│─────┘
                                                      stdin/stdout (stream-json)  │
┌──────────── Layer 1: Claude Code (your installed CLI, your login) ──────────────▼─────┐
│  agent loop · tools · permissions · sessions/transcripts · hooks · skills · MCP        │
└────────────────────────────────────────────────────────────────────────────────────────┘
┌──────────── Layer 2: your production system (untouched by Factory) ────────────────────┐
│  CLAUDE.md · .claude/skills · hooks · permission rules · MCP servers · specs · tests    │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

```
shared/      protocol.ts  visualization protocol v1 (Zod schemas, types, reducer); no React
             session.ts   normalized session events, state reducer, status derivation
             api.ts       WebSocket message types
server/      claude/      adapter interface, stream-json adapter, transcript reader, live-session check
             sessions.ts  SessionManager: one Claude Code process per session, state, broadcast
             nativeViz.ts derives protocol components from real Claude Code events
             jsonlSource.ts, git.ts, files.ts, skills.ts, observations.ts, store.ts
             security.ts, paths.ts, api.ts, ws.ts, app.ts, index.ts
src/         React UI (sidebar, conversation, composer, inspector, visual primitives)
scripts/     emit-sample-events.mjs
test/        unit, adapter/manager (fake CLI), security, shutdown, integration (real CLI)
```

The server and browser share one reducer (`shared/session.ts`). The server keeps the authoritative state; a browser gets a snapshot, then the same events. Status is always derived from events, never set by hand.

---

## How Factory talks to Claude Code

I inspected Claude Code 2.1.333 and verified everything below against it.

Factory spawns your installed CLI in the project directory:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
       --include-partial-messages --permission-prompt-tool stdio \
       (--session-id <uuid> | --resume <uuid>) [--permission-mode <mode>]
```

These are the flags the official Agent SDK uses to drive the CLI. One long-lived process serves one session across turns.

| Interaction | Mechanism | Verified |
| --- | --- | --- |
| Streaming replies | `stream_event` text deltas, then final `assistant` messages | ✓ |
| Permissions | CLI sends `control_request` `can_use_tool`; Factory replies `allow` (optionally with one of Claude Code's own `permission_suggestions`) or `deny` with your message | ✓ file created only after Allow; not after Deny |
| Questions | `AskUserQuestion` arrives as `can_use_tool`; answers are returned in `updatedInput.answers` | ✓ |
| Interrupt | `control_request` `interrupt` | ✓ |
| Session state | `system/session_state_changed` (enabled with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`) | ✓ |
| Resume | `--resume <id>`; history is read from Claude Code's own transcript | ✓ including after a Factory restart |
| Skills | `/name args` sent as a user message; the full command list comes from `initialize` | ✓ |
| Permission mode | `control_request` `set_permission_mode` (bypass is never offered) | ✓ |

**Authentication and billing.** The child process uses your existing Claude Code login (`apiKeySource: none` was verified). In print mode Claude Code would use `ANTHROPIC_API_KEY` without asking if it were set, so Factory removes that variable from the child environment. Factory never introduces API billing. The inspector shows how the session is signed in.

**Configuration.** Nothing is overridden. Your settings, hooks, CLAUDE.md, skills, plugins and MCP servers load exactly as they do in the terminal. If Factory itself was started from inside a Claude Code session, the parent's session markers are removed so Factory's sessions are independent.

**Never bypasses permissions.** `bypassPermissions` and the `--dangerously-*` flags are not used and cannot be selected.

**Why not the Agent SDK package?** Its defaults do not load filesystem settings or use the Claude Code system prompt, and it downloads its own ~410 MB native binary. Driving your installed CLI directly keeps behaviour identical to the terminal. Everything sits behind `ClaudeCodeAdapter` (`server/claude/adapter.ts`), so another mechanism (the SDK, or a PTY for some future interaction) can be added without touching the rest.

**Sessions.** Factory uses Claude Code's session IDs and transcripts (`~/.claude/projects/<cwd>/<id>.jsonl`) and keeps no copy of conversations.
- **New vs. resume:** new sessions get `--session-id <uuid>`. Whether to create or resume is decided by whether the transcript exists on disk.
- **No duplicate processes:** browsers only subscribe to sessions, so refreshing or reconnecting never starts another process. There is at most one process per session.
- **Sessions open elsewhere:** before resuming, Factory checks `~/.claude/sessions/*.json`. If another live Claude Code process (for example a terminal) has that session open, Factory refuses to resume it and shows why.

---

## Session states and abnormalities

Execution state, one at a time, derived from events: **Idle, Starting, Running, Needs permission, Needs your answer, Interrupted, Completed, Error.**

Abnormalities are tracked separately, as components:

| Situation | Shown as |
| --- | --- |
| Turn ended with an error | Needs your attention (critical); resolves when a later turn succeeds |
| Claude Code exited unexpectedly | Needs your attention (critical), with stderr; resolves when the session restarts |
| Session open in another Claude Code process | Needs your attention, with the next action |
| Failed tool calls, permission-rule blocks, or hook blocks during a turn | **Claude is handling this** (quiet, one card per turn); marked resolved when the turn ends |
| Malformed lines in a JSONL event file | Not blocking; names the file and shows the bad lines |

A session can be Running while Claude works through a failing test. That is not shown as blocked.

---

## Visualization protocol (v1)

Any producer (a hook, a test-runner wrapper, a script) can describe components without knowing anything about Factory's UI. Factory renders by `type`, and `componentId` makes updates change the existing card rather than adding a new one.

```json
{
  "version": 1,
  "eventId": "evt-001",
  "sessionId": "8c1f…",
  "componentId": "verification-checklist",
  "type": "checklist",
  "operation": "update",
  "source": { "kind": "test-runner", "name": "rspec" },
  "evidence": "observed",
  "timestamp": "2026-12-03T21:00:00Z",
  "payload": { "items": [{ "id": "integration-tests", "status": "failed" }] }
}
```

| `type` | Payload (`create`) | `update` semantics |
| --- | --- | --- |
| `checklist` | `title`, `items[{id,label,status,detail?,evidence?}]`; status is `pending/running/passed/failed/blocked/unknown` | items upsert by `id` |
| `comparison` | `title`, `description?`, `items[2–6]{id,label,content,format:text/markdown/code,language?,tone?}` | shallow merge |
| `decision` | `question`, `context?`, `options[{id,label,description (implications)?,recommended?}]`, `multiSelect`, `allowCustom`, `deliverToSession?` | shallow merge |
| `abnormality` | `title`, `expected?`, `actual?`, `evidence[]?`, `severity: info/warning/critical`, `requiresHuman`, `resolved`, `nextAction?` | shallow merge |
| `artifact` | `path` (inside the project), `title?`, `kind: specification/report/test-output/other`, `description?` | shallow merge |

`operation` is `create`, `update` or `remove`. Events are validated with Zod, and invalid ones are rejected and reported. Duplicate `eventId`s are ignored, so replays are idempotent. Answers to external decisions are recorded in `~/.factory/decisions.jsonl` and appended to the session's event log, so they survive restarts instead of being asked again. With `deliverToSession: true`, the answer is also sent to Claude as a message. Only Factory's native source can bind a decision to a real Claude Code request; external events cannot.

### Sending events

Append JSON lines to any `*.jsonl` file in `~/.factory/events/`. Files are the log: Factory tails them live and replays them at startup.

Every Claude Code process started by Factory has two environment variables:
- `FACTORY_SESSION_ID`
- `FACTORY_EVENTS_FILE`, the path to `~/.factory/events/<session>.jsonl`

So a hook or script can emit events only when running under Factory, and no-op otherwise. Your skills never depend on Factory:

```sh
[ -n "$FACTORY_EVENTS_FILE" ] && echo '{"version":1,…}' >> "$FACTORY_EVENTS_FILE"
```

Try the example (it changes nothing in your project):

```sh
node scripts/emit-sample-events.mjs --session <session-id> --cwd /path/to/project
```

The sample's README and git checks are genuinely observed. Everything else is labelled simulated and marked `unknown`.

---

## Evidence, not claims

Every component shows **where its information came from** and **how much to trust it**:

| Evidence label | Meaning |
| --- | --- |
| **Observed** | Derived from an actual command result, exit status, file, or process event |
| **Reported by Claude** | Claude said so; not independently verified |
| **Inferred** | Deduced from other signals |
| **Your decision** | Decided by you |
| **Unverified** | The producer did not say how it knew |

Factory never fabricates progress or verification. It does not impose development stages: the UI shows the process that is actually running.

---

## Inspector

The inspector stays out of the way while a session runs normally. It opens by itself when something needs you, such as a permission prompt, a question from Claude, or an abnormality that requires you; the **Inspector** button toggles it at any time. Permission prompts and questions are answered there. The conversation shows where Claude is waiting and, afterwards, what you decided.

- **Context**: only what is currently useful. The single most urgent item gets a prominent focus card; below it are other things that need you, what Claude is handling, live checklists and comparisons, recent decisions and a few session facts. While a session runs normally it says so; when nothing applies, it says so in one line.
- **Activity**: every tool call (with input and raw output), hook result, background task, retry and process message, newest first. An "Errors only" filter is available.
- **Changes**: the branch and working-tree changes (read-only diffs), shown separately from **files Claude edited in this session**. The latter is observed from Edit/Write/NotebookEdit tool calls; changes made by shell commands are not attributed.
- **Artifacts**: files referenced through `artifact` events, plus documents Claude wrote in this session, with a read-only viewer.

From the sidebar's **Workspace** section:
- **Project files** lists the project's Claude Code configuration (CLAUDE.md, settings, skills, commands, agents, MCP config) read-only.
- **Observations** lists everything you've flagged in the project.

**Flag observation** (in the inspector footer, the session's `…` menu, and on hover over messages, tool calls and abnormalities) appends `{timestamp, project, session, reference, note}` to `~/.factory/observations.jsonl`.

---

## Security

- Binds to `127.0.0.1` only.
- The Host header must be `127.0.0.1`/`localhost` on Factory's port, which blocks DNS rebinding.
- A foreign `Origin` is rejected, and cross-site state changes are refused.
- Every API call and the WebSocket require a random per-launch token. It is delivered only inside Factory's own HTML, which other origins cannot read.
- `X-Frame-Options: DENY` and `frame-ancestors 'none'` prevent clickjacking of Allow buttons. A strict Content-Security-Policy is set (nonce-based in dev).
- Files are only read inside registered projects, after resolving symlinks. Session IDs are validated before touching any path. There is no shell or command endpoint.
- Git runs with fixed arguments, and fsmonitor, external diff and textconv are disabled.
- Markdown renders without raw HTML, and remote images become links, so nothing is fetched from outside.
- No telemetry, no tokens stored. Factory's files are created with mode `600`.

---

## Testing

```sh
npm test                  # unit, protocol, state, security, path, adapter, manager, shutdown (fake CLI)
npm run test:integration  # real Claude Code in a throwaway repo — uses your subscription
npm run typecheck
```

The fake CLI (`test/fake-claude.mjs`) speaks the same protocol observed from Claude Code 2.1.333. It lets the adapter and manager tests check the important invariants deterministically:
- one process per session
- answers delivered to the right request
- environment scrubbing
- create vs. resume
- crash handling and shutdown with a browser attached

The integration suite runs against the real CLI:
- new session and streaming
- Allow, and Deny with feedback (the file must not exist afterwards)
- a question answered through a Decision
- interrupt
- skill invocation
- resume after a Factory restart

---

## Extending

**A new visualization component** (for example `timeline`):
1. Add a payload schema to `PAYLOADS` in `shared/protocol.ts` (`full` and `update`), and its type to `PayloadByType`.
2. Optional: special merge rules in `applyVizEvent` (checklists upsert items, for example).
3. Write a React component in `src/components/viz/` that renders `VizComponent<'timeline'>` and shows an `EvidenceLabel`.
4. Add it to `render()` in `src/components/Inspector.tsx`.
5. Add protocol tests in `test/protocol.test.ts`.

**A new event source** (for example a test-runner watcher inside Factory):
- Produce `VizEvent`s and pass them through `parseVizEvent` and `sanitizeExternal`, then to `SessionManager.ingestExternal`. See `server/jsonlSource.ts` for a complete example.
- External processes need no code in Factory: they append to `$FACTORY_EVENTS_FILE` or `~/.factory/events/*.jsonl`.

**A different Claude Code mechanism**: implement `ClaudeCodeAdapter` and pass it to `createFactory({ adapter })`.

---

## Data

`~/.factory/` (or `$FACTORY_HOME`) contains:
- `projects.json` and `preferences.json`
- `observations.jsonl`
- `decisions.jsonl`
- `events/*.jsonl`

Conversations are never stored there.

---

## Known limitations

- **Undocumented protocol.** The stdio control protocol (`--permission-prompt-tool stdio`, `control_request`) is what the official Agent SDK uses, but it isn't published as a stable spec. It was verified on 2.1.333; if a Claude Code update changes it, `server/claude/streamJsonAdapter.ts` is the one place to update.
- **History format.** History display reads Claude Code's transcript format, which its docs call internal. If it changes, history shows as unavailable, but resuming still works because Claude Code owns the transcript.
- **Terminal `/resume` picker.** Per Claude Code's documentation, sessions started in print mode don't appear in the terminal's `/resume` picker. Use `claude --resume <id>` (copied from the session menu), and stop the session in Factory first.
- **Concurrent use.** Factory refuses to resume a session another process has open. It cannot stop a terminal from resuming a session Factory currently has running.
- **Other control requests.** Factory registers no SDK hooks or MCP servers. Other control requests from the CLI (MCP elicitation, hook callbacks) are answered with an error, so those interactions are not available in Factory yet.
- **Composer.** Text-only: no image attachments. Model and effort follow your Claude Code settings and aren't selectable in the UI.
- **Edit attribution.** "Edited by Claude in this session" comes from Edit/Write tool calls only; shell commands that change files aren't attributed.
- **Design reference.** The UI follows `factory-macos-mockup.html` (its light palette exactly, plus a derived dark theme that follows the system setting). Two mockup elements are deliberately left out because the requirements rule them out: the hard-coded stage stepper (Specification › Implementation › Verification › Review) and large pass/fail metric numbers. Checklists show a thin pass/fail bar instead.
- **Dev mode.** Server code changes need a restart, which stops running sessions (they resume on the next message). Use `npm start` for daily work.
