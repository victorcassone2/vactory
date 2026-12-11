/**
 * Client state. Session state arrives as a snapshot plus events and is reduced
 * with the same reducer the server uses (shared/session.ts).
 */
import { useSyncExternalStore } from 'react';
import type { LinearLinks } from './linear';
import type { CheckoutStatus, ServerMessage, SessionKind, SessionListItem, SessionOrigin } from '../../shared/api';
import { attentionOf, reduceSession, type Attention, type SessionState, type SessionStatus } from '../../shared/session';
import type { CategoryId, EffectiveConfig, Experiment, Inventory, Observation, SessionLink } from '../../shared/system';
import type { BoardResult } from '../../shared/board';
import type { KindFilter, Tier, TierBoard } from '../../shared/skills';
import type { NewTicketDraft } from '../../shared/newTicketDraft';
import type { CreatedTicket, LinearConnection, NewTicketOptions, TicketDetail, TicketList, TicketScope, TicketSessionLink, TicketSkill, TicketState, TicketSummary, TicketTeam } from '../../shared/tickets';
import type { Attachment } from '../../shared/attachments';
import { inReview, isNewComment, workSessionOf, type MergeMethod, type OpenPrList, type PrActivity, type PrRead, type ReviewSkill, type ReviewStatus, type WorkItem, type WorkItemListed } from '../../shared/work';
import { api, ApiError, onStaleToken, wsUrl } from './api';
import { loadMonitor } from './monitor';
import { EMPTY_MONITOR, type MonitorState } from './monitorState';

export interface Project {
  id: string;
  name: string;
  path: string;
}
export type InspectorTab = 'context' | 'activity' | 'changes' | 'artifacts';
const PERSISTED_TABS = new Set(['context', 'activity', 'changes', 'artifacts']);
/** Where things stand (the Overview), work within the production system, understand it, or improve it. */
export type Workspace = 'overview' | 'work' | 'system' | 'skills' | 'improve';
/** What the System map has selected: a category, the engine (effective configuration), outcomes, or the improvement loop. */
export type SystemSelection = CategoryId | 'engine' | 'outcomes' | 'loop';
/** Work's lists, in the order of the work: tickets, then sessions, then review before a pull request, then the pull request's review comments. */
export type WorkList = 'tickets' | 'sessions' | 'review' | 'prs' | 'monitor';

/** Which sessions Work › Sessions lists: all, or those started on one screen. A session started anywhere else is only in All. */
export type SessionFilter = 'all' | SessionOrigin;
export const SESSION_FILTERS: { id: SessionFilter; label: string; empty: string }[] = [
  { id: 'all', label: 'All', empty: 'No Claude Code sessions in this project yet.' },
  { id: 'tickets', label: 'Tickets', empty: 'No sessions started from a ticket in this project yet.' },
  { id: 'review', label: 'Review', empty: 'No sessions started in Review in this project yet.' },
  { id: 'prs', label: 'PRs', empty: 'No sessions started in PRs in this project yet.' },
  { id: 'monitor', label: 'Monitor', empty: 'No sessions started in Monitor in this project yet.' },
  { id: 'improve', label: 'Improve', empty: 'No sessions started in Improve in this project yet.' },
];

/** Where this browser remembers which finished runs the person has seen. */
const SEEN_KEY = 'factory.seen';
/** Where this browser remembers Work's list, the session filter, and the columns' widths and whether they are hidden. */
const SIDEBAR_KEY = 'factory.sidebar';

/** The sidebar lists this many recent sessions at first, and this many more per "Show more". */
export const SESSIONS_PAGE = 15;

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
  /** Recent sessions Vactory does not hold that need the person by their recorded events, on any tab. */
  sessionsWaiting: string[];
  /** Which sessions the list shows, by where they were started (remembered in this browser). */
  sessionFilter: SessionFilter;
  /** Each known session's kind, from Vactory's records (listed sessions, and every session Vactory holds). */
  kinds: Record<string, SessionKind>;
  activeSessionId: string | null;
  sessionStates: Record<string, SessionState>;
  sessionErrors: Record<string, string>;
  statuses: Record<string, { projectId: string; status: SessionStatus; attention: Attention; live: boolean; title?: string; turnEndedAt?: string; background?: number }>;
  /** For each session, the end of the last run the person has seen (kept in this browser). */
  seen: Record<string, string>;
  inspectorOpen: boolean;
  inspectorWidth: number;
  inspectorTab: InspectorTab;
  toast: { text: string; tone: 'info' | 'error'; action?: { label: string; run: () => void } } | null;
  /** Bumped when an observation is saved, so views listing them refresh. */
  observationsVersion: number;
  /** Tool call to reveal in the Activity view. */
  focusToolId: string | null;
  projectSkills: { name: string; description: string; kind: 'skill' | 'command' }[];
  addingProject: boolean;
  settingsOpen: boolean;
  /** Vactory-only starting permission mode; null leaves it to Claude Code's settings. */
  defaultPermissionMode: string | null;
  /** The model and effort every Claude Code process Vactory starts uses; null leaves each to Claude Code's settings. */
  claudeModel: string | null;
  claudeEffort: string | null;
  /** The Linear preference: "auto" (found in your sessions), your own choice, or null (off). */
  linearPref: 'auto' | LinearLinks | null;
  /** What Vactory found in recent sessions (local files only). */
  linearDetected: LinearLinks | null;
  /** What issue keys link to right now. */
  linear: LinearLinks | null;
  workspace: Workspace;
  /** The columns on the left, remembered in this browser. A width is null until the person drags the column's edge. */
  navHidden: boolean;
  navWidth: number | null;
  sessionsHidden: boolean;
  /** The list column: Sessions, Production system and Improve. */
  listWidth: number | null;
  /** Which of Work's lists is shown. */
  workList: WorkList;
  /** What the Overview reads for itself: every kind of session, and the tickets assigned to the person. */
  overview: {
    /** The project's most recent sessions of every kind; null until read. */
    sessions: SessionListItem[] | null;
    /** Open tickets assigned to the person; null until read (or while Linear is not connected). */
    tickets: TicketSummary[] | null;
    /** Linear had more than the list holds. */
    ticketsMore: boolean;
    ticketsError: string | null;
    /** When the Overview last read everything. */
    readAt: number | null;
  };
  /** The Skills screen: three tiers (docs/plans/skill-tiers.md). */
  skills: {
    board: TierBoard | null;
    loading: boolean;
    error: string | null;
    filter: KindFilter;
    /** The item whose page is open, by its board id. */
    selected: string | null;
    /** The Add sheet, open on this tier. */
    adding: Tier | null;
  };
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
    /** The key of the team whose tickets are listed; '' for every team. */
    team: string;
    query: string;
    /** The teams to choose from; null until read. */
    teams: TicketTeam[] | null;
    list: TicketSummary[];
    more: boolean;
    moreToDo: boolean;
    /** Each team's statuses in the order of its board, by the team's key, once read. */
    states: Record<string, TicketState[]>;
    /** Tickets of work on screen as Linear last returned them, by id: their status is read, never kept. */
    read: Record<string, TicketDetail>;
    loading: boolean;
    loaded: boolean;
    /** Why the list could not be read; an unread list is never shown as empty. */
    error: string | null;
    /** How many open tickets are assigned to the person, once that list has been read. */
    mine: number | null;
    /** The identifier of the ticket on screen; null: the list. */
    selected: string | null;
    /** The Drafts screen is shown instead. */
    drafts: boolean;
    /** Sessions started from tickets in this project. */
    links: TicketSessionLink[];
    /** Skills the person can start in this project. */
    skills: TicketSkill[];
    /** Tickets created from something in this project, newest first. */
    created: CreatedTicket[];
  };
  /** New ticket (src/lib/newTicket.ts): the drafts by what they are about, and the one the form shows. */
  newTicket: {
    open: string | null;
    drafts: Record<string, NewTicketDraft>;
    /** By the draft's id. */
    generating: Record<string, boolean>;
    /** Teams and whether Generate can be used; null until read. */
    options: NewTicketOptions | null;
    /** Why a ticket cannot be created now. */
    error: string | null;
  };
  /** Skills offered to refine a ticket (a preference); null: suggested from their descriptions. */
  ticketSkills: string[] | null;
  /** Whether new sessions in this project can work in a worktree (null: not known yet). */
  worktrees: NonNullable<CheckoutStatus['worktrees']> | null;
  /** Skills offered as checks in Review, and to reflect on finished work (preferences); null: suggested. */
  reviewSkills: string[] | null;
  improveSkills: string[] | null;
  /** Skills and commands that can run in Review, in this project. */
  reviewSkillList: ReviewSkill[];
  /** Review's list: each item's checkout counts and how its checks came out (GET review/status), by item. */
  reviewStatus: Record<string, ReviewStatus>;
  /** Work items: each piece of work in progress, from its sessions to its pull request. */
  work: {
    items: WorkItemListed[];
    loaded: boolean;
    error: string | null;
    /** The item Review (or PRs) shows; null: its list. */
    selected: string | null;
    /** Whether PRs shows its latest merged pull requests; hidden again each time a list is chosen in the navigation. */
    showMerged: boolean;
    /** The page of all merged pull requests on screen, from 1; null: not that page. */
    mergedPage: number | null;
    /** The pull request PRs shows by number (one that is not in Mine: anyone's in the repository); null: none. */
    openNumber: number | null;
  };
  /** PRs below Mine: the repository's open pull requests, and each one opened, as GitHub returned them (never stored). */
  openPrs: {
    list: OpenPrList | null;
    /** Which of them GitHub asks the person to review (null: gh could not say), and which they are reviewing here (R-D9). */
    groups: { requested: number[] | null; reviewing: number[] } | null;
    error: string | null;
    activity: Record<number, PrRead>;
    errors: Record<number, string>;
  };
  /** Monitor: what staging and production report (docs/plans/monitor.md; src/lib/monitor.ts). */
  monitor: MonitorState;
  /** PRs: each pull request's comments as GitHub returned them at the last read (by work item; never stored). */
  prs: {
    activity: Record<string, PrActivity>;
    /** Why a pull request could not be read; an unread pull request is never shown as having no comments. */
    errors: Record<string, string>;
    /** Authors whose comments are hidden, per project (the prHiddenAuthors preference). */
    hidden: Record<string, string[]>;
  };
}

