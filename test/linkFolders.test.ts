/**
 * Skill tiers, S-I1: every skill, command and agent in the project's folder is available to every
 * session Vactory starts in the project, also in a worktree; the worktree's own copy wins. S-I8:
 * Vactory removes only links it made.
 */
import { lstatSync, mkdirSync, readlinkSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamJsonAdapter } from '../server/claude/streamJsonAdapter';
import { forgetCheckouts } from '../server/git';
import { claudeItems, linkFolderFor, syncLinks } from '../server/linkFolders';
import { SessionManager, worktreePath } from '../server/sessions';
import type { Project } from '../server/store';
import { FAKE_CLAUDE, git, gitRepo, launches, tempDir, waitFor } from './helpers';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const TURN = 30_000;

function write(root: string, rel: string, text = '---\nname: x\n---\nbody\n') {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}
const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** A repository with a committed skill and command, and gitignored ones (by .git/info/exclude, as the person does). */
function project(dir: string) {
  const { root } = gitRepo(dir);
  write(root, '.claude/skills/shared/SKILL.md');
  write(root, '.claude/commands/shared-cmd.md');
  git(root, 'add', '.claude');
  git(root, 'commit', '-q', '-m', 'shared items');
  git(root, 'push', '-q', 'origin', 'staging');
  write(root, '.claude/skills/trying/SKILL.md');
  write(root, '.claude/skills/trying/reference.md', 'notes');
  write(root, '.claude/commands/ns/trying-cmd.md');
  write(root, '.claude/agents/trying-agent.md');
  writeFileSync(join(root, '.git', 'info', 'exclude'), '/.claude/skills/trying\n/.claude/commands/ns/\n/.claude/agents/trying-agent.md\n/.claude/worktrees/\n');
  return root;
}

describe('the project folder’s items in a worktree (syncLinks)', () => {
  let dir: string;
  let root: string;
  beforeEach(() => {
    dir = tempDir();
    root = project(dir);
  });

  it('lists skills, nested commands and agents', async () => {
    expect(await claudeItems(root)).toEqual([
      { kind: 'agent', rel: '.claude/agents/trying-agent.md' },
      { kind: 'command', rel: '.claude/commands/ns/trying-cmd.md' },
      { kind: 'command', rel: '.claude/commands/shared-cmd.md' },
      { kind: 'skill', rel: '.claude/skills/shared' },
      { kind: 'skill', rel: '.claude/skills/trying' },
    ]);
  });

  it('links what an existing worktree lacks, and nothing it has', async () => {
    const wt = join(root, '.claude', 'worktrees', 'w1');
    git(root, 'worktree', 'add', '-q', '-b', 'worktree-w1', wt, 'staging');
    const links = join(dir, 'links');
    const dirs = await syncLinks(links, root, wt);
    expect(isLink(join(links, '.claude/skills/trying'))).toBe(true);
    expect(readlinkSync(join(links, '.claude/skills/trying'))).toBe(realpathSync(join(root, '.claude/skills/trying')));
    expect(isLink(join(links, '.claude/commands/ns/trying-cmd.md'))).toBe(true);
    expect(isLink(join(links, '.claude/agents/trying-agent.md'))).toBe(true);
    // The worktree has its own copy of the committed items: those are not linked.
    expect(isLink(join(links, '.claude/skills/shared'))).toBe(false);
    expect(isLink(join(links, '.claude/commands/shared-cmd.md'))).toBe(false);
    // The link folder, and each linked skill's real folder (its own files are read without asking).
    expect(dirs).toEqual([links, realpathSync(join(root, '.claude/skills/trying'))]);
  });

  it('for a worktree Claude Code has yet to create, judges by what the base tracks', async () => {
    const wt = join(root, '.claude', 'worktrees', 'not-yet');
    const links = join(dir, 'links');
    await syncLinks(links, root, wt, 'origin/staging');
    expect(isLink(join(links, '.claude/skills/trying'))).toBe(true);
    expect(isLink(join(links, '.claude/skills/shared'))).toBe(false);
  });

  it('removes a link once the item leaves the project folder or the worktree gets its own; never a real file (S-I8)', async () => {
    const wt = join(root, '.claude', 'worktrees', 'w2');
    git(root, 'worktree', 'add', '-q', '-b', 'worktree-w2', wt, 'staging');
    const links = join(dir, 'links');
    await syncLinks(links, root, wt);
    write(links, '.claude/skills/real-one/SKILL.md'); // not Vactory's: must survive
    write(wt, '.claude/agents/trying-agent.md'); // the worktree now has its own
    renameSync(join(root, '.claude/commands/ns'), join(root, '.claude/commands/moved'));
    await syncLinks(links, root, wt);
    expect(isLink(join(links, '.claude/agents/trying-agent.md'))).toBe(false);
    expect(isLink(join(links, '.claude/commands/ns/trying-cmd.md'))).toBe(false);
    expect(isLink(join(links, '.claude/commands/moved/trying-cmd.md'))).toBe(true);
    expect(lstatSync(join(links, '.claude/skills/real-one/SKILL.md')).isFile()).toBe(true);
  });

  it('replaces a link whose target changed, and keeps one that is right', async () => {
    const wt = join(root, '.claude', 'worktrees', 'w3');
    git(root, 'worktree', 'add', '-q', '-b', 'worktree-w3', wt, 'staging');
    const links = join(dir, 'links');
    mkdirSync(join(links, '.claude', 'skills'), { recursive: true });
    symlinkSync(join(dir, 'elsewhere'), join(links, '.claude/skills/trying'));
    await syncLinks(links, root, wt);
    expect(readlinkSync(join(links, '.claude/skills/trying'))).toBe(realpathSync(join(root, '.claude/skills/trying')));
  });

  it('keeps one link folder per checkout', () => {
    const a = linkFolderFor('/h', 'p1', '/r/.claude/worktrees/a');
    expect(a).toMatch(/^\/h\/links\/p1\/a-[0-9a-f]{8}$/);
    expect(linkFolderFor('/h', 'p1', '/other/a')).not.toBe(a);
  });
});

