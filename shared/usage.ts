/** Tokens Vactory's own Claude Code runs used, and the plan limits Claude Code reports (Settings). */

/** Tokens one model used: new input, input written to and read from the cache, and output (thinking included). */
export interface TokenCounts {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** Tokens by model id, as Claude Code names the model ("claude-opus-5-5"). */
export type TokensByModel = Record<string, TokenCounts>;

/**
 * One limit of the person's Claude plan as Claude Code last reported it: the share used (0–1) and when it
 * resets. It counts all of the account's use, not only Vactory's.
 */
export interface PlanLimit {
  /** Claude Code's name for the window: five_hour, seven_day, seven_day_opus, … */
  window: string;
  utilization: number;
  resetsAt: string;
}

/** A day on this computer's calendar, "2026-12-11". */
export type DayKey = string;

export interface UsageReport {
  /** The last 7 days, oldest first; today is last. A day without runs has no models. */
  days: Array<{ date: DayKey; models: TokensByModel }>;
  /** The first day anything was counted, when that is within these 7 days: the days before it were not counted. */
  since?: DayKey;
  /** Limits whose window has not reset yet. */
  limits: PlanLimit[];
}

export const ZERO: TokenCounts = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

/** Everything the model read and wrote, as the token count under the message box counts it. */
export function totalTokens(c: TokenCounts): number {
  return c.input + c.cacheWrite + c.cacheRead + c.output;
}

export function addCounts(a: TokenCounts, b: TokenCounts): TokenCounts {
  return { input: a.input + b.input, cacheWrite: a.cacheWrite + b.cacheWrite, cacheRead: a.cacheRead + b.cacheRead, output: a.output + b.output };
}

export function dayKey(d: Date): DayKey {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "claude-opus-5-5" → "Opus 5.5", "claude-haiku-4-5-20251001" → "Haiku 4.5"; anything else as it is. */
export function modelLabel(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/.exec(id);
  if (!m) return id;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}
