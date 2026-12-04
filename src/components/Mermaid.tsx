/**
 * Mermaid diagrams (statecharts and the like) drawn in place, locally. The library loads only when a
 * diagram appears. Strict security: labels cannot carry HTML or scripts. Click to open full-size.
 */
import { Code2, Copy, Maximize2, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { toast } from '../lib/store';

type MermaidApi = (typeof import('mermaid'))['default'];
let loading: Promise<MermaidApi> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;

const dark = () => !document.documentElement.classList.contains('light') && matchMedia('(prefers-color-scheme: dark)').matches;

/** Renders one diagram at a time: Mermaid draws in a shared off-screen element. */
function render(code: string): Promise<string> {
  loading ??= import('mermaid').then((m) => m.default);
  const job = queue.then(async () => {
    const mermaid = await loading!;
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark() ? 'dark' : 'default', fontFamily: 'inherit' });
    const { svg } = await mermaid.render(`mermaid-${++counter}`, code);
    return svg;
  });
  queue = job.catch(() => {});
  return job;
}

export function MermaidDiagram({ code, pending }: { code: string; pending?: boolean }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (pending) return; // half-written diagrams would only flicker as errors
    let alive = true;
    setError(null);
    render(code.trim()).then(
      (s) => alive && setSvg(s),
      (e) => alive && (setSvg(null), setError(String(e?.message ?? e).split('\n')[0])),
    );
    return () => {
      alive = false;
    };
  }, [code, pending]);

  const copy = () => void navigator.clipboard.writeText(code).then(() => toast('Mermaid copied'));
  const source = <pre className="diagram-source">{code}</pre>;

  if (pending || (!svg && !error)) {
    return (
      <div className="diagram">
        <p className="diagram-note">{pending ? 'Drawing the diagram when Claude finishes writing it…' : 'Drawing…'}</p>
        {source}
      </div>
    );
  }
  if (error) {
    return (
      <div className="diagram">
        <p className="diagram-note">Couldn’t draw this diagram: {error}</p>
        {source}
      </div>
    );
  }
  const onKey = (e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(true));
  return (
    <div className="diagram">
      <div className="diagram-canvas" role="button" tabIndex={0} title="Open full-size" onClick={() => setOpen(true)} onKeyDown={onKey} dangerouslySetInnerHTML={{ __html: svg! }} />
      <div className="diagram-actions">
        <button className="secondary tiny" onClick={() => setOpen(true)}>
          <Maximize2 size={12} /> Open
        </button>
        <button className="secondary tiny" onClick={() => setShowSource(!showSource)}>
          <Code2 size={12} /> {showSource ? 'Hide Mermaid' : 'Mermaid'}
        </button>
        <button className="secondary tiny" onClick={copy}>
          <Copy size={12} /> Copy
        </button>
      </div>
      {showSource ? source : null}
      {open ? <DiagramViewer svg={svg!} onCopy={copy} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function DiagramViewer({ svg, onCopy, onClose }: { svg: string; onCopy: () => void; onClose: () => void }) {
  const [actual, setActual] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // Actual size: the diagram's own width (from its viewBox); otherwise it scales to the window.
  useEffect(() => {
    const el = body.current?.querySelector('svg');
    if (!el) return;
    const width = el.viewBox?.baseVal?.width;
    el.style.width = actual && width ? `${width}px` : '';
  }, [actual]);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="diagram-viewer" role="dialog" aria-label="Diagram" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="diagram-viewer-bar">
        <button className="secondary tiny" onClick={() => setActual(!actual)}>
          {actual ? 'Fit to window' : 'Actual size'}
        </button>
        <button className="secondary tiny" onClick={onCopy}>
          <Copy size={12} /> Copy Mermaid
        </button>
        <button className="icon-button" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div ref={body} className={`diagram-viewer-body ${actual ? 'actual' : ''}`} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}
