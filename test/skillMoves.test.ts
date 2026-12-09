/**
 * Skill tiers §6.4: Personal ↔ Experimental on this Mac. S-I2: an Experimental item is ignored before
 * its files exist. S-I4: nothing is lost; a name already in the target tier is refused. S-I7: Claude
 * Code's records change only through its CLI, and secrets go on its standard input.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepExperimental, moveOnThisMac } from '../server/skillMoves';
import { tierBoard } from '../server/skillTiers';
import { discover } from '../server/system/discovery';
import type { TierBoard } from '../shared/skills';
import { git, tempDir } from './helpers';
import { skill, tieredProject, write } from './tierFixtures';

const FAKE_TRASH = fileURLToPath(new URL('./fake-trash.mjs', import.meta.url));
const FAKE_CLI = fileURLToPath(new URL('./fake-claude-cli.mjs', import.meta.url));

let dir: string;
let root: string;
let config: string;
let trash: string;
let cliLog: string;
const board = async () => tierBoard(root, await discover(root));
const item = (b: TierBoard, name: string, tier?: string) => b.items.find((i) => i.name === name && (!tier || i.tier === tier))!;
const exclude = () => readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8');
const calls = () => (existsSync(cliLog) ? readFileSync(cliLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

beforeEach(() => {
  dir = tempDir();
  config = join(dir, 'claude-config');
  trash = join(dir, 'trash');
  cliLog = join(dir, 'cli.jsonl');
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: config, FACTORY_TRASH_PATH: FAKE_TRASH, FAKE_TRASH_DIR: trash, FACTORY_CLAUDE_CLI_PATH: FAKE_CLI, FAKE_CLI_LOG: cliLog });
  root = tieredProject(dir);
});
afterEach(() => {
  for (const k of ['CLAUDE_CONFIG_DIR', 'FACTORY_TRASH_PATH', 'FAKE_TRASH_DIR', 'FACTORY_CLAUDE_CLI_PATH', 'FAKE_CLI_LOG', 'FAKE_CLI_FAIL', 'FAKE_TRASH_FAIL']) delete process.env[k];
});

describe('skills, commands and agents', () => {
  it('Experimental → Personal: copied to the Claude Code folder, the project copy to the Trash, its exclude line removed and no other', async () => {
    await moveOnThisMac(root, await board(), item(await board(), 'trying'), 'personal');
    expect(readFileSync(join(config, 'skills', 'trying', 'SKILL.md'), 'utf8')).toBe(skill('trying', 'disable-model-invocation: true\n'));
    expect(existsSync(join(root, '.claude', 'skills', 'trying'))).toBe(false);
    expect(readdirSync(trash)).toHaveLength(1);
    expect(exclude()).not.toMatch(/trying/);
    expect(exclude()).toMatch(/^\/\.claude\/skills\/slashed\/$/m);
    expect(item(await board(), 'trying')).toMatchObject({ tier: 'personal' });
  });

  it('Personal → Experimental: ignored before it is copied in, so git never sees it as new', async () => {
    write(config, 'skills/mine/SKILL.md', skill('mine'));
    write(config, 'skills/mine/scripts/run.sh', 'echo hi\n');
    await moveOnThisMac(root, await board(), item(await board(), 'mine'), 'experimental');
    expect(readFileSync(join(root, '.claude/skills/mine/scripts/run.sh'), 'utf8')).toBe('echo hi\n');
    expect(existsSync(join(config, 'skills', 'mine'))).toBe(false);
    expect(exclude()).toMatch(/^\/\.claude\/skills\/mine$/m);
    expect(git(root, 'status', '--porcelain', '--', '.claude/skills/mine')).toBe('');
    expect(item(await board(), 'mine')).toMatchObject({ tier: 'experimental', why: expect.stringMatching(/^Ignored by \.git\/info\/exclude/) });
  });

  it('a command keeps its namespace folder', async () => {
    write(root, '.claude/commands/ops/deploy.md', '---\ndescription: Deploy\n---\nGo.\n');
    writeFileSync(join(root, '.git', 'info', 'exclude'), `${exclude()}/.claude/commands/ops/deploy.md\n`);
    await moveOnThisMac(root, await board(), item(await board(), '/ops:deploy'), 'personal');
    expect(existsSync(join(config, 'commands', 'ops', 'deploy.md'))).toBe(true);
    expect(item(await board(), '/ops:deploy').tier).toBe('personal');
  });

  it('refuses a name the target tier already has, and changes nothing', async () => {
    write(config, 'skills/other-folder/SKILL.md', skill('trying'));
    await expect(moveOnThisMac(root, await board(), item(await board(), 'trying', 'experimental'), 'personal')).rejects.toThrow(/Personal already has a skill named trying/);
    expect(existsSync(join(root, '.claude/skills/trying/SKILL.md'))).toBe(true);
  });

  it('refuses when the committed .gitignore un-ignores the path, before any file is written (S-I2)', async () => {
    write(root, '.gitignore', '!/.claude/skills/mine\n');
    write(config, 'skills/mine/SKILL.md', skill('mine'));
    await expect(moveOnThisMac(root, await board(), item(await board(), 'mine'), 'experimental')).rejects.toThrow(/\.gitignore keeps \.claude\/skills\/mine from being ignored/);
    expect(existsSync(join(root, '.claude/skills/mine'))).toBe(false);
    expect(existsSync(join(config, 'skills/mine/SKILL.md'))).toBe(true);
    expect(exclude()).not.toMatch(/mine/);
  });

  it('if the Trash refuses, the source stays and the error says so (S-I4)', async () => {
    process.env.FAKE_TRASH_FAIL = '1';
    await expect(moveOnThisMac(root, await board(), item(await board(), 'trying'), 'personal')).rejects.toThrow(/Could not move .* to the Trash/);
    expect(existsSync(join(root, '.claude/skills/trying/SKILL.md'))).toBe(true);
    expect(existsSync(join(config, 'skills/trying/SKILL.md'))).toBe(true);
  });

  it('Keep experimental ignores an item that was neither committed nor ignored', async () => {
    await keepExperimental(root, item(await board(), 'loose'));
    const loose = item(await board(), 'loose');
    expect(loose.tier).toBe('experimental');
    expect(loose.notIgnored).toBeUndefined();
  });
});

describe('plugins and MCP servers go through Claude Code’s CLI', () => {
  it('a plugin is installed at the new scope before it is uninstalled at the old one', async () => {
    const cache = join(config, 'plugins', 'cache', 'm', 'p', '1');
    write(cache, '.claude-plugin/plugin.json', '{"name":"p"}');
    write(config, 'plugins/installed_plugins.json', JSON.stringify({ plugins: { 'p@m': [{ scope: 'user', installPath: cache }] } }));
    write(config, 'settings.json', JSON.stringify({ enabledPlugins: { 'p@m': true } }));
    await moveOnThisMac(root, await board(), item(await board(), 'p@m'), 'experimental');
    expect(calls().map((c) => c.args.join(' '))).toEqual(['plugin install p@m --scope local', 'plugin uninstall p@m --scope user']);
    expect(calls()[0].cwd).toBe(root);
  });

  it('a plugin the CLI cannot install stays where it was', async () => {
    const cache = join(config, 'plugins', 'cache', 'm', 'p', '1');
    write(cache, '.claude-plugin/plugin.json', '{"name":"p"}');
    write(config, 'plugins/installed_plugins.json', JSON.stringify({ plugins: { 'p@m': [{ scope: 'user', installPath: cache }] } }));
    process.env.FAKE_CLI_FAIL = 'install';
    await expect(moveOnThisMac(root, await board(), item(await board(), 'p@m'), 'experimental')).rejects.toThrow(/Could not install p@m for this project: Error: refused/);
    expect(calls().map((c) => c.args[1])).toEqual(['install']);
  });

  it('an MCP server’s configuration, secrets included, goes on standard input, never in the arguments (S-I6)', async () => {
    write(config, '.claude.json', JSON.stringify({ projects: { [root]: { mcpServers: { here: { type: 'http', url: 'https://h.example.com/mcp', headers: { Authorization: 'Bearer s3cret' } } } } } }));
    await moveOnThisMac(root, await board(), item(await board(), 'here'), 'personal');
    const [add, rm] = calls();
    expect(add.args).toEqual(['mcp', 'add-json', 'here', '-', '--scope', 'user']);
    expect(JSON.parse(add.input).headers.Authorization).toBe('Bearer s3cret');
    expect(rm.args).toEqual(['mcp', 'remove', 'here', '--scope', 'local']);
    expect(JSON.stringify(calls().map((c) => c.args))).not.toMatch(/s3cret/);
  });
});
