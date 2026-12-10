# Plan: Skills in three tiers — Personal, Experimental, Project

Status: planned 2026-12-09. The person decided the four points in §2 and asked for it to be built the same day. The spike (§3) ran first and confirmed the mechanism.
Names: *Monitor* in this plan is the screen now called PRs (`docs/plans/prs-phase.md`). Monitor is now a different screen (`docs/plans/monitor.md`).

Before changing code, read this file, `README.md`, the invariants of the earlier plans (`review-phase.md` §4, `session-kinds.md` §4, `prs-phase.md` §4, `board-and-merge.md` §5) and `~/.claude/CLAUDE.md`. This repository is public: keep company names, tickets and people out of this file, its tests and its comments.

## 1. Why

What helps Claude Code do the work comes in three tiers:

1. **Personal**: on this Mac, in every project (`~/.claude`).
2. **Experimental**: in one project but not committed. The person is trying it out, so it is gitignored.
3. **Project**: committed. It is part of the project's official setup, and everyone who clones the repository gets it.

Today the **Skills** entry in the navigation opens the Production system screen on its Procedures category. That screen lists skills by Claude Code's scope names (managed, local, project, user), and the person has decided it is the wrong screen for this. The new screen needs to:

- show the three tiers side by side, for skills, commands, agents, plugins and MCP servers;
- move items between tiers, in both directions;
- add new items to any tier from a link, a marketplace, a folder or zip, or by writing one with Claude, with as little friction as possible.

There is also a defect underneath, observed on 2026-12-08 (§3): **Experimental skills do not reach sessions in worktrees**, and worktrees are where Vactory runs work by default. A Review check started a gitignored project skill in a ticket's worktree, and Claude Code answered with its "unknown command" fallback. Vactory had offered that skill as a check because it lists skills from the project's folder. Without fixing this, the Experimental tier would not work for most sessions.

## 2. Decisions

The person decided on 2026-12-09:

| Topic | Decision |
|---|---|
| The Skills screen | Its own screen. It does not use the Production system's map or layout. The Production system screen stays as it is. |
| Changing the repository | Promoting an item to Project, or demoting one out of it, happens **on its own branch and goes through Review**. Vactory commits only that item on a new branch in its own worktree and puts it in Review, where the person creates the pull request. Nothing lands on the branch the project folder or any work is on. |
| Kinds in the first version | Skills, commands and agents; plugins; MCP servers. **Not CLAUDE.md** (§11). |
| Experimental items in worktrees | **One copy, linked.** Every session sees the project folder's experimental items, so an improvement Claude makes from any worktree is made to that one copy. |

Defaults chosen in this plan:

| # | Default | Why |
|---|---|---|
| T-D1 | The tiers are named **Personal**, **Experimental** and **Project**. Each also shows Claude Code's own scope name in small type (user, local, project). | Claude Code's "local" means "this project, not committed". To the person, "local" means "on my machine". Neither label uses the word. |
| T-D2 | An item's tier is read from the file system and git every time, and is never stored. A file under `.claude/` that is tracked is Project. One that is ignored is Experimental. One that is neither is shown in Experimental with an amber **Not ignored** badge and two actions: *Keep experimental* or *Promote*. | The next `git add -A` would commit such a file into unrelated work. |
| T-D3 | New ignore rules go in `.git/info/exclude`, written without a trailing slash: `/.claude/skills/<name>`. Rules that come from the committed `.gitignore` are respected but never edited. | The person already keeps their experimental skills in `.git/info/exclude`. That file is never committed and applies to every worktree of the repository. |
| T-D4 | The screen is a board with three columns, one per tier. Moving is done by dragging a card, or with the card's **Move to…** menu (keyboard and accessibility). A filter above the columns: All · Skills · Commands · Agents · Plugins · MCP servers. Clicking a card opens a detail page, with Back. | The person thinks of these as buckets to move things between. |
| T-D5 | Personal → Project keeps the Personal copy by default. If the person unticks *Keep it in Personal*, Vactory removes the Personal copy when the pull request is merged. | Removing it from Personal also removes it from every other project, so that has to be asked for. |
| T-D6 | Personal → Experimental is always a move, never a copy. | A Personal skill takes precedence over a project skill with the same name (§3), so an experimental copy would never run. |
| T-D7 | **Add to Project** from any source is *add to Experimental, then promote*: a single action that does both steps. | One path into the repository (§2). The person can use it while the pull request is open. |
| T-D8 | **Write with Claude** creates new items in Experimental or Personal only. It uses the skill-creator skill when the person has it, and a plain prompt otherwise. | There is no Project path except promotion (T-D7). |
| T-D9 | The navigation entry stays **Skills**, under System. It shows no count, and an amber dot when an item is *Not ignored*. | The person dislikes counts on headings. That badge is the one state that needs them. |
| T-D10 | Promotion branches are named `worktree-skill-<name>`, in `.claude/worktrees/skill-<name>`. | This follows Claude Code's own convention, so a follow-up session started from Review reopens the same worktree (`server/worktrees.ts`). |