/** In the URL in place of a ticket, and of a piece of work in PRs (no identifier or id looks like them). */
const DRAFTS_SEGMENT = 'drafts';
const MERGED_SEGMENT = 'merged';
const OPEN_SEGMENT = 'open';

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
  sessionsWaiting: [],
  kinds: {},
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
  claudeModel: null,
  claudeEffort: null,
  linearPref: 'auto',
  linearDetected: null,
  linear: null,
  // A page without a hash opens on the Overview.
  workspace: 'overview',
  ...loadSidebar(),
  overview: { sessions: null, tickets: null, ticketsMore: false, ticketsError: null, readAt: null },
  skills: { board: null, loading: false, error: null, filter: 'all', selected: null, adding: null },
  system: { inventory: null, effective: null, liveSession: null, loading: false, error: null, selection: null, artifactId: null, version: 0 },
  improve: { observations: [], experiments: [], sessions: [], loaded: false, error: null, selectedId: null, creating: false, filter: 'open' },
  tickets: { connection: null, scope: 'mine', team: '', query: '', teams: null, list: [], more: false, moreToDo: false, states: {}, read: {}, loading: false, loaded: false, error: null, mine: null, selected: null, drafts: false, links: [], skills: [], created: [] },
  newTicket: { open: null, drafts: {}, generating: {}, options: null, error: null },
  ticketSkills: null,
  worktrees: null,
  work: { items: [], loaded: false, error: null, selected: null, showMerged: false, mergedPage: null, openNumber: null },
  openPrs: { list: null, groups: null, error: null, activity: {}, errors: {} },
  prs: { activity: {}, errors: {}, hidden: {} },
  monitor: EMPTY_MONITOR(),
  reviewSkills: null,
  improveSkills: null,
  reviewSkillList: [],
  reviewStatus: {},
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
type SidebarState = Pick<AppState, 'navHidden' | 'navWidth' | 'sessionsHidden' | 'listWidth' | 'workList' | 'sessionFilter'>;
function loadSidebar(): SidebarState {
  const width = (v: unknown) => (typeof v === 'number' && v > 0 ? v : null);
  try {
    const v = JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? '{}');
    return {
      navHidden: v.navHidden === true,
      navWidth: width(v.navWidth),
      sessionsHidden: v.sessionsHidden === true,
      listWidth: width(v.listWidth),
      workList: v.work === 'tickets' || v.work === 'review' || v.work === 'prs' || v.work === 'monitor' ? v.work : 'sessions',
      sessionFilter: SESSION_FILTERS.some((f) => f.id === v.filter) ? (v.filter as SessionFilter) : 'all',
    };
  } catch {
    return { navHidden: false, navWidth: null, sessionsHidden: false, listWidth: null, workList: 'sessions', sessionFilter: 'all' };
  }
}

/** The session is on screen: Work shows sessions (not tickets or review), this one is open, and the page is visible. */
const viewing = (s: AppState, sessionId: string) => s.workspace === 'work' && s.workList === 'sessions' && s.activeSessionId === sessionId && document.visibilityState === 'visible';

/**
 * A run finished in this Work or Other session since the person last had it open (in any project).
 * Checks, refining and improvement sessions are seen where they belong (Review, the ticket, Improve),
 * so they are not counted here (K-D3). A session whose kind is not known yet counts as Other.
 */
export function isUnread(s: AppState, sessionId: string): boolean {
  const st = s.statuses[sessionId];
  const kind = s.kinds[sessionId] ?? 'other';
  if (kind !== 'work' && kind !== 'other') return false;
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
  // Sessions Vactory does not hold: what their recorded events say, whatever tab the list shows.
  return projectId === s.projectId && s.sessionsWaiting.some((id) => !s.statuses[id]);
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
/** `action`: something to do about it, offered for longer. */
export function toast(text: string, tone: 'info' | 'error' = 'info', action?: { label: string; run: () => void }) {
  setState({ toast: { text, tone, ...(action ? { action } : {}) } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), action ? 8000 : tone === 'error' ? 6000 : 2900);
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
  listTimer = setTimeout(() => {
    void refreshSessions();
    // A run ending may have created a worktree (its work item is now under way) or changed a session's title.
    if (state.workspace === 'overview') void Promise.all([loadOverviewSessions(), loadWork()]);
  }, 800);
}

let draftsChanged: (() => void) | null = null;
/** Called when the drafts of new tickets may have changed: one was, or this page was not connected. */
export function onDrafts(fn: () => void) {
  draftsChanged = fn;
}

/** What the server says over the WebSocket. Exported for tests. */
export function onMessage(m: ServerMessage) {
  switch (m.type) {
    case 'drafts':
      return draftsChanged?.();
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
      // A run ended in a session Vactory may have recorded since it was first seen (a check, a refine…).
      const kind = state.kinds[m.sessionId];
      if (m.turnEndedAt && m.turnEndedAt !== state.statuses[m.sessionId]?.turnEndedAt && (kind === undefined || kind === 'other')) void loadKinds();
      // A status change is activity now: the row says so before the list's next read. It keeps its place: the list is in the order the person opened sessions.
      const changed = before !== undefined && before !== m.status;
      setState((s) => ({
        statuses: { ...s.statuses, [m.sessionId]: { projectId: m.projectId, status: m.status, attention: m.attention, live: m.live, title: m.title, turnEndedAt: m.turnEndedAt, background: m.background } },
        ...(changed ? { sessions: activeNow(s.sessions, m.sessionId) } : {}),
      }));
      if (m.projectId !== state.projectId) return;
      // New sessions appear in the list; finished turns may have given the session a title.
      const finished = before !== m.status && (m.status === 'completed' || m.status === 'error' || m.status === 'interrupted');
      const unlisted = !state.sessions.some((x) => x.sessionId === m.sessionId) || (state.workspace === 'overview' && !state.overview.sessions?.some((x) => x.sessionId === m.sessionId));
      if (finished || unlisted) refreshSessionsSoon();
      return;
    }
    case 'error':
      if (m.sessionId) setState((s) => ({ sessionErrors: { ...s.sessionErrors, [m.sessionId!]: m.message } }));
      else toast(m.message, 'error');
      return;
  }
}

/** The list with this session active now: its time is now, in the same place. A session not in the list is left to the next read. */
export function activeNow(list: SessionListItem[], sessionId: string, at = Date.now()): SessionListItem[] {
  return list.some((x) => x.sessionId === sessionId) ? list.map((x) => (x.sessionId === sessionId ? { ...x, lastModified: at } : x)) : list;
}

