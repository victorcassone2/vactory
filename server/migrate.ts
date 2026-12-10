/**
 * Rewrites what older versions of Vactory wrote in FACTORY_HOME, before any store reads it. Each change
 * runs once, and `migrations.json` lists those done, so a later version may use an old name for something new.
 */
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonAtomic } from './store';

/** A file as written, by whichever version wrote it. */
type Json = any;

async function readJsonFile(path: string): Promise<Json | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined; // missing, or unreadable: its store decides what that means, as before
  }
}

/** Each JSON file in a folder of FACTORY_HOME, rewritten when `change` says it changed it. */
async function eachFile(dir: string, change: (data: Json) => boolean) {
  for (const name of (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.json'))) {
    const data = await readJsonFile(join(dir, name));
    if (data && typeof data === 'object' && change(data)) await writeJsonAtomic(join(dir, name), data);
  }
}

/**
 * PRs was called Monitor, and until 2026-12-10 so were its stored names: a work item's comments record
 * (`monitor`, now `prComments`), a PR session's role (`monitor`, now `pr`), the screen an investigation was
 * started on (`monitor`, now `prs`), and the hidden authors preference (`monitorHiddenAuthors`).
 */
async function prsNames(home: string) {
  await eachFile(join(home, 'work'), (d) => {
    let changed = false;
    for (const item of Array.isArray(d.items) ? d.items : []) {
      if (item.monitor) {
        item.prComments ??= item.monitor;
        delete item.monitor;
        changed = true;
      }
      for (const s of Array.isArray(item.sessions) ? item.sessions : []) if (s.role === 'monitor') (s.role = 'pr'), (changed = true);
    }
    return changed;
  });
  await eachFile(join(home, 'improve'), (d) => {
    let changed = false;
    for (const s of Array.isArray(d.sessions) ? d.sessions : []) if (s.startedIn === 'monitor') (s.startedIn = 'prs'), (changed = true);
    return changed;
  });
  const prefsFile = join(home, 'preferences.json');
  const prefs = await readJsonFile(prefsFile);
  if (prefs && typeof prefs === 'object' && 'monitorHiddenAuthors' in prefs) {
    prefs.prHiddenAuthors ??= prefs.monitorHiddenAuthors;
    delete prefs.monitorHiddenAuthors;
    await writeJsonAtomic(prefsFile, prefs);
  }
}

const MIGRATIONS: { id: string; run: (home: string) => Promise<void> }[] = [{ id: '2026-12-10-prs-names', run: prsNames }];

export async function migrate(home: string) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const file = join(home, 'migrations.json');
  let done: string[] = [];
  try {
    done = JSON.parse(await readFile(file, 'utf8')).done;
    if (!Array.isArray(done)) throw new Error('it has no list of what was done');
  } catch (err) {
    // Missing: nothing was done yet. Unreadable: running them again could rename what is new, so stop.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${file} could not be read (${(err as Error).message}). Fix or remove it, then start Vactory again.`);
    done = [];
  }
  for (const m of MIGRATIONS) {
    if (done.includes(m.id)) continue;
    await m.run(home);
    done = [...done, m.id];
    await writeJsonAtomic(file, { done });
  }
}
