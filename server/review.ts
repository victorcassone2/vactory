/**
 * What git says about a work item's checkout: where its code is, what it is measured against, and
 * whether there is anything to review. All observed; nothing here changes the repository.
 */
import { workSessionOf, type WorkGitSummary, type WorkItem } from '../shared/work';
import { conflict } from './errors';
import { baseBranchOf, branchFacts, checkoutListed, defaultBase, diffStat, gitStatus, mergeBase, treeFingerprint, type BranchFacts } from './git';
import { clip } from './reviewPrompts';
import type { SessionManager } from './sessions';
import type { Project } from './store';
import { skillsUsedIn } from './system/detail';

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

/**
 * The item's checkout and what git says about it now. `tree`: also fingerprint the uncommitted
 * changes, which only a check's staleness needs (I5).
 */
export async function itemCheckout(project: Project, item: WorkItem, opts: { tree?: boolean } = {}): Promise<{ root: string | null; git: WorkGitSummary }> {
  const [root, baseRef] = await Promise.all([itemRoot(project, item), itemBase(project, item)]);
  const status = root ? await gitStatus(root) : null;
  if (!root || !status?.isRepo) return { root: null, git: { exists: false, baseRef, uncommitted: [] } };
  const [facts, tree] = await Promise.all([
    branchFacts(root, baseRef, item.checkout.kind === 'main' ? item.checkout.branch : undefined, status),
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

/**
 * What Start Review needs to know about a session's checkout: the base it is measured against (its
 * work item's, else the repository's default), git's facts, and why there is nothing to review, if so.
 */
export async function reviewFacts(project: Project, checkoutPath: string, item: WorkItem | undefined, status?: Awaited<ReturnType<typeof gitStatus>>) {
  const baseRef = item ? await itemBase(project, item) : (await defaultBase(project.path))?.ref;
  const facts = await branchFacts(checkoutPath, baseRef, undefined, status);
  return { baseRef, facts, blocked: notReviewable(facts, baseRef) };
}

/**
 * What an investigation needs to know about the work a finding came from: the ticket (the intent),
 * what Claude was asked and what it said it did, the diff stat, and the skills the work session used.
 */
export async function workItemContext(p: Project, item: WorkItem, manager: SessionManager): Promise<string> {
  const lines: string[] = [`Work: ${item.title || '(untitled)'}`];
  if (item.ticket) lines.push(`Ticket (the intent): ${item.ticket.identifier}${item.ticket.title ? ` ${item.ticket.title}` : ''}${item.ticket.url ? ` ${item.ticket.url}` : ''}`);
  const [root, baseRef] = await Promise.all([itemRoot(p, item), itemBase(p, item)]);
  const head = itemHead(item);
  const mb = root && baseRef ? await mergeBase(root, baseRef, head).catch(() => null) : null;
  if (root && mb) lines.push(`Changes against ${baseRef}:\n${clip(await diffStat(root, mb, head), 2000)}`);
  const workSession = workSessionOf(item);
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
  const checks = item.checks.map((c) => `/${c.skill}${c.verdict ? ` (${c.verdict.result === 'passed' ? 'passed' : 'found issues'}, my verdict)` : ''}`);
  if (checks.length) lines.push(`Checks run in Review: ${checks.join(', ')}`);
  return clip(lines.join('\n'), 5000);
}
