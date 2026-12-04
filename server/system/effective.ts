/**
 * The configuration Claude Code itself reports as in effect, via read-only
 * control requests (get_settings, list_permission_rules, get_hooks_listing,
 * mcp_status) and the command list from `initialize`. This is observed
 * evidence, as opposed to what discovery finds declared in files.
 *
 * A running session in the project is reused when there is one. Otherwise a
 * short-lived process is started without saving a transcript — which still
 * runs the person's SessionStart hooks, so it only happens when they ask.
 */
import { randomUUID } from 'node:crypto';
import type { Command, SessionEvent } from '../../shared/session';
import type { ClaudeCodeAdapter, ClaudeCodeProcess, ConfigQuery } from '../claude/adapter';
import type { SessionManager } from '../sessions';

export interface EffectiveConfig {
  capturedAt: string;
  via: 'session' | 'probe';
  sessionId?: string;
  settingSources: string[];
  defaultMode?: string;
  enabledPlugins: string[];
  permissionRules: { behavior: string; source: string; rule: string }[];
  hooks: { event: string; matcher?: string; source: string; sourceLabel?: string; plugin?: string; type: string; command?: string }[];
  mcp: { name: string; status: string; scope?: string; transport?: string; host?: string; tools?: number }[];
  commands: { name: string; source?: string }[];
  errors: string[];
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

export function parseEffective(raw: Partial<Record<ConfigQuery, any>>, commands: Command[]): Omit<EffectiveConfig, 'capturedAt' | 'via' | 'sessionId' | 'errors'> {
  const settings = raw.get_settings ?? {};
  const effective = settings.effective ?? {};
  return {
    settingSources: Array.isArray(settings.sources) ? settings.sources.map((s: any) => String(s?.source)).filter(Boolean) : [],
    defaultMode: str(effective.permissions?.defaultMode),
    enabledPlugins: Object.entries(effective.enabledPlugins ?? {})
      .filter(([, on]) => on === true)
      .map(([k]) => k),
    permissionRules: (raw.list_permission_rules?.state?.rules ?? []).map((r: any) => ({ behavior: String(r.behavior), source: String(r.source), rule: String(r.rule) })),
    hooks: (raw.get_hooks_listing?.hooks ?? []).map((h: any) => ({
      event: String(h.event),
      matcher: str(h.matcher) || undefined,
      source: String(h.source),
      sourceLabel: str(h.sourceLabel),
      plugin: str(h.pluginName),
      type: String(h.type ?? 'command'),
      command: str(h.commandText),
    })),
    // Only names, status and transport: server config (headers, env) is never kept.
    mcp: (raw.mcp_status?.mcpServers ?? []).map((m: any) => ({
      name: String(m.name),
      status: String(m.status),
      scope: str(m.scope),
      transport: str(m.transport),
      host: str(m.urlHost),
      tools: Array.isArray(m.tools) ? m.tools.length : undefined,
    })),
    commands: commands.map((c) => ({ name: c.name, source: /\(([^()]+)\)\s*$/.exec(c.description)?.[1] })),
  };
}

const QUERIES: ConfigQuery[] = ['get_settings', 'list_permission_rules', 'get_hooks_listing', 'mcp_status'];

async function queryAll(proc: ClaudeCodeProcess, errors: string[]) {
  const raw: Partial<Record<ConfigQuery, unknown>> = {};
  for (const q of QUERIES) {
    try {
      raw[q] = await proc.query(q);
    } catch (err) {
      errors.push(`${q}: ${(err as Error).message}`);
    }
  }
  return raw;
}

export async function captureEffective(opts: { adapter: ClaudeCodeAdapter; manager: SessionManager; projectId: string; cwd: string; allowProbe: boolean }): Promise<EffectiveConfig | null> {
  const errors: string[] = [];
  const live = opts.manager.liveProcess(opts.projectId);
  if (live) {
    const raw = await queryAll(live.proc, errors);
    const commands = opts.manager.get(live.sessionId).state.commands;
    return { capturedAt: new Date().toISOString(), via: 'session', sessionId: live.sessionId, ...parseEffective(raw, commands), errors };
  }
  if (!opts.allowProbe) return null;

  let commands: Command[] = [];
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => (resolveReady = r));
  const onEvent = (e: SessionEvent) => {
    if (e.t === 'commands') {
      commands = e.commands;
      resolveReady();
    }
    if (e.t === 'process' && e.state === 'exited') resolveReady();
  };
  const proc = opts.adapter.start({ cwd: opts.cwd, sessionId: randomUUID(), resume: false, ephemeral: true }, onEvent);
  try {
    await Promise.race([ready, new Promise((r) => setTimeout(r, 30_000).unref())]);
    const raw = await queryAll(proc, errors);
    return { capturedAt: new Date().toISOString(), via: 'probe', ...parseEffective(raw, commands), errors };
  } finally {
    await proc.stop();
  }
}
