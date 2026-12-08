import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { setShowDone, useStore } from '../lib/store';

/** Finished work, at the end of Review's and Monitor's lists: out of sight until asked for, and again the next time a list opens. */
export function DoneGroup({ count, children }: { count: number; children: ReactNode }) {
  const open = useStore((s) => s.work.showDone);
  if (!count) return null;
  return (
    <section>
      <button className="link ticket-see-more" aria-expanded={open} onClick={() => setShowDone(!open)}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {open ? 'Hide done' : `See done · ${count}`}
      </button>
      {open ? children : null}
    </section>
  );
}
