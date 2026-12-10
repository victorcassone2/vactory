# Plan: Comments, and the latest session, on a ticket's page

Status: requested on 2026-12-09. The person said to carry it out the same day, which kept the defaults in §6. Implemented on branch `review-phase`, not committed. Tested against the stand-in for Linear and in a browser. Nothing was posted to a real Linear (§10). Deviations are in §12.
Names: *Monitor* in this plan is the screen now called PRs (`docs/plans/prs-phase.md`). Monitor is now a different screen (`docs/plans/monitor.md`).

Before changing code, read this file, `README.md` ("Tickets", "Security"), the invariants of the earlier plans (`board-and-merge.md` §5, `create-tickets.md` §5) and `~/.claude/CLAUDE.md`. This plan changes none of those invariants.

## 1. Why

A ticket has two conversations: the one between people, in Linear's comments, and the one with Claude, in its sessions. The ticket page shows neither well.

1. **Comments can't be written.** To answer a teammate, the person leaves Vactory for Linear.
2. **Comments are hard to read.** They sit at the bottom, folded behind *Comments (N)*, as one list by date. Linear's threads are flattened (§3).
3. **Where the work stands is buried.** The ticket's sessions are in the right panel, at the bottom, under *Prepare the work*, ordered by when they started. To answer "what is Claude doing on this, and where did it leave off?" the person has to open one.

## 2. The design idea

The page is a document, and it should read in the order the person thinks:

1. **What is it?** The title and its facts (as now).
2. **Where is it?** The latest session, in one glance, right under the facts.
3. **What is asked?** The description (as now).
4. **What have people said?** The comments, as threads, ending where you write the next one.

Four principles:

- **One glance, one click.** The latest session is a reference, not a feature. It tells you where things stand without opening anything, and the whole thing opens the session.
- **The conversation ends where you speak.** The box for a new comment comes after the last comment, the way Messages and Mail work. Replies sit in their own thread.
- **Say what happens before it happens.** A comment notifies people. The composer says so in one quiet line, instead of a confirmation dialog.
- **Nothing you write is lost.** A comment is kept in this browser until Linear has it. A comment that failed to send stays on the page with *Try again*. It is never silently dropped.

What is left out on purpose is in §11. Each item there is something you can still do in Linear with one click.

## 3. Verified facts (checked 2026-12-09)

**Linear's schema** (introspection and documents sent without credentials; nothing was read from or written to any workspace)
- The documents below were accepted by the schema: each was answered with an authentication error, not a validation error.
  - `issue.comments(first: 100) { nodes { id body createdAt updatedAt editedAt url resolvedAt quotedText parent { id } resolvingUser { name } user { id name displayName avatarUrl isMe } botActor { name type } externalUser { name } reactionData children(first: 50) { nodes { id } } } pageInfo { hasNextPage } }`
  - `commentCreate(input: CommentCreateInput!)`, `commentUpdate`, `commentDelete`, `commentResolve`.
  - `comments(filter: { parent: { null: true } })`.
