/**
 * "ENG-1368" → a link to the Linear issue. Only the team keys of the configured workspace are linked,
 * so things like UTF-8 or SHA-256 stay text. Nothing is fetched: the link opens only when clicked.
 */
import { createElement, type ReactNode } from 'react';

export interface LinearLinks {
  workspace: string;
  teams: string[];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function issuePattern(l: LinearLinks): RegExp {
  return new RegExp(`(?<![\\w/-])(?:${l.teams.map(escape).join('|')})-\\d{1,7}(?![\\w-])`, 'g');
}

export const issueUrl = (l: LinearLinks, key: string) => `https://linear.app/${encodeURIComponent(l.workspace)}/issue/${encodeURIComponent(key)}`;

/** Splits text into strings and issue keys. */
export function splitIssues(text: string, l: LinearLinks): (string | { key: string })[] {
  const out: (string | { key: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(issuePattern(l))) {
    if (m.index! > at) out.push(text.slice(at, m.index));
    out.push({ key: m[0] });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** For plain text (your own messages). */
export function linkifyIssues(text: string, l: LinearLinks | null): ReactNode {
  if (!l) return text;
  const parts = splitIssues(text, l);
  if (parts.length === 1 && typeof parts[0] === 'string') return text;
  return parts.map((p, i) => (typeof p === 'string' ? p : createElement('a', { key: i, href: issueUrl(l, p.key), target: '_blank', rel: 'noopener noreferrer nofollow', className: 'issue-link' }, p.key)));
}

type Node = { type: string; value?: string; url?: string; children?: Node[] };

/** remark plugin for Markdown (Claude's replies, artifact sources). Code and existing links are left alone. */
export function remarkLinearLinks(l: LinearLinks) {
  const walk = (node: Node) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'text' || !child.value) {
        walk(child);
        return [child];
      }
      const parts = splitIssues(child.value, l);
      if (parts.length === 1 && typeof parts[0] === 'string') return [child];
      return parts.map((p) => (typeof p === 'string' ? { type: 'text', value: p } : { type: 'link', url: issueUrl(l, p.key), children: [{ type: 'text', value: p.key }] }));
    });
  };
  return (tree: Node) => walk(tree);
}
