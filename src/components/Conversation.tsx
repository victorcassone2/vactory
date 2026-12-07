import { ArrowDown, Ban, Check, ChevronRight, CircleHelp, FileText, Image as ImageIcon, LoaderCircle, Square, X } from 'lucide-react';
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { splitReply } from '../../shared/newTicketDraft';
import type { DecisionPayload, VizComponent } from '../../shared/protocol';
import { deriveStatus, isWorking, type BackgroundTask, type Item, type SessionState } from '../../shared/session';
import { describeTool, describeToolInProgress } from '../lib/format';
import { linkifyIssues } from '../lib/linear';
import { setInspector, useStore } from '../lib/store';
import { CodeBlock, Markdown } from './Markdown';
import { ReplyDraftCard, TicketButton } from './NewTicket';
import { FlagButton } from './Observation';
import { EvidenceLabel } from './viz/Evidence';

type Tool = Extract<Item, { kind: 'tool' }>;
type Request = Extract<Item, { kind: 'permission' | 'question' }>;
type Block =
  | { kind: 'text'; item: Extract<Item, { kind: 'text' }> }
  | { kind: 'notice'; item: Extract<Item, { kind: 'notice' }> }
  | { kind: 'tools'; id: string; tools: Tool[] }
  | { kind: 'request'; item: Request };
type Message = { kind: 'user'; item: Extract<Item, { kind: 'user' }> } | { kind: 'claude'; id: string; blocks: Block[] };

