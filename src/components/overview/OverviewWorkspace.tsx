import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  Flag,
  GitMerge,
  GitPullRequest,
  LoaderCircle,
  MessageSquare,
  Play,
  RefreshCw,
  SquareTerminal,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { TicketSummary } from '../../../shared/tickets';
import { reviewNextStep, workSessionOf, type WorkItemListed } from '../../../shared/work';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { useReviewStatus } from '../../lib/useReviewStatus';
import {
  ACTIVITY_LABEL,
  activity,
  board,
  checkCounts,
  dayLabel,
  kindLabel,
  nowGroups,
  prNews,
  sessionRows,
  type ActivityEntry,
  type ActivityTarget,
  type PrNews,
  type SessionRow,
} from '../../lib/overview';
import {
  getState,
  goToObservation,
  goToSession,
  hiddenAuthors,
  isUnread,
  loadOverview,
  openInPrs,
  openReview,
  openWork,
  openTicket,
  pollPrs,
  presentStatus,
  setShowMerged,
  showList,
  useStore,
  type WorkList,
} from '../../lib/store';
import { ReviewState } from '../prs/PrsWorkspace';
import { StatusDot } from '../StatusDot';

/** Cards per lane before "N more". */
const PER_LANE = 6;

/**
 * The Overview: where everything stands, without clicking around. Needs you, running and new (Now),
 * what happened lately (Activity), and each piece of work by phase (the board). Every row opens the
 * place to act on it.
 */
export function OverviewWorkspace() {
  useClock();
  const projectId = useStore((s) => s.projectId)!;
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const statuses = useStore((s) => s.statuses);
  const listed = useStore((s) => s.overview.sessions);
  const kinds = useStore((s) => s.kinds);
  const seen = useStore((s) => s.seen);
  const items = useStore((s) => s.work.items);
  const prActivity = useStore((s) => s.prs.activity);
  const hidden = useStore(hiddenAuthors);
  const observations = useStore((s) => s.improve.observations);
  const tickets = useStore((s) => s.overview.tickets);
  const readAt = useStore((s) => s.overview.readAt);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadOverview();
  }, [projectId]);
  useReviewStatus();

  const rows = useMemo(() => sessionRows(projectId, statuses, listed ?? [], kinds), [projectId, statuses, listed, kinds]);
  const news = useMemo(() => prNews(items, prActivity, hidden), [items, prActivity, hidden]);
  // `seen` changes what is unread; isUnread reads it from the store.
  const now = useMemo(() => nowGroups(rows, (id) => isUnread(getState(), id), news), [rows, news, seen]);
  const work = useMemo(() => board(items, tickets), [items, tickets]);
  const feed = useMemo(() => activity({ items, prActivity, hidden, observations, sessions: rows }), [items, prActivity, hidden, observations, rows]);

  const refresh = async () => {
    setBusy(true);
    pollPrs();
    await loadOverview().finally(() => setBusy(false));
  };

  return (
    <main className="main overview">
      <div className="overview-scroll">
        <div className="overview-inner">
          <header className="ov-head">
            <div>
              <h1>Overview</h1>
              <p className="small" title={project?.path}>
                {project?.name}
              </p>
            </div>
            <button className="ov-refresh" onClick={() => void refresh()} disabled={busy} title="Read everything again">
              {busy ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}
              {readAt ? `Updated ${relativeTime(readAt).toLowerCase()}` : 'Reading…'}
            </button>
          </header>

          <div className="ov-tiles">
            <Tile n={now.needsYou.length} label="Need you" tone={now.needsYou.length ? 'amber' : undefined} target="ov-now" />
            <Tile n={now.running.length} label="Running" tone={now.running.length ? 'green' : undefined} target="ov-now" />
            <Tile n={now.fresh.length + now.prNews.length} label="New" tone={now.fresh.length + now.prNews.length ? 'blue' : undefined} target="ov-now" />
            <span className="ov-tiles-gap" />
            <Tile n={work.inWork.length} label="In work" target="ov-board" />
            <Tile n={work.inReview.length} label="In review" target="ov-board" />
            <Tile n={work.prs.length} label="Pull requests" target="ov-board" />
          </div>

          <div className="ov-columns">
            <div className="ov-main">
              <NowCard needsYou={now.needsYou} running={now.running} fresh={now.fresh} prs={now.prNews} loading={listed === null} />

              <section className="ov-section" id="ov-board">
                <div className="ov-section-head">
                  <h2>Where the work stands</h2>
                  {work.mergedThisWeek.length ? (
                    <button className="link-button" onClick={() => (showList('prs'), setShowMerged(true))}>
                      <GitMerge size={13} /> {work.mergedThisWeek.length} merged this week
                    </button>
                  ) : null}
                </div>
                {/* In flight first, closest to done last; then what is next. */}
                <Lane title="In work" list="sessions" items={work.inWork} empty="Nothing in work. Start work on a ticket, or a new session.">
                  {(i) => <InWorkCard key={i.id} item={i} rows={rows} />}
                </Lane>
                <Lane title="In review" list="review" items={work.inReview} empty="Nothing in review. Choose Start Review in a session when its work is done.">
                  {(i) => <ReviewCard key={i.id} item={i} />}
                </Lane>
                {/* Only when there is any: nothing here asks for the person. */}
                {work.waiting.length ? (
                  <Lane title="Waiting for confirmation" list="review" items={work.waiting} empty="">
                    {(i) => <WaitingItemCard key={i.id} item={i} />}
                  </Lane>
                ) : null}
                <Lane title="Pull requests" list="prs" items={work.prs} empty="No pull requests open.">
                  {(i) => <PrCard key={i.id} item={i} />}
                </Lane>
                <TicketLane tickets={work.upNext} />
              </section>

              <SystemStrip />
            </div>
            <ActivityCard feed={feed} loading={listed === null} />
          </div>
        </div>
      </div>
    </main>
  );
}

