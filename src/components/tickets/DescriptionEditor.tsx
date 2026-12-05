/**
 * Edits a ticket's description in Linear. The edit is kept in this browser until it is saved or
 * discarded, and is saved only on top of the version it started from: if Linear's description
 * changed meanwhile (a teammate, or a refine session), the person chooses what happens.
 */
import { ImagePlus, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { IMAGE_TYPES } from '../../../shared/attachments';
import type { TicketDetail } from '../../../shared/tickets';
import { api, ApiError } from '../../lib/api';
import { toBase64 } from '../../lib/attachments';
import { relativeTime } from '../../lib/format';
import { toast } from '../../lib/store';
import { Markdown } from '../Markdown';

const DRAFTS = 'factory.ticketDrafts';
const MAX_IMAGE = 20 * 1024 * 1024;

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
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [conflict, setConflict] = useState<TicketDetail | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    keepDraft(ticket.id, text === base ? null : { text, base });
  }, [ticket.id, text, base]);

  // Editing usually adds to the end, so that is where the cursor starts.
  useEffect(() => {
    area.current?.setSelectionRange(text.length, text.length);
  }, []);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 180), 560)}px`;
  }, [text, tab]);

  /** At the cursor, on a line of its own. In Preview there is no cursor: at the end. */
  function insert(snippet: string) {
    const el = area.current;
    setText((cur) => {
      const start = el ? el.selectionStart : cur.length;
      const end = el ? el.selectionEnd : cur.length;
      const before = cur.slice(0, start);
      return `${before}${before && !before.endsWith('\n') ? '\n' : ''}${snippet}\n${cur.slice(end)}`;
    });
  }

  async function addImages(files: File[]) {
    for (const file of files) {
      if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
        toast(`${file.name || 'That file'}: only PNG, JPEG, GIF or WebP images can go in a description.`, 'error');
        continue;
      }
      if (file.size > MAX_IMAGE) {
        toast(`${file.name} is larger than 20 MB.`, 'error');
        continue;
      }
      const name = (file.name || 'Pasted image').replace(/[[\]\n]/g, ' ');
      const placeholder = `![Uploading ${name}…](uploading-${crypto.randomUUID().slice(0, 8)})`;
      insert(placeholder);
      setUploading((n) => n + 1);
      try {
        const data = toBase64(await file.arrayBuffer());
        const { url } = await api<{ url: string }>('/tickets/uploads', { method: 'POST', body: { name, mediaType: file.type, data } });
        // If the placeholder was deleted meanwhile, the image goes at the end rather than being lost.
        setText((cur) => (cur.includes(placeholder) ? cur.replace(placeholder, `![${name}](${url})`) : `${cur.trimEnd()}\n\n![${name}](${url})\n`));
      } catch (err) {
        setText((cur) => cur.replace(`${placeholder}\n`, '').replace(placeholder, ''));
        toast((err as Error).message, 'error');
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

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
      <div className="editor-bar">
        <div className="mini-tabs" role="tablist">
          {(['write', 'preview'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {t === 'write' ? 'Write' : 'Preview'}
            </button>
          ))}
        </div>
        <button className="secondary tiny" onClick={() => picker.current?.click()} title="Add images (or paste or drop them into the text)">
          <ImagePlus size={13} /> Add image
        </button>
        <input
          ref={picker}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          multiple
          hidden
          onChange={(e) => {
            void addImages([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        {uploading ? (
          <span className="small flex">
            <LoaderCircle size={12} className="spin" /> Uploading to Linear…
          </span>
        ) : null}
      </div>
      {tab === 'write' ? (
        <textarea
          ref={area}
          className="field description-field"
          value={text}
          autoFocus
          aria-label="Description (Markdown)"
          placeholder="Describe the problem, the desired outcome and how we will know it works. Markdown; paste or drop images."
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length && !e.clipboardData.types.includes('text/plain')) {
              e.preventDefault();
              void addImages(files);
            }
          }}
          onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            void addImages([...e.dataTransfer.files]);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void save();
            }
          }}
        />
      ) : (
        <div className="description-preview">{text.trim() ? <Markdown text={text} linearImages /> : <p className="small">Nothing to preview.</p>}</div>
      )}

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
