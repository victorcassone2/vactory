/**
 * Discovers a project's own Claude Code skills and commands from its .claude
 * directory, without starting Claude Code. (A running session reports the full
 * list — user, plugin and built-in commands included — via `initialize`.)
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

export interface ProjectSkill {
  name: string;
  description: string;
  kind: 'skill' | 'command';
}

function frontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

async function walk(dir: string, depth = 0): Promise<string[]> {
  if (depth > 3) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p, depth + 1)));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

export async function projectSkills(root: string): Promise<ProjectSkill[]> {
  const out: ProjectSkill[] = [];
  const skillsDir = join(root, '.claude', 'skills');
  for (const e of await readdir(skillsDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const text = await readFile(join(skillsDir, e.name, 'SKILL.md'), 'utf8').catch(() => null);
    if (text == null) continue;
    const fm = frontmatter(text);
    out.push({ name: fm.name || e.name, description: fm.description || '', kind: 'skill' });
  }
  const commandsDir = join(root, '.claude', 'commands');
  for (const file of await walk(commandsDir)) {
    const text = await readFile(file, 'utf8').catch(() => '');
    const fm = frontmatter(text);
    const name = relative(commandsDir, file).slice(0, -3).split('/').join(':');
    const firstLine = text.replace(/^---[\s\S]*?---/, '').trim().split('\n')[0] ?? '';
    out.push({ name, description: fm.description || firstLine.slice(0, 200), kind: 'command' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
