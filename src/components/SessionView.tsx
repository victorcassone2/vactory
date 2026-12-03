import { Ellipsis, GitBranch, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { attentionOf, deriveStatus, isLive } from '../../shared/session';
import { api } from '../lib/api';
import { presentStatus, toast, useStore } from '../lib/store';
import { Composer } from './Composer';
import { Conversation } from './Conversation';
import { flag } from './Observation';

function useBranch(projectId: string | null, refreshKey: unknown) {
  const [branch, setBranch] = useState<string | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    void api<{ isRepo: boolean; branch?: string }>(`/projects/${projectId}/git`).then(
      (g) => alive && setBranch(g.isRepo ? (g.branch ?? null) : null),
      () => alive && setBranch(null),
    );
    return () => {
      alive = false;
    };
  }, [projectId, refreshKey]);
  return branch;
}

export function SessionView({ sessionId }: { sessionId: string }) {
  const state = useStore((s) => s.sessionStates[sessionId]);
  const error = useStore((s) => s.sessionErrors[sessionId]);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const listed = useStore((s) => s.sessions.find((x) => x.sessionId === sessionId));
  const skills = useStore((s) => s.projectSkills);
  const factoryDefault = useStore((s) => s.defaultPermissionMode);
  const branch = useBranch(project?.id ?? null, state?.lastTurn?.ts);
  const [menu, setMenu] = useState(false);

  if (error && !state) {
    return (
      <div className="empty">
        <h2>This session could not be opened</h2>
        <p>{error}</p>
      </div>
    );
  }
  if (!state || !project) {
    return (
      <div className="empty">
        <LoaderCircle size={18} className="spin" />
      </div>
    );
  }
  const status = deriveStatus(state);
  const p = presentStatus(status, attentionOf(state));
  // Claude Code's own title (custom or generated) once it exists; the first prompt until then.
  const title = (listed && listed.title !== 'New session' ? listed.title : null) ?? state.title ?? 'New session';
  const resumeCommand = `cd ${JSON.stringify(project.path)} && claude --resume ${sessionId}`;

  return (
    <div className="session">
      <div className="session-head">
        <div className="flex between">
          <div>
            <h1 title={title}>{title}</h1>
            {branch ? (
              <div className="small branch">
                <GitBranch size={12} /> {branch}
              </div>
            ) : null}
          </div>
          <div className="head-side">
            <span className={`tag ${p.tone === 'gray' ? '' : p.tone}`}>{p.label}</span>
            <div className="menu-anchor">
              <button className="icon-button" title="More" aria-label="More" onClick={() => setMenu(!menu)}>
                <Ellipsis size={16} />
              </button>
              {menu ? (
                <ul className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
                  <li>
                    <button role="menuitem" onClick={() => (setMenu(false), flag({ kind: 'session', id: sessionId, label: title }))}>
                      Flag observation…
                    </button>
                  </li>
                  <li>
                    <button
                      role="menuitem"
                      onClick={async () => {
                        setMenu(false);
                        await navigator.clipboard.writeText(resumeCommand).catch(() => {});
                        toast('Copied. Stop this session in Factory before resuming it in a terminal.');
                      }}
                    >
                      <span>Copy terminal resume command</span>
                      <span className="menu-hint">claude --resume {sessionId.slice(0, 8)}…</span>
                    </button>
                  </li>
                  <li>
                    <button
                      role="menuitem"
                      disabled={!isLive(state)}
                      onClick={async () => {
                        setMenu(false);
                        await api(`/sessions/${sessionId}/stop`, { method: 'POST' }).catch((e) => toast(e.message, 'error'));
                      }}
                    >
                      <span>Stop Claude Code process</span>
                      <span className="menu-hint">The conversation is kept; your next message resumes it</span>
                    </button>
                  </li>
                </ul>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      <Conversation state={state} projectName={project.name} />
      <Composer sessionId={sessionId} status={status} live={isLive(state)} model={state.info?.model} commands={state.commands} projectSkills={skills} permissionMode={state.info?.permissionMode} factoryDefault={factoryDefault} />
    </div>
  );
}
