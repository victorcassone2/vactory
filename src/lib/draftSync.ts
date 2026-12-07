/**
 * The drafts of new tickets are with the server. What changed here stays in this browser until the server
 * has it, so nothing typed is lost to a closed page or a server that is restarting (T10). Drafts from before
 * the server kept them are in the same place, and so reach it the same way.
 */
import type { NewTicketDraft } from '../../shared/newTicketDraft';

type Drafts = Record<string, NewTicketDraft>;
/** Not with the server yet, by key. null: removed. */
type Changes = Record<string, NewTicketDraft | null>;

const CHANGES = 'factory.newTickets';

export interface DraftServer {
  read(): Promise<Drafts>;
  write(key: string, draft: NewTicketDraft | null): Promise<unknown>;
}

export function draftSync(storage: Pick<Storage, 'getItem' | 'setItem'>, server: DraftServer, wait = 400) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> | null = null;
  let again = false;
  let loading: Promise<Drafts> | null = null;
  /** What is being read may be from before a change. */
  let stale = false;

  // Always as stored: every window of this browser has the same changes.
  const changes = (): Changes => {
    try {
      return JSON.parse(storage.getItem(CHANGES) ?? '{}');
    } catch {
      return {};
    }
  };
  const store = (c: Changes) => storage.setItem(CHANGES, JSON.stringify(c));

  function change(key: string, draft: NewTicketDraft | null) {
    store({ ...changes(), [key]: draft });
    clearTimeout(timer);
    timer = setTimeout(() => void send(), wait);
  }

  /** One at a time, so an older text never arrives after a newer one. What fails is sent again with the next change or load. */
  function send(): Promise<void> {
    again = true;
    return (sending ??= (async () => {
      while (again) {
        again = false;
        for (const key of Object.keys(changes())) {
          const draft = changes()[key];
          if (draft === undefined) continue; // another window sent it
          stale = true;
          const sent = await server.write(key, draft).then(
            () => true,
            () => false,
          );
          stale = true;
          const { [key]: now, ...others } = changes();
          // Changed meanwhile: that is still to be sent.
          if (sent && JSON.stringify(now) === JSON.stringify(draft)) store(others);
        }
      }
    })().finally(() => (sending = null)));
  }

  /** The server's drafts with this browser's changes on top. Without the server: `known`, with the same. */
  function load(known: () => Drafts): Promise<Drafts> {
    void send();
    stale = true;
    return (loading ??= (async () => {
      for (;;) {
        stale = false;
        const kept = await server.read().catch(() => null);
        if (kept && stale) continue;
        loading = null;
        return Object.fromEntries(Object.entries({ ...(kept ?? known()), ...changes() }).filter((x): x is [string, NewTicketDraft] => !!x[1]));
      }
    })());
  }

  return { change, load, send };
}
