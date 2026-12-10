# Plan: Worktrees for work sessions, and the Review phase

Status: approved direction, not started. Written 2026-12-05 for a fresh session to implement.
Names: *Monitor* in this plan is the screen now called PRs (`docs/plans/prs-phase.md`). Monitor is now a different screen (`docs/plans/monitor.md`).
Read this whole file, `README.md` and `~/.claude/CLAUDE.md` before changing code.

## 1. Why: the big picture

Vactory is a visual management layer on top of the person's own Claude Code. Claude Code is the engine; Vactory shows what is happening, surfaces what needs the person, and never fabricates progress or verification (README: "Evidence, not claims").

The product is becoming a **production line for software**, with a loop that improves the line itself:

```
 Tickets ──▶ Work ──────────────▶ Review ─────────────────────▶ Pull request ──▶ Done
 (intake,    (Claude Code         (diff, checks by skills,       (on GitHub;      (merged or
  honing)     sessions, each       human review, PR title and      state read       closed)
              in its own git       description)                    from GitHub)
              worktree)              │  ▲
                                     │  └── Send back to Work (follow-up in the same worktree)
                                     ▼
                       Findings ──▶ Improve (observation ──▶ investigate ──▶ experiment)
                                     │
                                     └──▶ System (CLAUDE.md, skills, rules, hooks, verification) changes
```

- **Tickets** (built) is phase 1: hone the intent before work starts.
- **Work** is phase 2: sessions. After this plan, every work session runs in its own git worktree, so each piece of work in progress is isolated and has a branch.
- **Review** (this plan) is phase 3: the work is done, and it gets its final checks before a pull request. Run verification skills, review the diff, write the PR, create it. Defects found here are evidence about the production system, so they feed **Improve**, which changes **System**.

