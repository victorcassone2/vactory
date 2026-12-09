import type { PointerEvent as ReactPointerEvent } from 'react';

/** Follows a drag of a column's edge: `move` gets how far the pointer is from where it started, `end` comes once, after the last of them. */
export function dragEdge(e: ReactPointerEvent, move: (dx: number) => void, end?: () => void) {
  if (e.button !== 0) return;
  const from = e.clientX;
  const onMove = (ev: PointerEvent) => move(ev.clientX - from);
  const stop = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
    document.body.classList.remove('resizing');
    end?.();
  };
  document.body.classList.add('resizing');
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
}
