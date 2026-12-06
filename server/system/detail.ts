/**
 * Everything Vactory can say about one production artifact, each statement
 * tagged with how it is known:
 *   declared  — written explicitly in a source file (imports, links, mentions)
 *   observed  — seen in execution (session activity, or reported by Claude Code)
 *   unknown   — could not be determined; shown as such, never guessed
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Item, SessionState } from '../../shared/session';
import { reportedStatus } from '../../shared/system';
import { isInside } from '../paths';
import type { Artifact, Inventory } from './discovery';
import { importsIn, redact, tildify } from './discovery';
import type { EffectiveConfig } from './effective';

export interface Relationship {
  direction: 'out' | 'in';
  how: string; // "imports", "links to", "mentions", "runs", "defines", "is mentioned by"
  label: string;
  artifactId?: string;
  path?: string;
  evidence: 'declared' | 'observed';
}
export interface ObservedUse {
  sessionId: string;
  sessionTitle?: string;
  at: string;
  what: string;
  outcome?: 'ok' | 'warning' | 'error';
}
export interface ProcedureStep {
  label: string;
  value?: string;
  basis: 'declared' | 'observed' | 'unknown';
}
export interface ArtifactDetail {
  artifact: Artifact;
  source?: { text: string; format: 'markdown' | 'json' | 'text'; redacted: boolean; truncated: boolean };
  files: { name: string; path: string; referenced: boolean }[];
  relationships: Relationship[];
  observed: ObservedUse[];
  /** Whether Claude Code reported this artifact as in effect, from the last configuration read. */
  reported?: { status: 'reported' | 'not-reported'; detail: string; capturedAt: string };
  procedure?: { shape: string; steps: ProcedureStep[] };
}

const MAX_SOURCE = 512 * 1024;
const MD_KINDS = new Set(['claude-md', 'rule', 'skill', 'command', 'agent', 'spec']);
const HOME = homedir();

async function readText(path: string): Promise<{ text: string; truncated: boolean } | null> {
  try {
    const st = await stat(path);
    if (!st.isFile()) return null;
    const text = await readFile(path, 'utf8');
    return text.length > MAX_SOURCE ? { text: text.slice(0, MAX_SOURCE), truncated: true } : { text, truncated: false };
  } catch {
    return null;
  }
}

const textCache = new Map<string, { mtime: number; text: string }>();
async function cachedText(path: string): Promise<string | null> {
  const st = await stat(path).catch(() => null);
  if (!st?.isFile() || st.size > MAX_SOURCE) return null;
  const hit = textCache.get(path);
  if (hit && hit.mtime === st.mtimeMs) return hit.text;
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text != null) textCache.set(path, { mtime: st.mtimeMs, text });
  return text;
}

const plainName = (a: Artifact) => a.name.replace(/^\//, '');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Explicit mention of a skill/command/agent: "/name", `name`, or a distinctive hyphenated name as a whole word. */
function mentions(text: string, target: Artifact): boolean {
  const name = plainName(target);
  if (name.length < 3) return false;
  const n = escape(name);
  if (new RegExp(`(^|[\\s(\`"'])/${n}(?![\\w-])`).test(text)) return true;
  if (new RegExp(`\`${n}\``).test(text)) return true;
  return /[-:]/.test(name) && new RegExp(`(^|[^\\w/-])${n}(?![\\w-])`).test(text);
}

/** Files a Markdown artifact points to explicitly: @imports (CLAUDE.md only) and relative Markdown links to existing files. */
async function fileRefs(a: Artifact, text: string, inv: Inventory): Promise<{ how: 'imports' | 'links to'; ref: string; abs: string }[]> {
  if (!a.path) return [];
  const refs: { how: 'imports' | 'links to'; ref: string; abs: string }[] = [];
  if (a.kind === 'claude-md') {
    for (const ref of importsIn(text)) refs.push({ how: 'imports', ref, abs: ref.startsWith('~/') ? join(HOME, ref.slice(2)) : resolve(dirname(a.path), ref) });
  }
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const ref = m[1].split('#')[0];
    if (!ref || /^[a-z]+:/i.test(ref)) continue;
    const abs = resolve(dirname(a.path), ref);
    if (!inv.roots.some((r) => isInside(r, abs))) continue;
    if (!(await stat(abs).then((s) => s.isFile(), () => false))) continue;
    refs.push({ how: 'links to', ref, abs });
  }
  return refs;
}

