/** Drafts between this browser and the server: nothing typed is lost, and nothing removed comes back (T10). */
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewTicketDraft } from '../shared/newTicketDraft';
import { draftSync } from '../src/lib/draftSync';

const draft = (title: string): NewTicketDraft => ({ id: 'id-1', projectId: 'p', prompt: '', title, description: '', team: '', project: '', assignToMe: true });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** A browser's storage, shared by its windows. */
function browser(initial: Record<string, unknown> = {}) {
  let text = JSON.stringify(initial);
  return { getItem: () => text, setItem: (_: string, v: string) => void (text = v), changes: () => JSON.parse(text) };
}

describe('drafts in the browser and on the server', () => {
  let kept: Record<string, NewTicketDraft>;
  let down: boolean;
  let delay: { read: number; write: number };
  const titles = (d: Record<string, NewTicketDraft>) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.title]));
  const server = {
    async read() {
      if (down) throw new Error('down');
      const seen = { ...kept }; // as it was when asked
      await tick(delay.read);
      return seen;
    },
    async write(key: string, d: NewTicketDraft | null) {
      if (down) throw new Error('down');
      await tick(delay.write);
      if (d) kept = { ...kept, [key]: d };
      else delete kept[key];
    },
  };
  const none = () => ({});
  beforeEach(() => {
    [kept, down, delay] = [{}, false, { read: 0, write: 0 }];
  });

  it('moves drafts from before the server kept them, and then keeps nothing here', async () => {
    const b = browser({ 'p/new': draft('Old one') });
    const s = draftSync(b, server, 0);
    expect(titles(await s.load(none))).toEqual({ 'p/new': 'Old one' });
    await s.send();
    expect(titles(kept)).toEqual({ 'p/new': 'Old one' });
    expect(b.changes()).toEqual({});
  });

  it('keeps what was typed while the server is away, over a reload too, and sends it when it is back', async () => {
    kept = { 'p/new': draft('Kept'), 'p/other': draft('Other') };
    const b = browser();
    down = true;
    const before = draftSync(b, server, 0);
    before.change('p/new', draft('Typed meanwhile'));
    before.change('p/other', null);
    await tick(5);
    const s = draftSync(b, server, 0); // the page, loaded again
    expect(titles(await s.load(() => ({ 'p/new': draft('Kept'), 'p/other': draft('Other') })))).toEqual({ 'p/new': 'Typed meanwhile' });
    down = false;
    expect(titles(await s.load(none))).toEqual({ 'p/new': 'Typed meanwhile' });
    await s.send();
    expect(titles(kept)).toEqual({ 'p/new': 'Typed meanwhile' });
    expect(b.changes()).toEqual({});
  });

  it('sends what was typed while the text before it was on its way', async () => {
    const b = browser();
    const s = draftSync(b, server, 0);
    delay.write = 20;
    s.change('p/new', draft('One'));
    await tick(8);
    s.change('p/new', draft('One two'));
    expect(titles(await s.load(none))).toEqual({ 'p/new': 'One two' });
    await tick(60);
    expect(titles(kept)).toEqual({ 'p/new': 'One two' });
    expect(b.changes()).toEqual({});
  });

  it('never shows an answer from before a change that the server has confirmed since', async () => {
    const s = draftSync(browser(), server, 0);
    kept = { 'p/gone': draft('Gone') };
    delay.read = 30;
    const reading = s.load(none); // asked before the change, answered after it was confirmed
    s.change('p/new', draft('Typed'));
    s.change('p/gone', null);
    expect(titles(await reading)).toEqual({ 'p/new': 'Typed' });
  });

  it('gives a read that was under way what a session added meanwhile', async () => {
    const s = draftSync(browser(), server, 0);
    delay.read = 20;
    const first = s.load(none);
    await tick(5);
    kept = { 'p/session': draft('From a session') };
    const second = s.load(none); // the server said that drafts changed
    expect(titles(await first)).toEqual({ 'p/session': 'From a session' });
    expect(await second).toEqual(await first);
  });

  it('does not bring back a draft that another window of this browser discarded', async () => {
    const b = browser();
    const [one, two] = [draftSync(b, server, 15), draftSync(b, server, 0)];
    one.change('p/new', draft('Typed here'));
    two.change('p/new', null);
    await tick(40);
    expect(kept).toEqual({});
    expect(b.changes()).toEqual({});
  });
});
