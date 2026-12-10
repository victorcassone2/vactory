# Plan: Waiting for confirmation, the Linear board, and merging from Vactory

Status: requested and approved by the person on 2026-12-07; implemented the same day on branch `review-phase`, with the stand-ins for Linear and GitHub. A real merge was run on 2026-12-07 (§11); a real Linear status change was not, and the person does that one. While it was built, the person added Close work, the ticket list by status, and session titles (§12). Deviations are in §11.
Names: *Monitor* in this plan is the screen now called PRs (`docs/plans/prs-phase.md`). Monitor is now a different screen (`docs/plans/monitor.md`).

Before changing code, read this file, `README.md` ("Tickets", "Worktrees and Review", "Security"), the invariants of the earlier plans (`review-phase.md` §4, `session-kinds.md` §4, `prs-phase.md` §4) and `~/.claude/CLAUDE.md`. This plan changes three earlier rules on purpose (§5). All others must keep holding.

## 1. Why

The line is Tickets → Work → Review → Monitor → Done. Three things are missing:

1. **Work that may be finished but needs someone's answer has nowhere to go.** The example (ENG-1 below) is a ticket whose session found the fix already in the base branch and changed no code. It now waits on a pull request in another repository and on two product answers. Start Review refuses it ("Nothing to review yet: no changes against …"), and only a merged or closed pull request can make work Done. So it stays in Work forever.
2. **Vactory cannot move a ticket on the Linear board.** It only edits descriptions and assigns.
3. **Vactory cannot merge.** The person has to finish on GitHub.

## 2. Decisions

The person decided (2026-12-07):

| Topic | Decision |
|---|---|
| Waiting | It belongs in the Review step, in a category of its own. The Linear ticket **stays where it is**. |
| Session underway | The ticket is In Progress. Triage, Backlog and Todo tickets move automatically. A ticket already further (In Review, QA, Done) moves back **only if the person ticks it**. |
| In review | The ticket is in the team's ready-for-review status. |
| Done | Work is not done until it is merged, and merging happens in Vactory. |
| Ticket after a merge | When merging through Vactory, **the person chooses where the ticket goes**. Not everything goes to QA. |

Defaults chosen in this plan:

| # | Default | Why |
|---|---|---|
| B-D1 | Statuses are found by name in the ticket's team. Working: "In Progress". Reviewing: "Ready for Review" if the team has it, else "In Review". If a team has neither, the ticket is not moved and Vactory says so. No settings screen. | Every team in the person's workspace has "In Progress" and "In Review". One also has "Ready For Review". |
| B-D2 | Only work moves a ticket. Refine, check and improve sessions never do. | Refining a ticket is not working on it. |
| B-D3 | Start Review moves the ticket to the reviewing status from anything earlier, including In Progress. It never moves one that is in QA or Done. Create pull request does the same, as a second chance if Linear was unreachable at Start Review. | Automatic moves only go forward. |
| B-D4 | Send back to Work moves the ticket from the reviewing status to In Progress. From any other later status, it shows the same unticked box as Start work. | Sending back is the one backward move the person has asked for by clicking. |
| B-D5 | Waiting is a category of the Review phase (`waiting` on the work item), not a fifth phase. Entering it requires a short text: what it is waiting for. | It is what the person asked for. No migration, and checks, findings and Send back work on it unchanged. |
| B-D6 | *Replaced by the person's own specification, §12.* Work becomes Done in two ways: GitHub says its pull request is merged, or the person uses **Close work**, which first says what is in the checkout and then changes only the phase. | One action covers work with nothing to build and work nobody wants. |
| B-D7 | A pull request **closed without merging** puts the work back in Review, not in Done. A new pull request can then be created, or the closed one adopted if it is reopened. | Today it becomes Done, which contradicts "not done until it is merged". |
| B-D8 | Merge uses GitHub's default method for the person . A menu offers the repository's other allowed methods. | It is what the person gets on GitHub. |
| B-D9 | Merge is **blocked** by: a draft, conflicts, GitHub's branch rules, or commits not pushed. It **asks to confirm** for: failed or running checks, requested changes, unresolved threads, uncommitted files, or a session still working. | Without branch rules, GitHub stops almost none of this. It is the same approach as Create pull request. |
| B-D10 | Merging deletes nothing. The branch stays, and Remove worktree stays a separate click. | I6. |
| B-D11 | The status menu at merge always starts on **Leave it to Linear**. It is not remembered. | The right choice differs per ticket, so a remembered "Done" would be a trap. |

## 3. Verified facts (checked 2026-12-07, read-only)