## 3. Verified facts (2026-12-09)

**Observed in the person's projects, read-only**

- A work project keeps 8 of its 9 project skills gitignored, as one line each in `.git/info/exclude`, plus 2 other folders under `.claude/` the same way. One skill is committed. Its `.gitignore` ignores only `settings.local.json` and `worktrees/` under `.claude/`.
- In all 8 of that project's worktrees, `.claude/skills/` contains only the committed skill. None has `settings.local.json` or `CLAUDE.local.md`.
- On 2026-12-08, a Review check sent `/<gitignored skill>` in a worktree session. The transcript records `unknown_command_fallback`: that skill is missing from the available commands, and the committed skill is present.
- Local MCP servers in `~/.claude.json` are keyed by folder path. The person's project has an entry for its own path and none for any worktree path.
- Installed plugins: 3, all at user scope. Known marketplaces: 2 from GitHub, 1 from a folder on this Mac.
- `discovery.ts` reads only the first install record of each plugin (`installs?.[0]`) and ignores its scope and `projectPath`. A plugin installed at local scope for another project would therefore show here. This bug was there before this plan; step 2 fixes it.

**Documented by Claude Code** (read on 2026-12-09; CLI 2.1.333)

- Same-name skills: managed beats personal, and personal beats project. A skill beats a command with the same name. For agents the order is reversed: project `.claude/agents` beats `~/.claude/agents`. Plugin skills are namespaced (`plugin:skill`). [skills](https://code.claude.com/docs/en/skills.md), [sub-agents](https://code.claude.com/docs/en/sub-agents.md)
- In a worktree, Claude Code reads the main checkout's project skills, agents and commands only if the worktree has **no** `.claude/skills` of its own. Once any skill is committed, every worktree has that folder, and the gitignored skills are no longer reached. This matches what was observed. [worktrees](https://code.claude.com/docs/en/worktrees.md)
- `.worktreeinclude` copies gitignored files into a worktree when Claude Code creates it. It does not run when Vactory or git creates the worktree.
- `--add-dir` directories have their `.claude/skills` loaded, and their commands and agents. A folder name that clashes gets a prefix. Skills are watched while a session runs (`/reload-skills` if one does not appear). Agents and commands from `--add-dir` need a new session.
- Plugin scopes: user is `~/.claude/settings.json`, project is `.claude/settings.json`, local is `.claude/settings.local.json` (`enabledPlugins`). Local beats project, which beats user. There is no move command: a move is an install at the new scope plus an uninstall at the old one. `claude plugin marketplace add` accepts `owner/repo`, git URLs, `https://` (fetches a `marketplace.json`) and paths. `/plugin install owner/repo` needs 2.1.337, which is newer than the installed CLI.
- MCP scopes: local is `~/.claude.json` under the project's path, project is `.mcp.json`, user is `~/.claude.json`. `claude mcp add-json <name> -` reads the JSON from stdin, so secrets never appear in the process arguments. `.mcp.json` supports `${VAR}`.
- There is no native "local" folder for skills, commands or agents. Gitignoring them is the only way.

**Spike, run 2026-12-09** (scratch repository; CLI 2.1.333; `initialize` command lists; plugins and MCP in a scratch `CLAUDE_CONFIG_DIR`)

- Reproduced: in a worktree, the gitignored skill is missing. The gitignored command and agent were present only while the worktree had no `.claude/commands` or `.claude/agents` of its own; once one was committed, they were missing too.
- S1 ✔ With `--add-dir <folder>`, where `<folder>/.claude/{skills,commands,agents}/` hold **symbolic links** to the project folder's items, all three are in the worktree session's lists from the start. An item the worktree already reads through is not listed twice.
- S2 ✔ A link added to that folder while the session runs appears in the command list without a restart.
- S3 ✔ A plugin installed at local scope in the project folder is enabled in its worktrees' sessions.
- S4 ✔ A local-scope MCP server of the project folder is present in its worktrees' sessions.
- S5: not needed, because S3 and S4 hold.
- S6: reading a file through a link asks for permission, since Claude Code resolves it to the project folder. Also passing the item's real folder with `--add-dir` removes the prompt for reads. It is still listed once, because the real folder has no `.claude/` inside.
- S7 ✔ `claude --worktree <name>` reopens a worktree made with `git worktree add -b worktree-<name>` (its untracked files were there). Claude Code leaves the worktree **locked** afterwards.
- Git: `git status --ignored` reports a folder whose files are all ignored as the folder alone. Classification therefore lists files with `git ls-files` (tracked, `--others`, `--others --ignored`).

## 4. What the person will see

**Skills** (navigation, under System) opens a full-width page:

- Header: *Skills*, with the lead "What Claude Code can use in ‹project›: yours on this Mac, what you are trying here, and what the project shares." On the right: **Add…**.
- Filter: All · Skills · Commands · Agents · Plugins · MCP servers.
- Three columns. Each has a title, one line of explanation and a **+** that opens Add with that tier chosen:
  - **Personal**: "This Mac · every project" (user)
  - **Experimental**: "This project · only you · not committed" (local)
  - **Project**: "This project · everyone · in the repository" (project)
- A card shows the name, its kind, *Auto* or *Manual* for skills and commands, and one line of description. Its badges:
  - **Not ignored** (amber, T-D2).
  - **In Review →** while a promotion or demotion is open. The card stays in its current column. A faint copy in the target column links to the work in Review.
  - **Hidden by Personal** on a project item whose name is also in Personal, and **Hides the project's** on that Personal item (§3, precedence).
  - **Changed** on a Project item with uncommitted edits in the project folder.
  - Plugins: the marketplace, the version, and what the plugin contains (skills, hooks, MCP servers). MCP servers: the transport and the host or command.
- Below the board, items that cannot be moved are summarised: "Also available: N from Anthropic (claude.ai) · N bundled in plugins · N from your organization", with **Show**. This is the same rule as the Production system's `provider`.
- If the project folder is not on its base branch: "The project folder is on ‹branch›. Project shows what is committed there."

**Moving.** A card is dragged to another column, or moved with **Move to…**. A sheet then says exactly what will happen, and the person confirms (§6.4). For example: "Vactory commits `.claude/skills/review-sql` on a new branch from `main` and puts it in Review. You create the pull request there. Until it is merged, you keep using it as Experimental."

**Detail page** (clicking a card): the rendered `SKILL.md` or file, the list of its files, where it lives, which tier it is in and why (for example "Ignored by `.git/info/exclude`, line 15"), and for an Experimental item, that it is available in the project folder and in Vactory's worktree sessions. It has the same Move to… menu, plus **Show in Finder** and **Move to Trash**.

**Add…** is a sheet with a tier chooser and four tabs:

1. **Link**: paste a URL. Vactory works out what it is (a GitHub folder with `SKILL.md`, a plugin, a marketplace, a raw `.md`, a `.zip`) and shows a preview before anything is added: the files; what would run on its own (hooks, MCP server commands, scripts); allowed tools; whether Claude may use it on its own. If it cannot tell what the link is, it asks for the kind.
2. **Marketplace**: the known marketplaces and their plugins, with search. Each plugin has **Install** with a tier choice. **Add a marketplace** takes `owner/repo`, a git URL, a URL or a path. Suggested when missing: `anthropics/skills` and `anthropics/claude-plugins-community`.
3. **From your Mac**: **Choose Folder…**, or drop a folder or `.zip` (for example a plugin someone shared as a zip). The same preview follows.
4. **Write with Claude**: a sentence about what the skill should do. This opens a session that writes it into Experimental or Personal (T-D8).

## 5. Invariants

- **S-I1.** Every skill, command and agent in the project folder is available to every session Vactory starts in the project, whether in the folder or in a worktree. When the worktree's own checkout has an item at the same path, that copy wins. (This fixes the observed defect, and covers pending promotions and the time between a merge and the folder catching up.)
- **S-I2.** The tier shown is what git and the file system say now (T-D2). An Experimental item can never be committed by accident: Vactory writes its ignore rule *before* it writes the files.
- **S-I3.** Vactory changes what the repository tracks only through a promotion or demotion branch, which goes to Review. It never commits on the project folder's branch or on a work item's branch.
- **S-I4.** A move never loses content. The target is written and checked before the source is removed. Removed files go to the Trash. If the target already has an item with the same name, the move is refused, never overwritten.
- **S-I5.** Nothing from outside runs, or reaches a tier, before the person has seen what it contains and confirmed. Vactory never executes downloaded files. Each download goes into a new, empty folder under `FACTORY_HOME/incoming/`. Archives cannot write outside it, symbolic links are rejected, and there are size and file-count limits.
- **S-I6.** Secrets never reach the browser or the repository. MCP `env` and header values stay on the server. Promoting MCP to Project writes `${NAME}` references in their place and shows them before the commit.
- **S-I7.** Claude Code's own records (installed plugins, marketplaces, MCP in `~/.claude.json`) change only through the `claude` CLI. Committed files (`.claude/settings.json`, `.mcp.json`) change only on a promotion or demotion branch.
- **S-I8.** Vactory removes only links it made itself, in its own link folders. It never removes a file in a worktree.
- The invariants of the earlier plans keep holding. The Production system screen does not change, except that the navigation no longer sends Skills there.

## 6. Mechanisms

### 6.1 Tier of an item (server, read-only)

- Skills, commands and agents in the project folder: one `git ls-files -z` and one `git status --porcelain=v2 --ignored -z`, both limited to `.claude/skills`, `.claude/commands` and `.claude/agents`. For each ignored item, `git check-ignore -v --no-index` gives the file and line that ignore it, for the detail page and for removing a rule.
- Personal: `~/.claude/{skills,commands,agents}`, as `discovery.ts` reads them today.
- Plugins: from `installed_plugins.json` records and `enabledPlugins` by scope. A local or project record counts only when its `projectPath` is this project, which fixes the `installs?.[0]` bug.
- MCP: by scope, as `discovery.ts` reads them, with values redacted.
- Built on `discover()`. No second parser.

### 6.2 Experimental items in worktrees (S-I1)

- Before Vactory starts or resumes a session in a worktree, it rebuilds `FACTORY_HOME/links/<projectId>/<worktree>/.claude/{skills,commands,agents}/`. That folder holds one symbolic link for each item in the project folder that the worktree's checkout lacks. Vactory then passes `--add-dir` with that folder, plus the real folder of each linked skill (S6: reading a skill's own files asks nothing).
- When a tier changes, Vactory updates the link folder of every worktree that has a session running. Skills are watched (§3). New commands and agents need a new session, and the card's detail page says so.
- Sessions in the project folder need nothing: the files are there.
- Local plugins and MCP need nothing (S3, S4).
- Known limit, which the page states: a session started in a worktree from a terminal, not from Vactory, does not get Experimental items.

