/**
 * Reviewing someone else's pull request from PRs › Open PRs (docs/plans/review-others-prs.md). A review
 * is its own record, never a work item (R-D1, R4): Merge, Push, Send back, Address and the rest act only on
 * work items, so none of them can reach it.
 *
 * - The change is read with local git at the review's commit, after fetching the pull request into
 *   refs/vactory/pr/<n>/ (R-D3). Nothing is checked out until the person runs a check (R6).
 * - A check runs in a worktree with no branch at the review's commit (R-D4, R5, R7).
 * - Nothing reaches GitHub except Submit review: one request with exactly the drafts, text, decision and
 *   commit the person saw (R1, R2). Claude's proposals reach it only inside drafts the person made (R3).
 * - Only the person's own drafts, text and submissions are kept (R9).
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { CLAUDE_CONFIG, diffRows, FIRST_TIME, isReviewing, MAX_COMMENT, parseReviewComments, placeInDiff, placeLabel, withoutProposals, type CommentPlace, type DiffRow, type PrChanges, type PrCheckReport, type PrReview, type ReviewEvent } from '../shared/prReview';
import { deriveStatus, isWorking } from '../shared/session';
import type { PrRead } from '../shared/work';
import { badRequest, conflict, notFound, parseBody as body } from './errors';
import { changedFiles, checkoutListed, commits, diffFile, diffStat, fileAt, forgetCheckouts, git } from './git';
import { prRef, removeWorktree, type GitHub } from './github';
import type { PullRequests } from './pullRequests';
import { clip, prCheckPrompt } from './reviewPrompts';
import { worktreePath, type SessionManager } from './sessions';
import { addExclude } from './skillMoves';
import { writeJsonAtomic, type Project, type Store } from './store';
import type { SystemService } from './systemApi';
import { SKILL_NAME } from './ticketsApi';
import type { WorkStore } from './work';
import { reviewSkills } from './workApi';
import { chooseWorktreeName } from './worktrees';

interface ReviewFile {
  version: 1;
  reviews: PrReview[];
}

/** reviews/<project-id>.json, written like work/: atomically, one write at a time per project, mode 600. */
export class ReviewStore {
  private cache = new Map<string, Promise<ReviewFile>>();
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly home: string) {}

  private file(projectId: string) {
    return join(this.home, 'reviews', `${projectId}.json`);
  }

  private load(projectId: string): Promise<ReviewFile> {
    let p = this.cache.get(projectId);
    if (!p) {
      p = readFile(this.file(projectId), 'utf8').then(
        (t) => ({ version: 1 as const, reviews: [], ...JSON.parse(t) }),
        () => ({ version: 1 as const, reviews: [] }),
      );
      this.cache.set(projectId, p);
    }
    return p;
  }

  private persist(projectId: string, data: ReviewFile): Promise<void> {
    const prev = this.writes.get(projectId) ?? Promise.resolve();
    const next = prev.then(async () => {
      await mkdir(join(this.home, 'reviews'), { recursive: true, mode: 0o700 });
      await writeJsonAtomic(this.file(projectId), data);
    });
    this.writes.set(projectId, next.catch(() => {}));
    return next;
  }

  async list(projectId: string): Promise<PrReview[]> {
    return [...(await this.load(projectId)).reviews];
  }

  /** The pull request's review in progress (not Done reviewing), if any. */
  async current(projectId: string, number: number): Promise<PrReview | null> {
    return (await this.load(projectId)).reviews.find((r) => r.pr.number === number && !r.doneAt) ?? null;
  }

  /**
   * Changes the pull request's review in progress; `start` makes it first when there is none (a draft or a
   * check, never opening the page). `fn` runs synchronously on the stored record, so changes cannot interleave.
   */
  async change(projectId: string, number: number, fn: (r: PrReview) => void, start?: () => Omit<PrReview, 'id' | 'projectId' | 'createdAt' | 'updatedAt'>): Promise<PrReview> {
    const d = await this.load(projectId);
    let r = d.reviews.find((x) => x.pr.number === number && !x.doneAt);
    if (!r) {
      if (!start) throw conflict('There is no review of this pull request in progress.');
      const at = new Date().toISOString();
      r = { id: randomUUID().slice(0, 8), projectId, ...start(), createdAt: at, updatedAt: at };
      d.reviews.push(r);
    }
    fn(r);
    r.updatedAt = new Date().toISOString();
    await this.persist(projectId, d);
    return r;
  }
}

// ---------------------------------------------------------------- git: the pull request's commits

const NUMBER = /^[1-9]\d{0,9}$/;
const SHA = /^[0-9a-f]{40}$/;
const refs = (n: number) => ({ head: `refs/vactory/pr/${n}/head`, base: `refs/vactory/pr/${n}/base`, reviewed: `refs/vactory/pr/${n}/reviewed` });
/** No repository hook runs for what Vactory does in a checkout of someone else's code: only a check runs it (R6). */
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

/** The repository's root: GitHub's paths are relative to it, whatever folder the project is. */
async function repoTop(projectPath: string): Promise<string> {
  const r = await git(projectPath, ['rev-parse', '--show-toplevel']);
  if (!r.ok || !r.stdout.trim()) throw conflict('This project is not a git repository.');
  return r.stdout.trim();
}

