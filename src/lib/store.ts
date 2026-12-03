/**
 * Client state. Session state arrives as a snapshot plus events and is reduced
 * with the same reducer the server uses (shared/session.ts).
 */
import { useSyncExternalStore } from 'react';
import type { ServerMessage, SessionListItem } from '../../shared/api';
import { attentionOf, reduceSession, type Attention, type SessionState, type SessionStatus } from '../../shared/session';
import { api, ApiError, onStaleToken, wsUrl } from './api';

export interface Project {
  id: string;
  name: string;
  path: string;
}
/** The four inspector tabs, plus two views opened from the sidebar's Workspace section. */
export type InspectorTab = 'context' | 'activity' | 'changes' | 'artifacts' | 'project' | 'observations';
const PERSISTED_TABS = new Set(['context', 'activity', 'changes', 'artifacts']);

export interface AppState {
  ready: boolean;
  stale: boolean;
  /** unreachable: the Factory server itself is not answering (stopped or crashed). */
  connection: 'connecting' | 'open' | 'reconnecting' | 'unreachable';
  claudeVersion: string | null;
  claudeAuth: { loggedIn: boolean; method?: string } | null;
  projects: Project[];
  projectId: string | null;
  sessions: SessionListItem[];
  sessionsLoading: boolean;
  activeSessionId: string | null;
  sessionStates: Record<string, SessionState>;
  sessionErrors: Record<string, string>;
  statuses: Record<string, { status: SessionStatus; attention: Attention; live: boolean; title?: string }>;
  inspectorOpen: boolean;
  inspectorWidth: number;
  inspectorTab: InspectorTab;
  toast: { text: string; tone: 'info' | 'error' } | null;
  /** Bumped when an observation is saved, so views listing them refresh. */
  observationsVersion: number;
  /** Tool call to reveal in the Activity view. */
  focusToolId: string | null;
  projectSkills: { name: string; description: string; kind: 'skill' | 'command' }[];
  addingProject: boolean;
  settingsOpen: boolean;
  /** Factory-only starting permission mode; null leaves it to Claude Code's settings. */
  defaultPermissionMode: string | null;
}

let state: AppState = {
  ready: false,
  stale: false,
  connection: 'connecting',
  claudeVersion: null,
  claudeAuth: null,
  projects: [],
  projectId: null,
  sessions: [],
  sessionsLoading: false,
  activeSessionId: null,
  sessionStates: {},
  sessionErrors: {},
  statuses: {},
  inspectorOpen: false,
  inspectorWidth: 354,
  inspectorTab: 'context',
  toast: null,
  observationsVersion: 0,
  focusToolId: null,
  projectSkills: [],
  addingProject: false,
  settingsOpen: false,
  defaultPermissionMode: null,
};
const listeners = new Set<() => void>();

export function getState() {
  return state;
}
export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  for (const l of listeners) l();
}
export function useStore<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => selector(state),
  );
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, tone: 'info' | 'error' = 'info') {
  setState({ toast: { text, tone } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), tone === 'error' ? 6000 : 2900);
}

// ------------------------------------------------------------------ connection

let ws: WebSocket | null = null;
let retry = 0;
const subscribed = new Map<string, string>(); // sessionId → projectId

function send(msg: object) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

/** Something started needing the person in the open session: bring the inspector forward. */
function revealIfNeeded(sessionId: string, prev: SessionState | undefined, next: SessionState) {
  if (sessionId !== state.activeSessionId) return;
  if (attentionOf(next) && (!prev || !attentionOf(prev))) setState({ inspectorOpen: true, inspectorTab: 'context' });
}

let listTimer: ReturnType<typeof setTimeout> | undefined;
function refreshSessionsSoon() {
  clearTimeout(listTimer);
  listTimer = setTimeout(() => void refreshSessions(), 800);
}