### 6.3 Promotion and demotion through Review

1. `git worktree add -b worktree-skill-<name> .claude/worktrees/skill-<name> <base>`, where the base comes from `baseRefFor()`.
2. The change is written in that worktree with real files, not links:
   - skill, command or agent: copy it in, then `git add -f` (an ignore rule in the committed `.gitignore` must not stop it);
   - plugin: `.claude/settings.json` gets `enabledPlugins[id] = true` and, if missing, `extraKnownMarketplaces[marketplace] = { source }`;
   - MCP: `.mcp.json` gets the server with `${NAME}` references;
   - demotion: the files or keys are removed.
   Then a commit with the person's git identity: "Add the ‹name› skill to the project" or "Take the ‹name› skill out of the project".
3. A work item with no ticket and no session, created in phase Review, titled "Add skill: ‹name›". From there it works like any other Review work: Create pull request, Monitor, Merge. Send back to Work starts a follow-up session in that worktree (S7).
4. Refused, with the reason: a plugin whose marketplace is a folder on this Mac (teammates cannot reach it), and an MCP server whose command is a path under the person's home folder, until the person confirms that is intended.
5. When Vactory sees the pull request merged, as Monitor already does:
   - for a promotion, it removes the exclude rule once the project folder's checkout tracks the item;
   - for Personal → Project without *Keep it in Personal*, it moves the Personal copy to the Trash;
   - for a demotion to Experimental, the project folder still tracks the item until it pulls, and pulling deletes it. So at demotion time Vactory keeps a copy under `FACTORY_HOME/held/<projectId>/` and adds the exclude rule. It puts the copy back when the folder no longer tracks the item and the files are gone.
   - for a demotion to Personal, the Personal copy was written at demotion time. It takes precedence, so nothing changes for the person while the pull request is open.

