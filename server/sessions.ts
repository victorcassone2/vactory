/**
 * SessionManager: the single owner of Claude Code processes.
 *
 * Invariant: at most one Claude Code process per session ID, regardless of how
 * many browser tabs are attached or how often they reconnect. Browsers only
 * subscribe to state; processes start when the person sends a message and
 * stay alive between turns.
 */
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ServerMessage } from '../shared/api';
import { attachmentMeta, type Attachment } from '../shared/attachments';
import { applyVizEvent, type ComponentMap, type DecisionPayload, type VizEvent } from '../shared/protocol';
import { checkRunOf, type CheckRun } from '../shared/work';
import {
  attentionOf,
  attentionOfComponents,
  deriveStatus,
  emptySession,
  isLive,
  isWorking,
  reduceSession,
  type Item,
  type SessionEvent,
  type SessionState,
  type Attention,
  type SessionStatus,
} from '../shared/session';
import { ALLOWED_PERMISSION_MODES, type ClaudeCodeAdapter, type ClaudeCodeProcess, type PermissionMode } from './claude/adapter';
import { findForeignProcess, type ForeignProcess } from './claude/liveSessions';
import { findTranscript, lastReplyText, readHistory, SESSION_ID_RE, summarize } from './claude/transcripts';
import { badRequest, conflict, forbidden, notFound } from './errors';
import { checkoutListed, forgetCheckouts, projectCheckouts } from './git';
import type { Malformed } from './jsonlSource';
import { NativeVisualizer, permissionComponentId } from './nativeViz';
import { folderOr } from './paths';
import type { Project } from './store';

type Listener = (m: ServerMessage) => void;

interface Entry {
  project: Project;
  state: SessionState;
  proc?: ClaudeCodeProcess;
  /** Created by Vactory and not yet seen on disk (listed in the sidebar before its transcript exists). */
  isNew: boolean;
  native: NativeVisualizer;
  subscribers: Set<Listener>;
  partialAnswers: Map<string, Record<string, string | string[]>>;
  permissionMode?: PermissionMode;
  starting?: Promise<void>;
  lastStatusKey?: string;
  /** The worktree Claude Code creates this session in (new sessions only). */
  worktree?: string;
  /** The folder the session works in, as far as Vactory has seen: where its transcript is, or Claude Code's reported cwd. */
  checkout?: string;
}

/** Where Claude Code puts a worktree it creates with --worktree <name> (verified with 2.1.333). */
export function worktreePath(projectPath: string, name: string): string {
  return join(projectPath, '.claude', 'worktrees', name);
}

export interface ManagerOptions {
  eventsDir: string;
  factoryHome: string;
  externalEvents?: (sessionId: string) => VizEvent[];
  findForeign?: (sessionId: string, ownPids: Set<number>) => Promise<ForeignProcess | null>;
  /** Worktrees the project's work has used, also removed ones (git no longer lists those, but Claude Code keeps their transcripts). */
  formerWorktrees?: (projectId: string) => Promise<string[]>;
  /** Vactory's own starting permission mode (a preference); undefined leaves it to Claude Code's settings. */
  defaultPermissionMode?: () => PermissionMode | undefined;
  /** Claude finished writing a text in a session, just now: never when a conversation is read again. */
  onReply?: (project: Project, sessionId: string, messageId: string, text: string) => void;
  /**
   * Before a session starts or resumes in a worktree: the folders to add (--add-dir) so it has every
   * skill, command and agent of the project's folder (skill-tiers S-I1). `creating`: Claude Code makes
   * the worktree with this start.
   */
  checkoutDirs?: (project: Project, checkout: string, creating: boolean) => Promise<string[]>;
}

export class SessionManager {
  private entries = new Map<string, Entry>();
  private loading = new Map<string, Promise<Entry>>();
  private global = new Set<Listener>();

  constructor(
    private readonly adapter: ClaudeCodeAdapter,
    private readonly opts: ManagerOptions,
  ) {}

  // ------------------------------------------------------------ lifecycle

