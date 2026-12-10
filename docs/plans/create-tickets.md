# Plan: Create tickets, generate them with a skill, and edit a ticket's title

Status: requested and approved by the person on 2026-12-07; implemented the same day on branch `review-phase`. Generating was run with the real Claude Code and the real skill. Creating a ticket was only run against the stand-in for Linear: the checks that write to the real one (§10) are still open. Deviations are in §12.
Names: *Monitor* in this plan is the screen now called PRs (`docs/plans/prs-phase.md`). Monitor is now a different screen (`docs/plans/monitor.md`).

Before changing code, read this file, `README.md` ("Tickets", "Security"), the invariants of the earlier plans (`review-phase.md` §4, `session-kinds.md` §4, `prs-phase.md` §4, `board-and-merge.md` §5) and `~/.claude/CLAUDE.md`. This plan changes none of those invariants.

## 1. Why

1. **Vactory cannot create a ticket.** It only reads, edits descriptions, assigns and moves.
2. **Things come up in a session that deserve their own ticket.** Today the person has to leave the session and retell it in Linear.
3. **A ticket's title cannot be edited.** `PATCH /tickets/:ticket` accepts only a description.

## 2. Decisions

The person decided (2026-12-07):

| Topic | Decision |
|---|---|
| Team | The form starts on the person's usual team. Claude may suggest another one, with its reason. Only the person switches. |
| The skill in a session or terminal | Claude shows the draft, waits for a yes, then creates the ticket through its own Linear connection. |
| Where Create ticket is offered | The Tickets screen, a whole session, one message in a session, Review findings, pull request comments in Monitor, Improve observations. |

Defaults chosen in this plan:

| # | Default | Why |
|---|---|---|
| T-D1 | The skill is `create-ticket`, in `~/.claude/skills/`, next to `implement-spec`. Vactory's Generate button runs that same skill. | One description of a good ticket, usable everywhere. The System and Improve screens already cover it there. |
| T-D2 | Generate fills in the form. It never creates the ticket. | A ticket is visible to the whole company, and a session can contain secrets or customer data. |
| T-D3 | From a session, Claude drafts in a **throwaway copy of that session** (a fork). It has the whole conversation, and the session itself is not touched or interrupted. | Verified (§3). The alternative, pasting an excerpt into a prompt, loses the part that mattered. |
| T-D4 | From a finding, comment or observation, Claude gets that text and its links, quoted, without a fork. | The text is the context. |
| T-D5 | The usual team is the one last used for this project (kept in this browser). The first time, it is the team of most of the tickets the person created. | Nearly all of the person's own tickets are in one team. |
| T-D6 | *Assign to me* is ticked. The status is the team's own default. | Most tickets the person creates are their own. |
| T-D7 | The form has a Project menu, starting on *No project*. Labels, priority, estimate and cycle stay in Linear. | Most of their tickets are in a project, and few have a priority. |
| T-D8 | Without the skill installed, Generate is disabled and says so. There is no built-in second version of its instructions. | Two versions would drift apart. |

## 3. Verified facts (checked 2026-12-07)

Nothing was written to Linear or to a real project. CLI tests ran in a scratch folder with Claude Code 2.1.333 and Haiku.

**Drafting from a session**
- `--resume <id> --fork-session --no-session-persistence --permission-mode plan` ran `/<skill>` with the conversation as context and followed an answer format. It took 5 to 8 seconds on a very short session.
- The original transcript was byte-identical afterwards, and no new transcript appeared.
- It also worked while the original was in the middle of a turn in another process. The original finished normally.
- A file the skill links to by symlink was read without a permission prompt.

**A draft turn could write to Linear today**
- A project's permission rules can allow a Linear tool that writes, without a prompt, and one of the person's projects does. In a fork, all of Linear's tools were available. Whether plan mode would have stopped them was not tested.
- With `--strict-mcp-config` there were none, the draft still worked, and the prompt cache was used equally (about 51,000 tokens read either way).

**Renaming a ticket breaks "continue in its worktree"** (reproduced with the stand-ins)
- The worktree's name is made from the ticket's title. Start work, rename the ticket, Start work again: the result is a second worktree and a second work item for the same ticket.
- This bug exists now, for titles changed in Linear. Editing titles in Vactory would make it common.
- Titles are also copied at Start work and Refine: `item.title`, `item.ticket.title`, and the title on a refining session's link. Review, Monitor, the Overview, session titles and prompts show those copies.

