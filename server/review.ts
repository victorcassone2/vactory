/**
 * What git says about a work item's checkout: where its code is, what it is measured against, and
 * whether there is anything to review. All observed; nothing here changes the repository.
 */
import { createHash } from 'node:crypto';
import type { CheckoutInfo, SessionKind, SessionKindInfo } from '../shared/api';
import { parseFixes, withoutFixes } from '../shared/fixes';
import type { Side } from '../shared/prReview';
import { checkIsStale, checkOutcome, workSessionOf, type CheckOutcome, type CheckReport, type Finding, type Fix, type RangeFile, type WorkGitSummary, type WorkItem } from '../shared/work';
import { conflict } from './errors';
import { baseBranchOf, branchFacts, changedFiles, checkoutListed, defaultBase, diffStat, fileAt, gitStatus, mergeBase, refExists, treeFingerprint, worktreeFile, type BranchFacts } from './git';
import { clip } from './reviewPrompts';
import type { SessionManager } from './sessions';
import type { Project } from './store';
import { skillsUsedIn } from './system/detail';
import type { TicketStore } from './tickets';

/** A fix's name across reads of the same reply: its place and its problem. */
export const fixKey = (f: Omit<Fix, 'key'>) => createHash('sha256').update(JSON.stringify([f.path ?? '', f.line ?? 0, f.problem])).digest('hex').slice(0, 12);

/** What each check's session reported (Reported by Claude), and what its finished report proposes to fix (F4). */
export function checkReports(p: Project, item: Pick<WorkItem, 'checks'>, manager: SessionManager): Promise<CheckReport[]> {
  return Promise.all(
    item.checks.map(async (c) => {
      const r = await manager.lastReply(p, c.sessionId);
      const fixes = r.text && r.finished ? { fixes: parseFixes(r.text)?.map((f): Fix => ({ key: fixKey(f), ...f })) ?? null } : {};
      return { checkId: c.id, finished: r.finished, run: r.run, ...(r.text ? { excerpt: clip(withoutFixes(r.text), 30_000) } : {}), ...fixes };
    }),
  );
}

/** How each check came out (V1), against the checkout as `git` read it (stale, I5). */
export async function checkOutcomes(p: Project, item: Pick<WorkItem, 'checks'>, manager: SessionManager, git: WorkGitSummary | undefined): Promise<CheckOutcome[]> {
  const reports = await checkReports(p, item, manager);
  return item.checks.map((c) => checkOutcome(c, reports.find((r) => r.checkId === c.id), checkIsStale(c, git)));
}

/** A check's outcome in words, for a prompt or a warning: what Vactory counted from its fix list. */
export function outcomeText(o: CheckOutcome): string {
  const base =
    o.fixes === undefined
      ? o.state === 'interrupted' || o.state === 'error'
        ? 'stopped before it finished'
        : 'not finished'
      : o.fixes === null
        ? 'no fix list in its report'
        : o.fixes.open
          ? `${o.fixes.open} of ${o.fixes.total} fixes still open`
          : o.fixes.total
            ? `all ${o.fixes.total} fixes resolved`
            : 'nothing to fix';
  return `${base}${o.stale ? ', on older code' : ''}`;
}

/** The folder an item's code is in, while it exists. */
export async function itemRoot(project: Project, item: WorkItem): Promise<string | null> {
  if (item.checkout.kind === 'main') return project.path;
  return (await checkoutListed(project.path, item.checkout.path)) ? item.checkout.path : null;
}

/** The ref an item's changes are measured against: recorded for a worktree, the repository's default for the project's folder. */
export async function itemBase(project: Project, item: WorkItem): Promise<string | undefined> {
  return item.checkout.kind === 'worktree' ? item.checkout.baseRef : (await defaultBase(project.path))?.ref;
}

/** The branch an item's commits are on: what its worktree has checked out, or its recorded branch in the project's folder. */
export const itemHead = (item: WorkItem) => (item.checkout.kind === 'main' && item.checkout.branch ? `refs/heads/${item.checkout.branch}` : 'HEAD');

