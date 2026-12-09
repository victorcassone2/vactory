import { useRef, type ReactNode } from 'react';
import { dragEdge } from '../lib/drag';

/** How far past its narrowest a column is dragged before it hides. */
const SNAP = 60;

/**
 * A column on the left of the window. Its edge is dragged to change its width, and double-clicked for the
 * usual one (`width` null). How wide it then is in this window is in styles.css (.shell). One that can hide (`onHide`) does when its
 * edge is dragged well past the narrowest, and comes back if the same drag returns.
 */
export function Column({ kind, label, width, range, onWidth, hidden = false, onHide, children }: { kind: 'nav' | 'list'; label: string; width: number | null; range: [number, number]; onWidth: (width: number | null) => void; hidden?: boolean; onHide?: (hidden: boolean) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [min, max] = range;
  const within = (w: number) => Math.round(Math.max(min, Math.min(max, w)));
  const now = () => ref.current!.getBoundingClientRect().width;
  return (
    <div ref={ref} className={`column ${kind} ${hidden ? 'closed' : ''}`}>
      {children}
      <div
        className="column-edge"
        role="separator"
        aria-orientation="vertical"
        aria-label={`Width of ${label}`}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width ?? undefined}
        tabIndex={0}
        title="Drag to resize; double-click for the usual width"
        onPointerDown={(e) => {
          const from = now();
          dragEdge(e, (dx) => {
            const hide = !!onHide && from + dx < min - SNAP;
            onHide?.(hide);
            // Hidden, it keeps the width it had, for when it is shown again.
            onWidth(hide ? width : within(from + dx));
          });
        }}
        onDoubleClick={() => onWidth(null)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          onWidth(within(now() + (e.key === 'ArrowLeft' ? -16 : 16)));
        }}
      />
    </div>
  );
}