/** The list with this session just opened: first, where the server's order (most recently opened first) puts it. */
export function openedNow(list: SessionListItem[], sessionId: string): SessionListItem[] {
  const row = list.find((x) => x.sessionId === sessionId);
  return row && row !== list[0] ? [row, ...list.filter((x) => x !== row)] : list;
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
    void loadKinds();
    void refreshSkills();
    void loadWorktreeSupport();
    void loadWork();
    draftsChanged?.();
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
    claudeModel: prefs.model ?? null,
    claudeEffort: prefs.effort ?? null,
    linearPref: prefs.linear === undefined ? 'auto' : prefs.linear,
    inspectorTab: prefs.inspectorTab ?? 'context',
    ticketSkills: prefs.ticketSkills ?? null,
    reviewSkills: prefs.reviewSkills ?? null,
    improveSkills: prefs.improveSkills ?? null,
    prs: { activity: {}, errors: {}, hidden: prefs.prHiddenAuthors ?? {} },
  });
  connect();
  if (projectId) applyHash();
  // Back and Forward, a link in the page (a row of a list), and an address the person edits or pastes into an open
  // tab. Not what Vactory writes itself: pushState and replaceState never fire hashchange.
  window.addEventListener('hashchange', applyHash);
  void loadLinear();
  void loadLinearConnection();
  void loadTicketLinks();
  void loadMonitor();
  // Sessions also change outside Vactory (a terminal, another window): keep the list current while it is visible.
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    void refreshSessions();
    if (state.workspace === 'overview') void loadOverview(false);
  }, 60_000);
  // New review comments show up without a click: every open pull request, every 5 minutes, while visible (M-D3).
  setInterval(() => document.visibilityState === 'visible' && pollPrs(), PR_POLL);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void refreshSessions());
}

/**
 * #overview/<project>, #work/<project>/<session>, #work/<project>/tickets/<identifier>, #work/<project>/review/<item>,
 * #work/<project>/prs/<item> (PRs, Mine), #work/<project>/prs/open/<number> (PRs, anyone's; without a number, the list), #system/<project>/<selection>/<artifact>, #improve/<project>/<observation>;
 * the older #<project>/<session> still works.
 */
function readHash() {
  const parts = location.hash.slice(1).split('/').map(decodeURIComponent);
  const workspace: Workspace = ['overview', 'work', 'system', 'skills', 'improve'].includes(parts[0]) ? (parts.shift() as Workspace) : 'work';
  const [projectId, a, b, c] = parts;
  return { workspace, projectId: projectId || undefined, a: a || null, b: b || null, c: c || null };
}

/** Shows what the URL names, so Back, a refresh or a pasted link lands in the same place. */
function applyHash() {
  sameStep(); // the browser has made the step already
  const h = readHash();
  if (!h.projectId || !state.projects.some((p) => p.id === h.projectId)) return writeHash();
  if (h.projectId !== state.projectId) selectProject(h.projectId);
  if (h.workspace === 'work' && h.a === 'tickets') {
    setSidebar({ workList: 'tickets' });
    setTickets(h.b === DRAFTS_SEGMENT ? { selected: null, drafts: true } : { selected: h.b, drafts: false });
  } else if (h.workspace === 'work' && (h.a === 'review' || h.a === 'prs')) {
    setSidebar({ workList: h.a });
    const merged = h.a === 'prs' && h.b === MERGED_SEGMENT;
    const open = h.a === 'prs' && h.b === OPEN_SEGMENT;
    const number = Number(h.c);
    setWork({
      selected: merged || open ? null : h.b,
      mergedPage: merged ? Math.max(1, Math.floor(Number(h.c)) || 1) : null,
      openNumber: open && Number.isSafeInteger(number) && number > 0 ? number : null,
    });
  } else if (h.workspace === 'work' && h.a === 'monitor') {
    setSidebar({ workList: 'monitor' });
    const issue = h.b === 'sentry' && h.c ? h.c : null;
    setState((s) => ({ monitor: { ...s.monitor, selected: issue, tab: issue ? s.monitor.tab : h.b === 'performance' || h.b === 'health' ? h.b : 'errors' } }));
  } else if (h.workspace === 'work') {
    // The named session first, so the one open until now is never on screen (and seen) in between. Opened
    // by its address (a new tab, Back, a pasted link), it is listed as when opened from elsewhere.
    if (h.a !== state.activeSessionId) void (h.a ? openListed(h.a) : openSession(null));
    if (state.workList !== 'sessions') setSidebar({ workList: 'sessions' });
  }
  if (h.workspace === 'system') setState((s) => ({ system: { ...s.system, selection: h.a as SystemSelection | null, artifactId: h.a ? h.b : null } }));
  if (h.workspace === 'improve') setState((s) => ({ improve: { ...s.improve, selectedId: h.a, creating: false } }));
  if (h.workspace === 'skills') setState((s) => ({ skills: { ...s.skills, selected: h.a, adding: null } }));
  setWorkspace(h.workspace);
}

export function savePreferences(patch: Record<string, unknown>) {
  void api('/preferences', { method: 'PUT', body: patch }).catch(() => {});
}