  /**
   * Creates a new, not-yet-started session. Nothing is written until the first message. With a
   * worktree, Claude Code creates (or reopens) `.claude/worktrees/<name>` and works there.
   */
  create(project: Project, opts: { worktree?: string } = {}): string {
    const sessionId = randomUUID();
    const entry = this.newEntry(project, emptySession(sessionId, project.id), true);
    if (opts.worktree) {
      entry.worktree = opts.worktree;
      entry.checkout = worktreePath(project.path, opts.worktree);
    }
    this.entries.set(sessionId, entry);
    this.broadcastStatus(entry);
    return sessionId;
  }

  /** Every folder the project's sessions may have worked in: its own, its worktrees, and worktrees its work used that are gone. */
  async sessionFolders(project: Project): Promise<string[]> {
    return [...new Set([...(await projectCheckouts(project.path)).map((c) => c.path), ...((await this.opts.formerWorktrees?.(project.id)) ?? [])])];
  }

  /**
   * Where Claude Code stored this session's transcript: under the project's folder or one of its
   * worktrees, removed ones included. On a miss the worktree list is read again (`retry`), since it is cached and Claude Code
   * may have created the worktree moments ago.
   */
  private async findTranscript(project: Project, sessionId: string, retry = true) {
    const paths = () => this.sessionFolders(project);
    const found = await findTranscript(await paths(), sessionId);
    if (found || !retry) return found;
    forgetCheckouts();
    return findTranscript(await paths(), sessionId);
  }

  /** The folder a session works in: Claude Code's reported cwd, else where its transcript is, else where it will be. */
  async checkoutOf(project: Project, sessionId: string): Promise<string> {
    if (!SESSION_ID_RE.test(sessionId)) throw badRequest('Invalid session id');
    const e = this.entries.get(sessionId);
    if (e) {
      if (e.project.id !== project.id) throw forbidden('Session belongs to another project');
      return e.state.info?.cwd ?? e.checkout ?? project.path;
    }
    const found = await this.findTranscript(project, sessionId);
    if (!found) throw notFound('Session not found in this project');
    return found.cwd;
  }

  private newEntry(project: Project, state: SessionState, isNew: boolean): Entry {
    return { project, state, isNew, native: new NativeVisualizer(state.sessionId), subscribers: new Set(), partialAnswers: new Map() };
  }

  /** Returns the in-memory session, loading its history from Claude Code's transcript if needed. */
  async load(project: Project, sessionId: string): Promise<Entry> {
    if (!SESSION_ID_RE.test(sessionId)) throw badRequest('Invalid session id');
    const existing = this.entries.get(sessionId);
    if (existing) {
      if (existing.project.id !== project.id) throw forbidden('Session belongs to another project');
      return existing;
    }
    const inflight = this.loading.get(sessionId);
    if (inflight) return inflight;
    const p = (async () => {
      const found = await this.findTranscript(project, sessionId);
      if (!found) throw notFound('Session not found in this project');
      const { path } = found;
      let state = emptySession(sessionId, project.id);
      try {
        const { events, title } = await readHistory(path);
        for (const ev of events) state = reduceSession(state, ev);
        state = {
          ...state,
          cli: 'idle',
          items: state.items.map((it) => (it.kind === 'tool' && it.status === 'running' ? { ...it, status: 'unknown' as const } : it)),
          title: title ?? state.title,
        };
      } catch (err) {
        state = reduceSession(state, { t: 'notice', level: 'warning', text: `History could not be read (${(err as Error).message}). You can still continue the session.`, ts: new Date().toISOString() });
      }
      const entry = this.newEntry(project, state, false);
      entry.checkout = found.cwd;
      for (const ev of this.opts.externalEvents?.(sessionId) ?? []) entry.state = reduceSession(entry.state, { t: 'viz', event: ev });
      this.entries.set(sessionId, entry);
      this.broadcastStatus(entry); // e.g. replayed events that need the person
      return entry;
    })();
    this.loading.set(sessionId, p);
    try {
      return await p;
    } finally {
      this.loading.delete(sessionId);
    }
  }

  get(sessionId: string): Entry {
    const e = this.entries.get(sessionId);
    if (!e) throw notFound('Session is not open');
    return e;
  }

  private ownPids(): Set<number> {
    const s = new Set<number>();
    for (const e of this.entries.values()) if (e.proc?.pid) s.add(e.proc.pid);
    return s;
  }

