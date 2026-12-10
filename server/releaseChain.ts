/**
 * From a release to what shipped in it (docs/plans/monitor.md §5): the release's commit, back along the
 * first parent to the previous release of the same environment, the pull requests merged in between,
 * Vactory's work for them and its tickets. All inferred from git (S3, S4), nothing stored. It knows
 * nothing of Sentry: a later source that reports a commit can use it as is.
 */
import { releaseCommit, type MonitorEnv, type ReleaseChain, type ShippedChange } from '../shared/monitor';
import type { WorkItem } from '../shared/work';
import { git } from './git';
import { originRepo } from './prReviews';

/** How far back the previous release is looked for. */
export const MAX_RANGE = 500;
/** The most changes listed for one release. */
const MAX_SHIPPED = 200;
const SHA = /^[0-9a-f]{40}$/;

export async function hasCommit(root: string, sha: string): Promise<boolean> {
  return SHA.test(sha) && (await git(root, ['cat-file', '-e', `${sha}^{commit}`])).ok;
}

export async function isAncestor(root: string, ancestor: string, of: string): Promise<boolean> {
  if (!SHA.test(ancestor) || !SHA.test(of)) return false;
  return (await git(root, ['merge-base', '--is-ancestor', ancestor, of])).ok;
}

/** The repository `origin` names, as host/owner/repo in lower case. */
export async function originOf(root: string): Promise<string | null> {
  const r = await git(root, ['remote', 'get-url', 'origin']);
  return r.ok ? originRepo(r.stdout.trim()) : null;
}

