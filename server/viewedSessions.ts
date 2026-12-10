/**
 * When the person last opened each session in Work › Sessions, which orders that list: the most recently
 * opened first, then the sessions never opened, by last activity. Ids and times only.
 * FACTORY_HOME/viewed/<project-id>.json.
 */
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SESSION_ID_RE } from './claude/transcripts';
import { writeJsonAtomic } from './store';

/** The most recently opened sessions kept; one opened before them is ordered as never opened. */
const KEEP = 1000;

export class ViewedSessions {
  private cache = new Map<string, Promise<Record<string, number>>>();
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly home: string) {}

  private file(projectId: string) {
    return join(this.home, 'viewed', `${projectId}.json`);
  }

  /** Session id → when the person last opened it (ms). */
  get(projectId: string): Promise<Record<string, number>> {
    let p = this.cache.get(projectId);
    if (!p) {
      p = readFile(this.file(projectId), 'utf8')
        .then((t): Record<string, number> => {
          const d = JSON.parse(t)?.sessions;
          return Object.fromEntries(Object.entries<unknown>(d && typeof d === 'object' ? d : {}).filter((e): e is [string, number] => SESSION_ID_RE.test(e[0]) && typeof e[1] === 'number'));
        })
        .catch(() => ({}));
      this.cache.set(projectId, p);
    }
    return p;
  }

  /** The person opened this session now. A list read after this call returns has it first; the file follows. */
  async open(projectId: string, sessionId: string, at = Date.now()): Promise<void> {
    const d = await this.get(projectId);
    d[sessionId] = at;
    const ids = Object.keys(d);
    if (ids.length > KEEP) for (const id of ids.sort((a, b) => d[b] - d[a]).slice(KEEP)) delete d[id];
    // One write at a time, each of the whole record as it is then.
    const run = (this.writes.get(projectId) ?? Promise.resolve()).then(async () => {
      await mkdir(join(this.home, 'viewed'), { recursive: true, mode: 0o700 });
      await writeJsonAtomic(this.file(projectId), { version: 1, sessions: d });
    });
    this.writes.set(projectId, run.catch(() => undefined));
    return run;
  }
}