### 6.4 Moves on this Mac (no repository change)

| Kind | Personal ↔ Experimental |
|---|---|
| Skill, command, agent | Write the exclude rule (to Experimental), copy, compare, then move the source to the Trash and remove the rule (from Experimental). The sheet names the other projects that lose a Personal item. |
| Plugin | `claude plugin install <id> --scope local\|user`, then `claude plugin uninstall <id> --scope user\|local`. |
| MCP server | `claude mcp add-json <name> - --scope local\|user` with the JSON on stdin, then `claude mcp remove <name> --scope …`. |

Every move to or from Project uses §6.3.

### 6.5 Adding

- From a link: GitHub links go through `gh api`, so private repositories the person can see work. Other links are a plain HTTPS fetch. The download lands in `FACTORY_HOME/incoming/<id>/` (S-I5), and a preview is built from it. Add copies from there into the tier with the move code (§6.4).
- Marketplace: read `known_marketplaces.json` and each marketplace's `.claude-plugin/marketplace.json`. Add a marketplace with `claude plugin marketplace add <source> --scope user` (known marketplaces are per user, §3). Install with `claude plugin install <plugin>@<marketplace> --scope <tier>`. To Project, use §6.3.
- From the Mac: the same as a link, from a chosen folder or an uploaded zip. This reuses the existing `/projects/choose`.
- Write with Claude: a session in the project folder, started from Skills, with the tier's target path and the ignore rule written before it starts (S-I2).

