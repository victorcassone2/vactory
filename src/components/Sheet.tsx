/**
 * The pieces design-pass.md §3 shares across Review, PRs and Monitor: a sheet (a dialog for a step that needs
 * more input), the selection bar (what is ticked, and the one thing to do with it), and a button with a menu.
 * Each closes on Escape; the sheet and the menu also on a click outside them.
 */
import { ChevronDown, Ellipsis } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

export function Sheet({ title, subtitle, onClose, children, actions, wide = false }: { title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onMouseDown={onClose}>
      <div className={`sheet ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {subtitle ? <p className="sheet-subtitle">{subtitle}</p> : null}
        {children}
        {actions ? <div className="sheet-actions">{actions}</div> : null}
      </div>
    </div>
  );
}

/** What is ticked, and what can be done with it, floating at the bottom of the main column (V5: the count is what is ticked). */
export function SelectionBar({ count, noun, onClear, children }: { count: number; noun: [string, string]; onClear: () => void; children: ReactNode }) {
  if (!count) return null;
  return (
    <div className="selection-bar-wrap">
      <div className="selection-bar" role="region" aria-label="Chosen">
        <b>
          {count} {count === 1 ? noun[0] : noun[1]}
        </b>
        <button className="link muted-link" onClick={onClear}>
          Clear
        </button>
        <span className="selection-bar-rule" />
        {children}
      </div>
    </div>
  );
}

/** Closes `open` on Escape and on a mouse press outside `ref`. */
function useDismiss(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
}

/** A button that shows a panel of its own (a list of sessions, an explanation) under it. */
export function Popover({ label, title, className = 'secondary bordered tiny', align = 'right', children }: { label: ReactNode; title?: string; className?: string; align?: 'left' | 'right'; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  return (
    <div className="menu-anchor" ref={ref}>
      <button className={className} aria-expanded={open} title={title} aria-label={title} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open ? <div className={`menu popover-panel ${align === 'left' ? 'menu-left' : ''}`}>{children}</div> : null}
    </div>
  );
}

export interface MenuItem {
  label: ReactNode;
  hint?: string;
  run: () => void;
  disabled?: boolean;
  /** A line above this item. */
  separated?: boolean;
  /** The current choice, ticked. */
  checked?: boolean;
}

/** A button that opens a menu. `icon`: only the ⋯ icon, named by `label` for screen readers. */
export function MenuButton({ label, items, icon = false, className = 'secondary bordered tiny', align = 'right' }: { label: ReactNode; items: MenuItem[]; icon?: boolean; className?: string; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return (
    <div className="menu-anchor" ref={ref}>
      <button className={icon ? 'icon-button' : className} aria-haspopup="menu" aria-expanded={open} aria-label={icon && typeof label === 'string' ? label : undefined} title={icon && typeof label === 'string' ? label : undefined} onClick={() => setOpen(!open)}>
        {icon ? (
          <Ellipsis size={15} />
        ) : (
          <>
            {label} <ChevronDown size={11} />
          </>
        )}
      </button>
      {open ? (
        <ul className={`menu ${align === 'left' ? 'menu-left' : ''}`} role="menu">
          {shown.map((m, n) => (
            <li key={n}>
              {m.separated ? <div className="menu-separator" /> : null}
              <button role={m.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={m.checked} className={m.checked ? 'checked' : ''} disabled={m.disabled} onClick={() => (setOpen(false), m.run())}>
                <span>{m.label}</span>
                {m.hint ? <span className="menu-hint">{m.hint}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
