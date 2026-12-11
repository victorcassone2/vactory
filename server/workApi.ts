/**
 * API for work items: the work in progress, from its sessions to its review and pull request.
 * A phase changes only here, by the person's action, or by what GitHub reports (I4). The ticket follows
 * the person's moves on the Linear board (shared/board.ts); what GitHub reports never moves it (B1).
 */
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { BoardResult, BoardTarget } from '../shared/board';
import { deriveStatus, isWorking } from '../shared/session';
import { canCommit, closedByYou, inReview, latestChecks, mergeGate, withTicketLink, workSessionOf, type AddressedReport, type PrActivity, type PrRun, type ReviewStatus, type ReviewSkill, type TicketMove, type WorkChanges, type WorkItem, type WorkItemListed } from '../shared/work';
import { parseAddressed } from '../shared/fixes';
import { MAX_RANGE, quoteOf } from '../shared/notes';
import { requestCheckout } from './api';
import type { ClaudeCodeAdapter } from './claude/adapter';
import { runOnce } from './claude/runOnce';
import { SESSION_ID_RE } from './claude/transcripts';
import { followWork, pickedStatus, type AfterMerge } from './board';
import { badRequest, conflict, HttpError, parseBody as body } from './errors';
import { addedDiff, baseBranchOf, changeDiff, changedFiles, checkoutListed, commits, defaultBase, diffFile, diffStat, fetchBranch, forgetCheckouts, gitDiff, gitStatus, mergeBase, ownCommitMessages, projectCheckouts, refExists, safeRef } from './git';
import { commitFiles, isPublished, LOGIN, remoteBranches, removeWorktree, renameBranch, unpushedCommits, type GitHub, type PrFacts } from './github';
import type { ImproveStore } from './improve';
import type { LinearClient } from './linearClient';
import { branchVsOrigin } from './prActivity';
import type { PullRequests } from './pullRequests';
import type { ReviewStore } from './prReviews';
import { changeFileLines, checkOutcomes, checkReports, hasNoBranch, itemBase, itemCheckout, itemHead, itemRoot, NO_BRANCH, outcomeText, requireCheckout, reviewBranch, reviewFacts, reviewRefusal, workFiles } from './review';
import { kindOf, sessionKinds } from './sessionKinds';
import { addressedReportPrompt, checkPrompt, clip, commitDraftPrompt, learnEvidence, addressPrompt, parseCommitDraft, parsePrDraft, prDraftPrompt, reflectPrompt, sendBackPrompt, type CheckContext } from './reviewPrompts';
import type { MonitorStore } from './monitor';
import type { SessionManager } from './sessions';
import type { Project, Store } from './store';
import { CODE_REVIEW, type Investigator, type SystemService } from './systemApi';
import { runnableSkills, SKILL_NAME, STATE_ID } from './ticketsApi';
import type { TicketStore } from './tickets';
import { movePhase, type WorkStore } from './work';

export interface WorkDeps {
  store: Store;
  manager: SessionManager;
  work: WorkStore;
  tickets: TicketStore;
  linear: LinearClient;
  system: SystemService;
  improve: ImproveStore;
  investigate: Investigator;
  github: GitHub;
  prs: PullRequests;
  adapter: ClaudeCodeAdapter;
  afterMerge: AfterMerge;
  reviews: ReviewStore;
  /** Monitor's links: the Sentry issues a piece of work is a fix for (S-D9). */
  monitor: MonitorStore;
}

/** Pull request templates GitHub recognises, in the order it looks for them. */
const PR_TEMPLATES = ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md', 'docs/pull_request_template.md', 'docs/PULL_REQUEST_TEMPLATE.md'];

async function prTemplate(root: string): Promise<{ path: string; text: string } | null> {
  for (const rel of PR_TEMPLATES) {
    const text = await readFile(join(root, rel), 'utf8').catch(() => null);
    if (text?.trim()) return { path: rel, text };
  }
  const dir = await readdir(join(root, '.github', 'PULL_REQUEST_TEMPLATE')).catch(() => [] as string[]);
  const first = dir.filter((f) => f.endsWith('.md')).sort()[0];
  const text = first ? await readFile(join(root, '.github', 'PULL_REQUEST_TEMPLATE', first), 'utf8').catch(() => null) : null;
  return first && text ? { path: `.github/PULL_REQUEST_TEMPLATE/${first}`, text } : null;
}

/** A refusal the page acts on (offer to commit, confirm, sign in), with what it needs. */
function refuse(res: Response, code: string, error: string, extra: Record<string, unknown> = {}) {
  res.status(409).json({ error, code, ...extra });
}

/** New sessions for an item work in its worktree (Claude Code reopens it by name), or the project's folder. */
const inCheckout = (item: WorkItem) => (item.checkout.kind === 'worktree' ? { worktree: item.checkout.name } : {});
/** A short, stable name for a check's fix: its place and problem. Its index can change when the check's session continues. */

/** Comment ids from the last read of a pull request (GitHub node ids). */
const COMMENT_IDS = z.array(z.string().min(1).max(200)).max(100);

/** The files a commit, or its message, is for. */
const COMMIT_PATHS = z.array(z.string().min(1).max(4096)).min(1, 'Choose the files to commit').max(10_000);

const BEHIND = 'The remote has commits this branch does not. Ask the PR session to pull them first.';

