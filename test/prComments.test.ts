/**
 * What a pull request's page lists: every entry with something to read. GitHub adds an empty review for each
 * reply on a line, and bots leave comments that are only a hidden marker; those are left out, so they are
 * neither shown nor counted as new. A decision is kept even without text: the merge checks read it.
 */
import { describe, expect, it } from 'vitest';
import { normalizeActivity } from '../server/monitor';
import { changesRequestedBy, isBotSummary } from '../shared/work';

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
