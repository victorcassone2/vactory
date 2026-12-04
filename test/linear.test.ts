import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeProjectDir } from '../server/claude/transcripts';
import { detectLinear } from '../server/linear';
import { issueUrl, remarkLinearLinks, splitIssues } from '../src/lib/linear';
import { tempDir } from './helpers';

const links = { workspace: 'acme', teams: ['ENG', 'WEB', 'OPS'] };

describe('Linear issue links', () => {
  it('links only the configured team keys, as whole words', () => {
    expect(splitIssues('Fix ENG-1368 and WEB-769, see OPS-12.', links)).toEqual(['Fix ', { key: 'ENG-1368' }, ' and ', { key: 'WEB-769' }, ', see ', { key: 'OPS-12' }, '.']);
    for (const text of ['UTF-8', 'SHA-256', 'XENG-12', 'ENG-12x', 'feat/ENG-12-branch', 'ABC-1']) expect(splitIssues(text, links)).toEqual([text]);
    expect(issueUrl(links, 'ENG-1368')).toBe('https://linear.app/acme/issue/ENG-1368');
  });

  it('leaves code and existing links alone in Markdown', () => {
    const tree: any = {
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'text', value: 'See ENG-1 ' }, { type: 'inlineCode', value: 'ENG-2' }, { type: 'link', url: 'https://x', children: [{ type: 'text', value: 'ENG-3' }] }] },
        { type: 'code', value: 'ENG-4' },
      ],
    };
    remarkLinearLinks(links)(tree);
    const p = tree.children[0].children;
    expect(p[1]).toEqual({ type: 'link', url: 'https://linear.app/acme/issue/ENG-1', children: [{ type: 'text', value: 'ENG-1' }] });
    expect(p.find((n: any) => n.type === 'inlineCode').value).toBe('ENG-2');
    expect(p.find((n: any) => n.url === 'https://x').children).toEqual([{ type: 'text', value: 'ENG-3' }]);
    expect(tree.children[1]).toEqual({ type: 'code', value: 'ENG-4' });
  });

  it('finds the workspace and team keys in Linear URLs in recent sessions', async () => {
    const dir = tempDir();
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'cfg');
    try {
      const proj = join(dir, 'proj');
      const tdir = join(dir, 'cfg', 'projects', encodeProjectDir(proj));
      mkdirSync(tdir, { recursive: true });
      const url = (k: string) => `https://linear.app/acme/issue/${k}/some-title`;
      writeFileSync(join(tdir, 'a.jsonl'), JSON.stringify({ type: 'user', message: { content: `${url('ENG-1')} ${url('ENG-2')} ${url('WEB-3')} https://linear.app/other/issue/ZZ-1` } }) + '\n');
      expect(await detectLinear([proj])).toEqual({ workspace: 'acme', teams: ['ENG', 'WEB'] });
      expect(await detectLinear([join(dir, 'empty')])).toBeNull();
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  });
});
