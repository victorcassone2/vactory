/**
 * A ticket's status in Linear, as a menu of its team's statuses in the order of its board. On a ticket
 * it shows the ticket on screen; on work (Review, Monitor, a session) it reads the ticket from Linear
 * when the screen opens, because Vactory keeps no copy.
 */
import { ChevronDown, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { boardMove, type BoardDecision, type BoardTarget } from '../../shared/board';
import type { TicketDetail, TicketState } from '../../shared/tickets';
import { loadTeamStates, moveTicket, readTicket, useStore } from '../lib/store';

export function StatusMenu({ ticket, onMoved }: { ticket: TicketDetail; onMoved?: (t: TicketDetail) => void }) {
  const states = useStore((s) => s.tickets.states[ticket.team.key]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function pick(to: TicketState) {
    setOpen(false);
    if (to.id === ticket.state.id) return;
    setBusy(true);
    const moved = await moveTicket(ticket, to);
    setBusy(false);
    if (moved) onMoved?.(moved);
  }

  return (
    <span className="menu-anchor ticket-status">
      <button className="ticket-chip" disabled={busy} aria-haspopup="menu" aria-expanded={open} title={`${ticket.identifier} is in ${ticket.state.name} in Linear. Move it`} onClick={() => (setOpen(!open), void loadTeamStates(ticket.team.key))}>
        {busy ? <LoaderCircle size={10} className="spin" /> : <i className="status-dot" style={{ background: ticket.state.color }} />} {ticket.state.name} <ChevronDown size={11} />
      </button>
      {open ? (
        <ul className="menu" role="menu" aria-label={`Move ${ticket.identifier} in Linear`} onMouseLeave={() => setOpen(false)}>
          {!states ? (
            <li className="small ticket-status-loading">Reading {ticket.team.name}’s statuses…</li>
          ) : (
            states.map((s) => (
              <li key={s.id}>
                <button role="menuitemradio" aria-checked={s.id === ticket.state.id} className={s.id === ticket.state.id ? 'checked' : ''} onClick={() => void pick(s)}>
                  <span className="flex">
                    <i className="status-dot" style={{ background: s.color }} /> {s.name}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </span>
  );
}

/** The ticket of a piece of work as Linear has it, read when the screen opens and again when `refresh` changes. */
export function useWorkTicket(ticket: { id: string } | undefined, refresh?: unknown): TicketDetail | undefined {
  const read = useStore((s) => (ticket ? s.tickets.read[ticket.id] : undefined));
  useEffect(() => {
    if (ticket) void readTicket(ticket.id);
  }, [ticket?.id, refresh]);
  return read;
}

/** The status of a piece of work's ticket. Nothing while Linear is not connected or has not answered: a status is never guessed. */
export function WorkTicketStatus({ ticket, refresh }: { ticket?: { id: string }; refresh?: unknown }) {
  const read = useWorkTicket(ticket, refresh);
  return read ? <StatusMenu ticket={read} /> : null;
}

/** What would happen to a ticket if the work moved, by the same rule the server uses; null until the team's statuses are known. */
export function useBoardMove(ticket: TicketDetail | undefined, target: BoardTarget, sendingBack = false): BoardDecision | null {
  const team = ticket?.team.key;
  const states = useStore((s) => (team ? s.tickets.states[team] : undefined));
  useEffect(() => {
    if (team) void loadTeamStates(team);
  }, [team]);
  return ticket && states ? boardMove(target, ticket.state, states, { sendingBack }) : null;
}

/** The unticked box for a ticket that is already past In Progress; nothing when there is nothing to decide. */
export function MoveBackBox({ ticket, decision, checked, onChange }: { ticket: TicketDetail | undefined; decision: BoardDecision | null; checked: boolean; onChange: (on: boolean) => void }) {
  if (!ticket || decision?.do !== 'ask') return null;
  return (
    <label className="check-line">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> Move {ticket.identifier} from {ticket.state.name} back to {decision.to.name}
    </label>
  );
}
