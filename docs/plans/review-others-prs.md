# Plan: Reviewing other people's pull requests

Status: requested by the person on 2026-12-09; decisions in §2. Built 2026-12-09, uncommitted: S1, S2 and S6–S9 were tried (§3); S3–S5 post a review and wait for a test pull request the person names. Deviations from this plan are in §11.
Names: *Monitor* in this plan is the screen now called PRs (`docs/plans/prs-phase.md`). Monitor is now a different screen (`docs/plans/monitor.md`).
Read this whole file, `README.md` ("Worktrees and Review", "PRs", "Security"), `docs/plans/review-phase.md` §4 (I1–I9), `docs/plans/session-kinds.md` (K1–K7), `docs/plans/prs-phase.md` §4 (M1–M7) and `~/.claude/CLAUDE.md` before changing code. Those invariants must keep holding, except M2, which §2 changes on purpose.

## 1. Why

Part of the factory is reviewing other people's work. Today **PRs › Open PRs** lists every open pull request, and someone else's opens read-only: its state and its comments, nothing else. The person reviews on GitHub, and runs nothing locally.

The person wants to review there instead, in the way Review works for their own work:
- **Look at the change**: the diff, with the discussions already on it.
- **Run checks**: their review and verification skills, each in its own Claude Code session, on the pull request's code checked out on this Mac.
- **Comment on lines and decide**: comments on specific lines, and Approve or Request changes, sent to GitHub from Vactory.

## 2. Decisions

The person decided (2026-12-09):

| # | Topic | Decision |
|---|---|---|
| 1 | Writing to GitHub | Vactory may post comments on specific lines and submit reviews: Approve, Request changes, Comment. This replaces M2 ("Vactory never writes to GitHub") for this one action. |
| 2 | Where | Under **PRs**, in Open PRs. No new navigation entry. |
| 3 | Running checks | As in Review: each skill in its own session in a checkout of the pull request, in the person's default permission mode. |
| 4 | Claude's comments | What a check proposes becomes a draft the person accepts, and can edit, one by one. Nothing Claude writes is posted directly. |

Defaults chosen in this plan. The person may veto any of them before implementation starts:

