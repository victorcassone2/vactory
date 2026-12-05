import { ChevronLeft, ChevronRight, Diamond, Flag, FolderOpen, Layers, Plus, SquareTerminal } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { SessionListItem } from '../../shared/api';
import { api } from '../lib/api';
import { useClock } from '../lib/clock';
import { relativeTime, sessionTitle } from '../lib/format';
import {
  addProject,
  isUnread,
  needsYou,
  newSession,
  openSession,
  presentStatus,
  setState,
  setWorkspace,
  showMoreSessions,
  showSidebarList,
  showSidebarNav,
  toast,
  unreadCount,
  useStore,
  type AppState,
} from '../lib/store';

/**
 * One sidebar for every workspace: the navigation, or (after choosing an entry there)
 * the current workspace's own list under a Back button. Each workspace passes its list.
 */
export function Sidebar({ children }: { children: ReactNode }) {
  const nav = useStore((s) => s.sidebarNav);
  const workList = useStore((s) => s.workspace === 'work' && s.workList);
  const version = useStore((s) => s.claudeVersion);
  const auth = useStore((s) => s.claudeAuth);
  const adding = useStore((s) => s.addingProject);
  const hasProjects = useStore((s) => s.projects.length > 0);

  const cli = version ? version.replace(/\s*\(Claude Code\)/, '') : null;

  return (
    <aside className="sidebar">
      {nav ? (
        <Navigation />
      ) : (
        <>
          {/* The session list shows its own signals; elsewhere the Back button carries them. */}
          <button className="sidebar-back" onClick={showSidebarNav} aria-label="Back to navigation">
            <ChevronLeft size={15} strokeWidth={2} /> Back
            {workList === 'sessions' ? null : <SessionSignal dotOnly />}
          </button>
          {children}
        </>
      )}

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

function Navigation() {
  const projectId = useStore((s) => s.projectId);
  const workspace = useStore((s) => s.workspace);
  const skills = useStore((s) => s.projectSkills.length);
  const openObservations = useStore((s) => s.improve.observations.filter((o) => o.status !== 'closed').length);
  const chevron = <ChevronRight size={14} className="nav-chevron" />;
  return (
    <nav className="sidebar-nav" aria-label="Workspace">
      <button className={`item ${workspace === 'work' ? 'active' : ''}`} disabled={!projectId} title="Work within the production system: sessions with Claude Code" onClick={() => setWorkspace('work')}>
        <SquareTerminal size={14} />
        <span className="item-title">Work</span>
      </button>
      <button className="item nav-child" disabled={!projectId} onClick={() => showSidebarList('sessions')}>
        <span className="item-title">Sessions</span>
        <span className="item-trail">
          <SessionSignal />
          {chevron}
        </span>
      </button>
      <button className="item nav-child" disabled={!projectId} onClick={() => showSidebarList('skills')}>
        <span className="item-title">Skills</span>
        <span className="item-trail">
          {projectId ? <span className="item-count">{skills}</span> : null}
          {chevron}
        </span>
      </button>
      <button
        className={`item ${workspace === 'system' ? 'active' : ''}`}
        disabled={!projectId}
        title="Understand the production system: instructions, skills, rules, hooks, permissions, tools"
        onClick={() => showSidebarList('system')}
      >
        <Layers size={14} />
        <span className="item-title">System</span>
        <span className="item-trail">{chevron}</span>
      </button>
      <button className={`item ${workspace === 'improve' ? 'active' : ''}`} disabled={!projectId} title="Investigate observations and experiment with improvements" onClick={() => showSidebarList('improve')}>
        <Flag size={14} />
        <span className="item-title">Improve</span>
        <span className="item-trail">
          {openObservations ? <span className="item-count">{openObservations}</span> : null}
          {chevron}
        </span>
      </button>
    </nav>
  );
}

/** What this project's sessions hold for the person: amber when one needs them, a blue count of runs finished unseen. */
function SessionSignal({ dotOnly = false }: { dotOnly?: boolean }) {
  const unread = useStore((s) => unreadCount(s, s.projectId));
  const attention = useStore((s) => needsYou(s, s.projectId));
  if (!attention && !unread) return null;
  const label = [attention ? 'A session needs you' : '', unread ? `${unread} session${unread > 1 ? 's' : ''} finished since you last looked` : ''].filter(Boolean).join('; ');
  if (dotOnly) return <i className={`status-dot ${attention ? 'amber' : 'blue'}`} role="img" aria-label={label} title={label} />;
  return (
    <span className="session-signal" role="img" aria-label={label} title={label}>
      {attention ? <i className="status-dot amber" /> : null}
      {unread ? <span className="unread-count">{unread}</span> : null}
    </span>
  );
}

/** Work's lists: sessions, or the project's skills (which insert /name into the composer). */
export function WorkSidebar() {
  const list = useStore((s) => s.workList);
  return <Sidebar>{list === 'skills' ? <SkillList /> : <SessionList />}</Sidebar>;
}

function SessionList() {
  useClock(); // "4 min ago" keeps moving
  const projectId = useStore((s) => s.projectId);
  const sessions = useStore((s) => s.sessions);
  const loading = useStore((s) => s.sessionsLoading);
  const more = useStore((s) => s.sessionsMore);
  const active = useStore((s) => s.activeSessionId);
  const statuses = useStore((s) => s.statuses);
  return (
    <>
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
    </>
  );
}

function SkillList() {
  const projectId = useStore((s) => s.projectId);
  const skills = useStore((s) => s.projectSkills);
  const active = useStore((s) => s.activeSessionId);
  if (!projectId) return null;
  return (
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
