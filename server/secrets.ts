/**
 * Where Vactory keeps a credential the person gives it (the Linear API key): the macOS keychain,
 * never Vactory's own files or the browser.
 */
import { execFile, spawn } from 'node:child_process';

export interface SecretStore {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  delete(): Promise<void>;
}

const SECURITY = '/usr/bin/security';
/** What `security` exits with when the item does not exist. */
const NOT_FOUND = 44;
/** Values are written inside double quotes on `security`'s stdin, so they may hold only these characters. */
const SAFE = /^[A-Za-z0-9_-]+$/;

function run(args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) =>
    execFile(SECURITY, args, { timeout: 15_000 }, (err, stdout) => {
      if (err && typeof (err as { code?: unknown }).code !== 'number') return reject(err);
      resolve({ code: err ? Number((err as { code: number }).code) : 0, stdout });
    }),
  );
}

/** A generic password item. `keychain` is a keychain file (tests); by default the login keychain. */
export class KeychainSecret implements SecretStore {
  constructor(
    private readonly service: string,
    private readonly account: string,
    private readonly keychain?: string,
  ) {
    for (const v of [service, account, keychain ?? '']) if (/["\\\n]/.test(v)) throw new Error('Unsupported keychain name');
  }

  private target(): string[] {
    return this.keychain ? [this.keychain] : [];
  }

  async get(): Promise<string | null> {
    const r = await run(['find-generic-password', '-s', this.service, '-a', this.account, '-w', ...this.target()]);
    if (r.code === NOT_FOUND) return null;
    if (r.code !== 0) throw new Error(`The keychain could not be read (security exited with ${r.code})`);
    return r.stdout.replace(/\n$/, '') || null;
  }

  /** The value goes through stdin (`security -i`), so it never appears in a process list. */
  async set(value: string): Promise<void> {
    if (!SAFE.test(value)) throw new Error('Unsupported characters in the value');
    const kc = this.keychain ? ` "${this.keychain}"` : '';
    await new Promise<void>((resolve, reject) => {
      const child = spawn(SECURITY, ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('error', reject);
      child.on('close', () => resolve());
      child.stdin.end(`add-generic-password -U -s "${this.service}" -a "${this.account}" -w "${value}"${kc}\n`);
    });
    // `security -i` exits 0 even when a command inside it fails: read it back to know.
    if ((await this.get()) !== value) throw new Error('The key could not be saved in your keychain');
  }

  async delete(): Promise<void> {
    const r = await run(['delete-generic-password', '-s', this.service, '-a', this.account, ...this.target()]);
    if (r.code !== 0 && r.code !== NOT_FOUND) throw new Error(`The keychain item could not be removed (security exited with ${r.code})`);
  }
}

export class MemorySecret implements SecretStore {
  constructor(private value: string | null = null) {}
  async get() {
    return this.value;
  }
  async set(value: string) {
    this.value = value;
  }
  async delete() {
    this.value = null;
  }
}