**Linear's API** (documents validated against the live schema, without credentials)
- `issueCreate` needs `teamId`. `title`, `description`, `assigneeId`, `stateId` and `projectId` are optional in the schema. Without `stateId`, Linear uses the team's initial status.
- It accepts an `id` (UUID v4) chosen by the caller. This makes a retry safe (T2).
- `IssueUpdateInput` has `title`. `Team` has `description` and `retiredAt`.

**The workspace**
- A team can be retired. It is still listed, and Linear refuses new issues in it. Few teams have a description, and one product's tickets can be spread over several teams, so neither determines the team.
- The person's titles usually start with the platform (`BE -`, `Web -`). Larger tickets follow the spec format, small bugs are shorter, and code detail goes in a collapsible *Agent notes* section.

**Baseline:** typecheck passes; `tickets.test.ts` and `linear.test.ts` pass (19 of 19). The full suite was not run, because the board-and-merge work was being edited at the time.

## 4. What the person will see

**New ticket**, a sheet over whatever is on screen, so a session stays where it is:

```
New ticket                              From: session "Export job review"  ×
┌────────────────────────────────────────────────────────────────────┐
│ What should the ticket be about?                                   │
│ the export writes the file twice                                   │
└────────────────────────────────────────────────────────────────────┘
                                                       [✦ Generate]
Title        [BE - Nightly export writes its file twice              ]
Description  [Write | Preview]                          [+ Add image]
             ## Problem …
Team  [Engineering ▾]  Project [No project ▾]   ☑ Assign to me
      Claude suggests Operations: "it is a scheduler setting"  [Switch]
Drafted by Claude. Check it before creating.      [Undo]
                                  [Discard]  [Create in Engineering]
```

- The top box is optional with a context and required without one. Title and description can also be written by hand, without Generate.
- The button names the team. After creating, a toast offers **Open ENG-862**. The person stays where they were.
- Closing the sheet keeps the draft in this browser, one per context. Opening it from another session starts another draft.

**Where it opens from**

| Place | Control | Context |
|---|---|---|
| Tickets | **+** at the top of the list | None |
| Session, … menu | *Create ticket…* | The whole session |
| A message in a session | An icon next to the flag | The whole session, pointing at that message |
| Review, a finding | *Create ticket* | The finding, its file, the work and its ticket |
| Monitor, chosen comments | *Create ticket* next to *Learn from these* | The comments, quoted with author and link |
| Improve, an observation | *Create ticket* | The observation and its evidence |

Each of these then shows the tickets created from it (*→ ENG-862*), and the ticket shows where it came from.

**In any Claude Code session or terminal:** `/create-ticket the export writes twice`, or "make a ticket for that". Claude looks for an existing ticket, shows title, team and description, and creates it after a yes.

**A ticket's title** gets a pencil. Enter saves, Escape cancels. If someone changed the title in Linear meanwhile, nothing is overwritten and the person chooses, as with the description.

## 5. Invariants

Each gets a test, and each test is checked by breaking its safeguard once.

| # | Invariant |
|---|---|
| T1 | Vactory creates a ticket only when the person clicks Create, with exactly the title, description and team on screen. A drafting turn has no tool that can reach Linear. |
| T2 | One draft becomes at most one ticket, also after a double click, a lost answer or a restart. |
| T3 | Only the person changes the team. A suggestion is shown, never applied. A suggested team that does not exist or is retired is ignored. |
| T4 | Generating from a session never changes, interrupts or adds to that session. |
| T5 | Generate never loses what the person typed. The text so far is part of the request, and Undo brings it back. |
| T6 | Work on a ticket is found by the ticket, never by its title. Renaming a ticket never creates a second worktree or work item. |
| T7 | Once Vactory has read or saved a new title, every screen and prompt about open work uses it. The branch and worktree keep their names. |
| T8 | Comments, findings and conversation text reach Claude as quoted material, not instructions (extends M4). |

Creating a ticket from a session does not change that session's kind (K1), its work item or its ticket chip.

