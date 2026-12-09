/**
 * Comments being written or sent on a ticket's page (src/lib/commentDrafts.ts): nothing written is lost
 * until Linear has it (I3), and however often one is sent, it goes by the same id (I2).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TicketDetail } from '../shared/tickets';

vi.mock('../src/lib/store', () => ({ upsertTicket: vi.fn() }));

type Drafts = typeof import('../src/lib/commentDrafts');
let d: Drafts;
const saved = new Map<string, string>();
/** What the server is asked, and how it answers next. */
const sent: { url: string; body: any }[] = [];
let answer: () => Promise<Response>;
const ticket = (ids: string[]) => ({ id: 't1', comments: ids.map((id) => ({ id })) }) as unknown as TicketDetail;
const ok = (ids: string[]) => () => Promise.resolve(new Response(JSON.stringify(ticket(ids)), { status: 200 }));
const all = () => JSON.parse(saved.get('factory.commentDrafts') ?? '{}');

beforeAll(async () => {
  const g = globalThis as any;
  g.document = { querySelector: () => null };
  g.window = { addEventListener: () => {} };
  g.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) };
  g.fetch = (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return answer();
  };
  d = await import('../src/lib/commentDrafts');
});

beforeEach(() => {
  for (const id of Object.keys(all())) d.dropDraft(id);
  sent.length = 0;
});

const draft = (fields: Partial<import('../src/lib/commentDrafts').CommentDraft> = {}) => ({ id: crypto.randomUUID(), ticketId: 't1', text: 'Same rule for refunds?', state: 'writing' as const, ...fields });

describe('sending', () => {
  it('keeps a comment that was not sent, with why, and sends it again by the same id', async () => {
    const c = draft();
    d.putDraft(c);
    answer = () => Promise.resolve(new Response(JSON.stringify({ error: 'Vactory could not reach Linear.' }), { status: 502 }));
    expect(await d.sendDraft(c)).toBeNull();
    expect(all()[c.id]).toMatchObject({ text: c.text, state: 'failed', error: 'Vactory could not reach Linear.', sentAt: expect.any(String) });

    answer = ok([c.id]);
    expect(await d.sendDraft(all()[c.id])).toMatchObject({ id: 't1' });
    expect(sent.map((s) => s.body.id)).toEqual([c.id, c.id]);
    expect(all()[c.id]).toBeUndefined();
  });

  it('sends a reply to its thread, and the same draft only once at a time', async () => {
    const c = draft({ parentId: 'root-a' });
    d.putDraft(c);
    let release!: () => void;
    answer = () => new Promise((r) => (release = () => r(new Response(JSON.stringify(ticket([c.id])), { status: 200 }))));
    const first = d.sendDraft(c);
    expect(d.isSending(all()[c.id])).toBe(true);
    expect(await d.sendDraft(c)).toBeNull();
    release();
    await first;
    expect(sent).toEqual([{ url: '/api/tickets/t1/comments', body: { id: c.id, body: c.text, parentId: 'root-a' } }]);
  });

  it('finds a comment that was sending when the page closed as not sent, never as on its way', () => {
    const c = draft({ state: 'sending', sentAt: new Date().toISOString() });
    d.putDraft(c);
    expect(d.isSending(all()[c.id])).toBe(false);
  });
});

describe('editing one that was not sent', () => {
  it('puts it back in its box by its own id; text in the box, never sent, goes after it', () => {
    const failed = draft({ state: 'failed', text: 'First thought.' });
    const typed = draft({ text: 'Second thought.' });
    const elsewhere = draft({ parentId: 'root-a', text: 'A reply.' });
    d.putDraft(failed);
    d.putDraft(typed);
    d.putDraft(elsewhere);
    d.editDraft(failed);
    expect(d.writing('t1', undefined)).toMatchObject({ id: failed.id, text: 'First thought.\n\nSecond thought.', state: 'writing' });
    expect(all()[typed.id]).toBeUndefined();
    expect(all()[elsewhere.id]).toMatchObject({ text: 'A reply.' });
  });
});

describe('once Linear has them', () => {
  it('drops the drafts Linear has, and gives a box whose id it has a new one, keeping the text', () => {
    const arrived = draft({ state: 'failed' });
    const reopened = draft({ text: 'Edited after all.' });
    const waiting = draft({ state: 'failed', text: 'Not there.' });
    for (const x of [arrived, reopened, waiting]) d.putDraft(x);
    d.settleDrafts(ticket([arrived.id, reopened.id]));
    const left = Object.values(all()) as { id: string; text: string }[];
    expect(left.map((x) => x.text).sort()).toEqual(['Edited after all.', 'Not there.']);
    expect(left.find((x) => x.text === 'Edited after all.')!.id).not.toBe(reopened.id);
  });
});
