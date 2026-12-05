/**
 * Client state. Session state arrives as a snapshot plus events and is reduced
 * with the same reducer the server uses (shared/session.ts).
 */
import { useSyncExternalStore } from 'react';
import type { LinearLinks } from './linear';
import type { ServerMessage, SessionListItem } from '../../shared/api';
import { attentionOf, reduceSession, type Attention, type SessionState, type SessionStatus } from '../../shared/session';
import type { CategoryId, EffectiveConfig, Experiment, Inventory, Observation, SessionLink } from '../../shared/system';
import type { LinearConnection, TicketDetail, TicketList, TicketScope, TicketSessionLink, TicketSkill, TicketSummary } from '../../shared/tickets';
import type { Attachment } from '../../shared/attachments';
import { api, ApiError, onStaleToken, wsUrl } from './api';

export interface Project {
  id: string;
  name: string;
  path: string;
}
export type InspectorTab = 'context' | 'activity' | 'changes' | 'artifacts';
const PERSISTED_TABS = new Set(['context', 'activity', 'changes', 'artifacts']);
/** Work within the production system, understand it, or improve it. */
export type Workspace = 'work' | 'system' | 'improve';
/** What the System map has selected: a category, the engine (effective configuration), outcomes, or the improvement loop. */
export type SystemSelection = CategoryId | 'engine' | 'outcomes' | 'loop';
/** Work's lists. Tickets come first: they are the first phase of the work, before sessions. */
export type WorkList = 'tickets' | 'sessions';

/** Where this browser remembers which finished runs the person has seen. */
const SEEN_KEY = 'factory.seen';
/** Where this browser remembers what the sidebar showed. */
const SIDEBAR_KEY = 'factory.sidebar';

/** The sidebar lists this many recent sessions at first, and this many more per "Show more". */
export const SESSIONS_PAGE = 10;

export interface AppState {
  ready: boolean;
  stale: boolean;
  /** unreachable: the Vactory server itself is not answering (stopped or crashed). */
  connection: 'connecting' | 'open' | 'reconnecting' | 'unreachable';
  claudeVersion: string | null;
  claudeAuth: { loggedIn: boolean; method?: string } | null;
  projects: Project[];
  projectId: string | null;
  sessions: SessionListItem[];
  sessionsLoading: boolean;
  /** How many recent sessions the sidebar lists; "Show more" raises it. */
  sessionsLimit: number;
  /** Whether older sessions exist beyond the limit. */
  sessionsMore: boolean;
  activeSessionId: string | null;
  sessionStates: Record<string, SessionState>;
  sessionErrors: Record<string, string>;
  statuses: Record<string, { projectId: string; status: SessionStatus; attention: Attention; live: boolean; title?: string; turnEndedAt?: string; background?: number }>;
  /** For each session, the end of the last run the person has seen (kept in this browser). */
  seen: Record<string, string>;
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
  /** Vactory-only starting permission mode; null leaves it to Claude Code's settings. */
  defaultPermissionMode: string | null;
  /** The Linear preference: "auto" (found in your sessions), your own choice, or null (off). */
  linearPref: 'auto' | LinearLinks | null;
  /** What Vactory found in recent sessions (local files only). */
  linearDetected: LinearLinks | null;
  /** What issue keys link to right now. */
  linear: LinearLinks | null;
  workspace: Workspace;
  /** The sidebar shows the navigation (true), or the current workspace's own list (false). */
  sidebarNav: boolean;
  /** Which of Work's lists the sidebar shows. */
  workList: WorkList;
  system: {
    inventory: Omit<Inventory, 'roots'> | null;
    effective: EffectiveConfig | null;
    liveSession: string | null;
    loading: boolean;
    error: string | null;
    selection: SystemSelection | null;
    artifactId: string | null;
    /** Bumped when linked observations change, so artifact details reload. */
    version: number;
  };
  improve: {
    observations: Observation[];
    experiments: Experiment[];
    sessions: SessionLink[];
    loaded: boolean;
    /** Why the inbox could not be read; an unread inbox is never shown as empty. */
    error: string | null;
    selectedId: string | null;
    creating: boolean;
    filter: 'open' | 'all';
  };
  tickets: {
    /** null until Vactory has asked the server. */
    connection: LinearConnection | null;
    scope: TicketScope;
    query: string;
    list: TicketSummary[];
    more: boolean;
    loading: boolean;
    loaded: boolean;
    /** Why the list could not be read; an unread list is never shown as empty. */
    error: string | null;
    /** How many open tickets are assigned to the person, once that list has been read. */
    mine: number | null;
    /** The identifier of the ticket on screen. */
    selected: string | null;
    /** Sessions started from tickets in this project. */
    links: TicketSessionLink[];
    /** Skills the person can start in this project. */
    skills: TicketSkill[];
  };
  /** Skills offered to refine a ticket (a preference); null: suggested from their descriptions. */
  ticketSkills: string[] | null;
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
  sessionsLimit: SESSIONS_PAGE,
  sessionsMore: false,
  activeSessionId: null,
  sessionStates: {},
  sessionErrors: {},
  statuses: {},
  seen: loadSeen(),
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
  linearPref: 'auto',
  linearDetected: null,
  linear: null,
  workspace: 'work',
  ...loadSidebar(),
  system: { inventory: null, effective: null, liveSession: null, loading: false, error: null, selection: null, artifactId: null, version: 0 },
  improve: { observations: [], experiments: [], sessions: [], loaded: false, error: null, selectedId: null, creating: false, filter: 'open' },
  tickets: { connection: null, scope: 'mine', query: '', list: [], more: false, loading: false, loaded: false, error: null, mine: null, selected: null, links: [], skills: [] },
  ticketSkills: null,
};
const listeners = new Set<() => void>();

