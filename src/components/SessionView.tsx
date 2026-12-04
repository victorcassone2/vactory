import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { deriveStatus, isLive } from '../../shared/session';
import { api } from '../lib/api';
import { useStore } from '../lib/store';
import { Composer } from './Composer';
import { Conversation } from './Conversation';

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
  const skills = useStore((s) => s.projectSkills);
  const factoryDefault = useStore((s) => s.defaultPermissionMode);
  const branch = useBranch(project?.id ?? null, state?.lastTurn?.ts);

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

  // Title, branch, status and session actions live in the top bar (SessionBar).
  return (
    <div className="session">
      <Conversation state={state} projectName={project.name} />
      <Composer sessionId={sessionId} status={status} live={isLive(state)} model={state.info?.model} commands={state.commands} projectSkills={skills} permissionMode={state.info?.permissionMode} factoryDefault={factoryDefault} tokens={state.tokens} branch={branch} />
    </div>
  );
}
