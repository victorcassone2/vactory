/**
 * Which sessions were started from which ticket, per project, in FACTORY_HOME/tickets/<projectId>.json.
 * Tickets themselves stay in Linear and sessions in Claude Code; this is only the link between them.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TicketSessionLink } from '../shared/tickets';

interface TicketsFile {
  version: 1;
  sessions: TicketSessionLink[];
}

export class TicketStore {
  private cache = new Map<string, TicketsFile>();
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly home: string) {}

  private file(projectId: string) {
    return join(this.home, 'tickets', `${projectId}.json`);
  }

  private async load(projectId: string): Promise<TicketsFile> {
    const cached = this.cache.get(projectId);
    if (cached) return cached;
    let data: TicketsFile = { version: 1, sessions: [] };
    try {
      data = { ...data, ...JSON.parse(await readFile(this.file(projectId), 'utf8')) };
    } catch {
      /* first use */
    }
    this.cache.set(projectId, data);
    return data;
  }

  private persist(projectId: string, data: TicketsFile): Promise<void> {
    const prev = this.writes.get(projectId) ?? Promise.resolve();
    const next = prev.then(async () => {
      await mkdir(join(this.home, 'tickets'), { recursive: true, mode: 0o700 });
      const path = this.file(projectId);
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, path);
    });
    this.writes.set(projectId, next.catch(() => {}));
    return next;
  }

  /** Newest first. */
  async sessions(projectId: string): Promise<TicketSessionLink[]> {
    return [...(await this.load(projectId)).sessions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async link(projectId: string, link: Omit<TicketSessionLink, 'createdAt'>): Promise<TicketSessionLink> {
    const d = await this.load(projectId);
    const saved = { ...link, createdAt: new Date().toISOString() };
    d.sessions.push(saved);
    await this.persist(projectId, d);
    return saved;
  }
}