// ------------------------------------------------------------------ unread runs

function loadSeen(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}');
  } catch {
    return {};
  }
}
function loadSidebar(): Pick<AppState, 'sidebarNav' | 'workList'> {
  try {
    const v = JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? '{}');
    return { sidebarNav: v.nav === true, workList: v.work === 'tickets' ? 'tickets' : 'sessions' };
  } catch {
    return { sidebarNav: false, workList: 'sessions' };
  }
}

/** The session is on screen: Work shows sessions (not tickets), this one is open, and the page is visible. */
const viewing = (s: AppState, sessionId: string) => s.workspace === 'work' && s.workList !== 'tickets' && s.activeSessionId === sessionId && document.visibilityState === 'visible';

/** A run finished in this session since the person last had it open (in any project). */
export function isUnread(s: AppState, sessionId: string): boolean {
  const st = s.statuses[sessionId];
  // A turn that ended with work still running in the background is not done; Claude reports back later.
  return !!st?.turnEndedAt && !st.background && s.seen[sessionId] !== st.turnEndedAt && !viewing(s, sessionId);
}

/** A project's sessions with a run that finished since the person last had them open. */
export function unreadCount(s: AppState, projectId: string | null): number {
  return Object.keys(s.statuses).filter((id) => s.statuses[id].projectId === projectId && isUnread(s, id)).length;
}

/** Whether a session of the project needs the person now: a permission, a question or an abnormality. */
export function needsYou(s: AppState, projectId: string | null): boolean {
  if (Object.values(s.statuses).some((x) => x.projectId === projectId && x.attention)) return true;
  // Sessions Vactory does not hold carry what their recorded events say, as their sidebar rows show.
  return projectId === s.projectId && s.sessions.some((x) => !s.statuses[x.sessionId] && x.attention);
}

/** Marks the open session's latest run as seen, and shows the unread count in the browser tab: "(2) Vactory". */
function syncUnread() {
  const s = state;
  const id = s.activeSessionId;
  const ended = id ? s.statuses[id]?.turnEndedAt : undefined;
  if (id && ended && s.seen[id] !== ended && viewing(s, id)) {
    // Keep only sessions Vactory still holds, so the record stays small.
    const seen = Object.fromEntries(Object.entries({ ...s.seen, [id]: ended }).filter(([k]) => k in s.statuses));
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    return setState({ seen }); // runs this again, with nothing left to mark
  }
  const n = Object.keys(s.statuses).filter((k) => isUnread(s, k)).length;
  const title = n ? `(${n}) Vactory` : 'Vactory';
  if (document.title !== title) document.title = title;
}
listeners.add(syncUnread);
document.addEventListener('visibilitychange', syncUnread);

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
      // A status change is activity now: the row's "x min ago" should say so before the list is next fetched.
      const changed = before !== undefined && before !== m.status;
      setState((s) => ({
        statuses: { ...s.statuses, [m.sessionId]: { projectId: m.projectId, status: m.status, attention: m.attention, live: m.live, title: m.title, turnEndedAt: m.turnEndedAt, background: m.background } },
        ...(changed ? { sessions: s.sessions.map((x) => (x.sessionId === m.sessionId ? { ...x, lastModified: Date.now() } : x)) } : {}),
      }));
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
    // Probe the server: a 401 means Vactory restarted (our launch token is gone);
    // a network error means Vactory is not running at all.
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
  const hashProject = readHash().projectId;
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
    linearPref: prefs.linear === undefined ? 'auto' : prefs.linear,
    inspectorTab: prefs.inspectorTab ?? 'context',
    ticketSkills: prefs.ticketSkills ?? null,
  });
  connect();
  if (projectId && projectId === hashProject) applyHash();
  // Vactory itself rewrites the URL with replaceState, which never fires hashchange;
  // this only runs when the person edits the address or pastes a Vactory link into an open tab.
  window.addEventListener('hashchange', applyHash);
  void loadLinear();
  void loadLinearConnection();
  void loadTicketLinks();
  // Sessions also change outside Vactory (a terminal, another window): keep the list current while it is visible.
  setInterval(() => document.visibilityState === 'visible' && void refreshSessions(), 60_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void refreshSessions());
}

