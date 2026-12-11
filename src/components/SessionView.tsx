import { LoaderCircle } from 'lucide-react';
import { deriveStatus, isLive } from '../../shared/session';
import { useCheckout } from '../lib/checkout';
import { useStore } from '../lib/store';
import { Composer } from './Composer';
import { Conversation } from './Conversation';
import { StartReview } from './StartReview';

/**
 * Keeps --to-middle on the session: how far the window's middle is from the session's own. styles.css
 * (.session) centres the feed there, so dragging, hiding or showing the columns beside it does not move it.
 * Each of those, and resizing the window, changes the session's width, so watching its size is enough.
 */
function followWindowMiddle(el: HTMLElement | null) {
  if (!el) return;
  const observer = new ResizeObserver(() => {
    const r = el.getBoundingClientRect();
    el.style.setProperty('--to-middle', `${innerWidth / 2 - (r.left + r.width / 2)}px`);
  });
  observer.observe(el);
  return () => observer.disconnect();
}

export function SessionView({ sessionId }: { sessionId: string }) {
  const state = useStore((s) => s.sessionStates[sessionId]);
  const error = useStore((s) => s.sessionErrors[sessionId]);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const skills = useStore((s) => s.projectSkills);
  const factoryDefault = useStore((s) => s.defaultPermissionMode);
  const item = useStore((s) => s.work.items.find((i) => i.sessions.some((x) => x.sessionId === sessionId)));
  // The checkout this session works in (its worktree, if it has one): the branch under the message
  // box, and what Start Review needs. Read again after each turn, and when its work changes phase or its worktree is removed.
  const [checkout] = useCheckout(project?.id, sessionId, `${state?.lastTurn?.ts}|${item?.phase}|${item?.checkoutExists}`, true);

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
    <div className="session" ref={followWindowMiddle}>
      <Conversation state={state} projectName={project.name} />
      <Composer sessionId={sessionId} status={status} live={isLive(state)} model={state.info?.model} commands={state.commands} projectSkills={skills} permissionMode={state.info?.permissionMode} factoryDefault={factoryDefault} tokens={state.tokens} checkout={checkout} actions={<StartReview state={state} item={item} git={checkout} />} />
    </div>
  );
}
