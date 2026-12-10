# Plan: Session kinds, a work-floor session list, and Start Review by the composer

Status: approved by the person on 2026-12-06; implemented 2026-12-06 (uncommitted), with the additions in §11.
Names: *Monitor* in this plan is the screen now called PRs (`docs/plans/prs-phase.md`). Monitor is now a different screen (`docs/plans/monitor.md`).
Read this whole file, `README.md` (especially "Worktrees and Review"), `docs/plans/review-phase.md` §4 (invariants I1–I9, which must keep holding) and `~/.claude/CLAUDE.md` before changing code.

## 1. Why

Vactory now has phases (Tickets → Work → Review → Pull request) and starts sessions for several purposes. Work › Sessions lists them all in one flat list: work sessions, sessions that refine tickets with a skill, check sessions from Review, and investigation or reflection sessions from Improve. The person finds them intermixed. Two related problems surfaced at the same time:

- **Start Review is offered where it means nothing.** A refine session changes no code, and a check session already belongs to work in Review.
- **A project-folder session is judged by the wrong branch.** For a session in the project's own folder (not a worktree), Start Review and its facts use whatever branch the folder has checked out *now*, not the branch the session worked on. Observed on the person's Bach-Bracket-V.-2 on 2026-12-05: 11 project-folder sessions that worked on `lucra/cha-1264-…`, `lucra/cha-1350-…` and others were all judged as the folder's current `victor/cha-1368-…`.