/**
 * #work/<project>/<session>, #work/<project>/tickets/<identifier>, #system/<project>/<selection>/<artifact>,
 * #improve/<project>/<observation>; the older #<project>/<session> still works.
 */
function readHash() {
  const parts = location.hash.slice(1).split('/').map(decodeURIComponent);
  const workspace: Workspace = parts[0] === 'system' || parts[0] === 'improve' || parts[0] === 'work' ? (parts.shift() as Workspace) : 'work';
  const [projectId, a, b] = parts;
  return { workspace, projectId: projectId || undefined, a: a || null, b: b || null };
}

/** Shows what the URL names, so a refresh or a pasted link lands in the same place. */
function applyHash() {
  const h = readHash();
  if (!h.projectId || !state.projects.some((p) => p.id === h.projectId)) return writeHash();
  if (h.projectId !== state.projectId) selectProject(h.projectId);
  if (h.workspace === 'work' && h.a === 'tickets') {
    setSidebar({ workList: 'tickets' });
    setTickets({ selected: h.b });
  } else if (h.workspace === 'work') {
    if (state.workList === 'tickets') setSidebar({ workList: 'sessions' });
    if (h.a !== state.activeSessionId) openSession(h.a);
  }
  if (h.workspace === 'system') setState((s) => ({ system: { ...s.system, selection: h.a as SystemSelection | null, artifactId: h.a ? h.b : null } }));
  if (h.workspace === 'improve') setState((s) => ({ improve: { ...s.improve, selectedId: h.a, creating: false } }));
  setWorkspace(h.workspace);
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

export function showMoreSessions() {
  setState((s) => ({ sessionsLimit: s.sessionsLimit + SESSIONS_PAGE }));
  return refreshSessions();
}

export async function refreshSessions() {
  const projectId = state.projectId;
  if (!projectId) return setState({ sessions: [] });
  setState({ sessionsLoading: true });
  try {
    const r = await api<{ sessions: SessionListItem[]; hasMore: boolean }>(`/projects/${projectId}/sessions?limit=${state.sessionsLimit}`);
    if (state.projectId === projectId) setState({ sessions: r.sessions, sessionsMore: r.hasMore, sessionsLoading: false });
  } catch (err) {
    setState({ sessionsLoading: false });
    toast((err as Error).message, 'error');
  }
}

export function selectProject(projectId: string) {
  if (state.activeSessionId) unsubscribe(state.activeSessionId);
  setState((s) => ({
    projectId,
    activeSessionId: null,
    sessions: [],
    sessionsLimit: SESSIONS_PAGE,
    sessionsMore: false,
    projectSkills: [],
    inspectorOpen: false,
    system: { ...s.system, inventory: null, effective: null, selection: null, artifactId: null, error: null },
    improve: { ...s.improve, observations: [], experiments: [], sessions: [], loaded: false, error: null, selectedId: null, creating: false },
    // Tickets come from Linear, not the project; only the sessions started from them and the skills are per project.
    tickets: { ...s.tickets, links: [], skills: [] },
  }));
  writeHash();
  void loadTicketLinks(); // a session's link to its ticket shows in Work, not only under Tickets
  if (state.workspace === 'system') void loadSystem();
  if (state.workspace === 'improve') void loadImprove();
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
  writeHash();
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

const effectiveLinear = (pref: AppState['linearPref'], detected: LinearLinks | null) => (pref === 'auto' ? detected : pref);

export async function loadLinear(refresh = false) {
  const r = await api<{ detected: LinearLinks | null }>(`/linear${refresh ? '?refresh=1' : ''}`).catch(() => ({ detected: null }));
  setState((s) => ({ linearDetected: r.detected, linear: effectiveLinear(s.linearPref, r.detected) }));
}

export async function setLinearPref(linear: AppState['linearPref']) {
  await api('/preferences', { method: 'PUT', body: { linear } });
  setState((s) => ({ linearPref: linear, linear: effectiveLinear(linear, s.linearDetected) }));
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
export function presentStatus(status: SessionStatus, attention: Attention, background = 0): { label: string; tone: 'red' | 'amber' | 'green' | 'gray' } {
  if (status === 'error') return { label: 'Error', tone: 'red' };
  if (attention === 'abnormality') return { label: 'Attention needed', tone: 'red' };
  if (status === 'waiting_permission') return { label: 'Permission needed', tone: 'amber' };
  if (status === 'waiting_input' || attention === 'decision') return { label: 'Decision needed', tone: 'amber' };
  if (status === 'running') return { label: 'Running', tone: 'green' };
  if (status === 'starting') return { label: 'Starting', tone: 'green' };
  if (background) return { label: 'In the background', tone: 'green' };
  if (status === 'interrupted') return { label: 'Interrupted', tone: 'gray' };
  if (status === 'completed') return { label: 'Completed', tone: 'gray' };
  return { label: 'Idle', tone: 'gray' };
}

// ------------------------------------------------------------------ workspaces

/** Keeps the URL in step with what is on screen, so a refresh or a copied link returns there. */
export function writeHash() {
  const s = state;
  if (!s.projectId) return history.replaceState(null, '', location.pathname);
  const seg = (v: string | null | undefined) => (v ? `/${encodeURIComponent(v)}` : '');
  const hash =
    s.workspace === 'system'
      ? `#system/${s.projectId}${seg(s.system.selection)}${s.system.selection ? seg(s.system.artifactId) : ''}`
      : s.workspace === 'improve'
        ? `#improve/${s.projectId}${seg(s.improve.selectedId)}`
        : s.workList === 'tickets'
          ? `#work/${s.projectId}/tickets${seg(s.tickets.selected)}`
          : `#work/${s.projectId}${seg(s.activeSessionId)}`;
  history.replaceState(null, '', hash);
}

function setSidebar(patch: Partial<Pick<AppState, 'sidebarNav' | 'workList'>>) {
  setState(patch);
  localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ nav: state.sidebarNav, work: state.workList }));
}

