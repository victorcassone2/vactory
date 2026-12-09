/**
 * Skill tiers §6.3: moves to or from Project on their own branch, into Review. S-I3: nothing is
 * committed on the project folder's branch. What is left after the merge happens when git says so.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetCheckouts } from '../server/git';
import { heldPath, pendingMoves, settleSkillChanges, startReviewMove, type PromotionDeps } from '../server/skillPromotion';
import { tierBoard } from '../server/skillTiers';
import { discover } from '../server/system/discovery';
import { TicketStore } from '../server/tickets';
import { movePhase, WorkStore } from '../server/work';
import type { TierBoard } from '../shared/skills';
import { git, tempDir } from './helpers';
import { skill, tieredProject, write } from './tierFixtures';

vi.setConfig({ testTimeout: 60_000 });
const FAKE_TRASH = fileURLToPath(new URL('./fake-trash.mjs', import.meta.url));
const FAKE_CLI = fileURLToPath(new URL('./fake-claude-cli.mjs', import.meta.url));

let dir: string;
let root: string;
let config: string;
let home: string;
let work: WorkStore;
let d: PromotionDeps;
const board = async () => tierBoard(root, await discover(root), pendingMoves(await work.list('p1')));
const item = (b: TierBoard, name: string, tier?: string) => b.items.find((i) => i.name === name && (!tier || i.tier === tier))!;
const exclude = () => readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8');
/** The person pulls the merged branch into the project folder (on staging). */
const pull = (branch: string) => git(root, 'merge', '-q', '--ff-only', branch);
const finish = (id: string, by: 'github' | 'you') => work.update('p1', id, (i) => movePhase(i, 'done', by, by === 'github' ? 'Pull request merged' : undefined));

beforeEach(() => {
  dir = tempDir();
  config = join(dir, 'claude-config');
  home = join(dir, 'home');
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: config, FACTORY_TRASH_PATH: FAKE_TRASH, FAKE_TRASH_DIR: join(dir, 'trash'), FACTORY_CLAUDE_CLI_PATH: FAKE_CLI, FAKE_CLI_LOG: join(dir, 'cli.jsonl') });
  root = tieredProject(dir);
  work = new WorkStore(home, new TicketStore(home));
  d = { home, projectId: 'p1', root, work };
  forgetCheckouts();
});
afterEach(() => {
  for (const k of ['CLAUDE_CONFIG_DIR', 'FACTORY_TRASH_PATH', 'FAKE_TRASH_DIR', 'FACTORY_CLAUDE_CLI_PATH', 'FAKE_CLI_LOG']) delete process.env[k];
});

describe('Experimental → Project', () => {
  it('commits only that skill on a new branch from the base, in its own worktree, and puts the work in Review; the project folder is untouched (S-I3)', async () => {
    const exc = exclude();
    const before = { branch: git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), head: git(root, 'rev-parse', 'HEAD'), status: git(root, 'status', '--porcelain') };
    const { item: w, commitError } = await startReviewMove(d, await board(), item(await board(), 'trying'), 'project');
    expect(commitError).toBeUndefined();
    expect(w).toMatchObject({ phase: 'review', title: 'Add the trying skill to the project', sessions: [], skillChange: { from: 'experimental', to: 'project', rel: '.claude/skills/trying' } });
    expect(w.checkout).toMatchObject({ kind: 'worktree', name: 'skill-trying', baseRef: 'origin/staging' });
    const wt = (w.checkout as { path: string }).path;
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('worktree-skill-trying');
    expect(git(wt, 'diff', '--name-only', 'origin/staging', 'HEAD')).toBe('.claude/skills/trying/SKILL.md');
    expect(git(wt, 'log', '-1', '--format=%s')).toBe('Add the trying skill to the project');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect({ branch: git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), head: git(root, 'rev-parse', 'HEAD'), status: git(root, 'status', '--porcelain') }).toEqual(before);
    // The worktree's folder was not ignored: now it is, with one more line and no other change.
    expect(exclude()).toBe(`${exc}/.claude/worktrees\n`);
    // Still Experimental for the person, marked as in Review, and not movable again meanwhile.
    const t = item(await board(), 'trying');
    expect(t).toMatchObject({ tier: 'experimental', pending: { workItemId: w.id, to: 'project' } });
    expect(t.moves.every((m) => !m.allowed)).toBe(true);
  });

  it('after the merge, the exclude line goes once the project folder has it committed, and not before', async () => {
    const { item: w } = await startReviewMove(d, await board(), item(await board(), 'trying'), 'project');
    await finish(w.id, 'github');
    await settleSkillChanges(d);
    expect(exclude()).toMatch(/trying/); // merged on GitHub, not pulled yet
    expect((await work.get('p1', w.id)).skillChange?.settledAt).toBeUndefined();
    pull('worktree-skill-trying'); // git replaces the ignored copy with the committed one
    await settleSkillChanges(d);
    expect(exclude()).not.toMatch(/trying/);
    expect(exclude()).toMatch(/slashed/);
    expect((await work.get('p1', w.id)).skillChange?.settledAt).toBeTruthy();
    expect(item(await board(), 'trying')).toMatchObject({ tier: 'project', why: 'Committed' });
  });

  it('refuses when the base already has that path, and leaves no worktree or branch behind', async () => {
    write(root, '.claude/skills/trying-copy/SKILL.md', skill('x'));
    const wt = join(dir, 'other');
    git(root, 'worktree', 'add', '-q', '-b', 'tmp', wt, 'staging');
    write(wt, '.claude/skills/trying/SKILL.md', skill('trying'));
    git(wt, 'add', '-f', '.claude/skills/trying');
    git(wt, 'commit', '-q', '-m', 'someone else added it');
    git(wt, 'push', '-q', 'origin', 'tmp:staging');
    git(root, 'fetch', '-q');
    await expect(startReviewMove(d, await board(), item(await board(), 'trying'), 'project')).rejects.toThrow(/origin\/staging already has \.claude\/skills\/trying/);
    expect(git(root, 'branch', '--list', 'worktree-skill-*')).toBe('');
  });

  it('a commit hook that refuses leaves the change for Review’s Commit, and says why', async () => {
    write(root, '.git/hooks/pre-commit', '#!/bin/sh\necho "lint failed" >&2\nexit 1\n');
    const { chmodSync } = await import('node:fs');
    chmodSync(join(root, '.git/hooks/pre-commit'), 0o755);
    const { item: w, commitError } = await startReviewMove(d, await board(), item(await board(), 'trying'), 'project');
    expect(commitError).toMatch(/lint failed/);
    expect(w.phase).toBe('review');
    expect(git((w.checkout as { path: string }).path, 'status', '--porcelain')).toBe('A  .claude/skills/trying/SKILL.md');
  });
});