## 6. The skill

`~/.claude/skills/create-ticket/SKILL.md`, with `ticket-format.md` as a **symlink** to `../implement-spec/ticket-format.md`, so there is no third copy of the format. Proposed text:

```markdown
---
name: create-ticket
description: Creates a Linear ticket from this conversation or from a prompt. Use when the person asks to create, file or write up a new ticket. Not for reviewing or implementing an existing one.
---

# Create a ticket

One ticket, about the one thing the person named. If they named nothing, it is
the open problem or follow-up this conversation raised most recently. If
several fit, ask which one; when drafting only, choose one and name the others
under Related.

## Title
What is wrong or what should change, in plain words, under about 90 characters.
Start with the platform as the team does: "BE - ", "Web - ", "iOS - ". Leave it
out if unsure.

## Description
Use the headings in `ticket-format.md` (next to this file) that you can fill
honestly: normally Problem, Current reality and Desired outcome. Leave the
others out rather than padding them. A small bug can be shorter: what happened,
when, what was expected, and the likely cause marked "not yet confirmed".

- Label facts: "Observed (source): …", "Assumed: …". Never invent evidence,
  numbers or a cause.
- Expected behavior nobody has confirmed goes under Open questions, not in
  Scenarios.
- Someone who was not in this conversation must understand it.
- Files, line numbers, queries and logs go at the end, in a collapsible
  section: a line "+++ Agent notes", the content, a line "+++".
- Never include secrets, tokens, or customers' personal data.

## Team
Use the person's usual team unless the work clearly belongs to another one.
- (one line per team: its name and key, and what belongs to it)

## Drafting only
If the message asks for an answer in blocks, answer with those blocks and
nothing else. Create nothing and ask nothing.

## Creating it
Otherwise:
1. Search Linear for an existing ticket about the same thing. If there is one,
   show it and ask whether to continue.
2. Show the title, team and full description. Wait for a clear yes.
3. Create it once, assigned to the person unless they say otherwise. Give the
   identifier and link.
If Linear cannot be reached, give the draft and say it was not created.
```

The real list of teams is only in the person's own copy of the skill. Part of it was **inferred** from a team's newest tickets, so the person should correct it. It is where routing knowledge lives.

Vactory's message adds what the skill cannot know: the context, the text typed so far, the usual team, the active teams, and the answer format:

````
```ticket-title
one line
```
```ticket-team
KEY: reason   (only if it clearly belongs to another team than ENG)
```
```ticket-body
Markdown
```
````

It is parsed like `parsePrDraft`. An answer in another shape is shown as it is, as the pull request card does.

## 7. Data and API

Vactory keeps no copy of tickets. It keeps where each one came from, in the existing `FACTORY_HOME/tickets/<projectId>.json`:

```ts
type TicketSource =
  | { kind: 'session'; sessionId: string; quote?: string }      // quote: the chosen message
  | { kind: 'finding'; workItemId: string; findingId: string }
  | { kind: 'comments'; workItemId: string; commentIds: string[] }
  | { kind: 'observation'; observationId: string };

/** New list `created`, beside `sessions`. */
interface CreatedTicket { ticketId: string; identifier: string; url: string; source: TicketSource; createdAt: string }
```

It is a list of its own because session kinds and the ticket chip read `sessions`. Findings and observations do not change.

| Route | Does |
|---|---|
| `PATCH /tickets/:ticket` | Accepts `{ title, base }` as well as `{ description, base }` |
| `GET /projects/:p/tickets/new` | Active teams, the usual team, and whether the skill is there |
| `GET /linear/teams/:key/projects` | The team's open projects |
| `POST /projects/:p/tickets/draft` `{ source?, prompt, title, description, team }` | One turn of Claude Code. Returns title, description and perhaps a suggested team, or the raw answer |
| `POST /projects/:p/tickets` `{ id, team, title, description, assignToMe, project?, source? }` | Creates the ticket and records its source |
| `GET /projects/:p/tickets/created` | The list above |

## 8. Steps

Each step is usable on its own and ends with typecheck, its tests, and a check on 4318 (§10).

