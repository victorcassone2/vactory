/**
 * Skill tiers (docs/plans/skill-tiers.md). T-D2: an item's tier is what git and the files say now.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tierBoard } from '../server/skillTiers';
import { discover } from '../server/system/discovery';
import type { TierBoard, TierItem } from '../shared/skills';
import { tempDir } from './helpers';
import { skill, tieredProject, write } from './tierFixtures';

const byName = (b: TierBoard, name: string, kind?: string): TierItem => {
  const i = b.items.find((x) => x.name === name && (!kind || x.kind === kind));
  if (!i) throw new Error(`no ${name} on the board: ${b.items.map((x) => x.name).join(', ')}`);
  return i;
};

describe('the board (tierBoard)', () => {
  let dir: string;
  let root: string;
  let config: string;
  beforeEach(() => {
    dir = tempDir();
    config = join(dir, 'claude-config');
    process.env.CLAUDE_CONFIG_DIR = config;
    root = tieredProject(dir);
  });
  afterEach(() => {
    delete process.env.CLAUDE_CONFIG_DIR;
  });

  it('puts committed items in Project, ignored ones in Experimental (with the rule), and the rest in Experimental marked not ignored', async () => {
    const b = await tierBoard(root, await discover(root));
    expect(byName(b, 'shared')).toMatchObject({ tier: 'project', why: 'Committed' });
    expect(byName(b, 'shared').changed).toBeUndefined();
    expect(byName(b, 'edited')).toMatchObject({ tier: 'project', changed: true });
    expect(byName(b, '/ship')).toMatchObject({ tier: 'project', kind: 'command' });
    expect(byName(b, 'trying')).toMatchObject({ tier: 'experimental', why: 'Ignored by .git/info/exclude, line 2', invocation: 'manual' });
    expect(byName(b, 'slashed')).toMatchObject({ tier: 'experimental', why: 'Ignored by .git/info/exclude, line 3' });
    expect(byName(b, 'helper')).toMatchObject({ tier: 'experimental', kind: 'agent' });
    expect(byName(b, 'loose')).toMatchObject({ tier: 'experimental', notIgnored: true });
    expect(b.isRepo).toBe(true);
    expect(b.folderBranch).toBeUndefined(); // the folder is on its base
  });

  it('a committed file that an exclude rule also matches is still Project', async () => {
    writeFileSync(join(root, '.git', 'info', 'exclude'), '/.claude/skills/shared\n');
    expect(byName(await tierBoard(root, await discover(root)), 'shared').tier).toBe('project');
  });

  it('Personal items come from the Claude Code folder; a Personal skill with a project skill’s name wins (documented order)', async () => {
    write(config, 'skills/shared/SKILL.md', skill('shared'));
    write(config, 'skills/mine/SKILL.md', skill('mine'));
    const b = await tierBoard(root, await discover(root));
    const mine = b.items.filter((i) => i.name === 'shared');
    expect(mine.map((i) => i.tier).sort()).toEqual(['personal', 'project']);
    expect(mine.find((i) => i.tier === 'personal')!.sameName).toEqual({ tier: 'project', kind: 'skill', wins: 'this' });
    expect(mine.find((i) => i.tier === 'project')!.sameName).toEqual({ tier: 'personal', kind: 'skill', wins: 'other' });
    expect(byName(b, 'mine')).toMatchObject({ tier: 'personal', why: expect.stringMatching(/^In .*skills$/) });
  });

  it('every move to or from Project goes through Review; none outside a git repository', async () => {
    const b = await tierBoard(root, await discover(root));
    expect(byName(b, 'trying').moves).toEqual([
      { to: 'personal', allowed: true, viaReview: false },
      { to: 'project', allowed: true, viaReview: true },
    ]);
    expect(byName(b, 'shared').moves.every((m) => m.viaReview)).toBe(true);
    const plain = join(dir, 'plain');
    write(plain, '.claude/skills/x/SKILL.md', skill('x'));
    const nb = await tierBoard(plain, await discover(plain));
    expect(byName(nb, 'x')).toMatchObject({ tier: 'project', why: 'In the project (not a git repository)' });
    expect(byName(nb, 'x').moves.find((m) => m.to === 'personal')).toMatchObject({ allowed: false, reason: 'This project is not a git repository' });
  });

  it('plugins by scope: user, local for this project, project; a local install for another project is not shown', async () => {
    const cache = join(config, 'plugins', 'cache', 'm', 'p', '1.0.0');
    write(cache, '.claude-plugin/plugin.json', JSON.stringify({ name: 'p', description: 'A plugin' }));
    write(cache, 'skills/a/SKILL.md', skill('a'));
    write(cache, 'hooks/hooks.json', JSON.stringify({ hooks: { Stop: [] } }));
    const record = (scope: string, projectPath?: string) => ({ scope, installPath: cache, version: '1.0.0', ...(projectPath ? { projectPath } : {}) });
    write(config, 'plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'p@m': [record('user')], 'q@m': [record('local', root)], 'r@m': [record('local', '/somewhere/else')] } }));
    write(config, 'plugins/known_marketplaces.json', JSON.stringify({ m: { source: { source: 'github', repo: 'o/m' } } }));
    write(config, 'settings.json', JSON.stringify({ enabledPlugins: { 'p@m': true } }));
    write(root, '.claude/settings.local.json', JSON.stringify({ enabledPlugins: { 'q@m': true } }));
    write(root, '.claude/settings.json', JSON.stringify({ enabledPlugins: { 's@m': true } }));
    const b = await tierBoard(root, await discover(root));
    expect(byName(b, 'p@m')).toMatchObject({ tier: 'personal', description: 'A plugin', plugin: { enabled: true, installed: true, contents: ['1 skill', 'hooks'], fromFolder: false } });
    expect(byName(b, 'q@m')).toMatchObject({ tier: 'experimental', plugin: { enabled: true, installed: true } });
    expect(byName(b, 's@m')).toMatchObject({ tier: 'project', plugin: { enabled: true, installed: false } });
    expect(b.items.some((i) => i.name === 'r@m')).toBe(false);
    // Discovery (System) no longer takes another project's local install for this one's.
    expect((await discover(root)).artifacts.some((a) => a.id === 'plugin:plugin:r@m')).toBe(false);
  });

  it('MCP servers by Claude Code’s scope', async () => {
    write(root, '.mcp.json', JSON.stringify({ mcpServers: { team: { type: 'http', url: 'https://mcp.example.com/mcp' } } }));
    write(config, '.claude.json', JSON.stringify({ mcpServers: { mine: { command: 'node', args: ['x.js'] } }, projects: { [root]: { mcpServers: { here: { type: 'http', url: 'https://h.example.com/mcp' } } } } }));
    const b = await tierBoard(root, await discover(root));
    expect(byName(b, 'mine', 'mcp-server').tier).toBe('personal');
    expect(byName(b, 'here', 'mcp-server')).toMatchObject({ tier: 'experimental', mcp: { transport: 'http', target: 'h.example.com' } });
    expect(byName(b, 'team', 'mcp-server').tier).toBe('project');
  });
});