Principles that must hold (from the README and the person's CLAUDE.md):
- **Claude Code does the work.** Checks are the person's own skills, run in Claude Code sessions. Vactory does not run tests itself.
- **Phases are never fabricated.** A phase changes only by the person's action (Start Review, Send back to Work, Create PR) or by an observed fact (GitHub says the PR merged).
- **Evidence labels everywhere.** A check's result is *Reported by Claude*, the pass/fail verdict is *Your decision*, git facts are *Observed*.
- **Nothing Vactory does discards work.** No force push, no `git worktree remove --force`, no reset.
- **Smallest mechanism.** Reuse what exists: skill buttons from Tickets, `SessionManager.startWith`, Improve observations and *Investigate*, git helpers, the Inspector's diff view.

## 2. Decisions

The person decided (2026-12-05):

| Topic | Decision |
|---|---|
| Phase name | **Review**, not "Staging". The person's repos have a base branch named `staging`; always show branch names in code font. |
| How checks run | **Skills in sessions.** Each check (e.g. `/run-specs`, `/verify-app`, `/statechart`, `/interrogate`, `/blast-radius`, `/code-review`) is a button that starts its own Claude Code session in the work's worktree. Claude reports; the person marks the verdict. |
| Which sessions get a worktree | **All work sessions**: *Start work* (from a ticket) and *New session* create one by default, with an opt-out ("work in the main checkout"). Refine sessions (plan mode, no code changes) do not. |

Defaults chosen in this plan. The person may veto any of them before implementation starts:

| # | Default | Why |
|---|---|---|
| D1 | **Claude Code creates the worktree** (`--worktree <name>`), not Vactory (`git worktree add`). | The person's `.worktreeinclude`, `WorktreeCreate` hooks, and Claude Code's isolation enforcement apply only when Claude Code creates it (docs; see §3). Matches README: "Nothing is overridden". |
| D2 | Branch starts as Claude Code names it (`worktree-<name>`). At *Create PR*, it is renamed to the ticket's Linear `branchName` (e.g. `victor/cha-1367-be-add-a-name-search`), but only if the branch has no upstream yet. | The person already renames worktree branches this way. Linear links a PR to the ticket by the identifier in the branch name. |
| D3 | **Vactory never commits.** Uncommitted changes block *Create PR*; the block offers *Ask Claude to commit* (a follow-up message to the work session). **Changed 2026-12-08 at the person's request:** Vactory commits on the person's click in Review: exactly the files they ticked, as they were shown (HEAD and the tree's fingerprint must still match), on the work's own branch, with their hooks, never pushed (in Monitor, since later that day, *Commit and push* does both on one click). A refused commit leaves the files and the index as they were. *Draft message* replaces *Ask Claude to commit*: one turn without a session, in the style of the person's own last messages. | README: Vactory never edits project files. The push and the PR are the only writes, and only on an explicit click. |
| D4 | Push and PR creation happen only on the *Create PR* click: `git push -u origin <branch>` (never `--force`), then `gh pr create`. *Draft* is a checkbox, remembered per browser. | Outward-facing actions are the person's. |
| D5 | Base branch = the repository's `origin/HEAD` (Bach: `staging`), editable from the remote branches. | Never assume `main`. |
| D6 | Check sessions start in the person's default permission mode, not Plan mode. They are told not to modify tracked files, commit or push. | `run-specs` (RSpec in Docker) and `verify-app` must run commands; Plan mode would block them. |
| D7 | Create PR **warns but does not block** when a check is stale, failed, or never run. | The person is the gate; Vactory shows the facts. |
| D8 | **Start Review works for any session with something to review**, not only sessions Vactory started in a worktree. That includes a terminal `claude -w` session, and a main-checkout session on a branch other than the base. It creates the session's work item on the spot. | The person already has worktrees like `.claude/worktrees/cha-1365-…`, and older sessions in the main checkout. |
| D9 | Start Review does not stop Claude or send it anything, and does not start checks by itself. | Reviewing is a change of phase, not an action on the code. Checks stay one click each. |

## 3. Verified facts (Claude Code 2.1.333, run on this Mac, 2026-12-05)

Spike in a throwaway repo with a bare origin whose HEAD is `staging`, driven headlessly as Vactory does (`-p`, stream-json, parent session variables and `ANTHROPIC_API_KEY` removed):

1. `claude -p … --worktree spike1 --session-id <uuid>` works. It created `<repo>/.claude/worktrees/spike1` on a new branch `worktree-spike1` at `origin/HEAD` (`staging`), locked. The `system/init` event's `cwd` was the worktree path.
2. The transcript was written **only** under `~/.claude/projects/<encoded worktree path>/<uuid>.jsonl`, not under the main checkout's directory.
3. `--resume <uuid>` with cwd = the **main checkout** (no `--worktree`) re-entered the worktree (`init.cwd` = worktree path).
4. A new session with `--worktree spike1` (the same name), after a commit in the worktree and a branch rename, reused the worktree. The commit and the renamed branch survived.
5. `git branch -m worktree-spike1 victor/eng-1-spike`, run from the main checkout, renamed the branch checked out in the worktree.
6. `gh` 2.15.0 is installed and signed in (`gh auth status`). `gh pr create` supports `--base`, `--head`, `--title`, `--body-file -` (stdin) and `--draft`; `gh pr view` supports `--json`.

From the official docs (fetched 2026-12-05, not run):
- `.worktreeinclude` (gitignored files copied into new worktrees) and the `WorktreeCreate`/`WorktreeRemove` hooks apply only when Claude Code creates the worktree.
- Sessions started with `--worktree` cannot edit the main checkout (isolation enforcement).
- Headless (`-p`) worktrees are never cleaned up by Claude Code; remove them with `git worktree unlock` + `git worktree remove`.
- `--worktree <existing name>` "may reset to the base if several conditions hold". Fact 4 shows a worktree with a commit is not reset. **Verify** that a worktree with only uncommitted changes is not reset either (§10).

Facts about the person's repos (read-only checks):
- Bach-Bracket-V.-2: `origin/HEAD` → `staging`; worktrees in `.claude/worktrees/<ticket-slug>` (branches `worktree-…` or `victor/cha-…`) and sibling folders `../bach-wt-<ticket>`; no PR template; no `.worktreeinclude`; no worktree hooks.
- Its project skills include `run-specs`, `verify-app`, `statechart`, `interrogate`, `blast-radius` (checks) and `reflect`, `correct`, `maintain-verification-skill` (system improvement).

## 4. Invariants

One sentence each. Every one gets a test (§9). The step that enforces it is in brackets.

| # | Invariant |
|---|---|
| I1 | Whether Vactory creates or resumes a session is decided by the transcript **wherever Claude Code stored it** (main checkout or any worktree of the project); a resumed worktree session never gets `--session-id` again. [Step 1] |
| I2 | A session's changes, branch and diffs are shown for **the checkout that session works in** (its `init.cwd`), never the main checkout's when they differ. [Step 1] |
| I3 | A session belongs to **at most one** work item; a ticket's sessions are read from one place per purpose (refine: `tickets/`, work: `work/`). [Step 2] |
| I4 | A phase changes only by the person's action or an observed GitHub state. [Steps 3, 6] |
| I5 | A check's verdict applies to the code it checked: when the branch head or the working tree differs from what the check saw, the verdict shows as stale. [Step 4] |
| I6 | Nothing Vactory runs discards work: no force push, no forced worktree removal, no reset, no commit. [Step 6] |
| I7 | *Create PR* never creates a second PR for a branch: an existing PR for the branch is adopted. [Step 6] |
| I8 | Every git and gh call uses fixed arguments with `execFile` (no shell); text from the person (title, body) goes through stdin or one argv element. [Steps 3, 6] |
| I9 | There is one work item per checkout (worktree, or main checkout + branch). Start Review is idempotent: clicking it twice, or from two sessions in the same worktree, opens the same item. [Steps 2, 3] |

## 5. Data model

New: `shared/work.ts` (types), `server/work.ts` (`WorkStore`), stored in `FACTORY_HOME/work/<projectId>.json`. Write it the same way as `server/tickets.ts`: atomic rename, writes serialized per project, mode 600.

```ts
type Phase = 'work' | 'review' | 'pr' | 'done';

interface WorkItem {
  id: string;
  projectId: string;
  title: string;                       // ticket title, or the first session's title
  createdAt: string; updatedAt: string;
  ticket?: { id: string; identifier: string; title: string; url: string; branchName?: string };
  checkout:
    | { kind: 'worktree'; name: string; path: string; baseRef: string } // baseRef e.g. "origin/staging", recorded at creation
    | { kind: 'main' };                                                 // opt-out: the main checkout
  phase: Phase;
  history: { phase: Phase; at: string; by: 'you' | 'github'; note?: string }[];
  sessions: { sessionId: string; role: 'work' | 'follow-up' | 'check' | 'pr-draft' | 'improve'; skill?: string; checkId?: string; createdAt: string }[];
  checks: {
    id: string; skill: string; sessionId: string; startedAt: string;
    code: { head: string; tree: string };   // HEAD sha + hash of `git diff HEAD` and the untracked file list when it started
    verdict?: { result: 'passed' | 'issues'; at: string; note?: string };   // the person's
  }[];
  findings: {
    id: string; createdAt: string; text: string;
    source: 'check' | 'human-review'; checkId?: string;
    status: 'open' | 'addressed' | 'not-fixing';
    observationId?: string;                 // Improve observation created from it
  }[];
  pr?: {
    title: string; body: string; draftedByClaude?: boolean;
    base: string; branch: string; draft: boolean;
    url?: string; number?: number; state?: 'open' | 'merged' | 'closed'; readAt?: string;
  };
}
```

Relation to Tickets: `TicketSessionLink.purpose === 'work'` moves into work items. `tickets/<project>.json` keeps only `refine` links. Migrate once: each existing `work` link becomes a work item with `checkout: { kind: 'main' }` and phase `work`. `GET /projects/:id/tickets/sessions` keeps its shape by merging refine links with work items' sessions, so the ticket panel, the sidebar's *work started* label and the session bar's ticket chip keep working.

## 6. Implementation steps

Do them in order; each ends with tests passing and a short check in the 4318 dev instance (§9).

### Step 1. Work sessions in worktrees (server, then UI)

Files: `server/claude/adapter.ts`, `server/claude/streamJsonAdapter.ts`, `server/claude/transcripts.ts`, `server/sessions.ts`, `server/api.ts`, `server/git.ts`, `shared/api.ts`, `src/components/Inspector.tsx` (ChangesView), `src/components/SessionView.tsx` (useBranch), `src/components/Sidebar.tsx` (SessionRow), `test/fake-claude.mjs`.

1. `StartOptions.worktree?: string`. The adapter adds `--worktree <name>` only when creating (`resume === false`); resume never passes it (fact 3). Validate names as `^[a-z0-9][a-z0-9-]{0,62}$`.
2. `SessionManager.create(project, { worktree? })` stores it on the entry; `ensureProcess` passes it on create.
3. **Transcript lookup across worktrees (I1).** Add `projectCheckouts(projectPath)`: the main checkout plus every path from `git worktree list --porcelain` (covers `.claude/worktrees/*` and sibling folders like `../bach-wt-*`), cached for a few seconds. Add `findTranscript(projectPath, sessionId)`, searching each checkout's transcript dir. Replace `transcriptPath(project.path, …)` at `server/sessions.ts` (load, ensureProcess) and `server/api.ts` (session list).
4. **Session list across worktrees.** `listTranscripts` over all checkouts, merged and sorted by mtime. `SessionListItem` gains `checkout?: { name: string; branch?: string }`. The transcript already records `gitBranch`. The sidebar row shows the worktree/branch quietly (e.g. `cha-1365 · worktree`).
5. **Per-session checkout (I2).** The session's working directory is `state.info.cwd` (from `init`). Before the first turn, Vactory uses the expected path `<project>/.claude/worktrees/<name>`. Give the git endpoints a `session` parameter (`/projects/:id/git?session=<sid>`, `/git/diff?session=…&path=…`). The server resolves the cwd from the entry and accepts it only if it is one of `projectCheckouts`. ChangesView and the composer's branch use it.
6. **Creating worktree sessions.**
   - *Start work* (Tickets) creates the worktree by default. Name: `<identifier lowercased>-<title slug>`, ≤ 48 characters (e.g. `cha-1367-scoreboard-name-search`). Add the checkbox "Work in the main checkout instead".
   - *New session* also creates one by default, named `s-<yyyymmdd>-<4 random>`, with a small "in the main checkout" alternative. Reuse the composer's mode-select pattern, or a split button.
   - No worktree option when the project is not a git repository, or has no `origin/HEAD`. Say why. Verify what the real CLI does in those cases first (§10).
7. Add `branchName` to `TicketDetail` (Linear issue field `branchName`; add it to the `DETAIL` selection in `server/linearClient.ts` and re-run the schema integration test).
8. Fake CLI: support `--worktree <name>`. If cwd is a git repo, `git worktree add -b worktree-<name> .claude/worktrees/<name> origin/HEAD` (or reuse an existing one); set `init.cwd` and write the transcript under the encoded worktree path. On `--resume` from the main checkout, find the transcript across the project's worktrees and use that cwd.

### Step 2. Work items

Files: `shared/work.ts`, `server/work.ts`, `server/workApi.ts` (new router, mounted like `ticketsApi`), `server/ticketsApi.ts`, `server/tickets.ts`, `src/lib/store.ts`.

- Creating a worktree session (Step 1.6) creates a work item (phase `work`) and links the session with role `work`. *Start work* also stores the ticket.
- **Start Review** is one endpoint: `POST /projects/:id/sessions/:sessionId/review`. It is idempotent (I9) and described in Step 3.
- Migration and the merged ticket sessions endpoint (§5, I3).
- API:
  - `GET /projects/:id/work` (list)
  - `GET /projects/:id/work/:item` (item plus a git summary: head, ahead/behind base, uncommitted files)
  - `POST /projects/:id/work/:item/phase` with `{ to: 'review' | 'work', note? }`

### Step 3. Review: a separate part of Work

Files: `src/components/review/ReviewWorkspace.tsx` (+ small parts), `src/components/Sidebar.tsx`, `src/App.tsx`, `src/lib/store.ts`, `server/git.ts`, `server/workApi.ts`, `src/styles.css`.

- **Navigation:** Work › Tickets, Sessions, **Review**. `WorkList = 'tickets' | 'sessions' | 'review'`, with its own layout like `TicketsWorkspace` (sidebar list, main, right panel). URL: `#work/<project>/review/<item>`. The nav item counts the items in Review.
- **Sidebar list**, grouped: *In review*, *Pull request open*, *In work* (each with *Start Review*), *Done* (recent).
- **Start Review: the main entry point.** A button in the session's top bar (`SessionBar`, next to the `…` menu), visible whenever a session is open in Work. The work item chip (`CHA-1365 · Work`) sits beside it, as the ticket chip does today.
  - **What it reviews:** the session's checkout, i.e. its `init.cwd` (I2). For a worktree that is the worktree's branch; for the main checkout, its current branch. The diff is against the merge-base with the base branch (D5).
  - **On click:** `POST /projects/:id/sessions/:sessionId/review`.
    - It finds the work item for that checkout: worktree path, or main checkout + branch.
    - If there is none, it creates one (D8): the session gets role `work`, the ticket comes from the session's ticket link if there is one, and the title is the ticket's title or the session's.
    - It sets phase `review` (`by: 'you'`, I4) and returns the item.
    - The page opens Review on that item (`#work/<project>/review/<item>`).
    - The session itself is left alone: idle, running or waiting (D9).
  - **Button states** (each disabled state says why on hover):
    | Situation | Button |
    |---|---|
    | Changes against the base: commits ahead, or uncommitted or untracked files | **Start Review** (enabled) |
    | Claude is still running or waiting for you | **Start Review**, with a confirmation: "Claude is still working in this session. Review now? Checks will show as stale if the code changes." |
    | No changes against the base yet | Disabled: "Nothing to review yet: no changes against `staging`." |
    | Main checkout on the base branch itself | Disabled: "This session works on `staging` itself. Review needs a branch: ask Claude to create one, or start work in a worktree." |
    | Not a git repository, or the session has not run yet | Hidden |
    | The item is already in Review or has a PR | **Open Review** (navigates; no phase change) |
  - **Uncommitted changes don't block Start Review.** Review lists them at the top, and *Create PR* is what requires a clean tree (D3).
  - The facts the button needs (changes vs base, on the base branch) come from `GET /projects/:id/git?session=<sid>` (Step 1.5), extended with `aheadOfBase` and `onBase`. Refresh them when the session ends a turn (the same trigger the composer's branch uses).
- **Going back:** in Review, **Send back to Work** asks for a note. It sends the note plus the selected open findings to the work session (resuming it in the same worktree, fact 3) and opens that session. "Start a new follow-up session instead" creates one in the same worktree (fact 4; role `follow-up`). The item returns to phase `work`; the top bar shows **Start Review** again.
- **Main column, the change itself:**
  - Header: title, ticket chip, `branch` → `base`, phase.
  - **Changes:** files changed against the merge-base with `baseRef`, with per-file diffs. Reuse the Inspector's diff rendering (extract it into a shared component).
  - **Commits:** the list since the merge-base.
  - **Uncommitted:** files flagged at the top. These are not in the PR until committed.
  - *Update base* runs `git fetch origin <base>` on click only.
- New git helpers in `server/git.ts` use the existing hardened `execFile` setup (fsmonitor, external diff and textconv off, I8): `mergeBase`, `diffStat(range)`, `diffFile(range, path)`, `commits(range)`, `porcelainStatus`, `treeFingerprint` (hash of `git diff HEAD` plus untracked paths). Truncate large diffs as `gitDiff` does.
- **Right panel cards:** Checks (Step 4), Findings & improvement (Step 5), Pull request (Step 6).

### Step 4. Checks: verification skills in sessions

- A preference `reviewSkills` (like `ticketSkills`). Until the person chooses, suggest skills whose name or description matches `/\b(verify|verification|review|specs?|tests?|statechart|blast|interrogate|lint)\b/i`.
  - Offer the person's own skills (System's list), plus commands Claude Code itself reported in a recent session of this project (`state.commands`, e.g. `/code-review`), so only commands that exist are offered.
  - Extract `SkillChooser` from `src/components/tickets/TicketsWorkspace.tsx` into a shared component.
- **Run a check:** a new session in the item's worktree (`create(project, { worktree: item.checkout.name })`, fact 4), mode = default (D6). Link it (role `check`) and record `checks[]` with `code = { head, tree }` at start (I5).
  - Prompt (`server/reviewPrompts.ts`): `/<skill>` + the ticket (if any), base and branch, diff stat, commit list.
  - Ground rules: review or verify the changes on this branch against `<base>`; report findings as a list with severity and evidence; do not modify tracked files, commit or push.
- **Verdict:** after the check session ends a turn, the card shows Claude's last reply excerpt (*Reported by Claude*) and **Passed / Found issues** buttons (*Your decision*). *Found issues* opens "Record finding" pre-filled with the excerpt.
- **Stale:** when the current `{ head, tree }` differs from the check's, show *Code changed since this check* (I5).
- Optional, if cheap: show checklist components the check session emitted through the visualization protocol (already supported) as *Observed*.

### Step 5. Findings and the improvement loop

- **Findings** come from a check (*Found issues*) or from the person (*Add a review note*: free text, optionally naming a file from the diff). Status is open, addressed or not fixing, and the person sets it.
- Per finding:
  - **Fix in Work:** send back with this finding (Step 3).
  - **Improve the system:** create an Improve observation.
    - `source`: `code-review` if the check skill is a review, `verification-failure` if it verifies, `human-correction` for the person's note.
    - `detectedIn`: `'Review'`. Add it to `PROCESS_POINTS` in `shared/system.ts`.
    - Description: the finding. Evidence: links to the check session and the work item.
    - Add an optional `workItem?: { id: string; title: string }` to the observation schema in `server/improve.ts`.
    - Then start *Investigate with Claude* (plan mode, existing).
- **Extend `investigateObservationPrompt`** (`server/system/prompts.ts`) when the observation has a work item. Include:
  - the ticket (the intent)
  - an excerpt of the work session (what Claude was asked and what it did)
  - the diff stat
  - the skills that session used (observed use in `server/system/detail.ts`)
  - the finding

  Ask where the defect likely originated: the ticket or spec, instructions, a skill, a missing verification, or tooling. Ask for the smallest change to the production system that would have prevented it. This is the "self-improving factory".
- **Reflect on this work:** a button running the person's improvement skills on the item's sessions, in plan mode, with the session ids and transcript paths as arguments. Preference `improveSkills`; suggested: `reflect`, `correct`, `maintain-verification-skill`. Link the sessions to the item (role `improve`) and to Improve (`linkSession` with a new purpose `reflect-work`).

### Step 6. Pull request

Files: `server/github.ts` (new: all `gh` and push calls, I8), `server/workApi.ts`, the Review UI.

- **PR card fields:**
  - *Branch*: default is the ticket's `branchName` when the branch has no upstream, else the current branch (D2).
  - *Base*: `origin/HEAD`'s branch, editable from `git branch -r` (D5).
  - *Title* and *Body*: Markdown with preview.
  - *Draft*: checkbox, remembered.
- **Draft with Claude:** a one-turn run that keeps no transcript (`ephemeral`, i.e. `--no-session-persistence`), plan mode, in the item's worktree.
  - Prompt: diff stat, commit log, the ticket, the work session's final summary, the repository's PR template if one exists (`.github/pull_request_template.md` and the usual variants), and "if the work produced an Evidence section (implement-spec), include it".
  - Answer contract: a ```` ```pr-title ```` block and a ```` ```pr-body ```` block; if they are missing, show the raw reply.
  - Mark it *Drafted by Claude, edit before creating*.
  - Add `adapter.runOnce(opts, prompt) → text` (collect assistant text until `result`). The adapter already supports `ephemeral`. Verify `--no-session-persistence` together with `--worktree` (§10). Fallback: a normal plan-mode session with role `pr-draft`.
- **Create PR** (one click; the server reports each step):
  1. **Preconditions.**
     - The worktree is clean (tracked and untracked). If not: 409 with the file list, and the UI offers *Ask Claude to commit* (D3).
     - At least one commit is ahead of the base.
     - `gh auth status` succeeds; otherwise show the path: "run `gh auth login` in a terminal".
     - No PR exists for the branch (`gh pr view <branch> --json url,number,state,isDraft`); if one does, adopt it (I7). This also covers Claude having opened one itself.
     - Stale, failed or missing checks: a confirmation listing them (D7).
  2. Rename the branch if requested and it has no upstream: `git branch -m <old> <new>` from the main checkout (fact 5).
  3. `git push -u origin <branch>`, never `--force` (I6).
  4. `gh pr create --base <base> --head <branch> --title <title> --body-file - [--draft]`, cwd = worktree, body on stdin (I8).
  5. Read back with `gh pr view <url> --json number,url,state,isDraft`, save it, set phase `pr` (`by: 'you'`), and open the URL in a new tab.
- **PR state:** read on open and on *Refresh*: `gh pr view --json state,mergedAt,isDraft,reviewDecision`. Merged or closed sets phase `done` (`by: 'github'`, I4).
- **Remove worktree** (Done items only, explicit). Refuse if there are uncommitted changes or unpushed commits. Run `git worktree unlock` (Claude Code locks them), then `git worktree remove` without `--force` (I6). Never delete branches.
- Linear: the branch name carries the identifier, so Linear's GitHub integration links the PR. Changing the Linear status is out of scope.

### Step 7. Documentation and cleanup

- README:
  - the navigation description
  - a **Review** section (worktrees; checks; findings → Improve; PR)
  - Security: push and PR only on click, fixed argv, `gh` uses the person's own login and Vactory stores nothing
  - Data: `work/<project>.json`
  - Testing
  - Known limitations, replacing the sentence about the stage stepper being ruled out: phases now exist, but only the person's actions and GitHub's observed state move them.
- Run `/simplify`-style review of the diff; remove dead code (e.g. the `work` purpose in `TicketSessionLink` after migration).

## 7. Prompts (server-side, in `server/reviewPrompts.ts`)

Keep the existing style of `server/ticketPrompts.ts` and `server/system/prompts.ts`: the skill invocation first, then context, then ground rules that separate verified from inferred and say "unknown" rather than guess. Clip each part, as `clipAll` does.

## 8. Security

- New outward actions: `git push` and `gh pr create`, only from the *Create PR* click (POST, token-guarded like every route).
- No shell anywhere: `execFile` with fixed arguments; person-supplied text via stdin or a single argv element.
- Git helpers keep the existing hardening (fsmonitor, external diff and textconv disabled).
- Worktree paths accepted only if they appear in `git worktree list` for a registered project.
- `gh` runs with the person's existing login. Vactory stores no GitHub token and scrubs nothing it does not need to.
- Review never shows remote images or runs scripts. The diff is text.

## 9. Testing and verification

Rules (also in memory): the person runs Vactory from this repo with `npm start` on port 4317, which serves `dist/`.
- Do **not** run `npm run build`.
- Do **not** stop 4317.
- Test in dev mode on **4318** with a scratch `FACTORY_HOME`.
- Never start Claude Code sessions in the person's real projects.

The pattern from the Tickets work: a scratch launcher that calls `createFactory({ port: 4318, dev: true, home: <scratch>, adapter: new StreamJsonAdapter(FAKE_CLAUDE), linear: { … } })`, with `CLAUDE_CONFIG_DIR` pointed at a scratch dir.

- **Fakes:**
  - `test/fake-claude.mjs` gains `--worktree` (Step 1.8).
  - Add `test/fake-gh.mjs`, which records argv and stdin and answers `auth status`, `pr view` and `pr create`. Select it with a `FACTORY_GH_PATH` environment variable or a `createFactory({ gh })` option, as `FACTORY_CLAUDE_PATH` does.
  - Throwaway git repos get a bare `origin` whose HEAD is `staging` (as in the spike), so pushes really happen, locally.
- **Tests per invariant:**
  - **I1:** a worktree session resumes with `--resume`, never a second `--session-id`.
  - **I2:** Changes for a worktree session lists the worktree's files, not the main checkout's.
  - **I3:** migration, and one owner per session.
  - **I4:** phases change only through the endpoints and the GitHub read.
  - **I5:** a commit, or an edit to a tracked file, after a check makes it stale.
  - **I6:** dirty worktree blocks Create PR, no `--force` in any recorded git/gh argv, Remove worktree refuses unpushed work.
  - **I7:** an existing PR is adopted.
  - **I8:** a title with quotes, `$()` and newlines reaches `gh` verbatim.
  - **I9:** Start Review twice, and from a check session in the same worktree, yields one item.
  - **Start Review entry point:** each row of its state table, including adopting a terminal `claude -w` session (fake CLI) and a main-checkout session on a feature branch; refusal on the base branch; no message sent to the session.

  Break each safeguard once and confirm a test fails, as was done for Tickets.
- **One real-CLI smoke** (small, uses the subscription, throwaway repo only): Vactory creates a worktree session, it resumes after a Vactory restart, and a check session opens the same worktree.
- **Not verifiable here:** creating a real PR. The person tries it on a real branch; suggest a draft PR first.

## 10. Verify before relying on it

- `claude -p --worktree <name>` in a repo **without** `origin/HEAD`, and in a non-git folder: does it fail, or fall back? This decides the opt-out messaging (Step 1.6).
- `--worktree <existing name>` when the worktree has **only uncommitted** changes: not reset? If it is, Vactory must resume the work session instead of opening the worktree by name for checks.
- `--no-session-persistence` together with `--worktree` for *Draft with Claude*.
- The worktree's transcript dir name when the path is longer than 200 characters (`projectTranscriptDir` already handles the truncation; check it).

## 11. Out of scope (later phases)

Autosana or other external verification services; running test commands directly in Vactory; updating the Linear ticket's status; CI status (could later come from `gh pr view --json statusCheckRollup`); review comments from GitHub; merging; deleting branches; worktree cleanup policies.

## 12. Before starting

The Tickets phase and the Skills move are **uncommitted** in this repo (as of 2026-12-05). Commit them first, so this work starts from a clean tree.
