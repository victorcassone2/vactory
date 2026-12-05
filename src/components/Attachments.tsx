/** Files waiting to be sent: read, checked against the limits, and shown as removable chips. */
import { FileText, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { ATTACHMENT_LIMITS } from '../../shared/attachments';
import { formatBytes, readAttachment, type Pending } from '../lib/attachments';
import { toast } from '../lib/store';

export function usePendingFiles(initial: Pending[] = []) {
  const [files, setFiles] = useState<Pending[]>(initial);
  // Several files can be read in one drop; the ref sees each one added before React re-renders.
  const ref = useRef<Pending[]>(initial);
  const [reading, setReading] = useState(0);
  const update = (next: Pending[]) => {
    ref.current = next;
    setFiles(next);
  };

  /** `extra` is merged into each (e.g. where a file came from). Problems are shown, not thrown. */
  async function add(list: File[], extra: Pick<Pending, 'source' | 'note'> = {}) {
    if (!list.length) return;
    setReading((n) => n + list.length);
    for (const file of list) {
      try {
        if (file.size === 0) throw new Error(`${file.name || 'The file'} is empty.`);
        const p = await readAttachment(file);
        const cur = ref.current;
        if (cur.length >= ATTACHMENT_LIMITS.count) throw new Error(`At most ${ATTACHMENT_LIMITS.count} attachments per message.`);
        if (cur.reduce((n, f) => n + f.bytes, 0) + p.bytes > ATTACHMENT_LIMITS.totalBytes) throw new Error(`Attachments can total at most ${formatBytes(ATTACHMENT_LIMITS.totalBytes)}.`);
        update([...cur, { ...p, ...extra, note: [extra.note, p.note].filter(Boolean).join(' · ') || undefined }]);
      } catch (err) {
        toast((err as Error).message, 'error');
      } finally {
        setReading((n) => n - 1);
      }
    }
  }

  return { files, reading, ref, add, remove: (id: string) => update(ref.current.filter((f) => f.id !== id)), clear: () => update([]) };
}

export function AttachmentList({ files, reading, onRemove }: { files: Pending[]; reading: number; onRemove: (f: Pending) => void }) {
  if (!files.length && !reading) return null;
  return (
    <ul className="attachments" aria-label="Attachments">
      {files.map((f) => (
        <li key={f.id} className="attachment" title={f.note ? `${f.name} (${f.note})` : f.name}>
          {f.kind === 'image' ? <img src={`data:${f.mediaType};base64,${f.data}`} alt="" /> : <FileText size={16} />}
          <span>
            <span className="attachment-name">{f.name}</span>
            <small>
              {f.kind === 'image' ? 'Image' : f.kind === 'pdf' ? 'PDF' : 'Text'} · {formatBytes(f.bytes)}
              {f.note ? ` · ${f.note}` : ''}
            </small>
          </span>
          <button className="icon-button" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f)}>
            <X size={12} />
          </button>
        </li>
      ))}
      {reading ? <li className="attachment reading">Reading…</li> : null}
    </ul>
  );
}