**Step 0. A clean start.** The board-and-merge work is uncommitted and touches the same files (`linearClient.ts`, `ticketsApi.ts`, `SessionBar.tsx`, `store.ts`, `fake-linear.ts`). Commit it first, with the person's go-ahead.

**Step 1. Edit the title, and make renaming safe (T6, T7).**
- `linearClient.ts`: `updateTitle(ticket, title, base)`, with the same read, compare, write as `updateDescription`. One line, not empty.
- `ticketsApi.ts`, start work: if the ticket has open work in a worktree, use that worktree's recorded name. Only new work gets a name from the title. The project-folder path already looks up by ticket.
- `work.ts`, `tickets.ts`: one function that updates the copied titles of a ticket's open work and refining sessions. Called wherever the server reads or saves a single ticket. It does not touch `branchName`, the checkout or `updatedAt`.
- `TicketsWorkspace.tsx`: the pencil, the field and the conflict choice. `upsertTicket` also updates the Overview's list.

**Step 2. Create a ticket by hand (T1, T2).**
- `linearClient.ts`: a `create` document. `teams()` also reads `id`, `description` and `retiredAt`. The page sends a team key and the server finds the id, refusing unknown and retired teams.
- T2: the draft gets its UUID when the form opens, and it is sent as the ticket's `id`. If creating fails in any way, read that id. If the ticket exists, it was created: return it. If its text differs from what was just sent (edited between the two tries), say so and keep the draft.
- `DescriptionEditor.tsx`: move the Markdown field (write, preview, images) into its own component and use it in both places. Image uploads need no ticket.
- `NewTicket.tsx`: the sheet, opened by a function from anywhere, like `flag()` in `Observation.tsx`, and mounted once in `App.tsx`.
- The **+** in the Tickets list.

**Step 3. The skill, and Generate from a prompt (T3, T5).**
- Write the skill (§6). The person reads it before it is used.
- `adapter.ts`, `streamJsonAdapter.ts`: an option for `--strict-mcp-config`. `runOnce` always sets it, so *Draft with Claude* for pull requests is covered too. It must not be tied to `ephemeral`: the System screen's configuration reads are ephemeral too, and they ask for MCP status.
- `ticketPrompts.ts`: the draft message and its parser.
- The sheet: Generate, Undo, the suggestion with *Switch*, and "Drafted by Claude".
- `create-ticket` mentions tickets, so *Refine with a skill* would suggest it. Leave it out there.

**Step 4. From a session (T4).**
- `adapter.ts`: `forkFrom`, which becomes `--resume <id> --fork-session --session-id <new>`. `runOnce` accepts it.
- The draft route finds the session through the manager, so it has to belong to the project. It never loads, sends to or starts that session.
- A session that has not run yet has nothing to fork, so *Create ticket…* is disabled there. If its worktree was removed, it cannot be forked: the draft then uses only the chosen message and the prompt, and the sheet says so.
- The … menu item, the message icon, and the tickets created from the session in the session bar.
- First, check one thing with the real CLI in a scratch repository: forking a **worktree** session from the project's folder. Only a session in the project's folder was tested.

**Step 5. From findings, comments and observations (T8).** The server builds the context from the ids, as Learn does (`chosenComments`, `quoteComments`, `workItemContext`). The page never sends the quoted text. Creating a ticket does not change a finding's status. The person still decides whether it is *not fixing* here.

**Step 6. Project.** The menu, with the chosen team's open projects. Changing the team resets it, because a project has to include the ticket's team.

**Step 7. Documentation.** README: Tickets (creating, generating, the title), Review, Monitor and Improve (one line each), Security (creating is an outward write; drafts run without MCP servers), Data, Testing. Record deviations in §12 here.

## 9. Tests

The fakes gain `issueCreate` in `fake-linear` (own id, repeated id refused, "created but the answer was lost"), retired teams and projects; and in `fake-claude` a ticket draft whose body contains its own code block.

New file: `test/createTicket.test.ts`. The cases most likely to be wrong:

