/**
 * Monitor's state in the page (docs/plans/monitor.md): whether Sentry is connected and set up for the
 * project, the issues of the tab shown, one issue's page, Factory health, and the links the person made.
 * What Sentry returned is kept only in memory (S1).
 */
import { DEFAULT_FILTERS, MONITOR_ENVS, type MonitorHealth, type MonitorLink, type MonitorTab, type MonitorView, type SentryConnection, type SentryIssue, type SentryIssueDetail, type SentryIssueList, type SentrySettings } from '../../shared/monitor';
import type { TicketSource } from '../../shared/tickets';
import type { WorkItem } from '../../shared/work';
import { api } from './api';
import { FILTERS_KEY, type Filters, type MonitorState } from './monitorState';
import { getState, goToSession, loadImprove, loadWork, setState, writeHash } from './store';

export { EMPTY_MONITOR, type Filters, type MonitorState } from './monitorState';

const slice = () => getState().monitor;
function set(patch: Partial<MonitorState> | ((m: MonitorState) => Partial<MonitorState>)) {
  setState((s) => ({ monitor: { ...s.monitor, ...(typeof patch === 'function' ? patch(s.monitor) : patch) } }));
}
const base = () => `/projects/${getState().projectId}/monitor`;

/** Whether Monitor is set up for the project, when the person last looked, and the links they made. */
export async function loadMonitor() {
  const projectId = getState().projectId;
  if (!projectId) return;
  try {
    const r = await api<{ settings: SentrySettings | null; seenAt?: string; links: MonitorLink[] }>(`/projects/${projectId}/monitor`);
    if (getState().projectId !== projectId) return;
    set({ settings: r.settings, seenAt: r.seenAt ?? null, links: r.links });
    if (r.settings) void pollMonitor();
  } catch {
    if (getState().projectId === projectId) set({ settings: null });
  }
}

export async function loadConnection(refresh = false) {
  const c = await api<SentryConnection>(`/monitor/sentry/connection${refresh ? '?refresh=1' : ''}`).catch((e: Error): SentryConnection => ({ status: 'unreachable', error: e.message }));
  set({ connection: c });
  return c;
}

export async function connectSentry(token: string) {
  set({ connection: await api<SentryConnection>('/monitor/sentry/connection', { method: 'PUT', body: { token } }) });
}

export async function disconnectSentry() {
  await api('/monitor/sentry/connection', { method: 'DELETE' });
  set({ connection: { status: 'disconnected' }, list: null, listKey: null, health: null, details: {} });
}

export async function saveSettings(settings: SentrySettings) {
  const r = await api<{ settings: SentrySettings }>(`${base()}/sentry/settings`, { method: 'PUT', body: settings });
  set({ settings: r.settings, list: null, listKey: null, health: null, details: {}, detailErrors: {} });
}

export async function removeSettings() {
  await api(`${base()}/sentry/settings`, { method: 'DELETE' });
  set({ settings: null, list: null, listKey: null, health: null, details: {}, fresh: [] });
}

const keyOf = (tab: MonitorView, f: Filters) => JSON.stringify({ tab, ...f });
const query = (tab: MonitorTab, f: Filters) => new URLSearchParams({ tab, env: f.env, levels: f.levels.join(','), status: f.status, period: f.period, sort: f.sort, q: f.q }).toString();

/** The tab's issues with its filters; a list for other filters is never shown as this one's. */
export async function loadIssues(refresh = false) {
  const { tab, filters, settings } = slice();
  if (!settings || tab === 'health') return;
  const key = keyOf(tab, filters);
  set({ loading: true, listError: null, ...(slice().listKey !== key ? { list: null } : {}) });
  try {
    const list = await api<SentryIssueList>(`${base()}/sentry/issues?${query(tab, filters)}${refresh ? '&refresh=1' : ''}`);
    if (keyOf(slice().tab, slice().filters) === key) set({ list, listKey: key, loading: false });
  } catch (err) {
    if (keyOf(slice().tab, slice().filters) === key) set({ listError: (err as Error).message, loading: false });
  }
}

export function setFilters(patch: Partial<Filters>) {
  const filters = { ...slice().filters, ...patch };
  localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
  set({ filters });
  void loadIssues();
}

export function showMonitorTab(tab: MonitorView) {
  set({ tab, selected: null });
  writeHash();
  void loadIssues();
}

