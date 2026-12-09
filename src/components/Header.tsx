import { ChevronDown, PanelLeft, PanelRight, Settings } from 'lucide-react';
import { useState } from 'react';
import {
  disconnectLinear,
  loadLinear,
  needsYou,
  removeProject,
  selectProject,
  setClaudeChoice,
  setDefaultPermissionMode,
  setInspector,
  setLinearPref,
  setState,
  showList,
  toast,
  toggleNav,
  unreadCount,
  useStore,
  type AppState,
} from '../lib/store';
import { MODES } from './Composer';
import { SessionBar } from './SessionBar';

export function Header() {
  const projects = useStore((s) => s.projects);
  const projectId = useStore((s) => s.projectId);
  const sessionId = useStore((s) => s.activeSessionId);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  const workspace = useStore((s) => s.workspace);
  const workList = useStore((s) => s.workList);
  // The open session is on screen in Work, unless Work shows tickets.
  // Only while the session itself is on screen: its menu acts on its work, which may not be the one Review or Monitor shows.
  const showingSession = workspace === 'work' && workList === 'sessions' && !!sessionId;
  // The sidebar signals this project's sessions; the picker signals the others'.
  const elsewhere = useStore((s) => {
    const tones = s.projects.filter((p) => p.id !== s.projectId).map((p) => projectSignal(s, p.id));
    return tones.includes('amber') ? 'amber' : tones.includes('blue') ? 'blue' : null;
  });
  const navHidden = useStore((s) => s.navHidden);
  const [menu, setMenu] = useState(false);
  const project = projects.find((p) => p.id === projectId);

  return (
    <header className="app-header">
      <button className="icon-button sidebar-toggle" aria-pressed={!navHidden} title={navHidden ? 'Show sidebar' : 'Hide sidebar'} aria-label={navHidden ? 'Show sidebar' : 'Hide sidebar'} onClick={toggleNav}>
        <PanelLeft size={16} strokeWidth={1.7} />
      </button>
      <div className="brand">
        <span className="logo" aria-hidden>
          <i />
          <i />
          <i />
          <i />
        </span>
        Vactory
      </div>
      <span className="sep" />
      <div className="menu-anchor project-picker">
        <button className="project-button" onClick={() => setMenu(!menu)} title={project?.path} aria-haspopup="menu" aria-expanded={menu}>
          <span>{project?.name ?? 'Add a project'}</span>
          {elsewhere ? <i className={`status-dot ${elsewhere}`} role="img" aria-label={elsewhere === 'amber' ? 'A session in another project needs you' : 'A run finished in another project'} /> : null}
          <ChevronDown size={15} />
        </button>
        {menu ? (
          <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
            {projects.map((p) => (
              <li key={p.id}>
                <button role="menuitem" className={p.id === projectId ? 'checked' : ''} onClick={() => (setMenu(false), selectProject(p.id))}>
                  <span className="flex">
                    {p.name}
                    {p.id === projectId ? null : <ProjectDot projectId={p.id} />}
                  </span>
                  <span className="menu-hint">{p.path}</span>
                </button>
              </li>
            ))}
            {projects.length ? <li className="menu-separator" /> : null}
            <li>
              <button role="menuitem" onClick={() => (setMenu(false), setState({ addingProject: true }))}>
                Add Project…
              </button>
            </li>
            {project ? (
              <li>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(false);
                    void removeProject(project.id).catch((e) => toast(e.message, 'error'));
                  }}
                >
                  <span>Remove “{project.name}” from Vactory</span>
                  <span className="menu-hint">Files and Claude Code sessions are not touched</span>
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
      {showingSession ? (
        <>
          <SessionBar key={sessionId} sessionId={sessionId!} />
        </>
      ) : (
        <div className="spacer" />
      )}
      <button className="icon-button" title="Vactory settings" aria-label="Vactory settings" onClick={() => setState({ settingsOpen: true })}>
        <Settings size={16} strokeWidth={1.7} />
      </button>
      <button
        className="secondary inspect-btn"
        aria-pressed={inspectorOpen}
        disabled={!showingSession}
        title="Toggle inspector"
        onClick={() => setInspector({ inspectorOpen: !inspectorOpen })}
      >
        <PanelRight size={17} strokeWidth={1.7} />
        <span>Inspector</span>
      </button>
      <SettingsSheet />
    </header>
  );
}

/** amber: a session of the project needs the person; blue: a run finished they haven't seen. */
function projectSignal(s: AppState, projectId: string): 'amber' | 'blue' | null {
  return needsYou(s, projectId) ? 'amber' : unreadCount(s, projectId) ? 'blue' : null;
}

function ProjectDot({ projectId }: { projectId: string }) {
  const tone = useStore((s) => projectSignal(s, projectId));
  return tone ? <i className={`status-dot ${tone}`} role="img" aria-label={tone === 'amber' ? 'A session needs you' : 'A run finished since you last looked'} /> : null;
}

/** Claude Code's aliases for the latest of each model, and its effort levels (--model, --effort). */
const MODELS = [
  { id: 'fable', label: 'Fable' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];
const EFFORTS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' },
];

/** Vactory's own settings. They never change Claude Code's settings or the terminal. */
function SettingsSheet() {
  const open = useStore((s) => s.settingsOpen);
  const mode = useStore((s) => s.defaultPermissionMode);
  const model = useStore((s) => s.claudeModel);
  const effort = useStore((s) => s.claudeEffort);
  const choose = (key: 'model' | 'effort', value: string) =>
    void setClaudeChoice(key, value || null).then(
      () => toast('Saved. Applies the next time Claude Code starts: a session whose process is running keeps what it has until it is stopped.'),
      (err) => toast(err.message, 'error'),
    );
  if (!open) return null;
  const close = () => setState({ settingsOpen: false });
  return (
    <div className="sheet-backdrop" onMouseDown={close}>
      <div className="sheet" role="dialog" aria-label="Vactory settings" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && close()}>
        <h2>Vactory settings</h2>
        <label className="setting">
          <span className="setting-label">Start sessions in</span>
          <select
            className="field-select"
            value={mode ?? ''}
            autoFocus
            onChange={(e) =>
              void setDefaultPermissionMode(e.target.value || null).then(
                () => toast('Saved. Applies the next time Claude Code starts for a session.'),
                (err) => toast(err.message, 'error'),
              )
            }
          >
            <option value="">Claude Code’s own setting</option>
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <p className="sheet-hint">
          Used whenever Vactory starts or resumes Claude Code for a session, unless you pick a mode for that session in the composer. It applies only to Vactory: your Claude Code settings and terminal
          sessions are not changed. Bypassing permissions is never offered.
        </p>
        <label className="setting">
          <span className="setting-label">Model</span>
          <select className="field-select" value={model ?? ''} onChange={(e) => choose('model', e.target.value)}>
            <option value="">Claude Code’s own setting</option>
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="setting">
          <span className="setting-label">Effort</span>
          <select className="field-select" value={effort ?? ''} onChange={(e) => choose('effort', e.target.value)}>
            <option value="">Claude Code’s own setting</option>
            {EFFORTS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <p className="sheet-hint">
          For every Claude Code run Vactory starts: sessions, checks, and the drafts of titles, descriptions and commit messages. Each model is its latest version. A session whose Claude Code process is
          running keeps its model and effort until the process stops (Stop Claude Code process in the session’s menu, or a restart of Vactory); its next message starts it with these. Your Claude Code settings
          and terminal sessions are not changed.
        </p>
        <LinearSetting />
        <LinearConnectionSetting close={close} />
        <div className="sheet-actions">
          <button className="primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/** Where "ENG-1368" links to: found in your sessions, your own choice, or off. */
function LinearSetting() {
  const pref = useStore((s) => s.linearPref);
  const detected = useStore((s) => s.linearDetected);
  const linear = useStore((s) => s.linear);
  const [mode, setMode] = useState<'auto' | 'custom' | 'off'>(pref === 'auto' ? 'auto' : pref ? 'custom' : 'off');
  const [workspace, setLinearWorkspace] = useState(pref && pref !== 'auto' ? pref.workspace : (detected?.workspace ?? ''));
  const [teams, setTeams] = useState((pref && pref !== 'auto' ? pref.teams : (detected?.teams ?? [])).join(', '));
  const save = (value: Parameters<typeof setLinearPref>[0]) =>
    void setLinearPref(value).then(
      () => toast('Saved.'),
      (err) => toast(err.message, 'error'),
    );
  const saveCustom = () =>
    save({
      workspace: workspace
        .trim()
        .replace(/^https?:\/\/linear\.app\//, '')
        .split('/')[0],
      teams: teams
        .split(/[\s,]+/)
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean),
    });
  return (
    <div className="setting-block">
      <div className="setting">
        <span className="setting-label">Linear issue links</span>
        <select
          className="field-select"
          value={mode}
          onChange={(e) => {
            const next = e.target.value as typeof mode;
            setMode(next);
            if (next === 'auto') save('auto');
            if (next === 'off') save(null);
            // "custom" is saved with its Save button
          }}
        >
          <option value="auto">Found in your sessions</option>
          <option value="custom">Choose workspace and teams</option>
          <option value="off">Off</option>
        </select>
      </div>
      {mode === 'custom' ? (
        <div className="linear-fields">
          <input value={workspace} onChange={(e) => setLinearWorkspace(e.target.value)} placeholder="Workspace (linear.app/…)" aria-label="Linear workspace" />
          <input value={teams} onChange={(e) => setTeams(e.target.value)} placeholder="Team keys, e.g. ENG, WEB" aria-label="Linear team keys" />
          <button className="secondary bordered" onClick={saveCustom} disabled={!workspace.trim() || !teams.trim()}>
            Save
          </button>
        </div>
      ) : null}
      <p className="sheet-hint">
        {linear
          ? `${linear.teams
              .map((t) => `${t}-123`)
              .slice(0, 3)
              .join(', ')}${linear.teams.length > 3 ? ', …' : ''} in replies link to linear.app/${linear.workspace}. `
          : mode === 'auto'
            ? 'No Linear links were found in your recent sessions yet. '
            : mode === 'off'
              ? 'Issue keys are shown as plain text. '
              : ''}
        {mode === 'auto' ? (
          <>
            Found in Linear links in your recent Claude Code sessions, read locally without contacting Linear.{' '}
            <button className="link" onClick={() => void loadLinear(true)}>
              Look again
            </button>
          </>
        ) : null}
      </p>
    </div>
  );
}

/** Work › Tickets reads and updates Linear with the person's API key, kept in the macOS keychain. */
function LinearConnectionSetting({ close }: { close: () => void }) {
  const conn = useStore((s) => s.tickets.connection);
  const [busy, setBusy] = useState(false);
  const connected = conn?.status === 'connected';
  return (
    <div className="setting-block">
      <div className="setting">
        <span className="setting-label">Linear tickets</span>
        {conn && conn.status !== 'disconnected' ? (
          <button
            className="secondary bordered"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await disconnectLinear().then(
                () => toast('Disconnected. The API key was removed from your keychain.'),
                (err) => toast(err.message, 'error'),
              );
              setBusy(false);
            }}
          >
            Disconnect
          </button>
        ) : (
          <button className="secondary bordered" onClick={() => (close(), showList('tickets'))}>
            Connect…
          </button>
        )}
      </div>
      <p className="sheet-hint">
        {connected
          ? `Connected to ${conn.organization?.name ?? 'Linear'} as ${conn.viewer?.name ?? 'you'}. `
          : conn?.status === 'rejected'
            ? 'Linear no longer accepts the saved API key. '
            : conn?.status === 'unreachable'
              ? `${conn.error ?? 'Linear could not be reached.'} `
              : 'Not connected. '}
        Tickets under Work read and update your Linear tickets with a personal API key, kept in your macOS login keychain. Disconnect removes it.
      </p>
    </div>
  );
}