// ------------------------------------------------------------------ tiles

function Tile({ n, label, tone, target }: { n: number; label: string; tone?: 'amber' | 'green' | 'blue'; target: string }) {
  return (
    <button className={`ov-tile ${tone ?? ''} ${n === 0 ? 'zero' : ''}`} onClick={() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
      <span className="ov-tile-n">{n}</span>
      <span className="ov-tile-label">
        {/* Green is the Running tile's: sessions at work show Claude Code's spinner. */}
        {tone ? <StatusDot tone={tone === 'green' ? 'working' : tone} /> : null}
        {label}
      </span>
    </button>
  );
}

// ------------------------------------------------------------------ now

function NowCard({ needsYou, running, fresh, prs, loading }: { needsYou: SessionRow[]; running: SessionRow[]; fresh: SessionRow[]; prs: PrNews[]; loading: boolean }) {
  const calm = !needsYou.length && !running.length && !fresh.length && !prs.length;
  return (
    <section className="ov-card ov-now" id="ov-now">
      <h2>Now</h2>
      {needsYou.length ? (
        <Group label="Needs you" tone="amber">
          {needsYou.map((r) => (
            <NowRow key={r.sessionId} r={r} />
          ))}
        </Group>
      ) : null}
      {running.length ? (
        <Group label="Running">
          {running.map((r) => (
            <NowRow key={r.sessionId} r={r} />
          ))}
        </Group>
      ) : null}
      {fresh.length || prs.length ? (
        <Group label="New since you looked">
          {prs.map((p) => (
            <Row key={p.item.id} icon={<MessageSquare size={14} className="ov-blue" />} title={`${p.count} new comment${p.count === 1 ? '' : 's'} on #${p.item.pr?.number ?? ''}`} detail={[p.item.ticket?.identifier, p.item.title].filter(Boolean).join(' · ')} time={p.at} onClick={() => openInPrs(p.item.id)} />
          ))}
          {fresh.map((r) => (
            <NowRow key={r.sessionId} r={r} unread />
          ))}
        </Group>
      ) : null}
      {calm ? (
        loading ? (
          <p className="ov-calm">
            <LoaderCircle size={14} className="spin" />
          </p>
        ) : (
          <p className="ov-calm">
            <CircleCheck size={18} />
            <span>
              <b>All quiet.</b> Nothing is running and nothing needs you.
            </span>
          </p>
        )
      ) : null}
    </section>
  );
}

function Group({ label, tone, children }: { label: string; tone?: 'amber'; children: ReactNode }) {
  return (
    <div className={`ov-group ${tone ?? ''}`}>
      <p className="ov-group-label">{label}</p>
      {children}
    </div>
  );
}

function NowRow({ r, unread = false }: { r: SessionRow; unread?: boolean }) {
  const p = presentStatus(r.status, r.attention, r.background);
  const tone = unread && (p.tone === 'gray' || p.tone === 'green') ? 'blue' : p.tone;
  const what =
    p.label === 'In the background' && r.background > 1 ? `${r.background} tasks in the background` : unread && (p.label === 'Idle' || p.label === 'Completed') ? 'Finished' : p.label;
  return (
    <Row
      icon={<StatusDot tone={tone} />}
      title={r.title}
      detail={[what, kindLabel(r), r.checkout?.name].filter(Boolean).join(' · ')}
      time={r.at}
      tone={r.attention ? (r.attention === 'abnormality' ? 'red' : 'amber') : undefined}
      onClick={() => void goToSession(r.sessionId)}
    />
  );
}

function Row({ icon, title, detail, time, tone, onClick }: { icon: ReactNode; title: string; detail?: string; time?: number; tone?: 'amber' | 'red'; onClick: () => void }) {
  return (
    <button className={`ov-row ${tone ?? ''}`} onClick={onClick} title={title}>
      <span className="ov-row-icon">{icon}</span>
      <span className="ov-row-text">
        <span className="ov-row-title">{title}</span>
        {detail ? <span className="ov-row-detail">{detail}</span> : null}
      </span>
      {time ? <span className="ov-row-time">{relativeTime(time)}</span> : null}
    </button>
  );
}

// ------------------------------------------------------------------ activity

const ACTIVITY_ICON: Record<ActivityEntry['type'], LucideIcon> = {
  run: SquareTerminal,
  phase: ArrowRight,
  check: Play,
  finding: TriangleAlert,
  review: GitPullRequest,
  comments: MessageSquare,
  observation: Flag,
};

function go(t: ActivityTarget) {
  if (t.kind === 'session') return void goToSession(t.sessionId);
  if (t.kind === 'observation') return goToObservation(t.id);
  // Done work with a pull request is listed in PRs; other work where it is looked at (closed straight from Work: its session).
  const done = t.item.phase === 'done' && getState().work.items.find((x) => x.id === t.item.id);
  return done && done.pr?.url ? openInPrs(done.id) : openWork(t.item);
}

function ActivityCard({ feed, loading }: { feed: ActivityEntry[]; loading: boolean }) {
  const days: { label: string; entries: ActivityEntry[] }[] = [];
  for (const e of feed) {
    const label = dayLabel(e.at);
    if (days.at(-1)?.label !== label) days.push({ label, entries: [] });
    days.at(-1)!.entries.push(e);
  }
  return (
    <section className="ov-card ov-activity">
      <h2>Activity</h2>
      <div className="ov-activity-scroll">
        {feed.length === 0 ? <p className="ov-empty">{loading ? <LoaderCircle size={14} className="spin" /> : 'Nothing has happened in this project yet.'}</p> : null}
        {days.map((d) => (
          <div key={d.label} className="ov-day">
            <p className="ov-group-label">{d.label}</p>
            {d.entries.map((e) => {
              const Icon = ACTIVITY_ICON[e.type];
              return (
                <button key={e.key} className="ov-event" onClick={() => go(e.target)} title={e.title}>
                  <span className={`ov-badge ${e.tone ?? (e.type === 'phase' ? 'blue' : '')}`}>
                    <Icon size={15} />
                  </span>
                  <span className="ov-row-text">
                    <span className="ov-row-title">{e.title}</span>
                    <span className="ov-row-detail">
                      <b className="ov-type">{ACTIVITY_LABEL[e.type]}</b>
                      {e.detail ? ` · ${e.detail}` : null}
                    </span>
                  </span>
                  <span className="ov-row-time">{new Date(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ the board

const LIST_NAME: Record<WorkList, string> = { tickets: 'Tickets', sessions: 'Sessions', review: 'Review', prs: 'PRs', monitor: 'Monitor' };

function LaneHead({ title, count, list }: { title: string; count: number | null; list: WorkList }) {
  return (
    <button className="ov-lane-head" onClick={() => showList(list)} title={`Open ${LIST_NAME[list]}`}>
      <span>{title}</span>
      <span className="ov-count">{count ?? '—'}</span>
      <ChevronRight size={13} className="ov-lane-chevron" />
    </button>
  );
}

/** One phase of the work: its cards, at most PER_LANE, then "N more" to its list. */
function Lane({ title, list, items, empty, children }: { title: string; list: WorkList; items: WorkItemListed[]; empty: string; children: (i: WorkItemListed) => ReactNode }) {
  return (
    <div className="ov-lane">
      <LaneHead title={title} count={items.length} list={list} />
      {items.length === 0 ? <p className="ov-empty">{empty}</p> : <div className="ov-cards">{items.slice(0, PER_LANE).map(children)}</div>}
      <More n={items.length - PER_LANE} list={list} />
    </div>
  );
}

function More({ n, list, label }: { n: number; list: WorkList; label?: string }) {
  return n > 0 || label ? (
    <button className="link-button ov-more" onClick={() => showList(list)}>
      {label ?? `${n} more`} →
    </button>
  ) : null;
}

function Card({ ticket, title, children, onClick }: { ticket?: string; title: string; children?: ReactNode; onClick: () => void }) {
  return (
    <button className="ov-item" onClick={onClick} title={title}>
      {ticket ? <span className="ov-item-id">{ticket}</span> : null}
      <span className="ov-item-title">{title}</span>
      {children ? <span className="ov-item-facts">{children}</span> : null}
    </button>
  );
}

/** Up next: tickets assigned to the person with no work yet. Unknown while Linear is not connected or not read (O4). */
function TicketLane({ tickets }: { tickets: TicketSummary[] | null }) {
  const connection = useStore((s) => s.tickets.connection);
  const error = useStore((s) => s.overview.ticketsError);
  const more = useStore((s) => s.overview.ticketsMore);
  return (
    <div className="ov-lane">
      <LaneHead title="Up next" count={tickets ? tickets.length : null} list="tickets" />
      {tickets === null ? (
        connection && connection.status !== 'connected' ? (
          <button className="ov-empty link-button" onClick={() => showList('tickets')}>
            Connect Linear to see the tickets assigned to you →
          </button>
        ) : error ? (
          <p className="ov-empty form-error">{error}</p>
        ) : (
          <p className="ov-empty">
            <LoaderCircle size={13} className="spin" />
          </p>
        )
      ) : tickets.length === 0 ? (
        <p className="ov-empty">No open tickets assigned to you that are waiting for work.</p>
      ) : (
        <div className="ov-cards">
          {tickets.slice(0, PER_LANE).map((t) => (
            <Card key={t.id} ticket={t.identifier} title={t.title} onClick={() => openTicket(t.identifier)}>
              <span className="ov-fact">
                <i className="status-dot" style={{ background: t.state.color }} /> {t.state.name}
              </span>
              {t.priority ? <span className="ov-fact muted">{t.priorityLabel}</span> : null}
            </Card>
          ))}
        </div>
      )}
      {tickets ? <More n={tickets.length - PER_LANE} list="tickets" label={more && tickets.length <= PER_LANE ? 'More' : undefined} /> : null}
    </div>
  );
}

function InWorkCard({ item, rows }: { item: WorkItemListed; rows: SessionRow[] }) {
  const ws = workSessionOf(item);
  const row = ws ? rows.find((r) => r.sessionId === ws.sessionId) : undefined;
  const p = row ? presentStatus(row.status, row.attention, row.background) : null;
  return (
    <Card ticket={item.ticket?.identifier} title={item.title} onClick={() => openWork(item)}>
      {p ? (
        <span className="ov-fact">
          <StatusDot tone={p.tone} /> {p.label}
        </span>
      ) : null}
      <span className="ov-fact muted">{relativeTime(row?.at || Date.parse(item.updatedAt))}</span>
    </Card>
  );
}

function WaitingItemCard({ item }: { item: WorkItemListed }) {
  return (
    <Card ticket={item.ticket?.identifier} title={item.title} onClick={() => openReview(item.id)}>
      <span className="ov-fact muted">{relativeTime(Date.parse(item.waiting!.since))}</span>
      <span className="ov-fact ov-waiting-on">{item.waiting!.on}</span>
    </Card>
  );
}

/** Work in Review: its next step first (shared/work.ts reviewNextStep), then how its checks came out. */
function ReviewCard({ item }: { item: WorkItemListed }) {
  const status = useStore((s) => s.reviewStatus[item.id]);
  const next = reviewNextStep(item, status);
  const c = checkCounts(item, status);
  return (
    <Card ticket={item.ticket?.identifier} title={item.title} onClick={() => openReview(item.id)}>
      {next ? <span className={`ov-fact ${next.tone ? `ov-${next.tone}` : ''}`}>{next.label}</span> : null}
      {item.checks.length === 0 ? <span className="ov-fact muted">No checks yet</span> : null}
      {c.passed ? <span className="ov-fact ov-green">✓ {c.passed} passed</span> : null}
      {c.issues ? <span className="ov-fact ov-amber">⚠ {c.issues} with open fixes</span> : null}
    </Card>
  );
}

function PrCard({ item }: { item: WorkItemListed }) {
  const a = useStore((s) => s.prs.activity[item.id]);
  const error = useStore((s) => s.prs.errors[item.id]);
  const fresh = useStore((s) => prNews([item], s.prs.activity, hiddenAuthors(s))[0]?.count ?? 0);
  return (
    <Card ticket={item.pr?.number ? `#${item.pr.number}${item.ticket ? ` · ${item.ticket.identifier}` : ''}` : item.ticket?.identifier} title={item.title} onClick={() => openInPrs(item.id)}>
      {!a ? <span className="ov-fact muted">{error ? 'Could not read it from GitHub' : 'Reading from GitHub…'}</span> : null}
      {a?.pr.isDraft ? <span className="ov-fact muted">Draft</span> : null}
      {a && !a.pr.isDraft ? (
        <span className="ov-fact">
          <ReviewState pr={a.pr} />
        </span>
      ) : null}
      {fresh ? (
        <span className="ov-fact ov-blue">
          {fresh} new comment{fresh === 1 ? '' : 's'}
        </span>
      ) : null}
      {a?.unpushed ? (
        <span className="ov-fact ov-amber">
          {a.unpushed} commit{a.unpushed === 1 ? '' : 's'} not pushed
        </span>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------ system

function SystemStrip() {
  const version = useStore((s) => s.claudeVersion);
  const auth = useStore((s) => s.claudeAuth);
  const linear = useStore((s) => s.tickets.connection);
  const open = useStore((s) => s.improve.observations.filter((o) => o.status !== 'closed').length);
  const improveLoaded = useStore((s) => s.improve.loaded);
  const skills = useStore((s) => s.system.inventory?.artifacts.filter((a) => (a.kind === 'skill' || a.kind === 'command') && !a.provider).length);
  const cli = version ? version.replace(/\s*\(Claude Code\)/, '') : null;
  return (
    <footer className="ov-system">
      <span className="ov-pill">
        <i className={`status-dot ${cli ? (auth?.loggedIn === false ? 'amber' : 'green') : 'red'}`} />
        Claude Code {cli ? `${cli} · ${auth == null ? 'sign-in unknown' : auth.loggedIn ? 'signed in' : 'not signed in'}` : 'not found'}
      </span>
      <button className="ov-pill" onClick={() => showList('tickets')}>
        <i className={`status-dot ${linear?.status === 'connected' ? 'green' : linear ? 'amber' : ''}`} />
        Linear {linear ? (linear.status === 'connected' ? `· ${linear.viewer?.name ?? 'connected'}` : `· ${linear.status}`) : ''}
      </button>
      {improveLoaded ? (
        <button className="ov-pill" onClick={() => showList('improve')}>
          <Flag size={12} /> {open} open observation{open === 1 ? '' : 's'}
        </button>
      ) : null}
      {skills !== undefined ? (
        <button className="ov-pill" onClick={() => showList('skills')}>
          {skills} skill{skills === 1 ? '' : 's'} and commands
        </button>
      ) : null}
    </footer>
  );
}