Observed on the person's own repository and workspace. Names and numbers are left out here: this repository is public.

**The example ticket**
- Its work item is in phase Work, with one session, no checks and no pull request. Its worktree branch is 0 ahead and 0 behind the base branch, with no uncommitted files.
- The ticket was already in QA when the session started.

**Who moves tickets today**
- On 5 of 5 recently merged pull requests, the ticket went to QA 3.0 to 4.9 seconds after the merge.
- This is most likely Linear's GitHub integration. That is **inferred** from the timing; the integration's settings were not read. A workflow in the repository that also talks to Linear was ruled out: its run was created after the ticket had moved.
- Consequence: a status Vactory writes right after a merge is overwritten seconds later. §7 step 5 handles this.
- Opening a pull request does not move the ticket: one was open and not a draft while its ticket stayed In Progress. So "In Review" has to come from Vactory.

**Linear's API** (documents validated against the live schema, without credentials)
- `teams { states { id name type color position } }` and `IssueUpdateInput.stateId` exist. Not yet run with a key.
- Status types in use: triage, backlog, unstarted, started, completed, canceled, **duplicate**. Vactory's "open tickets" filter excludes only completed and canceled.

**GitHub** (gh 2.15.0)
- One GraphQL query can return the comments Monitor reads today plus `mergeable`, `mergeStateStatus`, `headRefOid`, each check, and the allowed and default merge methods. It ran on a real pull request. `gh pr view --json` has no `headRefOid` in this version.
- `gh pr merge` has `--merge`, `--squash`, `--rebase` and `--match-head-commit`. `gh pr ready` exists. Neither was run.
- A repository may have no branch rules that matter, so GitHub may allow a merge with failed checks and no review.
- A draft can report `mergeStateStatus: CLEAN`, so a draft has to be checked separately.
- The overall check state is misleading: it was `FAILURE` where one review bot's check was `CANCELLED` and every other check passed. Vactory must judge checks one by one.
- **A merge may start a deploy**, when the repository deploys its base branch. Vactory cannot know, so the confirmation says it may.

**Baseline**
- Typecheck passes. `npm test`: 213 passed, 3 failed by timeout (adapter, manager, shutdown) with the machine at load 11. Those three files pass when run alone (33 of 33).

## 4. What the person will see

**The example ticket, start to finish**
1. In the session, the arrow next to Start Review offers **Wait for confirmation…**. It works even when Start Review is disabled. The person writes what it is waiting for, for example: "The app's pull request and a new build. Product: should the count include everyone?"
2. Review lists it under **Waiting for confirmation**, with that text and how long it has waited. The ticket stays in QA. Opening it shows the ticket's current status and any comments since the wait began.
3. When the answer arrives:
   - "Build it": **Send back to Work**. The answer goes to the same session, in the same worktree.
   - "It's fine", or "Drop it": **Close work**. The ticket is moved separately, with its status menu, if it should be.
   - It has code and is approved: **Confirmed: back to review**, then a pull request as usual.

**A normal ticket**

| The person clicks | Vactory | Linear ticket |
|---|---|---|
| Start work | Work | In Progress (from Triage, Backlog or Todo; otherwise an unticked box) |
| Start Review | Review | In Review |
| Send back to Work | Work | In Progress (if it was In Review) |
| Wait for confirmation | Review, waiting | Unchanged |
| Create pull request | Monitor | In Review, if it is not there yet |
| Merge | Done, once GitHub says merged | The status chosen on the merge card |
| (Merged on GitHub instead) | Done, at the next read | Whatever Linear does |

**On every ticket:** the status is a menu of the team's statuses, in board order. It appears on the ticket, in Review, in Monitor and in a session's top bar.

**The merge card in Monitor:** each check by name, the review decision, unresolved threads, the method, and "Then move ENG-1 to". The button says what will happen: *Merge into staging*, or *Merge into staging, then QA*.

## 5. Invariants

Each gets a test, and each test is checked by breaking its safeguard once.

| # | Invariant |
|---|---|
| B1 | Vactory changes a ticket's status only because of a click whose screen named the change. Polling, a session's turn or an observed merge never does. |
| B2 | An automatic move never takes a ticket backward, except Send back from the reviewing status. Every other backward move is one the person ticked or picked. |
| B3 | A failed Linear update never blocks or undoes the work. The work moves, and the person is told the ticket did not, with the menu to retry. |
| B4 | A status picked from a menu is written only if the ticket still has the status that menu showed. Otherwise nothing is written and the current status is shown. |
| B5 | After a merge through Vactory, the chosen status is the one that remains once Linear's automation has run. Vactory writes it at most once, and reports it if something changes it again. |
| B6 | Work is Done only when GitHub says its pull request is merged, or when the person closed it; while a pull request is open, only GitHub decides. |
| B7 | Merge happens only on a click, and only for the commit the person was shown. It never uses `--admin`, `--auto` or `--delete-branch`. |
| B8 | Waiting work is in Review and has a reason. Every way out of waiting clears it. |