## 7. Data and API

- `shared/skills.ts`:
  - `Tier = 'personal' | 'experimental' | 'project'`;
  - `TierItem { id, kind, name, description?, invocation?, tier, why (the rule or file that decides the tier), badges: ('not-ignored' | 'changed' | 'hidden-by-personal' | 'hides-project')[], pending?: { workItemId, to: Tier } }`;
  - `AddPreview { id, kind, name, files, runs: string[], allowedTools?, invocation? }`.
- `server/skillTiers.ts`: classification (§6.1), moves (§6.4) and the promotion setup (§6.3).
- `server/linkFolders.ts`: §6.2.
- `server/skillSources.ts`: links, archives, marketplaces (§6.5).
- Routes, under `/projects/:id/skills`:
  - `GET /` (the board);
  - `GET /:item` (detail);
  - `POST /move { item, to, keepPersonal? }`;
  - `POST /add/inspect { url } | upload`, then `POST /add { preview, tier }`;
  - `GET /marketplaces` and `POST /marketplaces { source }`;
  - `POST /write { tier, prompt }`.
- Work items: one optional field, `skillChange?: { item: string; from: Tier; to: Tier; keepPersonal?: boolean }`. It lets the merge handler finish §6.3 step 5, and lets the board show **In Review**.
- Sessions: the adapter takes `addDirs?: string[]`, plus `settings?` and `mcpConfig?` if S3 or S4 need them. The session manager computes them for worktree sessions on start and on resume.
- UI: `workspace: 'skills'` with the address `#skills/<p>[/<item>]`, which is one history step (`writeHash`). `showList('skills')` no longer selects System's Procedures. Components: `src/components/skills/SkillsWorkspace.tsx` (board), `SkillDetail.tsx` and `AddSheet.tsx`.

