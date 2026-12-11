/**
 * The tokens Vactory's own Claude Code runs used, by day and model, and the plan limits Claude Code last
 * reported, in FACTORY_HOME/usage.json. Counted from the turns' results as they end (the adapter works out
 * each turn's share); nothing is read back from Claude Code's files, and runs in a terminal are not counted.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { addCounts, dayKey, ZERO, type DayKey, type PlanLimit, type TokensByModel, type UsageReport } from '../shared/usage';
import { writeJsonAtomic } from './store';

/** Days older than this are dropped when the file is written. */
const KEEP_DAYS = 60;
export const REPORT_DAYS = 7;

const n = z.number().finite().nonnegative();
const Counts = z.object({ input: n, cacheWrite: n, cacheRead: n, output: n });
const Limit = z.object({ window: z.string().max(100), utilization: z.number().finite(), resetsAt: z.string().max(40) });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** since: the day counting began (this file was first made). */
const UsageFile = z.object({ since: Day, days: z.record(Day, z.record(z.string().max(200), Counts)), limits: z.array(Limit).max(20) });
type UsageFile = z.infer<typeof UsageFile>;

function daysBefore(d: Date, count: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - count);
}

export class UsageStore {
  private readonly file: string;
  private data: UsageFile = { since: dayKey(new Date()), days: {}, limits: [] };
  /** Writes one at a time, each with everything recorded until then. */
  private writing: Promise<void> = Promise.resolve();

  constructor(home: string) {
    this.file = join(home, 'usage.json');
  }

  async load() {
    try {
      const parsed = UsageFile.safeParse(JSON.parse(await readFile(this.file, 'utf8')));
      if (parsed.success) return void (this.data = parsed.data);
    } catch {
      // none yet, or unreadable: counting starts today
    }
    await this.save();
  }

  private save(): Promise<void> {
    this.writing = this.writing.then(
      () => writeJsonAtomic(this.file, this.data),
      () => writeJsonAtomic(this.file, this.data),
    );
    return this.writing.catch((err: Error) => console.warn(`[factory] token usage could not be saved: ${err.message}`));
  }

  /** Adds one turn's tokens to the day it ended on, and keeps the limits Claude Code reported with it. */
  record(tokens: TokensByModel, limits: PlanLimit[] = [], at = new Date()): Promise<void> {
    if (Object.keys(tokens).length) {
      const day = (this.data.days[dayKey(at)] ??= {});
      for (const [model, c] of Object.entries(tokens)) day[model] = addCounts(day[model] ?? ZERO, c);
    }
    if (limits.length) this.data.limits = [...this.data.limits.filter((l) => !limits.some((x) => x.window === l.window)), ...limits];
    const oldest = dayKey(daysBefore(at, KEEP_DAYS));
    for (const d of Object.keys(this.data.days)) if (d < oldest) delete this.data.days[d];
    return this.save();
  }

  /** The last 7 days (today last), and the limits that have not reset yet. */
  report(now = new Date()): UsageReport {
    const dates: DayKey[] = Array.from({ length: REPORT_DAYS }, (_, i) => dayKey(daysBefore(now, REPORT_DAYS - 1 - i)));
    return {
      days: dates.map((date) => ({ date, models: this.data.days[date] ?? {} })),
      ...(this.data.since > dates[0] ? { since: this.data.since } : {}),
      limits: this.data.limits.filter((l) => Date.parse(l.resetsAt) > now.getTime()),
    };
  }
}