/** A comment's first line of text, for an observation's title: without HTML (bots' comments are full of it) or Markdown marks. */
const firstLine = (text: string) =>
  text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .split('\n')
    .map((l) => l.replace(/^[\s#>*_`-]+|[*_`\s]+$/g, ''))
    .find(Boolean) ?? '';

/**
 * Skills that can run in Review: the person's own (System's list); the skills of their enabled
 * plugins, by the name Claude Code gives them (`plugin:skill`); then commands Claude Code itself
 * reported in this project's sessions (built-in ones, e.g. code-review), so only commands that exist
 * are offered.
 */
export async function reviewSkills(system: SystemService, manager: SessionManager, p: Project): Promise<ReviewSkill[]> {
  const out = new Map<string, ReviewSkill>();
  for (const s of await runnableSkills(system, p)) out.set(s.name, { name: s.name, description: s.description, source: 'yours', scopeLabel: s.scopeLabel });
  for (const a of (await system.inventory(p)).artifacts) {
    if (!a.plugin || (a.kind !== 'skill' && a.kind !== 'command') || a.invocation === 'claude') continue;
    const name = `${a.plugin}:${a.name.replace(/^\//, '')}`;
    if (!out.has(name) && SKILL_NAME.safeParse(name).success) out.set(name, { name, description: a.description ?? '', source: 'plugin', scopeLabel: a.scopeLabel });
  }
  for (const state of manager.projectStates(p.id)) {
    for (const c of state.commands) if (!out.has(c.name) && SKILL_NAME.safeParse(c.name).success) out.set(c.name, { name: c.name, description: c.description, source: 'claude-code' });
  }
  return [...out.values()];
}

export function createWorkApi({ store, manager, work, tickets, linear, system, improve, investigate, github, prs, adapter, afterMerge, reviews, monitor }: WorkDeps): Router {
  const api = Router();
  const { observePr, activityOf, chosenComments } = prs;
  const project = (req: Request) => store.getProject(String(req.params.projectId));
  const itemParam = (req: Request) => {
    const id = String(req.params.item);
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw badRequest('Invalid work item');
    return id;
  };
  const skillParam = async (p: Project, req: Request) => {
    const { skill } = body(z.object({ skill: SKILL_NAME }).strict(), req);
    if (!(await reviewSkills(system, manager, p)).some((s) => s.name === skill)) throw badRequest(`/${skill} is not a skill or command available in this project`);
    return skill;
  };

  /** The ticket follows the work's move, after it (B3); undefined for work without a ticket. */
  const follow = async (item: WorkItem, target: BoardTarget, opts: { sendingBack?: boolean; back?: boolean } = {}): Promise<{ board?: BoardResult }> => (item.ticket ? { board: await followWork(linear, item.ticket, target, opts) } : {});

  /** What is in the item's checkout now. For work in the project's folder without a branch of its own, by the branch its session worked on (K5). */
  async function gitOf(p: Project, item: WorkItem, opts: { tree?: boolean } = {}) {
    const s = hasNoBranch(item) ? workSessionOf(item) : undefined;
    const branch = s ? await manager.branchOf(p, s.sessionId) : undefined;
    // A name from a transcript that git would not be safely given is not measured, and neither is another branch in its place.
    if (branch && (await refExists(p.path, `refs/heads/${branch}`).catch(() => null)) === null) return { exists: true, branch, uncommitted: [] };
    return (await itemCheckout(p, item, { ...opts, branch })).git;
  }

  /** The item's sessions that change code or check it and are running now. */
  const runningSessions = (p: Project, item: WorkItem) => {
    const ids = new Set(item.sessions.filter((s) => s.role !== 'improve').map((s) => s.sessionId));
    return manager.projectStates(p.id).filter((s) => ids.has(s.sessionId) && (isWorking(deriveStatus(s)) || s.background.length > 0)).length;
  };

  /** A ticketless item takes its first session's title once the session has one, and keeps it. */
  async function titled(p: Project, item: WorkItem): Promise<WorkItem> {
    if (item.title || !item.sessions[0]) return item;
    const title = await manager.titleOf(p, item.sessions[0].sessionId);
    if (!title) return item;
    await work.setTitle(p.id, item.id, title);
    return { ...item, title };
  }

  api.get('/projects/:projectId/work', async (req, res) => {
    const p = project(req);
    const checkouts = new Set((await projectCheckouts(p.path)).map((c) => c.path));
    const out: WorkItemListed[] = await Promise.all(
      (await work.list(p.id)).map(async (i) => ({ ...(await titled(p, i)), checkoutExists: i.checkout.kind === 'main' || checkouts.has(i.checkout.path) })),
    );
    res.json(out);
  });

  /** `tree=1`: with the fingerprint of the uncommitted changes, which Commit needs. */
  api.get('/projects/:projectId/work/:item', async (req, res) => {
    const p = project(req);
    const item = await titled(p, await work.get(p.id, itemParam(req)));
    res.json({ item, git: await gitOf(p, item, { tree: req.query.tree === '1' }) });
  });

  /**
   * The person moves the work into Review (also when its wait for confirmation is over), sends it back
   * to Work, or, once its open pull request has been worked on again, returns it to PRs (I4).
   */
  api.post('/projects/:projectId/work/:item/phase', async (req, res) => {
    const p = project(req);
    const { to, note } = body(z.object({ to: z.enum(['review', 'work', 'pr']), note: z.string().trim().max(20_000).optional() }).strict(), req);
    const id = itemParam(req);
    const current = await work.get(p.id, id);
    if (current.phase === to && !current.waiting) return res.json(current);
    const open = !!current.pr?.url && current.pr.state !== 'merged' && current.pr.state !== 'closed';
    const allowed = to === 'review' ? current.phase === 'work' || !!current.waiting : to === 'pr' ? open && (current.phase === 'work' || current.phase === 'review') : current.phase === 'review' || current.phase === 'pr';
    if (!allowed) throw conflict(to === 'pr' && !open ? 'This work has no open pull request.' : `This work is in ${current.phase}; it cannot move to ${to}.`);
    if (to === 'review' && current.waiting) {
      const { git } = await requireCheckout(p, current);
      if (!git.ahead && !git.uncommitted.length) throw conflict(`Nothing to review yet: no changes against ${git.baseRef ? baseBranchOf(git.baseRef) : 'the base branch'}.`);
    }
    const moved = await work.update(p.id, id, (i) => movePhase(i, to, 'you', note || undefined));
    // Into Review the ticket stays; it moves to In Review only with an open pull request (B-D12).
    res.json({ ...moved, ...(to === 'work' ? await follow(moved, 'working', { sendingBack: true }) : to === 'pr' ? await follow(moved, 'reviewing') : {}) });
  });

  /**
   * Wait for confirmation: the work may be finished, but someone else has to say so (product, another
   * repository's pull request). It leaves Work for Review, in a group of its own, with what it waits for
   * (B8). There need not be anything to review. The session and the ticket are left alone.
   */
  api.post('/projects/:projectId/work/:item/wait', async (req, res) => {
    const p = project(req);
    const { on } = body(z.object({ on: z.string().trim().min(1, 'Write what it is waiting for').max(5000) }).strict(), req);
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        if (i.phase !== 'work' && i.phase !== 'review') throw conflict(i.phase === 'pr' ? 'Its pull request is open: it waits for its reviewers in PRs.' : 'This work is done.');
        if (i.waiting) i.waiting.on = on;
        else movePhase(i, 'review', 'you', on.slice(0, 2000), on);
      }),
    );
  });

  /** Not while a pull request is open, where GitHub decides. Twice is the same as once. */
  async function closeWork(p: Project, id: string): Promise<WorkItem> {
    let item = await work.get(p.id, id);
    if (item.phase === 'done') return item;
    const openPr = `Pull request${item.pr?.number ? ` #${item.pr.number}` : ''} is open, so GitHub decides when this work is done: merge it in PRs, or close it on GitHub.`;
    if (item.phase === 'pr') throw conflict(openPr);
    // Work sent back from PRs still has its pull request, which is not polled meanwhile: ask GitHub.
    if (item.pr?.url && item.pr.state !== 'closed') {
      const facts = await github.view((await itemRoot(p, item)) ?? p.path, item.pr.url);
      if (!facts) throw conflict('GitHub did not answer about this work’s pull request. Is `gh` signed in?');
      item = await observePr(p.id, item, facts);
      if (item.phase === 'done') return item;
      if (facts.state === 'open') throw conflict(openPr);
    }
    return work.update(p.id, item.id, (i) => {
      if (i.phase === 'work' || i.phase === 'review') movePhase(i, 'done', 'you');
      else if (i.phase === 'pr') throw conflict(openPr); // a pull request was created at the same moment
    });
  }

  /**
   * Close work: the person says it is done without a pull request. Only the phase changes: no session,
   * file or branch is touched, and the ticket only moves to a status the person picked with it, once the
   * work is done (B1, B3). `from`: the status they were shown.
   */
  api.post('/projects/:projectId/work/:item/close', async (req, res) => {
    const { ticketState } = body(z.object({ ticketState: z.object({ to: STATE_ID, from: STATE_ID }).strict().optional() }).strict(), req);
    const item = await closeWork(project(req), itemParam(req));
    res.json({ ...item, ...(ticketState && item.ticket ? { board: await pickedStatus(linear, item.ticket, ticketState) } : {}) });
  });

  /** Reopen work the person closed: back to Work, unless its checkout is gone or other open work has it. */
  api.post('/projects/:projectId/work/:item/reopen', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    if (closedByYou(item) && item.checkout.kind === 'worktree') {
      forgetCheckouts(); // as it is now, not as cached
      if (!(await checkoutListed(p.path, item.checkout.path))) throw conflict(`Its worktree, ${item.checkout.name}, was removed, so there is nowhere to continue. Start new work${item.ticket ? ` from ${item.ticket.identifier}` : ''} instead.`);
    }
    res.json(await work.reopen(p.id, item.id));
  });

  /** The change itself: files and commits since the merge-base with the base, and what is uncommitted. */
  api.get('/projects/:projectId/work/:item/changes', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    if (hasNoBranch(item)) return res.json({ git: { exists: true, uncommitted: [] }, files: [], all: [], commits: [], error: NO_BRANCH } satisfies WorkChanges);
    const head = itemHead(item);
    // With the fingerprint: checks' staleness and Commit are about the code as shown. The range is read at the same time.
    const [{ root, git }, range, now] = await Promise.all([
      itemCheckout(p, item, { tree: true }),
      Promise.all([itemRoot(p, item), itemBase(p, item)]).then(async ([r, base]) => {
        const mb = r && base ? await mergeBase(r, base, head) : null;
        return mb ? Promise.all([changedFiles(r!, mb, head), commits(r!, mb, head)]) : null;
      }),
      workFiles(p, item),
    ]);
    const out: WorkChanges = { git, files: range?.[0] ?? [], all: now?.files ?? range?.[0] ?? [], commits: range?.[1] ?? [] };
    if (!root || !git.exists) return res.json({ ...out, error: 'This work’s checkout no longer exists.' });
    if (!git.baseRef) return res.json({ ...out, error: 'There is no base branch to compare with.' });
    if (!range) return res.json({ ...out, error: `This branch and ${git.baseRef} share no history.` });
    res.json(out);
  });

  /** One file's diff: committed since the merge-base, or (uncommitted=1) against HEAD. */
  api.get('/projects/:projectId/work/:item/diff', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const path = String(req.query.path ?? '');
    if (!path || path.length > 4096) throw badRequest('path is required');
    if (hasNoBranch(item)) throw conflict(NO_BRANCH);
    if (req.query.all === '1') {
      // The file's whole change now (WorkChanges.all): what notes are written on.
      const w = await workFiles(p, item);
      const file = w?.files.find((f) => f.path === path);
      if (!w || !file) return res.json({ diff: '', truncated: false });
      if (file.status !== 'untracked') return res.json(await diffFile(w.root, w.mb, w.current === 'worktree' ? undefined : w.current, path));
      const r = await changeFileLines(w, path, 'RIGHT');
      return res.json('error' in r ? { diff: '', truncated: false, error: r.error } : { diff: addedDiff(r.lines), truncated: false });
    }
    const [root, base] = await Promise.all([itemRoot(p, item), itemBase(p, item)]);
    if (!root) throw conflict('This work’s checkout no longer exists.');
    if (req.query.uncommitted === '1') {
      // In the project's folder, uncommitted files belong to the work only while its branch is checked out.
      if (item.checkout.kind === 'main' && item.checkout.branch && (await gitStatus(root)).branch !== item.checkout.branch) return res.json({ diff: '', truncated: false });
      return res.json(await gitDiff(root, path));
    }
    const mb = base ? await mergeBase(root, base, itemHead(item)) : null;
    res.json(mb ? await diffFile(root, mb, itemHead(item), path) : { diff: '', truncated: false });
  });

  /** Update base: fetch the base branch from origin, only on the person's click. */
  api.post('/projects/:projectId/work/:item/fetch', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const baseRef = await itemBase(p, item);
    if (!baseRef?.startsWith('origin/')) throw conflict('The base is not a branch of origin, so there is nothing to fetch.');
    const r = await fetchBranch((await itemRoot(p, item)) ?? p.path, baseBranchOf(baseRef));
    if (!r.ok) throw conflict(`git fetch failed: ${r.error}`);
    res.json({ ok: true });
  });

  /**
   * Send back to Work: the person's note and chosen findings go to the session that did the work
   * (resumed in its worktree), or to a new follow-up session in the same worktree. Phase: work.
   */
  api.post('/projects/:projectId/work/:item/send-back', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const input = body(z.object({ note: z.string().trim().min(1, 'Write what needs to change').max(20_000), findings: z.array(z.string().max(40)).max(100).default([]), newSession: z.boolean().default(false), moveTicketBack: z.boolean().default(false) }).strict(), req);
    const item = await work.get(p.id, id);
    if (item.phase !== 'review' && item.phase !== 'pr') throw conflict('Only work in Review, or with a pull request, can be sent back.');
    if (!(await itemRoot(p, item))) throw conflict('This work’s checkout no longer exists.');
    const text = sendBackPrompt(input.note, item.findings.filter((f) => input.findings.includes(f.id) && f.status === 'open'), item);
    let sessionId: string;
    if (input.newSession) {
      sessionId = await manager.startWith(p, text, undefined, [], inCheckout(item));
      await work.addSession(p.id, id, { sessionId, role: 'follow-up' });
    } else {
      const target = workSessionOf(item);
      if (!target) throw conflict('This work has no work session to send it to. Start a new follow-up session instead.');
      sessionId = target.sessionId;
      await manager.load(p, sessionId);
      await manager.send(sessionId, text);
    }
    const sent = await work.update(p.id, id, (i) => movePhase(i, 'work', 'you', input.note.slice(0, 2000)));
    res.json({ item: sent, sessionId, ...(await follow(sent, 'working', { sendingBack: true, back: input.moveTicketBack })) });
  });

  /**
   * Fix in Review (docs/plans/review-fixes.md): the message the person read and edited goes, as it is (F1), to
   * the work session, resumed in its checkout, or to a new follow-up session there. It carries only the fixes
   * and notes they ticked (F2), which are recorded with the session and the time (F5). The work stays in
   * Review and the ticket where it is (F3).
   */
  api.post('/projects/:projectId/work/:item/fixes', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const input = body(
      z
        .object({
          text: z.string().max(100_000).refine((t) => t.trim().length > 0, 'Write the message'),
          fixes: z.array(z.object({ checkId: z.string().max(40), key: z.string().max(40) }).strict()).max(200).default([]),
          findings: z.array(z.string().max(40)).max(100).default([]),
          newSession: z.boolean().default(false),
        })
        .strict(),
      req,
    );
    const item = await work.get(p.id, id);
    if (item.phase !== 'review') throw conflict(item.phase === 'pr' ? 'Its pull request is open: address it in PRs.' : 'Fixes are sent while the work is in Review.');
    for (const f of input.fixes) if (!item.checks.some((c) => c.id === f.checkId)) throw badRequest('No such check');
    for (const fid of input.findings) if (!item.findings.some((f) => f.id === fid && f.status === 'open')) throw badRequest('That note is not open any more.');
    if (!(await itemRoot(p, item))) throw conflict('This work’s checkout no longer exists.');
    const target = input.newSession ? undefined : workSessionOf(item);
    let sessionId: string;
    if (target) {
      sessionId = target.sessionId;
      await manager.load(p, sessionId);
      await manager.send(sessionId, input.text);
    } else {
      sessionId = await manager.startWith(p, input.text, undefined, [], inCheckout(item));
      await work.addSession(p.id, id, { sessionId, role: 'follow-up' });
    }
    const at = new Date().toISOString();
    const updated = await work.update(p.id, id, (i) => {
      for (const f of input.fixes) {
        const c = i.checks.find((x) => x.id === f.checkId)!;
        (c.sent ??= []).push({ key: f.key, sessionId, at });
      }
      for (const fid of new Set(input.findings)) {
        const f = i.findings.find((x) => x.id === fid);
        if (f) (f.sent ??= []).push({ sessionId, at });
      }
    });
    res.json({ item: updated, sessionId });
  });

  api.get('/projects/:projectId/review/skills', async (req, res) => {
    res.json(await reviewSkills(system, manager, project(req)));
  });

  /** What the work is, for a check or a pull request draft: base, branch, diff stat and commits. */
  async function context(p: Project, item: WorkItem, opts: { tree?: boolean } = {}) {
    const { root, git } = await requireCheckout(p, item, opts);
    if (git.checkedOutInstead) throw conflict(`The project’s folder has ${git.checkedOutInstead} checked out, not ${git.branch}. Check out ${git.branch} first.`);
    const head = itemHead(item);
    const mb = git.baseRef ? await mergeBase(root, git.baseRef, head) : null;
    const [stat, log] = mb ? await Promise.all([diffStat(root, mb, head), commits(root, mb, head)]) : ['', []];
    const ctx: CheckContext = { base: git.baseRef ?? 'unknown', branch: git.branch ?? 'unknown', ...(mb ? { mergeBase: mb } : {}), stat, commits: log };
    return { root, git, ctx };
  }

  /**
   * Run a check: the skill in its own session, in the work's checkout, in the person's default
   * permission mode (D6). The code it sees is recorded, so a later change shows its verdict as stale (I5).
   */
  api.post('/projects/:projectId/work/:item/checks', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const skill = await skillParam(p, req);
    const item = await work.get(p.id, id);
    if (item.phase !== 'review' && item.phase !== 'pr') throw conflict('Checks run on work in Review.');
    const { git, ctx } = await context(p, item, { tree: true });
    const code = { head: git.head ?? '', tree: git.tree ?? '' };
    const sessionId = await manager.startWith(p, checkPrompt(skill, item, ctx), undefined, [], inCheckout(item));
    const checkId = randomUUID().slice(0, 8);
    const startedAt = new Date().toISOString();
    const updated = await work.update(p.id, id, (i) => {
      i.checks.push({ id: checkId, skill, sessionId, startedAt, code });
      i.sessions.push({ sessionId, role: 'check', skill, checkId, createdAt: startedAt });
    });
    res.json({ item: updated, sessionId, checkId });
  });

  /** What each check's session reported (Reported by Claude), and what its finished report proposes to fix (F4). */
  api.get('/projects/:projectId/work/:item/checks', async (req, res) => {
    const p = project(req);
    res.json(await checkReports(p, await work.get(p.id, itemParam(req)), manager));
  });

  /**
   * Review's list: for each item in Review, its checkout's counts and how its checks came out (V1), which
   * is what its next step is worked out from. One item's git failing does not fail the list.
   */
  api.get('/projects/:projectId/review/status', async (req, res) => {
    const p = project(req);
    const items = (await work.list(p.id)).filter((i) => i.phase === 'review');
    const out: ReviewStatus[] = await Promise.all(
      items.map(async (i) => {
        try {
          const git = await gitOf(p, i, { tree: true });
          const uncommitted = git.exists && !git.checkedOutInstead ? { uncommitted: git.uncommitted.length } : {};
          return { itemId: i.id, ...uncommitted, ...(git.ahead !== undefined ? { ahead: git.ahead } : {}), checks: await checkOutcomes(p, { checks: latestChecks(i.checks) }, manager, git) };
        } catch (err) {
          return { itemId: i.id, checks: await checkOutcomes(p, { checks: latestChecks(i.checks) }, manager, undefined).catch(() => []), error: (err as Error).message };
        }
      }),
    );
    res.json(out);
  });

  /** Resolve a check's fix (it leaves the list), or reopen it. Only Vactory's record changes. */
  api.post('/projects/:projectId/work/:item/checks/:check/resolved', async (req, res) => {
    const p = project(req);
    const checkId = String(req.params.check);
    const { key, resolved } = body(z.object({ key: z.string().regex(/^[0-9a-f]{12}$/, 'Invalid fix'), resolved: z.boolean() }).strict(), req);
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        const c = i.checks.find((x) => x.id === checkId);
        if (!c) throw badRequest('No such check');
        const rest = (c.resolved ?? []).filter((r) => r.key !== key);
        if (resolved) c.resolved = [...rest, { key, at: new Date().toISOString() }];
        else if (rest.length) c.resolved = rest;
        else delete c.resolved;
      }),
    );
  });

  // ---------------------------------------------------------------- findings and the improvement loop

  /** A finding: from a check (Found issues), or the person's own review note. The person sets its status. */
  /** A changed file's lines as the change has it now: to show more of it, or all of it, and write notes there. */
  api.get('/projects/:projectId/work/:item/file', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const path = String(req.query.path ?? '');
    if (!path || path.length > 4096) throw badRequest('path is required');
    const w = await workFiles(p, item);
    if (!w) throw conflict('This work has no change to read.');
    const r = await changeFileLines(w, path, 'RIGHT');
    if ('error' in r) throw new HttpError(r.status, r.error);
    res.json(r);
  });

  api.post('/projects/:projectId/work/:item/findings', async (req, res) => {
    const p = project(req);
    const input = body(
      z
        .object({
          text: z.string().trim().min(1, 'Describe the finding').max(20_000),
          source: z.enum(['check', 'human-review']),
          checkId: z.string().max(40).optional(),
          fixKey: z.string().max(40).optional(),
          file: z.string().max(4096).optional(),
          // The person's note on lines: where, and the lines as the page showed them. The quote is read here.
          lines: z.object({ side: z.enum(['LEFT', 'RIGHT']), line: z.number().int().min(1), startLine: z.number().int().min(1).optional(), seen: z.array(z.string().max(100_000)).max(MAX_RANGE) }).strict().optional(),
        })
        .strict(),
      req,
    );
    if (input.fixKey && !input.checkId) throw badRequest('A fix belongs to a check');
    const lines = input.lines ? await noteLines(p, await work.get(p.id, itemParam(req)), input.source, input.file, input.lines) : undefined;
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        if (input.checkId && !i.checks.some((c) => c.id === input.checkId)) throw badRequest('No such check');
        // A check's fix is recorded once, however many times it is made a ticket of or improved from.
        if (input.fixKey && i.findings.some((f) => f.checkId === input.checkId && f.fixKey === input.fixKey)) return;
        i.findings.push({ id: randomUUID().slice(0, 8), createdAt: new Date().toISOString(), text: input.text, source: input.source, ...(input.checkId ? { checkId: input.checkId } : {}), ...(input.fixKey ? { fixKey: input.fixKey } : {}), ...(input.file ? { file: input.file } : {}), ...(lines ? { lines } : {}), status: 'open' });
      }),
    );
  });

  /**
   * Where a note on lines is, with its quote read from the file now (never taken from the page): the file must
   * be part of the change, the side one it has, the range inside it, and the lines what the page showed.
   */
  async function noteLines(p: Project, item: WorkItem, source: string, file: string | undefined, at: { side: 'LEFT' | 'RIGHT'; line: number; startLine?: number; seen: string[] }) {
    if (source !== 'human-review') throw badRequest('Only your own notes go on lines');
    if (!file) throw badRequest('A note on lines needs its file');
    const start = at.startLine ?? at.line;
    if (start > at.line) throw badRequest('The range starts after it ends');
    if (at.line - start + 1 > MAX_RANGE) throw badRequest(`A note can cover at most ${MAX_RANGE} lines`);
    if (at.seen.length !== at.line - start + 1) throw badRequest('Send the lines the page showed, one per line of the range');
    const w = await workFiles(p, item);
    if (!w) throw conflict('This work has no change to write notes on.');
    const r = await changeFileLines(w, file, at.side);
    if ('error' in r) throw new HttpError(r.status === 404 ? 400 : r.status, r.error);
    if (at.line > r.lines.length) throw badRequest(`The file has ${r.lines.length} lines`);
    if (r.lines.slice(start - 1, at.line).some((l, k) => l !== at.seen[k])) throw conflict('The file changed since the page read it. Look at it again, then write the note.');
    return { side: at.side, line: at.line, ...(start < at.line ? { startLine: start } : {}), quote: quoteOf(r.lines, start, at.line) };
  }

  api.patch('/projects/:projectId/work/:item/findings/:finding', async (req, res) => {
    const p = project(req);
    const input = body(
      z
        .object({ status: z.enum(['open', 'addressed', 'not-fixing']).optional(), text: z.string().trim().min(1, 'Write the note').max(20_000).optional() })
        .strict()
        .refine((x) => x.status !== undefined || x.text !== undefined, 'Nothing to change'),
      req,
    );
    const fid = String(req.params.finding);
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        const f = i.findings.find((x) => x.id === fid);
        if (!f) throw badRequest('No such finding');
        // Only the person's own words are theirs to edit; where a note is stays as written (it quotes those lines).
        if (input.text !== undefined && f.source !== 'human-review') throw badRequest('Only your own notes can be edited');
        if (input.status) f.status = input.status;
        if (input.text !== undefined) f.text = input.text;
      }),
    );
  });

  /** Removes a note of the person's that nothing was done with yet; one sent to a session or investigated stays, to mark not fixing. */
  api.delete('/projects/:projectId/work/:item/findings/:finding', async (req, res) => {
    const p = project(req);
    const fid = String(req.params.finding);
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        const f = i.findings.find((x) => x.id === fid);
        if (!f) throw badRequest('No such finding');
        if (f.source !== 'human-review') throw badRequest('Only your own notes can be removed');
        if (f.sent?.length || f.observationId) throw conflict('It was sent to a session or investigated, so it stays: mark it not fixing instead.');
        i.findings = i.findings.filter((x) => x.id !== fid);
      }),
    );
  });

  /**
   * Improve the system: the finding becomes an Improve observation (detected in Review, linked to the
   * check session and the work), and Claude investigates where it originated, in plan mode.
   */
  api.post('/projects/:projectId/work/:item/findings/:finding/improve', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const item = await work.get(p.id, id);
    const f = item.findings.find((x) => x.id === String(req.params.finding));
    if (!f) throw badRequest('No such finding');
    if (f.observationId) throw conflict('This finding is already an observation in Improve.');
    const check = f.checkId ? item.checks.find((c) => c.id === f.checkId) : undefined;
    const refSession = check?.sessionId ?? workSessionOf(item, ['work', 'follow-up'])?.sessionId;
    const source = f.source === 'human-review' ? 'human-correction' : /review/i.test(check?.skill ?? '') ? 'code-review' : 'verification-failure';
    const o = await improve.createObservation(p.id, {
      title: f.text.trim().split('\n')[0].slice(0, 300),
      description: f.text.trim(),
      source,
      detectedIn: 'Review',
      evidence: [
        check ? `Check /${check.skill}: session ${check.sessionId} (#work/${p.id}/${check.sessionId})` : '',
        `Work in Review: ${item.title || 'untitled'}${item.ticket ? ` (${item.ticket.identifier})` : ''} (#work/${p.id}/review/${item.id})`,
        f.file ? `File: ${f.file}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      ...(refSession ? { ref: { kind: 'session' as const, id: refSession, sessionId: refSession } } : {}),
      workItem: { id: item.id, title: (item.title || 'untitled').slice(0, 300) },
      status: 'observed',
      artifacts: [],
      investigation: {},
    });
    const updated = await work.update(p.id, id, (i) => {
      const x = i.findings.find((y) => y.id === f.id);
      if (x) x.observationId = o.id;
    });
    res.json({ observation: o, sessionId: await investigate(p, o, 'review'), item: updated });
  });

  /** Reflect on this work: an improvement skill, in plan mode, over the item's sessions and their transcripts. */
  api.post('/projects/:projectId/work/:item/reflect', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const skill = await skillParam(p, req);
    const item = await work.get(p.id, id);
    const sessions = await Promise.all(
      item.sessions.filter((s) => s.role !== 'improve').map(async (s) => ({ sessionId: s.sessionId, role: s.role, skill: s.skill, transcript: await manager.transcriptOf(p, s.sessionId) })),
    );
    const outcomes = await checkOutcomes(p, item, manager, undefined);
    const sessionId = await manager.startWith(p, reflectPrompt(skill, item, sessions, outcomes.map(outcomeText)), 'plan');
    const updated = await work.update(p.id, id, (i) => i.sessions.push({ sessionId, role: 'improve', skill, createdAt: new Date().toISOString() }));
    await improve.linkSession(p.id, { sessionId, purpose: 'reflect-work', artifactIds: [], workItemId: id, startedIn: 'review' });
    res.json({ item: updated, sessionId });
  });

  // ---------------------------------------------------------------- the pull request

  /** What the pull request card starts from: the branch (and Linear's name for it, D2), the base and the remote's branches. */
  api.get('/projects/:projectId/work/:item/pr', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const { root, git } = await itemCheckout(p, item);
    if (!root || !git.exists || !git.branch || hasNoBranch(item)) return res.json({ exists: false });
    const [upstream, bases, template] = await Promise.all([isPublished(root, git.branch), remoteBranches(root), prTemplate(root)]);
    const branchName = item.ticket?.branchName;
    res.json({
      exists: true,
      branch: git.branch,
      upstream,
      // Linear links a pull request to its ticket by the identifier in the branch name.
      suggestedBranch: !upstream && branchName ? branchName : git.branch,
      base: git.baseRef ? baseBranchOf(git.baseRef) : undefined,
      bases,
      template: template?.path ?? null,
    });
  });

  /** Who can be asked to review: asked of GitHub when the form opens. */
  api.get('/projects/:projectId/work/:item/pr/people', async (req, res) => {
    const p = project(req);
    const root = await itemRoot(p, await work.get(p.id, itemParam(req)));
    res.json({ people: root ? await github.people(root) : null });
  });

  /** Draft with Claude: one turn in plan mode that keeps no transcript, in the work's checkout. */
  api.post('/projects/:projectId/work/:item/pr/draft', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const { root, ctx } = await context(p, item);
    const workSession = workSessionOf(item);
    // The change goes in the message, so Claude writes in one turn rather than reading the branch first.
    const [summary, template, change] = await Promise.all([workSession ? manager.lastReply(p, workSession.sessionId).then((r) => r.text ?? null) : null, prTemplate(root), ctx.mergeBase ? changeDiff(root, ctx.mergeBase) : undefined]);
    const text = await runOnce(adapter, { cwd: p.path, permissionMode: 'plan', ...inCheckout(item) }, prDraftPrompt(item, ctx, summary, template, change));
    const draft = parsePrDraft(text);
    // Work started from, or linked to, a Sentry issue says it fixes it; Sentry acts on it only with its GitHub integration (S-D9).
    const fixes = [...new Set((await monitor.get(p.id)).links.filter((l) => l.kind === 'work' && l.workItemId === item.id).map((l) => l.shortId))].filter((id) => !draft?.body.includes(`Fixes ${id}`));
    res.json(draft ? { ...draft, body: fixes.length ? `${draft.body}\n\n${fixes.map((id) => `Fixes ${id}`).join('\n')}` : draft.body } : { raw: text });
  });

  /**
   * Create PR, in order: preconditions (a clean tree, a commit to propose, gh signed in, no pull request
   * for the branch already (adopted if there is one, I7), the person's confirmation when checks are
   * stale, failed or missing (D7)); rename the branch if asked and it was never pushed (D2); push without
   * --force (I6); create the pull request (title as one argument, body on stdin below a link to the ticket,
   * I8); read it back; ask the chosen people to review it. GitHub refusing that is reported; the pull
   * request is made either way.
   */
  api.post('/projects/:projectId/work/:item/pr', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const input = body(
      z
        .object({
          title: z.string().trim().min(1, 'Write a title').max(250),
          body: z.string().max(60_000).default(''),
          base: z.string().trim().max(200),
          branch: z.string().trim().max(200),
          draft: z.boolean().default(false),
          draftedByClaude: z.boolean().optional(),
          /** GitHub logins; 15 is GitHub's own limit. */
          reviewers: z.array(z.string().regex(LOGIN, 'Invalid GitHub login')).max(15, 'GitHub takes at most 15 reviewers').default([]),
          confirm: z.boolean().default(false),
        })
        .strict(),
      req,
    );
    let target: string;
    let base: string;
    try {
      target = safeRef(input.branch);
      base = safeRef(input.base);
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    const item = await work.get(p.id, id);
    // One that was closed without merging does not stand in the way of a new one (B-D7).
    if (item.pr?.url && item.pr.state !== 'closed') return refuse(res, 'exists', 'This work already has a pull request.', { url: item.pr.url });
    if (item.phase !== 'review') throw conflict('Create the pull request from Review.');
    const { root, git } = await requireCheckout(p, item, { tree: true });
    if (!git.branch) throw conflict('This work’s checkout has no branch.');
    if (git.checkedOutInstead) throw conflict(`The project’s folder has ${git.checkedOutInstead} checked out, not ${git.branch}.`);
    if (git.uncommitted.length) return refuse(res, 'uncommitted', 'There are uncommitted changes. They would not be in the pull request: commit them first.', { files: git.uncommitted });
    if (!git.ahead) return refuse(res, 'empty', `There is nothing to propose: no commits ahead of ${git.baseRef}.`);
    const current = git.branch;
    const auth = await github.auth(root);
    if (!auth.ok) return refuse(res, 'gh-auth', auth.error);

    const reviewers = [...new Set(input.reviewers)];
    const askToReview = async (url: string, steps: string[]) => {
      if (!reviewers.length) return { steps };
      const r = await github.requestReview(root, url, reviewers);
      return r.ok ? { steps: [...steps, `Asked ${reviewers.join(', ')} to review`] } : { steps, reviewError: `${reviewers.join(', ')} could not be asked to review: ${r.error}` };
    };

    // A pull request may already exist (opened by hand, or by Claude): adopt it rather than open another.
    const existing = (await github.forBranch(root, target)) ?? (target !== current ? await github.forBranch(root, current) : null);
    if (existing && existing.state === 'open') {
      const adopted = await work.update(p.id, id, (i) => {
        i.pr = { title: input.title, body: input.body, base, branch: target, draft: existing.isDraft, url: existing.url, number: existing.number, state: existing.state, readAt: new Date().toISOString() };
        movePhase(i, 'pr', 'you', 'Adopted the pull request already open for this branch');
      });
      return res.json({ item: adopted, ...(await follow(adopted, 'reviewing')), url: existing.url, adopted: true, ...(await askToReview(existing.url, [`Found ${existing.url}, already open for this branch`])) });
    }

    const problems: string[] = [];
    if (!item.checks.length) problems.push('No checks were run.');
    for (const o of await checkOutcomes(p, { checks: latestChecks(item.checks) }, manager, git)) {
      if (o.verdict !== 'passed') problems.push(`/${o.skill}: ${outcomeText({ ...o, stale: false })}.`);
      if (o.stale) problems.push(`/${o.skill} checked older code.`);
    }
    if (problems.length && !input.confirm) return refuse(res, 'confirm', 'Some checks do not support this pull request.', { problems });

    const steps: string[] = [];
    if (target !== current) {
      if (await isPublished(root, current)) return refuse(res, 'pushed', `${current} is already on the remote, so it keeps its name.`);
      const r = await renameBranch(p.path, current, target);
      if (!r.ok) return refuse(res, 'rename', `Could not rename ${current} to ${target}: ${r.stderr.trim()}`);
      steps.push(`Renamed ${current} to ${target}`);
      if (item.checkout.kind === 'main') await work.update(p.id, id, (i) => i.checkout.kind === 'main' && (i.checkout.branch = target));
    }
    const pushed = await github.push(root, target);
    if (!pushed.ok) return refuse(res, 'push', `git push was refused: ${pushed.stderr.trim().slice(-600)}`, { steps });
    steps.push(`Pushed ${target} to origin`);
    // The ticket's link goes first, whatever the text (typed, or drafted by Claude).
    const prBody = withTicketLink(input.body, item.ticket);
    const created = await github.create(root, { base, head: target, title: input.title, body: prBody, draft: input.draft });
    if (!created.ok) return refuse(res, 'create', `gh pr create failed: ${created.error}`, { steps });
    steps.push(`Created ${created.url}`);
    const facts = await github.view(root, created.url);
    const updated = await work.update(p.id, id, (i) => {
      i.pr = { title: input.title, body: prBody, ...(input.draftedByClaude ? { draftedByClaude: true } : {}), base, branch: target, draft: facts?.isDraft ?? input.draft, url: created.url, ...(facts ? { number: facts.number, state: facts.state } : {}), readAt: new Date().toISOString() };
      movePhase(i, 'pr', 'you');
    });
    res.json({ item: updated, ...(await follow(updated, 'reviewing')), url: created.url, ...(await askToReview(created.url, steps)) });
  });

  /** The files the person chose to commit, in Review or PRs, on the work's own branch. Fewer than asked for when some have nothing to commit any more. */
  async function toCommit(p: Project, item: WorkItem, paths: string[]) {
    if (item.phase !== 'review' && item.phase !== 'pr') throw conflict('Commit here while the work is in Review or PRs.');
    const { root, git } = await requireCheckout(p, item, { tree: true });
    if (git.checkedOutInstead) throw conflict(`The project’s folder has ${git.checkedOutInstead} checked out, not ${git.branch}.`);
    if (!git.branch || git.branch === 'HEAD') throw conflict('This work’s checkout has no branch to commit to.');
    if (git.baseRef && git.branch === baseBranchOf(git.baseRef)) throw conflict(`This work’s checkout is on ${git.branch} itself. Commit on a branch of its own.`);
    // Push sends the pull request's branch: a commit on another one would not be in it.
    if (item.phase === 'pr' && git.branch !== item.pr?.branch) throw conflict(`This work’s checkout is on ${git.branch}, not on the pull request’s branch, ${item.pr?.branch}.`);
    const chosen = new Set(paths);
    const status = await gitStatus(root);
    const files = status.files.filter((f) => chosen.has(f.path));
    const not = files.find((f) => !canCommit(f));
    if (not) throw conflict(not.status === 'conflicted' ? `${not.path} has conflicts. Resolve them first.` : `${not.path} is another repository, not files of this one.`);
    return { root, git, status, files, all: new Set(files.map((f) => f.path)).size === chosen.size };
  }

  /**
   * Commit, in Review or PRs, on the person's click (D3): the files they chose, as they were shown (`head` and
   * `tree` are the page's), on the work's own branch. Refused when anything changed since, so nothing
   * the person did not see is committed. Not pushed: Commit and push in PRs then calls Push.
   */
  api.post('/projects/:projectId/work/:item/commit', async (req, res) => {
    const p = project(req);
    const input = body(
      z
        .object({
          message: z.string().trim().min(1, 'Write a commit message').max(20_000),
          paths: COMMIT_PATHS,
          head: z.string().regex(/^[0-9a-f]{40,64}$/, 'Invalid commit'),
          tree: z.string().regex(/^[0-9a-f]{16}$/, 'Invalid fingerprint'),
        })
        .strict(),
      req,
    );
    const { root, git, files, all } = await toCommit(p, await work.get(p.id, itemParam(req)), input.paths);
    if (!all || git.head !== input.head || git.tree !== input.tree) return refuse(res, 'changed', 'The files changed since they were shown here. Look at them again, then commit.');
    const r = await commitFiles(root, files, input.message);
    if (!r.ok) return refuse(res, 'commit', 'git refused the commit. Nothing was committed.', { output: r.error });
    res.json({ head: r.head, branch: git.branch });
  });

  /**
   * Draft message: one turn in plan mode that keeps no transcript, from the chosen files' changes and the
   * person's own last commit messages. No session of the work is asked, and its checkout is not opened:
   * everything Claude needs is in the prompt. The person edits it and commits.
   */
  api.post('/projects/:projectId/work/:item/commit/draft', async (req, res) => {
    const p = project(req);
    const input = body(z.object({ paths: COMMIT_PATHS, message: z.string().max(20_000).default('') }).strict(), req);
    const item = await work.get(p.id, itemParam(req));
    const { root, status, files } = await toCommit(p, item, input.paths);
    if (!files.length) throw conflict('These files have nothing to commit any more.');
    let diff = '';
    for (const f of files) {
      if (diff.length > 60_000) break; // the list names the rest
      diff += `${clip((await gitDiff(root, f.path, status).catch(() => null))?.diff ?? '', 12_000)}\n`;
    }
    const s = workSessionOf(item);
    const [examples, summary] = await Promise.all([ownCommitMessages(root), s ? manager.lastReply(p, s.sessionId).then((r) => r.text ?? null) : null]);
    const message = parseCommitDraft(await runOnce(adapter, { cwd: p.path, permissionMode: 'plan' }, commitDraftPrompt(item, { files, diff, examples, summary, started: input.message })));
    if (!message) throw conflict('Claude did not answer with a message. Try again, or write it yourself.');
    res.json({ message });
  });

  /** What GitHub says about the pull request now. */
  api.post('/projects/:projectId/work/:item/pr/refresh', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    if (!item.pr?.url) throw conflict('This work has no pull request yet.');
    const facts = await github.view((await itemRoot(p, item)) ?? p.path, item.pr.url);
    if (!facts) throw conflict('GitHub did not answer about this pull request. Is `gh` signed in?');
    res.json(await observePr(p.id, item, facts));
  });

  // ---------------------------------------------------------------- PRs: the pull request's review comments

  /** Records which comments went to which session (M1: ids and times only, never their text). */
  function recordUse(projectId: string, id: string, ids: string[], use: { sessionId: string; purpose: 'address' | 'learn'; observationId?: string }) {
    const at = new Date().toISOString();
    return work.update(projectId, id, (i) => {
      i.prComments = { used: [], ...i.prComments };
      for (const commentId of new Set(ids)) i.prComments.used.push({ commentId, ...use, at });
    });
  }

  /** Records what a PR session was asked to do (V10): what for, which comments (ids), and the note's first line only. */
  function recordRun(projectId: string, id: string, run: { sessionId: string; kind: PrRun['kind']; comments: string[]; note?: string }) {
    const note = run.note?.trim().split('\n')[0].slice(0, 160);
    return work.update(projectId, id, (i) => {
      (i.prRuns ??= []).push({ sessionId: run.sessionId, at: new Date().toISOString(), kind: run.kind, comments: [...new Set(run.comments)], ...(note ? { note } : {}) });
    });
  }

  api.get('/projects/:projectId/work/:item/pr/activity', async (req, res) => {
    const p = project(req);
    res.json(await activityOf(p, await work.get(p.id, itemParam(req)), req.query.refresh === '1'));
  });

  // ---------------------------------------------------------------- PRs › Open PRs: the repository's open pull requests, whoever opened them

  api.get('/projects/:projectId/prs', async (req, res) => {
    res.json(await prs.openPrs(project(req)));
  });

  /** One of them, read for itself: its comments, reviews and threads, read-only (M1, M2). */
  api.get('/projects/:projectId/prs/:number', async (req, res) => {
    const number = Number(req.params.number);
    if (!/^[1-9]\d{0,9}$/.test(String(req.params.number))) throw badRequest('Not a pull request number.');
    res.json({ activity: await prs.openPrRead(project(req), number, req.query.refresh === '1') });
  });

  /**
   * Resolve (or unresolve) a review thread of the work's pull request, on the person's click: one thread GitHub
   * returned at the last read. The pull request is then read again, so the page shows what GitHub has.
   */
  api.post('/projects/:projectId/work/:item/pr/threads/:thread', async (req, res) => {
    const p = project(req);
    const { resolved } = body(z.object({ resolved: z.boolean() }).strict(), req);
    const threadId = String(req.params.thread);
    const item = await work.get(p.id, itemParam(req));
    const { comments } = await chosenComments(p, item, [threadId]);
    if (comments[0]?.kind !== 'thread') throw badRequest('That is not a review thread.');
    const r = await github.resolveThread((await itemRoot(p, item)) ?? p.path, item.pr!.url!, threadId, resolved);
    if (!r.ok) throw conflict(`GitHub did not ${resolved ? 'resolve' : 'reopen'} the thread: ${r.error}`);
    res.json(await activityOf(p, item, true));
  });

  /** The person opened the pull request's screen in PRs: comments until now are no longer new. */
  api.post('/projects/:projectId/work/:item/pr/seen', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    if (!(await work.get(p.id, id)).pr?.url) throw conflict('This work has no pull request yet.');
    res.json(await work.update(p.id, id, (i) => void (i.prComments = { used: [], ...i.prComments, seenAt: new Date().toISOString() }), { touch: false }));
  });

  /**
   * Address comments: the chosen comments and the person's notes go to the item's PR session,
   * resumed in its checkout (M-D6), or to a new one in the work's worktree or the project's folder
   * (M3). It works on the pull request's branch and commits; Vactory pushes on the person's click.
   */
  api.post('/projects/:projectId/work/:item/pr/address', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const input = body(z.object({ comments: COMMENT_IDS, notes: z.string().max(20_000).default(''), newSession: z.boolean().default(false), purpose: z.enum(['address', 'merge-base']).default('address') }).strict(), req);
    if (!input.comments.length && !input.notes.trim()) throw badRequest('Choose comments, or write what Claude should do.');
    const before = await work.get(p.id, id);
    if (before.phase !== 'pr') throw conflict('Comments are addressed while the pull request is open, in PRs.');
    const { item, comments, activity } = await chosenComments(p, before, input.comments);
    if (item.phase !== 'pr') throw conflict(`The pull request was ${item.pr?.state ?? 'closed'} meanwhile.`);
    if (!(await itemRoot(p, item))) throw conflict('This work’s checkout no longer exists.');
    const text = addressPrompt(item, activity.pr.number, comments, input.notes, item.checkout.kind === 'main' ? item.pr!.branch : undefined);
    const target = input.newSession ? undefined : workSessionOf(item, ['pr']);
    let sessionId: string;
    if (target) {
      sessionId = target.sessionId;
      await manager.load(p, sessionId);
      await manager.send(sessionId, text);
    } else {
      sessionId = await manager.startWith(p, text, undefined, [], inCheckout(item));
      await work.addSession(p.id, id, { sessionId, role: 'pr' });
    }
    await recordRun(p.id, id, { sessionId, kind: input.purpose, comments: input.comments, note: input.notes });
    res.json({ item: await recordUse(p.id, id, input.comments, { sessionId, purpose: 'address' }), sessionId });
  });

  /**
   * What became of the comments sent to PR sessions (design-pass.md V7): each session's state now, and each
   * comment's latest outcome as a session reported it in an `addressed` block (Reported by Claude), by link.
   * A later report on a comment replaces an earlier one; a session that has not reported adds none.
   */
  api.get('/projects/:projectId/work/:item/pr/addressed', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const uses = (item.prComments?.used ?? []).filter((u) => u.purpose === 'address').sort((a, b) => a.at.localeCompare(b.at));
    const ids = [...new Set(uses.map((u) => u.sessionId))];
    const sessions: AddressedReport['sessions'] = [];
    const outcomes: AddressedReport['outcomes'] = {};
    for (const sessionId of ids) {
      const r = await manager.lastReply(p, sessionId);
      sessions.push({ sessionId, run: r.run });
      const e = await manager.load(p, sessionId).catch(() => null);
      for (const it of e?.state.items ?? []) if (it.kind === 'text' && !it.streaming) for (const o of parseAddressed(it.text) ?? []) outcomes[o.comment] = { ...o, sessionId };
    }
    res.json({ sessions, outcomes } satisfies AddressedReport);
  });

  /** Ask a PR session that was sent comments to say what became of each, in an `addressed` block. Only while it is not at work. */
  api.post('/projects/:projectId/work/:item/pr/addressed', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const { sessionId } = body(z.object({ sessionId: z.string().regex(SESSION_ID_RE, 'Invalid session') }).strict(), req);
    const ids = (item.prComments?.used ?? []).filter((u) => u.purpose === 'address' && u.sessionId === sessionId).map((u) => u.commentId);
    if (!ids.length) throw badRequest('No comments were sent to that session.');
    const { comments } = await chosenComments(p, item, [...new Set(ids)]);
    await manager.load(p, sessionId);
    if (isWorking(deriveStatus(manager.get(sessionId).state))) throw conflict('The session is still working: it reports when its turn ends.');
    await manager.send(sessionId, addressedReportPrompt(comments.map((c) => c.url)));
    res.json({ item: await recordRun(p.id, item.id, { sessionId, kind: 'report', comments: comments.map((c) => c.id) }), sessionId });
  });

  /**
   * Learn from comments (M5): an Improve observation (code review, detected in Code review, linked to
   * the work) with the comments as evidence, then Investigate with Claude in Plan mode over the whole
   * chain, from the ticket to the comments.
   */
  api.post('/projects/:projectId/work/:item/pr/learn', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const input = body(z.object({ comments: COMMENT_IDS.min(1, 'Choose the comments to learn from'), notes: z.string().max(20_000).default('') }).strict(), req);
    const { item, comments, activity } = await chosenComments(p, await work.get(p.id, id), input.comments);
    const notes = input.notes.trim();
    const o = await improve.createObservation(p.id, {
      title: (firstLine(notes) || firstLine(comments[0].body) || `Review comment from ${comments[0].author}`).slice(0, 300),
      ...(notes ? { description: notes } : {}),
      source: 'code-review',
      detectedIn: CODE_REVIEW,
      evidence: learnEvidence(activity.pr.number, activity.pr.url, comments),
      workItem: { id: item.id, title: (item.title || 'untitled').slice(0, 300) },
      status: 'observed',
      artifacts: [],
      investigation: {},
    });
    const sessionId = await investigate(p, o, 'prs');
    await work.addSession(p.id, id, { sessionId, role: 'improve' });
    res.json({ item: await recordUse(p.id, id, input.comments, { sessionId, purpose: 'learn', observationId: o.id }), observation: o, sessionId });
  });

  /**
   * Push (M2): git push origin <branch>, the work's own branch, on the person's click, never with
   * force. Refused when origin already has every commit, or (as this repository last saw it) has
   * commits the branch lacks; a push the remote rejects is reported with git's message.
   */
  api.post('/projects/:projectId/work/:item/pr/push', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    if (item.phase !== 'pr' || !item.pr?.url) return refuse(res, 'phase', 'Push is for work in PRs, while its pull request is open.');
    const root = await itemRoot(p, item);
    if (!root) throw conflict('This work’s checkout no longer exists.');
    const branch = item.pr.branch;
    const before = await branchVsOrigin(root, branch, item.pr.base);
    if (before?.ahead === 0) return refuse(res, 'nothing', `Nothing to push: origin already has every commit on ${branch}.`);
    if (before && before.behind > 0) return refuse(res, 'behind', BEHIND);
    const r = await github.pushBranch(root, branch);
    if (!r.ok) return refuse(res, 'push', `git push was refused: ${r.stderr.trim().slice(-600)}${/non-fast-forward|fetch first|\[rejected\]/i.test(r.stderr) ? `\n\n${BEHIND}` : ''}`);
    res.json({ ok: true, unpushed: (await branchVsOrigin(root, branch, item.pr.base))?.ahead ?? null });
  });

  /** Mark a draft ready for review, so it can be reviewed and merged. Read back from GitHub. */
  api.post('/projects/:projectId/work/:item/pr/ready', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    if (item.phase !== 'pr' || !item.pr?.url) return refuse(res, 'phase', 'Only an open pull request, in PRs, can be marked ready for review.');
    const r = await github.ready((await itemRoot(p, item)) ?? p.path, item.pr.url);
    const read = await activityOf(p, item, true);
    if (read.activity.pr.isDraft) return refuse(res, 'ready', `GitHub still has it as a draft: ${r.stderr.trim().slice(-600) || 'gh gave no reason'}`);
    res.json(read);
  });

  const merging = new Set<string>();

  /**
   * Merge (B5–B7), on the person's click: the pull request is read from GitHub now; what they were shown
   * must still be its latest commit; what blocks it is refused and what needs a decision is confirmed
   * (B-D9); gh merges exactly that commit; and only GitHub saying it is merged makes the work done. The
   * status they chose for the ticket is put in place after Linear's own move, in the background.
   */
  api.post('/projects/:projectId/work/:item/pr/merge', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const input = body(z.object({ head: z.string().regex(/^[0-9a-f]{40}$/, 'Invalid commit'), method: z.enum(['merge', 'squash', 'rebase']), /** The problems the person was shown and accepted: any other one stops the merge. */ accepted: z.array(z.string().max(5000)).max(50).default([]), ticketState: STATE_ID.optional() }).strict(), req);
    const key = `${p.id}/${id}`;
    if (merging.has(key)) return refuse(res, 'busy', 'This pull request is being merged already.');
    merging.add(key);
    try {
      const before = await work.get(p.id, id);
      if (before.phase !== 'pr' || !before.pr?.url) return refuse(res, 'phase', 'Merge is for work in PRs, while its pull request is open.');
      const url = before.pr.url;
      let read = await activityOf(p, before, true);
      // GitHub works out mergeability when it is asked, so the first answer after a push can be unknown.
      for (let n = 0; n < 3 && read.activity.pr.state === 'open' && read.activity.merge.mergeable === 'unknown'; n++) {
        await new Promise((r) => setTimeout(r, 1500));
        read = await activityOf(p, before, true);
      }
      const { activity, item } = read;
      if (item.phase !== 'pr') return refuse(res, 'phase', `The pull request was ${activity.pr.state} meanwhile.`, { item });
      if (activity.merge.head !== input.head) return refuse(res, 'changed', 'The pull request has newer commits than the ones you were shown. Look at them, then merge.');
      const { root, git } = await itemCheckout(p, item);
      const gate = mergeGate(activity, { uncommitted: git.uncommitted.length, working: runningSessions(p, item) });
      if (gate.blocked) return refuse(res, gate.blocked.code, gate.blocked.error);
      if (!activity.merge.methods.includes(input.method)) return refuse(res, 'method', 'This repository does not allow that way of merging.');
      const problems = [...gate.problems];
      let move: Omit<TicketMove, 'at'> | undefined;
      let moveError: string | undefined;
      if (input.ticketState && item.ticket) {
        try {
          const t = await linear.issue(item.ticket.id);
          const to = await linear.requireState(t, input.ticketState);
          move = { to: { id: to.id, name: to.name }, from: { id: t.state.id, name: t.state.name } };
        } catch (err) {
          if (err instanceof HttpError && err.status === 400) throw err;
          moveError = (err as Error).message;
          problems.push(`${item.ticket.identifier} will not be moved: ${moveError}`);
        }
      }
      if (problems.some((x) => !input.accepted.includes(x))) return refuse(res, 'confirm', 'Something needs your decision before this is merged.', { problems });

      const r = await github.merge(root ?? p.path, url, input.method, input.head);
      let facts = await github.view(root ?? p.path, url);
      // Read right after the merge, GitHub may still answer with the state before it.
      for (let n = 0; n < 2 && r.ok && facts?.state !== 'merged'; n++) {
        await new Promise((ok) => setTimeout(ok, 1500));
        facts = await github.view(root ?? p.path, url);
      }
      if (!facts) return refuse(res, 'unread', `GitHub could not be asked whether it merged${r.ok ? '' : ` (gh said: ${r.stderr.trim().slice(-600)})`}. Refresh before trying again.`);
      const after = await observePr(p.id, item, facts);
      if (facts.state !== 'merged') {
        return r.ok
          ? refuse(res, 'queued', 'GitHub accepted the merge but has not merged it yet. The work is done once it has; the ticket was not moved.', { item: after })
          : refuse(res, 'merge', `GitHub did not merge it: ${r.stderr.trim().slice(-600) || 'gh gave no reason'}`, { item: after });
      }
      const done = move ? await work.update(p.id, id, (i) => void (i.ticketMove = { ...move!, at: new Date().toISOString() })) : after;
      if (move) afterMerge.start(p.id, id);
      const board: BoardResult | undefined = moveError ? { identifier: item.ticket!.identifier, result: 'failed', error: moveError } : undefined;
      res.json({ item: done, ...(board ? { board } : {}) });
    } finally {
      merging.delete(key);
    }
  });

  /** Remove a finished worktree: never with --force, never with unsaved or unpushed work, and the branch is kept. */
  api.post('/projects/:projectId/work/:item/worktree/remove', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    if (item.phase !== 'done') throw conflict('Only finished work’s worktree can be removed.');
    if (item.checkout.kind !== 'worktree') throw conflict('This work is in the project’s folder, not a worktree.');
    const { root, git } = await requireCheckout(p, item);
    if (git.uncommitted.length) return refuse(res, 'uncommitted', 'The worktree has uncommitted changes; they would be lost.', { files: git.uncommitted });
    const unpushed = await unpushedCommits(root);
    if (unpushed === null ? (git.ahead ?? 0) > 0 : unpushed > 0) return refuse(res, 'unpushed', 'The branch has commits that are not on the remote; they would only be in this worktree’s branch.');
    const r = await removeWorktree(p.path, root);
    forgetCheckouts();
    if (!r.ok) return refuse(res, 'remove', `git worktree remove refused: ${r.stderr.trim().slice(-600)}`);
    res.json({ ok: true });
  });

  /**
   * Start Review, from a Work or Other session with something to review (D8, K4): the work item of
   * the session's checkout, created if there is none, moves to Review. A check session opens its
   * work's Review; refining and improvement sessions are refused. A session in the project's folder
   * is reviewed by the branch it worked on, not what the folder has checked out now (K5). The session
   * itself is left alone (D9). Idempotent: twice, or from another session in the same checkout, gives
   * the same item (I9).
   */
  api.post('/projects/:projectId/sessions/:sessionId/review', async (req, res) => {
    const p = project(req);
    const sessionId = String(req.params.sessionId);
    if (!SESSION_ID_RE.test(sessionId)) throw badRequest('Invalid session id');
    const info = kindOf(await sessionKinds(p.id, { tickets, work, improve, reviews }), sessionId);
    const { kind } = info;
    const refused = reviewRefusal(info);
    if (refused) throw conflict(refused);
    const checkout = await requestCheckout(manager, p, sessionId);
    if (!checkout.exists) throw conflict(checkout.removed ? 'This session’s worktree was removed, so there is nothing to review.' : 'This session has not run yet, so there is nothing to review.');
    let item = await work.bySession(p.id, sessionId);
    if (item?.phase === 'done' && !inReview(item)) throw conflict('This work is closed. Reopen it first.');
    if (item && (item.phase !== 'work' || kind === 'check')) return res.json(item); // already in Review or further, or a check: open it
    const { baseRef, facts, blocked } = await reviewFacts(p, checkout.path, item, undefined, await reviewBranch(p, manager, checkout, item, sessionId));
    if (blocked) throw conflict(blocked);
    const branch = facts!.branch!;

    if (!item) {
      const link = (await tickets.sessions(p.id)).find((l) => l.sessionId === sessionId);
      const t = link ? await linear.issue(link.identifier).catch(() => null) : null;
      const ticket = link ? { id: link.ticketId, identifier: link.identifier, ...(t ? { title: t.title, url: t.url, ...(t.branchName ? { branchName: t.branchName } : {}) } : {}) } : undefined;
      item = await work.findOrCreate(
        p.id,
        (i) => i.phase !== 'done' && (checkout.kind === 'worktree' ? i.checkout.kind === 'worktree' && i.checkout.path === checkout.path : i.checkout.kind === 'main' && i.checkout.branch === branch),
        {
          title: t?.title ?? (await manager.titleOf(p, sessionId)) ?? '',
          ...(ticket ? { ticket } : {}),
          checkout: checkout.kind === 'worktree' ? { kind: 'worktree', name: checkout.name!, path: checkout.path, baseRef: baseRef! } : { kind: 'main', branch },
        },
        { sessionId, role: 'work', joined: true },
      );
      if (item.phase !== 'work') return res.json(item);
    }
    // Work started in the project's folder records its branch now, if its sessions have not yet (I9).
    if (item.checkout.kind === 'main' && !item.checkout.branch) await work.claimBranch(p.id, item.id, branch);
    // The ticket stays where it is: it moves to In Review when the pull request is created (B-D12).
    res.json(
      await work.update(p.id, item.id, (i) => {
        if (i.phase === 'work') movePhase(i, 'review', 'you'); // else a request at the same moment already moved it
      }),
    );
  });

  return api;
}

/**
 * Work in the project's folder is identified by its branch (K6). When a run of one of its work
 * sessions ends on a branch other than the base, as the session's transcript records it (Claude Code
 * records the checked-out branch on every entry), that branch is recorded on the item, once. From
 * then on Review measures that branch, whatever the folder has checked out later. Observed only:
 * Vactory never switches branches itself.
 */
export function recordFolderBranches({ store, manager, work }: Pick<WorkDeps, 'store' | 'manager' | 'work'>) {
  const seen = new Map<string, string>();
  async function record(projectId: string, sessionId: string) {
    const item = await work.bySession(projectId, sessionId);
    const role = item?.sessions.find((s) => s.sessionId === sessionId)?.role;
    if (!item || item.phase === 'done' || item.checkout.kind !== 'main' || item.checkout.branch || (role !== 'work' && role !== 'follow-up')) return;
    const p = store.getProject(projectId);
    if ((await manager.checkoutOf(p, sessionId)) !== p.path) return;
    const [branch, base] = await Promise.all([manager.branchOf(p, sessionId), defaultBase(p.path)]);
    if (!branch || branch === base?.branch || !(await refExists(p.path, `refs/heads/${branch}`).catch(() => false))) return;
    await work.claimBranch(projectId, item.id, branch);
  }
  manager.onGlobal((m) => {
    if (m.type !== 'status' || !m.turnEndedAt || seen.get(m.sessionId) === m.turnEndedAt) return;
    seen.set(m.sessionId, m.turnEndedAt);
    // A branch another open item has is left unrecorded; Start Review says why.
    void record(m.projectId, m.sessionId).catch(() => {});
  });
}
