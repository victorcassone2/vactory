/**
 * Derives visualization-protocol components from native Claude Code events.
 *
 * Everything produced here is grounded in an observed event (a control request,
 * a tool result, a process exit, a turn result). Nothing is inferred about
 * which development workflow is being followed.
 *
 * - Pending permission requests and questions → Decision components bound to
 *   the real Claude Code request, so answering one delivers to the session.
 * - Failures Claude keeps working through → one quiet abnormality per turn,
 *   marked as not requiring the person.
 * - Turn errors and unexpected process exits → abnormalities that do.
 */
import type { AbnormalityPayload, DecisionPayload, VizEvent } from '../shared/protocol';
import type { Item, SessionEvent, SessionState } from '../shared/session';

const SOURCE = { kind: 'claude-code' } as const;

export function permissionQuestion(toolName: string, input: any): { question: string; context?: string; format: 'text' | 'code' | 'markdown' } {
  if (toolName === 'Bash' && typeof input?.command === 'string') {
    return { question: input.description ? `Allow Claude to run: ${input.description}?` : 'Allow Claude to run this command?', context: input.command, format: 'code' };
  }
  if (toolName === 'ExitPlanMode' && typeof input?.plan === 'string') {
    return { question: 'Approve this plan?', context: input.plan, format: 'markdown' };
  }
  const path = input?.file_path ?? input?.notebook_path ?? input?.path;
  if (typeof path === 'string') return { question: `Allow Claude to use ${toolName} on this file?`, context: path, format: 'code' };
  if (typeof input?.url === 'string') return { question: `Allow Claude to use ${toolName}?`, context: input.url, format: 'code' };
  const json = JSON.stringify(input ?? {}, null, 2);
  return { question: `Allow Claude to use ${toolName}?`, context: json === '{}' ? undefined : json, format: 'code' };
}

/** Human-readable label for a Claude Code permission suggestion. */
export function suggestionLabel(s: any): string {
  const where =
    s?.destination === 'session'
      ? 'for this session'
      : s?.destination === 'localSettings'
        ? 'in this project (saved to .claude/settings.local.json)'
        : s?.destination === 'projectSettings'
          ? 'in this project (saved to .claude/settings.json)'
          : s?.destination === 'userSettings'
            ? 'everywhere (saved to ~/.claude/settings.json)'
            : '';
  if (s?.type === 'addRules' && Array.isArray(s.rules)) {
    const rules = s.rules.map((r: any) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)).join(', ');
    return `Always allow ${rules} ${where}`.trim();
  }
  if (s?.type === 'setMode') return `Switch to ${s.mode} mode ${where}`.trim();
  if (s?.type === 'addDirectories') return `Allow access to ${(s.directories ?? []).join(', ')} ${where}`.trim();
  return `Apply suggested permission ${where}`.trim();
}

export function questionComponentId(requestId: string, index: number) {
  return `request:${requestId}:${index}`;
}
export function permissionComponentId(requestId: string) {
  return `request:${requestId}`;
}

export class NativeVisualizer {
  private counter = 0;
  private turn = 0;
  private handling: { kind: string; label: string; ref?: string }[] = [];
  private openTurnError = false;
  private openExit = false;

  constructor(private readonly sessionId: string) {}

  private ev(partial: Omit<VizEvent, 'version' | 'eventId' | 'sessionId' | 'source'>): VizEvent {
    return {
      version: 1,
      eventId: `native-${this.sessionId}-${Date.now()}-${++this.counter}`,
      sessionId: this.sessionId,
      source: SOURCE,
      timestamp: new Date().toISOString(),
      ...partial,
    } as VizEvent;
  }

  private abnormality(componentId: string, payload: AbnormalityPayload): VizEvent {
    return this.ev({ componentId, type: 'abnormality', operation: 'create', evidence: 'observed', payload });
  }

  private handlingEvent(resolved: boolean): VizEvent {
    const errors = this.handling.filter((h) => h.kind === 'error').length;
    const blocked = this.handling.length - errors;
    const parts = [errors && `${errors} failed tool call${errors > 1 ? 's' : ''}`, blocked && `${blocked} blocked action${blocked > 1 ? 's' : ''}`].filter(Boolean);
    return this.abnormality(`turn-${this.turn}-handling`, {
      title: resolved ? `Claude continued past ${parts.join(' and ')}` : `Claude is working through ${parts.join(' and ')}`,
      severity: 'info',
      requiresHuman: false,
      resolved,
      evidence: this.handling.slice(-5).map((h) => ({ label: h.label, ref: h.ref ? { kind: 'tool' as const, id: h.ref } : undefined })),
    });
  }