/** host/owner/repo of origin's URL, when it is one GitHub's form names (ssh or https); null for a path or an alias. */
export function originRepo(url: string): string | null {
  const m = /^(?:ssh:\/\/)?git@([\w.-]+)[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url) ?? /^https:\/\/(?:[^@/]+@)?([\w.-]+)\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return m ? `${m[1]}/${m[2]}/${m[3]}`.toLowerCase() : null;
}

/**
 * Fetches the pull request's head and its base branch from origin into refs/vactory/pr/<n>/ (R5). With
 * an empty --refmap, origin/<base> is not moved as well (observed: otherwise git updates it). Refused when
 * origin is visibly another repository than the pull request's.
 */
async function fetchPr(projectPath: string, pr: PrRead['pr']): Promise<void> {
  const ref = prRef(pr.url);
  if (!ref || !NUMBER.test(String(pr.number))) throw conflict('This is not a pull request Vactory can fetch.');
  const origin = (await git(projectPath, ['remote', 'get-url', 'origin'])).stdout.trim();
  if (!origin) throw conflict('This repository has no origin to fetch the pull request from.');
  const named = originRepo(origin);
  const theirs = `${ref.host}/${ref.owner}/${ref.repo}`.toLowerCase();
  if (named && named !== theirs) throw conflict(`origin is ${named}, but this pull request is in ${theirs}. Vactory fetches pull requests from origin.`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(pr.base) || pr.base.includes('..')) throw conflict(`The base branch ${pr.base} has a name Vactory does not pass to git.`);
  const r = refs(pr.number);
  const f = await git(projectPath, ['fetch', '--no-tags', '--no-recurse-submodules', '--refmap=', 'origin', `+refs/pull/${pr.number}/head:${r.head}`, `+refs/heads/${pr.base}:${r.base}`], 120_000);
  if (!f.ok) throw conflict(`git fetch failed: ${f.stderr.trim().slice(-500) || 'no reason given'}`);
}

const revParse = async (root: string, ref: string) => {
  const r = await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok ? r.stdout.trim() : null;
};

/** Commits after `from` up to `to`; null when `to` does not contain `from` (the branch was rewritten). */
async function newerCount(root: string, from: string, to: string): Promise<number | null> {
  if (from === to) return 0;
  if (!(await git(root, ['merge-base', '--is-ancestor', from, to])).ok) return null;
  const r = await git(root, ['rev-list', '--count', `${from}..${to}`]);
  return r.ok ? Number(r.stdout.trim()) : null;
}

/** A short, stable name for a proposal: its place and text. Its index can change when the check's session continues. */
export const proposalKey = (p: CommentPlace & { body: string }) => createHash('sha256').update(JSON.stringify([p.path, p.line, p.side, p.startLine, p.startSide, p.body])).digest('hex').slice(0, 12);

export interface PrReviewDeps {
  store: Store;
  manager: SessionManager;
  github: GitHub;
  prs: PullRequests;
  work: WorkStore;
  reviews: ReviewStore;
  system: SystemService;
}

const PLACE = {
  path: z.string().min(1).max(4096),
  line: z.number().int().positive().optional(),
  side: z.enum(['LEFT', 'RIGHT']).optional(),
  startLine: z.number().int().positive().optional(),
  startSide: z.enum(['LEFT', 'RIGHT']).optional(),
};
const HEAD = z.string().regex(SHA, 'Not a commit');
const BODY = z.string().trim().min(1, 'Write the comment').max(MAX_COMMENT, 'GitHub takes at most 65,536 characters in a comment');

