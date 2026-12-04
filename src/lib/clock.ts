/**
 * One shared clock for relative times ("4 min ago"). Components that show them call useClock() so
 * they redraw as time passes, not only when their data changes.
 */
import { useSyncExternalStore } from 'react';

const TICK = 30_000;
let now = Date.now();
const listeners = new Set<() => void>();
setInterval(() => {
  now = Date.now();
  for (const l of listeners) l();
}, TICK);

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useClock(): number {
  return useSyncExternalStore(subscribe, () => now);
}
