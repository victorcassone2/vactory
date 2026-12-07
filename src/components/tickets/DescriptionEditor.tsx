/**
 * Edits a ticket's description in Linear. The edit is kept in this browser until it is saved or
 * discarded, and is saved only on top of the version it started from: if Linear's description
 * changed meanwhile (a teammate, or a refine session), the person chooses what happens.
 */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TicketDetail } from '../../../shared/tickets';
import { api, ApiError } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { toast } from '../../lib/store';
import { MarkdownField } from './MarkdownField';

const DRAFTS = 'factory.ticketDrafts';

type Draft = { text: string; base: string };

function drafts(): Record<string, Draft> {
  try {
    return JSON.parse(localStorage.getItem(DRAFTS) ?? '{}');
  } catch {
    return {};
  }
}

export function hasDraft(ticketId: string) {
  return ticketId in drafts();
}

function keepDraft(ticketId: string, draft: Draft | null) {
  const all = drafts();
  if (draft) all[ticketId] = draft;
  else delete all[ticketId];
  localStorage.setItem(DRAFTS, JSON.stringify(all));
}

export function DescriptionEditor({ ticket, onDone }: { ticket: TicketDetail; onDone: (saved: TicketDetail | null) => void }) {
  const draft = drafts()[ticket.id];
  const [text, setText] = useState(draft?.text ?? ticket.description);
  // The version this edit started from; saving checks Linear still has it.
  const [base] = useState(draft?.base ?? ticket.description);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [conflict, setConflict] = useState<TicketDetail | null>(null);

  useEffect(() => {
    keepDraft(ticket.id, text === base ? null : { text, base });
  }, [ticket.id, text, base]);

  /** `from`: Linear's newer version, when the person chose to replace it with theirs. */
  async function save(from?: TicketDetail) {
    setBusy(true);
    try {
      const saved = await api<TicketDetail>(`/tickets/${encodeURIComponent(ticket.id)}`, { method: 'PATCH', body: { description: text, base: from ? from.description : base } });
      keepDraft(ticket.id, null);
      toast('Saved to Linear.');
      onDone(saved);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const latest = await api<TicketDetail>(`/tickets/${encodeURIComponent(ticket.id)}`).catch(() => null);
        if (latest) setConflict(latest);
        else toast('The description changed in Linear, and the new version could not be read. Try again.', 'error');
      } else toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function discard(latest: TicketDetail | null) {
    keepDraft(ticket.id, null);
    onDone(latest);
  }

  return (
    <div className="description-editor">
      <MarkdownField text={text} setText={setText} onUploading={setUploading} onSubmit={() => void save()} autoFocus />

      {conflict ? (
        <div className="callout amber">
          <p>
            <b>The description changed in Linear</b> ({relativeTime(Date.parse(conflict.updatedAt)).toLowerCase()}) since you started editing. Your edit is still here.
          </p>
          <details>
            <summary>Linear’s version</summary>
            <pre className="raw">{conflict.description || '(empty)'}</pre>
          </details>
          <div className="flex">
            <button className="secondary bordered" disabled={busy} onClick={() => void save(conflict)}>
              Replace it with mine
            </button>
            <button className="secondary" disabled={busy} onClick={() => discard(conflict)}>
              Discard mine, keep Linear’s
            </button>
          </div>
        </div>
      ) : null}

      <div className="editor-actions">
        <span className="small">{text === base ? 'No changes' : 'Kept in this browser until you save'} · ⌘Enter saves</span>
        <span className="spacer" />
        <button className="secondary" disabled={busy} onClick={() => discard(null)}>
          {text === base ? 'Close' : 'Discard'}
        </button>
        <button className="primary" disabled={busy || uploading > 0 || text === base || !!conflict} onClick={() => void save()}>
          {busy ? <LoaderCircle size={14} className="spin" /> : null} Save to Linear
        </button>
      </div>
    </div>
  );
}
