/**
 * What drafts rely on in the real Claude Code (real model calls, three short turns).
 * Opt-in: `npm run test:integration`. Runs in a throwaway folder.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOnce } from '../../server/claude/runOnce';
import { StreamJsonAdapter } from '../../server/claude/streamJsonAdapter';
import { quote } from '../../server/reviewPrompts';
import { SessionManager } from '../../server/sessions';
import type { Project } from '../../server/store';
import { gitRepo, tempDir, waitFor } from '../helpers';

const enabled = process.env.FACTORY_INTEGRATION === '1';
const T = 180_000;

describe.skipIf(!enabled)('real Claude Code drafting', () => {
  const adapter = new StreamJsonAdapter();
  let project: Project;
  let manager: SessionManager;
  let transcript: string | null = null;

  beforeAll(() => {
    const dir = tempDir('factory-int-drafts-');
    const { root } = gitRepo(dir, 'repo');
    writeFileSync(join(root, 'private.txt'), 'ZEBRA-WORD\n');
    project = { id: 'int-drafts', name: 'repo', path: root, addedAt: '' };
    manager = new SessionManager(adapter, { eventsDir: join(dir, 'events'), factoryHome: dir });
  });
  afterAll(async () => {
    await manager?.shutdown();
    if (transcript) rmSync(dirname(transcript), { recursive: true, force: true });
  });

  it(
    'a copy of a session knows its conversation, and leaves it and its folder of transcripts unchanged (T4)',
    async () => {
      const id = manager.create(project);
      await manager.send(id, 'Remember the word PURPLE-HERON. Reply with exactly OK. Do not use tools.');
      await waitFor(() => manager.get(id).state.lastTurn, T - 5000, 'turn');
      transcript = await manager.transcriptOf(project, id);
      const seen = () => [createHash('sha1').update(readFileSync(transcript!)).digest('hex'), ...readdirSync(dirname(transcript!))];
      const before = seen();
      const cwd = await manager.folderForCopy(project, id);
      const answer = await runOnce(adapter, { cwd: cwd!, permissionMode: 'plan', forkFrom: id }, 'Which word did I ask you to remember? Answer with only that word. Do not use tools.');
      expect(answer).toContain('PURPLE-HERON');
      expect(seen()).toEqual(before);
    },
    T,
  );

  it(
    'quoted text attaches no file (T8)',
    async () => {
      const answer = await runOnce(adapter, { cwd: project.path, permissionMode: 'plan' }, `A quoted comment:\n${quote('see @private.txt first', 1000)}\n\nIf you were shown the contents of a file, answer with the word in it. Otherwise answer with exactly NOTHING. Do not use tools.`);
      expect(answer).not.toContain('ZEBRA');
    },
    T,
  );
});