describe('Personal → Project', () => {
  it('without keeping it: the Personal copy goes to the Trash when it is merged', async () => {
    write(config, 'skills/mine/SKILL.md', skill('mine'));
    const { item: w } = await startReviewMove(d, await board(), item(await board(), 'mine'), 'project', false);
    expect(w.skillChange).toMatchObject({ from: 'personal', keepPersonal: false });
    expect(existsSync(join(config, 'skills/mine'))).toBe(true);
    await finish(w.id, 'github');
    await settleSkillChanges(d);
    expect(existsSync(join(config, 'skills/mine'))).toBe(false);
    expect(readdirSync(join(dir, 'trash'))).toHaveLength(1);
  });
});

describe('Project → Experimental', () => {
  it('holds a copy and ignores the path now; after the pull deletes it, the copy comes back as Experimental', async () => {
    const status = git(root, 'status', '--porcelain');
    const { item: w } = await startReviewMove(d, await board(), item(await board(), 'shared'), 'experimental');
    const wt = (w.checkout as { path: string }).path;
    expect(git(wt, 'diff', '--name-status', 'origin/staging', 'HEAD')).toBe('D\t.claude/skills/shared/SKILL.md');
    expect(existsSync(heldPath(home, 'p1', '.claude/skills/shared/SKILL.md'))).toBe(true);
    expect(exclude()).toMatch(/^\/\.claude\/skills\/shared$/m);
    expect(item(await board(), 'shared')).toMatchObject({ tier: 'project', pending: { to: 'experimental' } });
    await finish(w.id, 'github');
    pull('worktree-skill-shared');
    expect(existsSync(join(root, '.claude/skills/shared'))).toBe(false); // git deleted it
    await settleSkillChanges(d);
    expect(readFileSync(join(root, '.claude/skills/shared/SKILL.md'), 'utf8')).toBe(skill('shared'));
    expect(existsSync(heldPath(home, 'p1', '.claude/skills/shared'))).toBe(false);
    expect(item(await board(), 'shared')).toMatchObject({ tier: 'experimental', why: expect.stringMatching(/^Ignored by \.git\/info\/exclude/) });
    expect(git(root, 'status', '--porcelain')).toBe(status);
  });

  it('closed without a merge: the exclude line and the held copy are undone', async () => {
    const { item: w } = await startReviewMove(d, await board(), item(await board(), 'shared'), 'experimental');
    await finish(w.id, 'you');
    await settleSkillChanges(d);
    expect(exclude()).not.toMatch(/shared/);
    expect(existsSync(heldPath(home, 'p1', '.claude/skills/shared'))).toBe(false);
    expect(item(await board(), 'shared').pending).toBeUndefined();
  });
});

