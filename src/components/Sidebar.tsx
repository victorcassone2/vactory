import { ChevronDown, ChevronLeft, ChevronRight, Flag, FolderOpen, GitBranch, Layers, Plus, SquareTerminal } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { SessionListItem } from '../../shared/api';
import { api } from '../lib/api';
import { useClock } from '../lib/clock';
import { relativeTime, sessionTitle } from '../lib/format';
import {
  addProject,
  isUnread,
  needsYou,
  newComments,
  newSession,
  openSession,
  presentStatus,
  SESSION_FILTERS,
  setSessionFilter,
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
  // Your own skills and commands, as System lists them; unknown (no count) until System has looked.
  const skills = useStore((s) => s.system.inventory?.artifacts.filter((a) => (a.kind === 'skill' || a.kind === 'command') && !a.provider).length);
  const linear = useStore((s) => s.tickets.connection?.status);
  const mine = useStore((s) => s.tickets.mine);
  const openObservations = useStore((s) => s.improve.observations.filter((o) => o.status !== 'closed').length);
  const inReview = useStore((s) => s.work.items.filter((i) => i.phase === 'review').length);
  const openPrs = useStore((s) => s.work.items.filter((i) => i.phase === 'pr').length);
  // Any open pull request with comments newer than the person's last look (from authors they have not hidden).
  const newOnPrs = useStore((s) => s.work.items.some((i) => i.phase === 'pr' && newComments(s, i).length > 0));
  const chevron = <ChevronRight size={14} className="nav-chevron" />;
  return (
    <nav className="sidebar-nav" aria-label="Workspace">
      <button className={`item ${workspace === 'work' ? 'active' : ''}`} disabled={!projectId} title="Work within the production system: sessions with Claude Code" onClick={() => setWorkspace('work')}>
        <SquareTerminal size={14} />
        <span className="item-title">Work</span>
      </button>
      <button className="item nav-child" disabled={!projectId} title="Phase 1: tickets from Linear, honed before work starts" onClick={() => showSidebarList('tickets')}>
        <span className="item-title">Tickets</span>
        <span className="item-trail">
          {!projectId || !linear ? null : linear !== 'connected' ? <span className="item-count">{linear === 'disconnected' ? 'Connect' : 'Check'}</span> : mine !== null ? <span className="item-count">{mine}</span> : null}
          {chevron}
        </span>
      </button>
      <button className="item nav-child" disabled={!projectId} onClick={() => showSidebarList('sessions')}>
        <span className="item-title">Sessions</span>
        <span className="item-trail">
          <SessionSignal />
          {chevron}
        </span>
      </button>
      <button className="item nav-child" disabled={!projectId} title="Phase 3: final checks on finished work, then the pull request" onClick={() => showSidebarList('review')}>
        <span className="item-title">Review</span>
        <span className="item-trail">
          {projectId && inReview ? <span className="item-count">{inReview}</span> : null}
          {chevron}
        </span>
      </button>
      <button className="item nav-child" disabled={!projectId} title="Phase 4: review comments on open pull requests, from people and bots" onClick={() => showSidebarList('monitor')}>
        <span className="item-title">Monitor</span>
        <span className="item-trail">
          {projectId && newOnPrs ? <i className="status-dot blue" role="img" aria-label="New review comments since you last looked" title="New review comments since you last looked" /> : null}
          {projectId && openPrs ? <span className="item-count">{openPrs}</span> : null}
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
      <button className="item nav-child" disabled={!projectId} title="Skills, commands and agents: how work is done here" onClick={() => showSidebarList('skills')}>
        <span className="item-title">Skills</span>
        <span className="item-trail">
          {projectId && skills !== undefined ? <span className="item-count">{skills}</span> : null}
          {chevron}
        </span>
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

/** Work's session list. Tickets have their own workspace layout. */
export function WorkSidebar() {
  return (
    <Sidebar>
      <SessionList />
    </Sidebar>
  );
}

function SessionList() {
  useClock(); // "4 min ago" keeps moving
  const projectId = useStore((s) => s.projectId);
  const sessions = useStore((s) => s.sessions);
  const loading = useStore((s) => s.sessionsLoading);
  const more = useStore((s) => s.sessionsMore);
  const active = useStore((s) => s.activeSessionId);
  const statuses = useStore((s) => s.statuses);
  const filter = useStore((s) => s.sessionFilter);
  return (
    <>
      <NewSessionButton disabled={!projectId} />

      <section>
        <p className="section-label">Sessions</p>
        {/* Work and sessions with no record by default; checks, refining and improving are also listed where they belong. */}
        <div className="mini-tabs session-filter" role="tablist" aria-label="Which sessions">
          {SESSION_FILTERS.map((f) => (
            <button key={f.id} role="tab" aria-selected={filter === f.id} className={filter === f.id ? 'active' : ''} disabled={!projectId} onClick={() => filter !== f.id && void setSessionFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        {projectId && !loading && sessions.length === 0 ? <p className="sidebar-note">{SESSION_FILTERS.find((f) => f.id === filter)?.empty}</p> : null}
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

/**
 * New session: by default in a worktree of its own (Claude Code creates it with the first message),
 * or in the project's own folder. Where worktrees are not possible, it says why.
 */
function NewSessionButton({ disabled }: { disabled: boolean }) {
  const worktrees = useStore((s) => s.worktrees);
  const [menu, setMenu] = useState(false);
  const start = (checkout?: 'worktree' | 'main') => {
    setMenu(false);
    void newSession(checkout).catch((e) => toast(e.message, 'error'));
  };
  return (
    <div className="new-session-row menu-anchor">
      <button className="new-session" disabled={disabled} onClick={() => start()} title={worktrees?.available ? 'In a new worktree: its own folder and branch' : 'In the project’s folder'}>
        <Plus size={15} strokeWidth={2.2} /> New session
      </button>
      <button className="icon-button new-session-where" disabled={disabled} aria-label="Where the new session works" title="Where the new session works" onClick={() => setMenu(!menu)}>
        <ChevronDown size={13} />
      </button>
      {menu ? (
        <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
          <li>
            <button role="menuitem" disabled={!worktrees?.available} onClick={() => start('worktree')}>
              <span>In a new worktree</span>
              <span className="menu-hint">{worktrees?.available ? `Its own folder and branch, from ${worktrees.base ?? 'the current branch'}` : (worktrees?.reason ?? 'Checking…')}</span>
            </button>
          </li>
          <li>
            <button role="menuitem" onClick={() => start('main')}>
              <span>In the main checkout</span>
              <span className="menu-hint">The project’s own folder and current branch</span>
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}

function SessionRow({ s, live, active }: { s: SessionListItem; live?: AppState['statuses'][string]; active: boolean }) {
  const p = presentStatus(live?.status ?? s.status, live?.attention ?? s.attention, live?.background);
  // The list is fetched now and then; the live status carries the title the moment the first prompt is sent.
  const title = sessionTitle(s.title, live?.title);
  const unread = useStore((st) => isUnread(st, s.sessionId));
  const subtitle = p.label === 'Idle' ? relativeTime(s.lastModified) : `${p.label} · ${relativeTime(s.lastModified).toLowerCase()}`;
  const kind = kindLabel(s);
  return (
    <button className={`item ${active ? 'active' : ''}`} onClick={() => openSession(s.sessionId)} title={title}>
      <i className={`status-dot ${unread && p.tone === 'gray' ? 'blue' : p.tone}`} aria-label={unread ? 'Finished since you last looked' : undefined} />
      <span>
        <span className="item-title">{title}</span>
        <small className="small">
          {subtitle}
          {kind ? ` · ${kind}` : null}
          {s.checkout ? (
            <span className="row-worktree" title={`Works in the worktree ${s.checkout.name}${s.checkout.branch ? ` on ${s.checkout.branch}` : ''}`}>
              {' · '}
              <GitBranch size={10} /> {s.checkout.name}
            </span>
          ) : null}
        </small>
      </span>
    </button>
  );
}

/** What Vactory recorded about why the session was started, for its row: "Refine · ENG-42", "Check · /run-specs", "Monitor · #2921", "Improve"; a work session's ticket. */
function kindLabel(s: SessionListItem): string | null {
  const ticket = s.about?.identifier;
  switch (s.kind) {
    case 'work':
      return s.about?.pr ? `Monitor · #${s.about.pr}` : (ticket ?? null);
    case 'refine':
      return ticket ? `Refine · ${ticket}` : 'Refine';
    case 'check':
      return s.about?.skill ? `Check · /${s.about.skill}` : 'Check';
    case 'improve':
      return 'Improve';
    default:
      return null;
  }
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
