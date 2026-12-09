import { ArrowUp, GitBranch, Paperclip, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CheckoutStatus } from '../../shared/api';
import { isWorking, type Command, type SessionStatus } from '../../shared/session';
import { api } from '../lib/api';
import { toPayload } from '../lib/attachments';
import { formatTokens } from '../lib/format';
import { toast } from '../lib/store';
import { AttachmentList, usePendingFiles } from './Attachments';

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
  checkout,
  actions,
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
  checkout?: CheckoutStatus | null;
  /** The session's own actions, beside Stop (Start Review). */
  actions?: ReactNode;
}) {
  const branch = checkout?.isRepo ? checkout.branch : undefined;
  const worktree = checkout?.checkout.kind === 'worktree' ? checkout.checkout : null;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const pending = usePendingFiles();
  const { files, reading } = pending;
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const running = isWorking(status);

  useEffect(() => {
    ref.current?.focus();
  }, [sessionId]);

  async function addFiles(list: File[]) {
    await pending.add(list);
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
      pending.clear();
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
        <AttachmentList files={files} reading={reading} onRemove={(f) => pending.remove(f.id)} />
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
          {actions}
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
          {worktree && !worktree.exists ? (
            <>
              <span className="compose-branch" title={worktree.removed ? `The worktree ${worktree.name} was removed. This session can be read, not continued.` : `Claude Code creates the worktree ${worktree.name} with your first message, on a new branch from the base branch.`}>
                <GitBranch size={11} /> {worktree.removed ? 'removed worktree' : 'new worktree'} {worktree.name}
              </span>
              {' · '}
            </>
          ) : branch ? (
            <>
              <span className="compose-branch" title={worktree ? `${branch}, in the worktree ${worktree.path}` : branch}>
                <GitBranch size={11} /> {branch}
                {worktree ? <span className="compose-worktree"> · worktree</span> : null}
              </span>
              {' · '}
            </>
          ) : null}
          {model ? shortModel(model) : 'Claude Code'}
          {tokens ? (
            <>
              {' · '}
              <span className={contextLevel(tokens)} title={`${tokens.context.toLocaleString()} tokens in this conversation as of the latest reply${tokens.window ? `, of a ${tokens.window.toLocaleString()}-token context window` : ''}. Reported by Claude Code. Amber from ${AMBER_AT}%, red from ${RED_AT}%.`}>
                {formatTokens(tokens.context)} tokens{tokens.window ? ` (${Math.max(1, Math.round((tokens.context / tokens.window) * 100))}% of ${formatTokens(tokens.window)})` : ''}
              </span>
            </>
          ) : null}
          {' · '}
          {live ? 'local session' : 'starts when you send'}
        </span>
        <span>Enter to send · Shift+Enter newline</span>
      </div>
    </div>
  );
}

/** How full the context window is: amber, then red, as the conversation nears the limit. Unknown window: no colour. */
const AMBER_AT = 70;
const RED_AT = 90;
export function contextLevel({ context, window }: { context: number; window?: number }): 'fail' | 'warn' | undefined {
  if (!window) return undefined;
  const pct = Math.round((context / window) * 100); // as the footer shows it
  return pct >= RED_AT ? 'fail' : pct >= AMBER_AT ? 'warn' : undefined;
}

function shortModel(model: string): string {
  const m = /claude-(opus|sonnet|haiku|fable)-([\d-]+)/.exec(model);
  if (!m) return model;
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2].replace('-', '.')}`;
}