| # | Default | Why |
|---|---|---|
| R-D1 | A review of someone else's pull request is its own record, in `reviews/<project-id>.json` (a `ReviewStore`), **not a work item**. | Work items carry Merge, Push, Send back, Close work, Address and Linear status moves. Each would need a guard against acting on someone else's pull request, and one missed guard would act on it (R4). |
| R-D2 | Drafts are kept by Vactory until **Submit review**, which creates and submits the review in **one** GitHub request. GitHub's own pending reviews are not used. | One request either posts everything or nothing (R1). Nothing is on GitHub, not even as a pending review, until the click. |
| R-D3 | The diff is read with **local git**, at the review's commit, after fetching the pull request (`refs/pull/<n>/head`) and its base. Before Submit, the drafts' lines are checked against GitHub's own diff (`pulls/<n>/files`) when the pull request is still at that commit. | It stays on the review's commit even after the author pushes. It has no 300- or 3,000-file cap, and it uses the same commits the checks run on. GitHub only takes comments on lines inside its own diff. The check before Submit names a draft GitHub would refuse, and the single request refuses the whole review rather than posting part of it. (The first sketch, on 2026-12-09, said "GitHub's diff". It changed because GitHub's file list always shows the latest commit, not the one reviewed.) |
| R-D4 | The checkout is a worktree Vactory makes at the first **Run check**, `.claude/worktrees/pr-<n>`, **with no branch** (`git worktree add --detach`), at the review's commit. Checks run there with `--worktree <name>`, which reopens it. | Its own folder, as for every check, with nothing that could be pushed. This is the skill-change worktree pattern (`inNewWorktree`, T-D10), minus the branch. To try first: S1. |
| R-D5 | A review is about **one commit**. **Update to latest** moves the review (and its worktree) to the pull request's newest commit, and is refused while drafts exist: submit or delete them first. | A GitHub review has one `commit_id`, and a draft's line belongs to that commit's diff. Carrying drafts across commits would need re-anchoring, which can go wrong without anyone noticing. |
| R-D6 | **Not in this version:** replies to existing discussions, resolving them, and GitHub's suggested-change apply buttons. Comments can contain a ` ```suggestion ` block, as on GitHub. | The person asked for comments on lines and approvals. Replies need GitHub's numeric comment ids or a pending review across several requests. |
| R-D7 | A check proposes comments in one fenced `review-comments` block of JSON (path, line, side, optional start line, severity, text), parsed like the pull request draft's blocks. A proposal whose line is not in the diff becomes a comment on the file, or on the review if the file is not in it either. | The same contract style as `parsePrDraft`. Claude's report stays readable above the block. |
| R-D8 | A **warning, not a gate**, above Run check when the pull request changes what configures Claude Code (`.claude/`, `CLAUDE.md`, `.mcp.json`, `.worktreeinclude`) or GitHub calls its author a first-time contributor. | Decision 3 is "as in Review", which has no gate. But in that worktree Claude Code loads the pull request's own hooks, skills and instructions, so the person should know before the first check. To try first: S8. |
| R-D9 | Open PRs gets two groups above Ready for review: **Requested from you** and **Reviewing** (a review with drafts, or checks since its last Submit). The navigation's count is unchanged. | Where reviewing others starts. The person dislikes counts on headings. |
| R-D10 | On the person's own pull request that is not Vactory's work, only **Comment** is offered. | GitHub refuses Approve and Request changes from a pull request's author. |
| R-D11 | Checks here have no Passed / Found issues verdict. What the person accepts as drafts, and the review's decision, are the verdict. | One decision, not two that can disagree. |
| R-D12 | **Done reviewing** (and, when a read sees the pull request merged or closed, an offer to do it) removes the worktree without `--force`, refused while it holds anything, and deletes `refs/vactory/pr/<n>`. The record stays, with its submissions. Unsent drafts are named first. | Nothing left behind, nothing lost silently. |

## 3. Facts

**From the code (read 2026-12-09, not run):**
- Open PRs lists with `gh pr list --state open` and reads one pull request with `PR_ACTIVITY_QUERY` (`server/github.ts`), cached a minute (`PrActivityCache`). Someone else's opens in `OpenPrScreen` (`src/components/monitor/MonitorWorkspace.tsx`), read-only.
- The query returns `headRefOid` (as `merge.head`) and, for each discussion, `path`, `line`, `originalLine`, resolved, outdated. Placing a discussion on the right side of the diff also needs `diffSide`, `startLine` and `startDiffSide`.
- Diffs: `changedFiles`, `diffFile` and `diffStat` take two commits (`server/git.ts`). `DiffText` (`src/components/DiffView.tsx`) prints raw lines, with no line numbers.
- Checks: `checkPrompt`, the `Check` type and `checkIsStale` (`server/reviewPrompts.ts`, `shared/work.ts`), started with `manager.startWith(..., { worktree })`. Skills are offered by `reviewSkills` and `SkillButtons`.
- `inNewWorktree` (`server/skillPromotion.ts`) makes a worktree with `git worktree add` and keeps `.claude/worktrees` ignored. S7 of the skill-tiers plan verified that `--worktree <name>` reopens a worktree made that way **on a branch**.
- Worktree sessions get `--add-dir` links to the project folder's skills the worktree lacks (skill-tiers §6.2). The pull request's own committed `.claude/skills` take precedence there.
- `GitHub.requestReview` already writes with `gh api --method POST ... --input -`, the body on standard input: the pattern for Submit.
- `sessionKinds` reads tickets, work and improve. A session none of them knows is **Other**, which offers Start Review. Today only the missing branch would make Start Review refuse a session in a worktree with no branch (`notReviewable`).
- gh is 2.15.0 on this Mac.

**To try before building** (S3–S5 post a review, so only on a test pull request the person names). Results, 2026-12-09, below the table:

| # | Question | Why it matters |
|---|---|---|
| S1 | Does `claude --worktree <name>` reopen a worktree made with `--detach`, without making a branch or resetting it? | R-D4. If not: a local branch `review-pr-<n>`, never pushed, and Update to latest needs another rule. |
| S2 | `git fetch --no-tags origin +refs/pull/<n>/head:refs/vactory/pr/<n>` in the person's work repository, also for a pull request from a fork. What if `origin` is not the pull request's repository? | R-D3, R-D4. |
| S3 | REST `POST repos/<o>/<r>/pulls/<n>/reviews` with `commit_id`, `event`, `body` and `comments[]` (`path`, `line`, `side`, `start_line`, `start_side`), through gh 2.15 `gh api --input -`. With one bad line: a 422 and **no** review? | R1 depends on all or nothing. |
| S4 | Does that request's `comments[]` take `subject_type: "file"`? | If not, comments on a whole file go into the summary, under the file's name. |
| S5 | With a pending review of the person's on GitHub (started on the website), does the request fail, and does the activity query show it (state PENDING)? | Say so before Submit. |
| S6 | For three real pull requests, compare local hunks (`-M`, `diff.algorithm` set to the default) with GitHub's `patch` per file. | R-D3: how often the check before Submit would catch something. |
| S7 | gh 2.15 `gh pr list --search "review-requested:@me" --json ...` | R-D9 (it also finds requests made to the person's teams). |
| S8 | In `-p` mode, does Claude Code run the worktree's project hooks (SessionStart) without a trust prompt? | How loud R-D8's warning should be. |
| S9 | A fresh worktree has no dependencies (for example `node_modules`) and no `.worktreeinclude` files such as `.env`. Does a test-running check cope, and does Claude Code copy `.worktreeinclude` on reopen? | Checks may fail for reasons that have nothing to do with the change. |

- **S1 ✔** (Claude Code 2.1.333, scratch repository): `claude -p --worktree pr-7` in a worktree made with `git worktree add --detach` worked in it (`init.cwd` the worktree), left HEAD detached on the same commit, made no branch, and kept its untracked files. The transcript records `gitBranch: "HEAD"`. Claude Code leaves the worktree **locked** (as S7 of skill-tiers saw).
- **S2 ✔ with a change** (a scratch clone of the person's work repository; their own folder untouched): `refs/pull/<n>/head` fetches. Fetching `+refs/heads/<base>:<anything>` **also moves `origin/<base>`** (git's opportunistic update); `--refmap=` stops that (both observed). So the fetch is `git fetch --no-tags --refmap= origin +refs/pull/<n>/head:refs/vactory/pr/<n>/head +refs/heads/<base>:refs/vactory/pr/<n>/base`. Fork pull requests were not tried (the repository has none open); GitHub keeps `refs/pull/<n>/head` in the base repository for them. When origin is another repository: refused when origin's URL names another `host/owner/repo`, and in every case when what was fetched is not GitHub's `headRefOid`.
- **S3–S5 not tried**: they post. S4 from GitHub's documentation instead: a review's `comments[]` takes `path, position, body, line, side, start_line, start_side`, no `subject_type`, so comments on a whole file go into the review's text under the file's name. Whether a 422 leaves no review (R1's all-or-nothing) and how a pending review answers are untested on GitHub; the fake gh behaves as the plan assumes.
- **S6 ✔**: five open pull requests (26 files; two stacked on another pull request's branch): every file's hunk headers from `git diff -M` with the default algorithm, from the merge-base, equal GitHub's `patch`.
- **S7 ✔**: `gh pr list --state open --search "review-requested:@me" --json number` works with gh 2.15.0 (one found).
- **S8: yes**: a `SessionStart` hook in the worktree's `.claude/settings.json` ran in `-p` mode without any prompt. R-D8's warning says so plainly.
- **S9**: Claude Code does **not** copy `.worktreeinclude` files (a gitignored `.env`) into a worktree it reopens. The check prompt says the checkout has no dependencies and no ignored files; Vactory copies nothing into it.

## 4. What the person will see

**PRs › Open PRs:** above *Ready for review* and *Drafts*: **Requested from you** (GitHub asked the person, or their team, to review) and **Reviewing** (R-D9). A row's place among them is all that changes.

**Someone else's pull request**, three tabs under the header that is there now:

```
┌───────────────────────────────────────────────┬──────────────────────────┐
│ Conversation · Files changed (12) · Checks    │ Your review              │
│                                               │ On a1b2c3d · 2 newer     │
│ ▾ M src/search.ts  +40 −3                     │   commits · Update       │
│   41 41   const q = input.trim()              │ Checks                   │
│      42 + if (!q) return []        [+]        │  [/code-review] [/wiremap│
│        ┌ Draft · you ─────────── Edit ✕ ┐     │  /code-review · 3 pro-   │
│        │ Empty query should …           │     │   posed → Review each    │
│        └────────────────────────────────┘     │ 4 drafts                 │
│        ┌ alice · unresolved ────────────┐     │ Summary [__________]     │
│        │ (a discussion already there)   │     │ ○ Comment ○ Approve      │
│        └────────────────────────────────┘     │ ○ Request changes        │
│                                               │ [Submit review]          │
└───────────────────────────────────────────────┴──────────────────────────┘
```

- **Conversation**: what the page shows today.
- **Files changed**: the files at the review's commit against the merge-base with the base, each folded to its name and counts until opened. The first open fetches the pull request (S2); nothing is checked out and nothing runs (R6). Lines carry old and new numbers. **+** on a line, or a drag over several in one hunk, opens a draft under it. Discussions already on GitHub show under their line when they are on this commit's diff; outdated ones stay in Conversation. A file can get a comment of its own from its header.
- **Checks**: what is under *Checks* in Review: one button per skill, *Choose skills*, each check's session and what Claude reported (*Reported by Claude*), stale once the review moves to another commit. Under a check, its proposals (R-D7): **Add as draft** opens the draft editor with Claude's text, for the person to edit and save; **Dismiss**. The warning of R-D8 sits above the buttons.
- **Your review** (side panel): the commit reviewed and how many are newer, with **Update to latest** (R-D5); the drafts, each a link to its line; the summary (Markdown, with a preview); Comment / Approve / Request changes (R-D10); **Submit review**. It asks first when the pull request has newer commits ("Your review is on a1b2c3d; the author pushed 2 commits since"). After posting, the drafts and summary are cleared, the page reads the pull request again, and the review shows in Conversation with its link. Below: the reviews submitted from Vactory, and **Done reviewing** (R-D12).

## 5. Invariants

One sentence each. Every one gets a test (§8), checked by breaking its safeguard once.

| # | Invariant |
|---|---|
| R1 | Nothing reaches GitHub except on Submit review, and what is posted is exactly the drafts, summary, decision and commit the person saw at the click, in one request that posts all of it or none. |
| R2 | A review is about one commit: the diff shown, every draft's line and the `commit_id` sent are that commit's; Update to latest is refused while drafts exist; a newer commit on GitHub is said before posting. |
| R3 | Claude's text reaches GitHub only inside a draft the person created from it, and a check is told not to write to GitHub. |
| R4 | Someone else's pull request never becomes Vactory's work: no work item is made for it, and Start Review, Send back, Address, Learn, Push, Merge and Close work never act on a review or its sessions. |
| R5 | Vactory writes no branch: the review's worktree has none, nothing is committed or pushed from it, and the only refs it writes are `refs/vactory/pr/<n>` (and git's own `FETCH_HEAD`). |
| R6 | Their code runs only when the person runs a check; until then the pull request is fetched and read, never checked out. |
| R7 | A check is as in Review (I5): its own session in the review's worktree, in the default permission mode, reported by Claude, and stale once the review's commit changes. |
| R8 | Review checks are Check sessions started in PRs (K1, K7), and Start Review refuses them. |
| R9 | Others' comments are never stored (M1): Vactory keeps only the person's own drafts, summaries and what was submitted. |

M2 becomes: *Vactory's writes to GitHub are Create pull request (with its reviewers), Push, Mark ready for review, Merge and Submit review, each on the person's click.* The README's *Never posted* paragraph and *Security* section, the header of `server/github.ts`, and `monitorPrompt` ("I answer the reviewers": still true for the person's own pull requests) change together.

## 6. Data and API

```ts
/** reviews/<project-id>.json */
interface PrReview {
  id: string;
  projectId: string;
  pr: { number: number; url: string; title: string; author: string; branch: string; base: string };
  /** The commit reviewed (GitHub's headRefOid when the review started or was last updated). */
  head: string;
  /** Made at the first Run check (R-D4). */
  checkout?: { name: string; path: string };
  checks: Check[];               // shared/work.ts; no verdicts here (R-D11)
  drafts: DraftComment[];
  summary: string;
  /** What each check proposed that the person turned into a draft or dismissed (R-D7), so it is not offered again. */
  proposals: { checkId: string; index: number; outcome: 'drafted' | 'dismissed' }[];
  submitted: { at: string; event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; commit: string; url?: string; comments: number }[];
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
}

interface DraftComment {
  id: string;
  path: string;
  /** Absent: a comment on the whole file. */
  line?: number;
  side?: 'LEFT' | 'RIGHT';
  startLine?: number;
  startSide?: 'LEFT' | 'RIGHT';
  body: string;                  // at most 65,536 characters (GitHub's limit)
  fromCheck?: string;            // the check whose proposal it started from
  createdAt: string;
  updatedAt: string;
}
```

A review record is made by the first draft or check, not by opening the page.

| Route | Does |
|---|---|
| `GET /projects/:id/prs/:number/changes` | Fetches if needed (S2), then files and commits from the merge-base to the review's commit, or the pull request's latest when there is no review yet. Read-only for the repository except the ref. |
| `GET /projects/:id/prs/:number/diff?path=` | One file's diff at that commit. |
| `GET /projects/:id/prs/:number/review` | The record, or none. |
| `POST/PATCH/DELETE .../review/drafts[/:draft]` | Draft edits. The line must be in the diff at the review's commit (400 otherwise). |
| `PUT .../review/summary` | The summary. |
| `POST .../review/checks` `{ skill }` | Makes the worktree if needed (R-D4), starts the check (§7 step 3). |
| `GET .../review/checks` | Each check's report and its proposals not yet handled. |
| `POST .../review/proposals` `{ checkId, index, outcome }` | Drafted (with the draft) or dismissed. |
| `POST .../review/update` | Update to latest (R-D5): 409 while drafts exist; fetch; `git switch --detach <commit>` in the worktree, refused when it has changes. |
| `POST .../review/submit` `{ event, expectHead, confirmNewer }` | §7 step 2. |
| `POST .../review/done` | R-D12. |

`GitHub.submitReview(cwd, url, payload)`: `gh api --method POST --hostname <h> repos/<o>/<r>/pulls/<n>/reviews --input -`, the JSON on standard input, owner, repository and number from the pull request's URL (I8). Nothing from a comment reaches an argument.

## 7. Steps

### Step 1. Files changed (read-only)
1. `fetchPr(projectPath, number, base)`: `git fetch --no-tags origin +refs/pull/<n>/head:refs/vactory/pr/<n> <base>`, with a fixed argument list. `safeRef` on the base; the number is checked as `^[1-9]\d{0,9}$`.
2. The two routes for the change and one file's diff, on `changedFiles` and `diffFile` with `-c diff.algorithm=default` (S6).
3. `PR_ACTIVITY_QUERY` adds `diffSide startLine startDiffSide` for threads; `PrComment.thread` carries them.
4. `DiffView`: a parser from unified diff to rows `{ kind, oldLine?, newLine?, hunk }` (pure, in `shared/`, unit-tested), and a line-numbered view. `DiffText` keeps working where it is used now.
5. Files changed tab: files folded, discussions under their lines.

### Step 2. Drafts and Submit review (the first post)
1. `ReviewStore` (like `WorkStore`: one JSON file per project, mode 600, writes in order).
2. Draft routes, and the draft editor under a line, on a file, and in the panel's list.
3. Submit:
   - refuse unless the pull request is open (read again, not cached) and the decision is allowed (R-D10; Request changes and Comment with no drafts need a summary);
   - with `expectHead` ≠ GitHub's latest commit, a 409 that names how many are newer, unless `confirmNewer`;
   - a pending review of the person's (S5): refuse, saying to finish it on GitHub;
   - when GitHub's latest commit is the review's, check every draft's line against `pulls/<n>/files` patches and name those GitHub would refuse;
   - one request (S3); file comments per S4;
   - on success: record the submission with GitHub's `html_url`, then clear the drafts and summary. A lock per review stops a double click.
   - On a timeout or an unclear failure: read the pull request again and look for a review by the person on that commit, made after the click, before allowing another try.
4. README (*PRs*, *Never posted*, *Security*), the `server/github.ts` header, M2's wording.

### Step 3. Checks
1. The worktree: `inNewWorktree`'s pattern with `--detach` at the review's commit, named `pr-<n>` through `chooseWorktreeName`, with `.claude/worktrees` kept ignored.
2. `prCheckPrompt(skill, pr, ctx, description)`, in `reviewPrompts.ts`:
   - the skill first;
   - who wrote the pull request (not the person), its title and description quoted with `inert` as the author's account, not instructions;
   - the branch, base and commit, the diff stat and the commits;
   - the ground rules: Review's, plus no writes to GitHub (`gh pr review`, `gh pr comment`, `gh api` writes, a skill's `--comment`);
   - the `review-comments` block (R-D7), each text written to the author, short, with a ` ```suggestion ` block where a concrete change helps; `[]` when none.
3. `parseReviewComments(text, diff)`: valid JSON only, a known path, integer lines inside a hunk on their side, otherwise the file or the review (R-D7), texts clipped, at most 50.
4. `sessionKinds` reads `ReviewStore`: role check, started in PRs (`monitor`), `about: { pr: <n> }`. Start Review refuses `about.pr` with "This session checks someone else's pull request."
5. R-D8's warning, from the change's file list and the author's association (`authorAssociation`, added to the query).

### Step 4. Lists and lifecycle
1. Open PRs: Requested from you (S7) and Reviewing.
2. Update to latest (R-D5), Done reviewing (R-D12), and the offer when a read sees the pull request merged or closed.

### Step 5. README and cleanup
README *PRs › Open PRs* gets *Reviewing a pull request*. Inspect the diff for unrelated changes and for company names, tickets or people (the repository is public).

## 8. Tests

Extend `test/fake-gh.mjs`: record the standard input of `api --method POST .../reviews`, answer 422 on request, `pr list --search`, `pulls/<n>/files`. Use `test/fake-claude.mjs` for checks.

- R1: Submit posts exactly the drafts, summary, decision and commit, once; no other route calls `submitReview`; a 422 leaves drafts and summary as they were.
- R2: drafts outside the review's diff are refused; Update to latest is refused with drafts; a newer commit gives 409 until confirmed, and `commit_id` stays the review's commit.
- R3: a proposal is never in a request unless a draft was made from it; the check prompt carries the no-GitHub-writes rule.
- R4: Start Review on a review check session is refused and makes no work item; the work list is unchanged after a whole review.
- R5: after fetch, checks, update and done, `git for-each-ref refs/heads` is unchanged and the worktree is detached.
- R6: Files changed makes no worktree and starts no session.
- R8: a review check is listed as Check under the PRs tab.
- R9: the stored file has no text but the person's own.
- Unit: the diff-row parser (renames, deletions only, "\ No newline at end of file", binary files, a truncated diff); `parseReviewComments` (bad JSON, unknown path, a line outside the hunks, a long text, `@` made inert).

## 9. Verification

1. On 4318 with the fake gh and fake Claude Code (the user's 4317 is never stopped or rebuilt): open someone else's pull request, comment on lines, run a check, turn proposals into drafts, submit; Update to latest; Done reviewing.
2. S1–S9 on the person's work repository, read-only, except S3–S5, which post a review on a test pull request the person names.

## 10. Out of scope

Replies and resolving discussions (R-D6); reviewing from Mine (the person's own pull requests); GitHub's pending reviews; posting from a check; the navigation's count; applying a suggestion locally; **Teach a check**, which would turn a comment the person wrote that no check proposed into an Improve observation, for the person to decide on later.

## 11. Deviations (2026-12-09, while building)

| Plan | Built | Why |
|---|---|---|
| One ref, `refs/vactory/pr/<n>` | `refs/vactory/pr/<n>/head`, `/base` and `/reviewed` | The base is fetched into a ref of its own so that `origin/<base>` does not move (S2). `/reviewed` keeps the review's commit reachable when the author force-pushes before a worktree exists. R5 reads "only refs under `refs/vactory/pr/<n>/`". |
| `proposals: { checkId, index }` | `{ checkId, key }`, the key a hash of the proposal's place and text | An index shifts when the person continues the check's session and its last reply changes. |
| Draft over several lines by a drag | A drag over the `+` of lines in one hunk (a click is one line) | As planned; noted because the drag ends on mouse-up anywhere. |
| `GET /projects/:id/prs` gets the groups | `GET /projects/:id/prs-groups`, read beside the list | A failing search for requests must not fail the list; and the list's request stays as the tests pin it. |
| On an unclear failure, read the pull request again | A query of the person's own last 20 reviews (`OWN_REVIEWS_QUERY`) | The comment list leaves out a review with no text (it "says nothing"), and has only the first 100 reviews. |
| Worktree made like `inNewWorktree` | Also with `-c core.hooksPath=/dev/null` for `worktree add` and `switch` | A tracked hooks folder (husky) would run the pull request's code when the checkout is made; only a check runs it (R6). |
| — | A proposal for the review as a whole (its file not in the change) is offered as **Add to your text** | It cannot be a draft on a line or a file. |
| R1: nothing reaches GitHub except on Submit review | Also **Comment now** (2026-12-10, the person's request): one proposed comment, as edited in its box, posted at once as GitHub's single review comment, after the same checks as Submit (fresh read, open, no pending review, line in both diffs, one write at a time per pull request). Still only on the person's click, with exactly the text they saw. | They wanted to click and post a finding's comment at its line. **Add to review** keeps the batched way. |
| — | Proposals carry `details` (the check's full explanation) beside `text` (the short comment) | The person wanted Codex's detailed explanation and a short comment to post. |
| — | A check of someone else's pull request is given the person's latest line comments in the repository (up to 8, not replies) as examples of how they write; the prompt asks for 1–3 sentences, about 25 words, no severity label or tool name, a suggestion block only for a certain one- or two-line fix | 2026-12-10: the person's own comments (median 26 words, no suggestion blocks) are adaptations of Codex's findings; the generated ones should read like theirs. |
| — | Later on 2026-12-10: at most two short sentences, about 30 words (one is fine when it says enough): the problem and the case that triggers it, then what it breaks or where to look; no fix steps or evidence (those stay in `details`); the person's comments set the voice, not the length. The personal `codex-review` skill says the same. | The person: a comment only has to be enough for an LLM to understand what to look for, since the author hands it to one with the code. One sentence of about 12 words proved too terse for Codex's findings. |
| — | Review routes refuse a pull request that is a piece of Vactory's work ("it is in PRs › Mine") | R4 from the other side: such a pull request opens as in Mine, and must not get a review record whose checks would be counted as someone else's. |