export async function loadIssue(id: string, refresh = false) {
  try {
    const d = await api<SentryIssueDetail>(`${base()}/sentry/issues/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`);
    set((m) => ({ details: { ...m.details, [id]: d }, detailErrors: { ...m.detailErrors, [id]: '' } }));
  } catch (err) {
    set((m) => ({ detailErrors: { ...m.detailErrors, [id]: (err as Error).message } }));
  }
}

export async function loadHealth(refresh = false) {
  if (!slice().settings) return;
  try {
    set({ health: await api<MonitorHealth>(`${base()}/health?period=${slice().filters.period}${refresh ? '&refresh=1' : ''}`), healthError: null });
  } catch (err) {
    set({ healthError: (err as Error).message });
  }
}

/** What changed since the person last opened Monitor: issues first seen, or regressed and seen, after then. */
export function isFresh(i: SentryIssue, seenAt: string | null): boolean {
  if (!seenAt) return false;
  const after = (t?: string) => !!t && Date.parse(t) > Date.parse(seenAt);
  return MONITOR_ENVS.some((e) => after(i.envs[e]?.firstSeen) || (i.substatus === 'regressed' && after(i.envs[e]?.lastSeen)));
}

/** Both tabs' unresolved issues of the last day, for the navigation's dot (S-D5). */
export async function pollMonitor() {
  const { settings, seenAt } = slice();
  if (!settings || !getState().projectId) return;
  const f: Filters = { ...DEFAULT_FILTERS, period: '24h' };
  const lists = await Promise.all((['errors', 'performance'] as const).map((tab) => api<SentryIssueList>(`${base()}/sentry/issues?${query(tab, f)}`).catch(() => null)));
  set({ fresh: lists.flatMap((l) => l?.issues ?? []).filter((i) => isFresh(i, seenAt)).map((i) => i.id) });
}

/** Opening Monitor is looking: what came before is no longer new. The page keeps what was new for this visit. */
export async function markMonitorSeen(): Promise<string | null> {
  const before = slice().seenAt;
  const r = await api<{ seenAt: string }>(`${base()}/seen`, { method: 'POST' }).catch(() => null);
  if (r) set({ seenAt: r.seenAt, fresh: [] });
  return before;
}

async function reloadLinks() {
  const r = await api<{ links: MonitorLink[] }>(base());
  set({ links: r.links });
}

export async function linkIssue(id: string, input: { kind: 'ticket'; ticket: string; addToTicket: boolean } | { kind: 'work'; workItemId: string }) {
  await api(`${base()}/sentry/issues/${encodeURIComponent(id)}/links`, { method: 'POST', body: input });
  await Promise.all([reloadLinks(), loadIssue(id)]);
}

export async function unlink(id: string, linkId: string) {
  await api(`${base()}/links/${encodeURIComponent(linkId)}`, { method: 'DELETE' });
  await Promise.all([reloadLinks(), loadIssue(id)]);
}

/** The New ticket sheet, filled in from the issue: the person edits it before anything reaches Linear. */
export async function ticketFromIssue(id: string) {
  const d = await api<{ source: TicketSource; title: string; description: string }>(`${base()}/sentry/issues/${encodeURIComponent(id)}/ticket-draft`, { method: 'POST' });
  const shortId = d.source.kind === 'monitor' ? d.source.shortId : id;
  // Loaded here, not with this module: the store loads this module, and newTicket.ts talks to the store as it loads.
  const { newTicket } = await import('./newTicket');
  await newTicket({ source: d.source, from: `Sentry issue ${shortId}`, title: d.title, description: d.description });
}

export async function startWorkOnIssue(id: string, input: { notes: string; checkout: 'worktree' | 'main' }) {
  const r = await api<{ item: WorkItem; sessionId: string }>(`${base()}/sentry/issues/${encodeURIComponent(id)}/work`, { method: 'POST', body: input });
  void reloadLinks();
  void loadWork();
  await goToSession(r.sessionId);
}

export async function learnFromIssues(issueIds: string[], notes: string, workItemId?: string) {
  const r = await api<{ sessionId: string }>(`${base()}/sentry/learn`, { method: 'POST', body: { issueIds, notes, ...(workItemId ? { workItemId } : {}) } });
  void reloadLinks();
  void loadImprove();
  await goToSession(r.sessionId);
}