function expandHookPath(token: string, a: Artifact, projectRoot: string): string | null {
  let t = token.replace(/^["']|["']$/g, '');
  t = t.replace(/^\$HOME|^\$\{HOME\}|^~(?=\/)/, HOME).replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, projectRoot);
  if (a.scope === 'plugin' && a.path) t = t.replace(/\$\{?CLAUDE_PLUGIN_ROOT\}?/g, resolve(dirname(a.path), '..'));
  if (/\$/.test(t)) return null;
  return isAbsolute(t) ? t : null;
}

export async function artifactDetail(
  a: Artifact,
  inv: Inventory,
  ctx: { states: SessionState[]; effective: EffectiveConfig | null },
): Promise<ArtifactDetail> {
  const detail: ArtifactDetail = { artifact: a, files: [], relationships: [], observed: [] };
  const byPath = new Map(inv.artifacts.filter((x) => x.path).map((x) => [x.path!, x]));

  // ---------------------------------------------------------------- source
  let text: string | null = null;
  if (a.kind === 'hook' && a.hook) {
    detail.source = { text: JSON.stringify(redact({ [a.hook.event]: [{ matcher: a.hook.matcher, hooks: [{ type: a.hook.type, command: a.hook.command, timeout: a.hook.timeout }] }] }), null, 2), format: 'json', redacted: true, truncated: false };
  } else if (a.kind === 'mcp-server' && !a.readable) {
    detail.source = { text: JSON.stringify(a.redactedConfig ?? {}, null, 2), format: 'json', redacted: true, truncated: false };
  } else if (a.path && a.readable) {
    const r = await readText(a.path);
    if (r) {
      if (a.path.endsWith('.json')) {
        try {
          let json = JSON.parse(r.text);
          if (a.kind === 'mcp-server') json = (json.mcpServers ?? json)[a.name];
          detail.source = { text: JSON.stringify(redact(json), null, 2), format: 'json', redacted: true, truncated: r.truncated };
        } catch {
          detail.source = { text: '(This file is not valid JSON.)', format: 'text', redacted: false, truncated: false };
        }
      } else {
        text = r.text;
        detail.source = { text: r.text, format: /\.mdx?$/i.test(a.path) ? 'markdown' : 'text', redacted: false, truncated: r.truncated };
      }
    }
  }

  // ---------------------------------------------------------------- supporting files
  if (a.dir && (a.kind === 'skill' || a.kind === 'plugin')) {
    const walk = async (d: string, depth: number): Promise<void> => {
      if (depth > 2 || detail.files.length >= 60) return;
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.isFile() && p !== a.path) detail.files.push({ name: relative(a.dir!, p), path: p, referenced: !!text && text.includes(relative(a.dir!, p)) });
      }
    };
    await walk(a.dir, 0);
  }

  // ---------------------------------------------------------------- declared relationships (outgoing)
  const rel = (r: Relationship) => {
    if (!detail.relationships.some((x) => x.how === r.how && x.label === r.label && x.direction === r.direction)) detail.relationships.push(r);
  };
  if (text && MD_KINDS.has(a.kind) && a.path) {
    for (const r of await fileRefs(a, text, inv)) {
      rel({ direction: 'out', how: r.how, label: r.how === 'imports' ? r.ref : tildify(r.abs).replace(inv.projectRoot + sep, ''), path: r.abs, artifactId: byPath.get(r.abs)?.id, evidence: 'declared' });
    }
    for (const other of inv.artifacts) {
      if (other.id === a.id || !['skill', 'command', 'agent'].includes(other.kind)) continue;
      if (mentions(text, other)) rel({ direction: 'out', how: 'mentions', label: `${other.kind === 'agent' ? 'agent ' : ''}${other.name}`, artifactId: other.id, evidence: 'declared' });
    }
  }
  if (a.kind === 'hook' && a.hook?.command) {
    for (const token of a.hook.command.split(/\s+/)) {
      const p = expandHookPath(token, a, inv.projectRoot);
      if (p && (await stat(p).then((s) => s.isFile(), () => false))) rel({ direction: 'out', how: 'runs', label: tildify(p), path: p, artifactId: byPath.get(p)?.id, evidence: 'declared' });
    }
  }
  if (a.kind === 'settings' && a.path) {
    for (const h of inv.artifacts.filter((x) => x.kind === 'hook' && x.path === a.path)) rel({ direction: 'out', how: 'defines', label: `hook ${h.name}`, artifactId: h.id, evidence: 'declared' });
  }
  if (a.kind === 'plugin' && a.dir) {
    for (const c of inv.artifacts.filter((x) => x.id !== a.id && x.path && isInside(a.dir!, x.path))) rel({ direction: 'out', how: 'provides', label: `${c.kind} ${c.name}`, artifactId: c.id, evidence: 'declared' });
  }

  // ---------------------------------------------------------------- declared relationships (incoming)
  // The mirror of the outgoing rules above, so a relationship reads the same from either end.
  for (const other of inv.artifacts) {
    if (other.id === a.id || !MD_KINDS.has(other.kind) || !other.path || !other.readable) continue;
    const t = await cachedText(other.path);
    if (!t) continue;
    const label = other.displayPath ?? other.name;
    if (['skill', 'command', 'agent'].includes(a.kind) && mentions(t, a)) rel({ direction: 'in', how: 'is mentioned by', label, artifactId: other.id, evidence: 'declared' });
    if (a.path) {
      for (const r of await fileRefs(other, t, inv)) {
        if (r.abs === a.path) rel({ direction: 'in', how: r.how === 'imports' ? 'is imported by' : 'is linked from', label, artifactId: other.id, evidence: 'declared' });
      }
    }
  }

  // ---------------------------------------------------------------- observed use in sessions
  detail.observed = observedUse(a, ctx.states);
  // Hook runs are reported per event, not per hook, so they are not attributed to this artifact.
  if (a.kind !== 'hook') {
    for (const sessionId of [...new Set(detail.observed.map((o) => o.sessionId))].slice(0, 5)) {
      const o = detail.observed.find((x) => x.sessionId === sessionId)!;
      rel({ direction: 'in', how: 'was used in session', label: o.sessionTitle ?? sessionId.slice(0, 8), evidence: 'observed' });
    }
  }

  // ---------------------------------------------------------------- reported by Claude Code
  if (ctx.effective) detail.reported = reportedStatus(a, ctx.effective);

  // ---------------------------------------------------------------- procedure
  detail.procedure = procedure(a, text, detail.observed);
  return detail;
}