  /** A session whose worktree was removed can be read, not continued: there is no folder to work in, whether or not its process is still there. */
  private async requireFolder(entry: Entry): Promise<void> {
    if (entry.isNew) return; // Claude Code creates its worktree with this message
    const found = await this.findTranscript(entry.project, entry.state.sessionId);
    if (!found || found.cwd === entry.project.path || (await checkoutListed(entry.project.path, found.cwd))) return;
    throw conflict(`This session worked in the worktree ${basename(found.cwd)}, which was removed. You can still read it, but not continue it.`);
  }

  private async ensureProcess(entry: Entry): Promise<void> {
    if (entry.proc && isLive(entry.state)) return;
    if (entry.starting) return entry.starting;
    entry.starting = (async () => {
      const sessionId = entry.state.sessionId;
      // Ground truth for create-vs-resume is the transcript on disk, wherever Claude Code stored it
      // (a worktree session's is under the worktree's folder), not what we think happened.
      const found = await this.findTranscript(entry.project, sessionId);
      const resume = found !== null;
      if (resume) {
        const foreign = await (this.opts.findForeign ?? findForeignProcess)(sessionId, this.ownPids());
        if (foreign) {
          this.emitViz(entry, {
            componentId: 'session-busy',
            type: 'abnormality',
            operation: 'create',
            evidence: 'observed',
            payload: {
              title: 'This session is open in another Claude Code process',
              expected: 'Only one Claude Code process writes to a session at a time',
              actual: `Process ${foreign.pid}${foreign.kind ? ` (${foreign.kind})` : ''} has this session open`,
              severity: 'warning',
              requiresHuman: true,
              resolved: false,
              nextAction: { label: 'Close the session in the other terminal, then send your message again' },
            },
          });
          throw conflict(`This session is already open in another Claude Code process (pid ${foreign.pid}). Close it there first.`);
        }
        if (entry.state.components['session-busy']) {
          this.emitViz(entry, { componentId: 'session-busy', type: 'abnormality', operation: 'update', evidence: 'observed', payload: { resolved: true } });
        }
      }
      // A resumed session returns to the folder its transcript is in; a new one works where it was created for.
      const checkout = found?.cwd ?? (entry.worktree ? worktreePath(entry.project.path, entry.worktree) : entry.project.path);
      const addDirs = checkout !== entry.project.path ? await this.opts.checkoutDirs?.(entry.project, checkout, !resume && !!entry.worktree) : undefined;
      // The adapter may emit synchronously from start(), before it returns.
      const handle: { proc?: ClaudeCodeProcess } = {};
      handle.proc = this.adapter.start(
        {
          cwd: entry.project.path,
          sessionId,
          resume,
          // A mode chosen for this session wins; otherwise Vactory's preference; otherwise Claude Code decides.
          permissionMode: entry.permissionMode ?? this.opts.defaultPermissionMode?.(),
          worktree: entry.worktree,
          ...(addDirs?.length ? { addDirs } : {}),
          env: { FACTORY_SESSION_ID: sessionId, FACTORY_EVENTS_FILE: join(this.opts.eventsDir, `${sessionId}.jsonl`) },
        },
        (ev) => this.onProcessEvent(entry, handle, ev),
      );
      entry.proc = handle.proc;
    })();
    try {
      await entry.starting;
    } finally {
      entry.starting = undefined;
    }
  }

  private onProcessEvent(entry: Entry, handle: { proc?: ClaudeCodeProcess }, ev: SessionEvent) {
    if (ev.t === 'init') {
      entry.isNew = false; // the transcript now exists
      if (ev.info.cwd) entry.checkout = ev.info.cwd;
    }
    if (ev.t === 'request_resolved') entry.partialAnswers.delete(ev.requestId);
    this.emit(entry, ev);
    if (ev.t === 'text') this.opts.onReply?.(entry.project, entry.state.sessionId, ev.messageId, ev.text);
    if (ev.t === 'process' && ev.state === 'exited' && entry.proc === handle.proc) entry.proc = undefined;
  }

  // ------------------------------------------------------------ events

