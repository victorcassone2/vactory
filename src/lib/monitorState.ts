/**
 * Monitor's state in the page, and where it starts. Apart from src/lib/monitor.ts so the store can build
 * its first state without loading what in turn loads the store.
 */
import { DEFAULT_FILTERS, type MonitorFilters, type MonitorHealth, type MonitorLink, type MonitorView, type SentryConnection, type SentryIssueDetail, type SentryIssueList, type SentrySettings } from '../../shared/monitor';

export type Filters = Omit<MonitorFilters, 'tab'>;

export interface MonitorState {
  /** The list tab shown, or Factory health. */
  tab: MonitorView;
  /** The issue whose page is open (Sentry's id). */
  selected: string | null;
  /** undefined: not read yet; null: Monitor is not set up for this project. */
  settings: SentrySettings | null | undefined;
  connection: SentryConnection | null;
  seenAt: string | null;
  links: MonitorLink[];
  filters: Filters;
  /** The list as Sentry returned it for `listKey` (tab and filters). */
  list: SentryIssueList | null;
  listKey: string | null;
  listError: string | null;
  loading: boolean;
  details: Record<string, SentryIssueDetail>;
  detailErrors: Record<string, string>;
  health: MonitorHealth | null;
  healthError: string | null;
  /** Issues that appeared or regressed since the person last opened Monitor (the navigation's dot). */
  fresh: string[];
}

export const FILTERS_KEY = 'factory.monitor';

/** The filters this browser remembers (not the tab: the address says which). */
function savedFilters(): Filters {
  const { tab: _tab, ...defaults } = DEFAULT_FILTERS;
  try {
    const v = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '{}');
    return { ...defaults, ...v, q: typeof v.q === 'string' ? v.q : '' };
  } catch {
    return defaults;
  }
}

export function EMPTY_MONITOR(): MonitorState {
  return {
    tab: 'errors',
    selected: null,
    settings: undefined,
    connection: null,
    seenAt: null,
    links: [],
    filters: savedFilters(),
    list: null,
    listKey: null,
    listError: null,
    loading: false,
    details: {},
    detailErrors: {},
    health: null,
    healthError: null,
    fresh: [],
  };
}