function observedUse(a: Artifact, states: SessionState[]): ObservedUse[] {
  const out: ObservedUse[] = [];
  const name = plainName(a);
  const mcpPrefix = `mcp__${a.name.replace(/[^A-Za-z0-9]/g, '_')}__`;
  for (const s of states) {
    for (const it of s.items) {
      if ((a.kind === 'skill' || a.kind === 'command') && it.kind === 'user' && new RegExp(`^/${escape(name)}(\\s|$)`).test(it.text)) out.push({ sessionId: s.sessionId, sessionTitle: s.title, at: it.ts, what: `You ran ${it.text.slice(0, 80)}` });
      if (it.kind !== 'tool') continue;
      const input = (it.input ?? {}) as Record<string, unknown>;
      if ((a.kind === 'skill' || a.kind === 'command') && it.name === 'Skill' && (input.skill === name || input.command === name || String(input.skill ?? '').endsWith(`:${name}`))) out.push({ sessionId: s.sessionId, sessionTitle: s.title, at: it.ts, what: 'Claude used this skill', outcome: toolOutcome(it) });
      if (a.kind === 'agent' && (it.name === 'Task' || it.name === 'Agent') && input.subagent_type === name) out.push({ sessionId: s.sessionId, sessionTitle: s.title, at: it.ts, what: 'Claude delegated to this agent', outcome: toolOutcome(it) });
      if (a.kind === 'mcp-server' && it.name.startsWith(mcpPrefix)) out.push({ sessionId: s.sessionId, sessionTitle: s.title, at: it.ts, what: `Called ${it.name.slice(mcpPrefix.length)}`, outcome: toolOutcome(it) });
    }
    if (a.kind === 'hook' && a.hook) {
      for (const e of s.activity) {
        if (e.kind !== 'hook' || !e.label.startsWith(a.hook.event)) continue;
        out.push({ sessionId: s.sessionId, sessionTitle: s.title, at: e.ts, what: `${e.label} ran (a ${a.hook.event} hook; Claude Code does not report which one)`, outcome: e.level === 'info' ? 'ok' : e.level === 'warning' ? 'warning' : 'error' });
      }
    }
  }
  return out.sort((x, y) => y.at.localeCompare(x.at)).slice(0, 20);
}