/** A pull request's number and head branch, from its merge commit's subject ("Merge pull request #12 from o/b") or a squash ("Fix (#12)"). */
export function prOfSubject(subject: string): { pr: number; branch?: string } | null {
  const merge = /^Merge pull request #(\d{1,9}) from [^/\s]+\/(\S+)/.exec(subject);
  if (merge) return { pr: Number(merge[1]), branch: merge[2] };
  const squash = /\(#(\d{1,9})\)\s*$/.exec(subject);
  return squash ? { pr: Number(squash[1]) } : null;
}

/** A ticket key in a branch name, for one of the given teams ("eng-12-fix-x" → ENG-12). */
export function ticketInBranch(branch: string, teams: string[]): string | null {
  for (const m of branch.matchAll(/(?:^|[/_-])([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,7})(?=$|[/_-])/g)) {
    const team = m[1].toUpperCase();
    if (teams.includes(team)) return `${team}-${m[2]}`;
  }
  return null;
}

/** Whether a file a change touched is the one a stack frame names (paths in a deploy start with its root, such as /app/). */
export function sameFile(changed: string, frame: string): boolean {
  const f = frame.replace(/\\/g, '/');
  if (f === changed || f.endsWith(`/${changed}`)) return true;
  return f.includes('/') && !f.startsWith('/') && changed.endsWith(`/${f}`);
}

interface Range {
  state: ReleaseChain['state'];
  previousRelease?: string;
  changes: { sha: string; subject: string; pr?: number; branch?: string; files: string[] }[];
}

/** What git says between a release and the previous one of its environment, once found: neither changes. */
const ranges = new Map<string, Range>();

async function rangeOf(root: string, sha: string, envCommits: Set<string>): Promise<Range> {
  const key = `${root}\0${sha}`;
  const known = ranges.get(key);
  if (known) return known;
  const walk = await git(root, ['rev-list', '--first-parent', `--max-count=${MAX_RANGE + 1}`, sha]);
  const line = walk.stdout.split('\n').filter((l) => SHA.test(l));
  const at = line.slice(1).findIndex((c) => envCommits.has(c));
  if (at < 0) return { state: line.length > MAX_RANGE ? 'range-too-long' : 'no-previous-release', changes: [] };
  const previous = line[at + 1];
  const log = await git(root, ['log', '--first-parent', `--max-count=${MAX_SHIPPED}`, '--format=%H%x1f%s%x1e', `${previous}..${sha}`]);
  const changes: Range['changes'] = [];
  for (const rec of log.stdout.split('\x1e')) {
    const [c, subject] = rec.trim().split('\x1f');
    if (!c || !SHA.test(c)) continue;
    const files = (await git(root, ['diff', '--name-only', '--no-ext-diff', '--no-textconv', `${c}^1`, c])).stdout.split('\n').filter(Boolean);
    changes.push({ sha: c, subject: subject ?? '', ...(prOfSubject(subject ?? '') ?? {}), files });
  }
  const r: Range = { state: 'linked', previousRelease: previous, changes };
  ranges.set(key, r);
  return r;
}

export interface ChainInput {
  /** The checkout to read git in: the project's folder. */
  root: string;
  env: MonitorEnv;
  firstRelease?: string;
  lastRelease?: string;
  /** The release versions seen in this environment, newest first. */
  envReleases: string[];
  /** This project's work items (all of its own repository), to find Vactory's work for a pull request and its fix. */
  items: WorkItem[];
  /** Work items the person linked to the issue (S8). */
  linkedWork: string[];
  /** Linear team keys, to read a ticket key in a branch name. */
  teams: string[];
  /** Files in-app stack frames name. */
  stackFiles: string[];
  /** Fetches origin when a commit is missing (rate-limited by the caller); true when it ran. */
  fetch: () => Promise<boolean>;
}

/** The chain for one environment: observed releases in, inferred changes out (S3, S4, S8). */
export async function releaseChain(c: ChainInput): Promise<ReleaseChain> {
  const base = { env: c.env, ...(c.firstRelease ? { firstRelease: c.firstRelease } : {}), ...(c.lastRelease ? { lastRelease: c.lastRelease } : {}), shipped: [] as ShippedChange[] };
  const sha = releaseCommit(c.firstRelease);
  const envCommits = new Set(c.envReleases.map(releaseCommit).filter((x): x is string => !!x));
  const fix = await fixOf(c, envCommits);
  const done = (r: Omit<ReleaseChain, 'env' | 'shipped'> & { shipped?: ShippedChange[] }): ReleaseChain => ({ ...base, ...r, ...(fix ? { fix } : {}) });
  if (!c.firstRelease) return done({ state: 'no-release' });
  if (!sha) return done({ state: 'not-a-commit' });
  if (!(await hasCommit(c.root, sha)) && !((await c.fetch()) && (await hasCommit(c.root, sha)))) return done({ state: 'missing-commit' });
  const range = await rangeOf(c.root, sha, envCommits);
  if (range.state !== 'linked') return done({ state: range.state });
  const shipped = range.changes.map((x): ShippedChange => {
    // A project's work items are all pull requests of its own repository: the number names one.
    const item = x.pr ? c.items.find((i) => i.pr?.number === x.pr && !!i.pr?.url) : undefined;
    const fromBranch = !item?.ticket && x.branch ? ticketInBranch(x.branch, c.teams) : null;
    return {
      sha: x.sha,
      subject: x.subject.slice(0, 300),
      ...(x.pr ? { pr: x.pr } : {}),
      ...(x.branch ? { branch: x.branch } : {}),
      ...(item ? { workItemId: item.id } : {}),
      ...(item?.ticket ? { ticket: { identifier: item.ticket.identifier, from: 'work' as const } } : fromBranch ? { ticket: { identifier: fromBranch, from: 'branch' as const } } : {}),
      touchesStack: c.stackFiles.some((f) => x.files.some((changed) => sameFile(changed, f))),
    };
  });
  return done({ state: 'linked', previousRelease: c.envReleases.find((v) => releaseCommit(v) === range.previousRelease) ?? range.previousRelease, shipped });
}

/**
 * How a recorded fix did (S8): still happening when the issue's last release here contains the fix's
 * merge commit; quiet when a release here contains it and the last one does not; else not deployed.
 */
async function fixOf(c: ChainInput, envCommits: Set<string>): Promise<ReleaseChain['fix'] | undefined> {
  const item = c.items.find((i) => c.linkedWork.includes(i.id) && i.pr?.state === 'merged' && i.pr.mergeCommit);
  const merge = item?.pr?.mergeCommit;
  if (!item || !merge || !(await hasCommit(c.root, merge))) return undefined;
  const last = releaseCommit(c.lastRelease);
  if (last && (await isAncestor(c.root, merge, last))) return { workItemId: item.id, mergeCommit: merge, state: 'still-happening' };
  for (const r of envCommits) if (await isAncestor(c.root, merge, r)) return { workItemId: item.id, mergeCommit: merge, state: 'quiet' };
  return { workItemId: item.id, mergeCommit: merge, state: 'not-deployed' };
}
