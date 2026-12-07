/** The New ticket form's rules (docs/plans/create-tickets.md): Claude's draft never loses the person's text (T5) or changes the team (T3). */
import { describe, expect, it } from 'vitest';
import { changedSinceTried, draftKey, draftName, draftsIn, fromReply, isBlank, replyRef, splitReply, suggestedTeam, swapText, withGenerated, withTeam, type NewTicketDraft } from '../shared/newTicketDraft';

const blank: NewTicketDraft = { id: 'id-1', projectId: 'p', prompt: '', title: '', description: '', team: 'ENG', project: '', assignToMe: true };
const OPS = { key: 'OPS', name: 'Operations', reason: 'servers' };

describe('Generate in the form', () => {
  it('replaces the text, and Undo brings back what was there when the draft arrived, as often as wanted (T5)', () => {
    const mine = { ...blank, title: 'Mine', description: 'Typed while Claude was drafting' };
    const drafted = withGenerated(mine, { title: 'Theirs', description: 'Body' });
    expect(drafted).toMatchObject({ title: 'Theirs', description: 'Body', byClaude: true });
    const undone = swapText(drafted);
    expect(undone).toMatchObject({ title: 'Mine', description: 'Typed while Claude was drafting' });
    expect(undone.byClaude).toBeUndefined(); // never called Claude's
    // Back and forth, with edits to either kept.
    const back = swapText({ ...undone, title: 'Mine, edited' });
    expect(back).toMatchObject({ title: 'Theirs', byClaude: true, other: { title: 'Mine, edited' } });
    // Generating again keeps the draft it replaces.
    expect(swapText(withGenerated(drafted, { title: 'Second', description: '' }))).toMatchObject({ title: 'Theirs', byClaude: true });
  });

  it('keeps everything when Claude answers in another form, and has nothing to undo in an empty form', () => {
    const mine = { ...blank, title: 'Mine' };
    expect(withGenerated(mine, { raw: 'Hm.' })).toEqual({ ...mine, raw: 'Hm.' });
    expect(withGenerated({ ...mine, raw: 'Hm.' }, { title: 'T', description: 'D' }).raw).toBeUndefined();
    const first = withGenerated(blank, { title: 'T', description: 'D' });
    expect(first.other).toBeUndefined();
    expect(swapText(first)).toEqual(first);
  });

  it('shows a suggested team and leaves the team alone; only the person switches (T3)', () => {
    const d = withGenerated({ ...blank, project: 'proj-1' }, { title: 'T', description: 'D', team: OPS });
    expect(d).toMatchObject({ team: 'ENG', project: 'proj-1', suggested: OPS });
    const switched = withTeam(d, 'OPS');
    expect(switched).toMatchObject({ team: 'OPS', project: '' }); // the project was the other team's
    expect(switched.suggested).toBeUndefined();
    expect(withTeam(d, 'DES').suggested).toEqual(OPS);
    expect(withTeam(d, 'ENG')).toBe(d);
    expect(withGenerated({ ...blank, team: 'OPS' }, { title: 'T', description: 'D', team: OPS }).suggested).toBeUndefined();
    expect(withGenerated(d, { title: 'T', description: 'D' }).suggested).toBeUndefined(); // it no longer thinks so
  });
});