/** Skills a session used, as observed: ones the person ran with /name, and ones Claude ran through the Skill tool. */
export function skillsUsedIn(s: SessionState): string[] {
  const used = new Set<string>();
  for (const it of s.items) {
    if (it.kind === 'user') {
      const m = /^\/([\w:.-]+)(\s|$)/.exec(it.text);
      if (m) used.add(m[1]);
    }
    if (it.kind === 'tool' && it.name === 'Skill') {
      const input = (it.input ?? {}) as Record<string, unknown>;
      const name = input.skill ?? input.command;
      if (typeof name === 'string') used.add(name);
    }
  }
  return [...used];
}

function toolOutcome(t: Extract<Item, { kind: 'tool' }>): ObservedUse['outcome'] {
  return t.status === 'success' ? 'ok' : t.status === 'error' ? 'error' : t.status === 'denied' ? 'warning' : undefined;
}

function procedure(a: Artifact, text: string | null, observed: ObservedUse[]): ArtifactDetail['procedure'] {
  if (a.kind === 'hook' && a.hook) {
    const runs = observed.length;
    const problems = observed.filter((o) => o.outcome !== 'ok').length;
    return {
      shape: 'Trigger → Hook action → Result',
      steps: [
        { label: 'Trigger', value: `${a.hook.event}${a.hook.matcher ? ` for ${a.hook.matcher}` : ''}`, basis: 'declared' },
        { label: 'Hook action', value: a.hook.command ?? a.hook.type, basis: 'declared' },
        runs
          ? { label: 'Result', value: `${a.hook.event} hooks ran ${runs} time${runs > 1 ? 's' : ''} in sessions Vactory saw${problems ? `; ${problems} did not succeed` : ''}`, basis: 'observed' }
          : { label: 'Result', value: 'Unknown — depends on what the command does and its exit code', basis: 'unknown' },
      ],
    };
  }
  if (!['skill', 'command', 'agent'].includes(a.kind) || !text) return undefined;
  const body = text.replace(/^---[\s\S]*?---/, '');
  const fact = (l: string) => a.facts.find((f) => f.label === l)?.value;
  const input = fact('Arguments') ?? fact('When to use') ?? (/\$ARGUMENTS/.test(body) ? 'Takes arguments ($ARGUMENTS)' : a.description);
  const ordered = [...body.matchAll(/^\d+\.\s+(.+)$/gm)].map((m) => clean(m[1])).slice(0, 6);
  const headings = [...body.matchAll(/^#{2,3}\s+(.+)$/gm)].map((m) => clean(m[1]));
  const steps = ordered.length ? ordered : headings.slice(0, 6);
  const verification = headings.find((h) => /verif|test|check|validat/i.test(h)) ?? body.split('\n').map(clean).find((l) => /\b(verify|run (the )?(tests|specs)|rspec|test suite|assert)\b/i.test(l));
  const output = headings.find((h) => /output|deliverable|report|result|return|summary|respond/i.test(h));
  return {
    shape: 'Input → Procedure → Verification → Output',
    steps: [
      input ? { label: 'Input', value: input, basis: 'declared' } : { label: 'Input', basis: 'unknown' },
      steps.length ? { label: 'Procedure', value: steps.join('\n'), basis: 'declared' } : { label: 'Procedure', basis: 'unknown' },
      verification ? { label: 'Verification', value: verification.slice(0, 200), basis: 'declared' } : { label: 'Verification', value: 'The procedure does not mention a verification step', basis: 'unknown' },
      output ? { label: 'Output', value: output, basis: 'declared' } : { label: 'Output', basis: 'unknown' },
    ],
  };
}

const clean = (s: string) => s.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);

/** A supporting file may be read only if it is in the artifact's own directory or explicitly referenced by it. */
export function supportingFileAllowed(d: ArtifactDetail, path: string): boolean {
  if (d.artifact.dir && isInside(d.artifact.dir, path)) return true;
  return d.relationships.some((r) => r.direction === 'out' && r.path === path);
}
