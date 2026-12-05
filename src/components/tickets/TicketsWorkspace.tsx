/**
 * Work › Tickets: the first phase of the work. Tickets come from Linear; the person hones one, by
 * hand or with a skill in a separate session, then starts work on it in a session tied back to it.
 */
import { Diamond, LoaderCircle, Pencil, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { TicketDetail, TicketSessionLink, TicketSkill, TicketSummary } from '../../../shared/tickets';
import { api } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { relativeTime, sessionTitle } from '../../lib/format';
import {
  goToSession,
  loadLinearConnection,
  loadTickets,
  loadTicketSkills,
  presentStatus,
  refineTicket,
  selectTicket,
  setTicketFilter,
  setTicketSkills,
  toast,
  upsertTicket,
  useStore,
} from '../../lib/store';
import { Markdown } from '../Markdown';
import { Sidebar } from '../Sidebar';
import { ConnectLinear } from './ConnectLinear';
import { DescriptionEditor, hasDraft } from './DescriptionEditor';
import { StartWork } from './StartWork';

/** Skills offered to refine tickets until the person chooses: ones whose name or description is about tickets or specs. */
const SUGGEST = /\b(tickets?|specs?|linear|issue)\b/i;

function useTicket(identifier: string | null) {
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
  const loaded = useStore((s) => s.tickets.loaded);
  const projectId = useStore((s) => s.projectId);
  const connected = conn?.status === 'connected';
  const { ticket, error, reload, replace } = useTicket(connected ? selected : null);

  useEffect(() => {
    if (!conn) void loadLinearConnection();
  }, []);
  useEffect(() => {
    if (connected && !loaded) void loadTickets();
  }, [connected]);
  useEffect(() => {
    void loadTicketSkills();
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
      <Sidebar>
        <TicketList />
      </Sidebar>
      <main className="main">
        {!conn ? (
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

function TicketList() {
  const t = useStore((s) => s.tickets);
  const [q, setQ] = useState(t.query);
  useEffect(() => {
    if (q === t.query) return;
    const timer = setTimeout(() => setTicketFilter({ query: q }), 350);
    return () => clearTimeout(timer);
  }, [q]);
  const connected = t.connection?.status === 'connected';
  const source = connected ? `Linear · ${t.connection!.organization?.name ?? ''}` : t.connection?.status === 'rejected' ? 'Linear · key no longer accepted' : t.connection?.status === 'unreachable' ? 'Linear · not reachable' : 'Linear · not connected';

  return (
    <>
      <div className="ticket-source" title={connected ? `Signed in to Linear as ${t.connection!.viewer?.name}` : undefined}>
        <i className={`dot ${connected ? 'green' : t.connection?.status === 'disconnected' ? '' : 'amber'}`} />
        <span>{source}</span>
        {connected ? (
          <button className="icon-button" title="Refresh the list" aria-label="Refresh the list" disabled={t.loading} onClick={() => void loadTickets()}>
            <RefreshCw size={12} className={t.loading ? 'spin' : ''} />
          </button>
        ) : null}
      </div>
      {connected ? (
        <section>
          <label className="ticket-search">
            <Search size={13} />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, or ENG-123" aria-label="Search tickets" spellCheck={false} />
          </label>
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
            <p className="sidebar-note">{t.query.trim() ? `No open ${t.scope === 'mine' ? 'tickets of yours' : 'unassigned tickets'} match “${t.query.trim()}”.` : t.scope === 'mine' ? 'No open tickets are assigned to you.' : 'No open tickets are unassigned.'}</p>
          ) : null}
          {t.list.map((x) => (
            <TicketRow key={x.id} t={x} active={x.identifier === t.selected} phase={phaseOf(t.links, x.id)} />
          ))}
          {t.more ? <p className="sidebar-note">The 50 most recently updated. Search to find others.</p> : null}
        </section>
      ) : (
        <p className="sidebar-note">Connect Linear to see the tickets assigned to you.</p>
      )}
    </>
  );
}

function TicketRow({ t, active, phase }: { t: TicketSummary; active: boolean; phase: string | null }) {
  return (
    <button className={`item ${active ? 'active' : ''}`} onClick={() => selectTicket(t.identifier)} title={`${t.identifier} ${t.title}`}>
      <i className="status-dot" style={{ background: t.state.color }} aria-label={t.state.name} />
      <span>
        <span className="item-title">{t.title}</span>
        <small className="small">
          {t.identifier} · {t.state.name}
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
        <h1 className="ticket-title">{ticket.title}</h1>
        <div className="ticket-facts">
          <span className="ticket-fact">
            <i className="status-dot" style={{ background: ticket.state.color }} /> {ticket.state.name}
          </span>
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

        {ticket.children.length ? (
          <section className="detail-section">
            <h2>Sub-issues</h2>
            {ticket.children.map((c) => (
              <button key={c.identifier} className="statusline" onClick={() => selectTicket(c.identifier)}>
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
        ) : null}

        {ticket.comments.length ? (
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
        ) : null}
      </article>
    </div>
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
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const chosen = useMemo(() => (pref ? skills.filter((s) => pref.includes(s.name)) : skills.filter((s) => SUGGEST.test(`${s.name} ${s.description}`))), [pref, skills]);

  async function refine(skill: string) {
    setBusy(skill);
    try {
      await refineTicket(ticket.identifier, skill);
    } catch (err) {
      toast((err as Error).message, 'error');
      setBusy(null);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h3>Refine with a skill</h3>
        <button className="link" onClick={() => setChoosing(!choosing)}>
          {choosing ? 'Done' : 'Choose skills'}
        </button>
      </div>
      <p className="small">Each starts its own session, in Plan mode, with this ticket. Claude reviews it and proposes changes; nothing changes until you say so.</p>
      {chosen.length ? (
        <div className="skill-buttons">
          {chosen.map((s) => (
            <button key={s.name} className="skill-button" title={s.description} disabled={!!busy} onClick={() => void refine(s.name)}>
              {busy === s.name ? <LoaderCircle size={12} className="spin" /> : <Diamond size={12} />} {s.name}
            </button>
          ))}
        </div>
      ) : !choosing ? (
        <p className="small">
          No skills chosen.{' '}
          <button className="link" onClick={() => setChoosing(true)}>
            Choose the skills
          </button>{' '}
          that review or improve tickets.
        </p>
      ) : null}
      {!pref && chosen.length && !choosing ? <p className="card-note">Suggested because they mention tickets, specs or Linear.</p> : null}
      {choosing ? <SkillChooser skills={skills} chosen={chosen.map((s) => s.name)} /> : null}
    </section>
  );
}

function SkillChooser({ skills, chosen }: { skills: TicketSkill[]; chosen: string[] }) {
  if (!skills.length) return <p className="small">This project has no skills you can start. Skills live in .claude/skills, in the project or in your home folder.</p>;
  const toggle = (name: string, on: boolean) => void setTicketSkills(on ? [...chosen, name] : chosen.filter((n) => n !== name)).catch((err) => toast(err.message, 'error'));
  return (
    <div className="skill-chooser">
      {skills.map((s) => (
        <label key={s.name} className="skill-option">
          <input type="checkbox" checked={chosen.includes(s.name)} onChange={(e) => toggle(s.name, e.target.checked)} />
          <span>
            <span className="skill-option-name">/{s.name}</span>
            <small className="small">{s.description || s.scopeLabel}</small>
          </span>
        </label>
      ))}
    </div>
  );
}

function TicketSessions({ ticket }: { ticket: TicketDetail }) {
  const all = useStore((s) => s.tickets.links);
  const links = useMemo(() => all.filter((l) => l.ticketId === ticket.id), [all, ticket.id]);
  const statuses = useStore((s) => s.statuses);
  const listed = useStore((s) => s.sessions);
  return (
    <section className="card">
      <h3>Sessions</h3>
      {links.length === 0 ? <p className="small">None yet in this project. Refining and starting work each create one, linked here.</p> : null}
      {links.map((l) => {
        const st = statuses[l.sessionId];
        const p = presentStatus(st?.status ?? 'idle', st?.attention ?? null, st?.background);
        const title = sessionTitle(listed.find((x) => x.sessionId === l.sessionId)?.title, st?.title);
        return (
          <button key={l.sessionId} className="statusline" onClick={() => void goToSession(l.sessionId)} title={title}>
            <span className="label">
              <span className="flex">
                <i className={`status-dot ${p.tone}`} /> {l.purpose === 'refine' ? 'Refine' : 'Work'}
                {l.skill ? ` · /${l.skill}` : ''}
              </span>
              <span className="detail">
                {p.label} · started {relativeTime(Date.parse(l.createdAt)).toLowerCase()}
              </span>
            </span>
            <span className="value">Open ↗</span>
          </button>
        );
      })}
    </section>
  );
}