/** Work in the project's folder that never got a branch of its own. What the folder has checked out now is not this work's change. */
export const hasNoBranch = (item: WorkItem) => item.checkout.kind === 'main' && !item.checkout.branch;

/**
 * What the change is now, against the merge-base with its base. In the work's own checkout (its worktree, or
 * the project's folder while the work's branch is checked out) that is the working tree: committed and not,
 * untracked files too. Otherwise the folder holds other work, so it is the committed range, read at the
 * work's branch. `current` is where a file's new side is read: 'worktree', or that commit.
 */
export interface WorkFiles {
  root: string;
  mb: string;
  current: 'worktree' | string;
  files: RangeFile[];
}
export async function workFiles(project: Project, item: WorkItem): Promise<WorkFiles | null> {
  if (hasNoBranch(item)) return null;
  const [root, base] = await Promise.all([itemRoot(project, item), itemBase(project, item)]);
  const head = itemHead(item);
  const mb = root && base ? await mergeBase(root, base, head) : null;
  if (!root || !mb) return null;
  const status = await gitStatus(root);
  if (item.checkout.kind === 'main' && status.branch !== item.checkout.branch) return { root, mb, current: head, files: await changedFiles(root, mb, head) };
  const tracked = await changedFiles(root, mb);
  const untracked = status.files.filter((f) => f.status === 'untracked' && !tracked.some((t) => t.path === f.path)).map((f): RangeFile => ({ path: f.path, status: 'untracked' }));
  return { root, mb, current: 'worktree', files: [...tracked, ...untracked] };
}

/**
 * A changed file's lines: as the change has it now (RIGHT), or at the merge-base (LEFT, under its old name
 * when renamed). Refused for a file outside the change, a side the file does not have, binary or huge files.
 */
export async function changeFileLines(w: WorkFiles, path: string, side: Side): Promise<{ lines: string[] } | { error: string; status: 404 | 409 }> {
  const f = w.files.find((x) => x.path === path);
  if (!f) return { error: 'That file is not part of this change.', status: 404 };
  if (side === 'LEFT' && (f.status === 'added' || f.status === 'untracked')) return { error: 'A new file has no earlier version.', status: 404 };
  if (side === 'RIGHT' && f.status === 'deleted') return { error: 'The file was deleted.', status: 404 };
  const r = side === 'LEFT' ? await fileAt(w.root, w.mb, `./${f.from ?? f.path}`) : w.current === 'worktree' ? await worktreeFile(w.root, path) : await fileAt(w.root, w.current, `./${path}`);
  return 'error' in r ? { error: r.error, status: 409 } : r;
}
export const NO_BRANCH = 'This work has no branch of its own in the project’s folder, so there is no change of its own to show or review.';

/**
 * The item's checkout and what git says about it now. `tree`: also fingerprint the uncommitted
 * changes, which only a check's staleness needs (I5). `branch`: for work in the project's folder with no
 * branch recorded, the one its session worked on, measured instead of what the folder has checked out (K5).
 */
export async function itemCheckout(project: Project, item: WorkItem, opts: { tree?: boolean; branch?: string } = {}): Promise<{ root: string | null; git: WorkGitSummary }> {
  const [root, baseRef] = await Promise.all([itemRoot(project, item), itemBase(project, item)]);
  const status = root ? await gitStatus(root) : null;
  if (!root || !status?.isRepo) return { root: null, git: { exists: false, baseRef, uncommitted: [] } };
  const [facts, tree] = await Promise.all([
    branchFacts(root, baseRef, item.checkout.kind === 'main' ? (item.checkout.branch ?? opts.branch) : undefined, status),
    opts.tree ? treeFingerprint(root, status.files) : undefined,
  ]);
  const git: WorkGitSummary = {
    exists: true,
    branch: facts!.branch,
    head: facts!.head,
    baseRef,
    ahead: facts!.ahead,
    behind: facts!.behind,
    uncommitted: facts!.uncommitted.map((f) => ({ path: f.path, status: f.status })),
    ...(facts!.checkedOutInstead ? { checkedOutInstead: facts!.checkedOutInstead } : tree ? { tree } : {}),
  };
  return { root, git };
}

