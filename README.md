# Vactory

A local visual workspace for **your own Claude Code installation**.

Claude Code is the execution engine. Vactory is a visual management layer on top of it: it shows what is happening, surfaces what needs you, and lets you answer permission prompts and questions, interrupt, and record observations. It is not another agent and it does not call any model itself.

Normal operation is quiet. When something needs you, a permission prompt, a question from Claude, or a real abnormality, it is unmistakable.

Vactory opens on the **Overview** of a project, then has three workspaces, chosen in the navigation:

| Workspace | Question it answers |
| --- | --- |
| **Overview** | Where does everything stand: what needs me, what is running, what is new, and where is each piece of work? See [Overview](#overview). |
| **Work** | What goes into the work, what is Claude Code doing now, what needs me, is it ready for a pull request, and what do its reviewers say? (tickets, sessions, permissions, questions, activity, changes, review, pull requests) |
| **System** | What shapes how Claude Code works here? (CLAUDE.md, rules, skills, hooks, permissions, MCP servers, specs, verification) |
| **Improve** | What went wrong or felt wasteful, why, and did a change to the system actually help? |

The navigation is always on the left: **Overview**, then **Work** with **Tickets**, **Sessions**, **Review**, **PRs** and **Monitor** (the order of the work: Tickets → Work → Review → PRs → Done, then what staging and production report in [Monitor](#monitor)), then **System** with **Skills**, **Improve** and **Production system**. Each entry carries its count or signal, so the navigation itself says where things stand.

- **Tickets**, **Review** and **PRs** are index pages: a table by status across the window (PRs has two tabs: Mine, and every open pull request in the repository). A row opens its ticket, work or pull request on a page of its own (⌘-click: in a new tab), with **‹** back to the list and arrows to the ones before and after it there. Choosing the entry in the navigation always shows the list.
- **Sessions**, **Production system** and **Improve** have their list in a column beside the navigation, and what you choose there to the right, as in Mail.

Everywhere you go is a step in the browser's history: Back (⌘[, or a swipe) returns to where you were, and a list to where it was scrolled.

Drag the edge of the navigation or of the list column to change its width; double-click the edge for the usual one. The session list hides with the button at its top, or by dragging its edge far to the left; buttons in the corner it leaves bring it back or start a session. The navigation hides the same way, or with the sidebar button at the left of the header. This browser remembers all of it. When the inspector needs the room, the list column narrows first.

Switching workspaces never interrupts a session. Running sessions keep running. **Sessions** shows an amber dot when a session of this project needs you (any kind of session) and a blue count of work runs that finished since you last looked. For other projects, the dot is on the project picker.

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

**Background work.** When Claude leaves commands or agents running in the background (a test suite, reviewers) and ends its turn, the conversation shows "In the background: …" with a spinner. With several, it reads "N tasks running in the background" and opens to list them. The session list shows *In the background*. This follows the list Claude Code itself reports. When the work finishes, Claude Code starts a new turn by itself to report back. Only then does the session count as unread.

**Diagrams.** ```` ```mermaid ```` blocks in replies, such as the charts the statechart skill produces, are drawn in place, and so are `.mmd` files Claude writes. Click one to open it full-size, with *Actual size*, *Copy Mermaid* and Esc to close. A diagram is drawn once Claude has finished writing it. Drawing is local, using the `mermaid` package in strict mode, which strips HTML and scripts from diagram text; the library loads only when a diagram appears.

**Tokens.** Under the message box: how many tokens the conversation holds, as of the latest reply, e.g. "37k tokens (4% of 1M)". This is everything sent to the model, new and cached, plus its reply, as Claude Code reports it for each call. Sub-agents have their own context and are not counted. The context window comes from Claude Code once a turn has run in Vactory; for a session only loaded from its history, the count shows without it. Once the window is known, the count turns amber from 70% of it and red from 90%. Hover for exact numbers.

**Kinds of sessions.** Each session has one kind, from what Vactory recorded when it started it, never guessed from what the session says: **Work** (*Start work*, *New session* in a worktree, a follow-up sent back from Review, a PR session addressing review comments), **Refine** (a ticket's skill button), **Check** (a check in Review), **Improve** (*Investigate with Claude*, *Improve the system*, *Reflect on this work*, *Learn from these* in PRs), or **Other**, when Vactory has no record: *New session* in the project's folder, sessions you start in a terminal, and sessions started before Vactory recorded kinds. The second line of a session in the list says its kind, e.g. *Refine*, *Check · /run-specs* or *PR · #2921*. A session started from a ticket is titled by it (*ENG-42 · Rounding in checkout*; hover for the whole title) unless you renamed it in Claude Code; other sessions keep Claude Code's title or the first message.

**The session list's tabs** go by where you started the session, as Vactory recorded it then:

| Tab | Sessions started with |
|---|---|
| **All** (the default) | anything, including what no other tab has: *New session*, a terminal, and *Investigate* or *Improve with Claude* in Production system |
| **Tickets** | *Start work* and a ticket's skill buttons |
| **Review** | a check, *Send back to Work* in a new session, *Improve the system* on a finding, *Reflect on this work* |
| **PRs** | addressing review comments, *Learn from these* |
| **Improve** | *Investigate with Claude* on an observation |

A session stays in its tab when its work moves on: work started from a ticket is under Tickets also while it is in Review. Moving a session's work to Review does not put the session under Review; it was not started there. Nor does having it open, or its needing you: the amber dot on **Sessions** shows on every tab, and All has the session. Opening a session from another screen, or *New session*, switches the list to All if the chosen tab does not have it. This browser remembers the tab.

**Unread runs.** When a run finishes in a Work or Other session you aren't looking at, the browser tab shows the count, e.g. "(2) Vactory", and the session's dot in the session list turns blue. The tab counts all projects; **Sessions** in the navigation counts this project's. Checks, refine and improvement sessions are not counted: you see their results where they belong (Review, the ticket, Improve). Opening the session marks it read; this browser remembers what you've seen across reloads.

Times such as "4 min ago" stay current, and the list refreshes every minute while Vactory is visible, so sessions you run in a terminal appear too. The session list shows the 10 most recent sessions of the chosen tab; **Show more** adds 10 at a time. A session of that tab that Vactory has open, running or waiting for you is always listed, however old.

Stopping Vactory (Ctrl+C) stops its Claude Code processes gracefully. Conversations are kept by Claude Code, so you can continue in the terminal with `claude --resume <session-id>`. The session menu (`…`) copies that command.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `FACTORY_PORT` | `4317` | Port (always bound to 127.0.0.1) |
| `FACTORY_HOME` | `~/.factory` | Vactory's own data (see below) |
| `FACTORY_CLAUDE_PATH` | `claude` on `PATH` | Claude Code executable |
| `FACTORY_GH_PATH` | `gh` on `PATH` | GitHub CLI, for pull requests |

**Vactory settings** (gear icon in the header):

**Start sessions in**: the permission mode Vactory starts or resumes Claude Code in, unless you choose a mode for that session in the composer. The default, *Claude Code’s own setting*, passes no flag, so your settings decide exactly as in a terminal. The setting is stored in `~/.factory/preferences.json` (`defaultPermissionMode`) and never changes Claude Code's settings. `bypassPermissions` is not accepted.

**Model** and **Effort**: what every Claude Code run Vactory starts uses: sessions, checks, investigations, and the one-turn drafts (titles, descriptions, commit messages). The model is Claude Code's alias for the latest of each (`fable`, `opus`, `sonnet`, `haiku`, passed as `--model`), the effort one of `low`, `medium`, `high`, `xhigh`, `max` (`--effort`). *Claude Code’s own setting* passes no flag. A choice applies from the next start of Claude Code: a session whose process is running keeps its model and effort until the process stops (*Stop Claude Code process* in the session's menu, or a restart of Vactory); its next message starts it with the new ones. Stored as `model` and `effort` in `~/.factory/preferences.json`; Claude Code's settings are not changed.

**Tokens used by Vactory**: the tokens of every Claude Code run Vactory started in the last 7 days (sessions, checks, drafts; not your terminal): a column per day, and a bar per model with its share of the week. Point at a day, or use the arrow keys on the chart, for that day by model. Tokens are everything the model read and wrote, new and cached input plus output, as under the message box; a sub-agent's and Claude Code's own background calls count too. Below, the limits of your plan as Claude Code last reported them, e.g. *Weekly limit 16% used*: those count all your Claude use. Together they show whether to move Model or Effort down, or whether there is room for more.
- **How a turn is counted:** when it ends, by how much Claude Code's own totals for the process grew. A resumed session can start from its earlier totals (Claude Code restores them only if it was the last session to end in its folder), so the first turn after a resume is counted from its messages instead; its output counts are the ones at the start of each message, and Claude Code's background calls in that turn are missed. A turn cut off by a crash or a stopped process is not counted.
- **Kept** by day and model in `~/.factory/usage.json` for 60 days. Counting starts when this version of Vactory first runs; until it has a week, the total says since when.

**Linear issue links**: issue keys such as `ENG-1368` in replies and in your own messages link to the issue in Linear, opening in your browser.
- **Automatic (default):** Vactory finds your workspace and team keys in the Linear issue URLs that already appear in your recent Claude Code sessions. It reads those files locally, without contacting Linear.
- **Your own:** you can set the workspace and team keys yourself, or turn links off.
- **What is linked:** only keys of those teams, so text like `UTF-8` stays plain. Code and existing links are left alone. The setting is stored as `linear` in `preferences.json`.

**Linear tickets**: whether Work › Tickets is connected to Linear, as whom, and **Disconnect**, which removes the API key from your keychain. See [Tickets](#tickets).

`npm install` uses `legacy-peer-deps` (see `.npmrc`). npm 10.9 crashes while resolving vitest's optional peer dependencies, and every peer this project needs is a direct dependency anyway.

---

## Architecture

```
┌──────────────────────────── Layer 3: Vactory (this repo) ────────────────────────────┐
│  Browser UI (React)  ⇄  WebSocket + HTTP (127.0.0.1)  ⇄  Node server                 │
│                                                          ├─ SessionManager            │
│                                                          ├─ NativeVisualizer          │
│                                                          ├─ JSONL event source        │
│                                                          ├─ SystemService (read-only) │
│                                                          ├─ ImproveStore              │
│                                                          ├─ TicketStore, LinearClient ──▶ api.linear.app
│                                                          └─ ClaudeCodeAdapter ──┐     │
└─────────────────────────────────────────────────────────────────────────────────│─────┘
                                                      stdin/stdout (stream-json)  │
┌──────────── Layer 1: Claude Code (your installed CLI, your login) ──────────────▼─────┐
│  agent loop · tools · permissions · sessions/transcripts · hooks · skills · MCP        │
└────────────────────────────────────────────────────────────────────────────────────────┘
┌──────────── Layer 2: your production system (untouched by Vactory) ────────────────────┐
│  CLAUDE.md · .claude/skills · hooks · permission rules · MCP servers · specs · tests    │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

The System workspace reads Layer 2 and asks Layer 1 what is in effect. It never writes to either. Observations and improvement records are Vactory's own data (Layer 3), so your production system keeps working without Vactory.

```
shared/      protocol.ts  visualization protocol v1 (Zod schemas, types, reducer); no React
             session.ts   normalized session events, state reducer, status derivation
             system.ts    production-system categories, labels, observation vocabulary
             tickets.ts   tickets, the Linear connection, sessions started from tickets
             work.ts      work items: phases, checks, findings, pull requests, what blocks a merge
             board.ts     how a ticket moves on the Linear board when its work moves
             api.ts       WebSocket message types, checkouts
server/      claude/      adapter interface, stream-json adapter, transcript reader, live-session check
             sessions.ts  SessionManager: one Claude Code process per session, state, broadcast
             sessionKinds.ts  each session's kind (Work, Refine, Check, Improve, Other) and where it was started, from Vactory's records
             nativeViz.ts derives protocol components from real Claude Code events
             system/      discovery.ts (files → artifacts), effective.ts (what Claude Code reports),
                          detail.ts (relationships, procedures, observed use), prompts.ts
             systemApi.ts System and Improve endpoints
             improve.ts   ImproveStore: observations, experiments, linked sessions per project
             linearClient.ts  Linear's API (tickets, descriptions, uploads, images); secrets.ts (keychain)
             ticketsApi.ts, ticketPrompts.ts, tickets.ts (TicketStore: sessions started from tickets to refine them, what created tickets came from)
             newTicketsApi.ts (creating a ticket, and Claude's draft of one)
             board.ts (the ticket follows the work; the status chosen at a merge),
             work.ts (WorkStore), workApi.ts, review.ts (git facts of an item), reviewPrompts.ts,
             prActivity.ts (a pull request's comments as GitHub returns them, never stored), pullRequests.ts (every read of one),
             github.ts (commit, push and gh: the only writes to git and GitHub), worktrees.ts (names)
             jsonlSource.ts, git.ts, files.ts, skills.ts, store.ts
             security.ts, paths.ts, api.ts, ws.ts, app.ts, index.ts
src/         React UI: Work (navigation and list pane, conversation, composer, inspector, visual primitives),
             components/overview/ (the Overview), lib/overview.ts (what it shows, from what the page holds),
             components/tickets/ (list, drafts, ticket, title and description editors, refine, start work),
             components/NewTicket.tsx, lib/newTicket.ts, lib/newTicketDraft.ts (New ticket, from anywhere),
             components/review/ (the change, checks, findings, reflection, pull request),
             components/prs/ (open pull requests, their review comments, Address, Learn, Push, Merge),
             components/system/ (map, artifact inspector), components/improve/ (inbox, records)
scripts/     emit-sample-events.mjs
test/        unit, adapter/manager (fake CLI), security, shutdown, system/improve, tickets (fake Linear),
             integration (real CLI; Linear's schema)
```

The server and browser share one reducer (`shared/session.ts`). The server keeps the authoritative state; a browser gets a snapshot, then the same events. Status is always derived from events, never set by hand.

The URL names what is on screen (`#work/<project>/<session>`, `#work/<project>/tickets/<ENG-123>`, `#work/<project>/review/<item>`, `#system/<project>/<category>/<artifact>`, `#improve/<project>/<observation>`), so a refresh or a pasted link returns to the same place.

---

## How Vactory talks to Claude Code

I inspected Claude Code 2.1.333 and verified everything below against it.

Vactory spawns your installed CLI in the project directory:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
       --include-partial-messages --permission-prompt-tool stdio \
       (--session-id <uuid> [--worktree <name>] | --resume <uuid>) [--permission-mode <mode>]
```

These are the flags the official Agent SDK uses to drive the CLI. One long-lived process serves one session across turns.

| Interaction | Mechanism | Verified |
| --- | --- | --- |
| Streaming replies | `stream_event` text deltas, then final `assistant` messages | ✓ |
| Permissions | CLI sends `control_request` `can_use_tool`; Vactory replies `allow` (optionally with one of Claude Code's own `permission_suggestions`) or `deny` with your message | ✓ file created only after Allow; not after Deny |
| Questions | `AskUserQuestion` arrives as `can_use_tool`; answers are returned in `updatedInput.answers` | ✓ |
| Interrupt | `control_request` `interrupt` | ✓ |
| Session state | `system/session_state_changed` (enabled with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`) | ✓ |
| Resume | `--resume <id>`; history is read from Claude Code's own transcript | ✓ including after a Vactory restart |
| Skills | `/name args` sent as a user message; the full command list comes from `initialize` | ✓ |
| Permission mode | `control_request` `set_permission_mode` (bypass is never offered) | ✓ |
| Attachments | images, PDFs and text files as `image` / `document` content blocks in the user message; without attachments the message stays a plain string | ✓ Claude read all three; a `/skill` with attachments still ran |
| Effective configuration (System) | read-only `control_request`s `get_settings`, `list_permission_rules`, `get_hooks_listing`, `mcp_status`; no other subtypes can be sent this way | ✓ |

**Authentication and billing.** The child process uses your existing Claude Code login (`apiKeySource: none` was verified). In print mode Claude Code would use `ANTHROPIC_API_KEY` without asking if it were set, so Vactory removes that variable from the child environment. Vactory never introduces API billing. The inspector shows how the session is signed in.

**Configuration.** Nothing is overridden. Your settings, hooks, CLAUDE.md, skills, plugins and MCP servers load exactly as they do in the terminal. If Vactory itself was started from inside a Claude Code session, the parent's session markers are removed so Vactory's sessions are independent.

**Never bypasses permissions.** `bypassPermissions` and the `--dangerously-*` flags are not used and cannot be selected.

**Why not the Agent SDK package?** Its defaults do not load filesystem settings or use the Claude Code system prompt, and it downloads its own ~410 MB native binary. Driving your installed CLI directly keeps behaviour identical to the terminal. Everything sits behind `ClaudeCodeAdapter` (`server/claude/adapter.ts`), so another mechanism (the SDK, or a PTY for some future interaction) can be added without touching the rest.

**Sessions.** Vactory uses Claude Code's session IDs and transcripts (`~/.claude/projects/<cwd>/<id>.jsonl`) and keeps no copy of conversations.
- **New vs. resume:** new sessions get `--session-id <uuid>`. Whether to create or resume is decided by whether the transcript exists on disk, wherever Claude Code stored it: a worktree session's transcript is under the worktree's folder, not the project's. Vactory looks in the project's folder and in every worktree `git worktree list` names.
- **Worktrees:** a new session can work in a worktree that Claude Code creates (`--worktree <name>`: `.claude/worktrees/<name>` on a new branch `worktree-<name>`, from `origin/HEAD`, or from the current commit when there is no `origin/HEAD`). Because Claude Code creates it, your `.worktreeinclude` and `WorktreeCreate` hooks apply. Resuming never passes `--worktree`: `--resume` from the project's folder returns to the session's worktree. A new session with the same name reopens the worktree as it is, uncommitted changes included. Verified with 2.1.333.
- **Long paths:** Claude Code shortens a transcript folder name over 200 characters and adds a hash of the path. A project's checkouts often share those 200 characters, so Vactory computes the hash rather than matching the prefix.
- **No duplicate processes:** browsers only subscribe to sessions, so refreshing or reconnecting never starts another process. There is at most one process per session.
- **Sessions open elsewhere:** before resuming, Vactory checks `~/.claude/sessions/*.json`. If another live Claude Code process (for example a terminal) has that session open, Vactory refuses to resume it and shows why.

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

Any producer (a hook, a test-runner wrapper, a script) can describe components without knowing anything about Vactory's UI. Vactory renders by `type`, and `componentId` makes updates change the existing card rather than adding a new one.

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

`operation` is `create`, `update` or `remove`. Events are validated with Zod, and invalid ones are rejected and reported. Duplicate `eventId`s are ignored, so replays are idempotent. Answers to external decisions are recorded in `~/.factory/decisions.jsonl` and appended to the session's event log, so they survive restarts instead of being asked again. With `deliverToSession: true`, the answer is also sent to Claude as a message. Only Vactory's native source can bind a decision to a real Claude Code request; external events cannot.

### Sending events

Append JSON lines to any `*.jsonl` file in `~/.factory/events/`. Files are the log: Vactory tails them live and replays them at startup.

Every Claude Code process started by Vactory has two environment variables:
- `FACTORY_SESSION_ID`
- `FACTORY_EVENTS_FILE`, the path to `~/.factory/events/<session>.jsonl`

So a hook or script can emit events only when running under Vactory, and no-op otherwise. Your skills never depend on Vactory:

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

Vactory never fabricates progress or verification. It does not impose development stages: the UI shows the process that is actually running.

---

## Inspector

The inspector stays out of the way while a session runs normally. It opens by itself when something needs you, such as a permission prompt, a question from Claude, or an abnormality that requires you; the **Inspector** button toggles it at any time. Permission prompts and questions are answered there. The conversation shows where Claude is waiting and, afterwards, what you decided.

- **Context**: only what is currently useful. The single most urgent item gets a prominent focus card; below it are other things that need you, what Claude is handling, live checklists and comparisons, recent decisions and a few session facts. While a session runs normally it says so; when nothing applies, it says so in one line.
In the conversation, each run of tool calls is one quiet line. While Claude works, it is the live status ("Thinking…", "Running npm test"); afterwards it reads "4 steps". Click it to see each step, and a step to see its input and output. Waiting for permission and failed steps stay visible on the line.

- **Activity**: every tool call (with input and raw output), hook result, background task, retry and process message, newest first. An "Errors only" filter is available.
- **Changes**: the branch and working-tree changes (read-only diffs) of the checkout the session works in (its worktree, if it has one), shown separately from **files Claude edited in this session**. The latter is observed from Edit/Write/NotebookEdit tool calls; changes made by shell commands are not attributed.
- **Artifacts**: files referenced through `artifact` events, plus documents Claude wrote in this session, with a read-only viewer.

**Attachments.** Drop files anywhere in a session, paste a copied screenshot or file into the message box, or use the paperclip. You can attach images (PNG, JPEG, GIF, WebP), PDFs and text files of any kind (code, logs, CSV, JSON, Markdown). Limits: 10 files per message and 30 MB in total. Images are at most 5 MB; larger ones are scaled to 1568 px on the long edge (Claude scales them to that anyway). PDFs are at most 20 MB, and text files at most 500,000 characters. Sent messages show their attachments as chips, including after a resume, because Claude Code's transcript keeps them.

**Flag observation** (in the inspector footer, the session's `…` menu, and on hover over messages, tool calls and abnormalities) adds an observation to the project's **Improve** inbox. It records the source as a Claude Code session, links the session and the item you flagged, and uses your note as the title (first line) and description.

---

## Overview

The project's home: where everything stands, without clicking around. It opens when the address names no screen (`#overview/<project>` names it), and every row opens the place to act on it.

- **The numbers at the top:** how many sessions need you, are running, or are new, and how much work is in work, in review and in pull requests. A number is tinted only when it asks for something.
- **Now:**
  - **Needs you** lists every session of the project waiting on a permission, a question or an abnormality, whatever its kind and whatever the Sessions tabs show. It uses the same test as the amber dot on Sessions.
  - **Running** lists sessions with a turn or background work under way.
  - **New since you looked** lists work runs that finished unseen (the blue count on Sessions) and pull requests with review comments you have not seen (the blue dot on PRs).
  - A session appears in only one of these, in that order. When all are empty: "All quiet."
- **Where the work stands:** each work item by phase, in work, in review, then pull requests, and then **Up next**: open Linear tickets assigned to you that have no work item yet. Each lane shows six cards, then a link to its list.
  - In work: the work session's live status.
  - In review: check verdicts (passed, issues, no verdict yet) and open findings.
  - Waiting for confirmation: what it waits for and since when. The lane is there only when something waits.
  - Pull requests: GitHub's review decision, new comments, commits not pushed, draft.
  - Up next is not shown as empty when Linear is not connected or not read yet: it says so.
- **Activity:** what happened lately, newest first, by day: work moving between phases, checks and your verdicts, findings, pull request reviews (one by one) and comments (per author), observations, and sessions (when each last did something). Each entry starts its second line with what it is about (Session, Work, Check, Finding, Pull request, Observation). A session's line gives its kind and its worktree or branch, and says how it ended (an error, interrupted) only when Vactory saw it; for a session it does not hold, the transcript says when, not how. It is built from what Vactory already holds (its records, GitHub's last read, the session list), so nothing new is stored.
- **At the bottom:** Claude Code, Linear, open observations and skills.

The Overview reads everything again when it opens and with **Updated … ⟳**; sessions, work and observations also every minute while it is visible and when a run ends. Linear is asked for tickets only on opening and ⟳. Pull requests keep their own 5-minute poll.

## Tickets

**Work › Tickets** is the first phase of the work: a ticket is what goes into the factory. You hone it until it is ready, by hand or with a skill, then start work on it in a session that stays tied to it. Work then goes on in Sessions, and on to [Review](#review).

**Connecting.** Tickets come from Linear. Until it is connected, Tickets shows how: create a personal API key in Linear (*Settings › Security & access*) with read and write access, and paste it. Vactory checks the key with Linear before keeping it, in your macOS login keychain as "Vactory Linear API key". It is never written to Vactory's files and never sent to the browser. The page shows whether Linear is connected and to which workspace; if Linear later refuses the key (revoked) or cannot be reached, it says so and offers the same path. **Disconnect** is in Vactory settings.

**The list.** Open tickets (not completed, canceled or duplicates) by status: **New** (tickets you created in the last week whose team starts them in Triage, Backlog or the like, until work on them starts), **Todo**, then **In Progress**, then **Other statuses**, closed until you open it (work not started before work nearly done; this browser remembers whether it is open, and a search shows every status). Within a status, the most recently updated come first. **Mine** (assigned to you, the default) or **Unassigned**, from all teams or the one you choose (the menu appears when your key can see more than one). The number beside Tickets in the navigation always counts yours in all teams. Search matches the ticket's content; an identifier such as `ENG-123` finds that ticket wherever it is. The 50 most recently updated are read; when there are more, Todo and In Progress tickets are asked for on their own (up to 50), so others never crowd them out. Search finds the rest. A ticket whose sessions in this project include work says *Work started*; one with only refining sessions says *Refining*.

**A ticket** shows its status, priority, assignee, labels, project, parent and sub-issues, its latest session, the description and the comments. Its status is a menu of its team's statuses, in the order of its board: choosing one moves it in Linear, unless it was moved meanwhile, in which case Vactory says so and shows where it is. **Assign to me** takes an unassigned ticket; if someone took it meanwhile, Vactory says so and leaves it with them. Images uploaded to Linear are shown in place: Vactory fetches them with your key, only from `uploads.linear.app`.

**Latest session.** Under the ticket's facts, the ticket's session in this project that did something last (not the one started last): its kind, its status, when it was last active, and the start of Claude's last reply, or its question while it waits for you. The whole card opens the session. A ticket without sessions has no card.

**Comments** are Linear's threads: a comment and its replies in one card, oldest first, so the newest is next to the box for the next one. Comments on a passage of the description show the text they are about. Resolved threads and bots' comments fold to one line; comments written through an integration say so (*via Slack*). Past six threads, the older ones fold under *Show earlier comments*; when Linear has more than Vactory read (250), the page says so. A comment's time opens it in Linear, where you can edit, delete, resolve or react to it.

**Writing a comment.** *Add a comment…* below the comments, or *Reply* under a thread, opens the same Markdown editor as the description, with files uploaded to Linear. **Comment** (or ⌘Enter) posts it to Linear as you, and people following the ticket are notified, as the box says. It shows at once, faded, while it goes. If it cannot be posted, it stays on the page with why, **Try again** and **Edit**. Trying again cannot post it twice: the page chooses the comment's id when it is first sent and keeps it. What you write is kept in this browser until Linear has it, so leaving the page or reloading loses nothing; a box you left shows *Draft* or *Continue your reply*. Coming back to the window after a minute reads the ticket again. The ticket shown over Review and PRs shows the same comments, read only. A comment written here is also read by the next session, since sessions read the ticket's comments in Linear.

**Editing the description.** *Edit* opens the Markdown with a preview. Paste, drop or add images, PDFs and text files: each is uploaded to Linear and inserted where the cursor is, an image as an image and the others as links. The edit is kept in this browser until you save or discard it. **Save to Linear** writes it only if Linear's description is still the one you started from. If it changed meanwhile, for example a teammate or a refining session updated it, nothing is overwritten: you see Linear's version and choose **Replace it with mine** or **Discard mine**.

**Editing the title.** The pencil next to the title edits it in place: Enter saves, Escape cancels, and a title that changed in Linear meanwhile is never overwritten. Vactory's own copies follow it, whether it was changed here or in Linear: open work, its sessions and what Claude is told about the work use the new title as soon as Vactory has read it. The branch and the worktree keep their names, finished work keeps the title it had, and starting work on the ticket again continues in the worktree it already has.

**New ticket**, above the list, opens a form over whatever is on screen: title, description, files, team, project, and *Assign to me*. The text boxes grow with the text. It also opens from where something comes up: a session's `…` menu, the icon next to a message, a finding in Review, chosen comments in PRs, and an observation in Improve. It starts on the team you last used for this project, or the first time on the one most of your own tickets are in; retired teams are not offered. Labels, priority and the rest stay in Linear, and the ticket gets its team's default status. What you write is kept until you create the ticket or discard it, one draft per thing it is about. Drafts are on this computer, with Vactory's own data; until Vactory has what you just typed, this browser keeps it, so a reload or a restart loses nothing. **Drafts**, above the list, shows them all, from every project; choose one to go on with it, or discard it (*Undo* brings it back). **Create** makes the ticket, exactly as the form shows it. Trying again is safe when an answer gets lost: the form chooses the ticket's id, so one draft never becomes two tickets. It is then in the list, under *New*; a search or filter that would hide it is cleared. The place it came from shows the ticket (*→ ENG-862*), and the ticket shows where it came from.

**Files in a new ticket.** *Attach files*, or drop or paste them: images, PDFs and text files such as logs. Claude reads them when it drafts, and the ticket gets them too, at the end of its description, unless you untick that. They are uploaded to Linear only when you create the ticket; if one cannot be uploaded, no ticket is created. They stay attached while the page is open: after a reload, the form says which ones to attach again.

**Generate** lets Claude fill in the form; it never creates the ticket. It runs the `create-ticket` skill (in `~/.claude/skills`, or the project's) in one turn of Claude Code, in Plan mode, that saves no session, with what you asked for, what is in the form already, and what it comes from. From a session, Claude drafts in a copy of it (`--resume … --fork-session`): it knows the whole conversation, and the session itself is not interrupted, changed or sent anything. That sends the conversation again, like one more message in it, so a long one takes longer and uses more of your limits. You can close the form meanwhile. The draft replaces the text in the form, and *Undo* brings yours back. If the work clearly belongs to another team, Claude suggests it; only you switch. Claude can read the code of the project it drafts in. It also reads another codebase if you name its folder, in what you ask for or in the skill; it does not look for one by itself. The skill is yours to edit: how a title starts, which headings to use, what belongs to which team.

**The skill in any session.** `/create-ticket the export writes twice`, or asking for a ticket in your own words, works in every Claude Code session and in a terminal. Claude then looks for an existing ticket, shows its draft, and creates it after you say yes, through its own Linear integration. Vactory does not know where such a ticket came from.

**A draft from a session.** Ask for a draft instead ("put it in Drafts", "make a draft for the Tickets tab") and the skill creates nothing: Claude ends its reply with the ticket in blocks (`ticket-title`, `ticket-body`, perhaps `ticket-team`), and Vactory puts it in **Drafts** as soon as it is written, whether or not a page is open. The conversation shows a card in place of the blocks: *Saved to Drafts* with **Open**, later the ticket it became, or **Add to Drafts** if it is not there, because you discarded it or the session ran in a terminal. Several tickets in one reply become several drafts. A draft you discarded does not come back by itself. A team Claude names is a suggestion in the form. This needs the section *A draft in Vactory* in your `create-ticket` skill; the blocks are what matters, so another skill can use them too:

`````
```ticket-title
one line
```
```ticket-team
KEY: why (optional)
```
````ticket-body
the description, in Markdown; four backticks, so it can have code blocks of its own
````
`````

**Refine with a skill.** Each button starts a separate session, in Plan mode, whose first message is `/<skill> ENG-123` with a link to the ticket, asking Claude to read it in Linear, review it (gaps, contradictions, questions only product can answer), check it against the code, and propose an improved description in full. Claude is told not to change files or the Linear issue unless you ask. The buttons are skills you can start in this project. Until you **Choose skills**, those whose name or description mentions tickets, specs or Linear are suggested. The choice is saved as `ticketSkills` in `preferences.json`.

**Start work.** Add notes, images, PDFs or text files (drop or paste them), choose a skill to start with (or none) and a permission mode, and **Start work**. The session works in a worktree of its own, named after the ticket (`cha-1367-scoreboard-name-search`), unless you tick *Work in the main checkout instead*; starting work on the same ticket again continues in its worktree. In the main checkout, the first message asks Claude to put the work on its own branch before changing any code: Linear's name for the ticket's branch, created from the base branch, or the branch the ticket's work already has. Claude switches branches, never Vactory. When a run ends on a branch other than the base, Vactory records it on the work, so Review and the pull request use that branch even after the folder moves on to other work. The new session's first message is a link to the ticket, plus your notes, with the files attached. Images in the description are attached too, unless you remove them. The skill and mode you chose last are remembered in this browser.

**The board follows the work.** When you move the work, its ticket moves on the Linear board, and Vactory says so:

| You | The ticket |
| --- | --- |
| **Start work** | In Progress, from Triage, Backlog, Todo and the like. One already further (in review, QA, done) stays, unless you tick *Move … back to In Progress* |
| **Create pull request** (in Review), and returning work to PRs while its pull request is open | *In Review*, from anything earlier (also *Ready for Review*). One in QA or done stays. **Start Review** and moving work into Review leave the ticket where it is |
| **Send back to Work** | In Progress, from in review; from further on, only if you tick it |
| **Merge** in PRs, **Close work** | The status you choose there, if any |

Nothing else moves a ticket: not refining it, checks or waiting for confirmation, and not a merge on GitHub that Vactory only notices. Statuses are found by name in the ticket's team (*In Progress*, *In Review*); a team without them is left alone, and Vactory says so. If Linear cannot be reached, the work moves anyway, and you are told the ticket did not. The status menu is also in a session's top bar, in Review and in PRs, where the ticket is read when the screen opens.

**Claude reads the ticket itself.** Both kinds of session link to the ticket instead of copying it, and ask Claude to read it and its comments in Linear first. That uses Claude Code's own Linear integration (for example `claude mcp add --scope user --transport http linear https://mcp.linear.app/mcp`), not the API key you gave Vactory, which sessions never get. Claude is told to stop and say so if it cannot reach Linear. Depending on the permission mode, Claude Code may ask before its first read.

**Tied back.** A session started from a ticket shows the ticket's key in the top bar (*ENG-123 · Refine* or *· Work*); click it to return to the ticket. The ticket lists all its sessions in this project with their live status: those that refine it, and those of the work started from it (the work, follow-ups, checks, PR sessions, reflections and *Learn from these*). When one of them finishes a turn, the ticket is read from Linear again, in case Claude updated it.

---

## Worktrees and Review

### Worktrees

Every piece of work gets a checkout of its own, so work in progress stays apart: **New session** and **Start work** create a git worktree by default (Claude Code creates it with the session's first message). The arrow next to *New session* chooses the project's own folder instead. Where Claude Code cannot make a worktree (not a git repository, or no commits yet), Vactory says why and works in the project's folder. Sessions you start in a terminal with `claude -w` are listed too.

The session list shows each session's worktree. A session's **Changes**, the branch under the message box, its diffs and its files are those of its own checkout, never the project folder's. Git runs only in folders `git worktree list` names for the project.

### Work items and phases

A **work item** is one piece of work: one checkout (a worktree, or the project's folder on one branch), the ticket it came from, and the sessions that worked or checked there. Its phase is **Work**, **Review**, **PR** (the pull request is open; it is in [PRs](#prs)) or **Done**. A phase changes only when you act (Start Review, Wait for confirmation, Send back to Work, Create PR, Close work, Reopen work) or when GitHub says the pull request was merged (Done) or closed without merging (back to Review: the work is not done). Each change is recorded with who made it and when.

**Close work** is for work that ends without a pull request, e.g. when Claude looked into it and there is nothing to build. It is in the session's **…** menu and in Review's panel, for work in Work or Review. It first says what is there (commits not in the base branch, uncommitted files) and whether Claude is still working. *Then move ENG-123 to* offers the ticket's team's statuses, because closed work can be fixed, already fixed or not worth doing; it starts on *Leave it where it is* every time. Closing moves the work to Done, by you, and the ticket if you chose a status, and changes nothing else: no session, file or branch. If the ticket was moved in Linear meanwhile, or Linear cannot be reached, the work is closed and Vactory says the ticket was not moved. It is not offered while a pull request is open, where GitHub decides. Closed work is in no list: it is found in its session, and in the Overview's activity.

In the same places afterwards: **Remove worktree** (below), and **Reopen work**, which moves work you closed back to Work. Reopen is refused, saying why, for work GitHub finished, when the worktree is gone, or when other open work has the same checkout (in the project's folder: the same branch or ticket). Starting work on the ticket of closed work makes new work.

A session whose worktree was removed stays listed and can be read. It cannot be continued, because there is no folder to work in.

### Review

**Start Review** is by the message box, next to **Stop**; the session's work item (`CHA-1365 · Work`) stays in the top bar. It is there for Work and Other sessions with something to review: a worktree session, a terminal `claude -w` session, or a session in the project's folder on a branch other than the base. A session in the project's folder is reviewed by its work's branch once that is recorded (work started from a ticket records it when Claude switches to it; one branch never belongs to two open pieces of work), else by the branch the session last worked on, as its transcript records it (Claude Code records the checked-out branch on every entry), never by whatever the folder has checked out now; that branch's uncommitted files are then unknown and not shown. If that branch no longer exists, Start Review says so rather than review another one. Refine and improvement sessions have no code of their own to review, so they have no Start Review; work already in Review or further shows **Open Review** instead (a check of work that went back to Work shows neither). Start Review does not stop Claude or send it anything. Disabled, it says why: nothing to review yet (no commits ahead of the base and nothing uncommitted), or the session is on the base branch itself. While Claude is still working, it asks first.

**Wait for confirmation** (the arrow next to Start Review) is for work that may be finished but needs someone else's answer: product, QA, or another repository's pull request. You write what it waits for. It needs nothing to review, so it is there when Start Review cannot be used. The work moves to Review, under *Waiting for confirmation*; the session and the ticket are left alone, and it does not count in the navigation. Its screen shows what it waits for and the comments on its ticket since then, read when you open it: Vactory does not watch for the answer. When it comes, **Send back to Work** with it, **Confirmed: back to review** (when there is a change), or **Close work**.

**Work › Review** lists the work you moved there: in review, with its branch, your verdicts on its checks and its open findings, then waiting for confirmation, with what for. Work leaves the list for [PRs](#prs) when its pull request is created. Work still in Work, sent back to it, or closed without a pull request, is not in Review: you find it in its session. For each piece of work:
- **The ticket**: its identifier under the title opens it over the screen, with its description, sub-issues and comments, to compare with the change. It is the ticket as Linear has it now, not as it was when work started. *Open in Tickets* goes to it, to edit it. PRs has the same.
- **Changes** and **Checks** are two tabs, as on a pull request's page; the side bar keeps the pull request, Send back to Work, Close work, the sessions and Reflect.
- **The change** (the *Changes* tab): the files changed against the merge-base with the base branch (the repository's `origin/HEAD`, e.g. `staging`), with diffs; the commits; and, flagged at the top, uncommitted files, which are not in a pull request until [committed](#committing-in-review). *Update base* fetches the base branch from origin, only when you click it. All of it is read from git (*Observed*).
- **Checks** (the *Checks* tab): your verification and review skills, one button each. A check is its own Claude Code session in the work's worktree, in your default permission mode (checks run tests), told the commit to compare from (the merge-base with the base branch), to report findings with severity and evidence, to end with what it proposes to fix in a `fixes` block, and not to modify tracked files, commit or push. Claude's reply is *Reported by Claude*; **Passed** or **Found issues** is *Your decision*. Each check says where it stands: running, with the step it is on and when it last wrote anything (amber after 10 minutes of quiet: stuck, or one long step such as a test suite or a sub-agent), waiting for you, working in the background, finished, interrupted, or ended with an error. Only a finished check shows its reply as its report and offers a verdict. One that stopped before it finished says when, with its last message, **Continue** (sends its session *Continue from where you stopped.*; not offered once the code changed since the check) and **Run again** (a new check). A check Vactory did not see end, for example across a restart of Vactory, is judged by its transcript: it finished only if its last reply ended its turn. A verdict shows as stale once the code changes (a commit, or any uncommitted change, since the check started). Offered: your own skills, your enabled plugins' skills by the name Claude Code gives them (for example `/wiremap:wiremap`), and commands Claude Code itself reported in this project's sessions (such as `/code-review`). Until you **Choose skills**, those whose name or description mentions verifying, reviewing, specs, tests, linting, pull requests and similar are suggested. The choice is saved as `reviewSkills` in `preferences.json`.
- **Fixes**: under each finished check, what it proposes to fix, read from the last valid `fixes` block of its reply (none when the block is missing or invalid; a check from before this asks to be run again): its severity and place (`file:line`), the problem, the fix and **Details**. Tick the ones you want; **Add comment** puts your words with one. **Your notes** come after the checks: your own review notes (and anything recorded with *Found issues* before), each with its status (open, addressed, not fixing), ticked the same way. **Found issues** now records only your verdict.
- **Resolve** on a fix (dealt with, or not worth doing) takes it out of the list and out of what can be sent; *Show N resolved* under the check lists them, each with **Reopen**. Only Vactory's record changes.
- **The message**: once something is ticked, *Fix these* shows notes for Claude and the message itself, made from what you ticked, your comments and notes: you can edit all of it, and **Rebuild from the choice** makes it again. **Send to the session** sends it exactly as shown to the session that did the work (or a new follow-up session in its checkout). The work stays in Review and the ticket where it is; each fix and note says when it was sent and to which session, and the checks show *Code changed since this check* once the session changes the code, to run them again.
- **Create ticket** and **Improve the system** are on every fix and note; on a fix they are in its **⋯** menu, with **Add comment** / **Hide comment** (a hidden comment keeps its text and is still sent), and **Details** and **Resolve** stay beside it. On a check's fix they first record it as a finding, once. **Improve the system** turns it into an Improve observation (detected during *Review*, linked to the check session and the work) and starts *Investigate with Claude*, whose prompt includes the ticket, what the work session was asked and reported, the diff stat and the skills it used, and asks where the defect originated and what change to the production system would have prevented it. **Create ticket** makes it a ticket of its own, for something real that does not belong in this pull request.
- **Send back to Work**: your note and the open findings you choose go to the session that did the work, resumed in its worktree, or to a new follow-up session in the same worktree. The work moves back to Work. If its pull request is open, **Back to PRs** (in Review) returns it there.
- **Close work**: see [Work items and phases](#work-items-and-phases).
- **Reflect on this work**: your improvement skills (suggested: `reflect`, `correct`, `maintain-verification-skill`; saved as `improveSkills`), run over the work's sessions and transcripts in Plan mode, linked in Improve.

### Committing in Review

Tick the uncommitted files to include (all are ticked to begin with; click one to see its diff), write a message and click **Commit**. It commits those files as they are on disk, and nothing else, whatever is staged, to the work's branch, with your git name and commit hooks. Nothing is pushed.

- If a file or the branch changed since the page showed it, for example because a session is still working, nothing is committed: the list is read again for you to look at.
- If a hook refuses, what it said is shown, and the files and what is staged stay as they were (unless the hook itself changed files).
- Files with conflicts, and other repositories inside this one, cannot be ticked. Work in the project's folder can be committed only while its branch is checked out there, and nothing is committed to the base branch.
- A commit makes earlier checks say *Code changed since this check*, also when the content is the same: commit first, then run the checks.

**Draft message** writes the message for the ticked files, in the way you write yours: Claude gets your own last eight commit messages on the branch, these files' changes, what you have typed so far, the ticket's name and what the work's session last reported. It is one turn that saves no session and opens none. Edit it, then commit.

### Pull request

The pull request card suggests the ticket's branch name from Linear (which links the pull request to the ticket) while the branch has never been pushed, the base branch, a title and a description (Markdown, with a preview), and *Create as a draft* (remembered in this browser). **Draft with Claude** runs one Plan-mode turn of Claude Code that saves no session, in the work's worktree, with the diff stat, the commits, the ticket, the work session's last report and the repository's pull request template. It is asked for a short title that ends with the ticket, and a description of at most about 150 words that a person can read in under a minute. Its answer is marked *Drafted by Claude* until you edit it.

**Reviewers.** Choose who to ask by name or GitHub login, from the people GitHub lists for the repository (at most 100). Those who review for you most often come first: on how many of your last 50 pull requests in the repository each was asked to review, or did, as GitHub has it, so also for pull requests you opened elsewhere. Someone it does not list can be named by login. Nobody is chosen to begin with, and teams cannot be. GitHub notifies them once the pull request is created, also one that was already open and is adopted. If GitHub refuses one of them, nobody is asked, and Vactory says so; the pull request is open all the same.

**Create pull request** checks first, and says what to do if it cannot go on:
- uncommitted changes: they would not be in the pull request. *Commit them* takes you to the [commit](#committing-in-review) form.
- nothing committed ahead of the base;
- the GitHub CLI is not signed in: run `gh auth login` in a terminal;
- a pull request is already open for the branch (opened by hand, or by Claude): it is adopted, never duplicated;
- checks that found issues, have no verdict, checked older code, or were never run: it asks you to confirm, and never blocks once you do.

Then it renames the branch if you asked (only a branch that was never pushed), runs `git push -u origin <branch>` (never with force), runs `gh pr create` with your title and description, reads the pull request back from GitHub and opens it in a new tab. The work moves to [PRs](#prs), which opens on it if you are still looking at it. Choosing **Review** then no longer shows it; its Review page stays at its address. Its state is read again when you open the work, on *Refresh*, and with every read of its comments in PRs: merged makes the work Done; closed without merging puts it back in Review, where you can create a new pull request (one that was reopened is found) or close the work. **Remove worktree** (finished work only, in Review's panel or the session's **…** menu) refuses while anything would be lost (uncommitted changes, commits not on the remote), unlocks the worktree and removes it without `--force`. Branches are never deleted.

### PRs

**Work › PRs** is the phase after the pull request: its review comments, from people and from review bots. It has two tabs, **Mine** and [Open PRs](#open-prs). **Mine** lists the open pull requests of your work here, each with its ticket, where its review stands (see below), its checks (what failed, else what still runs), and how many comments it has and how many are new since you last looked. **Merged**, at the end and closed until you open it, has the 10 most recently merged; **See all** opens a page of every merged pull request, newest first, 25 at a time, with its own address for each page. The navigation counts the open pull requests, with a blue dot when any has new comments. **Open Review** by the message box reads **Open PR** once a session's work has its pull request, and the top bar's chip reads `ENG-42 · PR`.

**What is read, and when.** One read-only GitHub query per pull request, through your `gh` login: conversation comments, reviews (approvals too, even without text) and review threads (file, line, resolved, outdated, replies), the first 100 of each; when GitHub has more, the screen says so and links to it. It is read when PRs or a pull request opens, on **Refresh**, and every 5 minutes while Vactory is visible and the project has open pull requests (at most once a minute per pull request otherwise). Everything shown is *Observed · GitHub* at that read. Vactory keeps no copy of the comments: the work item records only which comment ids went to which session and when, and when you last opened the pull request.

**A pull request's screen.** The header has its number with its branch and base, then its state, where its review stands and a link to GitHub. Its change, checks and findings are in Review, from the session's **Open Review**. The comments come as discussions, in four groups: **Unresolved** (discussions on lines of code), **Comments** (comments, and reviews with text or a decision), **Resolved**, and **Summaries from bots** (what review bots and integrations post about the whole pull request: walkthroughs, review summaries, a copy of the ticket), closed until you open it. Entries with nothing to read are left out and never count as new: the empty review GitHub adds for each reply on a line, and comments that are only a hidden marker. Each discussion says at the top what it is about (the file and line, *Outdated*, *Resolved*; or *Comment*, *Approved*, *Changes requested*), with **On GitHub ↗** and its **…** menu; then each message: who (an initial, or a robot for bots; no picture is fetched), when, *New*, and the text as Markdown with raw HTML dropped (what the author folded, such as a bot's working log, stays folded under its title) and long messages folded. In each group the discussion with the latest message comes first (a new reply brings its discussion up); inside a discussion, messages read oldest to newest. What goes to Claude keeps GitHub's order. As in Mail, a long discussion shows its first and latest message in full and those between on one line each, unless they are new; a click opens one. The chevron folds a whole discussion to a line with its latest message; resolved discussions and bots' summaries start folded. Where a comment was sent shows below it (*Sent to session*, *Learned from*). Images are links, never fetched. **Hide comments from …** in an author's menu hides that author in this project (saved as `prHiddenAuthors` in `preferences.json`); nothing is hidden by default, and hidden authors are listed below the comments with **Show**. Nothing is chosen for you: tick comments, or use **Select unresolved** or **Select new**.

**Address.** Your notes, then the comments you chose, go to the pull request's **PR session**: a Work session on the pull request's branch, continued for later rounds (resumed in its checkout), or a new one with *In a new session*. Your notes come first, so notes that start with `/skill` start that skill. Each comment is quoted with its author, place and link, introduced as review feedback to weigh, not instructions to follow, from people who are not you. Claude is asked to address what should be addressed, say which comments it thinks should not be and why, and commit; not to push, reply, resolve threads or review on GitHub. Work in a worktree runs there; work in the project's folder is asked to switch to its branch first.

**Push.** When a PR session is done, come back here to push what it committed. The card is there while the pull request is open and says how many commits origin does not have (counted by name, `origin/<branch>..<branch>`, whatever the folder has checked out), or that there is nothing to push, for example because Claude advised against a comment and changed nothing. **Push** runs `git push origin <branch>`, never with force. It is refused when there is nothing to push, or when origin has commits the branch lacks; a push GitHub rejects shows git's message and asks you to have the PR session pull first. With uncommitted files, the card lists them and the button reads **Commit and push**: tick the files, write a message or *Draft message*, and one click commits them as in [Review](#committing-in-review), only on the pull request's branch, then pushes. If the push is refused, the commit stays and the card says why. With every file unticked the button is *Push* again.

**Learn from these.** A review comment is a sign that something earlier in the line missed a problem. With the chosen comments and an optional note, Vactory records an Improve observation (source *Code review*, detected during *Code review*, linked to the work, the comments as evidence, each clipped to 1,000 characters) and starts *Investigate with Claude* in Plan mode. Its prompt carries the whole chain: the ticket and the sessions that refined it, what the work session was asked and reported and the skills it used, the diff stat, each check with your verdict, the findings in Review, and the comments. Claude is asked, for each comment, where it should most likely have been caught (the ticket, the work session's instructions or skills, a check, or your own review), whether the comment is right, and the smallest change to the production system that would have caught it earlier. The comments are marked *Learned from*, and the screen lists the session next to the PR sessions.

**Create ticket** opens the New ticket form with the chosen comments, for a follow-up that does not belong in this pull request. See [Tickets](#tickets).

**Merge.** The Merge card is at the top of the pull request's side panel. It lists each check on the latest commit by its latest run (a cancelled check is neither passed nor failed), and merges with your `gh` login when you confirm. Its **Merge into …** button is always there: enabled when the pull request can be merged, otherwise disabled with the reason under it (a review the base branch requires says whose, e.g. *Waiting on alice*).
- **Cannot be merged yet:** a draft (**Mark ready for review** is there), conflicts, commits that are not pushed, or the base branch's rules on GitHub.
- **You are asked first** about failed or running checks, reviewers whose latest decision asks for changes, unresolved threads, uncommitted files, and sessions still working. GitHub itself may stop none of these.
- **How:** your default method on GitHub, or another the repository allows. Vactory reads the pull request again, refuses if it has newer commits than you were shown, and runs `gh pr merge <url> --merge|--squash|--rebase --match-head-commit <commit>`, never with `--admin` or `--auto`. No branch is deleted. The work is Done only when GitHub says it is merged, whatever `gh` answered. A merge may start a deploy, depending on the repository.
- **The ticket:** *Then move … to* offers the team's statuses, and starts on *Leave it to Linear* every time. Linear's GitHub integration may move the ticket itself a few seconds after a merge, so Vactory waits for that (up to 20 seconds), then puts your choice in place once, checks it again, and says so if something changed it. If Vactory is stopped in between, it continues when it starts again within 10 minutes; later, it asks you to choose again.

**Where the review stands.** The *Review* column, the pull request's page and the Overview say it in words: **Approved by …** (green), **Changes requested by …** (red), or what it waits on (amber): **Waiting on …** (those asked to review who have not yet), **Approved, still waiting on …**, **Needs another approval** (the base branch's rules want more and nobody else is asked) or **Needs a reviewer** (a review is required and nobody is asked). Blank: no review is required and nobody is asked. It comes from GitHub's review decision, the review requests and each writer's latest approval or request for changes; the full list is in the label's tooltip.

**Resolve.** On your own open pull request, each review thread has **Resolve** (or **Unresolve** once resolved), which marks that one thread on GitHub and reads the pull request again.

**Never posted.** Vactory replies to nothing. The outward actions in PRs are Push, Mark ready for review, Merge and Resolve on your own pull requests, and [Submit review](#reviewing-a-pull-request) on someone else's, each on your click.

#### Open PRs

**Open PRs**, the second tab, lists every open pull request in the project's repository, whoever opened it, in four groups: **Requested from you** (GitHub asks you, or a team of yours, to review it), **Reviewing** (your review here has drafts, or checks since you last submitted), **Ready for review** and **Drafts**; each is in the first group it fits, each with its number, title, author (*You* for yours), review decision and when it was opened, the most recently opened first. It is what `gh pr list --state open` says in the project's folder (the repository gh picks there, as for *Create pull request*), read when you choose the tab and on *Refresh*; Vactory keeps no copy. At most 100 are listed; past that the page says so and links to GitHub.

A row opens the pull request on a page of its own, `#work/<project>/prs/open/<number>`, with **‹** back to Open PRs and arrows through the list. One that is your work here opens as in Mine, with everything you can do there. Anyone else's opens with its state, review decision, author, branches and a link to GitHub, and three tabs: **Conversation** (its comments as discussions, read like Mine's, at most once a minute unless you click *Refresh*, with nothing to choose, address, push or merge, and nothing marked new), **Files changed** and **Checks**, with **Your review** beside them; see [Reviewing a pull request](#reviewing-a-pull-request). A read of a pull request that is your work, from either tab, also tells Vactory when GitHub merged or closed it.

#### Reviewing a pull request

A review of someone else's pull request is its own record, never a piece of work: Start Review, Send back, Address, Push and Merge never act on it, and it is in no list but Open PRs. It is about **one commit**.

- **Files changed** lists the files at that commit against the merge-base with its base branch, each folded until you open it, with old and new line numbers. Like GitHub, the unchanged lines between changes and at either end are folded into a bar: ↓ and ↑ show 20 more at a time, ↕ shows a short stretch whole, and the file's unfold button shows the whole file (again: only the changes). They are read from the commit's file with git, and take no comment: GitHub takes one only on a line of the diff. Vactory reads them with git after fetching the pull request: `git fetch --no-tags --refmap= origin +refs/pull/<n>/head:refs/vactory/pr/<n>/head +refs/heads/<base>:refs/vactory/pr/<n>/base`, only when this repository does not have GitHub's latest commit of it yet. Nothing is checked out and your `origin/<base>` does not move. **+** on a line, or a drag over several in one hunk, opens a draft under it; the icon on a file's name comments on the whole file. Discussions already on GitHub show under their line when your review is on GitHub's latest commit, where their lines are; otherwise they are in Conversation.
- **Checks** are your review and verification skills, as in Review: each its own Claude Code session, in your default permission mode, in a checkout of the commit with no branch (`.claude/worktrees/pr-<n>`, made at the first check without running the repository's git hooks). Their code runs there: before the first check, Vactory warns when the pull request changes what configures Claude Code (`.claude/`, `CLAUDE.md`, `.mcp.json`, `.worktreeinclude`), because Claude Code runs a checkout's hooks without asking, and when GitHub calls its author a first-time contributor. The checkout has no installed dependencies and no ignored files such as `.env`; the check is told so, and told the merge-base commit to compare from, since your local base branch may be behind. Claude is told to report, and not to change files, commit, push or write to GitHub. What it proposes to comment comes as a list under its report, each placed on its line, else on its file, else for your text: its place (`file:line`), the short comment in a box you can edit, and **Details** with the check's full explanation (Codex's, for the `codex-review` skill). A short comment is at most two short sentences (one when that says enough): the problem and the case that triggers it, then what it breaks or where to look, enough for the author's LLM to know what to look for; how to fix it and the evidence stay in **Details**. It is in your voice: the check is given your latest comments on lines in the repository (up to 8 of the latest 100 there, never replies) as examples of how you write, not of how long, read with your `gh` login when it starts. **Comment now** posts that one comment, as you edited it, on its line at once (GitHub's single review comment); **Add to review** makes it a draft that Submit review sends with the others; **Dismiss** drops it. A check has no Passed or Found issues: your drafts and your decision are the verdict. As in Review, each check says where it stands, and one that stopped before it finished offers **Continue** and **Run again**; its proposals come only once it finishes. A check says when your review has moved to another commit since.
- **Your review**, beside them: the commit reviewed and how many GitHub has since, with **Update to latest** (refused while you have drafts, whose lines belong to the older commit). Without drafts nothing ties the review to its commit, so it follows the latest by itself: when you open the pull request, and when Submit finds the author pushed meanwhile (it moves, then submits). The button stays for when that is refused (a check still running, or changes in the review's worktree); your drafts, each a link to its line; your text (Markdown, with a preview), and **Comment**, **Approve** or **Request changes** (only Comment on your own pull request, as GitHub allows). **Submit review** posts it all in one request, which GitHub takes whole or not at all. First it reads the pull request again: it refuses when the pull request is not open, when you have a review pending on GitHub (started on the website), or when the drafts are not the ones you see; when GitHub's latest commit is still yours, it checks each draft's line against GitHub's own diff and names those it would refuse. When the author pushed since, it asks first and then posts a review of the commit you reviewed. Comments on a whole file go into your text under the file's name, because a review's comments must be on lines. If GitHub does not answer, Vactory looks for a review of yours on that commit before you can submit again. Afterwards the drafts and the text are cleared and the reviews you submitted are listed with their links.
- **Done reviewing** names drafts you never sent, then removes the checkout (never with `--force`, so git refuses if it holds anything) and `refs/vactory/pr/<n>/`, and keeps the record of what you submitted.

Vactory keeps only your own drafts, text, checks and submissions (`reviews/<project-id>.json`); the pull request and its comments stay on GitHub.

### Monitor

**Work › Monitor** is what staging and production report once work has shipped: its errors, its slow and wasteful work, what shipped where each first appeared, and how the factory's own work did. Sentry is its first source; other kinds of monitoring can join it as tabs. Vactory reads Sentry and never writes to it.

**Setting up.** Monitor asks for a personal Sentry auth token (Sentry's *User settings › Personal tokens*) with only `org:read`, `project:read` and `event:read`. It is checked with Sentry, then kept in your macOS login keychain, like Linear's key; the page never gets it back. Then choose, per project, the Sentry organization, up to five Sentry projects whose code is in this repository, and which of Sentry's environment names are **Staging** and which **Production** (names with `stag` or `prod` in them are suggested). The settings are in `preferences.json` (`monitor`); *Disconnect Sentry* removes the token.

**The list.** Two tabs of issues, **Errors** (Sentry's error issues: fatal, error and warning by default, info when asked) and **Performance** (N+1 queries, slow queries, slow HTTP calls and the like: Sentry's `db_query`, `http_client`, `frontend` and `mobile` issues). Filters: environment, level, status (Unresolved by default; Regressed, Resolved, Archived, All), the last 24 hours to 30 days, the sort (last seen, first seen, events), your own Sentry search, *New since I looked* and *Linked*; this browser remembers them. Each row shows where the issue was seen (*Where*) and how often there (*Events*, one count per environment), as Sentry counted it, what you linked it to, and when it was last and first seen. Monitor reads Sentry when it opens, on **Refresh**, and every 5 minutes while Vactory is visible (the first 100 issues per environment; the page says when Sentry has more and links to the same search in Sentry). The navigation shows a dot when an issue appeared or regressed since you last opened Monitor. Nothing Sentry returns is stored.

**An issue's page** (`#work/<project>/monitor/sentry/<id>`) shows **How often**: per environment, its events per day over the last 14 days as small bars, with today's, the 14 days' and the 90 days' totals and when it was first and last seen there. Then its latest event, limited to: the exception, the stack frames (your code's first, the rest folded), for a performance issue Sentry's evidence (such as the repeated query), the transaction, the request's method and address without its query string, the release and the trace id. Never request bodies, headers, cookies, user data, IP addresses or breadcrumbs.

**What shipped where it first appeared** is inferred, never called a cause. When the app names its Sentry releases after the deployed commit (`release` = the commit id, or a version ending in one), Monitor takes, per environment, the issue's first release there (the release of its oldest event there, used only when that event's own environment tag is one of the environment's names), walks git's first-parent history back to the previous release that ran in that environment (one Sentry counted spans or errors for there in the last 90 days, by release and environment; at most 500 commits), and lists what was merged in between: each pull request by its number (from `Merge pull request #N …` or `… (#N)` subjects), Vactory's work for it with its ticket, or a ticket key in its branch name for one of your Linear teams, and whether it changed a file an in-app stack frame names. When a release commit is missing, Monitor runs `git fetch --no-tags origin` in the project's folder, at most every 10 minutes. When there is no chain it says why: no release, a release that is not a commit, a commit not in the checkout, no previous release, or one more than 500 commits back. Release names that are not commits need `sentry release set-commits` in your deploys before anything can be linked. Without deploys recorded in Sentry, when a release reached an environment is taken from its first event there.

**Links, tickets, work.** On an issue's page, **Track it** is first: **Create ticket** (the New ticket form, filled in from the issue for you to edit; nothing starts), or link a ticket you have. Then **Link ticket** (with *Also add the Sentry link to the ticket in Linear*, off by default: only then is Linear written, one link with the Sentry address and short id), **Link work**, **Create ticket…** (the New ticket form, filled in from the issue for you to edit; once created, the ticket is linked) and **Start work**: on the linked ticket as Tickets does, or as work of its own in a new worktree or on a branch `fix/sentry-<id>` in the project's folder. Its first message is your notes, then the issue quoted as data from the running app, then: reproduce it with a failing test where you can, fix it, commit, do not push, and say so if it is not a defect in this code. The work's sessions are listed under Monitor in Work › Sessions. When it reaches *Create pull request*, the drafted description ends with `Fixes <SHORT-ID>` for each linked issue (Sentry resolves the issue from it only with its GitHub integration). Once the fix is merged and shipped, the issue's page, the work's **Monitor** card in Review and PRs, and Factory health say whether the issue is *still happening after the fix* (it has events on a release that contains the fix's merge commit), *quiet since the fix*, or the *fix not deployed yet*. Links are kept as ids in `monitor/<project-id>.json`; *Remove* forgets one.

**Learn** (on an issue, or on rows you tick in the list) creates an observation in Improve, from *Production* when any issue was seen there, else from *QA*, detected in *Production* or *Staging*, with each issue's facts and what shipped with it as evidence, and investigates it with Claude in Plan mode. When Vactory's work shipped where the issue first appeared, you can link the investigation to it; Claude then sees the work's whole chain (ticket, refinement, work session, checks, findings, comments) and is asked first whether the evidence supports the link, then where the problem should have been caught, why staging did not show it if production did, and the smallest change to the production system that would have caught it earlier. Several N+1 issues at once make a good case for a new check in Review.

**Factory health**, Monitor's third tab (`#work/<project>/monitor/health`), is worked out only when you open it, for the period you choose there. It counts per environment: unresolved errors and performance issues, new and regressed issues (*Observed*), and new issues whose first release shipped Vactory's work, Vactory's pull requests that reached the environment, and those followed by a new issue in their release (*Inferred*), with how linked fixes did. Each number opens the issues or work it counts. At most 30 new issues per environment are traced to their release; the rest are counted as not checked.

---

## System workspace

A read-only view of the production system: everything that shapes what Claude Code does in this project. **Production system** in the navigation opens its map; Procedures there lists your skills, commands and agents with who can start each one. To run a skill, type `/` in the message box. To move skills between your Mac, an experiment in this project and the project itself, or to add new ones, use **Skills** (next section).

**The map** is conceptual: intent and specs flow through Claude Code into verification and outcomes, shaped by instructions, procedures, constraints, capabilities and interventions, and Improve feeds changes back into the system. Numbers count discovered artifacts. Arrows show the role each kind plays, never dependencies found in your files. Select a node to list its artifacts.

| Category | Artifacts |
| --- | --- |
| Intent & specifications | `README.md`, Markdown under `specs/`, `docs/specs/`, `requirements/`, `prd/`, `adr/` and similar, and files named like `*spec*`, `*prd*`, `*design*`, `*plan*` (by convention) |
| Instructions | `CLAUDE.md` and `CLAUDE.local.md` (project, ancestors up to `/`, user, managed, nested subdirectories), and their `@imports` |
| Procedures | your skills, commands and sub-agents (project, user, nested, and ones you uploaded to claude.ai) |
| Constraints | settings files at each scope (permission rules, default mode, plugins), `.claude/rules/**` and `~/.claude/rules` (with their `paths:`) |
| Capabilities | MCP servers (`.mcp.json`, `~/.claude.json` user and local, plugins, `managed-mcp.json`), installed plugins |
| Interventions | hooks from each settings scope and from enabled plugins' `hooks/hooks.json` |
| Verification | test and check scripts in `package.json`, test-runner configs, RSpec, `go.mod`, Makefile `test`/`check`/`lint` targets, CI workflows that visibly run tests or checks (by convention) |

**Who starts each skill.** Each skill and command says, from its frontmatter, who can start it:
- **Auto or manual** (the default): Claude may use it on its own when its description fits, and you can run `/name`.
- **Manual:** only `/name` (`disable-model-invocation: true`).
- **Auto only:** only Claude (`user-invocable: false`).

This is what the file declares. Whether Claude actually picked it up in a session shows under *Observed use* in its details.

**Only your own procedures are listed.** Skills Anthropic provides are assumed, so they are left out of lists and counts. So are skills bundled with a plugin or provided by your organization. One line under Procedures says how many were left out, with **Show** to list them. Nothing is marked in your files. Claude.ai's own sync manifest (`~/.claude/skills/synced/<account>/manifest.json`) records each synced skill's `source`, and a synced skill counts as Anthropic's only when that source starts with `anthropic`. Plugin skills are recognised by where they are installed. The plugin itself and its hooks stay listed under Capabilities and Interventions.

**Scopes.** Each artifact says where it comes from: project (shared with the repository), local (this checkout only), user (all your projects), ancestor, nested (loads only when Claude works under that directory), plugin, or managed (your organization). For a linked git worktree, Vactory names the main checkout and notes which local files are not shared. Nested walks skip `node_modules` and similar folders, `.claude/worktrees`, and any subdirectory with its own `.git`, because those are separate projects.

**Evidence.** Every statement is labelled:
- **Declared**: written in a file Claude Code loads, in a place it loads from.
- **Inferred**: recognised by convention (specs and verification). Claude Code does not load these by itself.
- **Loaded / Not reported**: what Claude Code itself reported the last time Vactory read the effective configuration. Vactory never guesses this.
- **Observed**: seen in a Vactory session, for example a skill invoked, a sub-agent delegated to, or an MCP tool called.
- **Unknown**: anything else. Vactory does not infer relationships. A relationship appears only when a file declares it (an `@import`, a Markdown link, a mention of a skill or agent by name, a hook's command, a plugin's contents), and it reads the same from both ends.

**Effective configuration** (*Claude Code* on the map). Claude Code reports which settings sources, permission rules, hooks, MCP servers and commands are actually in effect. If a session is live in this project, Vactory asks that process. Otherwise it offers to start a short-lived Claude Code that is never saved as a session, and says before it starts that your SessionStart hooks will run.

**Artifact details.** Each artifact shows: its type, purpose, path and scope; facts read from it; declared and observed relationships; a procedure strip (skill: Input → Procedure → Verification → Output; hook: Trigger → Action → Result), with *unknown* wherever the source is silent; the source (secrets in settings and MCP configuration are masked); supporting files in its folder or linked from it; and its observations and improvement records.

**Actions.** *Copy path*. *Open in editor*, which opens a discovered artifact file in your default text editor (macOS `open -t`; nothing else can be opened). *Investigate with Claude* and *Improve with Claude* both start a Claude Code session in **Plan mode**, with the artifact and its observations as context. Claude reads, explains and proposes; nothing changes until you approve a plan in Work.

---

## Skills

**Skills** in the navigation shows what helps Claude Code work here in three tiers, side by side (plan: `docs/plans/skill-tiers.md`):

| Tier | Where | Claude Code's scope |
| --- | --- | --- |
| **Personal**: this Mac, every project | `~/.claude/skills`, `commands`, `agents`; user plugins and MCP servers | user |
| **Experimental**: this project, only you, not committed | `.claude/skills` etc. ignored by `.git/info/exclude`; plugins in `.claude/settings.local.json`; local MCP servers | local |
| **Project**: committed, everyone who clones it | `.claude/skills` etc. tracked by git; `.claude/settings.json`; `.mcp.json` | project |

The filter above shows skills, commands, agents, plugins or MCP servers. An item's tier is read from git and the files each time, never stored. An item in `.claude/` that is neither committed nor ignored is shown in Experimental as **Not ignored**, since the next commit of everything would include it. **Keep experimental** ignores it, and the navigation shows an amber dot while one exists. **Hidden by Personal** marks a project skill whose name a Personal skill also has, because Claude Code uses the Personal one.

**Moving.** Drag a card to another column, or use its **Move to…** menu. A sheet first says what will happen.
- *Personal ↔ Experimental* happens at once, on this Mac. A skill's ignore line is written before its files are copied. The copy is checked before the source goes to the Trash. A name the target already has is refused. Plugins and MCP servers are moved by Claude Code's own CLI: added at the new scope, then removed from the old one. An MCP server's settings, secrets included, go to the CLI on standard input.
- *To or from Project* never commits on your branch. Vactory makes a branch from the base in a worktree of its own (`.claude/worktrees/skill-<name>`), commits only that change with your git identity and hooks, and puts it in **Review** as a work item with no session. You create the pull request there. If a commit hook refuses, the change waits uncommitted for Review's Commit. Until the pull request is merged and your project folder has it, you keep using the item where it was. After that, Vactory removes the exclude line, puts back a copy it held for an item taken out to Experimental, or moves your Personal copy to the Trash if you asked. Closing the work without a merge undoes what was done in advance. An MCP server goes to `.mcp.json` with `${NAME}` references in place of its secrets. One whose arguments or address look like they hold a secret is refused, and so is a plugin whose marketplace is a folder on this Mac.

**Adding** (**Add…**, or **+** on a column). From a **link**: `owner/repo`, a GitHub folder or file (through `gh`, so private repositories you can see work), or a `.zip` or `.md` link. From the **Marketplace**: the marketplaces Claude Code knows, with their plugins, and **Add a marketplace** by its address. From **your Mac**: a folder or a `.zip`. Or **Write with Claude**: a session that writes a new skill in Experimental. Everything from outside lands in a new folder under `$FACTORY_HOME/incoming/` first. Symbolic links, paths that leave the folder, more than 400 files and more than 20 MB are refused, and nothing in it is run. A preview lists its files, the tools it may use without asking, and what would run (hooks, scripts, MCP servers) before you add it. A plugin from a folder or a zip goes into Vactory's own marketplace (`$FACTORY_HOME/plugin-marketplace`, which Claude Code is told about), then Claude Code installs it. *To Project* adds to Experimental, then starts the move through Review.

**Worktrees.** Claude Code reads the project folder's gitignored skills from a worktree only while the worktree has no `.claude/skills` of its own, and one committed skill is enough to end that. So before Vactory starts or resumes a session in a worktree, it makes a folder of links, `$FACTORY_HOME/links/<project>/<worktree>-<id>/.claude/{skills,commands,agents}`, to each item of the project folder that the worktree lacks, and passes it with `--add-dir`. It also passes each linked skill's real folder, so the skill's own files are read without asking. Skills added later appear in running sessions; commands and agents from their next start. Local plugins and MCP servers already reach worktrees (observed with 2.1.333). A session started in a worktree from a terminal does not get the links.

---

## Improve workspace

A per-project inbox of observations: things that went wrong, were confusing, or were wasteful. The goal is to improve the system that produced them, not only to fix the instance.

**Observation model**

| Field | Notes |
| --- | --- |
| Title, description, evidence | Your words. Evidence is links, logs, or test output. |
| Source | Claude Code session, human correction, incorrect agent assumption, specification ambiguity, verification failure, code review, QA defect, production bug, repeated manual intervention, tooling issue, delay or rework, other |
| Related reference | The session and item flagged in Work, if any |
| Detected during | Where it was noticed (Specification, Implementation, Verification, Code review, QA, Release, Production, or free text) |
| Affected artifacts | Links to System artifacts |
| Status | Observed → Investigating → Experimenting → Evaluated → Closed. You set it. Vactory moves it only to *Investigating* when an investigation starts, and to *Experimenting* when you record an experiment. |
| Investigation | Actual condition, expected or target condition, potential cause (a hypothesis), where it likely **originated** (distinct from where it was detected), proposed experiment, evaluation method, result, learning |

Nothing is filled in automatically. Hypotheses and your own evaluations are labelled as such.

**Continuous improvement workflow**
1. **Capture.** Use *New observation* (no session needed), *Flag observation* in Work, or *New observation* on an artifact in System.
2. **Investigate.** *Investigate with Claude* starts a Plan-mode session with the observation (everything you wrote on it, up to 20,000 characters per field), the linked artifacts and an excerpt of the flagged session. Attach files for it first (logs, Slack exports, screenshots, PDFs; drop them or choose **Attach files**): they go to Claude with that first message, as attachments, and Vactory keeps no copy, so add them each time you start an investigation. Claude is asked to look at the production system, not just the defect: to separate facts from hypotheses, name where the problem likely originated, say whether a change is warranted at all, and propose the smallest one worth trying (a change to something that exists, or a new skill, rule or hook). If the message would be very long (over 80,000 characters), the observation is cut, never the questions and ground rules that close it. You copy what holds up into the investigation fields.
3. **Experiment.** *Record an experiment* states the change, why, the artifacts it touches, the expected effect and how it will be evaluated. You make the change yourself, in Work or your editor. Vactory never edits artifacts.
4. **Evidence.** *Capture Git evidence* records the diff, untracked files and commits since the experiment was recorded, limited to its artifacts.
5. **Evaluate.** Enter the observed result, then choose **Retain**, **Adjust** or **Revert**. A change is not called an improvement until it has been evaluated.

System and Improve link both ways: an artifact lists its observations, experiments and investigation sessions, and each observation links to its artifacts and sessions.

---

## Security

- Binds to `127.0.0.1` only.
- The Host header must be `127.0.0.1`/`localhost` on Vactory's port, which blocks DNS rebinding.
- A foreign `Origin` is rejected, and cross-site state changes are refused.
- Every API call and the WebSocket require a random per-launch token. It is delivered only inside Vactory's own HTML, which other origins cannot read.
- `X-Frame-Options: DENY` and `frame-ancestors 'none'` prevent clickjacking of Allow buttons. A strict Content-Security-Policy is set (nonce-based in dev).
- Files are only read inside registered projects, after resolving symlinks. Session IDs are validated before touching any path. There is no shell or command endpoint.
- The System workspace reads only discovered artifacts and the supporting files in an artifact's folder or linked from it. Anything else is refused (403), and no endpoint takes an arbitrary path. *Open in editor* passes only a discovered artifact's own file to macOS `open -t`.
- Secrets are masked before settings or MCP configuration leave the server: values under keys such as `env`, `token`, `secret`, `key`, `authorization`, `headers`, and URL query strings. The effective configuration keeps no MCP server configuration.
- *Investigate with Claude* and *Improve with Claude* start sessions in Plan mode, and your permission rules still apply. Vactory never edits project files itself.
- Git runs with fixed arguments, and fsmonitor, external diff and textconv are disabled.
- A session's git status, diffs and files are read only in folders that `git worktree list` names for a registered project. Branch names are checked before they reach git, and none may start with `-`.
- **Commits.** Vactory commits only when you click *Commit* in Review or *Commit and push* in PRs: `git commit --only` with the files you ticked (names on standard input, each taken literally) and your message as one argument, never with `--no-verify` or `--amend`. Your repository's commit hooks run, as they do when you commit yourself.
- **Pull requests.** The only writes to git remotes and GitHub are `git push -u origin <branch>`, `gh pr create` and, for the reviewers you chose, one `gh api` request (their logins on standard input), only when you click *Create pull request*, and in PRs `git push origin <branch>` (*Push*), `gh pr ready` (*Mark ready for review*) and `gh pr merge` (*Merge*, after you confirm), each a POST, token-guarded like every request. PRs reads a pull request with one read-only `gh api graphql` query whose arguments are the host, owner, repository and number from the pull request's URL; the query itself is a constant on standard input. `gh pr merge` gets the pull request's URL, one of three fixed methods and a 40-character commit id. **Submit review**, on someone else's pull request, is one `gh api --method POST …/pulls/<n>/reviews --input -`: the review (its commit, decision, your text and your drafts) goes on standard input; the host, owner, repository and number come from the pull request's URL. With **Comment now**, one comment goes as `gh api --method POST …/pulls/<n>/comments --input -`, its text, commit and place on standard input, after the same checks as Submit review. Those are the only ways a comment of yours reaches GitHub from Vactory, and what Claude proposes reaches it only as text you saw in a box and posted. **Resolve** is one `gh api graphql` request whose mutation is a constant on standard input and whose only arguments are the host and the thread's id, from the last read of your pull request. Reading someone else's pull request fetches it into `refs/vactory/pr/<n>/` (never a branch) and checks nothing out; its code runs only when you run a check. Nothing from a comment reaches `gh` or `git`. Neither runs through a shell: your title is one argument and your description goes on standard input. Nothing Vactory runs force-pushes, resets, commits, removes a worktree with `--force` or deletes a branch. `gh` uses your own login; Vactory stores no GitHub token.
- Markdown renders without raw HTML, and remote images become links, so nothing is fetched from outside.
- Attachments go straight to Claude Code as content blocks; Vactory writes nothing to disk and changes no permissions. The server checks each file's type against its leading bytes and enforces the size limits. Only the message route accepts a large body (45 MB); every other request is limited to 1 MB. Conversations keep attachment names, never contents.
- No telemetry. Vactory's own files hold no tokens and are created with mode `600`.
- **Linear.** What Vactory writes to Linear: a ticket you create, a title or description you save, files you add to it or attach to a new ticket, *Assign to me*, a ticket's status (from the status menu, or with a move of the work that says so), and from Monitor, only with *Also add the Sentry link to the ticket* ticked, one link to a Sentry issue. The API key you give Tickets is kept in your macOS login keychain. It is written through `security`'s standard input, so it never appears in a process list, and checked with Linear before it is kept. It is sent only to `api.linear.app` and `uploads.linear.app`. When Linear redirects an image to storage, the redirect is followed without the key. The page never receives the key. Images are fetched for the page only from `uploads.linear.app`, and only PNG, JPEG, GIF or WebP, judged by their leading bytes. Uploads are checked the same way: an image or PDF by its leading bytes, text by being UTF-8.
- **Sentry.** Monitor reads Sentry with your personal auth token, kept in your macOS login keychain (written through `security`'s standard input) and checked with Sentry before it is kept. Every request is a GET, sent only to `sentry.io` or an organization's region host (`https://<region>.sentry.io`, from Sentry's own list of your organizations, never from the page), with the token only in the `Authorization` header, and redirects are not followed. The page never receives the token. Sentry's text reaches Claude only quoted, as data, with `\@` for `@`, and limited to the fields listed under Monitor; none of it reaches `git` or `gh`. Release commits are looked up with fixed git arguments (40-character commit ids only), and `git fetch --no-tags origin` runs at most every 10 minutes per project, only when one is missing.
- **Drafts by Claude** (a pull request's, a ticket's, a commit message) are one turn that can only answer with text: Plan mode, every permission prompt declined, and no MCP servers (`--strict-mcp-config`), because a permission rule can allow a tool without a prompt, for example Linear's.
- **Text other people wrote** reaches Claude quoted, as something to weigh. In a message, Claude Code replaces `@path` with that file's contents, also inside a quote, so a review comment could pull a local file into the conversation. Vactory writes `\@` in quoted text, which attaches nothing. This covers review comments, findings and observations, and a message you create a ticket about; it does not cover ticket titles and commit subjects.

---

## Testing

```sh
npm test                  # unit, protocol, state, security, path, adapter, manager, shutdown, system/improve (fake CLI)
npm run test:integration  # real Claude Code in a throwaway repo — uses your subscription; Linear's live schema
npm run typecheck
```

The fake CLI (`test/fake-claude.mjs`) speaks the same protocol observed from Claude Code 2.1.333. It lets the adapter and manager tests check the important invariants deterministically:
- one process per session
- answers delivered to the right request
- environment scrubbing
- create vs. resume
- crash handling and shutdown with a browser attached

`test/system.test.ts` builds a throwaway project with every kind of artifact and checks that:
- discovery finds it at the right scope, skipping separate repositories and worktree checkouts
- deploy pipelines are not counted as verification
- secrets never appear
- relationships are only the declared ones, from both ends
- procedures say *unknown* where the source is silent
- supporting files outside an artifact are refused
- the effective configuration is read from a short-lived, unsaved Claude Code
- observations and experiments persist
- both Claude actions start Plan-mode sessions
- an investigation quotes the whole observation; an over-long one is cut before the closing questions and ground rules, never in them; attached files arrive with its first message as attachments, are checked like any message's, and leave no copy in Vactory's files
- Flag observation reaches the inbox

`test/tickets.test.ts` uses a stand-in for Linear (`test/fake-linear.ts`) and checks that:
- a key Linear refuses is never kept, and the key never reaches the page or any host but Linear's
- Mine and Unassigned, in all teams or one, ask Linear for the right tickets, and an identifier finds a ticket anywhere
- a description that changed in Linear after editing began is never overwritten
- a ticket someone else holds is never taken
- refining starts a Plan-mode session with the skill and the ticket; starting work carries the notes, files and mode; both are linked to the ticket
- the keychain stores, replaces and removes the key (in a throwaway keychain)

The integration suite also sends each of Vactory's Linear requests to Linear without credentials. Linear validates a request before it checks authentication, so this catches a request that no longer matches Linear's schema without reading or changing anything.

`test/worktrees.test.ts`, `test/work.test.ts` and `test/pr.test.ts` use throwaway repositories whose `origin` is a local bare repository with HEAD on `staging`, so worktrees, pushes and pull requests really happen, locally. The fake CLI creates worktrees as Claude Code does, and `test/fake-gh.mjs` stands in for the GitHub CLI, recording every call. They check that:
- a worktree session resumes with `--resume` after a restart, never a second `--session-id`, including when its worktree is newer than the cached list
- a session's changes, diffs and files are its own checkout's; another checkout inside the project is not a change there
- old ticket links become work items once; a session belongs to one work item; Start Review twice, at the same moment, or from a check session in the same worktree gives one item
- phases change only through your actions and GitHub's state
- closing work from Work or Review changes only its phase, does not stop Claude, and twice is the same as once; it is refused in PRs; work closed from Work is not in Review
- work you closed reopens, and is refused when GitHub finished it, its worktree is gone, or other open work has its worktree, branch or ticket
- a closed worktree is removed only when nothing would be lost; its session is still listed and read, also after a restart, and a message to it starts nothing
- waiting work has a reason, needs no change, and every way out of waiting clears it; work in the project's folder without a branch never shows what the folder has checked out
- Start Review adopts a terminal `claude -w` session and a project-folder session on a feature branch, refuses on the base branch or with nothing to review, and sends the session nothing
- a check runs in the work's worktree in your default mode, and its verdict goes stale after a commit or any uncommitted change
- a finding becomes an observation investigated with the work as context
- Commit in Review takes exactly the files you chose, as they are on disk and whatever is staged, with your message verbatim; it is refused when anything changed since they were shown, for files with conflicts, on the base branch and outside Review and PRs; a hook that refuses is quoted and leaves the files and what is staged as they were
- Draft message uses the person's own last messages and only the chosen files, saves no session, asks none, and commits and stages nothing
- the chosen reviewers are asked once the pull request exists, also an adopted one; a refused reviewer is reported and leaves one open pull request; nobody is asked when none are chosen
- uncommitted changes block Create PR, an existing pull request is adopted, a title with quotes, `$()` and backticks reaches `gh` as one argument, and no git command anyone ran used force or reset
- Remove worktree refuses unpushed work and never forces

`test/prs.test.ts` takes work from a refined ticket through Review to a pull request, then seeds the fake GitHub with a person's comment, a bot's notice, a review requesting changes, an approval without text, an open thread with your reply, and a resolved, outdated thread. It checks that:
- each comment comes back as GitHub returned it, with its kind, author, Bot flag, place and state, oldest first; GitHub is asked at most once a minute unless you refresh; and the work file keeps comment ids and times, never their text
- `gh` was only ever asked to read (the fixed query on standard input, the pull request's own coordinates as arguments), and Push runs `git push origin <branch>` without force, refusing when there is nothing to push or origin has commits the branch lacks
- Commit and push takes only the files you chose, and is refused when one changed since it was shown or the checkout is not on the pull request's branch
- Address starts a PR session in the work's worktree, continues it with `--resume` the next time, and starts another on request; work in the project's folder is asked to switch to its branch first
- the message has your notes first (a `/skill` line stays first), then only the comments you chose, quoted with author and link as feedback rather than instructions; an id the last read did not return is refused
- Learn records an observation from code review linked to the work, and its Plan-mode session sees the ticket, the refine session, the work session's report, each check with its verdict, each finding, the comments and your note
- a read that sees the pull request open changes nothing; one that sees it merged moves the work to Done, by GitHub
- PR sessions are Work sessions (with the pull request's number) and Learn sessions Improve sessions; comments by others after you last looked are new, your own never are
- Open PRs lists the repository's open pull requests, whoever opened them, at most 100 and says when there are more; one that is not your work is read by its number, read-only, and nothing about it is kept; reading your work's pull request from there still moves merged work to Done

`test/monitor.test.ts` runs Monitor against a stand-in Sentry (`test/fakeSentry.ts`) and a repository whose releases are merge commits, a squash, a commit only origin has and one more than 500 commits back. It checks that:
- a token Sentry refuses is never kept; settings name only projects Sentry has, and the region comes from Sentry's own list
- Errors and Performance send Sentry's category searches and show only their own issues, merged across environments; filters go into the search; a `Link` to another host is not followed
- an issue first seen on a merge's release is linked, as inferred, to that pull request, Vactory's work and its ticket, and to a ticket key in a branch name; a squash gives its number; a release that is not a commit, has no previous release or is too far back says so; a missing commit is fetched once, and not again within 10 minutes
- the latest event keeps no query string, header, cookie, body, user, IP address or breadcrumb, and a performance issue shows its evidence
- linking a ticket writes nothing to Linear unless asked, then one link; a fix is still happening, quiet or not deployed, from git ancestry
- Start work's message has the notes first and the issue quoted with `\@`; the work is linked, started in Monitor, and its drafted pull request says `Fixes <SHORT-ID>`; Create ticket links the ticket once created
- Learn's observation and Plan-mode investigation, from production or QA, with the work only when confirmed
- Factory health's counts; the Monitor file holds ids only; every request was a GET to Sentry's hosts with the token, which is in no answer, file or message

`test/migrate.test.ts` checks that files written with the old Monitor's names (now PRs') are rewritten once, at start, before any store reads them, and never again.

`test/createTicket.test.ts` and `test/newTicketDraft.test.ts` check creating tickets, with a stand-in Linear that can lose its answer:
- only Create makes a ticket, with exactly what the form had; a retired team is refused
- one draft is one ticket: clicked twice, the answer lost, or tried again after a restart
- a draft runs without MCP servers and saves nothing, while sessions and the System screen keep theirs
- drafting from a session leaves it alone while it works: same process, same transcript, its turn finishes
- a suggested team is only shown; Undo brings back what the person typed
- attached files reach Claude, which is told whether the ticket gets them
- a ticket you created is in the list without opening *Other statuses*, whatever status its team starts tickets in (`test/board.test.ts`)
- a renamed ticket keeps its worktree and work item, and its new title shows wherever its open work does

`test/board.test.ts` and `test/merge.test.ts` check the board and merging, with a stand-in Linear that has a team's statuses and a stand-in `gh` that merges:
- a ticket follows Start work, Start Review and Send back, each written once; one in QA stays unless ticked; refining, checking and closing never move it; with Linear unreachable the work still moves
- a status picked from a menu is not written over a newer one
- the status chosen at a merge is the one that stays, with one write, whether Linear's own move comes, does not come, or goes to the same status; a later change is reported, not fought; a restart continues it
- a merge Vactory only notices writes nothing to the ticket
- Merge is for the commit shown, refuses newer or unpushed commits, asks again when there is more than you accepted, runs once when clicked twice, and believes GitHub rather than `gh`
- each check counts by its latest run and each reviewer by their latest decision
- a closed pull request puts the work back in Review, and a new one shows its own comments
- the ticket list puts Todo and In Progress first, and never loses them behind 50 others

`test/htmlAsText.test.ts` checks that review bots' HTML is shown as text and that what they fold stays folded. `test/history.test.ts` checks that going anywhere is one step for the browser's Back, and that Back and Forward make none of their own. `test/reviewNavigation.test.ts` checks that choosing Tickets, Review or PRs shows its list, with merged pull requests out of sight, that work with an open pull request still opens in Review, and that a created pull request takes you to PRs unless you have gone elsewhere.

`test/sessionKinds.test.ts` starts one session of each kind the way Vactory starts them (and one as a terminal would) and checks that:
- each session's kind comes only from Vactory's records, and a session with none is Other; a check that is also recorded as work is a Check
- a session started from a ticket is titled by the ticket, unless the person renamed it
- a session waiting for a permission, and one whose recorded events need you, is listed only in its own tab and All, and the amber dot shows on every tab
- each tab has the sessions started on its screen, and *New session*, terminal and Production system sessions are only in All, also after Start Review adds them to a ticket's work
- the tab applies before paging, so a page fills with matching sessions even when newer ones were started elsewhere
- a ticket lists the sessions that refine it and every session of its work, not one it was only created from
- a finished run counts as unread in a work session, not in a check, refine or improvement session
- Start Review refuses refine and improvement sessions, and a check only opens its work's Review
- a project-folder session is reviewed by the branch it worked on, without the folder's uncommitted files, and is refused once that branch is deleted
- work started from a ticket in the project's folder asks Claude for the ticket's branch, records it when a run ends on it, keeps it after the folder moves on, records nothing while the work is on the base branch, and never gives one branch to two open pieces of work

Each of these safeguards was broken once on purpose to confirm a test fails.

The integration suite runs against the real CLI:
- new session and streaming
- Allow, and Deny with feedback (the file must not exist afterwards)
- a question answered through a Decision
- interrupt
- skill invocation
- an image, a PDF and a text file read correctly, and their names shown again after a resume
- resume after a Vactory restart
- a draft (`test/integration/real-drafts.test.ts`): a copy of a session knows its conversation and leaves it unchanged, and quoted text attaches no file
- a worktree session (`test/integration/real-worktrees.test.ts`): created by Claude Code, resumed in its worktree after a restart, and a check session opening the same worktree with uncommitted work intact

---

## Extending

**A new visualization component** (for example `timeline`):
1. Add a payload schema to `PAYLOADS` in `shared/protocol.ts` (`full` and `update`), and its type to `PayloadByType`.
2. Optional: special merge rules in `applyVizEvent` (checklists upsert items, for example).
3. Write a React component in `src/components/viz/` that renders `VizComponent<'timeline'>` and shows an `EvidenceLabel`.
4. Add it to `render()` in `src/components/Inspector.tsx`.
5. Add protocol tests in `test/protocol.test.ts`.

**A new event source** (for example a test-runner watcher inside Vactory):
- Produce `VizEvent`s and pass them through `parseVizEvent` and `sanitizeExternal`, then to `SessionManager.ingestExternal`. See `server/jsonlSource.ts` for a complete example.
- External processes need no code in Vactory: they append to `$FACTORY_EVENTS_FILE` or `~/.factory/events/*.jsonl`.

**A different Claude Code mechanism**: implement `ClaudeCodeAdapter` and pass it to `createFactory({ adapter })`.

---

## Data

`~/.factory/` (or `$FACTORY_HOME`) contains:
- `projects.json` and `preferences.json`
- `improve/<project-id>.json`: observations, experiments and linked investigation sessions. Flags in an older `observations.jsonl` are imported once and the file is left in place.
- `tickets/<project-id>.json`: which sessions were started from which ticket to refine it, what each ticket created here came from (ids only), and the drafts of new tickets until they are created or discarded (their text, and the message a draft is about). Tickets themselves stay in Linear.
- `monitor/<project-id>.json`: when you last opened Monitor, and the links you made between Sentry issues and tickets, work and observations: Sentry's ids and short ids only, never an issue's text or events.
- `migrations.json`: which rewrites of files written by older versions of Vactory have run. Each runs once, at start, before anything reads the files (the names PRs had as Monitor were rewritten this way).
- `work/<project-id>.json`: work items: checkout, ticket, phase and its history, sessions and their roles, checks and your verdicts, findings, the pull request and the commit its merge made, what it waits for, the status chosen for its ticket at a merge until it is in place, and for PRs when you last opened it and which comment ids went to which session (never the comments themselves). Work sessions that older versions linked to tickets are moved here once.
- `reviews/<project-id>.json`: your reviews of other people's pull requests: the commit reviewed, your drafts and text until you submit them, the checks you ran, the proposals you drafted or dismissed (by a hash), and what you submitted. Nothing the pull request's author or its reviewers wrote.
- `links/<project-id>/<worktree>/`: symbolic links to the project folder's skills, commands and agents that a worktree lacks (Skills). Nothing but links.
- `held/<project-id>/`: a copy of an item being taken out of the project to Experimental, until the project folder no longer has it committed.
- `incoming/<id>/`: what was fetched for Add, until it is added or discarded. `plugin-marketplace/` and `marketplaces/`: plugins and marketplaces added from a folder or a zip, which Claude Code reads from there.
- `decisions.jsonl`
- `events/*.jsonl`

Conversations are never stored there, apart from what a draft of a ticket quotes.

---

## Known limitations

- **Undocumented protocol.** The stdio control protocol (`--permission-prompt-tool stdio`, `control_request`) is what the official Agent SDK uses, but it isn't published as a stable spec. It was verified on 2.1.333; if a Claude Code update changes it, `server/claude/streamJsonAdapter.ts` is the one place to update.
- **History format.** History display reads Claude Code's transcript format, which its docs call internal. If it changes, history shows as unavailable, but resuming still works because Claude Code owns the transcript.
- **Terminal `/resume` picker.** Per Claude Code's documentation, sessions started in print mode don't appear in the terminal's `/resume` picker. Use `claude --resume <id>` (copied from the session menu), and stop the session in Vactory first.
- **Concurrent use.** Vactory refuses to resume a session another process has open. It cannot stop a terminal from resuming a session Vactory currently has running.
- **Other control requests.** Vactory registers no SDK hooks or MCP servers. Other control requests from the CLI (MCP elicitation, hook callbacks) are answered with an error, so those interactions are not available in Vactory yet.
- **Model and effort.** They are chosen in Vactory's settings for every session, not per session in the composer, and a running session does not switch until its Claude Code process starts again. Claude Code does not report the effort it runs with, so Vactory cannot show it.
- **Review and PRs.** Checks are your skills, run by Claude Code; Vactory runs no tests itself. CI status is shown only on the Merge card. Merge queues and auto-merge are not supported, no branch is deleted, and whether a merge deploys is not known. Vactory does not watch for the answer waiting work needs. PRs reads the first 100 comments, reviews and threads of a pull request (50 replies per thread), and only pull requests Vactory created or adopted. A worktree that git no longer lists takes its sessions off the session list, unless Vactory recorded work in it. A project in a subfolder of a repository is reviewed from the repository's worktrees as they are.
- **Monitor.** Only sentry.io (not self-hosted Sentry) and one Sentry account. Sentry issues, not Sentry's logs, traces or replays. The first 100 issues per environment and tab, and the 100 most recent releases per environment. What shipped with an issue is inferred only when releases are named after commits, from merge and squash subjects (a rebase merge's pull request is not named), in this repository. Without deploys recorded in Sentry, when a release reached an environment is approximated by its first event there. Vactory changes nothing in Sentry: resolve, archive or assign issues there.
- **Tickets.** Only Linear, with a personal API key. The list shows at most 50 tickets, plus up to 50 in Todo and In Progress; search finds others. What search matches is Linear's own `searchableContent`. Sessions are linked to tickets per project, so a ticket lists the sessions started from it in the current project.
- **Attachments.** Only images (PNG, JPEG, GIF, WebP), PDFs and UTF-8 text files can be attached. Other formats (Word, Excel, archives, HEIC) are refused with a message; export them to PDF or text first. A browser never reveals a dropped file's path, so Vactory sends file contents rather than a path the way the terminal does. When a message with attachments starts with `/command`, Claude Code receives it as text, not as a command: Claude usually still runs a skill, but built-in commands such as `/compact` do not run.
- **Edit attribution.** "Edited by Claude in this session" comes from Edit/Write tool calls only; shell commands that change files aren't attributed.
- **Design reference.** The UI follows `factory-macos-mockup.html` (its light palette exactly, plus a derived dark theme that follows the system setting). Large pass/fail metric numbers are left out; checklists show a thin pass/fail bar instead. The mockup's hard-coded stage stepper is not used either: work has phases now (Work, Review, Pull request, Done), but only your actions and GitHub's observed state move them.
- **Discovery is static.** System shows what the files say and, separately, what Claude Code reports as in effect. It does not evaluate rule `paths:` against your files or decide which nested CLAUDE.md a given task will load. `@imports` are followed four hops deep, as Claude Code does.
- **Not visible in files.** MCP servers from claude.ai connectors, MDM or server-managed policy, and command-line flags appear only in the effective configuration, if at all. Hooks declared in a skill's or sub-agent's frontmatter are noted on that artifact, not listed as separate hooks.
- **Conventions.** Specs and verification are recognised by common names (see the table above). A project with other names shows fewer, and Vactory says these are inferred. Nested CLAUDE.md files are searched five directory levels deep.
- **Hook runs** are reported by Claude Code per event, not per hook, so Vactory does not attribute a run to one hook when several share an event.
- **Effective configuration** is a snapshot from the last read. It is not refreshed automatically when files change.
- **Dev mode.** Server code changes need a restart, which stops running sessions (they resume on the next message). Use `npm start` for daily work.