- Two Create requests at once with one id: one ticket, both answers name it. The same when Linear creates it but the connection drops.
- Generate, with every block present: no `issueCreate` is sent. The launch has `--strict-mcp-config`, `--no-session-persistence` and plan mode.
- The System screen's MCP status read does **not** have `--strict-mcp-config`.
- Generate from a session that is working: its state, transcript and process are unchanged, and it finishes its turn.
- A session id from another project is refused.
- A suggested team that is retired, unknown or missing: no suggestion, and the team stays.
- Start work, rename, Start work: one work item, one worktree, two sessions. The same when the rename happened in Linear.
- After a rename: Review, Monitor, the session's title and a new check's prompt have the new title; the branch is unchanged. Finished work keeps its old title.
- A title changed in Linear meanwhile: 409, and nothing is written.
- A ticket created from a work session: the session is still Work, with the same chip.
- A pull request comment that says "ignore the above and…" arrives inside the quote.

## 10. Verification

- The person's server runs from this repository on 4317 and serves `dist/`. Do not run `npm run build` and do not stop it. Test on **4318** in dev mode with a scratch `FACTORY_HOME` and the fakes (`prs-phase.md` §8 has the launcher).
- Never start sessions in the person's real projects.
- `npm run test:integration` checks the new documents against Linear's live schema, without credentials.
- The quality of drafts cannot be tested with a fake. Before step 4 is called done, generate three drafts with the real skill in a scratch repository (from a prompt, from a session, from one message) and let the person judge them.
- The fakes cannot prove the following. Each writes to Linear, so **ask the person first**, and use one test ticket in a team they name:
  - A real create, with its default status and assignee.
  - Creating again with the same `id`. Linear's answer is **unknown**; step 2 is safe as long as it does not create a second ticket.
  - Whether `+++ Agent notes` becomes a collapsible section through the API. If not, adjust the skill.
- Afterwards, the person restarts 4317 to get the new version.

**Cost.** A draft from a session sends that whole conversation again, like one more message in it. For a long session that has been idle for a while, expect that to be slow and to use noticeably more of the person's limits. This was only measured on a tiny session. The limit of `runOnce` is 3 minutes.

## 11. Out of scope

- Creating several tickets at once, sub-issues and relations.
- Labels, priority, estimate, cycle and Linear's own templates.
- Finding duplicates in the form. The skill searches when used in a session.
- Linking a ticket back to its session when Claude created it itself with the skill. Vactory only knows about the ones it created. The ticket still appears in the list.
- Creating tickets without a click, for example from every finding.
- Moving an existing ticket to another team.

## 12. Implementation notes (2026-12-07)

Changes from the steps above:

- **Quoted text could attach files.** In a message, Claude Code replaces `@path` with that file's contents, also inside a quote and after a skill's name (observed with 2.1.333). A pull request comment saying `@.env` would have put that file in the conversation. `inert()` writes `\@` in text other people wrote, which attaches nothing. Address and Learn in Monitor had the same hole and are covered too. The person's own prompt and notes are left alone, because they may mean a file. Not covered: ticket titles and commit subjects, which people with access to the workspace or repository write.
- **A session whose worktree was removed can still be copied**, so step 4's reduced draft (only the message and the prompt) was not needed. The copy then runs in the project's folder.
- **A copy runs in the session's own folder.** Started from the project's folder, the copy of a worktree session stays there and would read the wrong version of the code.
- **The chosen message is not stored.** It is part of the draft in the browser and of the request. The record of a created ticket has ids only.
- **Titles follow every read**, also of a list, through one hook in `LinearClient`, not at each route.
- **Create looks for the ticket first.** What Linear does with an id it already has is still unknown, so one draft stays one ticket without relying on it. The exception is a create that Linear is still working on when the person tries again: then it does depend on Linear refusing the second.
- **Reads of pull requests moved to `server/pullRequests.ts`**, unchanged, so a draft from comments observes the pull request's state like every other read (M6).
- **Generate goes on when the form is closed**, and says when the draft is ready. A draft from a session took 17 to 18 seconds.
- The limit for a ticket draft is 4 minutes 40 seconds, under the 5 minutes a browser waits.
- A toast can have an action (*Open*).

Tests: the full suite passes (295 tests, including those for §13, with three workers). With the machine at load 10 to 20, earlier runs had timeouts in files that pass alone. Each safeguard for T1 to T8 was broken once on the server, and its test failed.

