import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFactory } from '../server/app';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { UsageStore } from '../server/usage';
import { dayKey, modelLabel, type UsageReport } from '../shared/usage';
import { formatTokens } from '../src/lib/format';
import { FAKE_CLAUDE, tempDir } from './helpers';

const counts = (cacheRead: number) => ({ input: 1, cacheWrite: 2, cacheRead, output: 3 });
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

describe('UsageStore', () => {
  it('adds turns to the day they ended on, by model, and reports the last 7 days with today last', async () => {
    const home = tempDir();
    const usage = new UsageStore(home);
    await usage.load();
    await usage.record({ 'claude-opus-5-5': counts(100) }, [], at(2026, 12, 10, 23));
    await usage.record({ 'claude-opus-5-5': counts(50), 'claude-sonnet-5-5': counts(10) }, [], at(2026, 12, 11, 0));
    await usage.record({ 'claude-opus-5-5': counts(5) }, [], at(2026, 12, 11, 9));
    await usage.record({ 'claude-opus-5-5': counts(7) }, [], at(2026, 12, 3)); // 8 days before the report: not in it

    const report = usage.report(at(2026, 12, 11, 18));
    expect(report.days.map((d) => d.date)).toEqual(['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
    expect(report.days[5].models).toEqual({ 'claude-opus-5-5': counts(100) });
    expect(report.days[6].models).toEqual({ 'claude-opus-5-5': { input: 2, cacheWrite: 4, cacheRead: 55, output: 6 }, 'claude-sonnet-5-5': counts(10) });
    expect(report.days[0].models).toEqual({});

    // Kept across a restart.
    const again = new UsageStore(home);
    await again.load();
    expect(again.report(at(2026, 12, 11, 18))).toEqual(report);
  });

  it('says from which day it counted, while that is within the 7 days', async () => {
    const usage = new UsageStore(tempDir());
    await usage.load();
    const today = new Date();
    expect(usage.report(today).since).toBe(dayKey(today));
    const later = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7);
    expect(usage.report(later).since).toBeUndefined();
  });

  it('keeps the latest of each plan limit, and reports only those that have not reset', async () => {
    const usage = new UsageStore(tempDir());
    await usage.load();
    const now = at(2026, 12, 11);
    const weekly = (utilization: number) => ({ window: 'seven_day', utilization, resetsAt: at(2026, 12, 14).toISOString() });
    const fiveHour = { window: 'five_hour', utilization: 0.5, resetsAt: at(2026, 12, 11, 10).toISOString() }; // reset two hours ago
    await usage.record({}, [weekly(0.1), fiveHour], now);
    await usage.record({}, [weekly(0.16)], now);
    expect(usage.report(now).limits).toEqual([weekly(0.16)]);
    expect(usage.report(now).days.every((d) => Object.keys(d.models).length === 0)).toBe(true); // limits alone add no day
  });

  it('drops days older than 60 days, and starts again from an unreadable file', async () => {
    const home = tempDir();
    const usage = new UsageStore(home);
    await usage.load();
    await usage.record({ m: counts(1) }, [], at(2026, 9, 1));
    await usage.record({ m: counts(1) }, [], at(2026, 12, 11));
    expect(Object.keys(JSON.parse(readFileSync(join(home, 'usage.json'), 'utf8')).days)).toEqual(['2026-12-11']);

    writeFileSync(join(home, 'usage.json'), '{ not json');
    const fresh = new UsageStore(home);
    await fresh.load();
    expect(fresh.report(at(2026, 12, 11)).days.every((d) => Object.keys(d.models).length === 0)).toBe(true);
  });
});

describe('the figures in Settings', () => {
  it('names models and sizes figures compactly', () => {
    expect(['claude-opus-5-5', 'claude-fable-5-2', 'claude-haiku-4-5-20251001', 'claude-sonnet-5-5[1m]', 'fake-model'].map(modelLabel)).toEqual(['Opus 5.5', 'Fable 5.2', 'Haiku 4.5', 'Sonnet 5.5', 'fake-model']);
    expect([950, 28_178, 999_600, 1_250_000, 999_960_000, 2_400_000_000].map(formatTokens)).toEqual(['950', '28k', '1M', '1.3M', '1B', '2.4B']);
  });
});

describe('Vactory’s runs in its usage figures', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('counts the turns of a session Vactory runs and reports them, with the plan limit, at /api/usage', async () => {
    const PORT = 4385;
    const dir = tempDir();
    process.env.FAKE_CLAUDE_LOG = join(dir, 'launches.jsonl');
    mkdirSync(join(dir, 'proj'));
    const factory = await createFactory({ port: PORT, home: join(dir, 'home'), eventsDir: join(dir, 'home', 'events'), dev: false, apiOnly: true, adapter: new StreamJsonAdapter(FAKE_CLAUDE) });
    close = () => factory.close();
    await new Promise<void>((r) => factory.server.listen(PORT, '127.0.0.1', () => r()));
    const project = await factory.store.addProject(join(dir, 'proj'));
    const sessionId = factory.manager.create(project);
    const get = async () => (await (await fetch(`http://127.0.0.1:${PORT}/api/usage`, { headers: { 'x-factory-token': factory.token } })).json()) as UsageReport;
    /** Asks until the figures say what is expected: a turn is counted when it ends. */
    const until = async (done: (r: UsageReport) => boolean) => {
      for (let i = 0; i < 300; i++) {
        const r = await get();
        if (done(r)) return r;
        await new Promise((ok) => setTimeout(ok, 25));
      }
      throw new Error('Timed out waiting for the usage figures');
    };

    await factory.manager.send(sessionId, 'hello');
    await until((r) => !!r.days[6].models['fake-model']);
    await factory.manager.send(sessionId, 'again');
    const report = await until((r) => r.days[6].models['fake-model']?.cacheRead === 2000);
    expect(report.days[6].models).toEqual({ 'fake-model': { input: 20, cacheWrite: 400, cacheRead: 2000, output: 10 }, 'fake-small': { input: 80, cacheWrite: 0, cacheRead: 0, output: 6 } });
    expect(report.limits).toEqual([{ window: 'seven_day', utilization: 0.16, resetsAt: expect.any(String) }]);
  });
});