/** Whether this project can have worktrees (a git repository with a commit), and the branch they start from. */
export async function loadWorktreeSupport() {
  const projectId = state.projectId;
  if (!projectId) return setState({ worktrees: null });
  const g = await api<CheckoutStatus>(`/projects/${projectId}/git`).catch(() => null);
  if (state.projectId === projectId) setState({ worktrees: g?.worktrees ?? null });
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

/** Lists the sessions of the chosen tab, and learns which sessions need the person, whatever the tab. */
export async function refreshSessions() {
  const { projectId, sessionFilter } = state;
  if (!projectId) return setState({ sessions: [], sessionsWaiting: [] });
  setState({ sessionsLoading: true });
  try {
    const query = `limit=${state.sessionsLimit}&order=viewed${sessionFilter === 'all' ? '' : `&startedIn=${sessionFilter}`}`;
    const r = await api<{ sessions: SessionListItem[]; hasMore: boolean; waiting: string[] }>(`/projects/${projectId}/sessions?${query}`);
    // An answer for another project or another filter is no longer what the list shows.
    if (state.projectId !== projectId || state.sessionFilter !== sessionFilter) return;
    setState((s) => ({ sessions: r.sessions, sessionsMore: r.hasMore, sessionsWaiting: r.waiting, sessionsLoading: false, kinds: { ...s.kinds, ...Object.fromEntries(r.sessions.map((x) => [x.sessionId, x.kind])) } }));
  } catch (err) {
    setState({ sessionsLoading: false });
    toast((err as Error).message, 'error');
  }
}

/** Shows the sessions of another tab, from the first page. */
export function setSessionFilter(sessionFilter: SessionFilter) {
  setSidebar({ sessionFilter });
  setState({ sessionsLimit: SESSIONS_PAGE, sessions: [] });
  return refreshSessions();
}

/** The kind of every session Vactory holds (every project), for the unread counts. One request at a time; a later call runs once more. */
let kindsLoading: Promise<void> | null = null;
let kindsAgain = false;
export function loadKinds(): Promise<void> {
  if (kindsLoading) {
    kindsAgain = true;
    return kindsLoading;
  }
  kindsLoading = api<Record<string, SessionKind>>('/session-kinds')
    .then((k) => setState((s) => ({ kinds: { ...s.kinds, ...k } })))
    .catch(() => {}) // the counts keep treating unknown sessions as Other
    .finally(() => {
      kindsLoading = null;
      if (kindsAgain) {
        kindsAgain = false;
        void loadKinds();
      }
    });
  return kindsLoading;
}

export function selectProject(projectId: string) {
  if (state.activeSessionId) unsubscribe(state.activeSessionId);
  setState((s) => ({
    projectId,
    activeSessionId: null,
    sessions: [],
    sessionsWaiting: [],
    sessionsLimit: SESSIONS_PAGE,
    sessionsMore: false,
    projectSkills: [],
    worktrees: null,
    inspectorOpen: false,
    system: { ...s.system, inventory: null, effective: null, selection: null, artifactId: null, error: null },
    skills: { ...s.skills, board: null, error: null, selected: null, adding: null },
    improve: { ...s.improve, observations: [], experiments: [], sessions: [], loaded: false, error: null, selectedId: null, creating: false },
    // Tickets come from Linear, not the project; only the sessions started from them and the skills are per project.
    tickets: { ...s.tickets, links: [], skills: [], created: [] },
    work: { items: [], loaded: false, error: null, selected: null, showMerged: false, mergedPage: null, openNumber: null },
    reviewStatus: {},
    openPrs: { list: null, groups: null, error: null, activity: {}, errors: {} },
    prs: { ...s.prs, activity: {}, errors: {} },
    monitor: { ...EMPTY_MONITOR(), tab: s.monitor.tab, filters: s.monitor.filters },
    overview: { sessions: null, tickets: null, ticketsMore: false, ticketsError: null, readAt: null },
  }));
  writeHash();
  void loadTicketLinks(); // a session's link to its ticket shows in Work, not only under Tickets
  void loadMonitor(); // whether Monitor is set up, and its dot in the navigation
  if (state.workspace === 'system') void loadSystem();
  if (state.workspace === 'improve') void loadImprove();
  void loadSkills(); // the navigation's dot says when an item is neither committed nor ignored
  savePreferences({ lastProjectId: projectId });
  void refreshSessions();
  void refreshSkills();
  void loadWorktreeSupport();
  void loadWork();
}

/**
 * Opening a session shows the inspector only if something there needs the
 * person (it opens itself later if that changes); otherwise it stays out of the way.
 */
export async function openSession(sessionId: string | null) {
  const prev = state.activeSessionId;
  if (prev && prev !== sessionId) unsubscribe(prev);
  const known = sessionId ? state.sessionStates[sessionId] : undefined;
  const attention = sessionId ? (known ? attentionOf(known) : state.statuses[sessionId]?.attention) : null;
  setState((s) => ({ activeSessionId: sessionId, inspectorOpen: !!attention, ...(attention ? { inspectorTab: 'context' } : {}), sessions: sessionId ? openedNow(s.sessions, sessionId) : s.sessions }));
  if (sessionId && state.projectId) subscribe(state.projectId, sessionId);
  writeHash();
  if (!sessionId || !state.projectId) return;
  // The list is in the order the person opened sessions; the server then lists this one first.
  await api(`/projects/${state.projectId}/sessions/${sessionId}/viewed`, { method: 'POST' }).catch(() => {});
  // One the list does not show yet may be of this tab: just started, or older than its page.
  if (!state.sessions.some((x) => x.sessionId === sessionId)) await refreshSessions();
}

/** Opens a session from outside the list, which then has it: the list goes to All when its tab is for sessions started elsewhere. */
async function openListed(sessionId: string) {
  const { sessionFilter } = state;
  await openSession(sessionId);
  // Unless the person has chosen another tab or session meanwhile.
  if (sessionFilter === 'all' || state.sessionFilter !== sessionFilter || state.activeSessionId !== sessionId) return;
  if (!state.sessions.some((x) => x.sessionId === sessionId)) await setSessionFilter('all');
}

/**
 * A new session. By default it works in a worktree of its own, which Claude Code creates with the
 * first message; "main" works in the project's own folder.
 */
export async function newSession(checkout: 'worktree' | 'main' = state.worktrees?.available ? 'worktree' : 'main') {
  if (!state.projectId) return;
  const { sessionId } = await api<{ sessionId: string }>(`/projects/${state.projectId}/sessions`, { method: 'POST', body: { checkout } });
  if (checkout === 'worktree') void loadWork();
  await refreshSessions();
  await openListed(sessionId);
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
    else setState({ projectId: null, activeSessionId: null, sessions: [], sessionsWaiting: [] });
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

/** The model or effort for every Claude Code process Vactory starts from now on; null: Claude Code's own setting. */
export async function setClaudeChoice(key: 'model' | 'effort', value: string | null) {
  await api('/preferences', { method: 'PUT', body: { [key]: value } });
  setState(key === 'model' ? { claudeModel: value } : { claudeEffort: value });
}

export function setInspector(patch: Partial<Pick<AppState, 'inspectorOpen' | 'inspectorWidth' | 'inspectorTab'>>) {
  setState(patch);
  const persisted: Record<string, unknown> = {};
  if (patch.inspectorWidth !== undefined) persisted.inspectorWidth = patch.inspectorWidth;
  if (patch.inspectorTab && PERSISTED_TABS.has(patch.inspectorTab)) persisted.inspectorTab = patch.inspectorTab;
  if (Object.keys(persisted).length) savePreferences(persisted);
}

/** One vocabulary for session state, used by the sidebar, the session header and the inspector. At work: Claude Code's spinner; completed: green. */
export function presentStatus(status: SessionStatus, attention: Attention, background = 0): { label: string; tone: 'red' | 'amber' | 'working' | 'green' | 'gray' } {
  if (status === 'error') return { label: 'Error', tone: 'red' };
  if (attention === 'abnormality') return { label: 'Attention needed', tone: 'red' };
  if (status === 'waiting_permission') return { label: 'Permission needed', tone: 'amber' };
  if (status === 'waiting_input' || attention === 'decision') return { label: 'Decision needed', tone: 'amber' };
  if (status === 'running') return { label: 'Running', tone: 'working' };
  if (status === 'starting') return { label: 'Starting', tone: 'working' };
  if (background) return { label: 'In the background', tone: 'working' };
  if (status === 'interrupted') return { label: 'Interrupted', tone: 'gray' };
  if (status === 'completed') return { label: 'Completed', tone: 'green' };
  return { label: 'Idle', tone: 'gray' };
}

// ------------------------------------------------------------------ workspaces

const seg = (v: string | null | undefined) => (v ? `/${encodeURIComponent(v)}` : '');

/** The address of one of Work's index pages, or of one thing listed there: a link to it can also be opened in a new tab. */
export const workHref = (s: AppState, list: Exclude<WorkList, 'sessions'>, id?: string | null) => `#work/${s.projectId}/${list}${seg(id)}`;

/** A session's address, as writeHash writes it. */
export const sessionHref = (s: AppState, sessionId: string) => `#work/${s.projectId}${seg(sessionId)}`;

/** A check's session opens in a new tab, so the Review or PRs page it was opened from stays as it is. */
export function openSessionTab(sessionId: string) {
  window.open(sessionHref(state, sessionId), '_blank', 'noopener');
}

/** The address of a pull request in PRs that is not Mine's, by number; without one, PRs itself. */
export const openPrsHref = (s: AppState, number?: number | null) => `${workHref(s, 'prs', OPEN_SEGMENT)}${number ? `/${number}` : ''}`;

/** The address of Monitor's tab, or of one issue (named with its source, so another source's ids never collide). */
export const monitorHref = (s: AppState, issue?: string | null, tab: 'errors' | 'performance' | 'health' = 'errors') =>
  issue ? `${workHref(s, 'monitor', 'sentry')}/${encodeURIComponent(issue)}` : tab === 'errors' ? workHref(s, 'monitor') : workHref(s, 'monitor', tab);

/** The address of a page of all the merged pull requests. */
export const mergedHref = (s: AppState, page = 1) => `${workHref(s, 'prs', MERGED_SEGMENT)}${page > 1 ? `/${page}` : ''}`;

/** What is written to the URL until the current event is handled belongs to a step already made. */
let stepped = false;
function sameStep() {
  stepped = true;
  queueMicrotask(() => (stepped = false));
}

/**
 * Keeps the URL in step with what is on screen, so a refresh or a copied link returns there. Going
 * somewhere is a step that the browser's Back returns from: one step, however many of these a click makes.
 */
export function writeHash() {
  const s = state;
  if (!s.projectId) return history.replaceState(null, '', location.pathname);
  const hash =
    s.workspace === 'overview'
      ? `#overview/${s.projectId}`
      : s.workspace === 'system'
      ? `#system/${s.projectId}${seg(s.system.selection)}${s.system.selection ? seg(s.system.artifactId) : ''}`
      : s.workspace === 'skills'
      ? `#skills/${s.projectId}${seg(s.skills.selected)}`
      : s.workspace === 'improve'
        ? `#improve/${s.projectId}${seg(s.improve.selectedId)}`
        : s.workList === 'sessions'
          ? `#work/${s.projectId}${seg(s.activeSessionId)}`
          : s.workList === 'monitor'
            ? monitorHref(s, s.monitor.selected, s.monitor.tab)
          : s.workList === 'prs' && s.work.mergedPage
            ? mergedHref(s, s.work.mergedPage)
            : s.workList === 'prs' && s.work.openNumber
              ? openPrsHref(s, s.work.openNumber)
              : workHref(s, s.workList, s.workList !== 'tickets' ? s.work.selected : s.tickets.drafts ? DRAFTS_SEGMENT : s.tickets.selected);
  if (hash === location.hash) return;
  if (stepped) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
  sameStep();
}

export function setSidebar(patch: Partial<SidebarState>) {
  setState(patch);
  const { navHidden, navWidth, sessionsHidden, listWidth, workList: work, sessionFilter: filter } = state;
  localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ navHidden, navWidth, sessionsHidden, listWidth, work, filter }));
}

function setTickets(patch: Partial<AppState['tickets']>) {
  setState((s) => ({ tickets: { ...s.tickets, ...patch } }));
}

function setWork(patch: Partial<AppState['work']>) {
  setState((s) => ({ work: { ...s.work, ...patch } }));
}