function onMessage(m: ServerMessage) {
  switch (m.type) {
    case 'snapshot': {
      const prev = state.sessionStates[m.sessionId];
      setState((s) => ({ sessionStates: { ...s.sessionStates, [m.sessionId]: m.state }, sessionErrors: omit(s.sessionErrors, m.sessionId) }));
      revealIfNeeded(m.sessionId, prev, m.state);
      return;
    }
    case 'event': {
      const prev = state.sessionStates[m.sessionId];
      if (!prev || m.seq <= prev.seq) return;
      const next = { ...reduceSession(prev, m.event), seq: m.seq };
      setState((s) => ({ sessionStates: { ...s.sessionStates, [m.sessionId]: next } }));
      revealIfNeeded(m.sessionId, prev, next);
      return;
    }
    case 'status': {
      const before = state.statuses[m.sessionId]?.status;
      setState((s) => ({ statuses: { ...s.statuses, [m.sessionId]: { status: m.status, attention: m.attention, live: m.live, title: m.title } } }));
      if (m.projectId !== state.projectId) return;
      // New sessions appear in the list; finished turns may have given the session a title.
      const finished = before !== m.status && (m.status === 'completed' || m.status === 'error' || m.status === 'interrupted');
      if (finished || !state.sessions.some((x) => x.sessionId === m.sessionId)) refreshSessionsSoon();
      return;
    }
    case 'error':
      if (m.sessionId) setState((s) => ({ sessionErrors: { ...s.sessionErrors, [m.sessionId!]: m.message } }));
      else toast(m.message, 'error');
      return;
  }
}

function omit<T extends object>(o: T, key: string): T {
  const { [key]: _drop, ...rest } = o as Record<string, unknown>;
  return rest as T;
}

function connect() {
  ws = new WebSocket(wsUrl());
  ws.onopen = () => {
    retry = 0;
    setState({ connection: 'open' });
    for (const [sessionId, projectId] of subscribed) send({ type: 'subscribe', projectId, sessionId });
    void refreshSessions();
    void refreshSkills();
  };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    if (state.stale) return;
    setState({ connection: 'reconnecting' });
    // Probe the server: a 401 means Factory restarted (our launch token is gone);
    // a network error means Factory is not running at all.
    api('/bootstrap').then(
      () => {},
      (err) => {
        if (!(err instanceof ApiError) && !state.stale) setState({ connection: 'unreachable' });
      },
    );
    setTimeout(() => !state.stale && connect(), Math.min(5000, 300 * 2 ** retry++));
  };
}

export function subscribe(projectId: string, sessionId: string) {
  subscribed.set(sessionId, projectId);
  send({ type: 'subscribe', projectId, sessionId });
}
export function unsubscribe(sessionId: string) {
  subscribed.delete(sessionId);
  send({ type: 'unsubscribe', sessionId });
}

// ------------------------------------------------------------------ actions

export async function boot() {
  onStaleToken(() => setState({ stale: true }));
  const b = await api<{ projects: Project[]; preferences: Record<string, any>; claudeVersion: string | null; claudeAuth: AppState['claudeAuth'] }>('/bootstrap');
  const prefs = b.preferences;
  // The URL hash (#<projectId>/<sessionId>) restores the open session after a refresh.
  const [hashProject, hashSession] = location.hash.slice(1).split('/');
  const known = (id?: string) => !!id && b.projects.some((p) => p.id === id);
  const projectId = known(hashProject) ? hashProject : known(prefs.lastProjectId) ? prefs.lastProjectId : (b.projects[0]?.id ?? null);
  setState({
    ready: true,
    claudeVersion: b.claudeVersion,
    claudeAuth: b.claudeAuth,
    projects: b.projects,
    projectId,
    addingProject: b.projects.length === 0,
    inspectorWidth: prefs.inspectorWidth ?? 354,
    defaultPermissionMode: prefs.defaultPermissionMode ?? null,
    inspectorTab: prefs.inspectorTab ?? 'context',
  });
  connect();
  if (projectId && projectId === hashProject && hashSession) openSession(hashSession);
}

export function savePreferences(patch: Record<string, unknown>) {
  void api('/preferences', { method: 'PUT', body: patch }).catch(() => {});
}

export async function refreshSkills() {
  const projectId = state.projectId;
  if (!projectId) return setState({ projectSkills: [] });
  const projectSkills = await api<AppState['projectSkills']>(`/projects/${projectId}/skills`).catch(() => []);
  if (state.projectId === projectId) setState({ projectSkills });
}