  /** Called after each event has been reduced into `state`. */
  derive(e: SessionEvent, state: SessionState): VizEvent[] {
    const out: VizEvent[] = [];
    switch (e.t) {
      case 'permission_request': {
        const q = permissionQuestion(e.toolName, e.input);
        const payload: DecisionPayload = {
          question: q.question,
          context: q.context,
          contextFormat: q.format,
          options: [
            { id: 'allow', label: e.toolName === 'ExitPlanMode' ? 'Approve' : 'Allow once' },
            ...e.suggestions.map((s, i) => ({ id: `suggestion:${i}`, label: suggestionLabel(s) })),
            { id: 'deny', label: e.toolName === 'ExitPlanMode' ? 'Keep planning' : 'Deny' },
          ],
          multiSelect: false,
          allowCustom: true, // a custom response denies with feedback, like the terminal
          binding: { kind: 'claude-code-request', requestId: e.requestId },
        };
        out.push(this.ev({ componentId: permissionComponentId(e.requestId), type: 'decision', operation: 'create', evidence: 'observed', payload }));
        break;
      }
      case 'question_request':
        e.questions.forEach((q, i) => {
          const payload: DecisionPayload = {
            question: q.question,
            context: e.questions.length > 1 ? `Question ${i + 1} of ${e.questions.length}${q.header ? ` · ${q.header}` : ''}` : q.header,
            options: q.options.map((o, j) => ({ id: `option:${j}`, label: o.label, description: o.description })),
            multiSelect: q.multiSelect === true,
            allowCustom: true,
            binding: { kind: 'claude-code-request', requestId: e.requestId },
          };
          out.push(this.ev({ componentId: questionComponentId(e.requestId, i), type: 'decision', operation: 'create', evidence: 'observed', payload }));
        });
        break;
      case 'request_resolved': {
        const ids = Object.keys(state.components).filter((id) => id === permissionComponentId(e.requestId) || id.startsWith(`${permissionComponentId(e.requestId)}:`));
        for (const componentId of ids) {
          const c = state.components[componentId];
          const prev = c.payload as DecisionPayload;
          if (prev.resolution) continue;
          const outcome = e.outcome === 'cancelled' ? 'cancelled' : e.outcome === 'declined' || e.outcome === 'denied' ? 'declined' : 'answered';
          out.push(
            this.ev({
              componentId,
              type: 'decision',
              operation: 'update',
              evidence: e.outcome === 'cancelled' ? 'observed' : 'human',
              payload: { resolution: { selected: [e.outcome], custom: e.note, decidedAt: e.ts, outcome } },
            }),
          );
        }
        break;
      }
      case 'tool_result':
        if (e.isError && state.cli !== 'idle') {
          const tool = state.items.find((x): x is Extract<Item, { kind: 'tool' }> => x.kind === 'tool' && x.id === e.toolUseId);
          if (tool && tool.status !== 'denied') {
            this.handling.push({ kind: 'error', label: `${tool.name}: ${firstLine(e.text)}`, ref: tool.id });
            out.push(this.handlingEvent(false));
          }
        }
        break;
      case 'permission_denied':
        this.handling.push({ kind: 'blocked', label: `Blocked by permission rules: ${firstLine(e.message)}`, ref: e.toolUseId });
        out.push(this.handlingEvent(false));
        break;
      case 'activity':
        if (e.entry.kind === 'hook' && e.entry.level !== 'info' && state.cli !== 'idle') {
          this.handling.push({ kind: 'blocked', label: `Hook: ${e.entry.label}` });
          out.push(this.handlingEvent(false));
        }
        break;
      case 'result': {
        const turn = state.lastTurn;
        if (this.handling.length) out.push(this.handlingEvent(true));
        if (turn?.isError) {
          this.openTurnError = true;
          out.push(
            this.abnormality(`turn-error`, {
              title: 'The last turn ended with an error',
              expected: 'Claude Code finishes the turn normally',
              actual: `Result: ${turn.subtype}`,
              evidence: turn.text ? [{ label: 'Error reported by Claude Code', content: turn.text }] : undefined,
              severity: 'critical',
              requiresHuman: true,
              resolved: false,
              nextAction: { label: 'Review the error, then retry or rephrase your request' },
            }),
          );
        } else if (this.openTurnError && turn && !turn.interrupted) {
          this.openTurnError = false;
          out.push(this.ev({ componentId: 'turn-error', type: 'abnormality', operation: 'update', payload: { resolved: true } }));
        }
        this.handling = [];
        this.turn++;
        break;
      }
      case 'process':
        if (e.state === 'exited' && !e.expected) {
          this.openExit = true;
          const stderr = [...state.activity].reverse().find((a) => a.kind === 'process' && a.level === 'error');
          out.push(
            this.abnormality('process-exit', {
              title: 'Claude Code stopped unexpectedly',
              expected: 'The Claude Code process stays running between turns',
              actual: e.signal ? `Terminated by signal ${e.signal}` : `Exited with code ${e.code}`,
              evidence: stderr?.detail ? [{ label: 'stderr', content: stderr.detail }] : undefined,
              severity: 'critical',
              requiresHuman: true,
              resolved: false,
              nextAction: { label: 'Send a message to resume the session', description: 'Vactory restarts Claude Code with --resume; the conversation is preserved by Claude Code.' },
            }),
          );
        } else if (e.state === 'live' && this.openExit) {
          this.openExit = false;
          out.push(this.ev({ componentId: 'process-exit', type: 'abnormality', operation: 'update', payload: { resolved: true } }));
        }
        break;
    }
    return out;
  }
}

function firstLine(s: string) {
  const line = s.split('\n').find((l) => l.trim()) ?? '';
  return line.length > 140 ? `${line.slice(0, 140)}…` : line;
}
