# Plan: A design pass on Review, PRs and Monitor

Status: requested by the person on 2026-12-10. The mockups were approved on 2026-12-10, and the person answered the four open questions the same day (§2). Built on 2026-12-10 and not yet committed. Notes on what was built are in §8.
Read this whole file, `docs/plans/review-fixes.md` (F1–F5), `docs/plans/prs-phase.md`, `docs/plans/review-others-prs.md`, `docs/plans/monitor.md` and `~/.claude/CLAUDE.md` before changing code.

## 1. Why

The person asked for these screens to be designed the way an Apple product designer would, using Jason Fried's "The Obvious, the Easy, and the Possible". The test is how often a control is used:

- **obvious**: used every time;
- **easy**: used often;
- **possible**: used now and then.

The screens made almost everything obvious at once: explanations, whole forms, and two or three primary buttons side by side. The Checks tabs were the main concern. They mixed controls that start sessions (skill chips), reports, verdicts and fixes at the same level, with no summary.

## 2. The person's decisions (2026-12-10)

| # | Question | Decision |
|---|---|---|
| D1 | Must the person set each check's verdict (Passed / Found issues)? | **No.** The verdict follows from the check's fixes. No verdict is stored or asked for. |
| D2 | Monitor's trend column needs Sentry's 14-day counts in the list. | **Fine.** They come from the list request that already happens, with `groupStatsPeriod=14d`. No new request is made. |
| D3 | Review loses its right rail, and the pull request becomes a step. | **Yes.** |
| D4 | On a check's proposed PR comment: "Comment now" moves into ⋯, and "Add to review" becomes the main action. | **Yes.** |

## 3. Design rules

1. Each screen state has one primary (blue) button: the next step.
2. A status line says where things stand before any detail.
3. Actions live in the page header. A side rail holds only what builds up over time (drafts, a merge checklist, links), never a one-off form.
4. There is one way to hand things to Claude: tick items, then a selection bar shows the count, then a sheet shows the exact message, then Send. This applies to Review's fixes, PR comments (Address) and Monitor issues (Learn).
5. Counts match what is shown.
6. Colour means state. Red is only for problems, never for an environment.

## 4. Invariants

| # | Invariant |
|---|---|
| V1 | A check's verdict is derived in one place (`checkOutcome`): it is "issues" if any fix in its report is still open (not resolved), "passed" if its report has a fix list and none is open, and otherwise none (still running, stopped, or no fix list). Every reader uses that function: Review's list, the work page, the Create pull request warnings, the prompts and Overview. Nothing stores a verdict. |
| V2 | A check whose code changed since it ran (I5) is reported as out of date wherever its verdict is shown. |
| F1–F5 | As in review-fixes.md. The Send sheet shows the exact message, editable, before Send. Nothing goes without Send. The work stays in Review. Fixes come only from the report's block. Each send is recorded. |
| V3 | Starting a check takes an explicit menu choice ("Run a check" or Run again). No control that looks like a tag starts a session. |
| V4 | Nothing is posted to GitHub without a click on a control that says so. Comment now, now in ⋯, still posts on that click only. |
| V5 | The selection bar's count is exactly what is ticked, and Clear unticks everything. |
| V6 | Monitor's trend is Sentry's own per-day counts (Observed). It is drawn only when Sentry returned them. |
| V7 | Each review comment sent to Claude shows what became of it: Claude at work or asking, then what its session reported in an `addressed` block (fixed, with the commit; left as it is; a question), whether the fix is on GitHub yet, and, without a report, a way to ask for one. Nothing is guessed from free text. |
| V8 | Unresolved review threads never hold Merge. They are not a merge problem and need no "Merge anyway". The next step asks to address only comments not yet sent to Claude. |
| V9 | Monitor's "What shipped where it first appeared" says when the release is a weak lead, and folds its list: production saw the issue before staging (code reaches production through staging), the stack trace has no frame of the project's code, or nothing shipped then touched a file the stack trace names. |
| V10 | A pull request's rail says what Claude was asked to do for it and what came of it: one line per request (address comments, bring the base branch in, say what became of comments, learn from them), each with its comments' outcomes and the commits made on the branch after it (Observed · git, until the next request). Each request is recorded when it is sent (`prRuns`), and earlier Address requests are rebuilt from where comments went. |

## 5. What changes

