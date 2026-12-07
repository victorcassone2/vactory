/**
 * Which sessions were started from which ticket to refine it, per project, in
 * FACTORY_HOME/tickets/<projectId>.json. Tickets themselves stay in Linear and sessions in Claude Code;
 * this is only the link between them. Sessions that work on a ticket belong to work items (server/work.ts).
 * Also what the tickets created here came from: a list of its own, because it says nothing about why a
 * session was started (K1). And the drafts of new tickets, until they are created or discarded.
 */
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NewTicketDraft } from '../shared/newTicketDraft';
import type { CreatedTicket, TicketSessionLink } from '../shared/tickets';
import { writeJsonAtomic } from './store';

interface TicketsFile {
  version: 1;
  sessions: TicketSessionLink[];
  created: CreatedTicket[];
  /** By what they are about (draftKey). */
  drafts: Record<string, NewTicketDraft>;
}

export class TicketStore {
  private cache = new Map<string, Promise<TicketsFile>>();
  private writes = new Map<string, Promise<void>>();
  /** A draft was added, changed or removed. */
  onDrafts?: () => void;

  constructor(private readonly home: string) {}

  private file(projectId: string) {
    return join(this.home, 'tickets', `${projectId}.json`);
  }

  /** The promise is kept, so two first reads share one copy of the data. */
  private load(projectId: string): Promise<TicketsFile> {
    let p = this.cache.get(projectId);
    if (!p) {
      p = readFile(this.file(projectId), 'utf8').then(
        (t) => ({ version: 1 as const, sessions: [], created: [], drafts: {}, ...JSON.parse(t) }),
        () => ({ version: 1 as const, sessions: [], created: [], drafts: {} }), // first use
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

  /** Refining sessions are titled after their ticket: as last read from Linear (`titles`, by ticket id). */
  async followTitles(projectId: string, titles: Map<string, string>): Promise<void> {
    const d = await this.load(projectId);
    let changed = false;
    for (const l of d.sessions) {
      const title = titles.get(l.ticketId);
      if (!title || title === l.title) continue;
      l.title = title;
      changed = true;
    }
    if (changed) await this.persist(projectId, d);
  }

  /** Tickets created here, newest first. */
  async created(projectId: string): Promise<CreatedTicket[]> {
    return [...(await this.load(projectId)).created].reverse();
  }

  /** Records what a ticket was created from; once, however often creating it was tried. */
  async recordCreated(projectId: string, ticket: Omit<CreatedTicket, 'createdAt'>): Promise<void> {
    const d = await this.load(projectId);
    if (d.created.some((c) => c.ticketId === ticket.ticketId)) return;
    d.created.push({ ...ticket, createdAt: new Date().toISOString() });
    await this.persist(projectId, d);
  }

  async drafts(projectId: string): Promise<Record<string, NewTicketDraft>> {
    return (await this.load(projectId)).drafts;
  }

  /** Keeps a draft as it is now; null removes it. */
  async keepDraft(projectId: string, key: string, draft: NewTicketDraft | null): Promise<void> {
    const d = await this.load(projectId);
    if (!draft && !d.drafts[key]) return;
    const { [key]: _was, ...others } = d.drafts;
    d.drafts = draft ? { ...others, [key]: draft } : others;
    await this.persist(projectId, d);
    this.onDrafts?.();
  }

  async link(projectId: string, link: Omit<TicketSessionLink, 'createdAt' | 'purpose'> & { purpose: 'refine' }): Promise<TicketSessionLink> {
    const d = await this.load(projectId);
    const saved = { ...link, createdAt: new Date().toISOString() };
    d.sessions.push(saved);
    await this.persist(projectId, d);
    return saved;
  }
}
