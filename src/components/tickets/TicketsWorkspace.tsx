/**
 * Work › Tickets: the first phase of the work. Tickets come from Linear; the person hones one, by
 * hand or with a skill in a separate session, then starts work on it in a session tied back to it.
 */
import { ChevronDown, ChevronRight, Ellipsis, LoaderCircle, Pencil, Plus, RefreshCw, Search } from 'lucide-react';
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
import { Markdown } from '../Markdown';
import { ListPane } from '../Sidebar';
import { ConnectLinear } from './ConnectLinear';
import { DescriptionEditor, hasDraft } from './DescriptionEditor';
import { Drafts } from './Drafts';
import { SessionLine } from '../SessionLine';
import { SkillButtons, type ChoosableSkill } from '../SkillChooser';
import { StatusMenu } from '../TicketStatus';
import { StartWork } from './StartWork';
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

  const showPanel = connected && !!ticket;
  return (
    <div className={`layout ${showPanel ? '' : 'inspector-hidden'}`} style={{ '--inspector-width': '372px' } as CSSProperties}>
      <ListPane>
        <TicketList />
      </ListPane>
      <main className="main">
        {drafts ? (
          <Drafts />
        ) : !conn ? (
          <div className="empty">
            <LoaderCircle size={18} className="spin" />
          </div>
        ) : !connected ? (
          <ConnectLinear />
        ) : !selected ? (
          <TicketsIntro />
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

function TicketsIntro() {
  const count = useStore((s) => s.tickets.list.length);
  return (
    <div className="empty">
      <h2>Prepare the work before it starts</h2>
      <p>Choose a ticket, hone it by hand or with a skill, then start work on it.</p>
      <p className="small" style={{ maxWidth: 440 }}>
        A ticket is what goes into the factory. The clearer it is, the less Claude has to guess. Each refining session and each work session stays linked to its ticket.
      </p>
      <button className="secondary bordered" onClick={() => newTicket()}>
        <Plus size={13} /> New ticket
      </button>
      {count ? null : <p className="small">Nothing is assigned to you? Look under Unassigned on the left.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ sidebar list

/** What has happened to a ticket in this project, from the sessions started from it. */
function phaseOf(links: TicketSessionLink[], ticketId: string): string | null {
  const own = links.filter((l) => l.ticketId === ticketId);
  if (own.some((l) => l.purpose === 'work')) return 'work started';
  if (own.some((l) => l.purpose === 'refine')) return 'refining';
  return null;
}

/** Whether the list also shows the statuses other than Todo and In Progress; remembered in this browser. */
const ALL_STATUSES = 'factory.ticketsAllStatuses';

function TicketList() {
  const t = useStore((s) => s.tickets);
  const [q, setQ] = useState(t.query);
  const [all, setAll] = useState(() => localStorage.getItem(ALL_STATUSES) === '1');
  const me = t.connection?.viewer?.id;
  const { first, rest } = useMemo(() => groupTickets(t.list, me), [t.list, me]);
  const others = rest.reduce((n, g) => n + g.tickets.length, 0);
  // A search looks for a ticket whatever its status.
  const searching = !!t.query.trim();
  const showOthers = all || searching;
  const toggle = () => {
    localStorage.setItem(ALL_STATUSES, all ? '0' : '1');
    setAll(!all);
  };
  useEffect(() => {
    if (q === t.query) return;
    const timer = setTimeout(() => void setTicketFilter({ query: q }), 350);
    return () => clearTimeout(timer);
  }, [q]);
  // Cleared from elsewhere, so that a ticket just created is not hidden.
  useEffect(() => setQ(t.query), [t.query]);
  const refresh = () => {
    void loadTickets();
    void loadTicketTeams();
  };
  const teamName = t.teams?.find((x) => x.key === t.team)?.name;
  const inTeam = teamName ? ` in ${teamName}` : '';
  const connected = t.connection?.status === 'connected';
  const source = connected ? `Linear · ${t.connection!.organization?.name ?? ''}` : t.connection?.status === 'rejected' ? 'Linear · key no longer accepted' : t.connection?.status === 'unreachable' ? 'Linear · not reachable' : 'Linear · not connected';

  return (
    <>
      <div className="ticket-source" title={connected ? `Signed in to Linear as ${t.connection!.viewer?.name}` : undefined}>
        <i className={`dot ${connected ? 'green' : t.connection?.status === 'disconnected' ? '' : 'amber'}`} />
        <span>{source}</span>
        {connected ? (
          <button className="icon-button" title="New ticket" aria-label="New ticket" onClick={() => newTicket()}>
            <Plus size={14} />
          </button>
        ) : null}
        {connected ? (
          <button className="icon-button" title="Refresh the list" aria-label="Refresh the list" disabled={t.loading} onClick={refresh}>
            <RefreshCw size={12} className={t.loading ? 'spin' : ''} />
          </button>
        ) : null}
        <TicketsMenu />
      </div>
      {connected ? (
        <section>
          <label className="ticket-search">
            <Search size={13} />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, or ENG-123" aria-label="Search tickets" spellCheck={false} />
          </label>
          {t.teams && t.teams.length > 1 ? (
            <select className="mini-select ticket-team" aria-label="Team" value={t.team} onChange={(e) => setTicketFilter({ team: e.target.value })}>
              <option value="">All teams</option>
              {t.teams.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
            </select>
          ) : null}
          <div className="flex between" style={{ margin: '12px 4px 7px 10px' }}>
            <p className="section-label" style={{ margin: 0 }}>
              Tickets
            </p>
            <div className="mini-tabs" role="tablist" aria-label="Whose tickets">
              {(['mine', 'unassigned'] as const).map((scope) => (
                <button key={scope} role="tab" aria-selected={t.scope === scope} className={t.scope === scope ? 'active' : ''} onClick={() => setTicketFilter({ scope })}>
                  {scope === 'mine' ? 'Mine' : 'Unassigned'}
                </button>
              ))}
            </div>
          </div>
          {t.error ? <p className="sidebar-note form-error">{t.error}</p> : null}
          {t.loaded && !t.error && t.list.length === 0 ? (
            <p className="sidebar-note">{t.query.trim() ? `No open ${t.scope === 'mine' ? 'tickets of yours' : 'unassigned tickets'}${inTeam} match “${t.query.trim()}”.` : t.scope === 'mine' ? `No open tickets${inTeam} are assigned to you.` : `No open tickets${inTeam} are unassigned.`}</p>
          ) : null}
          {t.loaded && !t.error && t.list.length > 0 && first.length === 0 && !searching ? <p className="sidebar-note">Nothing in Todo or In Progress{inTeam}.</p> : null}
          {first.map((g) => (
            <TicketGroupRows key={g.key} group={g} />
          ))}
          {t.moreToDo ? <p className="sidebar-note">The 50 most recently updated of these. Search to find others.</p> : null}
          {others && !searching ? (
            <button className="link ticket-see-more" aria-expanded={all} onClick={toggle} title={rest.map((g) => `${g.name}: ${g.tickets.length}`).join('\n')}>
              {all ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {all ? 'See less' : `See more · ${others}${t.more ? '+' : ''} in other statuses`}
            </button>
          ) : null}
          {showOthers ? rest.map((g) => <TicketGroupRows key={g.key} group={g} />) : null}
          {t.more && showOthers ? <p className="sidebar-note">Not all are listed, only the most recently updated. Search to find others.</p> : null}
        </section>
      ) : (
        <p className="sidebar-note">Connect Linear to see the tickets assigned to you.</p>
      )}
    </>
  );
}

/** The … at the top of the list. Drafts are not in Linear, so it is there without it too. */
function TicketsMenu() {
  const [open, setOpen] = useState(false);
  const count = useStore((s) => Object.values(s.newTicket.drafts).filter((d) => !isBlank(d)).length);
  return (
    <div className="menu-anchor">
      <button className="icon-button" title="More" aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ellipsis size={14} />
      </button>
      {open ? (
        <ul className="menu" role="menu" onMouseLeave={() => setOpen(false)}>
          <li>
            <button role="menuitem" onClick={() => (setOpen(false), showDrafts())}>
              <span>Drafts{count ? ` (${count})` : ''}</span>
              <span className="menu-hint">Tickets you started and have not created yet</span>
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}

function TicketGroupRows({ group }: { group: TicketGroup }) {
  const selected = useStore((s) => s.tickets.selected);
  const links = useStore((s) => s.tickets.links);
  return (
    <div className="ticket-group" role="group" aria-label={group.name}>
      <p className="ticket-group-head">
        <i className="status-dot" style={{ background: group.color }} /> {group.name} <span className="item-count">{group.tickets.length}</span>
      </p>
      {group.tickets.map((x) => (
        <TicketRow key={x.id} t={x} active={x.identifier === selected} phase={phaseOf(links, x.id) ?? (group.key === 'new' ? x.state.name : null)} />
      ))}
    </div>
  );
}

function TicketRow({ t, active, phase }: { t: TicketSummary; active: boolean; phase: string | null }) {
  return (
    <button className={`item ${active ? 'active' : ''}`} onClick={() => selectTicket(t.identifier)} title={`${t.identifier} ${t.title}`}>
      <span>
        <span className="item-title">{t.title}</span>
        <small className="small">
          {t.identifier}
          {phase ? ` · ${phase}` : ''}
        </small>
      </span>
    </button>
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
        <TicketComments ticket={ticket} />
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

export function TicketComments({ ticket }: { ticket: TicketDetail }) {
  if (!ticket.comments.length) return null;
  return (
    <section className="detail-section">
      <details className="ticket-comments">
        <summary>
          <h2>Comments ({ticket.comments.length})</h2>
        </summary>
        {ticket.comments.map((c) => (
          <div key={c.id} className="ticket-comment">
            <p className="small">
              <b>{c.author ?? 'Someone'}</b> · {relativeTime(Date.parse(c.createdAt)).toLowerCase()}
            </p>
            <Markdown text={c.body} linearImages />
          </div>
        ))}
      </details>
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
