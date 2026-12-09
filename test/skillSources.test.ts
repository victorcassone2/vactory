/**
 * Skill tiers §6.5, S-I5: what comes from outside lands in a new folder of its own, is refused when it
 * holds links, paths outside it, or too much, and reaches a tier only through addFiles / addPlugin.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addFiles, addPlugin, LOCAL_MARKETPLACE } from '../server/skillAdd';
import { analyze, fromFolder, fromZip, parseGitHub } from '../server/skillSources';
import { tierBoard } from '../server/skillTiers';
import { discover } from '../server/system/discovery';
import { git, tempDir } from './helpers';
import { skill, tieredProject, write } from './tierFixtures';

vi.setConfig({ testTimeout: 60_000 });
const FAKE_CLI = fileURLToPath(new URL('./fake-claude-cli.mjs', import.meta.url));

let dir: string;
let home: string;
let config: string;
let cliLog: string;
beforeEach(() => {
  dir = tempDir();
  home = join(dir, 'home');
  config = join(dir, 'claude-config');
  cliLog = join(dir, 'cli.jsonl');
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: config, FACTORY_CLAUDE_CLI_PATH: FAKE_CLI, FAKE_CLI_LOG: cliLog });
});
afterEach(() => {
  for (const k of ['CLAUDE_CONFIG_DIR', 'FACTORY_CLAUDE_CLI_PATH', 'FAKE_CLI_LOG']) delete process.env[k];
});
const calls = () => (existsSync(cliLog) ? readFileSync(cliLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).args.join(' ')) : []);
const zip = (cwd: string, out: string, ...args: string[]) => execFileSync('/usr/bin/zip', ['-q', '-r', ...args, out, '.'], { cwd });

describe('links', () => {
  it('reads GitHub addresses: owner/repo, a repository, a folder, a file', () => {
    expect(parseGitHub('anthropics/skills')).toEqual({ owner: 'anthropics', repo: 'skills', path: '', file: false });
    expect(parseGitHub('https://github.com/o/r.git')).toMatchObject({ owner: 'o', repo: 'r', path: '', file: false });
    expect(parseGitHub('https://github.com/o/r/tree/main/skills/pdf')).toEqual({ owner: 'o', repo: 'r', ref: 'main', path: 'skills/pdf', file: false });
    expect(parseGitHub('https://github.com/o/r/blob/main/skills/pdf/SKILL.md')).toMatchObject({ ref: 'main', path: 'skills/pdf/SKILL.md', file: true });
    expect(parseGitHub('https://gitlab.com/o/r')).toBeNull();
    expect(parseGitHub('https://github.com/o/r/issues/1')).toBeNull();
  });
});

describe('zips and folders', () => {
  it('unpacks a zip into a new folder of its own and finds the skill', async () => {
    const src = join(dir, 'src');
    write(src, 'my-skill/SKILL.md', skill('my-skill', 'allowed-tools: Bash(npm test)\n'));
    write(src, 'my-skill/scripts/run.sh', 'echo hi\n');
    zip(src, join(dir, 'a.zip'));
    const inc = await fromZip(home, join(dir, 'a.zip'));
    expect(inc.dir.startsWith(join(home, 'incoming'))).toBe(true);
    const [c] = await analyze(inc.dir);
    expect(c).toMatchObject({ kind: 'skill', name: 'my-skill', path: 'my-skill', allowedTools: 'Bash(npm test)', invocation: 'both', runs: ['Scripts Claude may run: scripts/run.sh'] });
    expect(c.files.map((f) => f.path).sort()).toEqual(['SKILL.md', 'scripts/run.sh']);
  });

  it('refuses a zip with a symbolic link, before unpacking it', async () => {
    const src = join(dir, 'src');
    write(src, 's/SKILL.md', skill('s'));
    symlinkSync('/etc/hosts', join(src, 's', 'hosts'));
    zip(src, join(dir, 'b.zip'), '-y');
    await expect(fromZip(home, join(dir, 'b.zip'))).rejects.toThrow(/symbolic link/);
    expect(existsSync(join(home, 'incoming')) ? readdirSync(join(home, 'incoming')) : []).toEqual([]);
  });

  it('refuses a zip with a path that leaves its folder', async () => {
    const src = join(dir, 'deep', 'src');
    write(dir, 'deep/evil.md', 'x');
    write(src, 'ok.md', 'x');
    execFileSync('/usr/bin/zip', ['-q', join(dir, 'c.zip'), 'ok.md', '../evil.md'], { cwd: src });
    await expect(fromZip(home, join(dir, 'c.zip'))).rejects.toThrow(/path outside its folder/);
  });

  it('copies a folder without following its links, and refuses one that has any', async () => {
    const src = join(dir, 'plug');
    write(src, '.claude-plugin/plugin.json', JSON.stringify({ name: 'plug', description: 'A plugin' }));
    write(src, 'hooks/hooks.json', JSON.stringify({ hooks: { PreToolUse: [] } }));
    write(src, '.mcp.json', JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['db-mcp'] } } }));
    const inc = await fromFolder(home, src);
    const [c] = await analyze(inc.dir);
    expect(c).toMatchObject({ kind: 'plugin', name: 'plug', description: 'A plugin', runs: ['Hooks that run on their own: PreToolUse', 'MCP server db: npx db-mcp'] });
    symlinkSync('/etc', join(src, 'etc'));
    await expect(fromFolder(home, src)).rejects.toThrow(/symbolic link \(plug\/etc\)/);
  });

  it('tells a marketplace, nested skills, a command and an agent apart', async () => {
    const m = join(dir, 'm');
    write(m, '.claude-plugin/marketplace.json', JSON.stringify({ name: 'mk', plugins: [{ name: 'a', description: 'A' }, { name: 'b' }] }));
    expect(await analyze((await fromFolder(home, m)).dir)).toEqual([expect.objectContaining({ kind: 'marketplace', name: 'mk', plugins: [{ name: 'a', description: 'A' }, { name: 'b' }] })]);
    const many = join(dir, 'many');
    write(many, 'skills/one/SKILL.md', skill('one'));
    write(many, 'skills/two/SKILL.md', skill('two', 'disable-model-invocation: true\n'));
    expect((await analyze((await fromFolder(home, many)).dir)).map((c) => [c.name, c.invocation])).toEqual([
      ['one', 'both'],
      ['two', 'manual'],
    ]);
    const cmd = join(dir, 'cmd');
    write(cmd, 'deploy.md', '---\ndescription: Deploy\n---\nGo.\n');
    expect((await analyze((await fromFolder(home, cmd)).dir))[0]).toMatchObject({ kind: 'command', name: 'deploy' });
    const agent = join(dir, 'agent');
    write(agent, 'reviewer.md', '---\nname: reviewer\ntools: Read, Grep\n---\nReview.\n');
    expect((await analyze((await fromFolder(home, agent)).dir))[0]).toMatchObject({ kind: 'agent', name: 'reviewer' });
  });
});

describe('adding to a tier', () => {
  it('to Experimental: ignored first, then copied; to Personal: into the Claude Code folder; a name already there is refused', async () => {
    const root = tieredProject(dir);
    write(dir, 'src/fresh/SKILL.md', skill('fresh'));
    const board = async () => tierBoard(root, await discover(root));
    const inc = await fromFolder(home, join(dir, 'src', 'fresh'));
    const [c] = await analyze(inc.dir);
    expect(await addFiles(root, await board(), inc.dir, c, 'experimental')).toBe('.claude/skills/fresh');
    expect(git(root, 'status', '--porcelain', '--', '.claude/skills/fresh')).toBe('');
    expect((await board()).items.find((i) => i.name === 'fresh')).toMatchObject({ tier: 'experimental' });
    await expect(addFiles(root, await board(), inc.dir, c, 'experimental')).rejects.toThrow(/Experimental already has a skill named fresh/);
    await addFiles(root, await board(), inc.dir, c, 'personal');
    expect(readFileSync(join(config, 'skills', 'fresh', 'SKILL.md'), 'utf8')).toBe(skill('fresh'));
    await expect(addFiles(root, await board(), inc.dir, c, 'personal')).rejects.toThrow(/Personal already has a skill named fresh/);
  });

  it('a plugin from a folder goes into Vactory’s own marketplace, which Claude Code is told about once, then installed by Claude Code', async () => {
    const root = tieredProject(dir);
    const src = join(dir, 'plug');
    write(src, '.claude-plugin/plugin.json', JSON.stringify({ name: 'plug' }));
    const inc = await fromFolder(home, src);
    const [c] = await analyze(inc.dir);
    await addPlugin(home, root, inc.dir, c, 'experimental');
    expect(calls()).toEqual([`plugin marketplace add ${join(home, 'plugin-marketplace')}`, `plugin install plug@${LOCAL_MARKETPLACE} --scope local`]);
    expect(JSON.parse(readFileSync(join(home, 'plugin-marketplace', '.claude-plugin', 'marketplace.json'), 'utf8')).plugins).toEqual([{ name: 'plug', source: './plugins/plug' }]);
    // Claude Code knows it now: the next one asks it to read the marketplace again.
    write(config, 'plugins/known_marketplaces.json', JSON.stringify({ [LOCAL_MARKETPLACE]: { source: { source: 'directory', path: join(home, 'plugin-marketplace') } } }));
    const src2 = join(dir, 'plug2');
    write(src2, '.claude-plugin/plugin.json', JSON.stringify({ name: 'plug2' }));
    const inc2 = await fromFolder(home, src2);
    await addPlugin(home, root, inc2.dir, (await analyze(inc2.dir))[0], 'personal');
    expect(calls().slice(2)).toEqual([`plugin marketplace update ${LOCAL_MARKETPLACE}`, `plugin install plug2@${LOCAL_MARKETPLACE} --scope user`]);
  });
});