Earlier rules this plan changes:
- **I4 and M6** ("merged or closed makes the work done"): merged makes it Done; closed puts it back in Review (B-D7). The person can also close work (B-D6).
- **M2** ("the only outward write in Monitor is Push"): Merge and Mark ready are added. Vactory still posts no comments, reviews or replies.
- **README** ("Linear's status is not changed"): replaced by B1 to B5.

## 6. Data and API

`shared/work.ts`, on `WorkItem` (all optional, so no migration):

```ts
/** Only in phase review: what the work waits for. movePhase clears it (B8). */
waiting?: { since: string; on: string };
/** The status chosen at merge, until it is settled (B5). No `result`: still pending. */
ticketMove?: { to: { id: string; name: string }; from: { id: string; name: string }; at: string;
               result?: 'moved' | 'already' | 'failed'; note?: string };
```

`PhaseChange` gains `waiting?: true`. `PrActivity` gains `merge`: `head`, `mergeable`, `mergeState`, `checks[] { name, state: passed | failed | running | other, url }`, `methods`, `defaultMethod`. `TicketState` gains `id`. The ticket's status itself is never stored, only read from Linear.

| Route | Does |
|---|---|
| `GET /linear/teams/:key/states` | The team's statuses in board order, cached 5 minutes |
| `POST /tickets/:ticket/state` `{ to, from }` | The status menu (B4) |
| `POST /projects/:p/work/:item/wait` `{ on }` | Into waiting, from Work or Review; edits the text when already waiting |
| `POST /projects/:p/work/:item/close` and `…/reopen` | §12 |
| `POST /projects/:p/work/:item/pr/ready` | `gh pr ready <url>` |
| `POST /projects/:p/work/:item/pr/merge` `{ head, method, accepted, ticketState? }` | §7 step 4; `accepted` is the problems the person was shown |
| Existing: `…/phase` | Also `to: 'pr'`, for work sent back from Monitor whose pull request is still open |
| Existing: start work, send back | Accept `moveTicketBack` (default false) |
| Existing: start work, start review, send back, create PR | Also return `ticketMove`: moved from/to, left and why, or the error |

## 7. Steps

Each step is usable on its own and ends with typecheck, its tests, and a check on 4318 (§9).

**Step 0. A clean start.** The Overview work is uncommitted (22 changed files, 3 new paths) and touches the same files. Commit it first, with the person's go-ahead.

**Step 1. Waiting for confirmation, and finishing without a merge.** *Solves the example.*
- `shared/work.ts`, `server/work.ts`: the fields above. `movePhase` clears `waiting`.
- `server/workApi.ts`: `wait` and `done`. `confirmed` uses the facts Review already reads (`itemCheckout`: ahead, uncommitted). If the checkout is gone or cannot be measured, refuse rather than assume there is nothing. `/phase` to `review` also serves as **Back to review**.
- `StartReview.tsx`: the arrow menu. Offered when the session has a work item in Work.
- `ReviewWorkspace.tsx`: the group *Waiting for confirmation*, and a card with the text (Markdown, so links work), its age, and the ticket's status and newer comments from the existing `GET /tickets/:ticket`.
- `ReviewPanel.tsx`: Confirmed, Won't do, Back to review. **Remove worktree** moves out of the pull request card, so finished work without a pull request has it too.
- Counts: the navigation's Review number and the Overview's In review exclude waiting work. The Overview gets a *Waiting for confirmation* lane when there is any. Activity says "Waiting for confirmation", "Confirmed" and "Won't do".

**Step 2. The status menu.**
- `server/linearClient.ts`: `id` in the status fields, a `states` document, `setState(ticket, to, from)`. One constant for finished types, including `duplicate`, used by the list filter and by the rules in step 3.
- `setState` reads the ticket, compares, then writes. Linear has no compare-and-set, so a change within that fraction of a second can still be overwritten. Say so in a comment.
- A `TicketStatus` component on the ticket, in Review, in Monitor and in `SessionBar`. The store keeps the last status read per ticket and reads it again when one of these screens opens and after every move.