  private emit(entry: Entry, event: SessionEvent) {
    entry.state = reduceSession(entry.state, event);
    entry.state.seq += 1;
    const msg: ServerMessage = { type: 'event', sessionId: entry.state.sessionId, seq: entry.state.seq, event };
    for (const l of entry.subscribers) l(msg);
    if (event.t !== 'viz') for (const v of entry.native.derive(event, entry.state)) this.emit(entry, { t: 'viz', event: v });
    if (event.t !== 'delta') this.broadcastStatus(entry);
  }

  private emitViz(entry: Entry, partial: Omit<VizEvent, 'version' | 'eventId' | 'sessionId' | 'source' | 'timestamp'>) {
    const event = {
      version: 1,
      eventId: `factory-${randomUUID()}`,
      sessionId: entry.state.sessionId,
      source: { kind: 'factory' },
      timestamp: new Date().toISOString(),
      ...partial,
    } as VizEvent;
    this.emit(entry, { t: 'viz', event });
  }

  /** External (JSONL) visualization events. Applied only to sessions currently in memory; others replay on load. */
  ingestExternal(event: VizEvent) {
    const entry = this.entries.get(event.sessionId);
    if (entry) this.emit(entry, { t: 'viz', event });
  }

  ingestMalformed(m: Malformed) {
    const entry = m.sessionId ? this.entries.get(m.sessionId) : undefined;
    if (!entry) {
      console.warn(`[factory] ignored malformed event in ${m.file}: ${m.error}`);
      return;
    }
    const id = `malformed:${m.file}`;
    const prev = entry.state.components[id]?.payload as { evidence?: { label: string; content?: string }[] } | undefined;
    const evidence = [...(prev?.evidence ?? []), { label: m.error, content: m.line }].slice(-5);
    this.emitViz(entry, {
      componentId: id,
      type: 'abnormality',
      operation: 'create',
      evidence: 'observed',
      payload: {
        title: `Ignored malformed visualization events from ${m.file}`,
        expected: 'Each line is a valid Vactory visualization event (protocol v1)',
        actual: `${evidence.length} invalid line${evidence.length > 1 ? 's' : ''}`,
        evidence,
        severity: 'warning',
        requiresHuman: false,
        resolved: false,
        nextAction: { label: 'Fix the script or hook that writes this file' },
      },
    });
  }

  // ------------------------------------------------------------ subscriptions

  subscribe(sessionId: string, listener: Listener): () => void {
    const entry = this.get(sessionId);
    entry.subscribers.add(listener);
    listener({ type: 'snapshot', sessionId, state: entry.state });
    return () => entry.subscribers.delete(listener);
  }

  onGlobal(listener: Listener): () => void {
    this.global.add(listener);
    return () => this.global.delete(listener);
  }

  /** Tells every open page. */
  announce(m: ServerMessage) {
    for (const l of this.global) l(m);
  }

  private statusOf(entry: Entry) {
    return { status: deriveStatus(entry.state), attention: attentionOf(entry.state), live: isLive(entry.state), turnEndedAt: entry.state.lastTurn?.ts, background: entry.state.background.length };
  }

  private statusMessage(entry: Entry): ServerMessage {
    return { type: 'status', projectId: entry.project.id, sessionId: entry.state.sessionId, title: entry.state.title, ...this.statusOf(entry) };
  }

  private broadcastStatus(entry: Entry) {
    const s = this.statusOf(entry);
    const key = `${s.status}|${s.attention}|${s.live}|${entry.state.title ?? ''}|${s.turnEndedAt ?? ''}|${s.background}`;
    if (key === entry.lastStatusKey) return;
    entry.lastStatusKey = key;
    this.announce(this.statusMessage(entry));
  }

  /** Every session Vactory holds, for a browser that just connected (it missed earlier broadcasts). */
  currentStatuses(): ServerMessage[] {
    return [...this.entries.values()].map((e) => this.statusMessage(e));
  }

  /** For sessions not in memory: whether their recorded visualization events need the person. */
  externalAttention(sessionId: string): Attention {
    let components: ComponentMap = {};
    for (const e of this.opts.externalEvents?.(sessionId) ?? []) components = applyVizEvent(components, e);
    return attentionOfComponents(components);
  }

