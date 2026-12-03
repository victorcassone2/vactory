import { ChevronDown, PanelRight, Settings } from 'lucide-react';
import { useState } from 'react';
import { removeProject, selectProject, setDefaultPermissionMode, setInspector, setState, toast, useStore } from '../lib/store';
import { MODES } from './Composer';

export function Header() {
  const projects = useStore((s) => s.projects);
  const projectId = useStore((s) => s.projectId);
  const sessionId = useStore((s) => s.activeSessionId);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  const connection = useStore((s) => s.connection);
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
        Factory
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
                  <span>Remove “{project.name}” from Factory</span>
                  <span className="menu-hint">Files and Claude Code sessions are not touched</span>
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
      <div className="spacer" />
      <span className="header-status" title="Factory runs only on this Mac (127.0.0.1)">
        <span className={`dot ${connection === 'open' ? '' : 'amber'}`} />
        {connection === 'open' ? 'Local' : 'Reconnecting'}
      </span>
      <button className="icon-button" title="Factory settings" aria-label="Factory settings" onClick={() => setState({ settingsOpen: true })}>
        <Settings size={16} strokeWidth={1.7} />
      </button>
      <button className="secondary inspect-btn" aria-pressed={inspectorOpen} disabled={!sessionId} title="Toggle inspector" onClick={() => setInspector({ inspectorOpen: !inspectorOpen })}>
        <PanelRight size={17} strokeWidth={1.7} />
        <span>Inspector</span>
      </button>
      <SettingsSheet />
    </header>
  );
}

/** Factory's own settings. They never change Claude Code's settings or the terminal. */
function SettingsSheet() {
  const open = useStore((s) => s.settingsOpen);
  const mode = useStore((s) => s.defaultPermissionMode);
  if (!open) return null;
  const close = () => setState({ settingsOpen: false });
  return (
    <div className="sheet-backdrop" onMouseDown={close}>
      <div className="sheet" role="dialog" aria-label="Factory settings" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && close()}>
        <h2>Factory settings</h2>
        <label className="setting">
          <span className="setting-label">Start sessions in</span>
          <select
            className="field-select"
            value={mode ?? ''}
            autoFocus
            onChange={(e) => void setDefaultPermissionMode(e.target.value || null).then(() => toast('Saved. Applies the next time Claude Code starts for a session.'), (err) => toast(err.message, 'error'))}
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
          Used whenever Factory starts or resumes Claude Code for a session, unless you pick a mode for that session in the composer. It applies only to Factory: your Claude Code settings and terminal sessions are not changed. Bypassing permissions is never offered.
        </p>
        <div className="sheet-actions">
          <button className="primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