**Step 3. The board follows the work.**
- `server/board.ts` (new): one pure function, `boardMove(target, current, states, { back })`, returns move, leave (with the reason) or ask. All four actions call it, so B2 is enforced in one place. The work action runs first and the ticket second (B3).
- `StartWork.tsx` and the Send back card: the unticked box "Move ENG-1 from QA to In Progress", shown only when the rule says ask.
- Start Review's tooltip and the Start work note name the move. A toast confirms it: "ENG-1: In Progress → In Review".

**Step 4. Merge.**
- `server/github.ts`: the larger query from §3, `ready(url)` and `merge(url, method, head)`. Arguments are the stored URL, one of three fixed flags, and a 40-character commit id.
- Merge route, in order:
  1. Read the pull request from GitHub now, not from the one-minute cache.
  2. Refuse if its head is not the one the page showed (`changed`).
  3. Refuse what B-D9 blocks. If GitHub has not worked out mergeability yet (`UNKNOWN`), read again a few times, then say so.
  4. List what needs confirming, unless confirmed.
  5. Run `gh pr merge` with `--match-head-commit`.
  6. **Read it back.** Only GitHub saying merged makes the work Done, whatever gh's exit code was. If gh succeeded but it is not merged yet (a merge queue), say so and stay in Monitor.
- `observePr`: merged → Done; closed → Review, with a history note naming the pull request (B-D7).
- Create pull request accepts work whose pull request was closed. `PrActivityCache` is keyed by the pull request's URL instead of the item, or a new pull request would show the closed one's comments for up to a minute.
- `MonitorWorkspace.tsx`: the merge card, and **Mark ready for review** on drafts. For conflicts, the card points to Address ("merge staging into this branch and resolve the conflicts").

**Step 5. Where the ticket goes after a merge (B5).**
- The merge card's menu: *Leave it to Linear*, then the team's statuses.
- With a status chosen, the merge route stores `ticketMove` and answers at once. In the background:
  1. Read the ticket every 2 seconds until its status changes (Linear has acted) or 20 seconds pass.
  2. If it is not the chosen status, write it, once.
  3. Read again 10 seconds later. If it changed again, record that and tell the person. Do not write again.
- With *Leave it to Linear*, nothing is written. After 20 seconds the ticket is read and its status shown, so a ticket Linear did not move is visible.
- On restart, a pending move under 10 minutes old is continued. An older one is marked failed and says to choose again: a teammate may have moved the ticket since.

**Step 6. Documentation.** README: Tickets, Work items and phases, Review, Pull request, Monitor ("Never posted"), Security (the list of outward writes), Testing, Data, Known limitations (CI is now shown, merging exists). Record deviations in §11 here.

## 8. Tests

The fakes gain:
- `fake-linear`: team statuses, `stateId`, and an automation that moves a ticket N ms after a merge, as observed.
- `fake-gh`: `pr merge`, `pr ready`, the new query fields, and a head that can change between two calls.

New files: `test/board.test.ts` (B1 to B5) and `test/merge.test.ts` (B5 to B7). Waiting (B8) and finishing (B6) go in `test/work.test.ts`. The cases most likely to be wrong:

- Start work on a QA ticket leaves it in QA. With the box ticked, it moves.
- Start Review on a QA ticket leaves it. Start Review twice writes once.
- Linear unreachable: the work still moves, and the answer says the ticket did not.
- A five-minute poll that sees a merge writes nothing to Linear.
- Choose Done while the automation sets QA 4 seconds later: the ticket ends in Done after exactly one write. The same when the automation never runs, and when the chosen status is QA (no write).
- A push between showing and merging is refused. gh fails but GitHub merged: Done. gh succeeds but it is not merged: still Monitor.
- A cancelled check is not a failure. A failed check asks first.
- Confirmed is refused with a commit ahead, with an uncommitted file, and when the checkout is missing.
- Closed → Review → a new pull request; its comments are its own.
- No gh call ever contains `--admin`, `--auto` or `--delete-branch`.

## 9. Verification

- The person's server runs from this repository on 4317 and serves `dist/`. Do not run `npm run build` and do not stop it. Test on **4318** in dev mode with a scratch `FACTORY_HOME` and the fakes (`prs-phase.md` §8 has the launcher).
- Never start sessions in the person's real projects.
- The fakes cannot prove two things. Both write to real services, so **ask the person first**:
  - **One real merge**, in a repository the person agrees to. Never a first try where a merge deploys something that matters.
  - **One real status change**, on a Linear ticket the person names.
- The race in step 5 can only be fully confirmed on the first real merge of work with a ticket. Watch that one together.
- Afterwards, the person restarts 4317 to get the new version.