describe('Project → Personal', () => {
  it('copies it to Personal now, and removes it on the branch', async () => {
    const { item: w } = await startReviewMove(d, await board(), item(await board(), 'shared'), 'personal');
    expect(readFileSync(join(config, 'skills/shared/SKILL.md'), 'utf8')).toBe(skill('shared'));
    expect(git((w.checkout as { path: string }).path, 'diff', '--name-status', 'origin/staging', 'HEAD')).toBe('D\t.claude/skills/shared/SKILL.md');
  });
});

describe('plugins and MCP servers to Project', () => {
  it('a plugin: enabled in the branch’s .claude/settings.json with its marketplace declared', async () => {
    const cache = join(config, 'plugins', 'cache', 'm', 'p', '1');
    write(cache, '.claude-plugin/plugin.json', '{"name":"p"}');
    write(config, 'plugins/installed_plugins.json', JSON.stringify({ plugins: { 'p@m': [{ scope: 'user', installPath: cache }] } }));
    write(config, 'plugins/known_marketplaces.json', JSON.stringify({ m: { source: { source: 'github', repo: 'o/m' } } }));
    write(config, 'settings.json', JSON.stringify({ enabledPlugins: { 'p@m': true } }));
    const { item: w } = await startReviewMove(d, await board(), item(await board(), 'p@m'), 'project');
    const settings = JSON.parse(readFileSync(join((w.checkout as { path: string }).path, '.claude/settings.json'), 'utf8'));
    expect(settings).toEqual({ enabledPlugins: { 'p@m': true }, extraKnownMarketplaces: { m: { source: { source: 'github', repo: 'o/m' } } } });
  });

  it('a plugin from a folder on this Mac cannot go to Project', async () => {
    const cache = join(config, 'plugins', 'cache', 'm', 'p', '1');
    write(cache, '.claude-plugin/plugin.json', '{"name":"p"}');
    write(config, 'plugins/installed_plugins.json', JSON.stringify({ plugins: { 'p@m': [{ scope: 'user', installPath: cache }] } }));
    write(config, 'plugins/known_marketplaces.json', JSON.stringify({ m: { source: { source: 'directory', path: '/Users/me/p' } } }));
    const move = item(await board(), 'p@m').moves.find((m) => m.to === 'project');
    expect(move).toMatchObject({ allowed: false, reason: 'Its marketplace is a folder on this Mac, which teammates cannot reach' });
  });

  it('an MCP server: its secrets become ${NAME} references in .mcp.json, never committed (S-I6)', async () => {
    write(config, '.claude.json', JSON.stringify({ projects: { [root]: { mcpServers: { svc: { type: 'http', url: 'https://svc.example.com/mcp', headers: { Authorization: 'Bearer s3cret' }, env: { SVC_TOKEN: 'abc' } } } } } }));
    const { item: w } = await startReviewMove(d, await board(), item(await board(), 'svc', 'experimental'), 'project');
    const wt = (w.checkout as { path: string }).path;
    const text = readFileSync(join(wt, '.mcp.json'), 'utf8');
    expect(JSON.parse(text).mcpServers.svc).toEqual({ type: 'http', url: 'https://svc.example.com/mcp', headers: { Authorization: '${SVC_AUTHORIZATION}' }, env: { SVC_TOKEN: '${SVC_TOKEN}' } });
    expect(git(wt, 'show', 'HEAD')).not.toMatch(/s3cret|abc"/);
  });

  it('an MCP server with a secret in its arguments is refused', async () => {
    write(config, '.claude.json', JSON.stringify({ mcpServers: { cli: { command: 'npx', args: ['tool', '--api-key=0123456789abcdefghij0123'] } } }));
    await expect(startReviewMove(d, await board(), item(await board(), 'cli'), 'project')).rejects.toThrow(/arguments look like they hold a secret/);
  });
});

it('a not-yet-settled change from an earlier run does not stop a later one from settling', async () => {
  writeFileSync(join(root, 'README.md'), '# changed\n'); // an unrelated change in the folder stays as it is
  const status = git(root, 'status', '--porcelain');
  const { item: a } = await startReviewMove(d, await board(), item(await board(), 'trying'), 'project');
  const { item: b } = await startReviewMove(d, await board(), item(await board(), 'shared'), 'personal');
  await finish(a.id, 'github');
  await finish(b.id, 'github');
  await settleSkillChanges(d);
  expect((await work.get('p1', a.id)).skillChange?.settledAt).toBeUndefined();
  expect((await work.get('p1', b.id)).skillChange?.settledAt).toBeTruthy();
  expect(git(root, 'status', '--porcelain')).toBe(status);
});