  /** Live status for sessions of a project that are in memory (others are idle by definition). */
  statuses(projectId: string): Map<string, { status: SessionStatus; attention: Attention; live: boolean; title?: string; isNew: boolean; checkout?: string }> {
    const out = new Map();
    for (const e of this.entries.values()) {
      if (e.project.id === projectId) out.set(e.state.sessionId, { ...this.statusOf(e), title: e.state.title, isNew: e.isNew, checkout: e.state.info?.cwd ?? e.checkout });
    }
    return out;
  }

  /**
   * A session's last reply (Reported by Claude), how its run stands, and whether that reply is its report:
   * its turn ended normally and nothing of it still runs. Opens the session if needed.
   */
  async lastReply(project: Project, sessionId: string): Promise<{ text?: string; finished: boolean; run: CheckRun }> {
    const e = await this.load(project, sessionId).catch((err: Error) => err);
    if (e instanceof Error) return { finished: false, run: { state: 'error', error: `Vactory cannot read its session: ${e.message}` } };
    const text = [...e.state.items].reverse().find((i): i is Extract<Item, { kind: 'text' }> => i.kind === 'text' && !i.streaming)?.text;
    const run = checkRunOf(e.state, e.proc?.outputAt);
    return { text, finished: run.state === 'finished' && !!text, run };
  }

  /**
   * When a session last did something, without opening it: now while it works or waits for the person,
   * else when its transcript last changed or its last turn ended. With `reply`, also Claude's last reply,
   * or its question while it waits. null when it is another project's, or has not run.
   */
  async activity(project: Project, sessionId: string, reply = false): Promise<{ at: number; reply?: string } | null> {
    const e = this.entries.get(sessionId);
    if (e && e.project.id !== project.id) return null;
    const found = await this.findTranscript(project, sessionId, false);
    const written = found ? await stat(found.path).then((s) => s.mtimeMs, () => 0) : 0;
    if (!e) return found ? { at: written, ...(reply ? { reply: await lastReplyText(found.path).catch(() => undefined) } : {}) } : null;
    const ended = e.state.lastTurn ? Date.parse(e.state.lastTurn.ts) || 0 : 0;
    const at = isWorking(deriveStatus(e.state)) ? Date.now() : Math.max(written, ended);
    return at ? { at, ...(reply ? { reply: replyOf(e.state) } : {}) } : null;
  }

  /** A session's title: the live one Vactory holds, else the one its transcript gives. */
  async titleOf(project: Project, sessionId: string): Promise<string | undefined> {
    const live = this.entries.get(sessionId)?.state.title;
    if (live) return live;
    // Asked for every untitled work item in a list: a session that never ran is not looked for twice.
    const found = await this.findTranscript(project, sessionId, false);
    return found ? (await summarize(found.path, sessionId, found.cwd).catch(() => null))?.title : undefined;
  }

  /**
   * The branch a session last worked on: the last gitBranch its transcript recorded (Claude Code
   * records the checked-out branch on each entry). undefined without one, or on a detached HEAD.
   */
  async branchOf(project: Project, sessionId: string): Promise<string | undefined> {
    const found = await this.findTranscript(project, sessionId, false);
    const branch = found ? (await summarize(found.path, sessionId, found.cwd).catch(() => null))?.gitBranch : undefined;
    return branch && branch !== 'HEAD' ? branch : undefined;
  }

  /**
   * The folder to start a copy of a session in: the one it works in, or the project's when its worktree
   * was removed (its conversation can still be copied; verified with 2.1.333). null when it has not run,
   * or is not this project's. The session itself is not opened, started or sent anything (T4).
   */
  async folderForCopy(project: Project, sessionId: string): Promise<string | null> {
    const found = await this.findTranscript(project, sessionId);
    if (!found) return null;
    return folderOr(found.cwd, project.path);
  }

  /** A session's transcript, wherever Claude Code stored it. */
  async transcriptOf(project: Project, sessionId: string): Promise<string | null> {
    return (await this.findTranscript(project, sessionId))?.path ?? null;
  }

  // ------------------------------------------------------------ actions

