import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { connectLinear, loadLinearConnection, useStore } from '../../lib/store';

/** The path to a connection: where to create a key, and where it will be kept. */
export function ConnectLinear() {
  const conn = useStore((s) => s.tickets.connection);
  // Linear's settings live under the workspace; Vactory may know it from issue links in your sessions.
  const workspace = useStore((s) => s.linear?.workspace);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settings = workspace ? `https://linear.app/${encodeURIComponent(workspace)}/settings/account/security` : 'https://linear.app/settings/account/security';

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      await connectLinear(key);
      setKey('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="system-scroll">
      <div className="system-inner narrow connect-linear">
        <h1>Connect Linear</h1>
        <p className="lead">Tickets are the first step of the work. Vactory lists the Linear tickets assigned to you, lets you hone them, by hand or with a skill, and starts Claude Code on them.</p>
        {conn?.status === 'rejected' ? (
          <p className="callout red">Linear no longer accepts the saved API key; it may have been revoked. Create a new key and paste it below.</p>
        ) : conn?.status === 'unreachable' ? (
          <p className="callout">
            {conn.error ?? 'Vactory could not reach Linear.'}{' '}
            <button className="link" onClick={() => void loadLinearConnection(true)}>
              Try again
            </button>
          </p>
        ) : null}
        <ol className="connect-steps">
          <li>
            In Linear, open{' '}
            <a href={settings} target="_blank" rel="noopener noreferrer">
              Settings › Security &amp; access
            </a>{' '}
            and create a personal API key. Give it read and write access: write is used to edit descriptions, add images and assign tickets to you.
          </li>
          <li>Paste the key here.</li>
        </ol>
        <form className="connect-form" onSubmit={(e) => (e.preventDefault(), void connect())}>
          <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="lin_api_…" aria-label="Linear API key" autoFocus />
          <button className="primary" disabled={busy || !key.trim()}>
            {busy ? <LoaderCircle size={14} className="spin" /> : null} Connect
          </button>
        </form>
        {error ? <p className="form-error">{error}</p> : null}
        <p className="small">
          Vactory checks the key with Linear, then keeps it in your macOS login keychain (“Vactory Linear API key”), not in its own files or in this browser. It is sent only to Linear. Disconnect in
          Vactory settings.
        </p>
      </div>
    </div>
  );
}