/** Groups the flat item list into messages, and each run of consecutive tool calls into one block. */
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
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'tools') last.tools.push(it);
      else blocks.push({ kind: 'tools', id: it.id, tools: [it] });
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
  const live = isWorking(status);
  const root = state.info?.cwd;

  // Follows new output only while the person is at the bottom. Any upward scroll stops following at
  // once (wheel and scrollbar input are seen before the browser scrolls, so a streaming re-render can't
  // snap back first); reaching the bottom again, or sending a message, resumes it.
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const follow = (on: boolean) => {
    stick.current = on;
    setAway(!on);
  };
  const lastUserId = useRef<string | null>(null);
  let latestUserId: string | null = null;
  for (let i = state.items.length - 1; i >= 0; i--) {
    const it = state.items[i];
    if (it.kind === 'user') {
      latestUserId = it.id;
      break;
    }
  }
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (latestUserId !== lastUserId.current) {
      if (lastUserId.current !== null) follow(true); // the person just sent something: show it
      lastUserId.current = latestUserId;
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  });
  const toLatest = () => {
    follow(true);
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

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
  const backgroundRow = state.background.length ? <BackgroundRow tasks={state.background} /> : null;
  const lastMessage = messages[messages.length - 1];
  const lastIsClaude = lastMessage?.kind === 'claude';
  // While Claude works through tool calls, their line is the status line: one row, not a list.
  const statusOnSteps = working && lastMessage?.kind === 'claude' && lastMessage.blocks[lastMessage.blocks.length - 1]?.kind === 'tools';

  return (
    <div
      className="thread"
      ref={scroller}
      aria-live="polite"
      onWheel={(e) => e.deltaY < 0 && stick.current && follow(false)}
      onPointerDown={(e) => {
        // A press on the scrollbar itself (not the content): the person is taking over scrolling.
        const el = e.currentTarget;
        if (e.target === el && e.clientX >= el.getBoundingClientRect().right - (el.offsetWidth - el.clientWidth)) follow(false);
      }}
      onScroll={(e) => {
        const el = e.currentTarget;
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        // Keyboard and touch scrolling show up here; content growing never moves scrollTop up.
        if (el.scrollTop < lastTop.current - 1 && distance > 2) {
          if (stick.current) follow(false);
        } else if (!stick.current && el.scrollTop > lastTop.current && distance <= 24) follow(true); // scrolled back down (the end moves while streaming)
        lastTop.current = el.scrollTop;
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
            <UserMessage key={m.item.id} item={m.item} sessionId={state.sessionId} />
          ) : (
            <div key={m.id} className="message claude">
              <FlagButton refKind="message" refId={firstId(m.blocks)} label={labelOf(m.blocks)} className="flag-hover message-flag" />
              <TicketButton sessionId={state.sessionId} quote={textOf(m.blocks)} className="flag-hover message-flag second" />
              <div className="bubble">
                {m.blocks.map((b, j) => renderBlock(b, state, children, root, live, awaitingPermission, statusOnSteps && i === messages.length - 1 && j === m.blocks.length - 1 ? workingText : null))}
                {i === messages.length - 1 && !statusOnSteps ? workingRow : null}
                {i === messages.length - 1 ? backgroundRow : null}
              </div>
            </div>
          ),
        )}
        {!lastIsClaude && (working || backgroundRow) ? (
          <div className="message claude">
            <div className="bubble">
              {workingRow}
              {backgroundRow}
            </div>
          </div>
        ) : null}
        {away ? (
          <button className="to-latest" onClick={toLatest}>
            <ArrowDown size={13} /> {live ? 'Follow latest' : 'Jump to latest'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function firstId(blocks: Block[]): string {
  const b = blocks[0];
  return b ? (b.kind === 'tools' ? b.id : b.item.id) : 'message';
}
/** What Claude said in this message, without the tool calls in between. */
function textOf(blocks: Block[]): string {
  return blocks.flatMap((b) => (b.kind === 'text' ? [b.item.text] : [])).join('\n\n');
}
function labelOf(blocks: Block[]): string {
  const t = blocks.find((b): b is Extract<Block, { kind: 'text' }> => b.kind === 'text');
  return t ? t.item.text.slice(0, 120) : 'Claude Code message';
}

function renderBlock(b: Block, state: SessionState, children: Map<string, Tool[]>, root: string | undefined, live: boolean, awaiting: Set<string | undefined>, activity: string | null) {
  switch (b.kind) {
    case 'text':
      return <AssistantText key={b.item.id} item={b.item} projectId={state.projectId} sessionId={state.sessionId} />;
    case 'tools':
      return <Steps key={b.id} tools={b.tools} children={children} root={root} live={live} awaiting={awaiting} activity={activity} />;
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

const UserMessage = memo(function UserMessage({ item, sessionId }: { item: Extract<Item, { kind: 'user' }>; sessionId: string }) {
  const linear = useStore((s) => s.linear);
  const slash = /^\/[\w:.-]+/.test(item.text);
  return (
    <div className="message user">
      <TicketButton sessionId={sessionId} quote={item.text} className="flag-hover" />
      <FlagButton refKind="message" refId={item.id} label={(item.text || item.attachments?.map((x) => x.name).join(', ') || '').slice(0, 120)} className="flag-hover" />
      <div className="bubble">
        {item.text ? slash ? <span className="slash">{linkifyIssues(item.text, linear)}</span> : linkifyIssues(item.text, linear) : null}
        {item.attachments?.length ? (
          <ul className="sent-attachments" aria-label="Attachments">
            {item.attachments.map((a, i) => (
              <li key={i}>
                {a.kind === 'image' ? <ImageIcon size={13} /> : <FileText size={13} />}
                {a.name}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
});

const AssistantText = memo(function AssistantText({ item, projectId, sessionId }: { item: Extract<Item, { kind: 'text' }>; projectId: string; sessionId: string }) {
  const parts = useMemo(() => (item.streaming ? [item.text] : splitReply(item.text)), [item]);
  return (
    <div className={`text-block ${item.streaming ? 'streaming' : ''}`}>
      {parts.map((p, i) => (typeof p === 'string' ? <Markdown key={i} text={p} writing={item.streaming} /> : <ReplyDraftCard key={i} projectId={projectId} sessionId={sessionId} messageId={item.messageId} d={p} />))}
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

/**
 * A run of tool calls as one quiet line: what Claude is doing right now while it works, otherwise how
 * many steps it took. Waiting for permission and failed steps stay visible on the line; everything else
 * is one click away.
 */
function Steps({ tools, children, root, live, awaiting, activity }: { tools: Tool[]; children: Map<string, Tool[]>; root?: string; live: boolean; awaiting: Set<string | undefined>; activity: string | null }) {
  const [open, setOpen] = useState(false);
  const blocked = tools.find((t) => awaiting.has(t.id));
  const status = activity ? 'running' : groupStatus(tools, live);
  const failed = tools.filter((t) => t.status === 'error').length;
  const count = `${tools.length} step${tools.length === 1 ? '' : 's'}`;
  const label = blocked ? `Waiting for permission · ${describeTool(blocked, root).target || blocked.name}` : (activity ?? `${count}${failed ? ` · ${failed} failed` : ''}`);
  return (
    <div className={`tool steps ${open ? 'open' : ''}`}>
      <button className="tool-summary" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? undefined : `Show the ${count}`}>
        <span className={`tool-icon ${status === 'success' ? 'check' : status === 'error' ? 'fail' : ''}`}>{STATUS_ICON[status]}</span>
        <span className="label">{label}</span>
        <ChevronRight size={13} className="chev" />
      </button>
      {open ? (
        <div className="steps-list">
          {tools.map((t) => (
            <ToolRow key={t.id} tool={t} nested={children.get(t.id) ?? []} root={root} live={live} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Work Claude started in the background, still running after its turn ended. */
function BackgroundRow({ tasks }: { tasks: BackgroundTask[] }) {
  const [open, setOpen] = useState(false);
  const kind = (t: BackgroundTask) => (t.type === 'local_bash' ? 'Command' : t.type && /agent/i.test(t.type) ? 'Agent' : 'Task');
  const label = tasks.length === 1 ? `In the background: ${tasks[0].description}` : `${tasks.length} tasks running in the background`;
  return (
    <div className={`tool steps background-tasks ${open ? 'open' : ''}`}>
      <button className="tool-summary" onClick={() => setOpen(!open)} aria-expanded={open} title="Claude reports back when they finish">
        <span className="tool-icon">
          <LoaderCircle size={12} className="spin" />
        </span>
        <span className="label">{label}</span>
        <ChevronRight size={13} className="chev" />
      </button>
      {open ? (
        <ul className="steps-list background-list">
          {tasks.map((t) => (
            <li key={t.id}>
              <span className="background-kind">{kind(t)}</span> {t.description}
            </li>
          ))}
          <li className="background-hint">Claude reports back when they finish.</li>
        </ul>
      ) : null}
    </div>
  );
}

/** One tool call: its description, opening to its input and output. */
function ToolRow({ tool, nested, root, live }: { tool: Tool; nested: Tool[]; root?: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  const status = groupStatus([tool], live);
  const d = status === 'running' ? describeToolInProgress(tool, root) : describeTool(tool, root);
  return (
    <div className={`tool ${open ? 'open' : ''}`}>
      <button className="tool-summary" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`tool-icon ${status === 'success' ? 'check' : status === 'error' ? 'fail' : ''}`}>{STATUS_ICON[status]}</span>
        <span className="label">{`${d.verb} ${d.target}`.trim()}</span>
        <ChevronRight size={13} className="chev" />
      </button>
      {open ? (
        <div className="tool-detail">
          <ToolStep tool={tool} nested={nested} root={root} />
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
