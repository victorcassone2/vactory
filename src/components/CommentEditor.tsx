/** A comment or note being written, in Markdown with a preview: a draft for GitHub (Open PRs), or a note on code (Review › Changes). */
import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from '../lib/store';
import { Markdown } from './Markdown';

export function CommentEditor({ initial = '', place, onSave, onCancel, saveLabel = 'Save draft', placeholder }: { initial?: string; place: string; onSave: (text: string) => Promise<void>; onCancel: () => void; saveLabel?: string; placeholder: string }) {
  const [text, setText] = useState(initial);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await onSave(text);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="draft-editor">
      <div className="flex">
        <span className="small">{place}</span>
        <span className="spacer" />
        <button className="link" onClick={() => setPreview(!preview)}>
          {preview ? 'Edit' : 'Preview'}
        </button>
      </div>
      {preview ? (
        <div className="pr-preview">{text.trim() ? <Markdown text={text} /> : <p className="small">Nothing yet.</p>}</div>
      ) : (
        <textarea
          className="field"
          rows={4}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) void save();
            if (e.key === 'Escape') onCancel();
          }}
          placeholder={placeholder}
          aria-label="Comment"
        />
      )}
      <div className="flex comment-actions">
        <span className="spacer" />
        <button className="secondary tiny" onClick={onCancel}>
          Cancel
        </button>
        <button className="primary tiny" disabled={!text.trim() || busy} onClick={() => void save()}>
          {busy ? <LoaderCircle size={11} className="spin" /> : null} {saveLabel}
        </button>
      </div>
    </div>
  );
}