/** Hides or shows the navigation column (the macOS sidebar button). */
export function toggleNav() {
  setSidebar({ navHidden: !state.navHidden });
}

/**
 * Opens a list, in the workspace it belongs to. Tickets, Review, PRs and Skills open on their index
 * page, not on what was last open there: Back returns to that.
 */
export function showList(list: WorkList | 'system' | 'skills' | 'improve') {
  if (list === 'skills') {
    setState((s) => ({ skills: { ...s.skills, selected: null, adding: null } }));
    setWorkspace('skills');
  } else if (list === 'system' || list === 'improve') {
    setWorkspace(list);
  } else {
    setTickets({ selected: null, drafts: false });
    setWork({ selected: null, showMerged: false, mergedPage: null, openNumber: null });
    setState((s) => ({ monitor: { ...s.monitor, selected: null } }));
    setSidebar({ workList: list });
    setWorkspace('work');
  }
}

/** Switching workspaces only changes what is shown; Claude Code sessions keep running. */
export function setWorkspace(workspace: Workspace) {
  setState({ workspace });
  writeHash();
  if (workspace === 'system' && !state.system.inventory) void loadSystem();
  if (workspace === 'skills') void loadSkills();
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
  // Open it before showing Sessions: shown first, the session open until then would be on screen for
  // a moment and its finished run would count as seen (syncUnread).
  void openListed(sessionId);
  setSidebar({ workList: 'sessions' });
  setWorkspace('work');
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

/** Investigate with Claude: a Plan-mode session with the observation and any files (logs, exports, screenshots) for its first message. */
export async function investigateObservation(id: string, attachments: Attachment[] = []) {
  const { sessionId } = await api<{ sessionId: string }>(`/projects/${state.projectId}/improve/observations/${id}/investigate`, { method: 'POST', body: { attachments } });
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
  // The key may be for another workspace, with other teams.
  setTickets({ connection, loaded: false, error: null, team: '', teams: null, states: {}, read: {} });
  void loadTickets();
}

export async function disconnectLinear() {
  await api('/linear/connection', { method: 'DELETE' });
  setTickets({ connection: { status: 'disconnected' }, list: [], more: false, moreToDo: false, loaded: false, error: null, mine: null, team: '', teams: null, states: {}, read: {} });
}

let ticketsRequest = 0;
/** The list for the current scope, team and search. Only the latest request's answer is shown. */
export async function loadTickets() {
  const n = ++ticketsRequest;
  const { scope, team, query } = state.tickets;
  setTickets({ loading: true });
  try {
    const r = await api<TicketList>(`/tickets?scope=${scope}&team=${encodeURIComponent(team)}&q=${encodeURIComponent(query.trim())}`);
    if (n !== ticketsRequest) return;
    setTickets({ list: r.tickets, more: r.more, moreToDo: !!r.moreToDo, loading: false, loaded: true, error: null, ...(scope === 'mine' && !team && !query.trim() ? { mine: r.tickets.length } : {}) });
    followTitles(r.tickets);
  } catch (err) {
    if (n !== ticketsRequest) return;
    setTickets({ loading: false, error: (err as Error).message });
    // A refused key or an unreachable Linear shows as the connection's state.
    void loadLinearConnection();
  }
}

export function setTicketFilter(patch: Partial<Pick<AppState['tickets'], 'scope' | 'team' | 'query'>>) {
  setTickets(patch);
  return loadTickets();
}

/**
 * A ticket just created is in the list. What would hide it (the scope, another team, a search) is changed,
 * and it is added if Linear's list does not have it yet.
 */
export async function listCreated(t: TicketDetail) {
  const { team, connection } = state.tickets;
  const wanted: TicketScope = t.assignee && t.assignee.id === connection?.viewer?.id ? 'mine' : 'unassigned';
  await setTicketFilter({ scope: wanted, team: team === t.team.key ? team : '', query: '' });
  const now = state.tickets;
  const same = now.scope === wanted && !now.query && (!now.team || now.team === t.team.key);
  if (same && !now.list.some((x) => x.id === t.id)) setTickets({ list: [pickSummary(t), ...now.list], ...(wanted === 'mine' && !now.team && now.mine !== null ? { mine: now.mine + 1 } : {}) });
}

/** The teams to filter by. If they cannot be read, the list still works without the filter; Refresh asks again. */
export async function loadTicketTeams() {
  const teams = await api<TicketTeam[]>('/linear/teams').catch(() => null);
  if (!teams) return;
  setTickets({ teams });
  // The chosen team was removed or its key changed: never keep filtering by a team the menu cannot show.
  if (state.tickets.team && !teams.some((t) => t.key === state.tickets.team)) setTicketFilter({ team: '' });
}

export function selectTicket(identifier: string | null) {
  setTickets({ selected: identifier, drafts: false });
  writeHash();
}

/** Tickets started and not created yet, in Work's Tickets. */
export function showDrafts() {
  showList('tickets');
  setTickets({ drafts: true });
  writeHash();
}

/** Shows a ticket in Work's Tickets, e.g. from a session started from it. */
export function openTicket(identifier: string) {
  showList('tickets');
  selectTicket(identifier);
}

/** Keeps the list row, and what work screens show of the ticket, in step with a ticket just read or changed. */
export function upsertTicket(t: TicketDetail) {
  const inList = (list: TicketSummary[]) => list.map((x) => (x.id === t.id ? { ...x, ...pickSummary(t) } : x));
  setState((s) => ({
    tickets: { ...s.tickets, read: { ...s.tickets.read, [t.id]: t }, list: inList(s.tickets.list) },
    overview: { ...s.overview, tickets: s.overview.tickets && inList(s.overview.tickets) },
  }));
  followTitles([t]);
}

/**
 * The server's copies of a title follow Linear's as it reads tickets (T7). Where the page still has an
 * older one, on open work or on a refining session, it reads them again.
 */
function followTitles(read: Pick<TicketSummary, 'id' | 'title'>[]) {
  const titles = new Map(read.map((t) => [t.id, t.title]));
  const old = (id: string, title: string | undefined) => titles.has(id) && titles.get(id) !== title;
  if (!state.work.items.some((i) => i.phase !== 'done' && i.ticket && old(i.ticket.id, i.ticket.title)) && !state.tickets.links.some((l) => l.purpose === 'refine' && old(l.ticketId, l.title))) return;
  void loadWork();
  void loadTicketLinks();
  void refreshSessions();
  if (state.workspace === 'overview') void loadOverviewSessions();
}

/** Reads a ticket from Linear for a work screen: its status, and its comments. Quiet when Linear cannot be asked: the screen then shows no status. */
export async function readTicket(id: string): Promise<void> {
  const connection = state.tickets.connection ?? (await loadLinearConnection());
  if (connection.status !== 'connected') return;
  const t = await api<TicketDetail>(`/tickets/${encodeURIComponent(id)}`).catch(() => null);
  if (t) upsertTicket(t);
}

/** A team's statuses, for the status menus and to say where a ticket will move. */
export async function loadTeamStates(team: string): Promise<void> {
  if (state.tickets.states[team]) return;
  const states = await api<TicketState[]>(`/linear/teams/${encodeURIComponent(team)}/states`).catch(() => null);
  if (states) setState((s) => ({ tickets: { ...s.tickets, states: { ...s.tickets.states, [team]: states } } }));
}

/** The status menu: moves the ticket, if it still has the status the page shows; otherwise says so and shows the current one. */
export async function moveTicket(t: Pick<TicketDetail, 'id' | 'identifier' | 'state'>, to: TicketState): Promise<TicketDetail | null> {
  try {
    const moved = await api<TicketDetail>(`/tickets/${encodeURIComponent(t.id)}/state`, { method: 'POST', body: { to: to.id, from: t.state.id } });
    upsertTicket(moved);
    toast(`${t.identifier}: ${t.state.name} → ${moved.state.name}`);
    return moved;
  } catch (err) {
    toast((err as Error).message, 'error');
    void readTicket(t.id);
    return null;
  }
}

/** Says what happened to the ticket because the work moved, and shows its new status. */
export function reportBoard(ticketId: string | undefined, b: BoardResult | undefined) {
  if (!b) return;
  if (b.result === 'moved') toast(`${b.identifier}: ${b.from.name} → ${b.to.name}`);
  else if (b.result === 'failed') toast(`${b.identifier} was not moved in Linear: ${b.error}`, 'error');
  else if (b.reason) toast(`${b.identifier} stays where it is in Linear: ${b.reason}.`);
  if (ticketId) void readTicket(ticketId);
}

function pickSummary(t: TicketSummary): TicketSummary {
  const { id, identifier, title, url, state: st, priority, priorityLabel, assignee, team, project, labels, updatedAt, createdAt, creatorId } = t;
  return { id, identifier, title, url, state: st, priority, priorityLabel, assignee, team, project, labels, updatedAt, createdAt, creatorId };
}

export async function loadTicketLinks() {
  const projectId = state.projectId;
  if (!projectId) return;
  void loadCreatedTickets();
  const links = await api<TicketSessionLink[]>(`/projects/${projectId}/tickets/sessions`).catch(() => null);
  if (links && state.projectId === projectId) setTickets({ links });
}

export async function loadCreatedTickets() {
  const projectId = state.projectId;
  if (!projectId) return;
  const created = await api<CreatedTicket[]>(`/projects/${projectId}/tickets/created`).catch(() => null);
  if (created && state.projectId === projectId) setTickets({ created });
}

export async function loadTicketSkills() {
  const projectId = state.projectId;
  if (!projectId) return;
  const skills = await api<TicketSkill[]>(`/projects/${projectId}/tickets/skills`).catch(() => null);
  if (skills && state.projectId === projectId) setTickets({ skills });
}

/** Which skills a card offers as buttons: refining tickets, checks in Review, or reflecting on work. */
export async function setSkillPref(key: 'ticketSkills' | 'reviewSkills' | 'improveSkills', names: string[]) {
  await api('/preferences', { method: 'PUT', body: { [key]: names } });
  setState({ [key]: names });
}

async function started({ board, ...link }: TicketSessionLink & { board?: BoardResult }) {
  setTickets({ links: [link, ...state.tickets.links] });
  void loadWork(); // starting work makes (or continues) a work item
  await goToSession(link.sessionId);
  reportBoard(link.ticketId, board);
}

/** Refine with a skill: a separate session, in plan mode, opened in Work. */
export async function refineTicket(identifier: string, skill: string) {
  await started(await api<TicketSessionLink>(`/projects/${state.projectId}/tickets/${encodeURIComponent(identifier)}/refine`, { method: 'POST', body: { skill } }));
}

/** The handoff into development: a session tied to the ticket, with the person's notes and files. */
export async function startTicketWork(identifier: string, input: { notes: string; skill?: string; mode?: string; attachments: Attachment[]; ticketImages: number; checkout: 'worktree' | 'main'; moveTicketBack: boolean }) {
  await started(await api<TicketSessionLink & { board?: BoardResult }>(`/projects/${state.projectId}/tickets/${encodeURIComponent(identifier)}/work`, { method: 'POST', body: input }));
}

// ------------------------------------------------------------------ Overview

function setOverview(patch: Partial<AppState['overview']>) {
  setState((s) => ({ overview: { ...s.overview, ...patch } }));
}

/** The project's most recent sessions of every kind, whatever Work › Sessions is filtered to. */
export async function loadOverviewSessions() {
  const projectId = state.projectId;
  if (!projectId) return;
  try {
    const r = await api<{ sessions: SessionListItem[] }>(`/projects/${projectId}/sessions?limit=25`);
    if (state.projectId !== projectId) return;
    setState((s) => ({ overview: { ...s.overview, sessions: r.sessions }, kinds: { ...s.kinds, ...Object.fromEntries(r.sessions.map((x) => [x.sessionId, x.kind])) } }));
  } catch {
    // Kept as it was: the next refresh tries again, and an unread list is never shown as empty.
  }
}

/** The open tickets assigned to the person; only while Linear is connected. */
async function loadOverviewTickets() {
  try {
    const r = await api<TicketList>('/tickets?scope=mine&q=');
    setOverview({ tickets: r.tickets, ticketsMore: r.more, ticketsError: null });
    setTickets({ mine: r.tickets.length });
    followTitles(r.tickets);
  } catch (err) {
    setOverview({ ticketsError: (err as Error).message });
    void loadLinearConnection();
  }
}

/**
 * Everything the Overview shows, read again: sessions, work items (and their pull requests), observations,
 * and, unless `tickets` is false (the minute-by-minute refresh, which would otherwise ask Linear each time), tickets.
 */
export async function loadOverview(tickets = true) {
  const projectId = state.projectId;
  if (!projectId) return;
  void loadKinds();
  const connection = state.tickets.connection ?? (await loadLinearConnection());
  const readTickets = connection.status === 'connected' && (tickets || state.overview.tickets === null);
  await Promise.all([loadOverviewSessions(), loadWork(), loadImprove(), readTickets ? loadOverviewTickets() : null]);
  if (state.projectId === projectId) setOverview({ readAt: Date.now() });
}

// ------------------------------------------------------------------ work items and Review (phase 3 of the work)

export async function loadWork() {
  const projectId = state.projectId;
  if (!projectId) return;
  try {
    const items = await api<WorkItemListed[]>(`/projects/${projectId}/work`);
    if (state.projectId !== projectId) return;
    setWork({ items, loaded: true, error: null });
    // Open pull requests not read yet (the navigation's dot needs them); the poll keeps them current.
    for (const i of items) if (i.phase === 'pr' && i.pr?.url && !state.prs.activity[i.id] && !state.prs.errors[i.id]) void loadPrActivity(i.id);
  } catch (err) {
    if (state.projectId === projectId) setWork({ error: (err as Error).message });
  }
}

/** Keeps the list in step with an item an action just changed. */
export function upsertWorkItem(item: WorkItem) {
  setState((s) => {
    const prev = s.work.items.find((x) => x.id === item.id);
    const listed: WorkItemListed = { ...item, checkoutExists: prev?.checkoutExists ?? true };
    // A new pull request replaced the one these comments are from.
    const stale = !!s.prs.activity[item.id] && s.prs.activity[item.id].pr.url !== item.pr?.url;
    return { ...(stale ? { prs: { ...s.prs, activity: omit(s.prs.activity, item.id) } } : {}), work: { ...s.work, items: prev ? s.work.items.map((x) => (x.id === item.id ? listed : x)) : [listed, ...s.work.items] } };
  });
}

export function selectWorkItem(id: string | null) {
  setWork({ selected: id, mergedPage: null, openNumber: null });
  writeHash();
}

/** Shows or hides merged pull requests at the end of PRs. */
export const setShowMerged = (showMerged: boolean) => setWork({ showMerged });

/** Opens Review on an item, also one whose pull request is open (PRs' link to its change and checks). */
export function openReview(id: string) {
  showList('review');
  selectWorkItem(id);
}

/** Opens an item's pull request in PRs. */
export function openInPrs(id: string) {
  showList('prs');
  selectWorkItem(id);
}

/** The pull request is created: the work is in PRs now, which opens on it if the person is still looking at it in Review. */
export function followToPrs(id: string) {
  if (state.workspace === 'work' && state.workList === 'review' && state.work.selected === id) openInPrs(id);
}

/**
 * Where a piece of work is looked at now: its session until the person moves it to Review (and after they
 * closed it straight from Work), then Review, then PRs once its pull request is open.
 */
export function openWork(item: Pick<WorkItem, 'id' | 'phase' | 'history' | 'sessions'>) {
  if (item.phase === 'pr') return openInPrs(item.id);
  if (inReview(item)) return openReview(item.id);
  const s = workSessionOf(item) ?? item.sessions.at(-1);
  if (s) void goToSession(s.sessionId);
}

/**
 * Start Review: the session's checkout becomes (or already is) a work item in Review, and Review opens
 * on it. The session itself is left alone.
 */
export async function startReview(sessionId: string) {
  const { board, ...item } = await api<WorkItem & { board?: BoardResult }>(`/projects/${state.projectId}/sessions/${sessionId}/review`, { method: 'POST' });
  upsertWorkItem(item);
  void loadWork();
  openReview(item.id);
  reportBoard(item.ticket?.id, board);
  return item;
}

const workAction = <T extends object = WorkItem>(id: string, action: string, body?: object) => api<T>(`/projects/${state.projectId}/work/${id}/${action}`, { method: 'POST', ...(body ? { body } : {}) });

/** Wait for confirmation: the work goes to its own group in Review, saying what it waits for; or that text is changed. */
export async function waitForConfirmation(id: string, on: string) {
  upsertWorkItem(await workAction(id, 'wait', { on }));
}

/** The wait is over and there is something to review; or the open pull request was worked on and goes back to PRs. */
export async function moveWork(id: string, to: 'review' | 'pr') {
  const { board, ...item } = await workAction<WorkItem & { board?: BoardResult }>(id, 'phase', { to });
  upsertWorkItem(item);
  openWork(item);
  reportBoard(item.ticket?.id, board);
}

/** Close work without a pull request: Done, and its ticket to the status the person picked, if any. Nothing else changes. */
export async function closeWork(id: string, ticketState?: { to: string; from: string }) {
  const { board, ...item } = await workAction<WorkItem & { board?: BoardResult }>(id, 'close', { ticketState });
  upsertWorkItem(item);
  toast('Closed. You can reopen it, or remove its worktree.');
  if (board) reportBoard(item.ticket?.id, board);
}

/** Work the person closed goes back to Work, and its session opens. */
export async function reopenWork(id: string) {
  const item = await workAction(id, 'reopen');
  upsertWorkItem(item);
  openWork(item);
}

/** Remove a finished worktree; the server refuses if anything would be lost. The branch is kept. */
export async function removeWorktree(id: string) {
  await workAction(id, 'worktree/remove');
  toast('Worktree removed. The branch is kept.');
  await loadWork();
}

/** Send back to Work: the note (and chosen findings) go to the work session, or a new follow-up session; that session opens. */
export async function sendBack(id: string, input: { note: string; findings: string[]; newSession: boolean; moveTicketBack: boolean }) {
  const r = await workAction<{ item: WorkItem; sessionId: string; board?: BoardResult }>(id, 'send-back', input);
  upsertWorkItem(r.item);
  await goToSession(r.sessionId);
  reportBoard(r.item.ticket?.id, r.board);
}

/** Commit, in Review or PRs: the files the person ticked, as the page shows them (`head` and `tree`). */
export const commitWork = (id: string, input: { message: string; paths: string[]; head: string; tree: string }) => workAction<{ head: string; branch: string }>(id, 'commit', input);

/** A message for these files, in the way the person writes theirs; no session is opened. `message`: what they have so far. */
export const draftCommit = (id: string, input: { paths: string[]; message: string }) => workAction<{ message: string }>(id, 'commit/draft', input);

export async function loadReviewSkills() {
  const projectId = state.projectId;
  if (!projectId) return;
  const list = await api<ReviewSkill[]>(`/projects/${projectId}/review/skills`).catch(() => null);
  if (list && state.projectId === projectId) setState({ reviewSkillList: list });
}

/** A check: the skill in its own session in the work's checkout. Review stays open; the session is listed there. */
export async function runCheck(itemId: string, skill: string) {
  const r = await api<{ item: WorkItem; sessionId: string }>(`/projects/${state.projectId}/work/${itemId}/checks`, { method: 'POST', body: { skill } });
  upsertWorkItem(r.item);
  return r;
}

/** Resolve a check's fix, which hides it, or reopen it. */
export async function resolveFix(itemId: string, checkId: string, key: string, resolved: boolean) {
  upsertWorkItem(await api<WorkItem>(`/projects/${state.projectId}/work/${itemId}/checks/${checkId}/resolved`, { method: 'POST', body: { key, resolved } }));
}

/** Review's list: what each item in Review needs next (shared/work.ts reviewNextStep), read from git and the checks' reports. */
export async function loadReviewStatus() {
  const projectId = state.projectId;
  if (!projectId) return;
  const list = await api<ReviewStatus[]>(`/projects/${projectId}/review/status`).catch(() => null);
  if (list && state.projectId === projectId) setState({ reviewStatus: Object.fromEntries(list.map((x) => [x.itemId, x])) });
}

/** A finding: the person's note, or a check's fix recorded to make a ticket of it or improve from it (once per fix). */
export async function addFinding(itemId: string, input: { text: string; source: 'check' | 'human-review'; checkId?: string; fixKey?: string; file?: string; lines?: { side: 'LEFT' | 'RIGHT'; line: number; startLine?: number; seen: string[] } }): Promise<WorkItem> {
  const item = await api<WorkItem>(`/projects/${state.projectId}/work/${itemId}/findings`, { method: 'POST', body: input });
  upsertWorkItem(item);
  return item;
}

/** Fix in Review: the message as the person edited it goes to the work session (or a new follow-up session); the work stays in Review. */
export async function sendFixes(itemId: string, input: { text: string; fixes: { checkId: string; key: string }[]; findings: string[]; newSession: boolean }) {
  const r = await workAction<{ item: WorkItem; sessionId: string }>(itemId, 'fixes', input);
  upsertWorkItem(r.item);
  const n = input.fixes.length + input.findings.length;
  toast(`Sent ${n} fix${n === 1 ? '' : 'es'} to the session. Run the checks again when it is done.`, 'info', { label: 'Open', run: () => void goToSession(r.sessionId) });
}

export async function setFindingStatus(itemId: string, findingId: string, status: 'open' | 'addressed' | 'not-fixing') {
  upsertWorkItem(await api<WorkItem>(`/projects/${state.projectId}/work/${itemId}/findings/${findingId}`, { method: 'PATCH', body: { status } }));
}

/** The person's own note, reworded; where it is stays. */
export async function editFinding(itemId: string, findingId: string, text: string) {
  upsertWorkItem(await api<WorkItem>(`/projects/${state.projectId}/work/${itemId}/findings/${findingId}`, { method: 'PATCH', body: { text } }));
}

/** Removes a note of the person's that was never sent nor investigated. */
export async function deleteFinding(itemId: string, findingId: string) {
  upsertWorkItem(await api<WorkItem>(`/projects/${state.projectId}/work/${itemId}/findings/${findingId}`, { method: 'DELETE' }));
}

/** Improve the system: the finding becomes an observation, and Claude investigates where it originated (plan mode). */
export async function improveFromFinding(itemId: string, findingId: string) {
  const r = await api<{ item: WorkItem; sessionId: string }>(`/projects/${state.projectId}/work/${itemId}/findings/${findingId}/improve`, { method: 'POST' });
  upsertWorkItem(r.item);
  void loadImprove();
  await goToSession(r.sessionId);
}

/** Reflect on this work: an improvement skill over the work's sessions, in plan mode. */
export async function reflectOnWork(itemId: string, skill: string) {
  const r = await api<{ item: WorkItem; sessionId: string }>(`/projects/${state.projectId}/work/${itemId}/reflect`, { method: 'POST', body: { skill } });
  upsertWorkItem(r.item);
  await goToSession(r.sessionId);
}

// ------------------------------------------------------------------ PRs (the pull request's review comments)

const PR_POLL = 5 * 60_000;

function setPrs(fn: (m: AppState['prs']) => Partial<AppState['prs']>) {
  setState((s) => ({ prs: { ...s.prs, ...fn(s.prs) } }));
}

/**
 * Reads a pull request's comments (the server asks GitHub at most once a minute unless `refresh`).
 * The read also observes the pull request's state, so a merge moves the work to Done (M6).
 */
export async function loadPrActivity(itemId: string, refresh = false): Promise<void> {
  const projectId = state.projectId;
  if (!projectId) return;
  try {
    const r = await api<{ activity: PrActivity; item: WorkItem }>(`/projects/${projectId}/work/${itemId}/pr/activity${refresh ? '?refresh=1' : ''}`);
    if (state.projectId !== projectId) return;
    setPrs((m) => ({ activity: { ...m.activity, [itemId]: r.activity }, errors: omit(m.errors, itemId) }));
    upsertWorkItem(r.item);
  } catch (err) {
    if (state.projectId === projectId) setPrs((m) => ({ errors: { ...m.errors, [itemId]: (err as Error).message } }));
    if (refresh) throw err;
  }
}

/** Resolves (or reopens) one review thread on GitHub; the pull request is read again. */
export async function resolveThread(itemId: string, threadId: string, resolved: boolean) {
  const r = await workAction<{ activity: PrActivity; item: WorkItem }>(itemId, `pr/threads/${encodeURIComponent(threadId)}`, { resolved });
  setPrs((m) => ({ activity: { ...m.activity, [itemId]: r.activity } }));
  upsertWorkItem(r.item);
}

/** A draft becomes ready for review on GitHub. */
export async function markReady(itemId: string) {
  const r = await workAction<{ activity: PrActivity; item: WorkItem }>(itemId, 'pr/ready');
  setPrs((m) => ({ activity: { ...m.activity, [itemId]: r.activity } }));
  upsertWorkItem(r.item);
}

/** Merge the commit the person was shown, with the problems they accepted; the ticket then gets the status they chose, if any. */
export async function mergePullRequest(itemId: string, input: { head: string; method: MergeMethod; accepted: string[]; ticketState?: string }) {
  const r = await workAction<{ item: WorkItem; board?: BoardResult }>(itemId, 'pr/merge', input);
  upsertWorkItem(r.item);
  toast(`Merged${r.item.pr?.number ? ` #${r.item.pr.number}` : ''} into ${r.item.pr?.base}`);
  reportBoard(r.item.ticket?.id, r.board);
  void loadPrActivity(itemId, true).catch(() => {});
}

/** The item as Vactory has it now: its ticket's move after a merge happens in the background. */
export async function reloadWorkItem(itemId: string) {
  const r = await api<{ item: WorkItem }>(`/projects/${state.projectId}/work/${itemId}`).catch(() => null);
  if (r) upsertWorkItem(r.item);
}

/** Reads every open pull request of the project. */
export function pollPrs() {
  return Promise.all(state.work.items.filter((i) => i.phase === 'pr' && i.pr?.url).map((i) => loadPrActivity(i.id)));
}

// ------------------------------------------------------------------ PRs below Mine (the repository's, whoever opened them)

function setOpenPrs(fn: (o: AppState['openPrs']) => Partial<AppState['openPrs']>) {
  setState((s) => ({ openPrs: { ...s.openPrs, ...fn(s.openPrs) } }));
}

/** Lists the repository's open pull requests; what was listed before stays on screen meanwhile. */
export async function loadOpenPrs(): Promise<void> {
  const projectId = state.projectId;
  if (!projectId) return;
  // The groups come apart from the list: a list GitHub gave is shown even when the search for requests fails.
  void api<NonNullable<AppState['openPrs']['groups']>>(`/projects/${projectId}/prs-groups`).then(
    (groups) => void (state.projectId === projectId && setOpenPrs(() => ({ groups }))),
    () => {},
  );
  try {
    const list = await api<OpenPrList>(`/projects/${projectId}/prs`);
    if (state.projectId === projectId) setOpenPrs(() => ({ list, error: null }));
  } catch (err) {
    if (state.projectId === projectId) setOpenPrs(() => ({ error: (err as Error).message }));
  }
}

/** Reads one open pull request's comments (the server asks GitHub at most once a minute unless `refresh`). */
export async function loadOpenPr(number: number, refresh = false): Promise<void> {
  const projectId = state.projectId;
  if (!projectId) return;
  try {
    const r = await api<{ activity: PrRead }>(`/projects/${projectId}/prs/${number}${refresh ? '?refresh=1' : ''}`);
    if (state.projectId === projectId) setOpenPrs((o) => ({ activity: { ...o.activity, [number]: r.activity }, errors: omit(o.errors, String(number)) }));
  } catch (err) {
    if (state.projectId === projectId) setOpenPrs((o) => ({ errors: { ...o.errors, [number]: (err as Error).message } }));
    if (refresh) throw err;
  }
}

const NONE: string[] = [];
/** Authors whose comments the person hid in this project (M-D4). */
export const hiddenAuthors = (s: AppState) => (s.projectId ? (s.prs.hidden[s.projectId] ?? NONE) : NONE);

/** Comments on the item's pull request that are new since the person last opened it, from authors they have not hidden. */
export function newComments(s: AppState, item: WorkItem) {
  const hidden = hiddenAuthors(s);
  return (s.prs.activity[item.id]?.comments ?? []).filter((c) => !hidden.includes(c.author) && isNewComment(c, item.prComments?.seenAt));
}

/** Hides (or shows again) an author's comments in this project; remembered in preferences.json. */
export async function setAuthorHidden(author: string, hide: boolean) {
  const projectId = state.projectId;
  if (!projectId) return;
  const list = hiddenAuthors(state).filter((a) => a !== author);
  const hidden = { ...state.prs.hidden, [projectId]: hide ? [...list, author] : list };
  setPrs(() => ({ hidden }));
  await api('/preferences', { method: 'PUT', body: { prHiddenAuthors: hidden } });
}

/** The person is looking at the pull request: its comments until now are no longer new. */
export async function markPrSeen(itemId: string) {
  upsertWorkItem(await api<WorkItem>(`/projects/${state.projectId}/work/${itemId}/pr/seen`, { method: 'POST' }));
}

/** Address: the chosen comments and notes go to the pull request's PR session (or a new one), which opens. */
export async function addressComments(itemId: string, input: { comments: string[]; notes: string; newSession: boolean; purpose?: 'address' | 'merge-base' }) {
  const r = await api<{ item: WorkItem; sessionId: string }>(`/projects/${state.projectId}/work/${itemId}/pr/address`, { method: 'POST', body: input });
  upsertWorkItem(r.item);
  await goToSession(r.sessionId);
}

/** Learn from these: an observation in Improve, and Investigate with Claude (Plan mode), which opens. */
export async function learnFromComments(itemId: string, input: { comments: string[]; notes: string }) {
  const r = await api<{ item: WorkItem; sessionId: string }>(`/projects/${state.projectId}/work/${itemId}/pr/learn`, { method: 'POST', body: input });
  upsertWorkItem(r.item);
  void loadImprove();
  await goToSession(r.sessionId);
}

// ------------------------------------------------------------------ Skills (docs/plans/skill-tiers.md)

function setSkills(patch: Partial<AppState['skills']>) {
  setState((s) => ({ skills: { ...s.skills, ...patch } }));
}

/** The board of three tiers, as the files and git say now. */
export async function loadSkills(refresh = false) {
  const projectId = state.projectId;
  if (!projectId) return;
  setSkills({ loading: true, error: null });
  try {
    const board = await api<TierBoard>(`/projects/${projectId}/skill-tiers${refresh ? '?refresh=1' : ''}`);
    if (state.projectId === projectId) setSkills({ board, loading: false });
  } catch (err) {
    if (state.projectId === projectId) setSkills({ loading: false, error: (err as Error).message });
  }
}

export function setSkillFilter(filter: KindFilter) {
  setSkills({ filter });
}

/** Opens an item's page (one step Back returns from), or the board. */
export function selectSkill(id: string | null) {
  setSkills({ selected: id, adding: null });
  writeHash();
}

export function openAddSkill(tier: Tier | null) {
  setSkills({ adding: tier ?? 'experimental' });
}
export function closeAddSkill() {
  setSkills({ adding: null });
}

export interface MovePreview {
  viaReview: boolean;
  steps: string[];
  warnings: string[];
}

const skillsPath = (rest = '') => `/projects/${state.projectId}/skill-tiers${rest}`;

export function previewSkillMove(item: string, to: Tier, keepPersonal = true) {
  return api<MovePreview>(skillsPath('/preview'), { method: 'POST', body: { item, to, keepPersonal } });
}

/** After a change that went through Review: say so, with the way there. `before`: what else happened, as a sentence. */
function reviewStarted(workItemId: string | undefined, commitError: string | undefined, before = '') {
  if (!workItemId) return;
  void loadWork();
  const open = { label: 'Open in Review', run: () => openReview(workItemId) };
  if (commitError) toast(`${before}The change is in Review, not committed yet: the commit hook said “${commitError.slice(0, 200)}”. Commit it from Review.`, 'error', open);
  else toast(`${before}The change to the project is in Review: create the pull request there.`, 'info', open);
}

export async function moveSkill(item: string, to: Tier, keepPersonal = true) {
  const r = await api<{ board: TierBoard; workItemId?: string; commitError?: string }>(skillsPath('/move'), { method: 'POST', body: { item, to, keepPersonal } });
  setSkills({ board: r.board });
  if (r.workItemId) reviewStarted(r.workItemId, r.commitError);
  return r;
}

export async function keepSkillExperimental(item: string) {
  const r = await api<{ board: TierBoard }>(skillsPath('/keep'), { method: 'POST', body: { item } });
  setSkills({ board: r.board });
}

export async function addSkill(id: string, path: string, tier: Tier, kind?: 'command' | 'agent') {
  const r = await api<{ board: TierBoard; workItemId?: string; commitError?: string }>(skillsPath('/add'), { method: 'POST', body: { id, path, tier, ...(kind ? { kind } : {}) } });
  setSkills({ board: r.board, adding: null });
  if (r.workItemId) reviewStarted(r.workItemId, r.commitError, 'It is in Experimental for you now. ');
  return r;
}

export async function installMarketplacePlugin(key: string, tier: Tier) {
  const r = await api<{ board: TierBoard; workItemId?: string }>(skillsPath('/install'), { method: 'POST', body: { key, tier } });
  setSkills({ board: r.board });
  if (r.workItemId) reviewStarted(r.workItemId, undefined, `${key} is installed for this project now. `);
  return r;
}

/** Write with Claude: a session that writes the skill in Experimental; Work opens on it. */
export async function writeSkillWithClaude(name: string, what: string) {
  const r = await api<{ sessionId: string }>(skillsPath('/write'), { method: 'POST', body: { name, what } });
  setSkills({ adding: null });
  void goToSession(r.sessionId);
}