  async send(sessionId: string, text: string, attachments: Attachment[] = []) {
    const entry = this.get(sessionId);
    const body = text.trim();
    if (!body && !attachments.length) throw badRequest('Message is empty');
    if (body.length > 200_000) throw badRequest('Message is too long');
    await this.requireFolder(entry);
    await this.ensureProcess(entry);
    const meta = attachments.length ? { attachments: attachments.map(attachmentMeta) } : {};
    this.emit(entry, { t: 'user', id: `u-${randomUUID()}`, text: body, ts: new Date().toISOString(), origin: 'factory', ...meta });
    entry.proc!.sendUserMessage(body, attachments);
  }

  interrupt(sessionId: string) {
    const entry = this.get(sessionId);
    if (!entry.proc || !isLive(entry.state)) throw conflict('Claude Code is not running for this session');
    entry.proc.interrupt();
  }

  setPermissionMode(sessionId: string, mode: string) {
    if (!(ALLOWED_PERMISSION_MODES as readonly string[]).includes(mode)) throw badRequest('Unsupported permission mode');
    const entry = this.get(sessionId);
    entry.permissionMode = mode as PermissionMode;
    if (entry.proc && isLive(entry.state)) entry.proc.setPermissionMode(mode as PermissionMode);
    else this.emit(entry, { t: 'mode', mode });
  }

  async stop(sessionId: string) {
    const entry = this.get(sessionId);
    await entry.proc?.stop();
  }

  /**
   * Answer a Decision component. Native decisions are bound to a pending Claude
   * Code request (permission or question) and are delivered to that process.
   * Other decisions are recorded as human decisions.
   */
  async decide(sessionId: string, componentId: string, input: { selected: string[]; custom?: string; decline?: boolean }) {
    const entry = this.get(sessionId);
    const comp = entry.state.components[componentId];
    if (!comp || comp.type !== 'decision') throw notFound('No such decision');
    const d = comp.payload as DecisionPayload;
    if (d.resolution) throw conflict('This decision was already made');
    const custom = input.custom?.trim() || undefined;
    const valid = new Set(d.options.map((o) => o.id));
    if (input.selected.some((s) => !valid.has(s))) throw badRequest('Unknown option');
    if (!input.decline && !custom && input.selected.length === 0) throw badRequest('Choose an option');
    if (!d.multiSelect && input.selected.length > 1) throw badRequest('Choose one option');

    if (d.binding) return this.decideNative(entry, componentId, d, input.selected, custom, input.decline === true);

    const labels = d.options.filter((o) => input.selected.includes(o.id)).map((o) => o.label);
    const decidedAt = new Date().toISOString();
    const event = {
      version: 1,
      eventId: `factory-${randomUUID()}`,
      sessionId,
      componentId,
      source: { kind: 'factory' },
      timestamp: decidedAt,
      type: 'decision',
      operation: 'update',
      evidence: 'human',
      payload: { resolution: { selected: input.selected, custom, decidedAt, outcome: input.decline ? 'declined' : 'answered' } },
    } as VizEvent;
    // Record the answer in the session's event log too, so a restart replays it
    // instead of asking again. The shared event id makes the replay a no-op now.
    await mkdir(this.opts.eventsDir, { recursive: true, mode: 0o700 });
    await appendFile(join(this.opts.eventsDir, `${sessionId}.jsonl`), `${JSON.stringify(event)}\n`, { mode: 0o600 });
    this.emit(entry, { t: 'viz', event });
    await appendFile(
      join(this.opts.factoryHome, 'decisions.jsonl'),
      `${JSON.stringify({ timestamp: decidedAt, projectId: entry.project.id, sessionId, componentId, question: d.question, selected: labels, custom, declined: input.decline === true })}\n`,
      { mode: 0o600 },
    );
    if (d.deliverToSession && !input.decline) {
      await this.send(sessionId, `Decision: ${d.question}\nAnswer: ${[...labels, custom].filter(Boolean).join('; ')}`);
    }
  }

