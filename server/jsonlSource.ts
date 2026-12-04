/**
 * Optional event source: visualization events appended as JSON lines to any
 * *.jsonl file in FACTORY_HOME/events/. Anything (a hook, a test-runner
 * wrapper, a script) can write here; nothing has to know about Vactory.
 *
 * Files are the log: on startup every file is replayed, and components are
 * rebuilt by the protocol reducer (event ids make replays idempotent).
 */
import { mkdir, open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseVizEvent, sanitizeExternal, type VizEvent } from '../shared/protocol';

export interface Malformed {
  file: string;
  sessionId: string | null;
  error: string;
  line: string;
}

const MAX_LINE = 256 * 1024;
const MAX_EVENTS_PER_SESSION = 5000;

export class JsonlEventSource {
  private offsets = new Map<string, number>();
  private partial = new Map<string, string>();
  private bySession = new Map<string, VizEvent[]>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;

  constructor(
    private readonly dir: string,
    private readonly onEvent: (event: VizEvent) => void,
    private readonly onMalformed: (m: Malformed) => void,
    private readonly intervalMs = 500,
  ) {}

  async start() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await this.poll();
    this.timer = setInterval(() => void this.poll(), this.intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  eventsFor(sessionId: string): VizEvent[] {
    return this.bySession.get(sessionId) ?? [];
  }

  async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      const files = (await readdir(this.dir).catch(() => [] as string[])).filter((f) => f.endsWith('.jsonl'));
      for (const f of files) await this.readNew(f);
    } finally {
      this.polling = false;
    }
  }

  private async readNew(file: string) {
    const path = join(this.dir, file);
    const size = await stat(path).then((s) => s.size, () => -1);
    if (size < 0) return;
    let offset = this.offsets.get(file) ?? 0;
    if (size < offset) {
      offset = 0; // truncated or replaced
      this.partial.delete(file);
    }
    if (size === offset) return;
    const fh = await open(path, 'r');
    let chunk: string;
    try {
      const buf = Buffer.alloc(size - offset);
      const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
      chunk = buf.subarray(0, bytesRead).toString('utf8');
      this.offsets.set(file, offset + bytesRead);
    } finally {
      await fh.close();
    }
    const text = (this.partial.get(file) ?? '') + chunk;
    const lines = text.split('\n');
    this.partial.set(file, lines.pop() ?? ''); // last piece may be an incomplete line
    for (const line of lines) this.ingest(file, line);
  }

  private ingest(file: string, line: string) {
    if (!line.trim()) return;
    if (line.length > MAX_LINE) {
      this.onMalformed({ file, sessionId: null, error: 'Line too long', line: line.slice(0, 200) });
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.onMalformed({ file, sessionId: null, error: 'Not valid JSON', line: line.slice(0, 500) });
      return;
    }
    const parsed = parseVizEvent(raw);
    if (!parsed.ok) {
      const sid = (raw as { sessionId?: unknown })?.sessionId;
      this.onMalformed({ file, sessionId: typeof sid === 'string' ? sid : null, error: parsed.error, line: line.slice(0, 500) });
      return;
    }
    const event = sanitizeExternal(parsed.event);
    const list = this.bySession.get(event.sessionId) ?? [];
    list.push(event);
    if (list.length > MAX_EVENTS_PER_SESSION) list.splice(0, list.length - MAX_EVENTS_PER_SESSION);
    this.bySession.set(event.sessionId, list);
    this.onEvent(event);
  }
}