## 10. Out of scope

- Pull requests Vactory did not create or adopt, and ones in other repositories. Waiting work can link to them, but Vactory does not watch them.
- Telling the person when a wait is over. The ticket's newer comments show when the work is opened.
- A board view of all tickets, drag and drop, and statuses chosen per project.
- Merge queues, auto-merge, deleting branches, and deploy status.
- Posting to Linear or GitHub (comments, replies, reviews).

## 11. Implementation notes (2026-12-07)

Changes from the steps above:

- **The board rule is in `shared/board.ts`**, not only on the server, so the page says what will move by the same rule that moves it. So is `mergeGate`, in `shared/work.ts`.
- **GitHub's `reviewDecision` is not used for merging.** It is empty even for approved pull requests where no review is required. Each reviewer's latest decision is read from the reviews instead.
- **Checks are deduplicated.** GitHub lists a re-run next to the run it replaced (observed on a real pull request), so the newest of the same check, workflow and event counts.
- **Merge takes the problems the person accepted, not a yes.** Any other problem found at the fresh read stops it and is shown.
- **Linear unreachable at merge** is one of those problems, so the person decides before merging, not after.
- **Work sent back from Monitor** had no way to return: Create pull request refused it because it had one. `/phase` accepts `pr` for it, and Review offers *Back to Monitor*.
- **Work in the project's folder with no branch of its own** could not reach Review before, and can now by waiting. It shows no change, rather than that of whatever branch the folder has checked out (K5).
- **Starting work on a ticket whose work waits** ends the wait.
- **The session bar is shown only with a session on screen.** It also showed on Review and Monitor, where its menu would have closed the session's work instead of the work on screen.
- **Confirmation popovers** had their buttons styled as menu items, Start Review's too. Fixed in the shared style.
- The step 5 code also runs when Linear's move has already happened at the first read; the 20-second window only applies while nothing has changed.

Verified read-only against the real services: Linear accepts every document (`test/integration/linear-schema.test.ts`), and the larger GitHub query returns what `mergeGate` needs on two real pull requests, one open (blocked as a draft) and one merged.

**The real merge** (2026-12-07, in a repository the person named, into a temporary base branch; gh 2.15.0, the stand-ins for Claude Code and Linear): the draft was refused and then marked ready; a commit other than the one shown was refused by Vactory and, asked directly, by GitHub (`Head branch was modified`); a check still running was asked about; the merge was read back as merged; a second merge was refused; the repository's own branches did not move and none was deleted. Still not seen for real: Linear's own move after a merge, and so the wait for it.

## 12. Added by the person while this was built

**Close work**, for work that ends without a pull request (the person's specification). In addition to it:
- The session of a removed worktree could not be found after a restart, and before one, a message to it would have started a second session with the same id and made the worktree again (I1). Sessions are now also looked for in the worktrees that work items recorded, and a session whose worktree is gone refuses messages.
- Work sent back from Monitor still has its pull request, which is not polled then. Closing asks GitHub first: open refuses, merged finishes it by GitHub, closed lets the person close it.
- Work that was in Review, was sent back, and is then closed from Work is not listed in Review: it had left it.
- *Done this week* on the Overview counts what Review lists, because it opens Review.

**Close work can move the ticket too** (asked for after the first use, 2026-12-07): work that needed no code still had to be moved on the board by hand. The question has *Then move … to*, as Merge has, starting on leaving the ticket where it is. `POST …/close` takes `ticketState: { to, from }` and moves the ticket after the work is closed, only from the status that was shown (B1, B3, B4). There is no wait as after a merge (B5): nothing in Linear reacts to closing work in Vactory.

**The ticket list by status:** Todo, In Progress, then See more. Linear returns the 50 most recently updated; when that cuts the list off, Todo and In Progress are asked for separately.

**Session titles:** a session started from a ticket is titled *ENG-42 · title*, unless the person renamed it. The full title is the row's tooltip.

**B-D12: In Review only with a pull request** (asked for on 2026-12-10, replacing B-D1's reviewing status and B-D3): the ticket moves to the reviewing status only when the pull request is created from Review (Create pull request, or adopting the one already open for the branch), and when work whose pull request is still open returns to PRs after being sent back. Start Review and moving into Review, also at the end of a wait, leave it where it is. The reviewing status is "In Review" only, never "Ready for Review"; a ticket someone put in Ready for Review moves on to In Review when that comes later on its team's board, and stays otherwise. Both choices were the person's, asked on 2026-12-10.
