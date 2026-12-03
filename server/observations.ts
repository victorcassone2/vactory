/**
 * "Flag observation": the person's notes about something they saw, stored
 * locally as JSON lines. A foundation for later kaizen work; nothing analyses
 * these automatically.
 */
import { randomUUID } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export const ObservationInput = z.object({
  projectId: z.string().max(100),
  sessionId: z.string().max(100).optional(),
  ref: z
    .object({
      kind: z.enum(['session', 'message', 'tool', 'abnormality', 'component', 'activity']),
      id: z.string().max(300),
      label: z.string().max(300).optional(),
    })
    .optional(),
  note: z.string().trim().min(1).max(10_000),
});
export type ObservationInput = z.infer<typeof ObservationInput>;

export interface Observation extends ObservationInput {
  id: string;
  timestamp: string;
  projectPath: string;
}

export class Observations {
  private file: string;
  constructor(home: string) {
    this.file = join(home, 'observations.jsonl');
  }

  async add(input: ObservationInput, projectPath: string): Promise<Observation> {
    const obs: Observation = { id: randomUUID(), timestamp: new Date().toISOString(), projectPath, ...input };
    await appendFile(this.file, `${JSON.stringify(obs)}\n`, { mode: 0o600 });
    return obs;
  }

  async list(filter: { projectId?: string; sessionId?: string }): Promise<Observation[]> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    const out: Observation[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line) as Observation;
        if (filter.projectId && o.projectId !== filter.projectId) continue;
        if (filter.sessionId && o.sessionId !== filter.sessionId) continue;
        out.push(o);
      } catch {
        /* skip */
      }
    }
    return out.reverse();
  }
}