function setTickets(patch: Partial<AppState['tickets']>) {
  setState((s) => ({ tickets: { ...s.tickets, ...patch } }));
}

/** Back to the sidebar's navigation; what the main area shows stays as it is. */
export function showSidebarNav() {
  setSidebar({ sidebarNav: true });
}

/** Opens a list in the sidebar, in the workspace it belongs to. Skills are part of System: its Procedures. */
export function showSidebarList(list: WorkList | 'system' | 'skills' | 'improve') {
  if (list === 'skills') {
    setSidebar({ sidebarNav: false });
    selectSystem('procedures');
    setWorkspace('system');
  } else if (list === 'system' || list === 'improve') {
    setSidebar({ sidebarNav: false });
    setWorkspace(list);
  } else {
    setSidebar({ sidebarNav: false, workList: list });
    setWorkspace('work');
  }
}

/** Switching workspaces only changes what is shown; Claude Code sessions keep running. */
export function setWorkspace(workspace: Workspace) {
  setState({ workspace });
  writeHash();
  if (workspace === 'system' && !state.system.inventory) void loadSystem();
  if (workspace === 'improve') void loadImprove();
}

export async function loadSystem(refresh = false) {
  const projectId = state.projectId;
  if (!projectId) return;
  setState((s) => ({ system: { ...s.system, loading: true, error: null } }));
  try {
    const r = await api<{ inventory: AppState['system']['inventory']; effective: EffectiveConfig | null; liveSession: string | null }>(`/projects/${projectId}/system${refresh ? '?refresh=1' : ''}`);
    if (state.projectId !== projectId) return;
    setState((s) => ({ system: { ...s.system, inventory: r.inventory, effective: r.effective, liveSession: r.liveSession, loading: false, version: s.system.version + 1 } }));
  } catch (err) {
    setState((s) => ({ system: { ...s.system, loading: false, error: (err as Error).message } }));
  }
}

