import { Ban, Check, ChevronRight, CircleHelp, LoaderCircle, Square, X } from 'lucide-react';
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import type { DecisionPayload, VizComponent } from '../../shared/protocol';
import { deriveStatus, type Item, type SessionState } from '../../shared/session';
import { describeTool, describeToolInProgress, summarizeTools } from '../lib/format';
import { setInspector } from '../lib/store';
import { CodeBlock, Markdown } from './Markdown';
import { FlagButton } from './Observation';
import { EvidenceLabel } from './viz/Evidence';

type Tool = Extract<Item, { kind: 'tool' }>;
type Request = Extract<Item, { kind: 'permission' | 'question' }>;
type Block =
  | { kind: 'text'; item: Extract<Item, { kind: 'text' }> }
  | { kind: 'notice'; item: Extract<Item, { kind: 'notice' }> }
  | { kind: 'tools'; id: string; category: string; tools: Tool[] }
  | { kind: 'request'; item: Request };
type Message = { kind: 'user'; item: Extract<Item, { kind: 'user' }> } | { kind: 'claude'; id: string; blocks: Block[] };

const CATEGORY: Record<string, string> = { Read: 'read', Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit', Bash: 'bash', Glob: 'search', Grep: 'search', WebSearch: 'web', WebFetch: 'web' };

/** Groups the flat item list into messages, and consecutive tool calls of one kind into one row. */
function buildMessages(items: Item[]): Message[] {
  const questionTools = new Set(items.filter((i): i is Extract<Item, { kind: 'question' }> => i.kind === 'question').map((q) => q.toolUseId));
  const out: Message[] = [];
  const claude = (): Block[] => {
    const last = out[out.length - 1];
    if (last?.kind === 'claude') return last.blocks;
    const m: Message = { kind: 'claude', id: `m-${out.length}`, blocks: [] };
    out.push(m);
    return m.blocks;
  };
  for (const it of items) {
    if (it.kind === 'user') {
      out.push({ kind: 'user', item: it });
      continue;
    }
    if (it.kind === 'tool') {
      if (it.parentToolUseId || questionTools.has(it.id)) continue; // shown inside its parent / as a decision
      const blocks = claude();
      const category = CATEGORY[it.name] ?? it.name;
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'tools' && last.category === category) last.tools.push(it);
      else blocks.push({ kind: 'tools', id: it.id, category, tools: [it] });
      continue;
    }
    if (it.kind === 'permission' || it.kind === 'question') claude().push({ kind: 'request', item: it });
    else claude().push({ kind: it.kind, item: it } as Block);
  }
  return out;
}

