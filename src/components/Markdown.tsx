/**
 * Safe Markdown: no raw HTML (react-markdown escapes it), links sanitized by
 * react-markdown's default URL transform and opened outside Vactory, and
 * images rendered as links so nothing is fetched from remote hosts.
 */
import { createContext, memo, useContext, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import type { PluggableList } from 'unified';
import { remarkLinearLinks } from '../lib/linear';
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
  img: ({ src, alt }) => (
    <a className="md-image-link" href={typeof src === 'string' ? src : undefined} target="_blank" rel="noopener noreferrer nofollow">
      {alt || 'image'}
    </a>
  ),
};

export const Markdown = memo(function Markdown({ text: raw, className, writing = false }: { text: string; className?: string; writing?: boolean }) {
  const linear = useStore((s) => s.linear);
  const remarkPlugins = useMemo<PluggableList>(() => (linear ? [remarkGfm, [remarkLinearLinks, linear]] : [remarkGfm]), [linear]);
  // YAML frontmatter (skills, rules, agents) is shown as data, not rendered as prose.
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  const text = fm ? `\`\`\`yaml\n${fm[1]}\n\`\`\`\n\n${raw.slice(fm[0].length)}` : raw;
  return (
    <div className={`md ${className ?? ''}`}>
      <Writing.Provider value={writing}>
        <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]} components={components}>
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
