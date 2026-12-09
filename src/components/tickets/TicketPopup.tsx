/**
 * The ticket of a piece of work, over the screen it is on: what was asked for, next to the change that
 * answers it. It shows the ticket as Linear has it now, because Vactory keeps no copy, and changes nothing.
 */
import { FileText, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WorkTicket } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { openTicket, useStore } from '../../lib/store';
import { Markdown } from '../Markdown';
import { TicketComments } from './TicketComments';
import { SubIssues, useTicket } from './TicketsWorkspace';

/** The ticket's identifier, which opens it: a chip in a header, or a link in a sentence (`inline`). */
export function TicketButton({ ticket, inline = false }: { ticket: WorkTicket; inline?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={inline ? 'link' : 'ticket-chip with-icon'} title="See the ticket" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {inline ? null : <FileText size={11} />}
        {ticket.identifier}
      </button>
      {open ? createPortal(<TicketPopup ticket={ticket} close={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

function TicketPopup({ ticket, close }: { ticket: WorkTicket; close: () => void }) {
  // What the status next to the title read is shown at once; reading again brings it up to date, or says why not.
  const { error } = useTicket(ticket.id);
  const t = useStore((s) => s.tickets.read[ticket.id]);
  const sheet = useRef<HTMLDivElement>(null);
  const url = t?.url ?? ticket.url;

  useEffect(() => {
    // So that the keys scroll the ticket, not the screen behind it.
    sheet.current?.focus();
    // Escape in a diagram opened from the ticket closes only the diagram.
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.diagram-viewer') && close();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  return (
    <div className="sheet-backdrop tall" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={sheet} className="sheet ticket-popup" role="dialog" aria-modal="true" aria-label={`Ticket ${ticket.identifier}`} tabIndex={-1}>
        <div className="eyebrow muted ticket-eyebrow">
          <span>
            {ticket.identifier}
            {t ? ` · ${t.team.name}${t.project ? ` · ${t.project.name}` : ''}` : ''}
          </span>
          <span className="spacer" />
          <button className="link" onClick={() => openTicket(ticket.identifier)}>
            Open in Tickets
          </button>
          {url ? (
            <a className="link" href={url} target="_blank" rel="noopener noreferrer">
              Open in Linear ↗
            </a>
          ) : null}
          <button className="icon-button" title="Close" aria-label="Close" onClick={close}>
            <X size={14} />
          </button>
        </div>
        <h1 className="ticket-title">{t?.title ?? ticket.title ?? ticket.identifier}</h1>
        {error ? (
          <p className="form-error">
            {t ? 'This may be out of date. ' : ''}The ticket could not be read from Linear: {error}
          </p>
        ) : null}
        {t ? (
          <>
            <div className="ticket-facts">
              <span className="ticket-fact">
                <i className="status-dot" style={{ background: t.state.color }} /> {t.state.name}
              </span>
              <span className="ticket-fact">{t.priorityLabel}</span>
              <span className="ticket-fact">{t.assignee ? `Assigned to ${t.assignee.name}` : 'Unassigned'}</span>
              <span className="ticket-fact muted">Updated {relativeTime(Date.parse(t.updatedAt)).toLowerCase()}</span>
            </div>
            <section className="detail-section">{t.description.trim() ? <Markdown className="ticket-description" text={t.description} linearImages /> : <p className="small">No description.</p>}</section>
            <SubIssues ticket={t} open={openTicket} />
            <TicketComments ticket={t} readOnly />
          </>
        ) : error ? null : (
          <LoaderCircle size={16} className="spin" />
        )}
      </div>
    </div>
  );
}