export function Conversation({ state, projectName }: { state: SessionState; projectName: string }) {
  const messages = useMemo(() => buildMessages(state.items), [state.items]);
  const children = useMemo(() => {
    const m = new Map<string, Tool[]>();
    for (const it of state.items) if (it.kind === 'tool' && it.parentToolUseId) m.set(it.parentToolUseId, [...(m.get(it.parentToolUseId) ?? []), it]);
    return m;
  }, [state.items]);
  const status = deriveStatus(state);
  const live = status === 'running' || status === 'starting' || status === 'waiting_permission' || status === 'waiting_input';
  const root = state.info?.cwd;

  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  const last = state.items[state.items.length - 1];
  const working = (status === 'running' || status === 'starting') && !(last?.kind === 'text' && last.streaming);
  const runningTool = [...state.items].reverse().find((i): i is Tool => i.kind === 'tool' && i.status === 'running' && !i.parentToolUseId);
  const runningDesc = runningTool ? describeToolInProgress(runningTool, root) : null;
  // Tool calls that are blocked on the person, not running.
  const awaitingPermission = useMemo(
    () => new Set(state.items.filter((i): i is Extract<Item, { kind: 'permission' }> => i.kind === 'permission' && i.status === 'pending').map((p) => p.toolUseId)),
    [state.items],
  );
  const workingText = status === 'starting' ? 'Starting Claude Code…' : state.thinking ? 'Thinking…' : runningDesc ? `${runningDesc.verb} ${runningDesc.target}` : 'Working…';
  const workingRow = working ? (
    <div className="working">
      <LoaderCircle size={13} className="spin" />
      <span>{workingText}</span>
    </div>
  ) : null;
  const lastIsClaude = messages[messages.length - 1]?.kind === 'claude';

  return (
    <div
      className="thread"
      ref={scroller}
      aria-live="polite"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      <div>
        {messages.length === 0 && !working ? (
          <div className="empty" style={{ height: 'auto', paddingTop: '12vh' }}>
            <h2>Start a Claude Code session</h2>
            <p>
              Claude Code runs in <b>{projectName}</b> with your usual settings, hooks and skills. Send a message or choose a project skill.
            </p>
          </div>
        ) : null}
        {messages.map((m, i) =>
          m.kind === 'user' ? (
            <UserMessage key={m.item.id} item={m.item} />
          ) : (
            <div key={m.id} className="message">
              <div className="who">
                <span className="avatar claude">✳</span>Claude Code
                <FlagButton refKind="message" refId={firstId(m.blocks)} label={labelOf(m.blocks)} className="flag-hover" />
              </div>
              <div className="bubble">
                {m.blocks.map((b) => renderBlock(b, state, children, root, live, awaitingPermission))}
                {i === messages.length - 1 ? workingRow : null}
              </div>
            </div>
          ),
        )}
        {!lastIsClaude && working ? (
          <div className="message">
            <div className="who">
              <span className="avatar claude">✳</span>Claude Code
            </div>
            <div className="bubble">{workingRow}</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function firstId(blocks: Block[]): string {
  const b = blocks[0];
  return b ? (b.kind === 'tools' ? b.id : b.item.id) : 'message';
}
function labelOf(blocks: Block[]): string {
  const t = blocks.find((b): b is Extract<Block, { kind: 'text' }> => b.kind === 'text');
  return t ? t.item.text.slice(0, 120) : 'Claude Code message';
}

function renderBlock(b: Block, state: SessionState, children: Map<string, Tool[]>, root: string | undefined, live: boolean, awaiting: Set<string | undefined>) {
  switch (b.kind) {
    case 'text':
      return <AssistantText key={b.item.id} item={b.item} />;
    case 'tools':
      return <ToolGroup key={b.id} tools={b.tools} children={children} root={root} live={live} awaiting={awaiting} />;
    case 'request':
      return <RequestPointer key={b.item.id} item={b.item} state={state} />;
    case 'notice':
      return b.item.level === 'error' ? (
        <div key={b.item.id} className="alert">
          <b>{b.item.text}</b>
          <button className="inline-action" onClick={() => setInspector({ inspectorOpen: true, inspectorTab: 'context' })}>
            See details ↗
          </button>
        </div>
      ) : (
        <p key={b.item.id} className={`thread-note ${b.item.level === 'warning' ? 'warn' : ''}`}>
          {b.item.text}
        </p>
      );
  }
}

const UserMessage = memo(function UserMessage({ item }: { item: Extract<Item, { kind: 'user' }> }) {
  const slash = /^\/[\w:.-]+/.test(item.text);
  return (
    <div className="message user">
      <FlagButton refKind="message" refId={item.id} label={item.text.slice(0, 120)} className="flag-hover" />
      <div className="bubble">{slash ? <span className="slash">{item.text}</span> : item.text}</div>
    </div>
  );
});

const AssistantText = memo(function AssistantText({ item }: { item: Extract<Item, { kind: 'text' }> }) {
  return (
    <div className={`text-block ${item.streaming ? 'streaming' : ''}`}>
      <Markdown text={item.text} />
    </div>
  );
});

/**
 * Decisions are answered in the inspector (the conversation stays a conversation);
 * the thread shows where Claude is waiting, and afterwards what was decided.
 */
function RequestPointer({ item, state }: { item: Request; state: SessionState }) {
  const ids = item.kind === 'permission' ? [`request:${item.id}`] : item.questions.map((_, i) => `request:${item.id}:${i}`);
  const comps = ids.map((id) => state.components[id]).filter(Boolean) as VizComponent<'decision'>[];
  const open = () => setInspector({ inspectorOpen: true, inspectorTab: 'context' });
  if (item.status === 'pending') {
    const d = comps[0]?.payload as DecisionPayload | undefined;
    return (
      <div className="alert amber">
        <b>{item.kind === 'permission' ? 'Permission needed' : 'Decision needed'}</b>
        <p>{d?.question ?? (item.kind === 'permission' ? `Claude wants to use ${item.toolName}.` : 'Claude has a question for you.')}</p>
        <button className="inline-action" onClick={open}>
          {item.kind === 'permission' ? 'Review in the inspector ↗' : 'Open decision ↗'}
        </button>
      </div>
    );
  }
  if (!comps.length) return <p className="thread-note">{item.kind === 'permission' ? `Permission for ${item.toolName}: ${item.status}` : `Question: ${item.status}`}</p>;
  return (
    <>
      {comps.map((c) => {
        const d = c.payload as DecisionPayload;
        const r = d.resolution;
        const allowed = r?.selected.includes('allowed');
        const denied = r?.selected.includes('denied');
        const answer = r
          ? r.outcome === 'cancelled'
            ? 'No longer needed'
            : allowed
              ? `Allowed${r.custom ? ` — ${r.custom}` : ''}`
              : denied || r.outcome === 'declined'
                ? `Denied${r.custom ? ` — “${r.custom}”` : ''}`
                : (r.custom ?? d.options.filter((o) => r.selected.includes(o.id)).map((o) => o.label).join(', '))
          : item.status;
        const ok = r?.outcome === 'answered' && !denied;
        return (
          <div key={c.id} className="resolved-line">
            {ok ? <Check size={13} className="check" /> : <X size={13} />}
            <span>{d.question}</span>
            <b>{answer}</b>
            {r && r.outcome !== 'cancelled' ? <EvidenceLabel evidence={c.evidence} /> : null}
          </div>
        );
      })}
    </>
  );
}

const STATUS_ICON: Record<Tool['status'], ReactElement> = {
  running: <LoaderCircle size={12} className="spin" />,
  success: <Check size={12} strokeWidth={2.5} />,
  error: <span style={{ fontWeight: 700 }}>!</span>,
  denied: <Ban size={12} />,
  interrupted: <Square size={10} />,
  unknown: <CircleHelp size={12} />,
};

function groupStatus(tools: Tool[], live: boolean): Tool['status'] {
  if (live && tools.some((t) => t.status === 'running')) return 'running';
  if (tools.some((t) => t.status === 'error')) return 'error';
  if (tools.some((t) => t.status === 'denied')) return 'denied';
  if (tools.some((t) => t.status === 'interrupted')) return 'interrupted';
  if (tools.some((t) => t.status === 'unknown' || t.status === 'running')) return 'unknown';
  return 'success';
}

function ToolGroup({ tools, children, root, live, awaiting }: { tools: Tool[]; children: Map<string, Tool[]>; root?: string; live: boolean; awaiting: Set<string | undefined> }) {
  const [open, setOpen] = useState(false);
  const status = groupStatus(tools, live);
  const failed = tools.filter((t) => t.status === 'error').length;
  const blocked = tools.find((t) => awaiting.has(t.id));
  let label: string;
  if (blocked) {
    const d = describeTool(blocked, root);
    label = `Waiting for permission · ${d.target || blocked.name}`;
  } else if (tools.length === 1) {
    const d = status === 'running' ? describeToolInProgress(tools[0], root) : describeTool(tools[0], root);
    label = `${d.verb} ${d.target}`.trim();
  } else label = summarizeTools(tools);
  if (failed && tools.length > 1) label += ` · ${failed} failed`;
  return (
    <div className={`tool ${open ? 'open' : ''}`}>
      <button className="tool-summary" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`tool-icon ${status === 'success' ? 'check' : status === 'error' ? 'fail' : ''}`}>{STATUS_ICON[status]}</span>
        <span className="label">{label}</span>
        <ChevronRight size={13} className="chev" />
      </button>
      {open ? (
        <div className="tool-detail">
          {tools.map((t) => (
            <ToolStep key={t.id} tool={t} nested={children.get(t.id) ?? []} root={root} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ToolStep({ tool, nested = [], root, compact }: { tool: Tool; nested?: Tool[]; root?: string; compact?: boolean }) {
  const d = describeTool(tool, root);
  const input = (tool.input ?? {}) as Record<string, any>;
  let inputView: ReactElement;
  if (tool.name === 'Bash' && typeof input.command === 'string') inputView = <CodeBlock code={input.command} language="bash" />;
  else if ((tool.name === 'Edit' || tool.name === 'MultiEdit') && typeof input.old_string === 'string') {
    const diff = [...input.old_string.split('\n').map((l: string) => `-${l}`), ...String(input.new_string ?? '').split('\n').map((l: string) => `+${l}`)].join('\n');
    inputView = <CodeBlock code={diff} language="diff" />;
  } else if (tool.name === 'Write' && typeof input.content === 'string') {
    const lines = input.content.split('\n');
    inputView = <CodeBlock code={lines.slice(0, 60).join('\n') + (lines.length > 60 ? `\n… ${lines.length - 60} more lines` : '')} />;
  } else inputView = <CodeBlock code={JSON.stringify(tool.input, null, 2)} language="json" />;
  return (
    <div className="tool-step" id={`tool-${tool.id}`}>
      {!compact ? (
        <div className="tool-step-head">
          <span className={`tool-icon ${tool.status === 'success' ? 'check' : tool.status === 'error' ? 'fail' : ''}`}>{STATUS_ICON[tool.status]}</span>
          <span>{d.verb}</span>
          <span className="target">{d.target}</span>
          <FlagButton refKind="tool" refId={tool.id} label={`${d.verb} ${d.target}`} />
        </div>
      ) : null}
      <div className="detail-label">Input</div>
      {inputView}
      {tool.denial ? (
        <p className="small" style={{ marginTop: 6 }}>
          {tool.denial}
        </p>
      ) : null}
      {nested.length ? (
        <>
          <div className="detail-label">Steps ({nested.length})</div>
          <div className="nested-steps">
            {nested.map((n) => (
              <ToolStep key={n.id} tool={n} root={root} />
            ))}
          </div>
        </>
      ) : null}
      {tool.result !== undefined ? (
        <>
          <div className="detail-label">
            Output{tool.status === 'error' ? ' · error' : ''}
            {tool.resultTruncated ? ' · truncated' : ''}
          </div>
          <pre className="raw">{tool.result || '(no output)'}</pre>
        </>
      ) : tool.status === 'unknown' ? (
        <p className="small" style={{ marginTop: 6 }}>
          No result was recorded in the transcript.
        </p>
      ) : null}
    </div>
  );
}
