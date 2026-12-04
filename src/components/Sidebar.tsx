import { Diamond, FolderOpen, Plus } from 'lucide-react';
import { useState } from 'react';
import type { SessionListItem } from '../../shared/api';
import { api } from '../lib/api';
import { useClock } from '../lib/clock';
import { relativeTime, sessionTitle } from '../lib/format';
import { addProject, isUnread, newSession, openSession, presentStatus, setState, showMoreSessions, toast, useStore, type AppState } from '../lib/store';

export function Sidebar() {
  useClock(); // "4 min ago" keeps moving
  const projectId = useStore((s) => s.projectId);
  const sessions = useStore((s) => s.sessions);
  const loading = useStore((s) => s.sessionsLoading);
  const more = useStore((s) => s.sessionsMore);
  const active = useStore((s) => s.activeSessionId);
  const statuses = useStore((s) => s.statuses);
  const skills = useStore((s) => s.projectSkills);
  const version = useStore((s) => s.claudeVersion);
  const auth = useStore((s) => s.claudeAuth);
  const adding = useStore((s) => s.addingProject);
  const hasProjects = useStore((s) => s.projects.length > 0);

  const cli = version ? version.replace(/\s*\(Claude Code\)/, '') : null;

  return (
    <aside className="sidebar">
      <button className="new-session" disabled={!projectId} onClick={() => void newSession().catch((e) => toast(e.message, 'error'))}>
        <Plus size={15} strokeWidth={2.2} /> New session
      </button>

      <section>
        <p className="section-label">Sessions</p>
        {projectId && !loading && sessions.length === 0 ? <p className="sidebar-note">No Claude Code sessions in this project yet.</p> : null}
        {sessions.map((s) => (
          <SessionRow key={s.sessionId} s={s} live={statuses[s.sessionId]} active={s.sessionId === active} />
        ))}
        {more ? (
          <button className="show-more" disabled={loading} onClick={() => void showMoreSessions()}>
            Show more
          </button>
        ) : null}
      </section>

      {projectId ? (
        <section>
          <p className="section-label">Skills</p>
          {skills.length === 0 ? <p className="sidebar-note">No skills in this project’s .claude folder.</p> : null}
          {skills.map((k) => (
            <button
              key={k.name}
              className="item"
              title={`/${k.name}${k.description ? ` — ${k.description}` : ''}`}
              disabled={!active}
              onClick={() => window.dispatchEvent(new CustomEvent('factory:insert', { detail: `/${k.name} ` }))}
            >
              <Diamond size={13} />
              <span className="item-title">{k.name}</span>
            </button>
          ))}
        </section>
      ) : null}

      <div className="sidebar-bottom">
        <div className="flex">
          <span className={`dot ${cli ? (auth?.loggedIn === false ? 'amber' : 'green') : 'red'}`} />
          <b>Claude Code</b>
        </div>
        <p className="small">{cli ? `${cli} · ${auth == null ? 'sign-in unknown' : auth.loggedIn ? 'signed in' : 'not signed in — run claude in a terminal'}` : 'CLI not found on PATH'}</p>
      </div>
      {adding ? <AddProject canCancel={hasProjects} /> : null}
    </aside>
  );
}

function SessionRow({ s, live, active }: { s: SessionListItem; live?: AppState['statuses'][string]; active: boolean }) {
  const p = presentStatus(live?.status ?? s.status, live?.attention ?? s.attention, live?.background);
  // The list is fetched now and then; the live status carries the title the moment the first prompt is sent.
  const title = sessionTitle(s.title, live?.title);
  const unread = useStore((st) => isUnread(st, s.sessionId));
  const subtitle = p.label === 'Idle' ? relativeTime(s.lastModified) : `${p.label} · ${relativeTime(s.lastModified).toLowerCase()}`;
  return (
    <button className={`item ${active ? 'active' : ''}`} onClick={() => openSession(s.sessionId)} title={title}>
      <i className={`status-dot ${unread && p.tone === 'gray' ? 'blue' : p.tone}`} aria-label={unread ? 'Finished since you last looked' : undefined} />
      <span>
        <span className="item-title">{title}</span>
        <small className="small">{subtitle}</small>
      </span>
    </button>
  );
}

function AddProject({ canCancel }: { canCancel: boolean }) {
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => setState({ addingProject: false });

  async function add(p = path) {
    setBusy(true);
    setError(null);
    try {
      await addProject(p);
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function choose() {
    setBusy(true);
    try {
      const r = await api<{ path: string | null }>('/projects/choose', { method: 'POST' });
      if (r.path) {
        setPath(r.path);
        await add(r.path);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet-backdrop" onMouseDown={() => canCancel && close()}>
      <form className="sheet" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => (e.preventDefault(), void add())}>
        <h2>Add a project</h2>
        <p className="sheet-subtitle">Choose an existing folder. Claude Code runs there with that project’s own configuration; Vactory does not change it.</p>
        <button type="button" className="secondary bordered" onClick={choose} disabled={busy}>
          <FolderOpen size={15} /> Choose Folder…
        </button>
        <div className="sheet-or">or enter a path</div>
        <input autoFocus value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/code/project" spellCheck={false} />
        {error ? <p className="form-error">{error}</p> : null}
        <div className="sheet-actions">
          {canCancel ? (
            <button type="button" className="secondary" onClick={close}>
              Cancel
            </button>
          ) : null}
          <button className="primary" disabled={busy || !path.trim()}>
            Add Project
          </button>
        </div>
      </form>
    </div>
  );
}
