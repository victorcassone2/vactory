/**
 * Work items, per project, in FACTORY_HOME/work/<projectId>.json (see shared/work.ts). Written like
 * the ticket links: atomically, one write at a time per project, readable only by the person.
 *
 * Invariants kept here:
 * - a session belongs to at most one work item (I3);
 * - there is one open work item per checkout: a worktree, or the project's folder on one branch (I9).
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Phase, WorkItem, WorkSession } from '../shared/work';
import { conflict, notFound } from './errors';
import { writeJsonAtomic } from './store';
import type { TicketStore } from './tickets';

interface WorkFile {
  version: 1;
  items: WorkItem[];
}

export type NewWorkItem = Pick<WorkItem, 'title' | 'checkout'> & Partial<Pick<WorkItem, 'ticket'>>;

/** Moves an item to a phase and records who moved it and when. Callers decide whether the move is allowed. */
export function movePhase(item: WorkItem, to: Phase, by: 'you' | 'github', note?: string) {
  item.phase = to;
  item.history.push({ phase: to, at: new Date().toISOString(), by, ...(note ? { note } : {}) });
}

const ownerOf = (d: WorkFile, sessionId: string) => d.items.find((i) => i.sessions.some((s) => s.sessionId === sessionId));

export class WorkStore {
  private cache = new Map<string, Promise<WorkFile>>();
  private writes = new Map<string, Promise<void>>();

  constructor(
    private readonly home: string,
    private readonly tickets: TicketStore,
  ) {}

  private file(projectId: string) {
    return join(this.home, 'work', `${projectId}.json`);
  }

  private load(projectId: string): Promise<WorkFile> {
    let p = this.cache.get(projectId);
    if (!p) {
      p = this.read(projectId);
      this.cache.set(projectId, p);
      p.catch(() => this.cache.delete(projectId));
    }
    return p;
  }

  private async read(projectId: string): Promise<WorkFile> {
    let data: WorkFile = { version: 1, items: [] };
    try {
      data = { ...data, ...JSON.parse(await readFile(this.file(projectId), 'utf8')) };
    } catch {
      /* first use */
    }
    // Sessions started from tickets for work were linked to the ticket before work items existed.
    // Each becomes a work item in the project's folder; then the ticket keeps only refining links.
    // Safe to repeat: a session already in an item is skipped.
    const links = await this.tickets.workLinks(projectId);
    if (links.length) {
      const owned = new Set(data.items.flatMap((i) => i.sessions.map((s) => s.sessionId)));
      for (const l of links) {
        if (owned.has(l.sessionId)) continue;
        data.items.push(newItem(projectId, { title: l.identifier, checkout: { kind: 'main' }, ticket: { id: l.ticketId, identifier: l.identifier } }, { sessionId: l.sessionId, role: 'work', ...(l.skill ? { skill: l.skill } : {}) }, l.createdAt));
      }
      await this.persist(projectId, data);
      await this.tickets.dropWorkLinks(projectId);
    }
    return data;
  }

  private persist(projectId: string, data: WorkFile): Promise<void> {
    const prev = this.writes.get(projectId) ?? Promise.resolve();
    const next = prev.then(async () => {
      await mkdir(join(this.home, 'work'), { recursive: true, mode: 0o700 });
      await writeJsonAtomic(this.file(projectId), data);
    });
    this.writes.set(projectId, next.catch(() => {}));
    return next;
  }