export function selectSystem(selection: SystemSelection | null, artifactId: string | null = null) {
  setState((s) => ({ system: { ...s.system, selection, artifactId } }));
  writeHash();
}

export async function readEffective(allowProbe: boolean): Promise<'done' | 'needs-probe'> {
  const projectId = state.projectId!;
  const r = await api<{ effective: EffectiveConfig | null; needsProbe?: boolean }>(`/projects/${projectId}/system/effective`, { method: 'POST', body: { allowProbe } });
  if (r.needsProbe) return 'needs-probe';
  setState((s) => ({ system: { ...s.system, effective: r.effective, version: s.system.version + 1 } }));
  return 'done';
}

export async function loadImprove() {
  const projectId = state.projectId;
  if (!projectId) return;
  try {
    const r = await api<{ observations: Observation[]; experiments: Experiment[]; sessions: SessionLink[] }>(`/projects/${projectId}/improve`);
    if (state.projectId !== projectId) return;
    setState((s) => ({ improve: { ...s.improve, observations: r.observations, experiments: r.experiments, sessions: r.sessions, loaded: true, error: null } }));
  } catch (err) {
    if (state.projectId === projectId) setState((s) => ({ improve: { ...s.improve, error: (err as Error).message } }));
  }
}

export function selectObservation(id: string | null, creating = false) {
  setState((s) => ({ improve: { ...s.improve, selectedId: id, creating } }));
  writeHash();
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [item, ...list];
}

export async function createObservation(input: Record<string, unknown>): Promise<Observation> {
  const o = await api<Observation>(`/projects/${state.projectId}/improve/observations`, { method: 'POST', body: input });
  setState((s) => ({ improve: { ...s.improve, observations: upsert(s.improve.observations, o) }, system: { ...s.system, version: s.system.version + 1 } }));
  return o;
}

export async function patchObservation(id: string, patch: Record<string, unknown>): Promise<Observation> {
  const o = await api<Observation>(`/projects/${state.projectId}/improve/observations/${id}`, { method: 'PATCH', body: patch });
  setState((s) => ({ improve: { ...s.improve, observations: upsert(s.improve.observations, o) }, system: { ...s.system, version: s.system.version + 1 } }));
  return o;
}

export async function createExperiment(input: Record<string, unknown>): Promise<Experiment> {
  const e = await api<Experiment>(`/projects/${state.projectId}/improve/experiments`, { method: 'POST', body: input });
  setState((s) => ({ improve: { ...s.improve, experiments: upsert(s.improve.experiments, e) }, system: { ...s.system, version: s.system.version + 1 } }));
  return e;
}

export async function patchExperiment(id: string, patch: Record<string, unknown>, git = false): Promise<Experiment> {
  const e = git
    ? await api<Experiment>(`/projects/${state.projectId}/improve/experiments/${id}/git`, { method: 'POST' })
    : await api<Experiment>(`/projects/${state.projectId}/improve/experiments/${id}`, { method: 'PATCH', body: patch });
  setState((s) => ({ improve: { ...s.improve, experiments: upsert(s.improve.experiments, e) }, system: { ...s.system, version: s.system.version + 1 } }));
  return e;
}

/** Opens a session in the Work workspace (it keeps running regardless of where you look). */
export async function goToSession(sessionId: string) {
  await refreshSessions();
  // If the sidebar shows a list, it is the one with this session in it.
  setSidebar({ workList: 'sessions' });
  setWorkspace('work');
  openSession(sessionId);
}

export function goToArtifact(artifactId: string, category?: SystemSelection) {
  const a = state.system.inventory?.artifacts.find((x) => x.id === artifactId);
  setState((s) => ({ system: { ...s.system, selection: (a?.category as SystemSelection) ?? category ?? s.system.selection, artifactId } }));
  setWorkspace('system');
}

export function goToObservation(id: string) {
  setState((s) => ({ improve: { ...s.improve, selectedId: id, creating: false } }));
  setWorkspace('improve');
}

/** Investigate/Improve with Claude: a new session in plan mode, opened in Work. */
export async function startArtifactSession(artifactId: string, intent: 'investigate' | 'improve') {
  const { sessionId } = await api<{ sessionId: string }>(`/projects/${state.projectId}/system/artifacts/${encodeURIComponent(artifactId)}/session`, { method: 'POST', body: { intent } });
  await goToSession(sessionId);
}

export async function investigateObservation(id: string) {
  const { sessionId } = await api<{ sessionId: string }>(`/projects/${state.projectId}/improve/observations/${id}/investigate`, { method: 'POST' });
  void loadImprove();
  await goToSession(sessionId);
}