describe('sessions in worktrees get the project folder’s items (SessionManager)', () => {
  let dir: string;
  let log: string;
  let proj: Project;
  let manager: SessionManager;

  beforeEach(() => {
    dir = tempDir();
    log = join(dir, 'launches.jsonl');
    process.env.FAKE_CLAUDE_LOG = log;
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config');
    const root = project(dir);
    proj = { id: 'p1', name: 'proj', path: root, addedAt: '' };
    const home = join(dir, 'home');
    manager = new SessionManager(new StreamJsonAdapter(FAKE_CLAUDE), {
      eventsDir: join(dir, 'events'),
      factoryHome: home,
      findForeign: async () => null,
      checkoutDirs: (p, checkout, creating) => syncLinks(linkFolderFor(home, p.id, checkout), p.path, checkout, creating ? 'origin/staging' : null),
    });
    forgetCheckouts();
  });
  afterEach(async () => {
    await manager.shutdown();
    delete process.env.CLAUDE_CONFIG_DIR;
  });

  const addDirs = (args: string[]) => args.flatMap((a, i) => (a === '--add-dir' ? [args[i + 1]] : []));

  it('a new worktree session, and its resumption, start with the links; a session in the project folder without', async () => {
    const id = manager.create(proj, { worktree: 'cha-1-x' });
    await manager.send(id, 'hello');
    await waitFor(() => manager.get(id).state.lastTurn, TURN, 'first turn');
    const links = linkFolderFor(join(dir, 'home'), 'p1', worktreePath(proj.path, 'cha-1-x'));
    expect(addDirs(launches(log)[0].args)).toEqual([links, realpathSync(join(proj.path, '.claude/skills/trying'))]);
    expect(isLink(join(links, '.claude/skills/trying'))).toBe(true);

    await manager.shutdown();
    await manager.load(proj, id);
    await manager.send(id, 'again');
    await waitFor(() => launches(log).length === 2 && manager.get(id).state.lastTurn, TURN, 'resumed turn');
    expect(addDirs(launches(log)[1].args)[0]).toBe(links);

    const main = manager.create(proj);
    await manager.send(main, 'hello');
    await waitFor(() => launches(log).length === 3 && manager.get(main).state.lastTurn, TURN, 'main turn');
    expect(addDirs(launches(log)[2].args)).toEqual([]);
  });
});