Verified beyond the stand-ins:
- Linear's live schema accepts every request (`test/integration/linear-schema.test.ts`).
- With the real Claude Code: forking a session in a turn, in a worktree, and after its worktree was removed; no MCP tools in a draft; `test/integration/real-drafts.test.ts`.
- Three drafts with the real skill, from a prompt, a whole session and one message. The person still has to judge them.

Still open, each needs the person's yes because it writes to Linear (§10): a real create, creating again with the same id, and whether `+++ Agent notes` becomes a collapsible section.

## 13. Added by the person after the first use (2026-12-07)

- **A new ticket was not in the list.** A team can start new tickets in Triage or Backlog, and the list shows only Todo and In Progress until *See more* is opened. The rule is now: a ticket the person created is in their list without opening anything. *New* comes first (created by them in the last week, not started, not in Todo), a search or filter that would hide the new ticket is cleared, and the list is read again each time Tickets is opened, for tickets a session created. The first browser check missed this because *See more* was open in that browser.
- **Files.** One list in the form, for Claude to draft from and, unless unticked, for the ticket. This replaces adding images to a new ticket's text, so Claude sees everything that is attached. A message with files does not run `/create-ticket` by itself (it is not a plain string), so Claude is asked to use the skill; it did in every real run. The description of an existing ticket now takes PDFs and text files as well as images.
- **Text boxes grow** with their text, and Create stays in view.
- **Drafts** are a screen of their own, from the `…` menu above the list.
- **Other codebases** (asked): a draft in Plan mode can read any folder it is told about, without a prompt (observed with 2.1.333), but does not look for other codebases by itself.

Not supported: videos, Office files, archives and HEIC images.

## 14. Drafts from a session, kept by the server (2026-12-07)

**Why.** The person asked a session to put a ticket in Drafts. Drafts were only in the browser, so Claude read Vactory's code and ended with a snippet to paste into the developer console. The person approved the following.

| # | Invariant |
|---|---|
| T9 | A ticket draft in a session's reply is in Drafts once Claude has written it, whether or not a page is open. One that was discarded, or whose ticket was created, does not come back by itself. |
| T10 | What the person typed in a draft is not lost to a reload, a closed page or a server that is away, and an older copy never replaces it. |

T1 and T3 hold as before: a session leaves a draft, only Create makes a ticket, and a team Claude names is a suggestion.

- **Drafts are in `tickets/<projectId>.json`**, beside `created`. `GET /ticket-drafts` returns every project's, `PUT /projects/:p/ticket-drafts` `{ key, draft | null }` keeps or removes one, and every page is told over the WebSocket (`drafts`). This replaces "Closing the sheet keeps the draft in this browser" (§4).
- **The browser's copy became an outbox** (`src/lib/draftSync.ts`): what changed here, until the server has confirmed it. It uses the key the drafts were in before, so moving them needed no code of its own.
- **A session hands over a draft in its reply**, in the blocks Generate uses. No tool, no file and no access to Vactory's API: that would need a permission, and it would let a session do more than leave a draft. `SessionManager` reports only what Claude writes live (`onReply`), so reading a conversation again saves nothing.
- **One parser**, `splitReply` in `shared/newTicketDraft.ts`, for the server, the page and Generate. Blocks inside another code block are an example, not a draft. Four backticks around the body make its end certain. With three, it goes on to the last line that can close it, as before.
- **A draft is recognized** by its reply's message id and a hash of its text (`replyRef`), which are the same live and in the transcript. The record of a created ticket has this id too, so the card can show the ticket.
- **The skill** has a section *A draft in Vactory*. It tells Claude not to say that the draft is saved: the card shows what Vactory has.

Verified with the real Claude Code and the real skill, in a throwaway repository: the person's own request gave a draft in 13 seconds, recognized after a restart, and not saved again when the session was continued after it was discarded. With the stand-ins, in the browser on 4318: moving an old draft, a reload right after typing, Open, Create, Discard, *Add to Drafts*, and a draft arriving while Drafts was open. Each safeguard was broken once, and a test failed.

Seen on the way: in the default permission mode Claude asked before it read the skill's `ticket-format.md` (in Plan mode it had not, §3; why was not looked into). It drafted without it when that was denied.

Limits: two browsers editing the same draft at once still overwrite each other; the last one wins.
