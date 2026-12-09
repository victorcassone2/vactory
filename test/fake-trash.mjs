#!/usr/bin/env node
// A stand-in for macOS's /usr/bin/trash: moves each path into $FAKE_TRASH_DIR; fails with $FAKE_TRASH_FAIL set.
import { mkdirSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';
if (process.env.FAKE_TRASH_FAIL) {
  process.stderr.write('trash: refused\n');
  process.exit(5);
}
const dir = process.env.FAKE_TRASH_DIR;
mkdirSync(dir, { recursive: true });
for (const p of process.argv.slice(2)) renameSync(p, join(dir, `${basename(p)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`));
