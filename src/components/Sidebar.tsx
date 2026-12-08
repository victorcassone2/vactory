import { ChevronDown, ClipboardCheck, Flag, FolderOpen, GitBranch, GitPullRequest, LayoutDashboard, Layers, Plus, Sparkles, SquareTerminal, Ticket } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { SessionListItem } from '../../shared/api';
import { api } from '../lib/api';
import { useClock } from '../lib/clock';
import { relativeTime, sessionTitle } from '../lib/format';
import { kindLabel } from '../lib/overview';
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
  showList,
  showMoreSessions,
  toast,
  unreadCount,
  useStore,
  type AppState,
} from '../lib/store';

/** The list column beside the navigation: each section passes its own list. */
export function ListPane({ children }: { children: ReactNode }) {
  return <aside className="list-pane">{children}</aside>;
}

/** The navigation: always there (unless hidden with the header's sidebar button), with what each section holds. */
export function Navigation() {
  const version = useStore((s) => s.claudeVersion);
  const auth = useStore((s) => s.claudeAuth);
  const adding = useStore((s) => s.addingProject);
  const hasProjects = useStore((s) => s.projects.length > 0);
  const cli = version ? version.replace(/\s*\(Claude Code\)/, '') : null;

  return (
    <aside className="sidebar">
      <NavList />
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

/** Which navigation entry the screen belongs to. Skills is System's Procedures. */
function current(s: AppState): string {
  if (s.workspace === 'work') return s.workList;
  if (s.workspace === 'system') return s.system.selection === 'procedures' ? 'skills' : 'system';
  return s.workspace;
}

function NavItem({ id, icon, label, title, trail, onClick }: { id: string; icon: ReactNode; label: string; title?: string; trail?: ReactNode; onClick: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const active = useStore((s) => current(s) === id);
  return (
    <button className={`item ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined} disabled={!projectId} title={title} onClick={onClick}>
      {icon}
      <span className="item-title">{label}</span>
      {projectId && trail ? <span className="item-trail">{trail}</span> : null}
    </button>
  );
}

function NavList() {
  // Your own skills and commands, as System lists them; unknown (no count) until System has looked.
  const skills = useStore((s) => s.system.inventory?.artifacts.filter((a) => (a.kind === 'skill' || a.kind === 'command') && !a.provider).length);
  const linear = useStore((s) => s.tickets.connection?.status);
  const mine = useStore((s) => s.tickets.mine);
  const openObservations = useStore((s) => s.improve.observations.filter((o) => o.status !== 'closed').length);
  // Work waiting for someone else's confirmation asks nothing of the person, so it is not counted.
  const inReview = useStore((s) => s.work.items.filter((i) => i.phase === 'review' && !i.waiting).length);
  const openPrs = useStore((s) => s.work.items.filter((i) => i.phase === 'pr').length);
  // Any open pull request with comments newer than the person's last look (from authors they have not hidden).
  const newOnPrs = useStore((s) => s.work.items.some((i) => i.phase === 'pr' && newComments(s, i).length > 0));
  const size = 15;
  return (
    <nav className="sidebar-nav" aria-label="Navigation">
      <NavItem id="overview" icon={<LayoutDashboard size={size} />} label="Overview" title="Where everything stands: what needs you, what is running, what is new" onClick={() => setWorkspace('overview')} />

      <p className="nav-heading">Work</p>
      <NavItem
        id="tickets"
        icon={<Ticket size={size} />}
        label="Tickets"
        title="Phase 1: tickets from Linear, honed before work starts"
        trail={!linear ? null : linear !== 'connected' ? <span className="item-count">{linear === 'disconnected' ? 'Connect' : 'Check'}</span> : mine !== null ? <span className="item-count">{mine}</span> : null}
        onClick={() => showList('tickets')}
      />
      <NavItem id="sessions" icon={<SquareTerminal size={size} />} label="Sessions" title="Phase 2: sessions with Claude Code" trail={<SessionSignal />} onClick={() => showList('sessions')} />
      <NavItem id="review" icon={<ClipboardCheck size={size} />} label="Review" title="Phase 3: final checks on finished work, then the pull request" trail={inReview ? <span className="item-count">{inReview}</span> : null} onClick={() => showList('review')} />
      <NavItem
        id="monitor"
        icon={<GitPullRequest size={size} />}
        label="Monitor"
        title="Phase 4: review comments on open pull requests, from people and bots"
        trail={
          newOnPrs || openPrs ? (
            <>
              {newOnPrs ? <i className="status-dot blue" role="img" aria-label="New review comments since you last looked" title="New review comments since you last looked" /> : null}
              {openPrs ? <span className="item-count">{openPrs}</span> : null}
            </>
          ) : null
        }
        onClick={() => showList('monitor')}
      />

      <p className="nav-heading">System</p>
      <NavItem id="system" icon={<Layers size={size} />} label="Production system" title="Understand the production system: instructions, skills, rules, hooks, permissions, tools" onClick={() => showList('system')} />
      <NavItem id="skills" icon={<Sparkles size={size} />} label="Skills" title="Skills, commands and agents: how work is done here" trail={skills !== undefined ? <span className="item-count">{skills}</span> : null} onClick={() => showList('skills')} />
      <NavItem id="improve" icon={<Flag size={size} />} label="Improve" title="Investigate observations and experiment with improvements" trail={openObservations ? <span className="item-count">{openObservations}</span> : null} onClick={() => showList('improve')} />
    </nav>
  );
}

/** What this project's sessions hold for the person: amber when one needs them, a blue count of runs finished unseen. */
function SessionSignal() {
  const unread = useStore((s) => unreadCount(s, s.projectId));
  const attention = useStore((s) => needsYou(s, s.projectId));
  if (!attention && !unread) return null;
  const label = [attention ? 'A session needs you' : '', unread ? `${unread} session${unread > 1 ? 's' : ''} finished since you last looked` : ''].filter(Boolean).join('; ');
  return (
    <span className="session-signal" role="img" aria-label={label} title={label}>
      {attention ? <i className="status-dot amber" /> : null}
      {unread ? <span className="unread-count">{unread}</span> : null}
    </span>
  );
}

/** Work's session list. Tickets have their own workspace layout. */
export function SessionsPane() {
  return (
    <ListPane>
      <SessionList />
    </ListPane>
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
        {/* By the screen each was started on; a session started anywhere else (New session, a terminal) is only in All. */}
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
    <button className={`item ${active ? 'active' : ''}`} onClick={() => void openSession(s.sessionId)} title={title}>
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