export function createPrReviewApi({ store, manager, github, prs, work, reviews, system }: PrReviewDeps): Router {
  const api = Router();
  const project = (req: Request) => store.getProject(String(req.params.projectId));
  const numberOf = (req: Request) => {
    if (!NUMBER.test(String(req.params.number))) throw badRequest('Not a pull request number.');
    return Number(req.params.number);
  };
  const refuse = (res: Response, code: string, error: string, extra: Record<string, unknown> = {}) => res.status(409).json({ error, code, ...extra });

  /** The pull request, read for itself (at most a minute old unless `refresh`); refused when it is Vactory's own work, which is reviewed in Mine (R4). */
  async function prOf(p: Project, number: number, refresh = false): Promise<PrRead> {
    const read = await prs.openPrRead(p, number, refresh);
    if ((await work.list(p.id)).some((i) => i.pr?.url === read.pr.url)) throw conflict('This pull request is your work here: it is in PRs › Mine, with everything you can do there.');
    return read;
  }

  /**
   * The commit to show and where its diff starts: the review's, or, before there is one, the pull request's
   * latest, fetched when this repository does not have it yet. `read`: what GitHub said, for its latest commit.
   */
  async function pinned(p: Project, number: number, read: PrRead): Promise<{ top: string; head: string; mergeBase: string; review: PrReview | null }> {
    const top = await repoTop(p.path);
    const review = await reviews.current(p.id, number);
    if (review) {
      if (!(await revParse(top, review.head))) await fetchPr(p.path, read.pr);
      if (!(await revParse(top, review.head))) throw conflict(`This repository no longer has the reviewed commit ${review.head.slice(0, 7)}. Done reviewing ends this review.`);
      return { top, head: review.head, mergeBase: review.mergeBase, review };
    }
    const r = refs(number);
    let head = await revParse(top, r.head);
    if (head !== read.merge.head || !(await revParse(top, r.base))) {
      await fetchPr(p.path, read.pr);
      head = await revParse(top, r.head);
    }
    // What origin has for the number must be GitHub's pull request (S2): not another repository's.
    if (!head || head !== read.merge.head) throw conflict(`What origin has for #${number} (${head?.slice(0, 7) ?? 'nothing'}) is not GitHub’s latest commit of this pull request (${read.merge.head.slice(0, 7)}). If the author just pushed, try again; otherwise origin may be another repository.`);
    const mb = await git(top, ['merge-base', r.base, head]);
    if (!mb.ok) throw conflict(`This pull request and ${read.pr.base} share no history here.`);
    return { top, head, mergeBase: mb.stdout.trim(), review: null };
  }

  /** The record a first draft, text or check starts: the commit the person was shown (R2). */
  async function startOrCheck(p: Project, number: number, shown: string) {
    const read = await prOf(p, number);
    const at = await pinned(p, number, read);
    if (at.head !== shown) throw conflict(at.review ? `Your review is on ${at.head.slice(0, 7)}, not on the commit this page showed. Reload it.` : 'The pull request has a newer commit than this page showed. Reload it.');
    const start = () => ({ pr: { number, url: read.pr.url, title: read.pr.title, author: read.pr.author, branch: read.pr.branch, base: read.pr.base }, head: at.head, mergeBase: at.mergeBase, checks: [], drafts: [], summary: '', proposals: [], submitted: [] });
    return { read, at, start };
  }

  /** The rows of one file's diff at the review's commit; undefined when the change does not have the file. */
  async function rowsOf(top: string, mergeBase: string, head: string, path: string): Promise<DiffRow[] | undefined> {
    const d = await diffFile(top, mergeBase, head, path);
    return d.diff ? diffRows(d.diff) : undefined;
  }

  async function keepReviewed(top: string, number: number, head: string) {
    await git(top, ['update-ref', refs(number).reviewed, head]);
  }

  // ---------------------------------------------------------------- reading the change (R6: nothing is checked out)

  api.get('/projects/:projectId/prs/:number/changes', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const read = await prOf(p, number, req.query.refresh === '1');
    const { top, head, mergeBase, review } = await pinned(p, number, read);
    const [files, log] = await Promise.all([changedFiles(top, mergeBase, head), commits(top, mergeBase, head)]);
    const latest = read.merge.head;
    // The review stays on its commit; GitHub's newer one is fetched to count what came since (the review's is kept by refs/vactory/pr/<n>/reviewed).
    if (review && latest !== head && !(await revParse(top, latest))) await fetchPr(p.path, read.pr).catch(() => {});
    const newer = (await revParse(top, latest)) ? await newerCount(top, head, latest) : null;
    const config = files.filter((f) => CLAUDE_CONFIG.test(f.path) || (f.from && CLAUDE_CONFIG.test(f.from))).map((f) => f.path);
    const warnings = [
      ...(config.length ? [`It changes what configures Claude Code: ${config.slice(0, 6).join(', ')}${config.length > 6 ? ` and ${config.length - 6} more` : ''}. A check runs Claude Code in a checkout of it, which uses them: their hooks run without asking, and their skills and instructions apply.`] : []),
      ...(read.pr.authorAssociation && FIRST_TIME.includes(read.pr.authorAssociation) ? [`GitHub calls ${read.pr.author} a first-time contributor to this repository.`] : []),
    ];
    const out: PrChanges = { head, mergeBase, base: read.pr.base, files, commits: log, latest, newer: head === latest ? 0 : newer, warnings, review };
    res.json(out);
  });

  api.get('/projects/:projectId/prs/:number/diff', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const path = String(req.query.path ?? '');
    const shown = String(req.query.head ?? '');
    if (!path || path.length > 4096) throw badRequest('path is required');
    if (!SHA.test(shown)) throw badRequest('head is required');
    const { top, head, mergeBase } = await pinned(p, number, await prOf(p, number));
    if (head !== shown) throw conflict('The change moved on since this page read it. Reload it.');
    res.json(await diffFile(top, mergeBase, head, path));
  });

  /** A changed file's lines at the review's commit, to show more of it around the diff (read from git's objects, R6). */
  api.get('/projects/:projectId/prs/:number/file', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const path = String(req.query.path ?? '');
    const shown = String(req.query.head ?? '');
    if (!path || path.length > 4096) throw badRequest('path is required');
    if (!SHA.test(shown)) throw badRequest('head is required');
    const { top, head, mergeBase } = await pinned(p, number, await prOf(p, number));
    if (head !== shown) throw conflict('The change moved on since this page read it. Reload it.');
    const file = (await changedFiles(top, mergeBase, head)).find((f) => f.path === path);
    if (!file || file.status === 'deleted') throw notFound('This pull request has no such file at its commit.');
    const r = await fileAt(top, head, path);
    if ('error' in r) throw conflict(r.error);
    res.json(r);
  });

  api.get('/projects/:projectId/prs/:number/review', async (req, res) => {
    res.json({ review: await reviews.current(project(req).id, numberOf(req)) });
  });

  // ---------------------------------------------------------------- drafts and the text (R2)

  api.post('/projects/:projectId/prs/:number/review/drafts', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const input = body(z.object({ head: HEAD, ...PLACE, body: BODY, proposal: z.object({ checkId: z.string().max(40), key: z.string().max(40) }).strict().optional() }).strict(), req);
    const { at, start } = await startOrCheck(p, number, input.head);
    const place: CommentPlace = { path: input.path, ...(input.line !== undefined ? { line: input.line, side: input.side ?? 'RIGHT' } : {}), ...(input.startLine !== undefined && input.line !== undefined ? { startLine: input.startLine, startSide: input.startSide ?? input.side ?? 'RIGHT' } : {}) };
    const rows = await rowsOf(at.top, at.mergeBase, at.head, place.path);
    if (!rows) throw badRequest(`${place.path} is not in this pull request’s change.`);
    if (!placeInDiff(rows, place)) throw badRequest(`${placeLabel(place)} is not a line GitHub shows in this change, so it cannot take a comment.`);
    const now = new Date().toISOString();
    const r = await reviews.change(
      p.id,
      number,
      (x) => {
        if (x.head !== input.head) throw conflict('Your review moved to another commit. Reload it.');
        if (input.proposal) {
          if (!x.checks.some((c) => c.id === input.proposal!.checkId)) throw badRequest('No such check');
          if (x.proposals.some((q) => q.checkId === input.proposal!.checkId && q.key === input.proposal!.key)) throw conflict('That proposal was already handled.');
          x.proposals.push({ checkId: input.proposal.checkId, key: input.proposal.key, outcome: 'drafted' });
        }
        x.drafts.push({ id: randomUUID().slice(0, 8), ...place, body: input.body, ...(input.proposal ? { fromCheck: input.proposal.checkId } : {}), createdAt: now, updatedAt: now });
      },
      start,
    );
    await keepReviewed(at.top, number, r.head);
    res.json(r);
  });

  api.patch('/projects/:projectId/prs/:number/review/drafts/:draft', async (req, res) => {
    const p = project(req);
    const { body: text } = body(z.object({ body: BODY }).strict(), req);
    const id = String(req.params.draft);
    res.json(
      await reviews.change(p.id, numberOf(req), (x) => {
        const d = x.drafts.find((y) => y.id === id);
        if (!d) throw notFound('No such draft');
        d.body = text;
        d.updatedAt = new Date().toISOString();
      }),
    );
  });

  api.delete('/projects/:projectId/prs/:number/review/drafts/:draft', async (req, res) => {
    const p = project(req);
    const id = String(req.params.draft);
    res.json(await reviews.change(p.id, numberOf(req), (x) => void (x.drafts = x.drafts.filter((y) => y.id !== id))));
  });

  api.put('/projects/:projectId/prs/:number/review/summary', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    // `submitted`: how many submissions the page had seen. A save that left before a later Submit review landed
    // (the text box loses focus when Submit is clicked) is older than the cleared text, and is not kept.
    const input = body(z.object({ head: HEAD, summary: z.string().max(MAX_COMMENT, 'GitHub takes at most 65,536 characters'), submitted: z.number().int().min(0).optional() }).strict(), req);
    const had = await reviews.current(p.id, number);
    if (had && input.submitted !== undefined && had.submitted.length > input.submitted) return res.json(had);
    if (!had && !input.summary.trim()) return res.json(null); // nothing to keep, and no review yet
    const start = had ? undefined : (await startOrCheck(p, number, input.head)).start;
    res.json(await reviews.change(p.id, number, (x) => void (x.summary = input.summary), start));
  });

  // ---------------------------------------------------------------- checks (R7, R8)

  /**
   * The review's worktree, with no branch, at its commit (R-D4, R5): made at the first check without
   * running the repository's hooks; Claude Code reopens it by name (S1). Refused when it is on another commit.
   */
  async function reviewWorktree(p: Project, r: PrReview): Promise<{ name: string; path: string }> {
    forgetCheckouts();
    if (r.checkout && (await checkoutListed(p.path, r.checkout.path))) {
      const at = await revParse(r.checkout.path, 'HEAD');
      const branch = (await git(r.checkout.path, ['symbolic-ref', '--quiet', 'HEAD'])).stdout.trim();
      if (at !== r.head || branch) throw conflict(`The review’s worktree, ${r.checkout.name}, is no longer on ${r.head.slice(0, 7)} with no branch. Done reviewing removes it.`);
      return r.checkout;
    }
    const name = await chooseWorktreeName(p.path, `pr-${r.pr.number}`, () => false);
    const path = worktreePath(p.path, name);
    // Like Claude Code's own worktrees, it lives in .claude/worktrees, which must never be committed from the project folder.
    if (!(await git(p.path, ['check-ignore', '-q', '--no-index', '--', '.claude/worktrees/x'])).ok) await addExclude(p.path, '.claude/worktrees', '.claude/worktrees/x').catch(() => {});
    const made = await git(p.path, [...NO_HOOKS, 'worktree', 'add', '--detach', path, r.head], 120_000);
    forgetCheckouts();
    if (!made.ok) throw conflict(`Could not make the review’s worktree: ${made.stderr.trim().slice(-500)}`);
    return { name, path };
  }

  const checkLocks = new Set<string>();

  api.post('/projects/:projectId/prs/:number/review/checks', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const input = body(z.object({ skill: SKILL_NAME, head: HEAD }).strict(), req);
    if (!(await reviewSkills(system, manager, p)).some((s) => s.name === input.skill)) throw badRequest(`/${input.skill} is not a skill or command available in this project`);
    const { read, at, start } = await startOrCheck(p, number, input.head);
    if (read.pr.state !== 'open') throw conflict(`The pull request is ${read.pr.state}.`);
    const key = `${p.id}#${number}`;
    if (checkLocks.has(key)) throw conflict('A check of this pull request is starting. Wait a moment.');
    checkLocks.add(key);
    try {
      let r = await reviews.change(p.id, number, () => {}, start);
      await keepReviewed(at.top, number, r.head);
      const checkout = await reviewWorktree(p, r);
      if (!r.checkout || r.checkout.path !== checkout.path) r = await reviews.change(p.id, number, (x) => void (x.checkout = checkout));
      const [stat, log, description, mine] = await Promise.all([diffStat(at.top, r.mergeBase, r.head), commits(at.top, r.mergeBase, r.head), github.description(p.path, r.pr.url), github.myReviewComments(p.path, r.pr.url, 8)]);
      const sessionId = await manager.startWith(p, prCheckPrompt(input.skill, { pr: r.pr, head: r.head, mergeBase: r.mergeBase, description, stat, commits: log, myComments: mine }), undefined, [], { worktree: checkout.name });
      const checkId = randomUUID().slice(0, 8);
      const updated = await reviews.change(p.id, number, (x) => void x.checks.push({ id: checkId, skill: input.skill, sessionId, startedAt: new Date().toISOString(), code: { head: x.head, tree: '' } }));
      res.json({ review: updated, sessionId, checkId });
    } finally {
      checkLocks.delete(key);
    }
  });

  /** What each check reported (Reported by Claude), and its proposals not yet handled, placed on the review's diff (R-D7). */
  api.get('/projects/:projectId/prs/:number/review/checks', async (req, res) => {
    const p = project(req);
    const r = await reviews.current(p.id, numberOf(req));
    if (!r) return res.json([]);
    const top = await repoTop(p.path);
    const rows = new Map<string, Promise<DiffRow[] | undefined>>();
    // Asked often while a check runs: the change's files are read only for a finished one's proposals.
    let files: Promise<Set<string>> | undefined;
    const reports: PrCheckReport[] = [];
    for (const c of r.checks) {
      const last = await manager.lastReply(p, c.sessionId);
      const { finished, run } = last;
      if (!last.text || !finished) {
        reports.push({ checkId: c.id, finished, run, ...(last.text ? { excerpt: clip(withoutProposals(last.text), 30_000) } : {}), proposals: null });
        continue;
      }
      files ??= changedFiles(top, r.mergeBase, r.head).then((x) => new Set(x.map((f) => f.path)));
      const changed = await files;
      // Rows are read for the files a proposal names, once each.
      const named = new Set([...last.text.matchAll(/"path"\s*:\s*"([^"]{1,4096})"/g)].map((m) => m[1].replace(/^\.?\//, '')).filter((x) => changed.has(x)));
      for (const f of named) if (!rows.has(f)) rows.set(f, rowsOf(top, r.mergeBase, r.head, f));
      const known = new Map<string, DiffRow[] | undefined>();
      for (const f of named) known.set(f, await rows.get(f));
      const parsed = parseReviewComments(last.text, (path) => known.get(path));
      const handled = new Set(r.proposals.filter((x) => x.checkId === c.id).map((x) => x.key));
      const proposals = parsed?.map((x) => ({ ...x, key: proposalKey(x) })).filter((x) => !handled.has(x.key));
      reports.push({ checkId: c.id, finished, run, excerpt: clip(withoutProposals(last.text), 30_000), proposals: proposals ?? null });
    }
    res.json(reports);
  });

  /**
   * A proposal handled without a draft (R-D7): dismissed, or put into the review's text (one for the review as
   * a whole, whose file is not in the change). Not offered again.
   */
  api.post('/projects/:projectId/prs/:number/review/proposals', async (req, res) => {
    const p = project(req);
    const input = body(z.object({ checkId: z.string().max(40), key: z.string().max(40), outcome: z.enum(['drafted', 'dismissed']).default('dismissed') }).strict(), req);
    res.json(
      await reviews.change(p.id, numberOf(req), (x) => {
        if (!x.checks.some((c) => c.id === input.checkId)) throw badRequest('No such check');
        if (!x.proposals.some((q) => q.checkId === input.checkId && q.key === input.key)) x.proposals.push({ checkId: input.checkId, key: input.key, outcome: input.outcome });
      }),
    );
  });

  // ---------------------------------------------------------------- Update to latest (R-D5) and Done reviewing (R-D12)

  api.post('/projects/:projectId/prs/:number/review/update', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const before = await reviews.current(p.id, number);
    if (!before) throw conflict('There is no review of this pull request in progress.');
    if (before.drafts.length) throw conflict(`Your review has ${before.drafts.length === 1 ? 'a draft' : `${before.drafts.length} drafts`} on ${before.head.slice(0, 7)}. Submit or delete ${before.drafts.length === 1 ? 'it' : 'them'} first: a draft’s line belongs to that commit’s diff.`);
    const read = await prOf(p, number, true);
    if (read.pr.state !== 'open') throw conflict(`The pull request is ${read.pr.state}.`);
    await fetchPr(p.path, read.pr);
    const top = await repoTop(p.path);
    const r = refs(number);
    const head = await revParse(top, r.head);
    if (!head || head !== read.merge.head) throw conflict(`What origin has for #${number} is not GitHub’s latest commit of this pull request. Try again in a moment.`);
    if (head === before.head) return res.json(before);
    const mb = await git(top, ['merge-base', r.base, head]);
    if (!mb.ok) throw conflict(`This pull request and ${read.pr.base} share no history here.`);
    if (before.checkout && (await checkoutListed(p.path, before.checkout.path))) {
      if (manager.projectStates(p.id).some((s) => before.checks.some((c) => c.sessionId === s.sessionId) && isWorking(deriveStatus(s)))) throw conflict('A check is still running in the review’s worktree. Wait for it, or stop it, first.');
      const changed = await git(before.checkout.path, ['status', '--porcelain', '--untracked-files=no']);
      if (!changed.ok || changed.stdout.trim()) throw conflict(`The review’s worktree, ${before.checkout.name}, has changes to tracked files, so it is not moved. Look at them, or Done reviewing.`);
      const moved = await git(before.checkout.path, [...NO_HOOKS, 'switch', '--quiet', '--detach', head], 120_000);
      if (!moved.ok) throw conflict(`The review’s worktree could not be moved to ${head.slice(0, 7)}: ${moved.stderr.trim().slice(-500)}`);
    }
    const updated = await reviews.change(p.id, number, (x) => {
      if (x.drafts.length) throw conflict('A draft was made meanwhile. Submit or delete it first.');
      Object.assign(x, { head, mergeBase: mb.stdout.trim(), pr: { ...x.pr, title: read.pr.title, branch: read.pr.branch, base: read.pr.base } });
    });
    await keepReviewed(top, number, head);
    res.json(updated);
  });

  api.post('/projects/:projectId/prs/:number/review/done', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const { confirm } = body(z.object({ confirm: z.boolean().default(false) }).strict(), req);
    const r = await reviews.current(p.id, number);
    if (!r) throw conflict('There is no review of this pull request in progress.');
    if (r.drafts.length && !confirm) return refuse(res, 'drafts', `${r.drafts.length === 1 ? 'A draft was' : `${r.drafts.length} drafts were`} never sent: ${r.drafts.map(placeLabel).slice(0, 5).join(', ')}${r.drafts.length > 5 ? ', …' : ''}. They stay in the record, unsent.`, { drafts: r.drafts.length });
    if (manager.projectStates(p.id).some((s) => r.checks.some((c) => c.sessionId === s.sessionId) && isWorking(deriveStatus(s)))) throw conflict('A check is still running in the review’s worktree. Wait for it, or stop it, first.');
    if (r.checkout && (await checkoutListed(p.path, r.checkout.path))) {
      // Without --force: git refuses while the worktree holds anything that would be lost.
      const removed = await removeWorktree(p.path, r.checkout.path);
      forgetCheckouts();
      if (!removed.ok) throw conflict(`The review’s worktree, ${r.checkout.name}, was not removed: ${removed.stderr.trim().slice(-500)}`);
    }
    const top = await repoTop(p.path);
    for (const ref of Object.values(refs(number))) await git(top, ['update-ref', '-d', ref]);
    res.json(await reviews.change(p.id, number, (x) => void (x.doneAt = new Date().toISOString())));
  });

  // ---------------------------------------------------------------- Submit review (R1, R2)

  /** One write to GitHub at a time per pull request (Submit review, Comment now): a double click posts once. */
  const submitting = new Set<string>();

  /**
   * Comment now: one comment, as the person edited it, on its line (or file) of the review's commit, posted to
   * GitHub at once as a single review comment rather than with Submit review. The same checks as Submit: a
   * fresh read, the pull request open, no pending review of the person's, the place in the review's diff and,
   * when GitHub's latest commit is the review's, in GitHub's own diff.
   */
  api.post('/projects/:projectId/prs/:number/review/comment', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const input = body(z.object({ head: HEAD, ...PLACE, body: BODY, proposal: z.object({ checkId: z.string().max(40), key: z.string().max(40) }).strict().optional() }).strict(), req);
    const key = `${p.id}#${number}`;
    if (submitting.has(key)) return refuse(res, 'busy', 'Something is being posted to this pull request. Wait a moment.');
    submitting.add(key);
    try {
      const read = await prOf(p, number, true);
      if (read.pr.state !== 'open') return refuse(res, 'closed', `The pull request is ${read.pr.state}.`);
      if (read.pr.pendingReview) return refuse(res, 'pending', 'You have a review of this pull request pending on GitHub, started on the website. Submit or discard it there first.');
      const at = await pinned(p, number, read);
      if (at.head !== input.head) return refuse(res, 'moved', 'The change moved on since this page read it. Look at it again.');
      const place: CommentPlace = { path: input.path, ...(input.line !== undefined ? { line: input.line, side: input.side ?? 'RIGHT' } : {}), ...(input.startLine !== undefined && input.line !== undefined ? { startLine: input.startLine, startSide: input.startSide ?? input.side ?? 'RIGHT' } : {}) };
      const rows = await rowsOf(at.top, at.mergeBase, at.head, place.path);
      if (!rows) throw badRequest(`${place.path} is not in this pull request’s change.`);
      if (!placeInDiff(rows, place)) throw badRequest(`${placeLabel(place)} is not a line GitHub shows in this change, so it cannot take a comment.`);
      if (place.line !== undefined && read.merge.head === at.head) {
        const theirs = await github.prFiles(p.path, read.pr.url);
        if (!theirs.ok) return refuse(res, 'files', `GitHub did not list the pull request’s files, so the line could not be checked: ${theirs.error}`);
        const f = theirs.files.find((x) => x.path === place.path);
        if (!f?.patch || !placeInDiff(diffRows(f.patch), place)) return refuse(res, 'lines', `GitHub’s diff does not have ${placeLabel(place)}, so it would refuse the comment.`);
      }
      const comment = {
        commit_id: at.head,
        path: place.path,
        body: input.body,
        ...(place.line !== undefined ? { line: place.line, side: place.side ?? 'RIGHT', ...(place.startLine !== undefined ? { start_line: place.startLine, start_side: place.startSide ?? place.side ?? 'RIGHT' } : {}) } : { subject_type: 'file' as const }),
      };
      const posted = await github.postComment(p.path, read.pr.url, comment);
      if (!posted.ok) return refuse(res, posted.unclear ? 'unclear' : 'refused', posted.unclear ? `GitHub did not answer. Look at the pull request on GitHub before you try again: the comment may be there. (${posted.error})` : `GitHub refused the comment, so nothing was posted: ${posted.error}`);
      const saved = await reviews.change(
        p.id,
        number,
        (x) => {
          x.posted = [...(x.posted ?? []), { ...place, at: new Date().toISOString(), commit: at.head, body: input.body, ...(posted.url ? { url: posted.url } : {}), ...(input.proposal ? { fromCheck: input.proposal.checkId } : {}) }];
          if (input.proposal && x.checks.some((c) => c.id === input.proposal!.checkId) && !x.proposals.some((q) => q.checkId === input.proposal!.checkId && q.key === input.proposal!.key)) x.proposals.push({ checkId: input.proposal.checkId, key: input.proposal.key, outcome: 'posted' });
        },
        () => ({ pr: { number, url: read.pr.url, title: read.pr.title, author: read.pr.author, branch: read.pr.branch, base: read.pr.base }, head: at.head, mergeBase: at.mergeBase, checks: [], drafts: [], summary: '', proposals: [], submitted: [] }),
      );
      await prs.openPrRead(p, number, true).catch(() => {});
      res.json({ review: saved, url: posted.url });
    } finally {
      submitting.delete(key);
    }
  });

  api.post('/projects/:projectId/prs/:number/review/submit', async (req, res) => {
    const p = project(req);
    const number = numberOf(req);
    const input = body(
      z
        .object({
          event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']),
          summary: z.string().max(MAX_COMMENT, 'GitHub takes at most 65,536 characters'),
          head: HEAD,
          drafts: z.array(z.object({ id: z.string().max(40), updatedAt: z.string().max(40) }).strict()).max(1000),
          confirmNewer: z.boolean().default(false),
        })
        .strict(),
      req,
    );
    const key = `${p.id}#${number}`;
    if (submitting.has(key)) return refuse(res, 'busy', 'This review is being submitted.');
    submitting.add(key);
    try {
      const read = await prOf(p, number, true); // not cached: the state, the latest commit and a pending review as they are now
      if (read.pr.state !== 'open') return refuse(res, 'closed', `The pull request is ${read.pr.state}; GitHub takes no review of it.`);
      // The review's commit; with no review yet, the pull request's latest, which the page must have shown (R2).
      const at = await pinned(p, number, read);
      const { review, head } = at;
      if (head !== input.head) return refuse(res, 'moved', review ? 'Your review moved to another commit since this page read it. Look at it again.' : 'The pull request has a newer commit than this page showed. Look at it again.');
      // Exactly the drafts the person saw (R1): none added, removed or edited since.
      const stored = review?.drafts ?? [];
      const same = stored.length === input.drafts.length && stored.every((d) => input.drafts.some((x) => x.id === d.id && x.updatedAt === d.updatedAt));
      if (!same) return refuse(res, 'drafts', 'Your drafts changed since this page showed them. Look at them again.');
      const event = input.event as ReviewEvent;
      const lines = stored.filter((d) => d.line !== undefined);
      const files = stored.filter((d) => d.line === undefined);
      const summary = input.summary.trim();
      if (read.pr.author.toLowerCase() === ((await github.login(p.path)) ?? '').toLowerCase() && event !== 'COMMENT') return refuse(res, 'own', 'GitHub does not let the author of a pull request approve it or request changes. Comment instead.');
      if (event === 'REQUEST_CHANGES' && !summary) return refuse(res, 'summary', 'Say what has to change: Request changes needs the review’s text.');
      if (event === 'COMMENT' && !summary && !stored.length) return refuse(res, 'summary', 'Write a comment, on a line or in the review’s text.');
      if (read.pr.pendingReview) return refuse(res, 'pending', 'You have a review of this pull request pending on GitHub, started on the website. Submit or discard it there first: GitHub takes one pending review per person.');
      const { top } = at;
      if (read.merge.head !== head && !input.confirmNewer) {
        const newer = (await revParse(top, read.merge.head)) ? await newerCount(top, head, read.merge.head) : null;
        return refuse(res, 'newer', `Your review is on ${head.slice(0, 7)}; the author ${newer === null ? 'changed the pull request' : `pushed ${newer} commit${newer === 1 ? '' : 's'}`} since. GitHub will show it as a review of the older commit.`, { newer, latest: read.merge.head });
      }
      // GitHub takes comments only on lines of its own diff: compared when it is of the same commit (R-D3).
      if (lines.length && read.merge.head === head) {
        const theirs = await github.prFiles(p.path, read.pr.url);
        if (!theirs.ok) return refuse(res, 'files', `GitHub did not list the pull request’s files, so the drafts’ lines could not be checked: ${theirs.error}`);
        const refused = lines.filter((d) => {
          const f = theirs.files.find((x) => x.path === d.path);
          return !f?.patch || !placeInDiff(diffRows(f.patch), d);
        });
        if (refused.length) return refuse(res, 'lines', `GitHub’s diff does not have ${refused.length === 1 ? 'this line' : 'these lines'}, so it would refuse the whole review: ${refused.map(placeLabel).join(', ')}. Delete ${refused.length === 1 ? 'that draft' : 'those drafts'}, or put ${refused.length === 1 ? 'it' : 'them'} on the file.`, { drafts: refused.map((d) => d.id) });
      }
      // Comments on a whole file go into the review's text under the file's name: a review's comments must be on lines (S4).
      const text = [summary, ...files.map((d) => `**\`${d.path}\`**\n\n${d.body}`)].filter(Boolean).join('\n\n---\n\n');
      if (text.length > MAX_COMMENT) return refuse(res, 'long', 'The review’s text, with the comments on whole files, is longer than GitHub takes (65,536 characters).');
      const payload = {
        commit_id: head,
        event,
        body: text,
        comments: lines.map((d) => ({ path: d.path, line: d.line, side: d.side ?? 'RIGHT', ...(d.startLine !== undefined ? { start_line: d.startLine, start_side: d.startSide ?? d.side ?? 'RIGHT' } : {}), body: d.body })),
      };
      const clicked = new Date().toISOString();
      const posted = await github.submitReview(p.path, read.pr.url, payload);
      let url = posted.ok ? posted.url : undefined;
      if (!posted.ok) {
        // No answer: GitHub may have taken it. Read again before another try can post it twice.
        const known = new Set((review?.submitted ?? []).map((x) => x.url));
        const since = Date.parse(clicked) - 60_000; // GitHub's clock and this Mac's may differ a little
        const found = posted.unclear ? (await github.ownReviews(p.path, read.pr.url))?.find((x) => x.commit === head && Date.parse(x.submittedAt) >= since && !known.has(x.url)) : undefined;
        if (!found) return refuse(res, posted.unclear ? 'unclear' : 'refused', posted.unclear ? `GitHub did not answer, and its pull request shows no review of yours on ${head.slice(0, 7)} yet. Look on GitHub before you submit again. (${posted.error})` : `GitHub refused the review, so nothing was posted: ${posted.error}`);
        url = found.url;
      }
      const submission = { at: new Date().toISOString(), event, commit: head, ...(url ? { url } : {}), comments: lines.length };
      const saved = await reviews.change(
        p.id,
        number,
        (x) => {
          x.submitted.push(submission);
          const sent = new Set(stored.map((d) => d.id));
          x.drafts = x.drafts.filter((d) => !sent.has(d.id));
          x.summary = '';
        },
        // A review with no drafts, text or checks (Approve) has its first record now.
        () => ({ pr: { number, url: read.pr.url, title: read.pr.title, author: read.pr.author, branch: read.pr.branch, base: read.pr.base }, head, mergeBase: at.mergeBase, checks: [], drafts: [], summary: '', proposals: [], submitted: [] }),
      );
      await prs.openPrRead(p, number, true).catch(() => {});
      res.json({ review: saved, submission });
    } finally {
      submitting.delete(key);
    }
  });

  /**
   * Open PRs' groups (R-D9): what GitHub asks the person (or their team) to review, null when gh cannot
   * say; and what they are reviewing here.
   */
  api.get('/projects/:projectId/prs-groups', async (req, res) => {
    const p = project(req);
    const [requested, list] = await Promise.all([github.reviewRequested(p.path, 100), reviews.list(p.id)]);
    res.json({ requested, reviewing: list.filter(isReviewing).map((r) => r.pr.number) });
  });

  return api;
}