  /** Most recently changed first. */
  async list(projectId: string): Promise<WorkItem[]> {
    return [...(await this.load(projectId)).items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(projectId: string, id: string): Promise<WorkItem> {
    const item = (await this.load(projectId)).items.find((i) => i.id === id);
    if (!item) throw notFound('No such work item');
    return item;
  }

  async bySession(projectId: string, sessionId: string): Promise<WorkItem | undefined> {
    return ownerOf(await this.load(projectId), sessionId);
  }

  /** A new item, with its first session. */
  create(projectId: string, init: NewWorkItem, session: Omit<WorkSession, 'createdAt'>): Promise<WorkItem> {
    return this.findOrCreate(projectId, () => false, init, session);
  }

  /** A ticketless item's title, once its first session has one. Not a change to the work, so updatedAt stays. */
  async setTitle(projectId: string, id: string, title: string): Promise<void> {
    const d = await this.load(projectId);
    const item = d.items.find((i) => i.id === id);
    if (!item || item.title) return;
    item.title = title;
    await this.persist(projectId, d);
  }

  /**
   * The item `match` finds, or a new one: found and created without a pause in between, so two
   * requests at once (Start Review clicked twice) cannot make two items for one checkout (I9). The
   * session joins the item unless it is already there; one owned by another item is refused (I3).
   */
  async findOrCreate(projectId: string, match: (item: WorkItem) => boolean, init: NewWorkItem, session: Omit<WorkSession, 'createdAt'>): Promise<WorkItem> {
    const d = await this.load(projectId);
    const owner = ownerOf(d, session.sessionId);
    const found = d.items.find(match);
    if (owner && owner !== found) throw conflict('This session already belongs to another piece of work.');
    const at = new Date().toISOString();
    let item = found;
    if (!item) {
      item = newItem(projectId, init, session, at);
      d.items.push(item);
    } else if (!owner) {
      item.sessions.push({ ...session, createdAt: at });
      item.updatedAt = at;
    }
    await this.persist(projectId, d);
    return item;
  }

  /**
   * Changes an item. `fn` runs synchronously on the stored item, so concurrent changes cannot
   * interleave. `touch: false`: a record that is not a change to the work (a read of GitHub that found
   * nothing new, the person looking), so updatedAt stays.
   */
  async update(projectId: string, id: string, fn: (item: WorkItem) => void, { touch = true }: { touch?: boolean } = {}): Promise<WorkItem> {
    const d = await this.load(projectId);
    const item = d.items.find((i) => i.id === id);
    if (!item) throw notFound('No such work item');
    fn(item);
    if (touch) item.updatedAt = new Date().toISOString();
    await this.persist(projectId, d);
    return item;
  }

  /**
   * Records the branch of work in the project's folder, which identifies it there (I9): once, and
   * refused when another open item in the folder already has that branch. Not a change to the work,
   * so updatedAt stays.
   */
  async claimBranch(projectId: string, id: string, branch: string): Promise<WorkItem> {
    const d = await this.load(projectId);
    const item = d.items.find((i) => i.id === id);
    if (!item) throw notFound('No such work item');
    if (item.checkout.kind !== 'main' || item.checkout.branch) return item;
    const other = d.items.find((i) => i !== item && i.phase !== 'done' && i.checkout.kind === 'main' && i.checkout.branch === branch);
    if (other) throw conflict(`Another piece of work, “${other.title || 'untitled'}”, is already on ${branch}.`);
    item.checkout.branch = branch;
    await this.persist(projectId, d);
    return item;
  }

  /** Adds a session to an item; a session that already belongs to another item is refused (I3). */
  async addSession(projectId: string, id: string, session: Omit<WorkSession, 'createdAt'>): Promise<WorkItem> {
    const owner = ownerOf(await this.load(projectId), session.sessionId);
    if (owner && owner.id !== id) throw conflict('This session already belongs to another piece of work.');
    if (owner) return owner;
    return this.update(projectId, id, (item) => item.sessions.push({ ...session, createdAt: new Date().toISOString() }));
  }
}

function newItem(projectId: string, init: NewWorkItem, session: Omit<WorkSession, 'createdAt'> & { createdAt?: string }, at = new Date().toISOString()): WorkItem {
  return {
    id: randomUUID().slice(0, 8),
    projectId,
    title: init.title,
    createdAt: at,
    updatedAt: at,
    ...(init.ticket ? { ticket: init.ticket } : {}),
    checkout: init.checkout,
    phase: 'work',
    history: [{ phase: 'work', at, by: 'you' }],
    sessions: [{ ...session, createdAt: session.createdAt ?? at }],
    checks: [],
    findings: [],
  };
}
