/**
 * What older versions wrote in FACTORY_HOME is rewritten once, at start, before any store reads it.
 * PRs was called Monitor, and until 2026-12-10 its stored names were too; Monitor is a different screen now.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { ImproveStore } from '../server/improve';
import { migrate } from '../server/migrate';
import { ReviewStore } from '../server/prReviews';
import { sessionKinds } from '../server/sessionKinds';
import { Store } from '../server/store';
import { TicketStore } from '../server/tickets';
import { WorkStore } from '../server/work';
import { FAKE_CLAUDE, tempDir } from './helpers';

const P = 'proj1';
const at = '2026-12-01T10:00:00.000Z';
const json = (home: string, ...path: string[]) => JSON.parse(readFileSync(join(home, ...path), 'utf8'));

function writeOld(home: string, ids: { work: string; pr: string; learn: string }) {
  const used = [{ commentId: 'c1', sessionId: ids.pr, purpose: 'address', at }];
  const item = {
    id: 'w1',
    projectId: P,
    title: 't',
    phase: 'pr',
    checkout: { kind: 'main' },
    createdAt: at,
    updatedAt: at,
    history: [],
    sessions: [
      { sessionId: ids.work, role: 'work', createdAt: at },
      { sessionId: ids.pr, role: 'monitor', createdAt: at },
      { sessionId: ids.learn, role: 'improve', createdAt: at },
    ],
    checks: [],
    findings: [],
    pr: { number: 7, url: 'https://github.com/o/r/pull/7', branch: 'b', base: 'main', state: 'open' },
    monitor: { seenAt: at, used },
  };
  mkdirSync(join(home, 'work'), { recursive: true });
  writeFileSync(join(home, 'work', `${P}.json`), JSON.stringify({ version: 1, items: [item] }));
  mkdirSync(join(home, 'improve'), { recursive: true });
  const learn = { sessionId: ids.learn, purpose: 'investigate-observation', artifactIds: [], workItemId: 'w1', startedIn: 'monitor', createdAt: at };
  writeFileSync(join(home, 'improve', `${P}.json`), JSON.stringify({ version: 1, observations: [], experiments: [], sessions: [learn] }));
  writeFileSync(join(home, 'preferences.json'), JSON.stringify({ model: 'opus', reviewSkills: ['run-specs'], monitorHiddenAuthors: { [P]: ['coderabbitai'] } }));
  return used;
}

describe('migrations', () => {
  it('rewrites the names PRs had as Monitor: the comments record, the PR role, where an investigation started, the hidden authors', async () => {
    const home = tempDir();
    const ids = { work: randomUUID(), pr: randomUUID(), learn: randomUUID() };
    const used = writeOld(home, ids);

    await migrate(home);

    for (const f of [['work', `${P}.json`], ['improve', `${P}.json`], ['preferences.json']]) expect(readFileSync(join(home, ...f), 'utf8')).not.toContain('monitor');
    expect(json(home, 'work', `${P}.json`).items[0]).toMatchObject({ prComments: { seenAt: at, used }, sessions: [{ role: 'work' }, { role: 'pr' }, { role: 'improve' }] });
    expect(json(home, 'preferences.json')).toEqual({ model: 'opus', reviewSkills: ['run-specs'], prHiddenAuthors: { [P]: ['coderabbitai'] } });
    expect(json(home, 'migrations.json')).toEqual({ done: ['2026-12-10-prs-names'] });

    // The stores read the new names as they are, and Work › Sessions lists both sessions under PRs.
    const store = new Store(home);
    await store.load();
    expect(store.getPreferences().prHiddenAuthors).toEqual({ [P]: ['coderabbitai'] });
    const tickets = new TicketStore(home);
    const work = new WorkStore(home, tickets);
    const improve = new ImproveStore(home);
    const kinds = await sessionKinds(P, { tickets, work, improve, reviews: new ReviewStore(home) });
    expect(kinds.get(ids.pr)).toMatchObject({ kind: 'work', startedIn: 'prs', about: { pr: 7 } });
    expect(kinds.get(ids.learn)).toMatchObject({ kind: 'improve', startedIn: 'prs' });
  });

  it('Vactory runs them when it starts, before its stores read anything', async () => {
    const home = tempDir();
    const ids = { work: randomUUID(), pr: randomUUID(), learn: randomUUID() };
    const used = writeOld(home, ids);
    const factory = await createFactory({ port: 0, home, eventsDir: join(home, 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE) });
    try {
      expect(factory.store.getPreferences()).toEqual({ model: 'opus', reviewSkills: ['run-specs'], prHiddenAuthors: { [P]: ['coderabbitai'] } });
      expect(await factory.work.get(P, 'w1')).toMatchObject({ prComments: { seenAt: at, used }, sessions: [{ role: 'work' }, { role: 'pr' }, { role: 'improve' }] });
    } finally {
      await factory.close();
    }
  });

  it('runs once: a name written after it is left alone at the next start', async () => {
    const home = tempDir();
    await migrate(home);
    expect(json(home, 'migrations.json')).toEqual({ done: ['2026-12-10-prs-names'] });
    writeOld(home, { work: randomUUID(), pr: randomUUID(), learn: randomUUID() });
    const before = readFileSync(join(home, 'improve', `${P}.json`), 'utf8');
    await migrate(home);
    expect(readFileSync(join(home, 'improve', `${P}.json`), 'utf8')).toBe(before);
  });

  it('leaves files it does not understand as they are, and refuses to guess when its own record is unreadable', async () => {
    const home = tempDir();
    mkdirSync(join(home, 'work'), { recursive: true });
    writeFileSync(join(home, 'work', 'broken.json'), '{ not json');
    await migrate(home);
    expect(readFileSync(join(home, 'work', 'broken.json'), 'utf8')).toBe('{ not json');

    const other = tempDir();
    writeFileSync(join(other, 'migrations.json'), '{ not json');
    await expect(migrate(other)).rejects.toThrow(/could not be read/);
  });
});