### Shared
- `Sheet`, a dialog that closes on Escape and on a click outside it, with its actions at the bottom right.
- `SelectionBar`, which floats at the bottom of the main column while something is ticked.
- `MenuButton`, a button with a `.menu` that closes on Escape and on a click outside it.
- Dark-mode primary buttons use `#0071e3`, so white text on them meets 4.5:1. Text that used `--faint` uses `--muted`.

### Review
- **List:** the columns are Work, **Next step**, Checks and Updated. The Branch and Findings columns go. Next step is worked out by `reviewNextStep`, from a new `GET /projects/:id/review/status`. For each item that endpoint returns its uncommitted count, its commits ahead, and each check's outcome.
- **Work page:** the right rail goes (D3).
  - The header holds the title, a meta line, a Sessions popover, a ⋯ menu (Send back to Work, Close work, Reflect) and Create pull request.
  - Three step tabs replace the two tabs: Changes, Checks and Pull request. Each shows its status.
  - The commit box sits above the uncommitted files, and the files are grouped by folder.
  - Pull request is the old PR form (or the open pull request), plus Monitor's card.
  - Waiting, done and in-PRs states show as banners at the top.
- **Checks tab:**
  - A summary banner when checks are out of date, with Run both again.
  - A heading with a count and the Run a check menu, which replaces the skill chips. Its last item is "Choose which skills appear…".
  - One card per check: a status icon, the skill, its state, an Out of date tag, Run again, and a link to open its session. Then Claude's report (its lead paragraph and More), then its fixes.
  - Your notes use the same rows as fixes.
  - Ticking items brings up the selection bar. Its Send to work session… button opens the Send sheet: one editable message, Reset if you edited it, and where to send.
  - The Passed / Found issues buttons go (D1).

### PRs
- **List:** Mine shows a **Next step** column, written out in full: Address N comments, Push, Fix N failing, Resolve conflicts, Mark ready, Merge, or Waiting on someone. It is worked out by `prNextStep` from the activity GitHub returned and `mergeGate`.
- **Your pull request:** the rail becomes "Before it can merge", a checklist built from `mergeGate`'s inputs:
  - CI, the review, unresolved threads, conflicts or behind, whether everything is pushed (with Push), draft (with Mark ready) and sessions still running;
  - the Merge controls under it;
  - then Sessions.
  
  The uncommitted files (Commit and push) move to the top of the main column. Comments are ticked, and the selection bar offers Address…, which opens a sheet with notes and new session; Learn from these; and Create ticket.
- **Someone else's pull request:** the Checks tab uses the check card. A proposal's main action is Add to review, Dismiss is plain, and Comment now is in ⋯ (D4). In the Your review rail, the explanations move into an (i) popover, the decision becomes a segmented control, "Submitted from here" folds, and Done reviewing moves to the header's ⋯ menu.

### Monitor
- **List:**
  - The tabs sit beside the title.
  - A New / All / Linked scope, a search field, and filter tokens (environment, levels, status, period, sort), each opening a menu.
  - Row checkboxes are visible.
  - Each row's title is split into the exception's name and its message.
  - A mark shows only for Fatal and Warning.
  - A 14-day trend column (D2).
  - Events list production first, in bold.
  - The selection bar has Learn from these…, which opens a sheet.
- **Issue:**
  - The title is the exception's name, with its message under it in monospace.
  - A meta line.
  - The header holds Fix it… (a sheet with notes and where to work), Create ticket, and a More menu: Link a ticket…, Link to work…, Learn from this….
  - How often lists production first.
  - The rail shows Linked and Details.

## 6. Data and API

- `Check.verdict` is removed from the type, and `POST …/checks/:check/verdict` is removed. Old files may still carry the field; nothing reads it.
- `shared/work.ts`:
  - `CheckOutcome`, with `{ state, fixes: { open, total } | null | undefined, stale }`;
  - `checkOutcome(check, report, stale)`;
  - `ReviewStatus`;
  - `reviewNextStep(item, status)`;
  - `prNextStep(activity, local)`.
- Server:
  - `checkReports(p, item)` is shared by `GET …/checks`, `GET …/review/status`, the Create pull request warnings, and `workItemContext`.
  - `reflectPrompt` takes the outcomes.
- Sentry: the list request adds `groupStatsPeriod=14d`. `issueOf` reads `stats['14d']` into the environment's `trend`.

## 7. Tests

