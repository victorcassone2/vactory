import type { Person } from '../../shared/work';

/** The people `typed` can mean, by login or name; among equal matches, those who review for the person most often first. */
export function matchPeople(people: Person[], typed: string, chosen: string[]): Person[] {
  const q = typed.trim().replace(/^@/, '').toLowerCase();
  const rank = (p: Person) => {
    const words = [p.login, ...(p.name ?? '').split(/\s+/)].map((w) => w.toLowerCase());
    return p.login.toLowerCase() === q ? 0 : words.some((w) => w.startsWith(q)) ? 1 : `${p.login} ${p.name ?? ''}`.toLowerCase().includes(q) ? 2 : -1;
  };
  return people
    .filter((p) => !chosen.includes(p.login))
    .map((p) => ({ p, r: rank(p) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || (b.p.times ?? 0) - (a.p.times ?? 0) || a.p.login.localeCompare(b.p.login))
    .slice(0, 6)
    .map((x) => x.p);
}
