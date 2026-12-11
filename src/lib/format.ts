import type { Item } from '../../shared/session';

type Tool = Extract<Item, { kind: 'tool' }>;

export function shortPath(p: unknown, root?: string): string {
  if (typeof p !== 'string') return '';
  if (root && p.startsWith(`${root}/`)) return p.slice(root.length + 1);
  return p;
}

function oneLine(s: unknown, max = 80): string {
  if (typeof s !== 'string') return '';
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** A short, human description of a tool call: "Ran npm test", "Edited src/app.ts". */
export function describeTool(t: Pick<Tool, 'name' | 'input'>, root?: string): { verb: string; target: string } {
  const i = (t.input ?? {}) as Record<string, any>;
  switch (t.name) {
    case 'Bash':
      return { verb: 'Ran', target: oneLine(i.command) };
    case 'Read':
      return { verb: 'Read', target: shortPath(i.file_path, root) };
    case 'Edit':
    case 'MultiEdit':
      return { verb: 'Edited', target: shortPath(i.file_path, root) };
    case 'Write':
      return { verb: 'Wrote', target: shortPath(i.file_path, root) };
    case 'NotebookEdit':
      return { verb: 'Edited', target: shortPath(i.notebook_path, root) };
    case 'Glob':
      return { verb: 'Found files', target: oneLine(i.pattern) };
    case 'Grep':
      return { verb: 'Searched for', target: oneLine(i.pattern) };
    case 'WebSearch':
      return { verb: 'Searched the web for', target: oneLine(i.query) };
    case 'WebFetch':
      return { verb: 'Fetched', target: oneLine(i.url) };
    case 'Task':
    case 'Agent':
      return { verb: 'Delegated', target: oneLine(i.description ?? i.prompt) };
    case 'Skill':
      return { verb: 'Used skill', target: oneLine(i.skill ?? i.command ?? i.name) };
    case 'AskUserQuestion':
      return { verb: 'Asked', target: oneLine(i.questions?.[0]?.question) };
    case 'ExitPlanMode':
      return { verb: 'Proposed a plan', target: '' };
    case 'TodoWrite':
      return { verb: 'Updated the task list', target: '' };
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(t.name);
      if (mcp) return { verb: `${mcp[1].replace(/_/g, ' ')}:`, target: mcp[2].replace(/_/g, ' ') };
      return { verb: t.name, target: oneLine(i.description ?? i.path ?? i.file_path ?? '') };
    }
  }
}

const PRESENT: Record<string, string> = {
  Ran: 'Running',
  Read: 'Reading',
  Edited: 'Editing',
  Wrote: 'Writing',
  'Found files': 'Finding files',
  'Searched for': 'Searching for',
  'Searched the web for': 'Searching the web for',
  Fetched: 'Fetching',
  Delegated: 'Delegating',
  'Used skill': 'Using skill',
  Asked: 'Asking',
};

/** The same description for a call that has not finished yet: "Running npm test". */
export function describeToolInProgress(t: Pick<Tool, 'name' | 'input'>, root?: string): { verb: string; target: string } {
  const d = describeTool(t, root);
  return { verb: PRESENT[d.verb] ?? d.verb, target: d.target };
}

/** 950 → "950", 28178 → "28k", 1000000 → "1M", 1250000 → "1.3M", 2400000000 → "2.4B". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  if (n < 999_950_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  return `${Number((n / 1_000_000_000).toFixed(1))}B`;
}

export const NEW_SESSION = 'New session';

/**
 * A session's title, the same in the sidebar and the top bar: the one the session list gives it (the
 * person's own, the ticket it was started from, or Claude Code's) once there is one, otherwise the first prompt as soon as it is
 * sent (live state), otherwise "New session".
 */
export function sessionTitle(listed: string | undefined, live: string | undefined): string {
  const fromList = listed && listed !== NEW_SESSION ? listed : undefined;
  return fromList ?? live ?? NEW_SESSION;
}

export function relativeTime(ms: number): string {
  const d = (Date.now() - ms) / 1000;
  if (d < 60) return 'Just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} hr ago`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** How old something is, compactly and without switching to a date: "just now", "12m ago", "5h ago", "40d ago". */
export function shortAge(ms: number, now = Date.now()): string {
  const s = (now - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function clockTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function languageFor(path: string): string | undefined {
  const ext = path.split('.').pop()?.toLowerCase();
  const map: Record<string, string> = { ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', json: 'json', rb: 'ruby', py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift', css: 'css', scss: 'scss', html: 'xml', xml: 'xml', yml: 'yaml', yaml: 'yaml', sh: 'bash', zsh: 'bash', sql: 'sql', md: 'markdown', diff: 'diff' };
  return ext ? map[ext] : undefined;
}

/**
 * A report's first paragraph, and the rest. A heading alone is not a paragraph (the one under it comes
 * with it), and a code block is never cut in two.
 */
export function leadParagraph(text: string): { lead: string; rest: string } {
  const blocks = text.trim().split(/\n[ \t]*\n/);
  let n = 0;
  while (n < blocks.length) {
    n++;
    const lead = blocks.slice(0, n).join('\n\n');
    const openFence = (lead.match(/^\s*```/gm) ?? []).length % 2 === 1;
    const headingOnly = /^#{1,6}\s/.test(blocks[n - 1].trim()) && !blocks[n - 1].trim().includes('\n');
    if (!openFence && !headingOnly) break;
  }
  return { lead: blocks.slice(0, n).join('\n\n'), rest: blocks.slice(n).join('\n\n') };
}
