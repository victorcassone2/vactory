/**
 * Factory visualization protocol, version 1.
 *
 * A small, versioned event format that lets any producer (Claude Code itself,
 * hooks, skills, test runners, scripts) describe *visual components* without
 * knowing anything about Factory's UI. Producers emit events; Factory reduces
 * them into components keyed by `componentId`, so an `update` changes an
 * existing card instead of appending a new one.
 *
 * This module is framework-independent: no React, no Node APIs.
 */
import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

/** Where a piece of information came from, in terms of how much to trust it. */
export const Evidence = z.enum([
  'observed', // derived from an actual command result, exit code, file, or process event
  'agent-reported', // Claude (or another agent) said so; not independently verified
  'inferred', // Factory or a script deduced it from other signals
  'human', // a decision or statement made by the person using Factory
  'unknown',
]);
export type Evidence = z.infer<typeof Evidence>;

export const Source = z.object({
  kind: z.string().min(1).max(64), // e.g. "claude-code", "test-runner", "hook", "script"
  name: z.string().min(1).max(128).optional(), // e.g. "rspec", "pre-commit"
});
export type Source = z.infer<typeof Source>;

const id = z.string().min(1).max(200);
const text = (max = 4000) => z.string().max(max);

// ---------------------------------------------------------------- payloads

export const ItemStatus = z.enum(['pending', 'running', 'passed', 'failed', 'blocked', 'unknown']);
export type ItemStatus = z.infer<typeof ItemStatus>;

const ChecklistItem = z.object({
  id,
  label: text(500),
  status: ItemStatus,
  detail: text().optional(),
  evidence: Evidence.optional(),
});
export const ChecklistPayload = z.object({
  title: text(200),
  items: z.array(ChecklistItem).max(500),
});
/** In an update, items are upserted by id and every other field is optional. */
const ChecklistUpdate = z.object({
  title: text(200).optional(),
  items: z.array(ChecklistItem.partial().required({ id: true })).max(500).optional(),
});

const ComparisonItem = z.object({
  id,
  label: text(200),
  content: text(20000),
  format: z.enum(['text', 'markdown', 'code']).default('text'),
  language: z.string().max(40).optional(),
  tone: z.enum(['neutral', 'positive', 'negative']).optional(),
});
export const ComparisonPayload = z.object({
  title: text(200),
  description: text().optional(),
  items: z.array(ComparisonItem).min(2).max(6),
});

const DecisionOption = z.object({
  id,
  label: text(200),
  description: text().optional(), // implications of choosing this option
  recommended: z.boolean().optional(),
});
export const DecisionBinding = z.object({
  kind: z.literal('claude-code-request'),
  requestId: id,
});
export const DecisionResolution = z.object({
  selected: z.array(z.string()),
  custom: text().optional(),
  decidedAt: z.string(),
  outcome: z.enum(['answered', 'declined', 'cancelled']).default('answered'),
});
export const DecisionPayload = z.object({
  question: text(1000),
  context: text(20000).optional(),
  contextFormat: z.enum(['text', 'markdown', 'code']).optional(),
  options: z.array(DecisionOption).max(10),
  multiSelect: z.boolean().default(false),
  allowCustom: z.boolean().default(false),
  /**
   * When set, the answer is delivered to a real pending Claude Code request.
   * Only Factory's native Claude Code source may set this (see sanitizeExternal).
   */
  binding: DecisionBinding.optional(),
  /** When true and unbound, the answer is also sent to Claude as a message. */
  deliverToSession: z.boolean().optional(),
  resolution: DecisionResolution.optional(),
});

const EvidenceItem = z.object({
  label: text(200),
  content: text(20000).optional(),
  ref: z.object({ kind: z.enum(['tool', 'message', 'file', 'event']), id }).optional(),
});
export const Severity = z.enum(['info', 'warning', 'critical']);
export const AbnormalityPayload = z.object({
  title: text(300), // what happened
  expected: text().optional(),
  actual: text().optional(),
  evidence: z.array(EvidenceItem).max(20).optional(),
  severity: Severity,
  /** false: Claude (or the system) is handling it; true: needs the person. */
  requiresHuman: z.boolean(),
  resolved: z.boolean().default(false),
  nextAction: z.object({ label: text(200), description: text().optional() }).optional(),
});

export const ArtifactPayload = z.object({
  path: z.string().min(1).max(4096), // relative to the project root, or absolute inside it
  title: text(200).optional(),
  kind: z.enum(['specification', 'report', 'test-output', 'other']).default('other'),
  description: text().optional(),
});

export const PAYLOADS = {
  checklist: { full: ChecklistPayload, update: ChecklistUpdate },
  comparison: { full: ComparisonPayload, update: ComparisonPayload.partial() },
  decision: { full: DecisionPayload, update: DecisionPayload.partial() },
  abnormality: { full: AbnormalityPayload, update: AbnormalityPayload.partial() },
  artifact: { full: ArtifactPayload, update: ArtifactPayload.partial() },
} as const;

export type ComponentType = keyof typeof PAYLOADS;
export const COMPONENT_TYPES = Object.keys(PAYLOADS) as ComponentType[];

export type ChecklistPayload = z.infer<typeof ChecklistPayload>;
export type ComparisonPayload = z.infer<typeof ComparisonPayload>;
export type DecisionPayload = z.infer<typeof DecisionPayload>;
export type AbnormalityPayload = z.infer<typeof AbnormalityPayload>;
export type ArtifactPayload = z.infer<typeof ArtifactPayload>;
export type DecisionResolution = z.infer<typeof DecisionResolution>;

export interface PayloadByType {
  checklist: ChecklistPayload;
  comparison: ComparisonPayload;
  decision: DecisionPayload;
  abnormality: AbnormalityPayload;
  artifact: ArtifactPayload;
}

