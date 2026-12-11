# Plan: your own review of the code, in Review › Changes

## Context
In Review, the person wants to read the work's code themselves, put notes on lines (or general notes), collect them in a list, tick some, and send them to a Claude Code session to fix. Today:
- "Your notes" exist only in the Checks step.
  - They are findings with `source: 'human-review'`.
  - They have no line and can't be edited or deleted.
  - Their file picker offers committed files only.
- The Changes step shows raw diffs with nothing to pick.

Decisions made (2026-12-11):
1. The review lives in the **Changes** step.
2. Sending defaults to **a new session**.
3. Notes can go on **any line**, not only changed ones.

The same notes also appear in Checks' "Your notes", so they can go out together with check fixes. The work stays in Review after sending.

## Invariants
- **N1 — exact quote.** A note's quote is exactly the file's lines when it was written, as the page showed them. The server reads the quote; the page never sends it.
- **N2 — shown on its line only while true.** A note shows under its line only while every quoted line still matches. Otherwise it is listed with its file as "Lines changed since you wrote this".
- **N3 — one data model.** Both steps read `item.findings`, build what they send with one helper, and record `sent` through the existing `/fixes`.
- **N4 — fixed location.** `lines` requires `file`, and nothing can change a note's file or lines after it is created.
- **N5 — the work stays in Review.** Sending uses only `/fixes`, never send-back.
- **N6 — `ReviewOthers` unchanged.** Every new `DiffLines` prop is optional and that screen passes none.

## Steps

### 1. Data (`shared/work.ts` `Finding`, plus a new `shared/notes.ts`)
- Add to `Finding`:
  `lines?: { side: 'LEFT' | 'RIGHT'; line: number; startLine?: number; quote: string[] }`
  `file` stays the path; existing readers of it keep working (Checks, `sendBackPrompt`, `newTicketsApi`, Improve evidence). Labels come from `placeLabel({ path: file, ...lines })` (`shared/prReview.ts`).
- `shared/notes.ts` holds pure helpers used by both server and client:
  - `fileLines(text)`, the same line splitting as `fileAt`;
  - `quoteOf(lines, start, end)`, capped at 50 lines of 500 characters;
  - `anchorState(lines, textAt) → 'holds' | 'changed' | 'unknown'`;
  - `notePlace(rows, from, to)`: a range on the new file. It is on the old side only when the drag covers removed rows only. Hunk rows give `null`.

### 2. Server
- **`server/git.ts`**
  - Make `to` optional in `nameStatus`, `changedFiles` and `diffFile`. Without it they compare the merge-base with the working tree.
  - Add `addedDiff(lines)`, which writes `@@ -0,0 +1,N @@` plus `+` lines for untracked files. Today's `gitDiff` output for those has no hunk header.
- **`server/review.ts` — new `workFiles(p, item)`** returns `{ root, mb, current: 'worktree' | sha, files }`.
  - `current` is the working tree for a worktree, or for the project folder with the work's branch checked out. Then `files` = `changedFiles(root, mb)` plus untracked files.
  - Otherwise `files` is the committed range, read at `itemHead`.
  - This puts the `workApi.ts:286` folder rule in one place.
- **`server/workApi.ts`**
  - `GET …/changes`: add `all: RangeFile[]`. `files` keeps its committed meaning, because `changesStep` and `hasChange` read it.
  - `GET …/diff?all=1`: the file's diff from the merge-base to the current version, for paths in `all` only.
  - New `GET …/work/:item/file?path=` → `{ lines }` of the current version.
    - Reads through `resolveInside` (working tree) or `fileAt` (`server/git.ts:365`, for a commit).
    - Answers 404 when the path is not in `all` or the file was deleted, and 409 for binary or oversized files.
  - `POST …/findings`: accept `lines: { side, line, startLine?, seen: string[] }` under `.strict()`, so a `quote` from the page is refused.
    - Only allowed for `human-review` notes whose `file` is in `all`.
    - A LEFT note on an added or untracked file is refused.
    - The server reads the side's version: the merge-base blob for LEFT, at `RangeFile.from` for renamed files.
    - It checks the range (`1 ≤ startLine ≤ line ≤ length`, at most 1000 lines).
    - It compares `seen` with what it read, answering 409 "The file changed since the page read it" on a mismatch, then stores `quoteOf(…)`.
  - `PATCH …/findings/:id`: `{ status?, text? }`. `text` only for `human-review` notes; `file` and `lines` can't change.
  - New `DELETE …/findings/:id`: only for `human-review` notes that were never sent and have no observation. Otherwise 409 "Mark it not fixing instead".

### 3. Message (`shared/fixes.ts`)
- `ChosenFix` gains `startLine?`, `old?: true` and `quote?: string[]`.
- The location reads `a.ts:10–12`, plus "(removed lines)" for the old side.
- Under the note: "The lines when I wrote this:" in a fence one backtick longer than the longest backtick run in the quote. At most 20 lines, then "… N more lines".
- A note without `lines` produces exactly today's text.

### 4. `DiffLines` (`src/components/DiffView.tsx`)
- New optional props: `onPickShown?(from, to)`, `belowShown?(line)` and `pickedShown?`.
- When set, lines revealed by "show more" or the whole-file view (`more(…)`) get the `+` button (drag within one revealed stretch) and the space under them.
- `ReviewOthers` passes none of these, so its behaviour is unchanged.

