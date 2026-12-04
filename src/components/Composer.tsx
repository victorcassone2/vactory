import { ArrowUp, FileText, GitBranch, Paperclip, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ATTACHMENT_LIMITS } from '../../shared/attachments';
import type { Command, SessionStatus } from '../../shared/session';
import { api } from '../lib/api';
import { formatBytes, readAttachment, toPayload, type Pending } from '../lib/attachments';
import { formatTokens } from '../lib/format';
import { toast } from '../lib/store';

export interface SkillOption {
  name: string;
  description: string;
}

/** bypassPermissions is never offered. */
export const MODES: { id: string; label: string }[] = [
  { id: 'default', label: 'Default permissions' },
  { id: 'acceptEdits', label: 'Accept edits' },
  { id: 'plan', label: 'Plan mode' },
  { id: 'auto', label: 'Auto mode' },
];

export function Composer({
  sessionId,
  status,
  live,
  model,
  commands,
  projectSkills,
  permissionMode,
  factoryDefault,
  tokens,
  branch,
}: {
  sessionId: string;
  status: SessionStatus;
  live: boolean;
  model?: string;
  commands: Command[];
  projectSkills: SkillOption[];
  permissionMode?: string;
  factoryDefault?: string | null;
  tokens?: { context: number; output: number; window?: number };
  branch?: string | null;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [files, setFiles] = useState<Pending[]>([]);
  // Several files can be read in one drop; the ref sees each one added before React re-renders.
  const filesRef = useRef<Pending[]>([]);
  const updateFiles = (next: Pending[]) => {
    filesRef.current = next;
    setFiles(next);
  };
  const [reading, setReading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const running = status === 'running' || status === 'starting' || status === 'waiting_permission' || status === 'waiting_input';

  useEffect(() => {
    const onInsert = (e: Event) => {
      const value = (e as CustomEvent<string>).detail;
      setText(value);
      requestAnimationFrame(() => {
        ref.current?.focus();
        ref.current?.setSelectionRange(value.length, value.length);
      });
    };
    window.addEventListener('factory:insert', onInsert);
    return () => window.removeEventListener('factory:insert', onInsert);
  }, []);

  useEffect(() => {
    ref.current?.focus();
  }, [sessionId]);

  async function addFiles(list: File[]) {
    if (!list.length) return;
    setReading((n) => n + list.length);
    for (const file of list) {
      try {
        if (file.size === 0) throw new Error(`${file.name || 'The file'} is empty.`);
        const p = await readAttachment(file);
        const cur = filesRef.current;
        if (cur.length >= ATTACHMENT_LIMITS.count) throw new Error(`At most ${ATTACHMENT_LIMITS.count} attachments per message.`);
        if (cur.reduce((n, f) => n + f.bytes, 0) + p.bytes > ATTACHMENT_LIMITS.totalBytes) throw new Error(`Attachments can total at most ${formatBytes(ATTACHMENT_LIMITS.totalBytes)}.`);
        updateFiles([...cur, p]);
      } catch (err) {
        toast((err as Error).message, 'error');
      } finally {
        setReading((n) => n - 1);
      }
    }
    ref.current?.focus();
  }

  // Files dropped anywhere in the session attach here (instead of the browser opening them).
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      void addFiles([...e.dataTransfer!.files]);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  // The running session's list is authoritative (user, plugin and built-in commands);
  // before Claude Code has started, offer the project's own skills.
  const available: SkillOption[] = commands.length ? commands : projectSkills;
  const query = /^\/([\w:.-]*)$/.exec(text)?.[1];
  const matches = useMemo(() => {
    if (query === undefined) return [];
    const q = query.toLowerCase();
    return available
      .filter((c) => c.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
      .slice(0, 8);
  }, [query, available]);

  async function send() {
    const body = text.trim();
    if ((!body && !files.length) || busy || reading) return;
    setBusy(true);
    try {
      await api(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: body, ...(files.length ? { attachments: files.map(toPayload) } : {}) } });
      setText('');
      updateFiles([]);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    try {
      await api(`/sessions/${sessionId}/interrupt`, { method: 'POST' });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  async function setMode(mode: string) {
    try {
      await api(`/sessions/${sessionId}/mode`, { method: 'POST', body: { mode } });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  const choose = (name: string) => {
    setText(`/${name} `);
    ref.current?.focus();
  };
  // Before Claude Code reports a mode, show what Vactory will start it in; '' = Claude Code's own setting.
  const mode = permissionMode ?? factoryDefault ?? '';
  const known = mode === '' || MODES.some((m) => m.id === mode);
  const command = files.length ? /^\/([\w:.-]+)/.exec(text.trim())?.[1] : undefined;

  return (
    <div className="compose">
      {matches.length ? (
        <ul className="slash-menu" role="listbox">
          {matches.map((c, i) => (
            <li
              key={c.name}
              role="option"
              aria-selected={i === menuIndex}
              className={i === menuIndex ? 'active' : ''}
              onMouseDown={(e) => (e.preventDefault(), choose(c.name))}
              onMouseEnter={() => setMenuIndex(i)}
            >
              <span className="slash-name">/{c.name}</span>
              <span className="slash-desc">{c.description}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={`composer ${dragging ? 'dropping' : ''}`}>
        {dragging ? <div className="drop-hint">Drop to attach images, PDFs or text files</div> : null}
        {files.length || reading ? (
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
                <button className="icon-button" aria-label={`Remove ${f.name}`} onClick={() => updateFiles(filesRef.current.filter((x) => x.id !== f.id))}>
                  <X size={12} />
                </button>
              </li>
            ))}
            {reading ? <li className="attachment reading">Reading…</li> : null}
          </ul>
        ) : null}
        {command ? <p className="attachment-note">With attachments, /{command} reaches Claude as text: skills usually still run, built-in commands don’t.</p> : null}
        <textarea
          ref={ref}
          value={text}
          aria-label="Message Claude Code"
          placeholder={running ? 'Send a follow-up — Claude reads it when ready…' : 'Message Claude Code…'}
          onChange={(e) => {
            setText(e.target.value);
            setMenuIndex(0);
          }}
          onPaste={(e) => {
            // A copied screenshot or file attaches; copied text pastes as text, as usual.
            const pasted = [...e.clipboardData.files];
            if (pasted.length && !e.clipboardData.types.includes('text/plain')) {
              e.preventDefault();
              void addFiles(pasted);
            }
          }}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === 'ArrowDown') return e.preventDefault(), setMenuIndex((i) => (i + 1) % matches.length);
              if (e.key === 'ArrowUp') return e.preventDefault(), setMenuIndex((i) => (i - 1 + matches.length) % matches.length);
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && matches[menuIndex] && `/${matches[menuIndex].name}` !== text.trim())) {
                e.preventDefault();
                return choose(matches[menuIndex].name);
              }
              if (e.key === 'Escape') return setText(`${text} `);
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
            if (e.key === 'Escape' && running) void stop();
          }}
        />
        <div className="flex">
          <button className="secondary" onClick={() => picker.current?.click()} title="Attach images, PDFs or text files (or drop or paste them)" aria-label="Attach files">
            <Paperclip size={13} />
          </button>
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
          <button className="secondary" onClick={() => (setText('/'), ref.current?.focus())} title="Type / to choose a skill or command">
            / Skills
          </button>
          <select className="mode-select" aria-label="Permission mode" value={mode} onChange={(e) => void setMode(e.target.value)}>
            {!known ? (
              <option value={mode} disabled>
                {mode}
              </option>
            ) : null}
            {mode === '' ? (
              <option value="" disabled>
                Claude Code’s setting
              </option>
            ) : null}
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <div className="spacer" />
          <button className="secondary" onClick={stop} disabled={!running} title="Stop (Esc)">
            <Square size={9} fill="currentColor" /> Stop
          </button>
          <button className="send" onClick={send} disabled={(!text.trim() && !files.length) || busy || reading > 0} aria-label="Send message">
            <ArrowUp size={17} strokeWidth={2.4} />
          </button>
        </div>
      </div>
      <div className="compose-notice">
        <span className="compose-facts">
          {branch ? (
            <>
              <span className="compose-branch" title={branch}>
                <GitBranch size={11} /> {branch}
              </span>
              {' · '}
            </>
          ) : null}
          {model ? shortModel(model) : 'Claude Code'}
          {tokens ? (
            <span title={`${tokens.context.toLocaleString()} tokens in this conversation as of the latest reply${tokens.window ? `, of a ${tokens.window.toLocaleString()}-token context window` : ''}. Reported by Claude Code.`}>
              {' · '}
              {formatTokens(tokens.context)} tokens{tokens.window ? ` (${Math.max(1, Math.round((tokens.context / tokens.window) * 100))}% of ${formatTokens(tokens.window)})` : ''}
            </span>
          ) : null}
          {' · '}
          {live ? 'local session' : 'starts when you send'}
        </span>
        <span>Enter to send · Shift+Enter newline</span>
      </div>
    </div>
  );
}

function shortModel(model: string): string {
  const m = /claude-(opus|sonnet|haiku|fable)-([\d-]+)/.exec(model);
  if (!m) return model;
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2].replace('-', '.')}`;
}
