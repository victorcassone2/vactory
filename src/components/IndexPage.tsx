/**
 * The index pages of Work (Tickets, Review, PRs): everything there is, in groups of rows with the same
 * columns, and what one row opens. Each page's columns are in styles.css, under its own class.
 */
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useStore, workHref, type WorkList } from '../lib/store';

export type IndexList = Exclude<WorkList, 'sessions'>;

const NAME: Record<IndexList, string> = { tickets: 'Tickets', review: 'Review', prs: 'PRs', monitor: 'Monitor' };

/** How far each list was scrolled, so that coming back to it is coming back to the same place. */
const scrolled = new Map<string, number>();

/** `title`: a page of its own within the list's (`list` is then where its link back goes). `table`: a class for columns other than the list's own. */
export function IndexPage({ list, title, lead, actions, filters, table, children }: { list: IndexList; title?: string; lead: ReactNode; actions?: ReactNode; filters?: ReactNode; table?: string; children: ReactNode }) {
  const back = useStore((s) => workHref(s, list));
  // Where this page is: the address names it (already written when it is drawn).
  const place = location.hash;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current!.scrollTop = scrolled.get(place) ?? 0;
  }, [place]);
  return (
    <main className={`main overview index ${table ?? list}`}>
      <div className="overview-scroll" ref={ref} onScroll={(e) => scrolled.set(place, e.currentTarget.scrollTop)}>
        <div className="overview-inner">
          <header className="ov-head">
            <div>
              {title ? (
                <a className="detail-back index-back" href={back}>
                  <ChevronLeft size={17} /> {NAME[list]}
                </a>
              ) : null}
              <h1>{title ?? NAME[list]}</h1>
              <p className="small index-lead">{lead}</p>
            </div>
            {actions ? <div className="index-actions">{actions}</div> : null}
          </header>
          {filters ? <div className="index-filters">{filters}</div> : null}
          {children}
        </div>
      </div>
    </main>
  );
}

/**
 * `columns`: what each cell holds, named once, above the first group. A group with a `heading` (a status, or
 * work that waits) shows its name in place of the first two; the page's own list needs none.
 */
export function IndexGroup({ name, heading = false, color, count, columns, children }: { name: string; heading?: boolean; color?: string; count?: number; columns: Record<string, string>; children: ReactNode }) {
  const names = Object.entries(columns);
  return (
    <section className="index-group" aria-label={name}>
      <div className="index-row index-names">
        {heading ? (
          <h2 className="index-group-head">
            {color ? <i className="status-dot" style={{ background: color }} /> : null}
            {name} <span className="ov-count">{count}</span>
          </h2>
        ) : null}
        {(heading ? names.slice(2) : names).map(([cell, label]) => (
          <span key={cell} className={`index-name c-${cell}`} aria-hidden>
            {label}
          </span>
        ))}
      </div>
      <div className="index-card">{children}</div>
    </section>
  );
}

/** A heading that shows what is under it only when asked. */
export function IndexMore({ name, count, open, toggle, title }: { name: string; count?: ReactNode; open: boolean; toggle: () => void; title?: string }) {
  return (
    <button className="index-group-head index-more" aria-expanded={open} onClick={toggle} title={title}>
      {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      {name}
      {count !== undefined ? <span className="ov-count">{count}</span> : null}
    </button>
  );
}

/** One thing in the list. A link, so ⌘-click opens it in a new tab; its cells are the page's columns. `to`: an address other than the list's own for it. */
export function IndexRow({ list, id, title, to, children }: { list: IndexList; id: string; title: string; to?: string; children: ReactNode }) {
  const href = useStore((s) => to ?? workHref(s, list, id));
  return (
    <a className="index-row" href={href} title={title}>
      {children}
    </a>
  );
}

export function IndexEmpty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <div className="index-empty">
      <Icon size={26} strokeWidth={1.5} />
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function IndexLoading() {
  return (
    <div className="index-empty">
      <LoaderCircle size={18} className="spin" />
    </div>
  );
}

/** The address names one thing, and what there is has not been read yet: neither it nor the list can be shown. */
export function IndexOpening() {
  return (
    <main className="main">
      <IndexLoading />
    </main>
  );
}

/**
 * Above what a row opened: the way back to the list, and to the ones before and after it there (`ids`, in the
 * list's order). Going from one to the next is not a step of its own, so Back still returns to the list.
 * `href`: the list's address, when it is not the list's own (a tab of it).
 */
export function DetailBar({ list, ids = [], id, href }: { list: IndexList; ids?: string[]; id?: string; href?: string }) {
  const own = useStore((s) => workHref(s, list));
  const index = href ?? own;
  const at = id ? ids.indexOf(id) : -1;
  const go = (to: string) => location.replace(`${index}/${encodeURIComponent(to)}`);
  return (
    <nav className="detail-bar" aria-label={NAME[list]}>
      <a className="detail-back" href={index}>
        <ChevronLeft size={17} /> {NAME[list]}
      </a>
      <span className="spacer" />
      {at >= 0 && ids.length > 1 ? (
        <>
          <span className="small detail-at">
            {at + 1} of {ids.length}
          </span>
          <button className="icon-button" disabled={at === 0} title="Previous in the list" aria-label="Previous in the list" onClick={() => go(ids[at - 1])}>
            <ChevronUp size={16} />
          </button>
          <button className="icon-button" disabled={at === ids.length - 1} title="Next in the list" aria-label="Next in the list" onClick={() => go(ids[at + 1])}>
            <ChevronDown size={16} />
          </button>
        </>
      ) : null}
    </nav>
  );
}