## 8. Steps

Each step ends with its tests passing. Steps 1 and 2 are useful on their own.

0. **Spike (S1–S7)** in a scratch repository with the real CLI and the person's own login, with nothing installed in their configuration. For S3 and S4, use a scratch `CLAUDE_CONFIG_DIR`, or skip them if Claude Code cannot report its command list without a login there. Record the results in §3. If S1 fails, stop and report.
1. **Experimental items reach worktree sessions** (§6.2, S-I1, S-I8): the link folders and `--add-dir`. This fixes the observed defect before any new screen exists.
2. **Tier inventory** (§6.1), with the plugin install-record fix in `discovery.ts`, and `GET /skills`.
3. **Skills screen, read-only** (§4): board, filter, badges, detail page, navigation. The Production system screen is left as it is.
4. **Moves on this Mac** (§6.4) for all three kinds, plus *Keep experimental* for items that are Not ignored.
5. **Promotion and demotion through Review** (§6.3), including the steps after a merge and the held copies.
6. **Add**: from the Mac, from a link, the marketplace, and write with Claude (§6.5), in that order.
7. **README**: a "Skills" section on the three tiers, how worktree sessions get Experimental items, and the known limit.

## 9. Tests

- Classification: tracked, ignored by `.git/info/exclude`, ignored by `.gitignore`, and neither. A tracked file that an exclude rule also matches is still Project. An item hidden by Personal.
- Exclude rules: written without a trailing slash; removing one leaves the person's other lines untouched; a symbolic link at the same path is ignored too.
- Link folders: an item the checkout has is not linked; an item removed from the project folder disappears from the link folder; a real file is never removed (S-I8).
- Moves: a name collision is refused; a failure between copying and removing leaves the source intact (S-I4).
- Promotion: creates the branch, the worktree, a single commit with only that item, and the work item in Review. The project folder's branch and working tree are unchanged (S-I3). Demotion holds the copy and puts it back after a pull is simulated.
- Archives: a path that escapes the folder, a symbolic link, too many files, or too large, is refused before anything is written (S-I5).
- MCP to Project: no secret value in the committed `.mcp.json` (S-I6).
- Plugins: a local install record for another project does not show.
- Integration with `fake-claude`: a worktree session receives `--add-dir`, and the Review check list for a worktree contains only skills that session can run.
- Full suite one file at a time (`--no-file-parallelism`), in the background.

## 10. Verification

Dev server on port 4318 with a scratch `FACTORY_HOME`, never touching the person's 4317. The scratch git repository has one committed skill and two experimental ones.

1. Start a worktree session. Claude Code's command list contains the experimental skills (observed, not inferred). Run one from that session.
2. In the browser, drag an experimental skill to Personal and back. Check the files, the exclude rule and the Trash.
3. Promote one to Project. Check the branch, the commit and the work item in Review. The scratch folder's branch and `git status` must be unchanged.
4. Add from a GitHub skill folder and from a zip. Check the preview and that nothing ran.
5. Do one real plugin move (user ↔ local) only in a scratch `CLAUDE_CONFIG_DIR`. The person's own plugins are not touched.