Principles (README, the person's CLAUDE.md): Vactory never fabricates; it shows only what it recorded or observed. Nothing that needs the person may be hidden.

## 2. Decisions

The person decided (2026-12-06):

| Topic | Decision |
|---|---|
| Kinds | Each session has one kind, from what Vactory recorded when it started it: **Work, Refine, Check, Improve, Other**. Never inferred from a session's content. |
| Session list | Work › Sessions shows **Work and Other** by default, with a filter: **Work · Checks · Refine · Improve · All**. Supporting sessions stay where they already appear: refine sessions under their ticket, checks in Review's Checks card, investigations and reflections on their Improve observation or work item. |
| Start Review | Only for Work and Other sessions. A project-folder session is reviewed by **the branch it last worked on**. |
| Button placement | Move **Start Review** (and **Open Review**) from the top bar into the composer, **next to the Stop button**. The work-item chip (`CHA-1368 · Work`) stays in the top bar. |

Defaults chosen in this plan. The person may veto any of them:

| # | Default | Why |
|---|---|---|
| K-D1 | Kind precedence when a session has several records (only possible with data from before this change): Check > Improve > Refine > Work. | A check or improvement session is never the work itself. |
| K-D2 | A session started with *New session* in the project's folder (no worktree) has no record, so it is **Other**. It is shown by default anyway. | Creating a work item for every ad-hoc session would fill Review's "In work" list. |
| K-D3 | The blue unread count (nav, Back button, the browser tab title) counts **Work and Other** sessions only. The amber "needs you" signal counts every session, whatever its kind. | A finished check or refine session is seen where it lives (Checks card, ticket); counting it here would show a number with no matching row. |
| K-D4 | The filter choice is remembered in this browser, like the sidebar's other choices. | Same as the existing sidebar preference. |
| K-D5 | For a project-folder session whose recorded branch no longer exists, Start Review is disabled: "The branch this session worked on, `X`, no longer exists here." | Never measure a different branch silently. |

## 3. Verified facts (checked 2026-12-06)

- Real Claude Code transcripts record `gitBranch` and `cwd` on every user and assistant entry (checked on a Bach transcript, 550 entries). `summarize()` in `server/claude/transcripts.ts` already returns the last recorded `gitBranch`.
- The fake CLI (`test/fake-claude.mjs`, `record()`) writes neither `gitBranch` nor `cwd`. Step 1 adds them.
- Where Vactory records why it started a session today:
  - refine: `TicketStore.sessions(projectId)` in `server/tickets.ts` (purpose `'refine'`, identifier, skill);
  - work, follow-up, check, improve: `WorkItem.sessions[].role` in `server/work.ts` (`WorkStore.list`);
  - Improve: `ImproveStore.get(projectId).sessions` in `server/improve.ts` (purposes `investigate-artifact`, `improve-artifact`, `investigate-observation`, `reflect-work`). A reflection is recorded both here and as role `improve` on its work item.
- Vactory knows the purpose of 0 of the person's 101 Bach sessions today: they were all started before purposes were recorded, or in a terminal. All of them will be Other.
- `branchFacts(root, baseRef, branch, status)` in `server/git.ts` already measures a branch that is not checked out (`refs/heads/<branch>`), reports `checkedOutInstead`, and then lists no uncommitted files. Review already handles that state for project-folder work items.
- The composer toolbar (`src/components/Composer.tsx`) is: attach · Skills · mode select · spacer · Stop · Send. Start Review goes between the spacer and Stop.
- The Start Review button is the `StartReview` component in `src/components/SessionBar.tsx`. It calls `useCheckout(projectId, sessionId, key, true)` (review facts). `SessionView.tsx` calls `useCheckout` again without review facts, for the composer's branch. After the move, one call in `SessionView` serves both.

## 4. Invariants

One sentence each. Every one gets a test (§7), and each test is checked by breaking its safeguard once.

| # | Invariant |
|---|---|
| K1 | A session's kind comes only from a record Vactory wrote when it started the session; with no record, the kind is Other. |
| K2 | A session that needs the person (a pending permission or question, or an abnormality) is listed whatever the filter. |
| K3 | The filter applies before paging: a page holds up to `limit` matching sessions, and `hasMore` refers to matching sessions only. |
| K4 | Start Review is offered and accepted only for Work and Other sessions. The server refuses a Refine or Improve session; a Check session opens its work's Review. |
| K5 | A project-folder session is reviewed by the branch its transcript last recorded, never by the folder's current branch when they differ. Uncommitted files are then not attributed to it. |

## 5. Data and API

New in `shared/api.ts`:

```ts
export type SessionKind = 'work' | 'refine' | 'check' | 'improve' | 'other';

export interface SessionListItem {
  // ...existing fields
  kind: SessionKind;
  /** What the kind is about, for the row: a ticket identifier, a skill, a work item. */
  about?: { identifier?: string; skill?: string; workItemId?: string };
}
```

New `server/sessionKinds.ts`:

```ts
/** Kinds of a project's sessions, from Vactory's records (K1). Precedence: check > improve > refine > work (K-D1). */
export async function sessionKinds(projectId, { tickets, work, improve }): Promise<Map<string, { kind: SessionKind; about?: ... }>>
```

API changes:
- `GET /projects/:id/sessions?limit=&kinds=work,other`: each item carries `kind` and `about`. `kinds` filters before paging (K3). Default when absent: all kinds (backward compatible). A session that needs the person is always included (K2).
- `GET /projects/:id/git?session=…&review=1`: `review` gains `kind: SessionKind` and `branch?: string` (the branch Start Review would review). `blocked` covers the new cases (K4, K-D5).
- `POST /projects/:id/sessions/:sessionId/review`: refuses Refine and Improve sessions with 409 (K4); for project-folder sessions, uses the session's recorded branch (K5).

## 6. Implementation steps

Do them in order. Each ends with `npm run typecheck` and the relevant tests passing, and a short check in the 4318 dev instance (§8).

### Step 1. Record the branch in the fake CLI's transcripts

File: `test/fake-claude.mjs`.

- In `record()`, add `cwd` and `gitBranch` to each entry, as Claude Code does: `gitBranch` from `git rev-parse --abbrev-ref HEAD` in the session's `cwd` (omit when not a git repository).
- Run the whole suite; nothing should change yet.

### Step 2. Session kinds on the server

Files: `server/sessionKinds.ts` (new), `server/api.ts`, `server/app.ts` (pass `tickets` to `createApi`), `server/claude/transcripts.ts`, `shared/api.ts`.

- `sessionKinds()` as in §5. Read the three stores once per request.
- `listTranscripts(cwds, limit, include?)`: an optional `include(sessionId)` predicate, applied before a transcript is summarized and counted, so the page fills with matching sessions (K3).
- Session list route: parse `kinds` (a comma list of `SessionKind`; anything else is 400). The predicate is `kinds.has(kind) || needsPerson(sessionId)`. `needsPerson` is the in-memory `attention` from `manager.statuses()`, else `manager.externalAttention(sessionId)` (the same sources the list already uses for `attention`). Apply the same rule to the sessions Vactory holds in memory that the route appends.
- Every listed item carries `kind` and `about`.
- Sessions Vactory has just started may be listed for a moment before their record is written (the route that starts them writes it right after). That is acceptable; say so in a comment.

### Step 3. The session list: filter and kind on each row

Files: `src/lib/store.ts`, `src/components/Sidebar.tsx`, `src/styles.css`.

- Store: `sessionFilter: 'work' | 'checks' | 'refine' | 'improve' | 'all'`, default `'work'`, remembered with the sidebar's other choices (`SIDEBAR_KEY`, K-D4). `refreshSessions()` sends `kinds=` for it: work → `work,other`; checks → `check`; refine → `refine`; improve → `improve`; all → none.
- `SessionList`: a `.mini-tabs` row under "New session" (the same control as Tickets' Mine/Unassigned): Work · Checks · Refine · Improve · All. Changing it resets the page size and refreshes. The empty state names the filter ("No check sessions in this project yet.").
- `SessionRow`: a quiet line with the kind and what it is about, e.g. `Refine · CHA-1368`, `Check · /run-specs`, `Improve`. Work rows keep the ticket identifier when there is one; Other rows show nothing extra. The worktree label stays.
- Unread (K-D3): `isUnread`, `unreadCount` and the browser tab title count only sessions whose kind is Work or Other. The kind comes from the listed item, or from the store's work items and ticket links for sessions not on the current page; unknown means Other. `needsYou` (amber) is unchanged and counts every session.

### Step 4. Start Review: kinds, and the session's own branch

Files: `server/review.ts` (`reviewFacts`, `notReviewable`), `server/workApi.ts` (Start Review route), `server/api.ts` (git route), `server/sessions.ts`.

- `SessionManager.branchOf(project, sessionId)`: the last `gitBranch` its transcript recorded (via `findTranscript` + `summarize`), or `undefined` when there is none or it is `HEAD`.
- For a **project-folder** session (checkout kind `main`), the branch to review is: the work item's recorded branch, if the session has an item with one; else `branchOf()`; else the folder's current branch. A worktree session keeps using its worktree's branch (the worktree is the session's own).
- `reviewFacts(project, checkoutPath, item, status, branch?)` passes `branch` to `branchFacts` (K5). If the branch does not exist locally (`refExists('refs/heads/<branch>')`), `blocked` is the K-D5 message. `notReviewable` must not count uncommitted files when `checkedOutInstead` is set (they are not this branch's).
- `review.kind` and `review.branch` in the git route's answer; `blocked` for Refine and Improve kinds: "This session refines a ticket; there is no code of its own to review." and "This session works on the production system, not on code to review."
- The Start Review route computes the kind with `sessionKinds()` and refuses Refine and Improve with 409 (K4). A Check session keeps returning its item (it is already in Review or further).
- A project-folder item created by Start Review records the branch reviewed (`checkout: { kind: 'main', branch }`), as today.

### Step 5. Move Start Review next to Stop

Files: `src/components/SessionBar.tsx`, `src/components/SessionView.tsx`, `src/components/Composer.tsx`, `src/styles.css`, `README.md`.

- Move the `StartReview` component (with its confirmation and **Open Review** state) out of `SessionBar` into the composer toolbar, between the spacer and **Stop**. Keep its behaviour: hidden when there can be no review, disabled with the reason on hover, a confirmation when Claude is still working, **Open Review** once the work is in Review or further.
- Hide it for Refine and Improve sessions. A Check session shows **Open Review**.
- The confirmation popover opens **upward** in the composer (`bottom: calc(100% + 4px); top: auto`), right-aligned with the button.
- `SessionView` makes one `useCheckout(project.id, sessionId, refreshKey, true)` call and passes the result to the composer for both the branch line and Start Review. The refresh key includes the session's last turn and its work item's phase.
- The work-item chip (`CHA-1368 · Work`) and the `…` menu stay in the top bar.
- README: update "Worktrees and Review" (where Start Review is, which sessions offer it, the branch rule for project-folder sessions) and the Sessions description (kinds, the filter, what the counts count).

### Step 6. Cleanup

- `/simplify`-style review of the diff; remove what this change made dead (e.g. `StartReview` imports left in `SessionBar`).
- Inspect the final diff for unrelated changes.

## 7. Tests

Patterns and helpers already exist: `test/helpers.ts` (`apiClient`, `gitRepo`, `commit`, `waitFor`, `launches`), `test/work.test.ts` (a factory on a fixed port with the fake CLI, fake Linear and a git repository whose origin's HEAD is `staging`). Git-heavy files set `vi.setConfig({ testTimeout: 60_000 })` and wait up to `TURN = 30_000` for a fake turn; keep that (macOS can hold a new process for seconds after many launches).

Add `test/sessionKinds.test.ts` (use a free port, e.g. 4392):

- **K1:** one session of each kind, created the way Vactory creates them: *Start work* (Work), a ticket's refine button (Refine), a check in Review (Check), *Investigate with Claude* on an observation (Improve), and a session the fake CLI starts on its own as a terminal would (Other). The list labels each correctly. A session recorded both as a check and as work is a Check (K-D1).
- **K2:** a session waiting for a permission (the fake CLI's `PERMISSION` keyword) is listed under the Checks filter even when it is a Work session.
- **K3:** with more hidden-kind sessions than `limit`, a filtered page still holds `limit` matching sessions and `hasMore` is right.
- **K4:** Start Review on a refine session and on an improvement session answers 409; on a check session it returns the work item; the git route's `review.blocked` says why for each.
- **K5:** a project-folder session commits on `feature-a`; the folder then checks out `staging` with an uncommitted file. Start Review reviews `feature-a` (1 ahead, no uncommitted files listed, `checkedOutInstead: 'staging'`). After `feature-a` is deleted, Start Review is blocked with the K-D5 message.
- **Unread (K-D3):** a check session finishing does not add to `unreadCount`; a work session finishing does.

Break each safeguard once and confirm a test fails (the earlier work used a small script that applies one string replacement, runs vitest and restores the file).

## 8. Verification

Rules (also in memory): the person runs Vactory from this repo with `npm start` on port 4317, which serves `dist/`.
- Do **not** run `npm run build`. Do **not** stop 4317.
- Test in dev mode on **4318** with a scratch `FACTORY_HOME` and `CLAUDE_CONFIG_DIR`, the fake CLI, fake Linear and the fake `gh` (`test/fake-gh.mjs`), and a throwaway repository from `gitRepo()`. A launcher that does this: `createFactory({ port: 4318, dev: true, home, eventsDir, adapter: new StreamJsonAdapter(<repo>/test/fake-claude.mjs), linear: { secret: new MemorySecret(GOOD_KEY), fetch: fakeLinear().fetch }, gh: <repo>/test/fake-gh.mjs })`, then `store.addProject(root)`. Write it as a `.mts` file in the scratchpad (a `.ts` file outside the repo is loaded as CommonJS and top-level `await` fails) and run it with `npx tsx`. Set `CLAUDE_CONFIG_DIR`, `FAKE_CLAUDE_LOG`, `FAKE_GH_STATE` and `FAKE_GH_LOG` to scratch paths first.
- Never start Claude Code sessions in the person's real projects. Read-only `git` there is fine.
- In 4318, check: the filter and the row labels; a check session's permission prompt showing under the Work filter; Start Review next to Stop, its states, its upward confirmation; a project-folder session reviewed by its own branch.

## 9. Out of scope

Inferring kinds for sessions started before this change; grouping the list by work item; hiding sessions from Review's or the ticket's own session lists; changing what Improve or Tickets show.

## 10. Before starting

The Review-phase work (`docs/plans/review-phase.md`) is **uncommitted** on the local branch `review-phase` (about 55 files). Ask the person whether to commit it first, so this change has a clean diff. Do not commit without being asked.

## 11. Implementation notes (2026-12-06)

Additions beyond the steps above, each to keep an invariant true on every path:

- **`GET /session-kinds`** (every session Vactory holds in memory, all projects → its kind) instead of deriving kinds on the client from work items and ticket links. The browser's unread statuses cover every project, and Improve links are not loaded until Improve is opened, so the plan's client-side derivation would have counted a check or investigation as unread in another project (K-D3). The page loads it on connect and when a run ends in a session whose kind is unknown or Other.
- **`?open=<sessionId>`** on the session list: the session the page has open is listed whatever the filter, like one that needs the person. Without it, opening a check from Review or a refine session from its ticket showed the Sessions list without that session (`goToSession` promised "the list with this session in it").
- A branch name from a transcript that `safeRef` refuses (e.g. `feat+x`, which git allows) blocks Start Review with a message instead of failing the git route, which would also have hidden the branch under the message box.
- Three tests in `test/work.test.ts` switched the folder's branch after the session's turn; under K5 those sessions worked on `staging`. They now check out the branch before the session runs.

Observed on the person's Bach-Bracket-V.-2 (read-only, 2026-12-06): of 95 project-folder sessions, 3 recorded the folder's current branch, 20 `staging` (Start Review says the session is on the base), 1 a deleted branch (K-D5), and 71 other existing branches, each now reviewed as its own.

### K6, added 2026-12-06 at the person's request

| # | Invariant |
|---|---|
| K6 | Work started from a ticket in the project's folder keeps one branch from Start work to the pull request. |

- Start work in the project's folder asks Claude, in the first message, to create the ticket's branch (Linear's `branchName`, else the item's recorded branch, else a name from the ticket) from the base, or switch to it if it exists, before changing code, and to ask first about uncommitted changes. Vactory never switches branches itself.
- When a run of a work or follow-up session of such an item ends on a branch other than the base (its transcript's last `gitBranch`), the branch is recorded on the item once (`WorkStore.claimBranch`, `recordFolderBranches` in `server/workApi.ts`). `reviewBranch` already prefers the item's branch, so later turns on other branches do not move it.
- `claimBranch` refuses a branch another open project-folder item has (I9). Start Review uses it too; before, Start Review could give an existing item a branch another open item already had.
- Verified on the person's Bach transcripts (read-only): after Claude ran `git switch -c victor/cha-1368-…`, the next transcript entry recorded the new branch, so the transcript shows a branch switch within the same run.

### Tabs by where a session was started, added 2026-12-07 at the person's request

The tabs were Work · Checks · Refine · Improve · All, by kind, with Work the default. They are now **All · Tickets · Review · Monitor · Improve**, with All the default. This replaces the session list row of the table in §2 and the `kinds` parameter of `GET /projects/:id/sessions`, which is now `startedIn`. Kinds still decide Start Review (K4), the unread count (K-D3) and the row's label.

| # | Invariant |
|---|---|
| K7 | A session is in the tab of the screen it was started on, from what Vactory recorded then, and stays there when its work moves on. A session started anywhere else is only in All. Nothing else puts a session in a tab: not being open, nor needing the person. |

- Two records could not tell where a session was started, so they now say it: an investigation (`startedIn` on the Improve link: the same observation can be investigated from Improve, from a finding in Review or from comments in Monitor), and a session Start Review adds to existing work (`joined` on the work item's session: a terminal session in a ticket's worktree was not started from the ticket).
- Older records: an investigation from a finding counts as started in Improve, and a session Start Review added to a ticket's work as started in Tickets.
- This replaces K2's exception (a session that needs the person was listed whatever the filter) and `?open=`. The person saw work started from a ticket under Review and Monitor, because it was the open session. The list now returns `waiting`, the recent sessions not in memory that need the person, so the amber dot on Sessions is the same on every tab. Opening a session from another screen, or New session, switches the list to All if the chosen tab does not have the session; a reload keeps the tab.
- *Investigate* and *Improve with Claude* in Production system have no tab of their own, so those sessions are only in All.
- The ticket lists every session of its work, not only work and follow-ups. Checks, Monitor sessions and reflections start on other screens, so the page reads the list again each time Tickets opens.
