# Plan: Fixing what checks find, from Review's Checks tab

Status: requested by the person on 2026-12-10; decisions in §2. Built 2026-12-10, uncommitted. Notes on what was built are in §7.
Read this whole file, `README.md` ("Worktrees and Review"), `docs/plans/review-phase.md` §4 (I1–I9), `docs/plans/board-and-merge.md` (B1–B8, B-D12) and `~/.claude/CLAUDE.md` before changing code.

## 1. Why

Checks lived in a narrow card in Review's side bar. Acting on a check took several steps:
1. **Found issues** copied the whole report into a finding.
2. **Send back to Work** sent a note and the findings the person ticked.
3. The work left Review.

The person asked for a Checks tab like the one on a pull request's page. Instead of proposing comments, a check should propose fixes. The person selects which fixes to do, adds comments, and adjusts what is sent to the session. The goal is an easy way to fix the things checks come back with.

## 2. The person's decisions (2026-12-10)

| Question | Decision |
|---|---|
| Where is the work while the session fixes? | **It stays in Review**, like Address in PRs. *Send back to Work* stays for bigger rework. |
| What about Findings (the person's own review notes)? | **They join the fix list.** The Checks tab lists the checks' fixes, then the person's notes, ticked from both. The Findings card leaves the side bar. Create ticket and Improve the system are on every fix and note. |

## 3. Invariants

| # | Invariant |
|---|---|
| F1 | The session receives exactly the message the person saw and edited, sent as it is. |
| F2 | Only the fixes and notes the person ticked go in it, and nothing is sent without their Send click. |
| F3 | Sending fixes leaves the work in Review and the ticket where it is (B-D12). Checks whose code changed say so, as before (I5). |
| F4 | A check's fixes come only from the last valid `fixes` block of its reply (*Reported by Claude*). A missing or invalid block gives none, never guessed ones. |
| F5 | Each fix sent is recorded on its check (its key, the session, the time), and each note sent on its finding. |

## 4. What it does

- Review's main column has two tabs, **Changes** and **Checks**. The side bar keeps:
  - the pull request
  - Send back to Work
  - Close work
  - the sessions
  - Reflect
- A check is asked to end with a `fixes` block. Each entry has `path`, `line`, `severity`, `problem`, `fix` and `details`; `[]` means nothing to fix.
- Each fix shows its severity, place, problem, fix and **Details**. The person can:
  - tick it;
  - add a comment, which goes with it.
- Each note is ticked and commented on the same way.
- **Found issues** records only the verdict now.
- Ticking shows the composer. It holds notes for Claude and the message. The message is made from the choice (`fixMessage`):
  - notes first;
  - then a numbered list of what was chosen;
  - the switch-branch caveat for work in the project's folder;
  - a closing ask for what changed and how it was verified.

  The message refills as the choice changes until the person edits it; after that, **Rebuild from the choice** refills it.
- **Send to the session** sends the message. It goes to the work session, resumed, or with *In a new follow-up session instead* (or when there is none) to a new follow-up session in the checkout, which is listed as started in Review.
- **Create ticket** and **Improve the system** on a check's fix first record it as a finding with its `fixKey`, once. A note's own finding is used as it is.

## 5. Data and API

- `Check.sent?: { key, sessionId, at }[]`
- `Finding.sent?: { sessionId, at }[]`
- `Finding.fixKey?` (a recorded fix is kept out of *Your notes*)
- `CheckReport.fixes?: Fix[] | null`
- `GET …/work/:item/checks`:
  - the excerpt is the reply without its block, up to 30,000 characters;
  - `fixes` come only from a finished reply, each with a key: 12 hex characters of the sha256 of `[path, line, problem]`.
- `POST …/work/:item/findings` takes `fixKey`, and needs `checkId` with it. A fix is recorded at most once.
- `POST …/work/:item/fixes` takes `{ text, fixes: [{ checkId, key }], findings: [id], newSession }`.
  - It is refused when:
    - the work is not in Review;
    - the text is blank;
    - a check is unknown;
    - a note is not open;
    - the checkout is gone.
  - It returns `{ item, sessionId }`.
- `shared/fixes.ts`: `parseFixes`, `withoutFixes`, `fixMessage`, and `folderBranchNote`, which Address in PRs now shares.

## 6. Tests

- `test/fixes.test.ts`:
  - which block counts, invalid blocks, bounds and paths (F4);
  - the message's shape, and the branch caveat for the folder only.
- `test/work.test.ts`, "F1–F5":
  - the check asks for and reports keyed fixes, and its excerpt has no block;
  - refusals send nothing;
  - the session's last message equals the edited text (F1);
  - the phase stays Review and nothing is written to Linear (F3);
  - `sent` is recorded on the check and the note (F5);
  - a new follow-up session is listed as started in Review;
  - a fix is recorded once as a finding;
  - work sent back to Work is refused.
- `test/fake-claude.mjs` answers a prompt that asks for a `fixes` block with `$FAKE_CLAUDE_FIXES`.

## 7. Notes on what was built

- The API tests are in `test/work.test.ts`, next to the check tests whose harness they use, not in a file of their own.
- The skills list Reflect uses was loaded by the old Checks card. Reflect now loads it itself, since the Checks tab may never open.
- Tried in the browser on 2026-12-10 with a scratch project and the stand-in Claude:
  - ran a check and ticked one fix and one note;
  - commented, edited the message and sent it;
  - the new follow-up session's first message equaled the edited text exactly;
  - the work stayed in Review, and both items say *Sent to session*;
  - Create ticket on a fix recorded it once and opened the new-ticket form, which was discarded, not created.

## 8. Out of scope

- Dismissing a fix.
- Asking a check from before this for a fixes block without running it again.
- Fixes in PRs: Address stays as it is.