### 5. Client
- **Shared editor.** Move `DraftEditor` (`src/components/prs/ReviewOthers.tsx`) into `src/components/CommentEditor.tsx` with a `placeholder` prop. `ReviewOthers` passes its current text.
- **Exports from `src/components/review/ReviewChecks.tsx`:**
  - `useChoice` and `NoteRow`;
  - `notePick(finding)`, the one builder of a note's `ChosenFix`;
  - `SendSheet` with `prefer: 'new' | 'work'`. Checks keeps `'work'`; Changes uses `'new'`.
- **New `src/components/review/ChangeNotes.tsx`:**
  - **`ChangeNotes`**, the "Your notes" card at the top of Changes:
    - open `human-review` notes, each with its location label and first quoted line; clicking it opens the file and scrolls to the note;
    - "+ General note";
    - ticks, a `SelectionBar` with "Send to a new session…", and `SendSheet prefer="new"`.
  - **`ChangeFile`**, one file from `all`:
    - an "uncommitted" tag when the file has uncommitted changes;
    - `DiffLines key={git.head + git.tree}`, so it reloads after Claude edits (`/changes` already computes `tree`, `server/workApi.ts:264`); a whole-file toggle; a file-note button;
    - a `loadFile` promise cached per version, which also feeds `anchorState` for notes outside the diff rows;
    - a `NoteCard` (text, location, Edit, Delete or status menu) under each line whose quote still holds;
    - above the diff: file notes, notes whose line is hidden ("line N · Show"), and changed notes with their quote.
- **`ChangesTab` order** (`src/components/review/ReviewWorkspace.tsx:352`):
  1. errors;
  2. `ChangeNotes`;
  3. `UncommittedFiles` (unchanged, for committing);
  4. "Changed · N files" from `all`, replacing the Committed card;
  5. Commits.
- **Checks' `YourNotes`:** uses `notePick`, shows location labels, and its file picker lists `changes.all`.
- **`src/lib/store.ts`:** `addFinding` takes `lines`; add `editFinding` and `deleteFinding`.

## Tests
- **New `test/notes.test.ts`:**
  - `quoteOf` caps;
  - `anchorState`: holds; one quoted line edited → changed; a line inserted above → changed; text missing → unknown;
  - `notePlace`: removed rows only → old side; mixed rows → new side, ordered; a hunk row → `null`.
- **`test/fixes.test.ts`:** range label, quote cap, old-side wording, fence longer than backticks in the quote. The existing exact-text case still passes unchanged.
- **`test/work.test.ts`, the change:**
  - `all` lists committed, modified and untracked files;
  - `diff?all=1` for a committed-then-edited file;
  - an untracked file's diff starts `@@ -0,0 +1,`;
  - `/file` returns the working tree and refuses `../x` and paths outside the change;
  - project folder with another branch checked out: `all` equals `files`, and `/file` returns the branch version.
- **`test/work.test.ts`, findings:**
  - the stored quote equals the file's text, and stays the same after the file changes;
  - refused: a `quote` in the body, a stale `seen` (409), a range past the end, an old-side note on an added file, `lines` without `file`, a file outside the change;
  - an old-side note quotes the merge-base text;
  - PATCH `text`; DELETE refused after sending;
  - `/fixes` with `newSession: true` starts a follow-up session in the worktree with exactly the text, the phase stays `review`, and `sent` is recorded.
- **Falsification:** each invariant N1–N5 has at least one case above that fails if it is broken. N6 is checked by hand in PRs › Open PRs.

## Notes on what was built (2026-12-11)

- **`DiffLines` also reports the unchanged lines it shows** (`onShown`). Without it, a note on a revealed line showed twice: under its line, and in the list above the diff.
- **A note goes under the last line of its range.** Notes whose lines are not in the diff, and not revealed, are listed above the diff with "Show the whole file".
- **The same row everywhere.** The list in Changes and the notes under lines use Checks' `NoteRow`, so a tick in one place is a tick in the other. Edit and Delete are in its ⋯ menu; Delete only for a note nothing was done with yet.

### Verified
- Tests:
  - `test/notes.test.ts` (new);
  - `test/fixes.test.ts` (range, quote, fence, removed lines);
  - `test/work.test.ts`, "Your notes on the code": the whole change, `/file`, notes on lines and every refusal, sending to a new session.
- Falsified: with the server's check of the lines the page showed turned off, the stale-lines case fails.
- In a scratch Vactory, driven in headless Chrome:
  - notes on a changed line, a dragged range, a removed line, a revealed unchanged line, a whole file, and a general note;
  - after an edit on disk, the note on that line moves to "Lines changed since you wrote this";
  - ticking two and sending: the sheet chose a new follow-up session, the session's first message was exactly the sheet's text, and the work stayed in Review;
  - Checks' "Your notes" lists the same notes as sent.

### Not verified
- Reviewing someone else's pull request (Open PRs) was not looked at by hand after `DraftEditor` became `CommentEditor`. Its tests pass.
- Light theme, and narrow windows.
