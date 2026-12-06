/**
 * API for work items: the work in progress, from its sessions to its review and pull request.
 * A phase changes only here, by the person's action, or by what GitHub reports (I4).
 */
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { checkIsStale, workSessionOf, type CheckReport, type ReviewSkill, type WorkChanges, type WorkItem, type WorkItemListed } from '../shared/work';
import { requestCheckout } from './api';
import type { ClaudeCodeAdapter } from './claude/adapter';
import { runOnce } from './claude/runOnce';
import { SESSION_ID_RE } from './claude/transcripts';
import { badRequest, conflict, parseBody as body } from './errors';
import { baseBranchOf, changedFiles, commits, defaultBase, diffFile, diffStat, fetchBranch, forgetCheckouts, gitDiff, gitStatus, mergeBase, projectCheckouts, refExists, safeRef } from './git';
import { isPublished, remoteBranches, removeWorktree, renameBranch, unpushedCommits, type GitHub } from './github';
import type { ImproveStore } from './improve';
import type { LinearClient } from './linearClient';
import { itemBase, itemCheckout, itemHead, itemRoot, NOT_REVIEWED, requireCheckout, reviewBranch, reviewFacts } from './review';
import { kindOf, sessionKinds } from './sessionKinds';
import { checkPrompt, clip, parsePrDraft, prDraftPrompt, reflectPrompt, sendBackPrompt, type CheckContext } from './reviewPrompts';
import type { SessionManager } from './sessions';
import type { Project, Store } from './store';
import type { Investigator, SystemService } from './systemApi';
import { runnableSkills, SKILL_NAME } from './ticketsApi';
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
  adapter: ClaudeCodeAdapter;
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

