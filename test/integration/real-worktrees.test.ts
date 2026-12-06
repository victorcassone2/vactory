/**
 * Worktrees with the real Claude Code (real model calls, a few short turns).
 * Opt-in: `npm run test:integration`. Runs in a throwaway repository whose origin is a local bare
 * repository with HEAD on staging, like the person's.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveStatus, type Item } from '../../shared/session';
import { StreamJsonAdapter } from '../../server/claude/streamJsonAdapter';
import { findTranscript } from '../../server/claude/transcripts';
import { SessionManager, worktreePath } from '../../server/sessions';
import type { Project } from '../../server/store';
import { git, gitRepo, tempDir, waitFor } from '../helpers';

const enabled = process.env.FACTORY_INTEGRATION === '1';
const T = 180_000;

describe.skipIf(!enabled)('real Claude Code in worktrees', () => {
  let dir: string;
  let project: Project;
  let manager: SessionManager;
  const mk = () => new SessionManager(new StreamJsonAdapter(), { eventsDir: join(dir, 'events'), factoryHome: dir });
  const lastText = (id: string) => (manager.get(id).state.items.filter((i) => i.kind === 'text').pop() as Extract<Item, { kind: 'text' }> | undefined)?.text ?? '';
  const settled = (id: string) => waitFor(() => ['completed', 'error', 'interrupted'].includes(deriveStatus(manager.get(id).state)) && manager.get(id).state.cli === 'idle', T - 5000, 'turn end');
  const turn = async (id: string, text: string) => {
    const before = manager.get(id).state.lastTurn?.ts;
    await manager.send(id, text);
    await waitFor(() => manager.get(id).state.lastTurn?.ts !== before, T - 5000, 'a new turn');
    await settled(id);
  };

  beforeAll(() => {
    dir = tempDir('factory-int-wt-');
    const { root } = gitRepo(dir, 'repo');
    mkdirSync(join(root, '.claude', 'skills', 'hello'), { recursive: true });
    writeFileSync(join(root, '.claude', 'skills', 'hello', 'SKILL.md'), '---\nname: hello\ndescription: Integration probe skill.\n---\nReply with exactly `HELLO SKILL: $ARGUMENTS` and nothing else. Do not use tools.\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'skill');
    git(root, 'push', '-q', 'origin', 'staging');
    project = { id: 'int-wt', name: 'repo', path: root, addedAt: '' };
    manager = mk();
  });
  afterAll(async () => {
    await manager?.shutdown();
  });

  it(
    'creates a worktree session, resumes it there after a restart, and a check session opens the same worktree',
    async () => {
      const wt = worktreePath(project.path, 'smoke-1');
      const id = manager.create(project, { worktree: 'smoke-1' });
      await turn(id, 'Reply with exactly WT-ONE and nothing else. Do not use tools.');
      expect(lastText(id)).toContain('WT-ONE');
      expect(manager.get(id).state.info?.cwd).toBe(wt);
      expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('worktree-smoke-1');
      expect((await findTranscript([project.path], id))).toBeNull();
      expect((await findTranscript([project.path, wt], id))?.cwd).toBe(wt);

      // Work in progress, uncommitted, in the worktree.
      writeFileSync(join(wt, 'draft.txt'), 'in progress\n');

      // Vactory restarts; the next message resumes the same conversation, in the worktree.
      await manager.shutdown();
      manager = mk();
      await manager.load(project, id);
      await turn(id, 'What exactly did you reply to my first message? Answer with only that word. Do not use tools.');
      expect(lastText(id)).toContain('WT-ONE');
      expect(manager.get(id).state.info?.cwd).toBe(wt);

      // A check session opens the same worktree by name; the uncommitted work is still there.
      const check = manager.create(project, { worktree: 'smoke-1' });
      await turn(check, '/hello check');
      expect(lastText(check)).toContain('HELLO SKILL: check');
      expect(manager.get(check).state.info?.cwd).toBe(wt);
      expect(existsSync(join(wt, 'draft.txt'))).toBe(true);
      expect(git(wt, 'status', '--porcelain')).toContain('draft.txt');
    },
    T * 3,
  );
});
