/**
 * A conceptual map of the production system: the role each kind of artifact
 * plays in shaping what Claude Code produces. Arrows show those general roles,
 * never dependencies discovered between individual files.
 */
import type { KeyboardEvent } from 'react';
import { CATEGORIES, type CategoryId } from '../../../shared/system';
import type { SystemSelection } from '../../lib/store';

interface NodeProps {
  id: SystemSelection;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  subtitle: string;
  count?: number;
  selected: boolean;
  onSelect: (id: SystemSelection) => void;
  variant?: 'engine' | 'loop';
}

function Node({ id, x, y, w, h, title, subtitle, count, selected, onSelect, variant }: NodeProps) {
  const key = (e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(id));
  return (
    <g className={`map-node ${selected ? 'selected' : ''} ${variant ?? ''}`} role="button" tabIndex={0} aria-pressed={selected} aria-label={`${title}${count !== undefined ? `, ${count} artifact${count === 1 ? '' : 's'}` : ''}`} onClick={() => onSelect(id)} onKeyDown={key}>
      <rect x={x} y={y} width={w} height={h} rx={10} />
      <text x={x + 12} y={y + 24} className="map-title">
        {title}
      </text>
      <text x={x + 12} y={y + 42} className="map-subtitle">
        {subtitle}
      </text>
      {count !== undefined ? (
        <text x={x + w - 12} y={y + 24} textAnchor="end" className="map-count">
          {count}
        </text>
      ) : null}
    </g>
  );
}

const SYSTEM: CategoryId[] = ['instructions', 'procedures', 'constraints', 'capabilities', 'interventions'];
/** Short role lines for the narrow top-row nodes. */
const TOP: Record<string, [string, string]> = {
  instructions: ['Instructions', 'What Claude is told'],
  procedures: ['Procedures', 'How work is done'],
  constraints: ['Constraints', 'What is allowed'],
  capabilities: ['Capabilities', 'What it can use'],
  interventions: ['Interventions', 'Runs on events'],
};

export function SystemMap({ counts, selection, onSelect, engineLabel }: { counts: Record<string, number> | null; selection: SystemSelection | null; onSelect: (s: SystemSelection) => void; engineLabel: string }) {
  const cat = (id: CategoryId) => CATEGORIES.find((c) => c.id === id)!;
  const node = (id: CategoryId, x: number, y: number, w: number, title: string = cat(id).label, subtitle: string = cat(id).role) => (
    <Node key={id} id={id} x={x} y={y} w={w} h={60} title={title} subtitle={subtitle} count={counts ? (counts[id] ?? 0) : undefined} selected={selection === id} onSelect={onSelect} />
  );
  return (
    <figure className="system-map">
      <svg viewBox="0 0 800 296" role="group" aria-label="Production system map">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="map-arrowhead" />
          </marker>
        </defs>

        {/* the production system shapes the engine */}
        <rect x={112} y={4} width={648} height={108} rx={14} className="map-group" />
        <text x={126} y={23} className="map-group-label">
          Production system — shapes how Claude Code works
        </text>
        {SYSTEM.map((id, i) => node(id, 121 + i * 127, 36, 122, TOP[id][0], TOP[id][1]))}
        <line x1={436} y1={112} x2={436} y2={138} className="map-edge" markerEnd="url(#arrow)" />
        <text x={444} y={130} className="map-edge-label">
          shapes
        </text>

        {/* the flow of work */}
        {node('intent', 112, 140, 140, 'Intent & specs')}
        <line x1={252} y1={170} x2={284} y2={170} className="map-edge" markerEnd="url(#arrow)" />
        <Node id="engine" x={286} y={140} w={176} h={60} title="Claude Code" subtitle={engineLabel} selected={selection === 'engine'} onSelect={onSelect} variant="engine" />
        <line x1={462} y1={170} x2={494} y2={170} className="map-edge" markerEnd="url(#arrow)" />
        {node('verification', 496, 140, 136, 'Verification', 'How results are checked')}
        <line x1={632} y1={170} x2={656} y2={170} className="map-edge" markerEnd="url(#arrow)" />
        <Node id="outcomes" x={658} y={140} w={132} h={60} title="Outcomes" subtitle="What results" selected={selection === 'outcomes'} onSelect={onSelect} />

        {/* the improvement loop (conceptual) */}
        <path d="M 724 200 L 724 262 L 464 262" className="map-edge dashed" markerEnd="url(#arrow)" />
        <Node id="loop" x={286} y={234} w={176} h={56} title="Improve" subtitle="observe · investigate · experiment" selected={selection === 'loop'} onSelect={onSelect} variant="loop" />
        <path d="M 286 262 L 34 262 L 34 58 L 110 58" className="map-edge dashed" markerEnd="url(#arrow)" />
        <text x={42} y={150} className="map-edge-label">
          <tspan x={42}>changes</tspan>
          <tspan x={42} dy={13}>
            the system
          </tspan>
        </text>
      </svg>
      <figcaption>Conceptual map. Numbers count the artifacts Vactory discovered; arrows show the role each kind plays, not dependencies found in your files.</figcaption>
    </figure>
  );
}
