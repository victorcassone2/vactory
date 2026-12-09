/**
 * Comments whose authors write in HTML (review bots), shown without rendering any of it: raw HTML becomes
 * its text. One thing is kept, because it decides what is read first: what the author folded
 * (<details>) stays folded, under its summary.
 */

import { HTML_COMMENT as COMMENT, htmlToText } from '../../shared/htmlText';

export { htmlToText };

const SUMMARY = /<summary\b[^<>]*>([\s\S]*?)<\/summary\s*>/i;
const isOpen = (attributes: string) => /\sopen\b/i.test(attributes);

/** What is read before anything is unfolded, as text: to judge how long a comment is. `titles`: with the titles of what is folded. */
export function unfoldedText(text: string, titles = true): string {
  // Innermost first, until none is left.
  const inner = /<details\b([^<>]*)>((?:(?!<details\b)[\s\S])*?)<\/details\s*>/gi;
  let before = '';
  // A tag quoted in code is no tag.
  const asText = text.replace(/^ *(```+|~~~+)[\s\S]*?^ *\1/gm, (code) => code.replace(/</g, '‹'));
  for (let t = asText.replace(COMMENT, ''); ; ) {
    before = t;
    t = t.replace(inner, (_, attributes: string, body: string) => (isOpen(attributes) ? body : titles ? (SUMMARY.exec(body)?.[1] ?? '') : ''));
    if (t === before) return htmlToText(t).replace(/\n\s*\n/g, '\n').trim();
  }
}

/**
 * A message on one line, for a preview: its text without Markdown's marks or what its author folded.
 * Only marks go: the # in Refund#amount, the _ in snake_case and the * in 2*3 stay.
 */
export function plainLine(body: string): string {
  return unfoldedText(body, false)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+)/gm, '')
    .replace(/`+|~~|\*\*|__/g, '')
    .replace(/(^|[^\w*])[*_](?=\S)|(?<=\S)[*_](?![\w*])/g, '$1')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type MdNode = { type: string; value?: string; children?: MdNode[]; data?: { hName: string; hProperties?: Record<string, unknown> } };
const FLOW = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);
const textNode = (value: string): MdNode => ({ type: 'text', value });

/**
 * A remark step: each raw HTML node becomes its text, so nothing renders as HTML and nothing readable is
 * lost. Markdown between <details> and </details> is in nodes of its own, so those are gathered under one
 * that Vactory draws itself. Code keeps its `<` as written.
 */
export function remarkHtmlAsText() {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    if (!FLOW.has(node.type)) {
      node.children = node.children.flatMap((c): MdNode[] => {
        if (c.type !== 'html') return (walk(c), [c]);
        const text = htmlToText(c.value ?? '');
        return text ? [textNode(text)] : [];
      });
      return;
    }
    // The folds around the current place, outermost first. One never closed ends with its parent, as in a browser.
    const top: MdNode = { type: 'root', children: [] };
    const around = [top];
    const add = (c: MdNode) => around.at(-1)!.children!.push(c);
    for (const c of node.children) {
      if (c.type !== 'html') {
        walk(c);
        add(c);
        continue;
      }
      for (const part of (c.value ?? '').replace(COMMENT, '').split(/(<\/?details\b[^<>]*>)/i)) {
        if (/^<details\b/i.test(part)) {
          const fold: MdNode = { type: 'details', children: [], data: { hName: 'details', ...(isOpen(part) ? { hProperties: { open: true } } : {}) } };
          add(fold);
          around.push(fold);
        } else if (/^<\/details\b/i.test(part)) {
          if (around.length > 1) around.pop();
        } else {
          const summary = around.length > 1 ? SUMMARY.exec(part) : null;
          const label = summary && htmlToText(summary[1]).replace(/\s+/g, ' ').trim();
          if (label) around.at(-1)!.children!.unshift({ type: 'summary', children: [textNode(label)], data: { hName: 'summary' } });
          const text = htmlToText(summary ? part.replace(summary[0], '') : part).trim();
          if (text) add({ type: 'paragraph', children: [textNode(text)] });
        }
      }
    }
    node.children = top.children;
  };
  return (tree: MdNode) => walk(tree);
}
