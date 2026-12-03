import { describe, expect, it } from 'vitest';
import { applyVizEvent, needsHuman, parseVizEvent, sanitizeExternal, type ComponentMap, type VizEvent } from '../shared/protocol';

const base = { version: 1, sessionId: 's1', source: { kind: 'test-runner', name: 'rspec' } };
let n = 0;
const ev = (o: Record<string, unknown>) => {
  const r = parseVizEvent({ ...base, eventId: `e${++n}`, ...o });
  if (!r.ok) throw new Error(r.error);
  return r.event;
};

describe('parseVizEvent', () => {
  it('accepts the example from the spec', () => {
    const r = parseVizEvent({
      version: 1,
      eventId: 'evt-001',
      sessionId: 'session-001',
      componentId: 'verification-checklist',
      type: 'checklist',
      operation: 'update',
      source: { kind: 'test-runner', name: 'rspec' },
      payload: { title: 'Implementation verification', items: [{ id: 'unit-tests', label: 'Unit tests', status: 'passed' }, { id: 'integration-tests', label: 'Integration tests', status: 'failed' }] },
    });
    expect(r.ok).toBe(true);
  });

  it.each([
    ['wrong version', { version: 2, componentId: 'c', type: 'checklist', operation: 'create', payload: { title: 't', items: [] } }],
    ['unknown type', { componentId: 'c', type: 'kanban', operation: 'create', payload: {} }],
    ['bad status', { componentId: 'c', type: 'checklist', operation: 'create', payload: { title: 't', items: [{ id: 'a', label: 'A', status: 'green' }] } }],
    ['create missing required payload', { componentId: 'c', type: 'abnormality', operation: 'create', payload: { title: 'x' } }],
    ['comparison with one item', { componentId: 'c', type: 'comparison', operation: 'create', payload: { title: 't', items: [{ id: 'a', label: 'A', content: 'x' }] } }],
    ['missing source', { componentId: 'c', type: 'checklist', operation: 'remove', source: undefined }],
  ])('rejects %s', (_name, o) => {
    expect(parseVizEvent({ ...base, eventId: 'x', ...o }).ok).toBe(false);
  });

  it('rejects non-objects', () => {
    expect(parseVizEvent(null).ok).toBe(false);
    expect(parseVizEvent('{"version":1}').ok).toBe(false);
  });
});

describe('applyVizEvent', () => {
  it('updates a component in place instead of adding a new one', () => {
    let m: ComponentMap = {};
    m = applyVizEvent(m, ev({ componentId: 'ver', type: 'checklist', operation: 'create', payload: { title: 'Verify', items: [{ id: 'unit', label: 'Unit', status: 'pending' }, { id: 'e2e', label: 'E2E', status: 'pending' }] } }));
    m = applyVizEvent(m, ev({ componentId: 'ver', type: 'checklist', operation: 'update', payload: { items: [{ id: 'unit', status: 'passed' }] } }));
    m = applyVizEvent(m, ev({ componentId: 'ver', type: 'checklist', operation: 'update', payload: { items: [{ id: 'lint', label: 'Lint', status: 'running' }] } }));
    expect(Object.keys(m)).toEqual(['ver']);
    const items = (m.ver.payload as any).items;
    expect(items.map((i: any) => [i.id, i.status])).toEqual([['unit', 'passed'], ['e2e', 'pending'], ['lint', 'running']]);
    expect((m.ver.payload as any).title).toBe('Verify');
  });

  it('supports several concurrent components and removal', () => {
    let m: ComponentMap = {};
    m = applyVizEvent(m, ev({ componentId: 'a', type: 'abnormality', operation: 'create', payload: { title: 'x', severity: 'warning', requiresHuman: false } }));
    m = applyVizEvent(m, ev({ componentId: 'b', type: 'comparison', operation: 'create', payload: { title: 'cmp', items: [{ id: '1', label: 'Expected', content: '200' }, { id: '2', label: 'Actual', content: '500' }] } }));
    expect(Object.keys(m).sort()).toEqual(['a', 'b']);
    m = applyVizEvent(m, ev({ componentId: 'a', type: 'abnormality', operation: 'remove' }));
    expect(Object.keys(m)).toEqual(['b']);
  });

  it('treats an update to a missing component as a create only when the payload is complete', () => {
    const partial = applyVizEvent({}, ev({ componentId: 'x', type: 'checklist', operation: 'update', payload: { items: [{ id: 'a', status: 'passed' }] } }));
    expect(partial).toEqual({});
    const full = applyVizEvent({}, ev({ componentId: 'x', type: 'checklist', operation: 'update', payload: { title: 'T', items: [{ id: 'a', label: 'A', status: 'passed' }] } }));
    expect(full.x.type).toBe('checklist');
  });

  it('defaults evidence to unknown and keeps the producer as source', () => {
    const m = applyVizEvent({}, ev({ componentId: 'x', type: 'artifact', operation: 'create', payload: { path: 'spec.md' } }));
    expect(m.x.evidence).toBe('unknown');
    expect(m.x.source).toEqual({ kind: 'test-runner', name: 'rspec' });
  });
});

describe('sanitizeExternal', () => {
  it('prevents external producers from binding to native requests or claiming the native source', () => {
    const e = ev({
      componentId: 'd',
      type: 'decision',
      operation: 'create',
      source: { kind: 'claude-code' },
      payload: { question: 'Allow?', options: [{ id: 'y', label: 'Yes' }], binding: { kind: 'claude-code-request', requestId: 'req-1' } },
    }) as Extract<VizEvent, { type: 'decision'; operation: 'create' }>;
    const s = sanitizeExternal(e) as typeof e;
    expect(s.source.kind).toBe('external');
    expect(s.payload.binding).toBeUndefined();
  });
});

describe('needsHuman', () => {
  it('distinguishes abnormalities Claude is handling from ones needing the person', () => {
    let m: ComponentMap = {};
    m = applyVizEvent(m, ev({ componentId: 'auto', type: 'abnormality', operation: 'create', payload: { title: 'test failed', severity: 'info', requiresHuman: false } }));
    m = applyVizEvent(m, ev({ componentId: 'human', type: 'abnormality', operation: 'create', payload: { title: 'crash', severity: 'critical', requiresHuman: true } }));
    expect(needsHuman(m.auto)).toBe(false);
    expect(needsHuman(m.human)).toBe(true);
    m = applyVizEvent(m, ev({ componentId: 'human', type: 'abnormality', operation: 'update', payload: { resolved: true } }));
    expect(needsHuman(m.human)).toBe(false);
  });
});
