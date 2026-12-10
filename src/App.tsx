import { LoaderCircle, WifiOff } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import { Header } from './components/Header';
import { ImproveWorkspace } from './components/improve/ImproveWorkspace';
import { SystemWorkspace } from './components/system/SystemWorkspace';
import { SkillsWorkspace } from './components/skills/SkillsWorkspace';
import { PrsWorkspace } from './components/prs/PrsWorkspace';
import { MonitorWorkspace } from './components/monitor/MonitorWorkspace';
import { ReviewWorkspace } from './components/review/ReviewWorkspace';
import { TicketsWorkspace } from './components/tickets/TicketsWorkspace';
import { Inspector } from './components/Inspector';
import { OverviewWorkspace } from './components/overview/OverviewWorkspace';
import { NewTicketSheet } from './components/NewTicket';
import { ObservationDialog } from './components/Observation';
import { SessionView } from './components/SessionView';
import { Navigation, SessionsClosed, SessionsPane } from './components/Sidebar';
import { boot, newSession, setState, toast, useStore } from './lib/store';

export function App() {
  const ready = useStore((s) => s.ready);
  const stale = useStore((s) => s.stale);
  const connection = useStore((s) => s.connection);
  const projectId = useStore((s) => s.projectId);
  const sessionId = useStore((s) => s.activeSessionId);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  const inspectorWidth = useStore((s) => s.inspectorWidth);
  const toastMsg = useStore((s) => s.toast);
  const workspace = useStore((s) => s.workspace);
  const workList = useStore((s) => s.workList);
  const sessionsHidden = useStore((s) => s.sessionsHidden);
  const navWidth = useStore((s) => s.navWidth);
  const listWidth = useStore((s) => s.listWidth);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    boot().catch((e) => setBootError(e.message));
  }, []);

  if (bootError) {
    return (
      <div className="splash">
        <p>Vactory could not start: {bootError}</p>
        <button className="primary" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
  if (!ready) {
    return (
      <div className="splash">
        <LoaderCircle size={20} className="spin" />
      </div>
    );
  }

  const showInspector = !!sessionId && inspectorOpen;
  return (
    <div className="app">
      <Header />
      <div className="shell" style={{ ...(navWidth ? { '--nav-set': `${navWidth}px` } : {}), ...(listWidth ? { '--list-set': `${listWidth}px` } : {}) } as CSSProperties}>
        <Navigation />
        {!projectId ? (
          <main className="main">
            <div className="empty">
              <h2>Add a project to begin</h2>
              <p>Vactory works with the Claude Code projects already on your Mac.</p>
              <button className="primary" onClick={() => setState({ addingProject: true })}>
                Add Project…
              </button>
            </div>
          </main>
        ) : workspace === 'overview' ? (
          <OverviewWorkspace />
        ) : workspace === 'system' ? (
          <SystemWorkspace />
        ) : workspace === 'skills' ? (
          <SkillsWorkspace />
        ) : workspace === 'improve' ? (
          <ImproveWorkspace />
        ) : workList === 'tickets' ? (
          <TicketsWorkspace />
        ) : workList === 'review' ? (
          <ReviewWorkspace />
        ) : workList === 'prs' ? (
          <PrsWorkspace />
        ) : workList === 'monitor' ? (
          <MonitorWorkspace />
        ) : (
          <div className={`layout ${showInspector ? '' : 'inspector-hidden'}`} style={{ '--inspector-width': `${inspectorWidth}px` } as CSSProperties}>
            <SessionsPane />
            <main className="main">
              <SessionsClosed />
              {sessionId ? (
                <SessionView key={sessionId} sessionId={sessionId} />
              ) : (
                <div className="empty">
                  <h2>Start a Claude Code session</h2>
                  <p>{sessionsHidden ? 'Show the session list to choose one' : 'Choose a session on the left'}, or start a new one.</p>
                  <button className="primary" onClick={() => void newSession().catch((e) => toast(e.message, 'error'))}>
                    New session
                  </button>
                </div>
              )}
            </main>
            {showInspector ? <Inspector sessionId={sessionId} /> : null}
          </div>
        )}
      </div>

      {stale ? (
        <div className="banner red">
          Vactory was restarted.
          <button className="link" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      ) : connection === 'unreachable' ? (
        <div className="banner red">
          <WifiOff size={13} /> Vactory is not running. Start it again with <code>npm start</code>; your sessions are kept by Claude Code.
        </div>
      ) : connection === 'reconnecting' ? (
        <div className="banner">
          <WifiOff size={13} /> Reconnecting to Vactory…
        </div>
      ) : null}
      {toastMsg ? (
        <div className={`toast ${toastMsg.tone === 'error' ? 'error' : ''}`} role="status">
          {toastMsg.text}
          {toastMsg.action ? (
            <button className="toast-action" onClick={() => (setState({ toast: null }), toastMsg.action!.run())}>
              {toastMsg.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
      <ObservationDialog />
      <NewTicketSheet />
    </div>
  );
}
