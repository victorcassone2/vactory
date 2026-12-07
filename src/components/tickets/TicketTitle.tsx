/**
 * A ticket's title, edited in place. Like the description, it is saved only on top of the title it was
 * edited from: if it changed in Linear meanwhile, the person chooses.
 */
import { LoaderCircle, Pencil } from 'lucide-react';
import { useState } from 'react';
import type { TicketDetail } from '../../../shared/tickets';
import { api, ApiError } from '../../lib/api';
import { toast } from '../../lib/store';

export function TicketTitle({ ticket, onSaved }: { ticket: TicketDetail; onSaved: (t: TicketDetail) => void }) {
  /** `base`: the title this edit started from. */
  const [edit, setEdit] = useState<{ text: string; base: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<TicketDetail | null>(null);
  const url = `/tickets/${encodeURIComponent(ticket.id)}`;

  function close(latest?: TicketDetail) {
    setEdit(null);
    setConflict(null);
    if (latest) onSaved(latest);
  }

  /** `base`: Linear's newer title, when the person chose to replace it with theirs. */
  async function save(base = edit!.base) {
    const title = edit!.text.trim();
    if (!title || busy) return;
    if (title === base.trim()) return close(conflict ?? undefined);
    setBusy(true);
    try {
      close(await api<TicketDetail>(url, { method: 'PATCH', body: { title, base } }));
      toast('Saved to Linear.');
    } catch (err) {
      const latest = err instanceof ApiError && err.status === 409 ? await api<TicketDetail>(url).catch(() => null) : null;
      if (latest) setConflict(latest);
      else toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!edit) {
    return (
      <div className="ticket-title-row">
        <h1 className="ticket-title">{ticket.title}</h1>
        <button className="icon-button" title="Edit the title" aria-label="Edit the title" onClick={() => setEdit({ text: ticket.title, base: ticket.title })}>
          <Pencil size={13} />
        </button>
      </div>
    );
  }
  return (
    <div className="ticket-title-edit">
      <input
        className="field ticket-title"
        autoFocus
        value={edit.text}
        aria-label="Title"
        onChange={(e) => setEdit({ ...edit, text: e.target.value })}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' && !conflict) void save();
          if (e.key === 'Escape') close(conflict ?? undefined);
        }}
      />
      {conflict ? (
        <div className="callout amber">
          <p>
            <b>The title changed in Linear</b> since you started editing. It is now “{conflict.title}”.
          </p>
          <div className="flex">
            <button className="secondary bordered" disabled={busy || !edit.text.trim()} onClick={() => void save(conflict.title)}>
              Replace it with mine
            </button>
            <button className="secondary" disabled={busy} onClick={() => close(conflict)}>
              Discard mine, keep Linear’s
            </button>
          </div>
        </div>
      ) : (
        <div className="editor-actions">
          <span className="small">Enter saves · Escape cancels</span>
          <span className="spacer" />
          <button className="secondary" disabled={busy} onClick={() => close()}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !edit.text.trim() || edit.text.trim() === edit.base} onClick={() => void save()}>
            {busy ? <LoaderCircle size={14} className="spin" /> : null} Save to Linear
          </button>
        </div>
      )}
    </div>
  );
}
