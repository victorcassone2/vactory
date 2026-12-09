/**
 * Work › Tickets: the first phase of the work. Tickets come from Linear, listed by status on an index
 * page; the person opens one and hones it, by hand or with a skill in a separate session, then starts
 * work on it in a session tied back to it.
 */
import { FilePen, LoaderCircle, Pencil, Plus, RefreshCw, Search, Ticket } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { isBlank } from '../../../shared/newTicketDraft';
import { CREATE_SKILL, groupTickets, type TicketDetail, type TicketGroup, type TicketSessionLink, type TicketSource, type TicketSummary } from '../../../shared/tickets';
import { ROLE_LABEL } from '../../../shared/work';
import { api } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { newTicket } from '../../lib/newTicket';
import {
  goToObservation,
  goToSession,
  loadLinearConnection,
  loadTicketLinks,
  loadTickets,
  loadTicketTeams,
  loadTicketSkills,
  openWork,
  refineTicket,
  selectTicket,
  setTicketFilter,
  setSkillPref,
  showDrafts,
  toast,
  upsertTicket,
  useStore,
} from '../../lib/store';
import { DetailBar, IndexEmpty, IndexGroup, IndexLoading, IndexMore, IndexOpening, IndexPage, IndexRow } from '../IndexPage';
import { Markdown } from '../Markdown';
import { ConnectLinear } from './ConnectLinear';
import { DescriptionEditor, hasDraft } from './DescriptionEditor';
import { Drafts } from './Drafts';
import { LatestSession } from './LatestSession';
import { SessionLine } from '../SessionLine';
import { SkillButtons, type ChoosableSkill } from '../SkillChooser';
import { StatusMenu } from '../TicketStatus';
import { StartWork } from './StartWork';
import { TicketComments } from './TicketComments';
import { TicketTitle } from './TicketTitle';

/** Skills offered to refine tickets until the person chooses: ones whose name or description is about tickets or specs, but not the one that writes new ones. */
const SUGGEST = /\b(tickets?|specs?|linear|issue)\b/i;
const suggestRefine = (s: ChoosableSkill) => s.name !== CREATE_SKILL && SUGGEST.test(`${s.name} ${s.description}`);

/** A ticket read from Linear, by its identifier or its id. */
export function useTicket(identifier: string | null) {
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const load = useCallback(async () => {
    if (!identifier) return;
    const n = ++request.current;
    try {
      const t = await api<TicketDetail>(`/tickets/${encodeURIComponent(identifier)}`);
      if (n !== request.current) return;
      setTicket(t);
      setError(null);
      upsertTicket(t);
    } catch (err) {
      if (n === request.current) setError((err as Error).message);
    }
  }, [identifier]);
  useEffect(() => {
    setTicket(null);
    setError(null);
    void load();
  }, [load]);
  const replace = useCallback((t: TicketDetail) => {
    setTicket(t);
    upsertTicket(t);
  }, []);
  return { ticket: identifier ? ticket : null, error, reload: load, replace };
}

