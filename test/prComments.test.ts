/**
 * What a pull request's page lists: every entry with something to read. GitHub adds an empty review for each
 * reply on a line, and bots leave comments that are only a hidden marker; those are left out, so they are
 * neither shown nor counted as new. A decision is kept even without text: the merge checks read it.
 */
import { describe, expect, it } from 'vitest';
import { normalizeActivity } from '../server/prActivity';
import { changesRequestedBy, isBotSummary, newestFirst, reviewStatus } from '../shared/work';

const at = (m: number) => new Date(Date.UTC(2026, 0, 2, 10, m)).toISOString();
const who = (login: string, bot = false) => ({ login, __typename: bot ? 'Bot' : 'User' });
const comment = (id: string, author: ReturnType<typeof who>, body: string, m: number) => ({ id, author, body, createdAt: at(m), url: `https://x/${id}` });
const review = (id: string, author: ReturnType<typeof who>, state: string, body: string, m: number) => ({ id, author, state, body, submittedAt: at(m), url: `https://x/${id}` });

const read = normalizeActivity(
  {
    pullRequest: {
      number: 1,
      url: 'https://x/pull/1',
      state: 'OPEN',
      comments: { nodes: [comment('marker', who('github-actions', true), '<!-- slack-notification-ts: 1 -->', 1), comment('walkthrough', who('coderabbitai', true), '## Walkthrough\n\nIt changes things.', 2), comment('human', who('alice'), 'Why this way?', 3)] },
      reviews: {
        nodes: [
          review('summary', who('coderabbitai', true), 'COMMENTED', '**Actionable comments posted: 1**', 4),
          review('reply-wrapper', who('me'), 'COMMENTED', '', 5),
          review('bot-reply-wrapper', who('coderabbitai', true), 'COMMENTED', ' \n<!-- x -->', 6),
          review('changes', who('bob'), 'CHANGES_REQUESTED', '', 7),
          review('dismissed', who('bob'), 'DISMISSED', '', 8),
          review('approval', who('carol'), 'APPROVED', '', 9),
          review('blocking-bot', who('guard', true), 'CHANGES_REQUESTED', 'Missing tests.', 10),
        ],
      },
      reviewThreads: { nodes: [{ id: 'thread', isResolved: false, isOutdated: false, path: 'a.rb', line: 1, comments: { nodes: [comment('t1', who('coderabbitai', true), '', 11), comment('t2', who('me'), 'Not changing this.', 12)] } }] },
    },
  },
  'me',
  at(30),
);
const ids = read.comments.map((c) => c.id);

describe('a pull request’s entries', () => {
  it('leave out what has nothing to read', () => expect(ids).toEqual(['walkthrough', 'human', 'summary', 'changes', 'dismissed', 'approval', 'blocking-bot', 'thread']));

  it('keep every decision, so the merge checks still see who asks for changes', () => expect(changesRequestedBy(read.comments)).toEqual(['guard']));

  it('tell what bots say about the whole pull request from the discussion', () => {
    const summaries = read.comments.filter(isBotSummary).map((c) => c.id);
    expect(summaries).toEqual(['walkthrough', 'summary']);
  });
});

describe('the order on a pull request’s page', () => {
  it('lists the discussion with the latest message first, a reply counting for its discussion; GitHub’s order stays as it was', () => {
    const c = (id: string, m: number, replies: number[] = []) => ({ id, createdAt: at(m), thread: replies.length ? { path: 'a', resolved: false, outdated: false, replies: replies.map((r) => ({ author: 'x', bot: false, you: false, url: '', body: '', createdAt: at(r) })) } : undefined });
    const list = [c('old-thread', 1, [9]), c('comment', 5), c('newer-thread', 6, [7]), c('latest', 8)];
    expect(newestFirst(list).map((x) => x.id)).toEqual(['old-thread', 'latest', 'newer-thread', 'comment']);
    expect(list.map((x) => x.id)).toEqual(['old-thread', 'comment', 'newer-thread', 'latest']);
    expect(read.comments.map((x) => x.createdAt)).toEqual([...read.comments.map((x) => x.createdAt)].sort()); // the server's list stays oldest first
  });
});

describe('where a review stands, at a glance', () => {
  const st = (reviewDecision: string | undefined, requested: string[] = [], approved: string[] = [], changes: string[] = []) => reviewStatus({ reviewDecision, reviewers: { requested, approved, changes } });
  it('says who approved, who asked for changes, or who it waits on', () => {
    expect(st('APPROVED', [], ['alice'])).toMatchObject({ label: 'Approved by alice', tone: 'green' });
    expect(st('CHANGES_REQUESTED', ['carol'], ['alice'], ['bob'])).toMatchObject({ label: 'Changes requested by bob', tone: 'red' });
    expect(st('REVIEW_REQUIRED', ['erin'])).toMatchObject({ label: 'Waiting on erin', tone: 'amber' });
    expect(st('REVIEW_REQUIRED', ['erin'], ['alice'])).toMatchObject({ label: 'Approved, still waiting on erin', tone: 'amber' });
    expect(st('REVIEW_REQUIRED')).toMatchObject({ label: 'Needs a reviewer', tone: 'amber' });
    expect(st('REVIEW_REQUIRED', [], ['alice'])).toMatchObject({ label: 'Needs another approval', tone: 'amber' });
    expect(st('REVIEW_REQUIRED', ['a', 'b', 'c', 'd'])?.label).toBe('Waiting on a, b and 2 more');
  });
  it('where no review is required: approved by someone, waiting on someone, or nothing to say', () => {
    expect(st(undefined, [], ['alice'])).toMatchObject({ label: 'Approved by alice', tone: 'green' });
    expect(st(undefined, ['bob'])).toMatchObject({ label: 'Waiting on bob', tone: 'amber' });
    expect(st(undefined)).toBeNull();
    expect(reviewStatus({ reviewDecision: 'APPROVED' })).toMatchObject({ label: 'Approved' }); // reviewers not read
  });
});
