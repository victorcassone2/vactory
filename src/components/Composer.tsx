import { ArrowUp, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Command, SessionStatus } from '../../shared/session';
import { api } from '../lib/api';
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
}: {
  sessionId: string;
  status: SessionStatus;
  live: boolean;
  model?: string;
  commands: Command[];
  projectSkills: SkillOption[];
  permissionMode?: string;
  factoryDefault?: string | null;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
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
    if (!body || busy) return;
    setBusy(true);
    try {
      await api(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: body } });
      setText('');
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
  // Before Claude Code reports a mode, show what Factory will start it in; '' = Claude Code's own setting.
  const mode = permissionMode ?? factoryDefault ?? '';
  const known = mode === '' || MODES.some((m) => m.id === mode);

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
      <div className="composer">
        <textarea
          ref={ref}
          value={text}
          aria-label="Message Claude Code"
          placeholder={running ? 'Send a follow-up — Claude reads it when ready…' : 'Message Claude Code…'}
          onChange={(e) => {
            setText(e.target.value);
            setMenuIndex(0);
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
          <button className="send" onClick={send} disabled={!text.trim() || busy} aria-label="Send message">
            <ArrowUp size={17} strokeWidth={2.4} />
          </button>
        </div>
      </div>
      <div className="compose-notice">
        <span>
          {model ? shortModel(model) : 'Claude Code'} · {live ? 'local session' : 'starts when you send'}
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