export function createWorkApi({ store, manager, work, tickets, linear, system, improve, investigate, github, adapter }: WorkDeps): Router {
  const api = Router();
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

  api.get('/projects/:projectId/work/:item', async (req, res) => {
    const p = project(req);
    const item = await titled(p, await work.get(p.id, itemParam(req)));
    res.json({ item, git: (await itemCheckout(p, item)).git });
  });

  /** The person moves the work into Review, or sends it back to Work (I4). */
  api.post('/projects/:projectId/work/:item/phase', async (req, res) => {
    const p = project(req);
    const { to, note } = body(z.object({ to: z.enum(['review', 'work']), note: z.string().trim().max(20_000).optional() }).strict(), req);
    const id = itemParam(req);
    const current = await work.get(p.id, id);
    if (current.phase === to) return res.json(current);
    const allowed = to === 'review' ? current.phase === 'work' : current.phase === 'review' || current.phase === 'pr';
    if (!allowed) throw conflict(`This work is in ${current.phase}; it cannot move to ${to}.`);
    res.json(await work.update(p.id, id, (i) => movePhase(i, to, 'you', note || undefined)));
  });

  /** The change itself: files and commits since the merge-base with the base, and what is uncommitted. */
  api.get('/projects/:projectId/work/:item/changes', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const head = itemHead(item);
    // The fingerprint only matters for checks' staleness; the range is read at the same time.
    const [{ root, git }, range] = await Promise.all([
      itemCheckout(p, item, { tree: item.checks.length > 0 }),
      Promise.all([itemRoot(p, item), itemBase(p, item)]).then(async ([r, base]) => {
        const mb = r && base ? await mergeBase(r, base, head) : null;
        return mb ? Promise.all([changedFiles(r!, mb, head), commits(r!, mb, head)]) : null;
      }),
    ]);
    const out: WorkChanges = { git, files: range?.[0] ?? [], commits: range?.[1] ?? [] };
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
    const input = body(z.object({ note: z.string().trim().min(1, 'Write what needs to change').max(20_000), findings: z.array(z.string().max(40)).max(100).default([]), newSession: z.boolean().default(false) }).strict(), req);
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
    res.json({ item: await work.update(p.id, id, (i) => movePhase(i, 'work', 'you', input.note.slice(0, 2000))), sessionId });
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
    const ctx: CheckContext = { base: git.baseRef ?? 'unknown', branch: git.branch ?? 'unknown', stat, commits: log };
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

  /** What each check's session reported (Reported by Claude). */
  api.get('/projects/:projectId/work/:item/checks', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const reports: CheckReport[] = await Promise.all(
      item.checks.map(async (c) => {
        const r = await manager.lastReply(p, c.sessionId);
        return { checkId: c.id, finished: r.finished, ...(r.text ? { excerpt: clip(r.text, 1500) } : {}) };
      }),
    );
    res.json(reports);
  });

  /** The person's verdict on a check: passed, or found issues (Your decision). */
  api.post('/projects/:projectId/work/:item/checks/:check/verdict', async (req, res) => {
    const p = project(req);
    const checkId = String(req.params.check);
    const { result, note } = body(z.object({ result: z.enum(['passed', 'issues']), note: z.string().trim().max(20_000).optional() }).strict(), req);
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        const c = i.checks.find((x) => x.id === checkId);
        if (!c) throw badRequest('No such check');
        c.verdict = { result, at: new Date().toISOString(), ...(note ? { note } : {}) };
      }),
    );
  });

  // ---------------------------------------------------------------- findings and the improvement loop

  /** A finding: from a check (Found issues), or the person's own review note. The person sets its status. */
  api.post('/projects/:projectId/work/:item/findings', async (req, res) => {
    const p = project(req);
    const input = body(
      z.object({ text: z.string().trim().min(1, 'Describe the finding').max(20_000), source: z.enum(['check', 'human-review']), checkId: z.string().max(40).optional(), file: z.string().max(4096).optional() }).strict(),
      req,
    );
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        if (input.checkId && !i.checks.some((c) => c.id === input.checkId)) throw badRequest('No such check');
        i.findings.push({ id: randomUUID().slice(0, 8), createdAt: new Date().toISOString(), text: input.text, source: input.source, ...(input.checkId ? { checkId: input.checkId } : {}), ...(input.file ? { file: input.file } : {}), status: 'open' });
      }),
    );
  });

  api.patch('/projects/:projectId/work/:item/findings/:finding', async (req, res) => {
    const p = project(req);
    const { status } = body(z.object({ status: z.enum(['open', 'addressed', 'not-fixing']) }).strict(), req);
    const fid = String(req.params.finding);
    res.json(
      await work.update(p.id, itemParam(req), (i) => {
        const f = i.findings.find((x) => x.id === fid);
        if (!f) throw badRequest('No such finding');
        f.status = status;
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
    const refSession = check?.sessionId ?? workSessionOf(item)?.sessionId;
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
    res.json({ observation: o, sessionId: await investigate(p, o), item: updated });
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
    const sessionId = await manager.startWith(p, reflectPrompt(skill, item, sessions), 'plan');
    const updated = await work.update(p.id, id, (i) => i.sessions.push({ sessionId, role: 'improve', skill, createdAt: new Date().toISOString() }));
    await improve.linkSession(p.id, { sessionId, purpose: 'reflect-work', artifactIds: [], workItemId: id });
    res.json({ item: updated, sessionId });
  });

  // ---------------------------------------------------------------- the pull request

  /** What the pull request card starts from: the branch (and Linear's name for it, D2), the base and the remote's branches. */
  api.get('/projects/:projectId/work/:item/pr', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const { root, git } = await itemCheckout(p, item);
    if (!root || !git.exists || !git.branch) return res.json({ exists: false });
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

  /** Draft with Claude: one turn in plan mode that keeps no transcript, in the work's checkout. */
  api.post('/projects/:projectId/work/:item/pr/draft', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const { root, ctx } = await context(p, item);
    const workSession = workSessionOf(item);
    const [summary, template] = await Promise.all([workSession ? manager.lastReply(p, workSession.sessionId).then((r) => r.text ?? null) : null, prTemplate(root)]);
    const text = await runOnce(adapter, { cwd: p.path, permissionMode: 'plan', ...inCheckout(item) }, prDraftPrompt(item, ctx, summary, template));
    res.json(parsePrDraft(text) ?? { raw: text });
  });

  /**
   * Create PR, in order: preconditions (a clean tree, a commit to propose, gh signed in, no pull request
   * for the branch already (adopted if there is one, I7), the person's confirmation when checks are
   * stale, failed or missing (D7)); rename the branch if asked and it was never pushed (D2); push without
   * --force (I6); create the pull request (title as one argument, body on stdin, I8); read it back.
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
    if (item.pr?.url) return refuse(res, 'exists', 'This work already has a pull request.', { url: item.pr.url });
    if (item.phase !== 'review') throw conflict('Create the pull request from Review.');
    const { root, git } = await requireCheckout(p, item, { tree: true });
    if (!git.branch) throw conflict('This work’s checkout has no branch.');
    if (git.checkedOutInstead) throw conflict(`The project’s folder has ${git.checkedOutInstead} checked out, not ${git.branch}.`);
    if (git.uncommitted.length) return refuse(res, 'uncommitted', 'There are uncommitted changes. They would not be in the pull request: commit them first.', { files: git.uncommitted });
    if (!git.ahead) return refuse(res, 'empty', `There is nothing to propose: no commits ahead of ${git.baseRef}.`);
    const current = git.branch;
    const auth = await github.auth(root);
    if (!auth.ok) return refuse(res, 'gh-auth', auth.error);

    // A pull request may already exist (opened by hand, or by Claude): adopt it rather than open another.
    const existing = (await github.forBranch(root, target)) ?? (target !== current ? await github.forBranch(root, current) : null);
    if (existing && existing.state === 'open') {
      const adopted = await work.update(p.id, id, (i) => {
        i.pr = { title: input.title, body: input.body, base, branch: target, draft: existing.isDraft, url: existing.url, number: existing.number, state: existing.state, readAt: new Date().toISOString() };
        movePhase(i, 'pr', 'you', 'Adopted the pull request already open for this branch');
      });
      return res.json({ item: adopted, url: existing.url, adopted: true, steps: [`Found ${existing.url}, already open for this branch`] });
    }

    const problems: string[] = [];
    if (!item.checks.length) problems.push('No checks were run.');
    for (const c of item.checks) {
      if (c.verdict?.result === 'issues') problems.push(`/${c.skill} found issues.`);
      else if (!c.verdict) problems.push(`/${c.skill} has no verdict.`);
      if (checkIsStale(c, git)) problems.push(`/${c.skill} checked older code.`);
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
    const created = await github.create(root, { base, head: target, title: input.title, body: input.body, draft: input.draft });
    if (!created.ok) return refuse(res, 'create', `gh pr create failed: ${created.error}`, { steps });
    steps.push(`Created ${created.url}`);
    const facts = await github.view(root, created.url);
    const updated = await work.update(p.id, id, (i) => {
      i.pr = { title: input.title, body: input.body, ...(input.draftedByClaude ? { draftedByClaude: true } : {}), base, branch: target, draft: facts?.isDraft ?? input.draft, url: created.url, ...(facts ? { number: facts.number, state: facts.state } : {}), readAt: new Date().toISOString() };
      movePhase(i, 'pr', 'you');
    });
    res.json({ item: updated, url: created.url, steps });
  });

  /** Ask Claude to commit: a message to the work session, which commits in its own checkout (D3: Vactory never commits). */
  api.post('/projects/:projectId/work/:item/ask-commit', async (req, res) => {
    const p = project(req);
    const item = await work.get(p.id, itemParam(req));
    const target = workSessionOf(item);
    if (!target) throw conflict('This work has no work session to ask.');
    const [{ git }] = await Promise.all([itemCheckout(p, item), manager.load(p, target.sessionId)]);
    const files = git.uncommitted.map((f) => `- ${f.path} (${f.status})`).join('\n');
    await manager.send(target.sessionId, `Before the pull request, please commit the outstanding changes in this checkout, with a clear message. Leave out anything that should not be in the pull request and tell me what you left out. Do not push.\n\nUncommitted now:\n${files || '(none listed)'}`);
    res.json({ sessionId: target.sessionId });
  });

  /** What GitHub says about the pull request now; merged or closed makes the work done (I4: by GitHub). */
  api.post('/projects/:projectId/work/:item/pr/refresh', async (req, res) => {
    const p = project(req);
    const id = itemParam(req);
    const item = await work.get(p.id, id);
    if (!item.pr?.url) throw conflict('This work has no pull request yet.');
    const facts = await github.view((await itemRoot(p, item)) ?? p.path, item.pr.url);
    if (!facts) throw conflict('GitHub did not answer about this pull request. Is `gh` signed in?');
    res.json(
      await work.update(p.id, id, (i) => {
        i.pr = { ...i.pr!, state: facts.state, draft: facts.isDraft, readAt: new Date().toISOString() };
        if ((facts.state === 'merged' || facts.state === 'closed') && i.phase !== 'done') movePhase(i, 'done', 'github', `Pull request ${facts.state}`);
      }),
    );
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
    const { kind } = kindOf(await sessionKinds(p.id, { tickets, work, improve }), sessionId);
    const refused = NOT_REVIEWED[kind];
    if (refused) throw conflict(refused);
    const checkout = await requestCheckout(manager, p, sessionId);
    if (!checkout.exists) throw conflict('This session has not run yet, so there is nothing to review.');
    let item = await work.bySession(p.id, sessionId);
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
        { sessionId, role: 'work' },
      );
      if (item.phase !== 'work') return res.json(item);
    }
    // Work started in the project's folder records its branch now, if its sessions have not yet (I9).
    if (item.checkout.kind === 'main' && !item.checkout.branch) await work.claimBranch(p.id, item.id, branch);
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