- Linear's own descriptions say:
  - `Issue.comments` returns "comments associated with the issue, including replies and inline comments on its description". Threads are rebuilt from `parent` and `children`.
  - Replies are one level deep: "Replies point directly to the root rather than nesting under other replies."
  - `CommentCreateInput.parentId` must be "the UUID of the thread's root comment … Use the root even when replying to another reply."
  - `CommentCreateInput.id` takes a UUID v4 chosen by the caller, as `issueCreate` does.
  - `Comment.resolvedAt` is set on a thread's root when the thread is resolved.
  - `Comment.quotedText` is the text an inline comment on the description refers to.
  - `Comment.user` is null for comments from integrations: `externalUser` (for example Slack) or `botActor` says who wrote those.
  - `Issue.comments` with `first` returns the newest first, at most 250 (its `orderBy` argument's description, read 2026-12-09 while building). So a limit leaves out the oldest comments, not the newest. This is Linear's documentation, not observed with data.

**Vactory today** (read from the code, not run)
- `DETAIL` in `server/linearClient.ts` asks for `comments(first: 100) { nodes { id body createdAt user { name } } }`. `detail()` sorts them by date into one list.
- So, inferred: a reply is shown on its own, away from its thread. An inline comment loses the text it quotes. A resolved thread looks like an open one. A comment from Slack or a bot is credited to "Someone". There is no `pageInfo`, so past 100 comments some are missing without notice. Which ones depends on Linear's default order, which is not verified (§10).
- `TicketComments` (`src/components/tickets/TicketsWorkspace.tsx`) shows them folded, with a count in the heading. The person said on 2026-12-08 that they dislike counts on section headings.
- `TicketComments` is also used in `TicketPopup`, the ticket shown over Review and Monitor. That popup "changes nothing".
- A ticket's sessions come from `GET /projects/:id/tickets/sessions`. Each link has only `createdAt`. A session's last activity is available on the server: the transcript's modification time (`summarize()` in `server/claude/transcripts.ts`), and live sessions report `turnEndedAt`.
- `SessionManager.lastReply()` gives Claude's last reply, but it loads the session to do so.
- Sessions read the ticket's comments in Linear themselves (`READ_IT` in `server/ticketPrompts.ts`). A comment written here is therefore also a note to the next session, and needs no new plumbing.

## 4. What the person will see

```
ENG-1 · Platform · Checkout                                ↻   Open in Linear ↗
Rounding in checkout
[In Progress ▾]  Medium   Assigned to you   ● Bug   Updated 2 h ago

┌───────────────────────────────────────────────────────────────────────────┐
│ ● Work · /implement-spec        Running · active now               Open → │
│   “Added the rounding rule to Cart#total; running the specs now…”         │
└───────────────────────────────────────────────────────────────────────────┘

Description                                                            Edit
  …

Comments
┌───────────────────────────────────────────────────────────────────────────┐
│ (D) Dana                                                             2 d  │
│     Should this also apply to refunds?                                    │
│   (R) Robin  you                                                     1 d  │
│       Yes, same rule. I’ll add a case.                                    │
│   Reply                                                                   │
└───────────────────────────────────────────────────────────────────────────┘
┌───────────────────────────────────────────────────────────────────────────┐
│ On the description: “round half to even”                                  │
│ (S) Sam                                                              5 h  │
│     Is that what finance uses?                                            │
│   Reply                                                                   │
└───────────────────────────────────────────────────────────────────────────┘
› Resolved · Lee: “Which currency first?” · 3 comments
› GitHub  Bot: “Linked pull request #12”

┌───────────────────────────────────────────────────────────────────────────┐
│ Add a comment…                                                            │
└───────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Latest session

- **Where:** in the main column, between the facts and the Description. That is where your eyes go after the title. It does not go in the right panel: the panel is for starting work, and this card is for continuing it.
- **What it shows:** the session's kind and skill, as the panel's list names it (*Work · /implement-spec*, *Refine · /spec-review*, *Check · /run-specs*). Then its status and when it last did something. Then the first line or two of Claude's last reply. Hovering shows the session's full title.
- **Which session:** the one of this ticket, in this project, that did something most recently. One that is working or waiting for you counts as active now. It is *not* the one that started last. A refine session you used this morning outranks a work session started yesterday and idle since.
- **Its states** use the colors the app already has (`presentStatus`):
  - Running: green. "Running · active now".
  - Waiting for a decision or a permission: amber, "Waiting for you". The line below is Claude's question. This is when the card helps most.
  - Error: red.
  - Idle, completed or interrupted: gray. "Last active 3 h ago".
- **One target:** the whole card opens the session. *Open →* is a hint, not a second button.
- **Nothing to show:** a ticket without sessions has no card and no empty placeholder. The panel's Sessions card already explains how sessions are made.
- The panel's Sessions list stays as it is: every session, by start date. The card says "last active" and the list says "started", so the two never seem to disagree.

### 4.2 Comments

- **Heading:** *Comments*, with no count and no folding. It is open by default.
- **Threads:** each thread is a card. The first comment is in full, and replies sit indented under it. Long threads fold the way Monitor's discussions do: the first and the latest comment in full, the ones between as one line each. Monitor's look is reused (avatars as initials on a tint, *you*, *Bot*, relative times with the exact time on hover), so a conversation looks the same in every part of Vactory.
- **Inline comments** on the description start with the text they quote: *On the description: "…"*.
- **Resolved threads** fold to one line: *Resolved · first author: "excerpt" · N comments*. Clicking it opens the thread.
- **Bots and integrations** (`botActor`, `externalUser`) fold to one line, as bots' summaries do in Monitor. They are credited by name with *Bot* or *via Slack*, not as "Someone".
- **Order:** threads by when they started, oldest first, so the newest is next to the composer. With more than 6 threads, the older ones fold under *Show N earlier comments*. With more than Linear returned (§7), a last line says *Older comments are in Linear ↗*.
- **Edited** comments say *edited* next to the time.
- **Each comment** has a link to itself in Linear (`url`) in its `…` menu, for what Vactory does not do (§11).

### 4.3 Writing

- **A new comment:** the box after the last thread reads *Add a comment…*, one line tall. Clicking it opens the editor already used for descriptions (`MarkdownField`): Write and Preview, files pasted, dropped or chosen and uploaded to Linear, and growing with the text. Below it:
  - *Posted to Linear as Robin. People following ENG-1 are notified.*
  - *Cancel* and **Comment**. ⌘Enter also sends. Escape closes an empty box.
- **A reply:** *Reply* at the end of a thread opens the same editor inside that thread. Only one editor is open at a time. Opening another keeps the first one's text as a draft.
- **Sending:** the comment appears in its place at once, a little faded, with *Sending…* where its time will be. The box empties and keeps the focus. When Linear confirms, the comment becomes like the others. The page does not jump.
- **Failing:** the comment stays where it was, with *Not sent* and *Try again* (red, as in Messages). It also offers *Edit*, which puts the text back in the box. Trying again cannot post it twice (§5, I2).
- **Drafts:** what you type is kept in this browser, per ticket and per thread, until Linear has it. Leaving the page, reloading or closing Vactory loses nothing. Coming back, the box is open again with the text in it.
- **While files upload** the box shows *Uploading to Linear…* and **Comment** waits. This is the description editor's existing rule.

### 4.4 The ticket over Review and Monitor

`TicketPopup` shows the same threads, read-only. It has no composer and no *Reply*, because the popup changes nothing. It shows one line at the end: *Comment on the ticket's page →*.

## 5. Invariants

- **I1. Only the person posts.** A comment reaches Linear only when the person presses *Comment* or ⌘Enter. Nothing is posted by itself, on a timer, on leaving the page, or by Claude through Vactory.
- **I2. One press, one comment.** The page chooses the comment's id (UUID v4) when the text is first sent, and keeps it through every *Try again*. The server also merges concurrent sends of the same id, as `creating` does for tickets.
- **I3. Nothing written is lost.** A draft is cleared only when Linear has confirmed that comment's id. A failure keeps both the draft and the faded comment.
- **I4. A reply belongs to its thread.** `parentId` is always the thread's root id, which is taken from the thread and never from the comment clicked.
- **I5. Every comment Linear returns is shown, in its thread.** This includes replies whose root is not among those returned (shown as their own thread, *In reply to an earlier comment ↗*), inline comments, bots and resolved threads. When Linear has more than were asked for, the page says so.
- **I6. The latest session is this ticket's.** It is always one of the ticket's own links in this project, chosen by last activity. When that cannot be worked out, the page shows no card rather than a wrong one.
- **I7.** Linear's key never reaches the browser, and the popup changes nothing. Both are unchanged.

I5 is fixed where the data is shaped, `detail()` in `server/linearClient.ts`. That covers the ticket page and the popup on every path. It is not fixed in the component.

## 6. Decisions

Defaults chosen in this plan. Each can be changed before building.

| # | Default | Why |
|---|---|---|
| C-D1 | The card is called **Latest session**. | Shorter than "Most recent session", which was the wording you asked with, and it means the same. |
| C-D2 | *Latest* means the last activity, not the last start. | "Where did I leave off" is about activity. |
| C-D3 | The card shows Claude's last reply, in one or two lines. | Without it, the card is just a link. With it, you rarely need to open the session. |
| C-D4 | This version writes comments and replies only. Editing, deleting, resolving, reactions and @-mentions are done in Linear, one click away (§11). | Writing and replying is nearly all the use. The rest each need their own states and failure handling. |
| C-D5 | The popup over Review and Monitor stays read-only. | Its stated contract. Writing belongs on one page. |
| C-D6 | Comments are open, not folded, with no count in the heading. | Your stated preference (2026-12-08). Now they can be answered here, so they deserve the space. |
| C-D7 | The page reads the ticket again when the window regains focus, if the last read is more than a minute old. | Comments are often written while you are away. Today the page only reloads after a linked session's turn, or by hand. |

## 7. Data and API

**`shared/tickets.ts`**
- `TicketComment`: `{ id, body, createdAt, editedAt?, url, author: { name, id?, you?: true, bot?: true, via?: string }, parentId?, quotedText?, resolvedAt? }`.
- `TicketDetail.comments: TicketComment[]` stays one flat list, in Linear's shape, and adds `moreComments?: true`.
- `commentThreads(comments)` is a pure function that returns threads `{ root, replies, orphan? }`. Replies are grouped under their root whatever order they arrive in. A reply whose root is missing becomes its own thread, marked `orphan`.

**`server/linearClient.ts`**
- `DETAIL` asks for the comment fields in §3 that §4 uses: `editedAt url quotedText resolvedAt parent { id } user { id name } externalUser { name } botActor { name }` and `pageInfo { hasNextPage }`. It asks in an order that keeps the newest 100 when there are more (§10).
- `you` comes from `user.id === viewer.id`. The viewer is already known through `connection()`.
- `DOCUMENTS.comment`: `commentCreate(input: { id, issueId, body, parentId? }) { success comment { id } }`. It joins `DOCUMENTS`, so the schema test checks it.
- `comment(ticket, { id, body, parentId? })`:
  - Merges concurrent calls with the same id.
  - Treats "already exists" from Linear as success (§10).
  - Then returns the ticket as `detail()` shapes it.

**`server/ticketsApi.ts`**
- `POST /tickets/:ticket/comments` with `{ id: uuid, body: 1–100,000 characters, not blank, parentId?: uuid }`, validated with zod like the other routes. It returns the `TicketDetail`.
- `GET /projects/:projectId/tickets/:ticket/latest-session` returns `{ sessionId, purpose, skill?, lastActivity, excerpt? }`, or `null`. The server:
  - takes this ticket's links (the same two sources as `/tickets/sessions`);
  - reads each link's last activity: live `turnEndedAt` or the time a session is working now, else the transcript's modification time, else `createdAt`;
  - picks the latest;
  - reads Claude's last reply from the end of its transcript, *without loading the session*, and cuts it to about 200 characters of plain text.
- The page re-asks when one of the ticket's sessions changes status or ends a turn. The `turns` signal in `TicketsWorkspace` already tracks that.

**Nothing new is stored by the server.** Drafts and sending states live in the browser, like description drafts (`factory.ticketDrafts`). Comment drafts use their own key, `factory.commentDrafts`.

## 8. Steps

1. **Read comments as threads.** Change `DETAIL` and `detail()`, add `TicketComment` and `commentThreads()`, and give `test/fake-linear.ts` comments with parents, inline quotes, bots and resolved threads. Run the schema check.
2. **Share the conversation look.** Move Monitor's presentational parts (`Avatar`, the message, the one-line form, the long-body fold) out of `monitor/Discussion.tsx` into a shared component, with a prop for how a body is rendered: Linear's images in place for tickets, HTML as text for GitHub. Monitor's behavior is unchanged.
3. **Show the threads** on the ticket page and in the popup (read-only), replacing `TicketComments`.
4. **Post.** Add `commentCreate`, the route, the fake's mutation (with duplicate-id handling), then the composer, replies, drafts, and the sending and failed states.
5. **Latest session.** Add the route and the card, with its re-asking on status changes.
6. **Reload on focus** (C-D7).
7. **README**, "Tickets": comments can be written, how sending and drafts behave, and the latest session.
8. **Simplify.** Remove what the build made unnecessary, and read the whole diff for unrelated changes. Check there are no company names, tickets or people (the repo is public).

## 9. Tests

The tests protect the invariants, not the markup.

- `commentThreads`:
  - replies arrive before their root;
  - a reply whose root is missing becomes an orphan thread and is not dropped (I5);
  - inline comments keep `quotedText`;
  - resolved roots are flagged;
  - an empty list.
- `detail()` authors: a user; you; `externalUser` (*via Slack*); `botActor` (*Bot*); a deleted user (no user, no integration) is "Someone".
- Posting, against the fake:
  - one comment;
  - the same id sent twice concurrently and again afterwards gives one comment (I2);
  - a reply carries the root's id when *Reply* is clicked under a reply (I4);
  - a blank or oversized body is refused;
  - a rejected key gives `LinearRejected`, as other calls do.
- The page:
  - a failed send keeps the draft and shows *Try again*, and *Try again* reuses the id (I2, I3);
  - a reload that already contains the sent id removes the faded copy without showing it twice;
  - drafts survive unmounting;
  - the popup has no composer (I7).
- Latest session:
  - a running session outranks one started later and idle (C-D2);
  - another ticket's sessions are never chosen (I6);
  - a missing transcript falls back to `createdAt`;
  - no links gives no card.
- Monitor's existing comment tests (`test/prComments.test.ts`) pass unchanged after step 2.
- The full suite is run one file at a time in the background (about 9 minutes).

## 10. Verification, and what is still open

**Against the fake (no real data):**
- A dev server on port 4318 with `fakeLinear`. Port 4317 is not built while it runs.
- A headless Chromium driven by playwright-core from the scratchpad, with screenshots of:
  - a ticket without comments;
  - a thread;
  - an inline comment;
  - a resolved thread;
  - a bot;
  - more than 6 threads;
  - sending, then failing with the server stopped, then *Try again*;
  - each state of the card.

**Against real Linear, read-only:** open a real ticket that has replies and an inline comment, and check that the threads match Linear's.

**Open, and each needs a real Linear workspace:**
- **Order.** Linear's documentation answers it (§3): `first` gives the newest. Vactory asks for 250. Still not observed with real data.
- **A repeated id.** What `commentCreate` answers when given an id that already exists is unknown. The same question is still open for `issueCreate` (`create-tickets.md` §10). Testing it writes to Linear.
- **Mentions.** Whether `@name` in a body posted through the API becomes a mention that notifies is unknown. If it does, the composer's note should say so.
- **A real post.** It notifies the ticket's followers. It is done only when the person says so, on a ticket the person chooses.

## 11. Not in this version

Each of these stays one click away in Linear, through the comment's `…` menu or *Open in Linear ↗*.

- Editing or deleting your own comments, and resolving or reopening threads.
- Reactions, and @-mention suggestions as you type.
- "New since you looked" marks on comments, and on the Tickets list. These need a record of when each ticket was last seen.
- **The natural next step:** joining the two halves of this page.
  - *Send to the latest session* on a comment, the way Monitor's *Address* works. Others' text goes through `inert()`/`quote()` in `server/reviewPrompts.ts`.
  - *Draft an update with Claude*, which drafts a progress comment from the latest session, for the person to edit and post.

## 12. Implementation notes (2026-12-09)

**Built as planned:** threads (`commentThreads` in `shared/tickets.ts`), posting by an id the page chooses (`LinearClient.addComment`, `POST /tickets/:ticket/comments`), drafts kept in the browser (`src/lib/commentDrafts.ts`), the latest session (`GET /projects/:id/tickets/:ticket/latest-session`, `SessionManager.activity`), the read-only popup, and reading the ticket again when the window regains focus.

**Different from the plan:**
1. Replies sit in the thread's card one after another, as in Monitor's discussions, not indented. The card already says which thread they are in, and it keeps the look the same everywhere.
2. There is no `…` menu on a comment. Its time is the link to it in Linear.
3. After a comment is sent, its box closes rather than staying open with the focus. The comment shows where it will be, and *Add a comment…* is right below it.
4. The card's status uses the labels the app already has (*Decision needed*, *Permission needed*, *Running*, *Completed*), not "Waiting for you".
5. The server also checks a reply's thread (I4): `parentId` must be a thread on this ticket, never a reply. Without that, only the page would ensure it.
6. Vactory reads up to 250 comments, Linear's most, instead of 100.
7. Coming back to the window also reads the ticket's sessions again, so a session started from another tab reaches the card and the panel. Before, the panel missed it until Tickets was opened again. That gap was found while testing, by starting work through the API.
8. Monitor's one-line text removed every `#`, `_`, `*` and `|`, so `Refund#amount` read "Refundamount" and `cart_total` read "carttotal". `plainLine`, now shared in `src/lib/htmlAsText.ts`, removes only Markdown's marks. This changes Monitor's one-line previews too.
9. A thread with one of the person's replies in it, sent or not, never folds under *Show earlier comments*. Otherwise a new comment could push a failed reply out of sight.
10. A comment that was sending when the page closed comes back as not sent, with "The page was closed while it was sending." *Try again* is safe, because it reuses the id.

**Verified:**
- `test/ticketComments.test.ts` (11 tests) and `test/commentDrafts.test.ts` (5) pass.
- The new cases in `test/htmlAsText.test.ts` pass.
- `npm run test:integration` passes. It checks every Linear document, the new ones included, against the live schema.
- The concurrent-send test failed with the server's merge of same-id sends removed. It did so only after the stand-in for Linear was made slow (`delay`); before that it passed either way and proved nothing.
- In a browser, with the stand-in Linear and Claude, on port 4319:
  - threads, an inline comment, a resolved thread, a bot, *via Slack*;
  - writing, sending (slowed), posted;
  - a failure, then *Try again* with the same id;
  - a reply;
  - a draft surviving a reload;
  - nine threads with older ones in Linear;
  - a ticket without comments or sessions;
  - the card idle and waiting for an answer;
  - the popup read-only.

**Not verified:**
- Monitor's discussions after their parts moved to `src/components/Posts.tsx` were not looked at in a browser. The types check, and the markup is the same apart from the one-line text (8).
- Nothing was posted to a real Linear.
