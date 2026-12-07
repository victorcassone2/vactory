import { useLayoutEffect, type RefObject } from 'react';

/**
 * A text box as tall as its text, between `min` and `max` pixels; beyond that it scrolls. `again`: measure
 * again when this changes (e.g. the box was hidden). Measuring makes the box short for a moment, which
 * would make whatever scrolls around it jump: it is put back where it was.
 */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, text: string, min: number, max: number, again?: unknown) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const around: [Element, number][] = [];
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollTop) around.push([p, p.scrollTop]);
    el.style.height = 'auto';
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(Math.max(el.scrollHeight + borders, min), max)}px`;
    for (const [p, top] of around) p.scrollTop = top;
  }, [text, min, max, again]);
}