describe('a draft in a session’s reply (T9)', () => {
  const block = (name: string, text: string, ticks = 3) => `${'`'.repeat(ticks)}ticket-${name}\n${text}\n${'`'.repeat(ticks)}`;
  const code = '```rb\nexport!\n```';

  it('is found between the text around it, with the code blocks in its description', () => {
    const reply = `Here it is.\n\n${block('title', ' The title \nmore')}\n\n${block('team', 'ops - the\nservers')}\n${block('body', `## Problem\n${code}\n\`\`\`\nplain\n\`\`\`\nEnd`, 4)}\n\nRun:\n${code}`;
    expect(splitReply(reply)).toEqual(['Here it is.\n', { title: 'The title', team: { key: 'OPS', reason: 'the servers' }, description: `## Problem\n${code}\n\`\`\`\nplain\n\`\`\`\nEnd` }, `\nRun:\n${code}`]);
    // Three backticks cannot say where the description ends: none of it is lost.
    expect(draftsIn(`${block('title', 'T')}\n${block('body', `A\n\`\`\`\nplain\n\`\`\`\nEnd`)}\nBye.`)).toEqual([{ title: 'T', description: 'A\n```\nplain\n```\nEnd' }]);
  });

  it('can be one of several, each with its own text', () => {
    for (const ticks of [3, 4]) {
      const reply = [1, 2].map((i) => `${block('title', `T${i}`)}\n${block('body', `B${i}\n${code}`, ticks)}`).join('\n\nAnd:\n');
      expect(draftsIn(reply)).toEqual([1, 2].map((i) => ({ title: `T${i}`, description: `B${i}\n${code}` })));
    }
  });

  it('is not an example of the format, half a draft, or a mention', () => {
    const whole = `${block('title', 'T')}\n${block('body', 'B')}`;
    const none = [`\`\`\`\`md\n${whole}\n\`\`\`\``, block('title', 'T'), block('body', 'B'), `${block('title', 'T')}\n\`\`\`\`ticket-body\nB\n${code}\nand then it was cut o`, `${block('title', ' ')}\n${block('body', 'B')}`, `${block('title', 'T')}\n${block('body', ' ')}`, 'The block is called ```ticket-title```.', 'Hello'];
    for (const reply of none) expect(splitReply(reply)).toEqual([reply]);
  });

  it('opens in the form as Claude wrote it, on the form’s own team (T3)', () => {
    const at = { id: 'id-1', projectId: 'p', sessionId: 's', messageId: 'msg_1', from: 'Session “x”' };
    const d = { title: 'T', description: 'B', team: { key: 'OPS', reason: 'servers' } };
    const { key, draft } = fromReply(at, d);
    expect(draft).toMatchObject({ title: 'T', description: 'B', byClaude: true, team: '', from: 'Session “x”', source: { kind: 'session', sessionId: 's', reply: replyRef('msg_1', d) } });
    expect(key).toBe(draftKey('p', draft.source));
    // Another reply, or another draft in the same one, is another draft; the same one is recognized.
    const keys = [fromReply({ ...at, messageId: 'msg_2' }, d), fromReply(at, { ...d, description: 'B2' }), fromReply({ ...at, id: 'id-2' }, d)].map((x) => x.key);
    expect(new Set([key, ...keys]).size).toBe(3);
    const teams = [{ key: 'ENG', name: 'Engineering' }, { key: 'OPS', name: 'Operations' }];
    expect(suggestedTeam({ ...draft, team: 'ENG' }, teams)).toEqual(teams[1]);
    expect(suggestedTeam({ ...draft, team: 'OPS' }, teams)).toBeUndefined();
    expect(suggestedTeam({ ...draft, team: 'ENG' }, [teams[0]])).toBeUndefined(); // retired, or there is none
  });
});

describe('drafts', () => {
  it('are one per thing they are about', () => {
    const s = { kind: 'session', sessionId: 's' } as const;
    const keys = [draftKey('p', { ...s, reply: 'msg_1.x' }), draftKey('p'), draftKey('q'), draftKey('p', s), draftKey('p', s, 'one message'), draftKey('p', s, 'another'), draftKey('p', { kind: 'finding', workItemId: 'w', findingId: 'f' }), draftKey('p', { kind: 'observation', observationId: 'f' }), draftKey('p', { kind: 'comments', workItemId: 'w', commentIds: ['a', 'b'] })];
    expect(new Set(keys).size).toBe(keys.length);
    expect(draftKey('p', { kind: 'comments', workItemId: 'w', commentIds: ['b', 'a'] })).toBe(keys.at(-1));
  });

  it('are kept once there is anything in them, also only as something to go back to', () => {
    expect(isBlank({ ...blank, quote: 'a message', from: 'x', team: 'OPS', title: '  ' })).toBe(true);
    for (const x of [{ prompt: 'a' }, { title: 'a' }, { description: 'a' }, { other: { title: 'a', description: '' } }, { files: ['a.png'] }]) expect(isBlank({ ...blank, ...x })).toBe(false);
  });

  it('have a name in the list, whatever is in them', () => {
    const name = (x: Partial<NewTicketDraft>) => draftName({ ...blank, ...x });
    expect(name({ title: ' The title ', prompt: 'p' })).toBe('The title');
    expect(name({ prompt: 'the export\nwrites twice', description: 'd' })).toBe('the export');
    expect(name({ description: '## Problem\nTwice.' })).toBe('Problem');
    expect(name({ quote: 'A message', from: 'Session “x”' })).toBe('A message');
    expect(name({ files: ['shot.png'] })).toBe('shot.png');
    expect(name({})).toBe('Untitled');
  });

  it('know what a ticket from an earlier try is missing (T2)', () => {
    const sent = { title: 'A', description: 'B', team: 'ENG', files: 'f1' };
    expect(changedSinceTried(undefined, sent)).toBe(false);
    expect(changedSinceTried(sent, { ...sent })).toBe(false);
    for (const x of [{ title: 'A2' }, { description: 'B2' }, { team: 'OPS' }, { files: 'f1,f2' }]) expect(changedSinceTried(sent, { ...sent, ...x })).toBe(true);
  });
});