/** The item's checkout, which must still exist. */
export async function requireCheckout(project: Project, item: WorkItem, opts: { tree?: boolean } = {}): Promise<{ root: string; git: WorkGitSummary }> {
  if (hasNoBranch(item)) throw conflict(NO_BRANCH);
  const c = await itemCheckout(project, item, opts);
  if (!c.root || !c.git.exists) throw conflict('This work’s checkout no longer exists.');
  return { root: c.root, git: c.git };
}

/** Why a checkout has nothing Review can take, or null when it has changes against its base. */
export function notReviewable(facts: BranchFacts | null, baseRef: string | undefined): string | null {
  const base = baseRef ? baseBranchOf(baseRef) : 'the base branch';
  if (!facts) return 'This session’s folder is not a git repository.';
  if (!baseRef) return 'There is no base branch to review against: this repository has no origin/HEAD and no branch checked out.';
  if (facts.branch === 'HEAD') return 'This session’s checkout has no branch (detached HEAD). Review needs a branch: ask Claude to create one.';
  if (facts.onBase) return `This session works on ${base} itself. Review needs a branch: ask Claude to create one, or start work in a worktree.`;
  if (!facts.ahead && facts.uncommitted.length === 0) return `Nothing to review yet: no changes against ${base}.`;
  return null;
}

/** Sessions Start Review refuses (K4): they have no code of their own to review. */
export const NOT_REVIEWED: Partial<Record<SessionKind, string>> = {
  refine: 'This session refines a ticket; there is no code of its own to review.',
  improve: 'This session works on the production system, not on code to review.',
};

/** A check of someone else's pull request has no work of the person's to review (R4, R8). */
export const OTHERS_PR = 'This session checks someone else’s pull request; there is no work of yours to review.';

/** Why Start Review refuses a session of this kind, or null. */
export const reviewRefusal = (info: SessionKindInfo): string | null => NOT_REVIEWED[info.kind] ?? (info.kind === 'check' && info.about?.pr !== undefined && !info.about.workItemId ? OTHERS_PR : null);

/**
 * The branch Start Review reviews for a session (K5). A worktree is the session's own, so it is what
 * the worktree has checked out (undefined). The project's folder may have another branch checked out
 * now: the work item's recorded branch, else the branch the session's transcript last recorded, else
 * (no record of either) what the folder has checked out.
 */
export async function reviewBranch(project: Project, manager: SessionManager, checkout: Pick<CheckoutInfo, 'kind'>, item: WorkItem | undefined, sessionId: string): Promise<string | undefined> {
  if (checkout.kind !== 'main') return undefined;
  if (item?.checkout.kind === 'main' && item.checkout.branch) return item.checkout.branch;
  return manager.branchOf(project, sessionId);
}

/**
 * What Start Review needs to know about a session's checkout: the base it is measured against (its
 * work item's, else the repository's default), git's facts about `branch` (default: what is checked
 * out), and why there is nothing to review, if so. A branch that is not checked out is measured
 * without the folder's uncommitted files, which are not its own (branchFacts lists none then).
 */
export async function reviewFacts(project: Project, checkoutPath: string, item: WorkItem | undefined, status?: Awaited<ReturnType<typeof gitStatus>>, branch?: string) {
  const baseRef = item ? await itemBase(project, item) : (await defaultBase(project.path))?.ref;
  // Never measure another branch in its place (K-D5). A name from a transcript is data: one git
  // would not be safely given (refExists refuses it) is reported, not an error.
  const exists = branch ? await refExists(checkoutPath, `refs/heads/${branch}`).catch(() => null) : true;
  if (exists === null) return { baseRef, branch, facts: null, blocked: `The branch this session worked on, ${branch}, has a name Vactory does not pass to git.` };
  if (!exists) return { baseRef, branch, facts: null, blocked: `The branch this session worked on, ${branch}, no longer exists here.` };
  const facts = await branchFacts(checkoutPath, baseRef, branch, status);
  return { baseRef, branch: facts?.branch ?? branch, facts, blocked: notReviewable(facts, baseRef) };
}

