/**
 * Markdown for Linear, with a preview. In an existing ticket's description, files that are pasted, dropped
 * or chosen are uploaded to Linear and inserted where the cursor is: images as images, PDFs and text files
 * as links. A new ticket's form takes files itself (`onFiles`), because Claude drafts from them too.
 */
import { LoaderCircle, Paperclip } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { IMAGE_TYPES, type ImageType } from '../../../shared/attachments';
import { readAttachment, toBase64, uploadToLinear } from '../../lib/attachments';
import { useAutoGrow } from '../../lib/autoGrow';
import { toast } from '../../lib/store';
import { Markdown } from '../Markdown';

const MAX_BYTES = 20 * 1024 * 1024;

export function MarkdownField({ text, setText, onUploading, onFiles, onSubmit, autoFocus = false, minHeight = 180, maxHeight = 560, label = 'Description (Markdown)', placeholder = 'Describe the problem, the desired outcome and how we will know it works. Markdown; paste or drop files.' }: {
  text: string;
  /** Always from the text as it is now: an upload can finish after more was typed. */
  setText: (fn: (cur: string) => string) => void;
  /** How many files are being uploaded; until there are none, the text has placeholders in it. */
  onUploading?: (count: number) => void;
  /** Takes files that are pasted or dropped, instead of putting them in the text. */
  onFiles?: (files: File[]) => void;
  /** ⌘Enter. */
  onSubmit?: () => void;
  autoFocus?: boolean;
  minHeight?: number;
  maxHeight?: number;
  label?: string;
  placeholder?: string;
}) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [uploading, setUploading] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => onUploading?.(uploading), [uploading]);

  // Editing usually adds to the end, so that is where the cursor starts.
  useEffect(() => {
    if (autoFocus) area.current?.setSelectionRange(text.length, text.length);
  }, []);

  useAutoGrow(area, text, minHeight, maxHeight, tab);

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

  async function addFiles(files: File[]) {
    if (onFiles) return onFiles(files);
    for (const file of files) {
      if (file.size > MAX_BYTES) {
        toast(`${file.name} is larger than 20 MB.`, 'error');
        continue;
      }
      const image = (IMAGE_TYPES as readonly string[]).includes(file.type);
      const name = (file.name || (image ? 'Pasted image' : 'Pasted file')).replace(/[[\]\n]/g, ' ');
      const placeholder = `![Uploading ${name}…](uploading-${crypto.randomUUID().slice(0, 8)})`;
      insert(placeholder);
      setUploading((n) => n + 1);
      try {
        // An image goes as it is: only what Claude reads is scaled down.
        const md = await uploadToLinear(image ? { kind: 'image', name, mediaType: file.type as ImageType, data: toBase64(await file.arrayBuffer()) } : await readAttachment(file));
        // If the placeholder was deleted meanwhile, the file goes at the end rather than being lost.
        setText((cur) => (cur.includes(placeholder) ? cur.replace(placeholder, () => md) : `${cur.trimEnd()}\n\n${md}\n`));
      } catch (err) {
        setText((cur) => cur.replace(`${placeholder}\n`, '').replace(placeholder, ''));
        toast((err as Error).message, 'error');
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  return (
    <>
      <div className="editor-bar">
        <div className="mini-tabs" role="tablist">
          {(['write', 'preview'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {t === 'write' ? 'Write' : 'Preview'}
            </button>
          ))}
        </div>
        {onFiles ? null : (
          <button className="secondary tiny" onClick={() => picker.current?.click()} title="Add images, PDFs or text files (or paste or drop them into the text)">
            <Paperclip size={13} /> Add files
          </button>
        )}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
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
          autoFocus={autoFocus}
          aria-label={label}
          placeholder={placeholder}
          onChange={(e) => {
            const { value } = e.target;
            setText(() => value);
          }}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length && !e.clipboardData.types.includes('text/plain')) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
          onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            void addFiles([...e.dataTransfer.files]);
          }}
          onKeyDown={(e) => {
            if (onSubmit && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
      ) : (
        <div className="description-preview" style={{ minHeight }}>{text.trim() ? <Markdown text={text} linearImages /> : <p className="small">Nothing to preview.</p>}</div>
      )}
    </>
  );
}