  private decideNative(entry: Entry, componentId: string, d: DecisionPayload, selected: string[], custom: string | undefined, decline: boolean) {
    const requestId = d.binding!.requestId;
    const item = entry.state.items.find((x): x is Extract<Item, { kind: 'permission' | 'question' }> => (x.kind === 'permission' || x.kind === 'question') && x.id === requestId);
    if (!item || item.status !== 'pending' || !entry.proc) throw conflict('Claude Code is no longer waiting for this answer');

    if (item.kind === 'permission') {
      const choice = selected[0];
      if (decline || custom || choice === 'deny') entry.proc.respondPermission(requestId, { allow: false, message: custom });
      else if (choice === 'allow') entry.proc.respondPermission(requestId, { allow: true });
      else if (choice?.startsWith('suggestion:')) entry.proc.respondPermission(requestId, { allow: true, suggestionIndex: Number(choice.split(':')[1]) });
      else throw badRequest('Choose an option');
      return;
    }

    if (componentId === permissionComponentId(requestId)) throw badRequest('Malformed question component');
    if (decline) {
      entry.proc.respondQuestion(requestId, null);
      return;
    }
    const index = Number(componentId.slice(permissionComponentId(requestId).length + 1));
    const q = item.questions[index];
    if (!q) throw badRequest('Unknown question');
    const labels = selected.map((s) => q.options[Number(s.split(':')[1])]?.label).filter((l): l is string => typeof l === 'string');
    const answer: string | string[] = custom ?? (q.multiSelect ? labels : labels[0]);
    const answers = { ...(entry.partialAnswers.get(requestId) ?? {}), [q.question]: answer };
    entry.partialAnswers.set(requestId, answers);
    this.emitViz(entry, {
      componentId,
      type: 'decision',
      operation: 'update',
      evidence: 'human',
      payload: { resolution: { selected, custom, decidedAt: new Date().toISOString(), outcome: 'answered' } },
    });
    if (item.questions.every((qq) => qq.question in answers)) entry.proc.respondQuestion(requestId, answers);
  }

  /** A running Claude Code process in this project, if any (used for read-only configuration queries). */
  liveProcess(projectId: string): { sessionId: string; proc: ClaudeCodeProcess } | null {
    for (const e of this.entries.values()) {
      if (e.project.id === projectId && e.proc && e.state.process.state === 'live') return { sessionId: e.state.sessionId, proc: e.proc };
    }
    return null;
  }

  /**
   * After the project folder's skills changed: the running sessions in worktrees get their links
   * updated. Skills are picked up while a session runs; commands and agents with its next start.
   */
  async refreshCheckoutDirs(project: Project): Promise<void> {
    const checkouts = new Set<string>();
    for (const e of this.entries.values()) {
      const checkout = e.state.info?.cwd ?? e.checkout;
      if (e.project.id === project.id && e.proc && checkout && checkout !== project.path) checkouts.add(checkout);
    }
    for (const c of checkouts) await this.opts.checkoutDirs?.(project, c, false);
  }

  /** Session states currently in memory for a project: the execution evidence Vactory has seen. */
  projectStates(projectId: string): SessionState[] {
    return [...this.entries.values()].filter((e) => e.project.id === projectId).map((e) => e.state);
  }

  /** Starts a new session with a first message (and files), in a mode chosen for this session (e.g. plan), optionally in a worktree. */
  async startWith(project: Project, text: string, mode?: PermissionMode, attachments: Attachment[] = [], opts: { worktree?: string } = {}): Promise<string> {
    const sessionId = this.create(project, opts);
    if (mode) this.setPermissionMode(sessionId, mode);
    await this.send(sessionId, text, attachments);
    return sessionId;
  }

  async shutdown() {
    await Promise.all([...this.entries.values()].map((e) => e.proc?.stop()));
  }
}

/** What Claude said last: its pending question or request, else its last finished reply. */
function replyOf(state: SessionState): string | undefined {
  const items = [...state.items].reverse();
  const waiting = items.find((i) => (i.kind === 'question' || i.kind === 'permission') && i.status === 'pending');
  if (waiting?.kind === 'question') return waiting.questions[0]?.question;
  if (waiting?.kind === 'permission') return waiting.description ?? `Asks to use ${waiting.toolName}`;
  return items.find((i): i is Extract<Item, { kind: 'text' }> => i.kind === 'text' && !i.streaming)?.text;
}
