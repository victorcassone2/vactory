/**
 * What Monitor keeps per project (S1, S-D8): when the person last opened it, and the links they made
 * between an issue and a ticket, a work item or an observation. Ids only: no issue text, no event data.
 * FACTORY_HOME/monitor/<project-id>.json.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MonitorLink } from '../shared/monitor';
import { notFound } from './errors';
import { writeJsonAtomic } from './store';

interface MonitorFile {
  version: 1;
  seenAt?: string;
  links: MonitorLink[];
}

export class MonitorStore {
  private cache = new Map<string, Promise<MonitorFile>>();
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly home: string) {}

  private file(projectId: string) {
    return join(this.home, 'monitor', `${projectId}.json`);
  }

  private load(projectId: string): Promise<MonitorFile> {
    let p = this.cache.get(projectId);
    if (!p) {
      p = readFile(this.file(projectId), 'utf8')
        .then((t) => {
          const d = JSON.parse(t);
          return { version: 1 as const, ...(typeof d.seenAt === 'string' ? { seenAt: d.seenAt } : {}), links: Array.isArray(d.links) ? d.links : [] };
        })
        .catch(() => ({ version: 1 as const, links: [] }));
      this.cache.set(projectId, p);
    }
    return p;
  }

  /** Changes run one after another, each on the stored data, and are written whole. */
  private async change<T>(projectId: string, fn: (d: MonitorFile) => T): Promise<T> {
    const run = (this.writes.get(projectId) ?? Promise.resolve()).then(async () => {
      const d = await this.load(projectId);
      const out = fn(d);
      await mkdir(join(this.home, 'monitor'), { recursive: true, mode: 0o700 });
      await writeJsonAtomic(this.file(projectId), d);
      return out;
    });
    this.writes.set(
      projectId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  async get(projectId: string): Promise<{ seenAt?: string; links: MonitorLink[] }> {
    const d = await this.load(projectId);
    return { ...(d.seenAt ? { seenAt: d.seenAt } : {}), links: [...d.links] };
  }

  seen(projectId: string, at = new Date().toISOString()): Promise<string> {
    return this.change(projectId, (d) => (d.seenAt = at));
  }

  /** A link the person made, or work that started from the issue. The same link twice is kept once. */
  link(projectId: string, l: Omit<MonitorLink, 'id' | 'at'>): Promise<MonitorLink> {
    return this.change(projectId, (d) => {
      const same = d.links.find((x) => x.source === l.source && x.ref === l.ref && x.kind === l.kind && x.ticket?.id === l.ticket?.id && x.workItemId === l.workItemId && x.observationId === l.observationId);
      if (same) return same;
      const link: MonitorLink = { id: randomUUID(), at: new Date().toISOString(), ...l };
      d.links.push(link);
      return link;
    });
  }

  unlink(projectId: string, id: string): Promise<void> {
    return this.change(projectId, (d) => {
      const i = d.links.findIndex((x) => x.id === id);
      if (i < 0) throw notFound('No such link');
      d.links.splice(i, 1);
    });
  }
}