## 11. Out of scope

- **CLAUDE.md** tiers (`~/.claude/CLAUDE.md`, `CLAUDE.local.md`, `CLAUDE.md`). Moving these means moving sections between files, not whole files. The person left them out of the first version.
- Hooks, permissions and other settings as tiers.
- Other ignored folders under `.claude/` that are not skills, commands or agents (for example a tool's own data folder). They are not shown and not linked.
- Experimental items for worktree sessions started outside Vactory (§6.2).
- Editing skills inside Vactory; claude.ai-synced skills; Improve experiments that produce an Experimental skill, which is a natural later connection.

## 12. Implementation notes (2026-12-09)

Built the same day on `review-phase`, not committed. Files: `server/linkFolders.ts`, `skillTiers.ts`, `skillMoves.ts`, `skillPromotion.ts`, `skillSources.ts`, `skillAdd.ts`, `claudeCli.ts`, `skillsApi.ts`, and `src/components/skills/`. Routes live under `/projects/:id/skill-tiers`, because `/projects/:id/skills` was already the composer's command list.

**Differences from the plan**
- The worktree mechanism is a link folder per worktree passed with `--add-dir` (§6.2), not links inside the worktrees. This is the "one linked copy" the person chose, and it was confirmed by the spike (§3). It also passes each linked skill's real folder (S6).
- When Vactory makes a worktree for a promotion, it adds `/.claude/worktrees` to `.git/info/exclude` if that path is not already ignored. Claude Code does not ignore its own worktree folder (observed with 2.1.333), and the person's repositories already ignore it.
- A plugin from a folder or a zip goes into a marketplace of Vactory's own, `FACTORY_HOME/plugin-marketplace`. The installed CLI (2.1.333) cannot install a plugin that has no marketplace. Such a plugin cannot go to Project.
- An MCP server whose arguments or address look like they hold a secret is refused for Project, not only warned about. The check is a heuristic: key, token, secret, password, auth, or a long value after `=`.
- If a commit hook refuses a promotion's commit, the work is still put in Review with the change uncommitted, for Review's Commit, and the toast quotes the hook.
- Not built: dropping a folder or zip on the page (the browser does not give its path; macOS's Choose dialogs and a typed path do instead); **Show in Finder** and **Move to Trash** on an item's page; Write with Claude into Personal (it writes into Experimental and says so).
- Item ids are `<kind>:<tier>:<path>`, with the path relative to the project or under `~`, so that addresses stay short.

**Verified**
- Unit and integration tests: `test/linkFolders.test.ts`, `skillTiers.test.ts`, `skillMoves.test.ts`, `skillPromotion.test.ts` and `skillSources.test.ts`. The promotion tests simulate the person's pull with `git merge --ff-only`. That showed git replaces the ignored Experimental copy with the committed one without complaint.
- In the browser, on port 4318 with a scratch home, project and `CLAUDE_CONFIG_DIR`:
  - the board, and Keep experimental;
  - a skill moved Personal → Experimental (exclude line, git status clean, the source in the stand-in Trash);
  - a plugin moved user → local with the **real** CLI (install record and settings checked);
  - an MCP server moved user → local with the **real** CLI (`mcp add-json -`), its settings unchanged;
  - a skill promoted to Project (one commit, one file, the project folder's branch and status unchanged, and the work in Review with no session);
  - a skill added from a folder, and one from a public GitHub folder link;
  - a public marketplace added with the real CLI, and one of its plugins installed to Project (`.claude/settings.json` committed on the branch with its GitHub marketplace).

**Not verified**
- A real pull request and merge of a promotion: the steps after the merge are covered only by the tests.
- `claude plugin install` at a second scope while the plugin is installed at another scope was not run on its own. The user → local move ran install then uninstall, and the records came out right.
- A worktree session in Vactory with the real CLI. The spike ran the real CLI with the same flags, and Vactory's arguments are covered by the stand-in.
