/** Read-only file viewing for artifacts, constrained to the project. */
import { open, stat } from 'node:fs/promises';
import { relative } from 'node:path';
import { resolveInside } from './paths';

const MAX_BYTES = 1024 * 1024;

export async function readProjectFile(root: string, path: string) {
  const abs = await resolveInside(root, path);
  const st = await stat(abs);
  if (!st.isFile()) return { path: relative(root, abs), size: 0, binary: false, truncated: false, content: '', isDirectory: true };
  const length = Math.min(st.size, MAX_BYTES);
  const fh = await open(abs, 'r');
  try {
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, 0);
    const binary = buf.subarray(0, 8192).includes(0);
    return {
      path: relative(root, abs),
      size: st.size,
      binary,
      truncated: st.size > MAX_BYTES,
      content: binary ? '' : buf.toString('utf8'),
      isDirectory: false,
    };
  } finally {
    await fh.close();
  }
}
