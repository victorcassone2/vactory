/**
 * Reads of the pull requests of work items. Every read of one goes through here, so that whichever
 * screen or action asks GitHub, what it says about the pull request's state is observed (M6).
 */
import type { OpenPr, OpenPrList, PrActivity, PrRead, WorkItem } from '../shared/work';
import { badRequest, conflict, notFound } from './errors';
import { git } from './git';
import type { GitHub, PrFacts } from './github';
import { branchVsOrigin, normalizeOpenPr, PrActivityCache } from './prActivity';
import { itemRoot } from './review';
import type { Project } from './store';
import { movePhase, type WorkStore } from './work';

export type PullRequests = ReturnType<typeof pullRequests>;

/** How many open pull requests Open PRs lists; GitHub's own list has the rest. */
const OPEN_PRS = 100;

export function pullRequests(work: WorkStore, github: GitHub) {
  const prs = new PrActivityCache(github);

  /**
   * What GitHub says about the pull request's state, observed (M6, I4): merged makes the work done, by
   * GitHub; closed without merging puts work in PRs back in Review, where a new pull request can be
   * made or the work closed (B-D7). Nothing else moves it, and the ticket is not touched (B1). Every read of the pull request goes through here. A read
   * that changes nothing is not a change to the work.
   */
  async function observePr(projectId: string, item: WorkItem, facts: Pick<PrFacts, 'state' | 'isDraft'> & { mergeCommit?: string }): Promise<WorkItem> {
    const moves = (i: WorkItem) => (facts.state === 'merged' ? i.phase !== 'done' : facts.state === 'closed' && i.phase === 'pr');
    // The merge commit, once GitHub names it: Monitor tells from it whether a fix has shipped (S8).
    const mergeCommit = facts.state === 'merged' && facts.mergeCommit ? { mergeCommit: facts.mergeCommit } : {};
    const changed = moves(item) || item.pr?.state !== facts.state || item.pr?.draft !== facts.isDraft || (!!mergeCommit.mergeCommit && item.pr?.mergeCommit !== mergeCommit.mergeCommit);
    return work.update(
      projectId,
      item.id,
      (i) => {
        i.pr = { ...i.pr!, state: facts.state, draft: facts.isDraft, ...mergeCommit, readAt: new Date().toISOString() };
        if (moves(i)) movePhase(i, facts.state === 'merged' ? 'done' : 'review', 'github', facts.state === 'merged' ? 'Pull request merged' : `Pull request${i.pr.number ? ` #${i.pr.number}` : ''} closed without merging`);
      },
      { touch: changed },
    );
  }

  /**
   * The pull request's comments, reviews and threads as GitHub returned them (M1), at most a minute
   * old unless `refresh`, and the commits origin does not have yet. A read that asked GitHub also
   * observes the pull request's state (M6).
   */
  async function activityOf(p: Project, item: WorkItem, refresh = false): Promise<{ activity: PrActivity; item: WorkItem }> {
    if (!item.pr?.url) throw conflict('This work has no pull request yet.');
    const url = item.pr.url;
    const root = await itemRoot(p, item);
    const read = (again: boolean) =>
      prs.read(url, root ?? p.path, again).catch((err: Error) => {
        throw conflict(`GitHub did not answer about this pull request: ${err.message}`);
      });
    const counted = root ? await branchVsOrigin(root, item.pr.branch, item.pr.base).catch(() => null) : null;
    let r = await read(refresh);
    // A read says whether the head GitHub had then can merge. Once origin's branch has moved on from it (a push from
    // here: Push, a session or a terminal), that answer is about a commit the pull request no longer ends at.
    const head = r.read.merge.head;
    if (!r.fresh && root && counted && /^[0-9a-f]{40}$/.test(head) && head !== counted.originHead && (await git(root, ['merge-base', '--is-ancestor', head, counted.originHead])).ok) r = await read(true);
    return { activity: { ...r.read, unpushed: counted?.ahead ?? null, baseMerged: counted?.baseMerged ?? null }, item: r.fresh ? await observePr(p.id, item, r.read.pr) : item };
  }

  /** The comments the person chose, in GitHub's order, from the last read (M4): an id that read did not return is refused. */
  async function chosenComments(p: Project, item: WorkItem, ids: string[]) {
    const read = await activityOf(p, item);
    const unknown = ids.filter((x) => !read.activity.comments.some((c) => c.id === x));
    if (unknown.length) throw badRequest(`GitHub did not return ${unknown.length === 1 ? 'this comment' : 'these comments'} at the last read: ${unknown.join(', ')}. Refresh and choose again.`);
    return { ...read, comments: read.activity.comments.filter((c) => ids.includes(c.id)) };
  }

  /** Each listed pull request's URL, by project and number: opening one then asks GitHub only about it. */
  const urls = new Map<string, string>();
  const key = (p: Project, number: number) => `${p.id}#${number}`;

  /**
   * The open pull requests of the project's repository, whoever opened them, as gh lists them in the
   * project's folder (Observed, never stored). Listing moves no work (M6 is about reads of one pull request).
   */
  async function openPrs(p: Project): Promise<OpenPrList> {
    const [r, you] = await Promise.all([github.openPrs(p.path, OPEN_PRS), github.login(p.path)]);
    if (!r.ok) throw conflict(r.error);
    const prs = r.prs.map((x) => normalizeOpenPr(x, you)).filter((x): x is OpenPr => !!x);
    for (const x of prs) urls.set(key(p, x.number), x.url);
    return { prs, more: r.more, readAt: new Date().toISOString() };
  }

  /**
   * A pull request of the project's repository read for itself (Open PRs), at most a minute old unless
   * `refresh`. When it is a piece of work's, a read that asked GitHub observes its state for that work (M6).
   */
  async function openPrRead(p: Project, number: number, refresh = false): Promise<PrRead> {
    const url = urls.get(key(p, number)) ?? (await github.urlOf(p.path, number));
    if (!url) throw notFound(`GitHub has no pull request #${number} in this project's repository, or gh cannot reach it.`);
    urls.set(key(p, number), url);
    const r = await prs.read(url, p.path, refresh).catch((err: Error) => {
      throw conflict(`GitHub did not answer about this pull request: ${err.message}`);
    });
    const item = r.fresh ? (await work.list(p.id)).find((i) => i.pr?.url === url) : undefined;
    if (item) await observePr(p.id, item, r.read.pr);
    return r.read;
  }

  return { observePr, activityOf, chosenComments, openPrs, openPrRead };
}
