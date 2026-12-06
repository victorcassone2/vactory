/**
 * Which sessions were started from which ticket to refine it, per project, in
 * FACTORY_HOME/tickets/<projectId>.json. Tickets themselves stay in Linear and sessions in Claude Code;
 * this is only the link between them. Sessions that work on a ticket belong to work items (server/work.ts).
 */
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TicketSessionLink } from '../shared/tickets';
import { writeJsonAtomic } from './store';

interface TicketsFile {
  version: 1;
  sessions: TicketSessionLink[];
}

export class TicketStore {
  private cache = new Map<string, Promise<TicketsFile>>();
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly home: string) {}

  private file(projectId: string) {
    return join(this.home, 'tickets', `${projectId}.json`);
  }

  /** The promise is kept, so two first reads share one copy of the data. */
  private load(projectId: string): Promise<TicketsFile> {
    let p = this.cache.get(projectId);
    if (!p) {
      p = readFile(this.file(projectId), 'utf8').then(
        (t) => ({ version: 1 as const, sessions: [], ...JSON.parse(t) }),
        () => ({ version: 1 as const, sessions: [] }), // first use
      );
      this.cache.set(projectId, p);
    }
    return p;
  }

  private persist(projectId: string, data: TicketsFile): Promise<void> {
    const prev = this.writes.get(projectId) ?? Promise.resolve();
    const next = prev.then(async () => {
      await mkdir(join(this.home, 'tickets'), { recursive: true, mode: 0o700 });
      await writeJsonAtomic(this.file(projectId), data);
    });
    this.writes.set(projectId, next.catch(() => {}));
    return next;
  }

  /** Refining sessions, newest first. */
  async sessions(projectId: string): Promise<TicketSessionLink[]> {
    return (await this.load(projectId)).sessions.filter((l) => l.purpose === 'refine').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Links to work sessions, kept here before work items existed (migrated by WorkStore). */
  async workLinks(projectId: string): Promise<TicketSessionLink[]> {
    return (await this.load(projectId)).sessions.filter((l) => l.purpose === 'work');
  }

  async dropWorkLinks(projectId: string): Promise<void> {
    const d = await this.load(projectId);
    if (!d.sessions.some((l) => l.purpose === 'work')) return;
    d.sessions = d.sessions.filter((l) => l.purpose !== 'work');
    await this.persist(projectId, d);
  }

  async link(projectId: string, link: Omit<TicketSessionLink, 'createdAt' | 'purpose'> & { purpose: 'refine' }): Promise<TicketSessionLink> {
    const d = await this.load(projectId);
    const saved = { ...link, createdAt: new Date().toISOString() };
    d.sessions.push(saved);
    await this.persist(projectId, d);
    return saved;
  }
}
