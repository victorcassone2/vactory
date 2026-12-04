import { ChevronDown, PanelRight, Settings } from 'lucide-react';
import { useState } from 'react';
import { loadLinear, removeProject, selectProject, setDefaultPermissionMode, setInspector, setLinearPref, setState, setWorkspace, toast, useStore, type Workspace } from '../lib/store';
import { MODES } from './Composer';
import { SessionBar } from './SessionBar';

export function Header() {
  const projects = useStore((s) => s.projects);
  const projectId = useStore((s) => s.projectId);
  const sessionId = useStore((s) => s.activeSessionId);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  const workspace = useStore((s) => s.workspace);
  const attention = useStore((s) => Object.values(s.statuses).some((x) => x.attention));
  const openObservations = useStore((s) => s.improve.observations.filter((o) => o.status !== 'closed').length);
  const [menu, setMenu] = useState(false);
  const project = projects.find((p) => p.id === projectId);

  return (
    <header className="app-header">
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
          <ChevronDown size={15} />
        </button>
        {menu ? (
          <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
            {projects.map((p) => (
              <li key={p.id}>
                <button role="menuitem" className={p.id === projectId ? 'checked' : ''} onClick={() => (setMenu(false), selectProject(p.id))}>
                  <span>{p.name}</span>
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
      {project ? (
        <nav className="workspace-switch" role="tablist" aria-label="Workspace">
          {WORKSPACES.map((w) => (
            <button key={w.id} role="tab" aria-selected={workspace === w.id} className={workspace === w.id ? 'active' : ''} title={w.hint} onClick={() => setWorkspace(w.id)}>
              {w.label}
              {w.id === 'work' && attention && workspace !== 'work' ? <span className="dot amber" aria-label="A session needs you" /> : null}
              {w.id === 'improve' && openObservations ? <span className="ws-count">{openObservations}</span> : null}
            </button>
          ))}
        </nav>
      ) : null}
      {workspace === 'work' && sessionId ? (
        <>
          <SessionBar key={sessionId} sessionId={sessionId} />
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
        disabled={!sessionId || workspace !== 'work'}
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

const WORKSPACES: { id: Workspace; label: string; hint: string }[] = [
  {
    id: 'work',
    label: 'Work',
    hint: 'Work within the production system: sessions with Claude Code',
  },
  {
    id: 'system',
    label: 'System',
    hint: 'Understand the production system: instructions, skills, rules, hooks, permissions, tools',
  },
  {
    id: 'improve',
    label: 'Improve',
    hint: 'Investigate observations and experiment with improvements',
  },
];

/** Vactory's own settings. They never change Claude Code's settings or the terminal. */
function SettingsSheet() {
  const open = useStore((s) => s.settingsOpen);
  const mode = useStore((s) => s.defaultPermissionMode);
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
        <LinearSetting />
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
            Found in Linear links in your recent Claude Code sessions, read locally; Vactory never contacts Linear.{' '}
            <button className="link" onClick={() => void loadLinear(true)}>
              Look again
            </button>
          </>
        ) : null}
      </p>
    </div>
  );
}