/**
 * What an investigation needs to know about the work an observation came from, from the ticket to
 * Review (M5): the ticket (the intent) and the sessions that refined it; what the work session was
 * asked and what it said it did, and the skills it used; the diff stat; each check with its open fixes;
 * the findings in Review; the pull request.
 */
export async function workItemContext(p: Project, item: WorkItem, manager: SessionManager, tickets: TicketStore): Promise<string> {
  const lines: string[] = [`Work: ${item.title || '(untitled)'}`];
  if (item.ticket) {
    lines.push(`Ticket (the intent): ${item.ticket.identifier}${item.ticket.title ? ` ${item.ticket.title}` : ''}${item.ticket.url ? ` ${item.ticket.url}` : ''}`);
    const refines = (await tickets.sessions(p.id)).filter((l) => l.ticketId === item.ticket!.id);
    const listed = await Promise.all(refines.map(async (l) => `- ${l.skill ? `/${l.skill}` : 'refine'}: session ${l.sessionId}${await manager.transcriptOf(p, l.sessionId).then((t) => (t ? `, transcript ${t}` : ''), () => '')}`));
    lines.push(listed.length ? `Sessions that refined the ticket:\n${listed.join('\n')}` : 'No session refined the ticket in Vactory.');
  }
  const [root, baseRef] = await Promise.all([itemRoot(p, item), itemBase(p, item)]);
  const head = itemHead(item);
  const mb = root && baseRef ? await mergeBase(root, baseRef, head).catch(() => null) : null;
  if (root && mb) lines.push(`Changes against ${baseRef}:\n${clip(await diffStat(root, mb, head), 2000)}`);
  // The work as it was done before the pull request, not a later PR session.
  const workSession = workSessionOf(item, ['work', 'follow-up']);
  if (workSession) {
    try {
      const st = (await manager.load(p, workSession.sessionId)).state;
      const asked = st.items.find((i) => i.kind === 'user');
      const said = [...st.items].reverse().find((i) => i.kind === 'text');
      lines.push(`Work session ${workSession.sessionId} (claude --resume ${workSession.sessionId}):`);
      if (asked?.kind === 'user') lines.push(`What Claude was asked: ${clip(asked.text, 1500)}`);
      if (said?.kind === 'text') lines.push(`What Claude reported at the end: ${clip(said.text, 1500)}`);
      const skills = skillsUsedIn(st);
      lines.push(`Skills that session used (observed): ${skills.length ? skills.map((x) => `/${x}`).join(', ') : 'none observed'}`);
    } catch {
      lines.push(`Work session ${workSession.sessionId}: could not be read`);
    }
  }
  const outcomes = item.checks.length ? await checkOutcomes(p, item, manager, undefined) : [];
  lines.push(item.checks.length ? `Checks run in Review (fixes counted by Vactory from each report's fix list):\n${item.checks.map((c, n) => `- /${c.skill}: ${outcomeText(outcomes[n])}, session ${c.sessionId}`).join('\n')}` : 'No checks were run in Review.');
  if (item.findings.length) {
    const from = (f: Finding) => (f.source === 'human-review' ? 'my review note' : `from /${item.checks.find((c) => c.id === f.checkId)?.skill ?? 'a check'}`);
    lines.push(`Findings in Review:\n${item.findings.map((f) => `- [${f.status}] ${clip(f.text.trim(), 600)} (${from(f)}${f.file ? `, ${f.file}` : ''})`).join('\n')}`);
  }
  if (item.pr?.url) lines.push(`Pull request: ${item.pr.url}`);
  return clip(lines.join('\n'), 8000);
}