export async function refreshSessions() {
  const projectId = state.projectId;
  if (!projectId) return setState({ sessions: [] });
  setState({ sessionsLoading: true });
  try {
    const sessions = await api<SessionListItem[]>(`/projects/${projectId}/sessions`);
    if (state.projectId === projectId) setState({ sessions, sessionsLoading: false });
  } catch (err) {
    setState({ sessionsLoading: false });
    toast((err as Error).message, 'error');
  }
}

export function selectProject(projectId: string) {
  if (state.activeSessionId) unsubscribe(state.activeSessionId);
  setState({ projectId, activeSessionId: null, sessions: [], projectSkills: [], inspectorOpen: false });
  history.replaceState(null, '', location.pathname);
  savePreferences({ lastProjectId: projectId });
  void refreshSessions();
  void refreshSkills();
}

/**
 * Opening a session shows the inspector only if something there needs the
 * person (it opens itself later if that changes); otherwise it stays out of the way.
 */
export function openSession(sessionId: string | null) {
  const prev = state.activeSessionId;
  if (prev && prev !== sessionId) unsubscribe(prev);
  const known = sessionId ? state.sessionStates[sessionId] : undefined;
  const attention = sessionId ? (known ? attentionOf(known) : state.statuses[sessionId]?.attention) : null;
  setState({ activeSessionId: sessionId, inspectorOpen: !!attention, ...(attention ? { inspectorTab: 'context' } : {}) });
  if (sessionId && state.projectId) subscribe(state.projectId, sessionId);
  history.replaceState(null, '', sessionId && state.projectId ? `#${state.projectId}/${sessionId}` : location.pathname);
}

export async function newSession() {
  if (!state.projectId) return;
  const { sessionId } = await api<{ sessionId: string }>(`/projects/${state.projectId}/sessions`, { method: 'POST' });
  await refreshSessions();
  openSession(sessionId);
}

export async function addProject(path: string) {
  const project = await api<Project>('/projects', { method: 'POST', body: { path } });
  setState((s) => ({ projects: s.projects.some((p) => p.id === project.id) ? s.projects : [...s.projects, project].sort((a, b) => a.name.localeCompare(b.name)) }));
  selectProject(project.id);
  return project;
}

export async function removeProject(id: string) {
  await api(`/projects/${id}`, { method: 'DELETE' });
  setState((s) => ({ projects: s.projects.filter((p) => p.id !== id) }));
  const next = state.projects[0]?.id ?? null;
  if (state.projectId === id) {
    if (next) selectProject(next);
    else setState({ projectId: null, activeSessionId: null, sessions: [] });
  }
}

export async function setDefaultPermissionMode(mode: string | null) {
  await api('/preferences', { method: 'PUT', body: { defaultPermissionMode: mode } });
  setState({ defaultPermissionMode: mode });
}

export function setInspector(patch: Partial<Pick<AppState, 'inspectorOpen' | 'inspectorWidth' | 'inspectorTab'>>) {
  setState(patch);
  const persisted: Record<string, unknown> = {};
  if (patch.inspectorWidth !== undefined) persisted.inspectorWidth = patch.inspectorWidth;
  if (patch.inspectorTab && PERSISTED_TABS.has(patch.inspectorTab)) persisted.inspectorTab = patch.inspectorTab;
  if (Object.keys(persisted).length) savePreferences(persisted);
}

/** One vocabulary for session state, used by the sidebar, the session header and the inspector. */
export function presentStatus(status: SessionStatus, attention: Attention): { label: string; tone: 'red' | 'amber' | 'green' | 'gray' } {
  if (status === 'error') return { label: 'Error', tone: 'red' };
  if (attention === 'abnormality') return { label: 'Attention needed', tone: 'red' };
  if (status === 'waiting_permission') return { label: 'Permission needed', tone: 'amber' };
  if (status === 'waiting_input' || attention === 'decision') return { label: 'Decision needed', tone: 'amber' };
  if (status === 'running') return { label: 'Running', tone: 'green' };
  if (status === 'starting') return { label: 'Starting', tone: 'green' };
  if (status === 'interrupted') return { label: 'Interrupted', tone: 'gray' };
  if (status === 'completed') return { label: 'Completed', tone: 'gray' };
  return { label: 'Idle', tone: 'gray' };
}
