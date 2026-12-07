/**
 * Work that may be finished but waits for someone else: what for, since when, and what was said on its
 * ticket since (read from Linear when the work opens; Vactory does not watch for the answer).
 */
import { Hourglass, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import type { WorkItemListed } from '../../../shared/work';
import { relativeTime } from '../../lib/format';
import { openTicket, toast, useStore, waitForConfirmation } from '../../lib/store';
import { Markdown } from '../Markdown';

export function WaitingCard({ item }: { item: WorkItemListed }) {
  const waiting = item.waiting!;
  // Read by the status next to the title.
  const ticket = useStore((s) => (item.ticket ? s.tickets.read[item.ticket.id] : undefined));
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const since = (ticket?.comments ?? []).filter((c) => Date.parse(c.createdAt) > Date.parse(waiting.since));

  async function save() {
    setBusy(true);
    try {
      await waitForConfirmation(item.id, draft!);
      setDraft(null);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card waiting-card">
      <div className="card-head">
        <h3>
          <Hourglass size={13} /> Waiting for confirmation · {relativeTime(Date.parse(waiting.since)).toLowerCase()}
        </h3>
        {draft === null ? (
          <button className="link" onClick={() => setDraft(waiting.on)}>
            Edit
          </button>
        ) : null}
      </div>
      {draft === null ? (
        <Markdown text={waiting.on} />
      ) : (
        <>
          <textarea className="field" rows={4} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="What it is waiting for" />
          <div className="flex">
            <span className="spacer" />
            <button className="secondary tiny" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button className="primary tiny" disabled={busy || !draft.trim()} onClick={() => void save()}>
              {busy ? <LoaderCircle size={12} className="spin" /> : null} Save
            </button>
          </div>
        </>
      )}
      {ticket && since.length === 0 ? <p className="card-note">No comments on {ticket.identifier} since then.</p> : null}
      {ticket && since.length ? (
        <div className="waiting-comments">
          <p className="small">
            {since.length} comment{since.length === 1 ? '' : 's'} on{' '}
            <button className="link" onClick={() => openTicket(ticket.identifier)}>
              {ticket.identifier}
            </button>{' '}
            since then:
          </p>
          {since.map((c) => (
            <div key={c.id} className="ticket-comment">
              <p className="small">
                <b>{c.author ?? 'Someone'}</b> · {relativeTime(Date.parse(c.createdAt)).toLowerCase()}
              </p>
              <Markdown text={c.body} linearImages />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