// ------------------------------------------------------------------ tickets (phase 1 of the work)

export async function loadLinearConnection(refresh = false): Promise<LinearConnection> {
  const connection = await api<LinearConnection>(`/linear/connection${refresh ? '?refresh=1' : ''}`).catch((err: Error) => ({ status: 'unreachable' as const, error: err.message }));
  setTickets({ connection });
  return connection;
}

export async function connectLinear(apiKey: string) {
  const connection = await api<LinearConnection>('/linear/connection', { method: 'PUT', body: { apiKey } });
  setTickets({ connection, loaded: false, error: null });
  void loadTickets();
}

export async function disconnectLinear() {
  await api('/linear/connection', { method: 'DELETE' });
  setTickets({ connection: { status: 'disconnected' }, list: [], more: false, loaded: false, error: null, mine: null });
}

let ticketsRequest = 0;
/** The list for the current scope and search. Only the latest request's answer is shown. */
export async function loadTickets() {
  const n = ++ticketsRequest;
  const { scope, query } = state.tickets;
  setTickets({ loading: true });
  try {
    const r = await api<TicketList>(`/tickets?scope=${scope}&q=${encodeURIComponent(query.trim())}`);
    if (n !== ticketsRequest) return;
    setTickets({ list: r.tickets, more: r.more, loading: false, loaded: true, error: null, ...(scope === 'mine' && !query.trim() ? { mine: r.tickets.length } : {}) });
  } catch (err) {
    if (n !== ticketsRequest) return;
    setTickets({ loading: false, error: (err as Error).message });
    // A refused key or an unreachable Linear shows as the connection's state.
    void loadLinearConnection();
  }
}

export function setTicketFilter(patch: Partial<Pick<AppState['tickets'], 'scope' | 'query'>>) {
  setTickets(patch);
  void loadTickets();
}

export function selectTicket(identifier: string | null) {
  setTickets({ selected: identifier });
  writeHash();
}

/** Shows a ticket in Work's Tickets list, e.g. from a session started from it. */
export function openTicket(identifier: string) {
  setTickets({ selected: identifier });
  showSidebarList('tickets');
}

/** Keeps the list row in step with a ticket just read or changed. */
export function upsertTicket(t: TicketDetail | TicketSummary) {
  setState((s) => {
    const i = s.tickets.list.findIndex((x) => x.id === t.id);
    if (i < 0) return {};
    const list = [...s.tickets.list];
    list[i] = { ...list[i], ...pickSummary(t) };
    return { tickets: { ...s.tickets, list } };
  });
}

function pickSummary(t: TicketSummary): TicketSummary {
  const { id, identifier, title, url, state: st, priority, priorityLabel, assignee, team, project, labels, updatedAt } = t;
  return { id, identifier, title, url, state: st, priority, priorityLabel, assignee, team, project, labels, updatedAt };
}

export async function loadTicketLinks() {
  const projectId = state.projectId;
  if (!projectId) return;
  const links = await api<TicketSessionLink[]>(`/projects/${projectId}/tickets/sessions`).catch(() => null);
  if (links && state.projectId === projectId) setTickets({ links });
}

export async function loadTicketSkills() {
  const projectId = state.projectId;
  if (!projectId) return;
  const skills = await api<TicketSkill[]>(`/projects/${projectId}/tickets/skills`).catch(() => null);
  if (skills && state.projectId === projectId) setTickets({ skills });
}

export async function setTicketSkills(names: string[]) {
  await api('/preferences', { method: 'PUT', body: { ticketSkills: names } });
  setState({ ticketSkills: names });
}

async function started(link: TicketSessionLink) {
  setTickets({ links: [link, ...state.tickets.links] });
  await goToSession(link.sessionId);
}

/** Refine with a skill: a separate session, in plan mode, opened in Work. */
export async function refineTicket(identifier: string, skill: string) {
  await started(await api<TicketSessionLink>(`/projects/${state.projectId}/tickets/${encodeURIComponent(identifier)}/refine`, { method: 'POST', body: { skill } }));
}

/** The handoff into development: a session tied to the ticket, with the person's notes and files. */
export async function startTicketWork(identifier: string, input: { notes: string; skill?: string; mode?: string; attachments: Attachment[]; ticketImages: number }) {
  await started(await api<TicketSessionLink>(`/projects/${state.projectId}/tickets/${encodeURIComponent(identifier)}/work`, { method: 'POST', body: input }));
}