export function TicketsWorkspace() {
  useClock();
  const conn = useStore((s) => s.tickets.connection);
  const selected = useStore((s) => s.tickets.selected);
  const drafts = useStore((s) => s.tickets.drafts);
  const teams = useStore((s) => s.tickets.teams);
  const projectId = useStore((s) => s.projectId);
  const connected = conn?.status === 'connected';
  const { ticket, error, reload, replace } = useTicket(connected ? selected : null);

  useEffect(() => {
    if (!conn) void loadLinearConnection();
  }, []);
  useEffect(() => {
    // Read again each time Tickets is opened: a session may have created or changed some.
    if (connected) void loadTickets();
    if (connected && !teams) void loadTicketTeams();
  }, [connected]);
  useEffect(() => {
    void loadTicketSkills();
    // Checks, follow-ups, Monitor sessions and reflections start on other screens: read them when Tickets opens.
    void loadTicketLinks();
  }, [projectId]);

  // A session started from this ticket finishing a turn may have changed it in Linear: read it again.
  const turns = useStore((s) => (ticket ? s.tickets.links.filter((l) => l.ticketId === ticket.id).map((l) => s.statuses[l.sessionId]?.turnEndedAt ?? '').join('|') : ''));
  const seen = useRef<{ id: string; turns: string } | null>(null);
  useEffect(() => {
    if (!ticket) return;
    if (seen.current?.id === ticket.id && seen.current.turns !== turns) void reload();
    seen.current = { id: ticket.id, turns };
  }, [ticket?.id, turns]);

  // Comments are often written while the person is elsewhere: coming back reads the ticket again (C-D7),
  // and its sessions, in case one was started from another tab.
  const readAt = useRef(0);
  useEffect(() => {
    readAt.current = Date.now();
  }, [ticket]);
  useEffect(() => {
    if (!ticket) return;
    const back = () => {
      if (Date.now() - readAt.current < 60_000) return;
      void reload();
      void loadTicketLinks();
    };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [ticket?.id, reload]);

  const list = useTicketList();
  const showPanel = connected && !drafts && !!ticket;
  if (!drafts && selected && !conn) return <IndexOpening />;
  if (!drafts && (!connected || !selected)) return <TicketIndex list={list} />;
  return (
    <div className={`layout page ${showPanel ? '' : 'inspector-hidden'}`} style={{ '--inspector-width': '372px' } as CSSProperties}>
      <main className="main">
        <DetailBar list="tickets" ids={list.shown.map((t) => t.identifier)} id={drafts ? undefined : selected!} />
        {drafts ? (
          <Drafts />
        ) : error ? (
          <div className="empty">
            <h2>{selected} could not be opened</h2>
            <p>{error}</p>
            <button className="secondary bordered" onClick={() => void reload()}>
              Try again
            </button>
          </div>
        ) : !ticket ? (
          <div className="empty">
            <LoaderCircle size={18} className="spin" />
          </div>
        ) : (
          <TicketView key={ticket.id} ticket={ticket} reload={reload} replace={replace} />
        )}
      </main>
      {showPanel ? <TicketPanel key={ticket.id} ticket={ticket} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ the index

/** What has happened to a ticket in this project, from the sessions started from it. */
function phaseOf(links: TicketSessionLink[], ticketId: string): string | null {
  const own = links.filter((l) => l.ticketId === ticketId);
  if (own.some((l) => l.purpose === 'work')) return 'Work started';
  if (own.some((l) => l.purpose === 'refine')) return 'Refining';
  return null;
}

/** Whether the page also shows the statuses other than Todo and In Progress; remembered in this browser. */
const ALL_STATUSES = 'factory.ticketsAllStatuses';

/** The tickets by status, and which of the groups are on the page. */
function useTicketList() {
  const tickets = useStore((s) => s.tickets.list);
  const me = useStore((s) => s.tickets.connection?.viewer?.id);
  // A search looks for a ticket whatever its status.
  const searching = useStore((s) => !!s.tickets.query.trim());
  const [all, setAll] = useState(() => localStorage.getItem(ALL_STATUSES) === '1');
  const { first, rest } = useMemo(() => groupTickets(tickets, me), [tickets, me]);
  const others = all || searching ? rest : [];
  const toggle = () => {
    localStorage.setItem(ALL_STATUSES, all ? '0' : '1');
    setAll(!all);
  };
  return { first, rest, others, shown: [...first, ...others].flatMap((g) => g.tickets), searching, all, toggle };
}

function TicketIndex({ list }: { list: ReturnType<typeof useTicketList> }) {
  const t = useStore((s) => s.tickets);
  const drafts = useStore((s) => Object.values(s.newTicket.drafts).filter((d) => !isBlank(d)).length);
  const connected = t.connection?.status === 'connected';
  const { first, rest, others, searching } = list;
  const inTeam = t.teams?.find((x) => x.key === t.team)?.name;
  const where = inTeam ? ` in ${inTeam}` : '';
  const refresh = () => {
    void loadTickets();
    void loadTicketTeams();
  };
  const source = connected ? `Linear · ${t.connection!.organization?.name ?? ''}` : t.connection?.status === 'rejected' ? 'Linear · key no longer accepted' : t.connection?.status === 'unreachable' ? 'Linear · not reachable' : 'Linear · not connected';

  return (
    <IndexPage
      list="tickets"
      lead={
        t.connection ? (
          <span title={connected ? `Signed in to Linear as ${t.connection.viewer?.name}` : undefined}>
            <i className={`dot ${connected ? 'green' : t.connection.status === 'disconnected' ? '' : 'amber'}`} /> {source}
          </span>
        ) : null
      }
      actions={
        <>
          {connected ? (
            <button className="icon-button" title="Read the list from Linear again" aria-label="Refresh the list" disabled={t.loading} onClick={refresh}>
              <RefreshCw size={14} className={t.loading ? 'spin' : ''} />
            </button>
          ) : null}
          {/* Drafts are not in Linear, so they are there without it too. */}
          <button className="secondary bordered" title="Tickets you started and have not created yet" onClick={showDrafts}>
            <FilePen size={13} /> Drafts{drafts ? <span className="ov-count">{drafts}</span> : null}
          </button>
          {connected ? (
            <button className="primary" onClick={() => newTicket()}>
              <Plus size={14} strokeWidth={2.4} /> New ticket
            </button>
          ) : null}
        </>
      }
      filters={connected ? <TicketFilters /> : null}
    >
      {connected && t.error ? <p className="form-error">{t.error}</p> : null}
      {!t.connection ? (
        <IndexLoading />
      ) : !connected ? (
        <ConnectLinear />
      ) : t.list.length === 0 && t.error ? null : !t.loaded ? (
        <IndexLoading />
      ) : t.list.length === 0 ? (
        <IndexEmpty icon={Ticket} title={searching ? 'No tickets found' : t.scope === 'mine' ? 'Nothing is assigned to you' : 'Nothing is unassigned'}>
          <p>{searching ? `No open ${t.scope === 'mine' ? 'tickets of yours' : 'unassigned tickets'}${where} match “${t.query.trim()}”.` : t.scope === 'mine' ? `No open tickets${where} are assigned to you. Others may be under Unassigned.` : `Every open ticket${where} has someone.`}</p>
        </IndexEmpty>
      ) : (
        <>
          {first.length === 0 && !searching ? <p className="index-note">Nothing in Todo or In Progress{where}.</p> : null}
          {first.map((g) => (
            <TicketRows key={g.key} group={g} />
          ))}
          {t.moreToDo ? <p className="index-note">The 50 most recently updated of these. Search to find others.</p> : null}
          {rest.length && !searching ? (
            <IndexMore name="Other statuses" count={`${rest.reduce((n, g) => n + g.tickets.length, 0)}${t.more ? '+' : ''}`} open={list.all} toggle={list.toggle} title={rest.map((g) => `${g.name}: ${g.tickets.length}`).join('\n')} />
          ) : null}
          {others.map((g) => (
            <TicketRows key={g.key} group={g} />
          ))}
          {t.more && others.length ? <p className="index-note">Not all are listed, only the most recently updated. Search to find others.</p> : null}
        </>
      )}
    </IndexPage>
  );
}

function TicketFilters() {
  const t = useStore((s) => s.tickets);
  const [q, setQ] = useState(t.query);
  useEffect(() => {
    if (q === t.query) return;
    const timer = setTimeout(() => void setTicketFilter({ query: q }), 350);
    return () => clearTimeout(timer);
  }, [q]);
  // Cleared from elsewhere, so that a ticket just created is not hidden.
  useEffect(() => setQ(t.query), [t.query]);
  return (
    <>
      <div className="mini-tabs" role="tablist" aria-label="Whose tickets">
        {(['mine', 'unassigned'] as const).map((scope) => (
          <button key={scope} role="tab" aria-selected={t.scope === scope} className={t.scope === scope ? 'active' : ''} onClick={() => setTicketFilter({ scope })}>
            {scope === 'mine' ? 'Mine' : 'Unassigned'}
          </button>
        ))}
      </div>
      {t.teams && t.teams.length > 1 ? (
        <select className="mini-select" aria-label="Team" value={t.team} onChange={(e) => setTicketFilter({ team: e.target.value })}>
          <option value="">All teams</option>
          {t.teams.map((x) => (
            <option key={x.key} value={x.key}>
              {x.name}
            </option>
          ))}
        </select>
      ) : null}
      <span className="spacer" />
      <label className="ticket-search">
        <Search size={13} />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, or ENG-123" aria-label="Search tickets" spellCheck={false} />
      </label>
    </>
  );
}

const COLUMNS = { id: 'Ticket', title: 'Title', labels: 'Labels', project: 'Project', priority: 'Priority', time: 'Updated' };

function TicketRows({ group }: { group: TicketGroup }) {
  const links = useStore((s) => s.tickets.links);
  return (
    <IndexGroup name={group.name} heading color={group.color} count={group.tickets.length} columns={COLUMNS}>
      {group.tickets.map((t) => (
        <TicketRow key={t.id} t={t} phase={phaseOf(links, t.id) ?? (group.key === 'new' ? t.state.name : null)} />
      ))}
    </IndexGroup>
  );
}

function TicketRow({ t, phase }: { t: TicketSummary; phase: string | null }) {
  return (
    <IndexRow list="tickets" id={t.identifier} title={`${t.identifier} ${t.title}`}>
      <span className="c-id">{t.identifier}</span>
      <span className="c-title">
        <b>{t.title}</b>
        {phase ? <span className="index-chip">{phase}</span> : null}
      </span>
      <span className="c-labels">
        {t.labels.slice(0, 2).map((l) => (
          <span key={l.name} className="ticket-label">
            <i style={{ background: l.color }} /> {l.name}
          </span>
        ))}
        {t.labels.length > 2 ? <span title={t.labels.map((l) => l.name).join(', ')}>+{t.labels.length - 2}</span> : null}
      </span>
      <span className="c-project">{t.project?.name}</span>
      <span className="c-priority">{t.priority ? t.priorityLabel : null}</span>
      <span className="c-time">{relativeTime(Date.parse(t.updatedAt))}</span>
    </IndexRow>
  );
}

// ------------------------------------------------------------------ the ticket

function TicketView({ ticket, reload, replace }: { ticket: TicketDetail; reload: () => Promise<void>; replace: (t: TicketDetail) => void }) {
  const me = useStore((s) => s.tickets.connection?.viewer?.id);
  const [editing, setEditing] = useState(() => hasDraft(ticket.id));
  const [assigning, setAssigning] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  async function assign() {
    setAssigning(true);
    try {
      replace(await api<TicketDetail>(`/tickets/${encodeURIComponent(ticket.id)}/assign`, { method: 'POST' }));
      toast(`${ticket.identifier} is assigned to you.`);
      void loadTickets();
    } catch (err) {
      toast((err as Error).message, 'error');
      void reload();
    } finally {
      setAssigning(false);
    }
  }

  return (
    <div className="system-scroll">
      <article className="system-inner narrow ticket-view">
        <div className="eyebrow muted ticket-eyebrow">
          <span>
            {ticket.identifier} · {ticket.team.name}
            {ticket.project ? ` · ${ticket.project.name}` : ''}
          </span>
          <span className="spacer" />
          <button
            className="icon-button"
            title="Read the ticket from Linear again"
            aria-label="Reload"
            disabled={refreshing}
            onClick={async () => {
              setRefreshing(true);
              await reload();
              setRefreshing(false);
            }}
          >
            <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
          </button>
          <a className="link" href={ticket.url} target="_blank" rel="noopener noreferrer">
            Open in Linear ↗
          </a>
        </div>
        <TicketTitle ticket={ticket} onSaved={replace} />
        <div className="ticket-facts">
          <StatusMenu ticket={ticket} onMoved={replace} />
          <span className="ticket-fact">{ticket.priorityLabel}</span>
          <span className="ticket-fact">{ticket.assignee ? (ticket.assignee.id === me ? 'Assigned to you' : `Assigned to ${ticket.assignee.name}`) : 'Unassigned'}</span>
          {!ticket.assignee ? (
            <button className="secondary bordered tiny" disabled={assigning} onClick={() => void assign()}>
              {assigning ? <LoaderCircle size={11} className="spin" /> : null} Assign to me
            </button>
          ) : null}
          {ticket.labels.map((l) => (
            <span key={l.name} className="ticket-label">
              <i style={{ background: l.color }} /> {l.name}
            </span>
          ))}
          <span className="ticket-fact muted">Updated {relativeTime(Date.parse(ticket.updatedAt)).toLowerCase()}</span>
        </div>
        {ticket.parent ? (
          <p className="small ticket-parent">
            Part of{' '}
            <button className="link" onClick={() => selectTicket(ticket.parent!.identifier)}>
              {ticket.parent.identifier} {ticket.parent.title}
            </button>
          </p>
        ) : null}
        <LatestSession ticket={ticket} />

        <section className="detail-section">
          <div className="section-head">
            <h2>Description</h2>
            {!editing ? (
              <button className="secondary bordered tiny" onClick={() => setEditing(true)}>
                <Pencil size={11} /> Edit
              </button>
            ) : null}
          </div>
          {editing ? (
            <DescriptionEditor
              ticket={ticket}
              onDone={(t) => {
                setEditing(false);
                if (t) replace(t);
              }}
            />
          ) : ticket.description.trim() ? (
            <Markdown className="ticket-description" text={ticket.description} linearImages />
          ) : (
            <p className="small">
              No description yet.{' '}
              <button className="link" onClick={() => setEditing(true)}>
                Write one
              </button>
            </p>
          )}
        </section>

        <SubIssues ticket={ticket} open={selectTicket} />
        <TicketComments ticket={ticket} onPosted={replace} />
      </article>
    </div>
  );
}

export function SubIssues({ ticket, open }: { ticket: TicketDetail; open: (identifier: string) => void }) {
  if (!ticket.children.length) return null;
  return (
    <section className="detail-section">
      <h2>Sub-issues</h2>
      {ticket.children.map((c) => (
        <button key={c.identifier} className="statusline" onClick={() => open(c.identifier)}>
          <span className="label">
            <span>{c.title}</span>
            <span className="detail">{c.identifier}</span>
          </span>
          <span className="value">
            <i className="status-dot" style={{ background: c.state.color }} /> {c.state.name}
          </span>
        </button>
      ))}
    </section>
  );
}

// ------------------------------------------------------------------ the panel: refine, start work, sessions

function TicketPanel({ ticket }: { ticket: TicketDetail }) {
  return (
    <aside className="inspector" aria-label="Prepare the work">
      <div className="inspector-head">
        <h2>Prepare the work</h2>
        <p className="small">Hone the ticket, then hand it to Claude Code.</p>
      </div>
      <div className="panel">
        <RefineCard ticket={ticket} />
        <section className="card">
          <h3>Start work</h3>
          <StartWork key={ticket.id} ticket={ticket} />
        </section>
        <TicketSessions ticket={ticket} />
      </div>
    </aside>
  );
}

function RefineCard({ ticket }: { ticket: TicketDetail }) {
  const skills = useStore((s) => s.tickets.skills);
  const pref = useStore((s) => s.ticketSkills);
  return (
    <SkillButtons
      title="Refine with a skill"
      intro="Each starts its own session, in Plan mode, with this ticket. Claude reviews it and proposes changes; nothing changes until you say so."
      skills={skills}
      pref={pref}
      suggest={suggestRefine}
      suggestNote="Suggested because they mention tickets, specs or Linear."
      emptyHint="that review or improve tickets."
      onChoose={(names) => setSkillPref('ticketSkills', names)}
      run={(skill) => refineTicket(ticket.identifier, skill)}
    />
  );
}

/** What a ticket created here came from, and the way back to it. */
function CameFrom({ source }: { source: TicketSource }) {
  const item = useStore((s) => ('workItemId' in source ? s.work.items.find((i) => i.id === source.workItemId) : undefined));
  if (source.kind === 'session') return <Origin label="A session" open={() => void goToSession(source.sessionId)} />;
  if (source.kind === 'observation') return <Origin label="An observation in Improve" open={() => goToObservation(source.observationId)} />;
  return <Origin label={`${source.kind === 'finding' ? 'A finding in Review' : 'Pull request comments'}${item ? `: ${item.title || 'untitled work'}` : ''}`} open={item && (() => openWork(item))} />;
}

function Origin({ label, open }: { label: string; open?: () => void }) {
  return (
    <button className="statusline" disabled={!open} onClick={open}>
      <span className="label">
        <span>Created from</span>
        <span className="detail">{label}</span>
      </span>
      {open ? <span className="value">Open ↗</span> : null}
    </button>
  );
}

function TicketSessions({ ticket }: { ticket: TicketDetail }) {
  const source = useStore((s) => s.tickets.created.find((c) => c.ticketId === ticket.id)?.source);
  const all = useStore((s) => s.tickets.links);
  const links = useMemo(() => all.filter((l) => l.ticketId === ticket.id), [all, ticket.id]);
  return (
    <section className="card">
      <h3>Sessions</h3>
      {source ? <CameFrom source={source} /> : null}
      {links.length === 0 ? <p className="small">None yet in this project. Refining and starting work each create one, linked here.</p> : null}
      {links.map((l) => (
        <SessionLine key={l.sessionId} sessionId={l.sessionId} label={`${l.purpose === 'refine' ? 'Refine' : ROLE_LABEL[l.purpose]}${l.skill ? ` · /${l.skill}` : ''}`} createdAt={l.createdAt} />
      ))}
    </section>
  );
}
