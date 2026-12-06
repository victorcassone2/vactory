/**
 * Safe Markdown: no raw HTML (react-markdown escapes it), links sanitized by
 * react-markdown's default URL transform and opened outside Vactory, and
 * images rendered as links so nothing is fetched from remote hosts. A ticket's
 * description may show images uploaded to Linear, which Vactory itself fetches.
 */
import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import type { PluggableList } from 'unified';
import { LINEAR_UPLOAD_PREFIX } from '../../shared/tickets';
import { remarkLinearLinks } from '../lib/linear';
import { linearImage } from '../lib/linearImages';
import { useStore } from '../lib/store';
import { MermaidDiagram } from './Mermaid';

/** True while Claude is still writing this text, so diagrams wait until they are complete. */
const Writing = createContext(false);

type HastNode = { type: string; value?: string; tagName?: string; properties?: { className?: unknown }; children?: HastNode[] };
const textOf = (n: HastNode): string => (n.type === 'text' ? (n.value ?? '') : (n.children ?? []).map(textOf).join(''));

/** ```mermaid blocks draw as diagrams; every other code block stays code. */
function Pre({ node, children }: { node?: HastNode; children?: React.ReactNode }) {
  const writing = useContext(Writing);
  const code = node?.children?.find((c) => c.tagName === 'code');
  const classes = code?.properties?.className;
  if (code && Array.isArray(classes) && classes.includes('language-mermaid')) return <MermaidDiagram code={textOf(code)} pending={writing} />;
  return <pre>{children}</pre>;
}

const components: Components = {
  pre: Pre as Components['pre'],
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  img: ({ src, alt }) => <ImageLink src={typeof src === 'string' ? src : undefined} alt={alt} />,
};

function ImageLink({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  return (
    <a className="md-image-link" href={src} target="_blank" rel="noopener noreferrer nofollow" title={title}>
      {alt || 'image'}
    </a>
  );
}

/** An image uploaded to Linear, fetched through Vactory; anything else stays a link. */
function LinearImage({ src, alt }: { src?: string; alt?: string }) {
  const ok = !!src && src.startsWith(LINEAR_UPLOAD_PREFIX);
  const [data, setData] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!ok) return;
    let alive = true;
    linearImage(src!).then(
      (r) => alive && setData(`data:${r.mediaType};base64,${r.data}`),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [src, ok]);
  if (!ok || error) return <ImageLink src={src} alt={alt} title={error ?? undefined} />;
  if (!data) return <span className="linear-image loading">{alt || 'Image'}…</span>;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer nofollow" title="Open in Linear">
      <img className="linear-image" src={data} alt={alt ?? ''} />
    </a>
  );
}

const ticketComponents: Components = { ...components, img: ({ src, alt }) => <LinearImage src={typeof src === 'string' ? src : undefined} alt={alt} /> };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

/** Raw HTML as plain text: comments and tags removed, the text between them kept. */
export const htmlToText = (html: string) =>
  html
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/<\/?[a-zA-Z][^<>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]);

type MdNode = { type: string; value?: string; children?: MdNode[] };
const FLOW = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

/**
 * A remark step for text whose authors write in HTML (review bots): each raw HTML node becomes its
 * text, so nothing renders as HTML and nothing readable is lost. Code keeps its `<` as written.
 */
function remarkHtmlAsText() {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((c): MdNode[] => {
      if (c.type !== 'html') return (walk(c), [c]);
      const text = htmlToText(c.value ?? '');
      if (!FLOW.has(node.type)) return text ? [{ type: 'text', value: text }] : [];
      return text.trim() ? [{ type: 'paragraph', children: [{ type: 'text', value: text.trim() }] }] : [];
    });
  };
  return (tree: MdNode) => walk(tree);
}

/** `htmlAsText`: raw HTML shows as its text, its tags dropped (review bots write most of their comments in HTML). */
export const Markdown = memo(function Markdown({ text: raw, className, writing = false, linearImages = false, htmlAsText = false }: { text: string; className?: string; writing?: boolean; linearImages?: boolean; htmlAsText?: boolean }) {
  const linear = useStore((s) => s.linear);
  const remarkPlugins = useMemo<PluggableList>(() => [remarkGfm, ...(linear ? [[remarkLinearLinks, linear] as const] : []), ...(htmlAsText ? [remarkHtmlAsText] : [])] as PluggableList, [linear, htmlAsText]);
  // YAML frontmatter (skills, rules, agents) is shown as data, not rendered as prose.
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  const text = fm ? `\`\`\`yaml\n${fm[1]}\n\`\`\`\n\n${raw.slice(fm[0].length)}` : raw;
  return (
    <div className={`md ${className ?? ''}`}>
      <Writing.Provider value={writing}>
        <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]} components={linearImages ? ticketComponents : components}>
          {text}
        </ReactMarkdown>
      </Writing.Provider>
    </div>
  );
});

export function CodeBlock({ code, language, className }: { code: string; language?: string; className?: string }) {
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return <Markdown className={className} text={`${fence}${language ?? ''}\n${code}\n${fence}`} />;
}