- `checkOutcome`: open fixes give issues; all resolved gives passed; no block gives none; unfinished gives none; stale is carried through.
- `reviewNextStep` and `prNextStep`: each branch.
- `GET …/review/status`: uncommitted files and a check's outcome, against the fake Claude's fixes.
- Create pull request: an open fix gives a "has N open fixes" problem; a check without a fix list gives "has no fix list".
- Sentry list: the trend is read from `stats['14d']`.
- The existing verdict tests change to fixes and resolutions.

## 7a. Before building: the screens as they were

Screenshots of the four screens, taken on 2026-12-10, are kept out of the repository. They show company data.

## 7b. Asked for on 2026-12-11

- **PR comments sent to Claude had no feedback loop (V7).**
  - The Address message now asks the session to end with an `addressed` block, by comment link.
  - `GET …/pr/addressed` reads the latest report on each comment from the PR sessions' replies. `POST …/pr/addressed` asks a session that did not say.
  - Each comment card shows the outcome, and the toolbar offers "Resolve N fixed" for fixes that are pushed and still unresolved.
- **Resolving comments must not block Merge (V8).** `mergeGate` no longer counts unresolved threads. The checklist no longer lists them, and `prNextStep` skips comments already sent to Claude.
- **The first-appeared section was misleading (V9).** For one of the person's issues, production first saw it 32 days before staging. The code that raises it had been on both branches for months. The listed merges were only what happened to be live then. See `releaseDoubts`.

- **Each PR session should say what it did (V10).** "PR · Idle · started 1 d ago" did not. The rail's Sessions card became "Claude's work on it", for example:
  - "Address 4 comments" → "3 fixed · 1 left as is · 2 commits";
  - "Merge staging in" → "1 commit".
- **Small requests, the same day.**
  - Resolve is in the selection bar; it resolves the chosen comments that are open threads.
  - The toolbar's explanation is gone.
  - Someone else's pull request shows its age next to its author ("by sam, 1d ago": m under an hour, h under a day, then d).

## 8. Notes on what was built

### Decisions made while building
- **The newest run counts.** When a skill is run again, the newest run is the one counted (`latestChecks`) in the next step, the Create pull request warnings and Overview. Earlier runs stay listed, folded, under "Earlier runs". Without this, a run superseded by a re-run would keep its open fixes counted.
- **Order of the next step.** Checks that are out of date come before open fixes. After fixes are sent, the session commits, and the check then checked older code. "Run the checks again" is the honest next step; "decide on fixes" would not be.
- **Review rereads git on focus.** It reads git again when the window regains focus. Commits and edits made outside Vactory end no session's turn, so before this the page and its list could disagree. This was found in testing.
- **Send sheet: one field.** It has a single editable message, made from the choice, with Reset when edited. The separate "Notes for Claude" field went: the person writes anywhere in the message.
- **Open its work.** On a Monitor issue linked to work that is still open, the header's main button opens that work. "Fix it in new work…" moves to More.

### Deviations from §5
- **Done reviewing** stays at the bottom of the Your review rail, as a quiet link ("Done reviewing: remove its checkout"). It did not move to the header's ⋯ menu, because its confirmation lives with the review state in the rail.
- **Monitor tabs** sit in the filter row under the title, not beside it. `IndexPage` puts the title and lead on their own.

### Verified (2026-12-10)
A scratch Vactory on port 4319 ran the real app with the fake Claude, fake gh, fake Sentry and fake Linear. Everything below was observed in it:

- **Review:**
  - the list's next steps;
  - Changes with grouped files;
  - Run a check from the menu;
  - fixes inside the card;
  - ticking, a comment, and the Send sheet. The session received exactly the sheet's text (F1). F5 was recorded, and the work stayed in Review (F3).
  - a commit made outside Vactory: the Out of date tag and banner after a reload, and the list's "Run the checks again";
  - Create pull request, stopped with the derived reasons, then Create anyway.
- **PRs:**
  - Mine's next step;
  - the merge checklist with CI, review, threads and conflicts;
  - ticking comments, and Address with the merge-the-base note;
  - someone else's pull request: Run a check, the proposal, ⋯ › Comment now present, Add to review into the drafts, and the card saying what became of it.
- **Monitor:**
  - the list's split titles, Fatal and Warning marks, events with production first, trend bars, ticking and the selection bar;
  - the issue page: title and message, Fix it… sheet, More menu, the rail.
- **Overview:** the Review card's next step.

### Not verified
- Light theme beyond three screens. Review › Changes, the Monitor list and your pull request were looked at in light mode; the rest only in dark.
- Narrow windows (the container queries).
- Learn from these, and Merge, were not run from the new layouts. Their server calls are unchanged.