// ---------------------------------------------------------------- envelope

const Envelope = z.object({
  version: z.literal(PROTOCOL_VERSION),
  eventId: id,
  sessionId: id,
  componentId: id,
  timestamp: z.string().max(64).optional(),
  source: Source,
  evidence: Evidence.optional(),
  type: z.enum(COMPONENT_TYPES as [ComponentType, ...ComponentType[]]),
  operation: z.enum(['create', 'update', 'remove']),
  payload: z.unknown().optional(),
});

interface EnvelopeBase {
  version: 1;
  eventId: string;
  sessionId: string;
  componentId: string;
  timestamp?: string;
  source: Source;
  evidence?: Evidence;
}

/** A validated visualization event: a discriminated union on `type` and `operation`. */
export type VizEvent = {
  [T in ComponentType]:
    | (EnvelopeBase & { type: T; operation: 'create'; payload: PayloadByType[T] })
    | (EnvelopeBase & { type: T; operation: 'update'; payload: Partial<PayloadByType[T]> })
    | (EnvelopeBase & { type: T; operation: 'remove'; payload?: undefined });
}[ComponentType];

export type ParseResult = { ok: true; event: VizEvent } | { ok: false; error: string };

function formatZodError(err: z.ZodError): string {
  return err.issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}

/** Validate an untrusted value (e.g. a parsed JSONL line) as a visualization event. */
export function parseVizEvent(raw: unknown): ParseResult {
  const env = Envelope.safeParse(raw);
  if (!env.success) return { ok: false, error: formatZodError(env.error) };
  const e = env.data;
  if (e.operation === 'remove') {
    const { payload: _ignored, ...rest } = e;
    return { ok: true, event: rest as VizEvent };
  }
  const schema = e.operation === 'create' ? PAYLOADS[e.type].full : PAYLOADS[e.type].update;
  const payload = schema.safeParse(e.payload ?? {});
  if (!payload.success) return { ok: false, error: `payload: ${formatZodError(payload.error)}` };
  return { ok: true, event: { ...e, payload: payload.data } as VizEvent };
}

/**
 * External producers must not be able to impersonate Claude Code: they cannot
 * bind a decision to a native pending request, and cannot claim the native source.
 */
export function sanitizeExternal(event: VizEvent): VizEvent {
  let e = event;
  if (e.source.kind === 'claude-code') e = { ...e, source: { ...e.source, kind: 'external' } };
  if (e.type === 'decision' && e.payload && 'binding' in e.payload && e.payload.binding) {
    const { binding: _drop, ...payload } = e.payload;
    e = { ...e, payload } as VizEvent;
  }
  return e;
}

// ---------------------------------------------------------------- reducer

export interface VizComponent<T extends ComponentType = ComponentType> {
  id: string;
  type: T;
  payload: PayloadByType[T];
  source: Source;
  evidence: Evidence;
  createdAt: string;
  updatedAt: string;
  lastEventId: string;
}

export type ComponentMap = Record<string, VizComponent>;

function mergeChecklist(prev: ChecklistPayload, upd: Partial<ChecklistPayload>): ChecklistPayload {
  const items = [...prev.items];
  for (const u of (upd.items ?? []) as Array<Partial<ChecklistPayload['items'][number]> & { id: string }>) {
    const i = items.findIndex((x) => x.id === u.id);
    if (i >= 0) items[i] = { ...items[i], ...stripUndefined(u) };
    else items.push({ label: u.id, status: 'unknown', ...stripUndefined(u) } as ChecklistPayload['items'][number]);
  }
  return { ...prev, ...stripUndefined({ title: upd.title }), items };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Apply one event to a component map. Pure: returns a new map, never mutates.
 * - create: creates or replaces the component
 * - update: merges into an existing component (checklist items upsert by id);
 *           if the component does not exist, the update is applied as a create
 *           when the merged payload is complete, and ignored otherwise
 * - remove: deletes the component
 */
export function applyVizEvent(components: ComponentMap, event: VizEvent, now = new Date().toISOString()): ComponentMap {
  const ts = event.timestamp ?? now;
  const prev = components[event.componentId];
  if (event.operation === 'remove') {
    if (!prev) return components;
    const next = { ...components };
    delete next[event.componentId];
    return next;
  }
  let payload: unknown;
  if (event.operation === 'create' || !prev || prev.type !== event.type) {
    if (event.operation === 'update') {
      const full = PAYLOADS[event.type].full.safeParse(event.payload);
      if (!full.success) return components; // nothing to update and not enough to create
      payload = full.data;
    } else {
      payload = event.payload;
    }
  } else if (event.type === 'checklist') {
    payload = mergeChecklist(prev.payload as ChecklistPayload, event.payload as Partial<ChecklistPayload>);
  } else {
    payload = { ...(prev.payload as object), ...stripUndefined(event.payload as object) };
  }
  const component: VizComponent = {
    id: event.componentId,
    type: event.type,
    payload: payload as PayloadByType[ComponentType],
    source: event.source,
    evidence: event.evidence ?? prev?.evidence ?? 'unknown',
    createdAt: prev && event.operation === 'update' ? prev.createdAt : ts,
    updatedAt: ts,
    lastEventId: event.eventId,
  };
  return { ...components, [event.componentId]: component };
}

/** True when a component is asking for the person's attention right now. */
export function needsHuman(c: VizComponent): boolean {
  if (c.type === 'decision') return !(c.payload as DecisionPayload).resolution;
  if (c.type === 'abnormality') {
    const p = c.payload as AbnormalityPayload;
    return p.requiresHuman && !p.resolved;
  }
  return false;
}
