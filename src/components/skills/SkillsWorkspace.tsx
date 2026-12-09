/**
 * Skills (docs/plans/skill-tiers.md §4): what helps Claude Code work in this project, in three tiers side
 * by side. Personal: on this Mac, every project. Experimental: this project, not committed. Project:
 * committed. A card moves by dragging it to another column, or with its Move to… menu; a sheet says what
 * will happen first. Moves to or from Project go to Review on a branch of their own.
 */
import { ChevronLeft, GitPullRequest, LoaderCircle, MoreHorizontal, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { INVOCATION_HINT, INVOCATION_LABEL } from '../../../shared/system';
import { KIND_FILTERS, TIER_HINT, TIER_KIND_LABEL, TIER_LABEL, TIER_SCOPE, TIERS, type Tier, type TierItem } from '../../../shared/skills';
import { relativeTime } from '../../lib/format';
import { keepSkillExperimental, loadSkills, moveSkill, openAddSkill, openReview, previewSkillMove, selectSkill, setSkillFilter, toast, useStore, type MovePreview } from '../../lib/store';
import { AddSkillSheet } from './AddSkillSheet';
import { SkillPage } from './SkillPage';

const PROVIDER = { anthropic: 'from Anthropic (claude.ai)', plugin: 'bundled in plugins', organization: 'from your organization' } as const;

export function SkillsWorkspace() {
  const sk = useStore((s) => s.skills);
  const board = sk.board;
  const [dragging, setDragging] = useState<TierItem | null>(null);
  const [moving, setMoving] = useState<{ item: TierItem; to: Tier } | null>(null);

  useEffect(() => {
    if (!board && !sk.loading) void loadSkills();
  }, []);

  const items = useMemo(() => (board?.items ?? []).filter((i) => sk.filter === 'all' || i.kind === sk.filter), [board, sk.filter]);
  const selected = sk.selected ? board?.items.find((i) => i.id === sk.selected) : undefined;

  if (sk.selected) {
    return (
      <>
        <SkillPage item={selected} loading={sk.loading} onMove={(to) => selected && setMoving({ item: selected, to })} />
        {moving ? <MoveSheet {...moving} onClose={() => setMoving(null)} /> : null}
      </>
    );
  }

  const provided = board ? (Object.keys(PROVIDER) as (keyof typeof PROVIDER)[]).filter((k) => board.provided[k]).map((k) => `${board.provided[k]} ${PROVIDER[k]}`) : [];
  return (
    <main className="main overview index skills-page">
      <div className="overview-scroll">
        <div className="overview-inner">
          <header className="ov-head">
            <div>
              <h1>Skills</h1>
              <p className="small index-lead">What Claude Code can use here: yours on this Mac, what you are trying in this project, and what the project shares.</p>
            </div>
            <div className="index-actions">
              <button className="icon-button" title="Read again" aria-label="Read again" onClick={() => void loadSkills(true)}>
                {sk.loading ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
              </button>
              <button className="primary" onClick={() => openAddSkill(null)}>
                <Plus size={14} strokeWidth={2.2} /> Add…
              </button>
            </div>
          </header>
          <div className="index-filters">
            <div className="mini-tabs" role="tablist" aria-label="Which kinds">
              {KIND_FILTERS.map((f) => (
                <button key={f.id} role="tab" aria-selected={sk.filter === f.id} className={sk.filter === f.id ? 'active' : ''} onClick={() => setSkillFilter(f.id)}>
                  {f.label}
                </button>
              ))}
            </div>
            {board ? <span className="small">Read {relativeTime(Date.parse(board.readAt)).toLowerCase()}</span> : null}
          </div>
          {sk.error ? <p className="form-error">{sk.error}</p> : null}
          {board?.folderBranch ? (
            <p className="notice">
              The project folder is on <code>{board.folderBranch}</code>, not <code>{board.base}</code>. Project shows what is committed there.
            </p>
          ) : null}
          {board && !board.isRepo ? <p className="notice">This project is not a git repository, so nothing can be kept out of it or go through Review. Its items are shown under Project.</p> : null}

          <div className="tiers">
            {TIERS.map((tier) => {
              const list = items.filter((i) => i.tier === tier);
              const pendingHere = items.filter((i) => i.pending?.to === tier);
              const canDrop = !!dragging && dragging.tier !== tier && !!dragging.moves.find((m) => m.to === tier)?.allowed;
              const over = (e: DragEvent) => canDrop && e.preventDefault();
              return (
                <section
                  key={tier}
                  className={`tier ${dragging ? (canDrop ? 'can-drop' : dragging.tier === tier ? '' : 'no-drop') : ''}`}
                  aria-label={TIER_LABEL[tier]}
                  onDragOver={over}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragging && canDrop) setMoving({ item: dragging, to: tier });
                    setDragging(null);
                  }}
                >
                  <header className="tier-head">
                    <div>
                      <h2>
                        {TIER_LABEL[tier]} <span className="tier-scope">{TIER_SCOPE[tier]}</span>
                      </h2>
                      <p className="small">{TIER_HINT[tier]}</p>
                    </div>
                    <button className="icon-button" title={`Add to ${TIER_LABEL[tier]}`} aria-label={`Add to ${TIER_LABEL[tier]}`} onClick={() => openAddSkill(tier)}>
                      <Plus size={15} />
                    </button>
                  </header>
                  {!board && sk.loading ? <p className="small tier-empty">Reading…</p> : null}
                  {board && list.length === 0 && pendingHere.length === 0 ? <p className="small tier-empty">{EMPTY[tier]}</p> : null}
                  {list.map((i) => (
                    <Card key={i.id} item={i} onDragStart={() => setDragging(i)} onDragEnd={() => setDragging(null)} onMove={(to) => setMoving({ item: i, to })} />
                  ))}
                  {pendingHere.map((i) => (
                    <button key={`pending-${i.id}`} className="tier-card pending" onClick={() => openReview(i.pending!.workItemId)} title="Open it in Review">
                      <span className="tier-card-name">{i.name}</span>
                      <span className="small">
                        <GitPullRequest size={11} /> In Review: {i.pending!.title}
                      </span>
                    </button>
                  ))}
                </section>
              );
            })}
          </div>

          {provided.length ? <p className="small provided-note">Also available, and not moved here: {provided.join(' · ')}.</p> : null}
          <p className="small provided-note">Vactory’s sessions in worktrees get this project folder’s skills, commands and agents too, including the Experimental ones. A session started in a worktree from a terminal does not.</p>
        </div>
      </div>
      {moving ? <MoveSheet {...moving} onClose={() => setMoving(null)} /> : null}
      {sk.adding ? <AddSkillSheet /> : null}
    </main>
  );
}

const EMPTY: Record<Tier, string> = {
  personal: 'Nothing of your own on this Mac yet.',
  experimental: 'Nothing being tried here. Add something, or move a Personal item here to try it in this project only.',
  project: 'Nothing committed in the project yet.',
};

function Card({ item, onDragStart, onDragEnd, onMove }: { item: TierItem; onDragStart: () => void; onDragEnd: () => void; onMove: (to: Tier) => void }) {
  const movable = item.moves.some((m) => m.allowed);
  return (
    <div
      className={`tier-card ${item.pending ? 'is-pending' : ''}`}
      draggable={movable}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', item.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      <button className="tier-card-open" onClick={() => selectSkill(item.id)} title="Open">
        <span className="tier-card-name">
          {item.name}
          <span className="artifact-kind">{TIER_KIND_LABEL[item.kind]}</span>
          {item.invocation ? (
            <span className={`invocation ${item.invocation}`} title={INVOCATION_HINT[item.invocation]}>
              {INVOCATION_LABEL[item.invocation]}
            </span>
          ) : null}
        </span>
        {item.description ? <span className="tier-card-desc">{item.description}</span> : null}
        <Facts item={item} />
      </button>
      <Badges item={item} />
      <MoveMenu item={item} onMove={onMove} />
    </div>
  );
}

export function Facts({ item }: { item: TierItem }) {
  const facts: string[] = [];
  if (item.plugin) {
    if (item.plugin.version) facts.push(`v${item.plugin.version}`);
    facts.push(...item.plugin.contents);
    if (!item.plugin.enabled) facts.push('turned off');
    if (!item.plugin.installed) facts.push('not installed on this Mac');
  }
  return facts.length ? <span className="tier-card-facts">{facts.join(' · ')}</span> : null;
}

export function Badges({ item }: { item: TierItem }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="tier-badges">
      {item.notIgnored ? (
        <span className="tier-badge amber" title="It is neither committed nor ignored: the next commit of everything would include it">
          Not ignored
          <button
            className="link"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void keepSkillExperimental(item.id)
                .catch((e) => toast(e.message, 'error'))
                .finally(() => setBusy(false));
            }}
          >
            Keep experimental
          </button>
        </span>
      ) : null}
      {item.pending ? (
        <button className="tier-badge blue" onClick={() => openReview(item.pending!.workItemId)} title={item.pending.title}>
          <GitPullRequest size={11} /> In Review → {TIER_LABEL[item.pending.to]}
        </button>
      ) : null}
      {item.changed ? <span className="tier-badge" title="Committed, with changes in the project folder that are not">Changed</span> : null}
      {item.sameName ? (
        <span className="tier-badge" title={`A ${item.sameName.kind} in ${TIER_LABEL[item.sameName.tier]} has the same name`}>
          {item.sameName.wins === 'other' ? `Hidden by ${TIER_LABEL[item.sameName.tier]}` : item.sameName.wins === 'this' ? `Hides the ${TIER_LABEL[item.sameName.tier]} one` : `Same name in ${TIER_LABEL[item.sameName.tier]}`}
        </span>
      ) : null}
    </div>
  );
}

export function MoveMenu({ item, onMove, label }: { item: TierItem; onMove: (to: Tier) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu-anchor tier-card-menu">
      <button className={label ? 'secondary bordered' : 'icon-button'} aria-label={`Move ${item.name} to…`} title="Move to…" onClick={() => setOpen(!open)}>
        {label ?? <MoreHorizontal size={15} />}
      </button>
      {open ? (
        <ul className="menu" role="menu" onMouseLeave={() => setOpen(false)}>
          {item.moves.map((m) => (
            <li key={m.to}>
              <button
                role="menuitem"
                disabled={!m.allowed}
                onClick={() => {
                  setOpen(false);
                  onMove(m.to);
                }}
              >
                <span>Move to {TIER_LABEL[m.to]}</span>
                <span className="menu-hint">{m.allowed ? (m.viaReview ? 'On a branch of its own, through Review' : 'At once, on this Mac') : m.reason}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** What a move will do, read from the server, then confirmed. */
export function MoveSheet({ item, to, onClose }: { item: TierItem; to: Tier; onClose: () => void }) {
  const [keepPersonal, setKeepPersonal] = useState(true);
  const [preview, setPreview] = useState<MovePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asksKeep = item.tier === 'personal' && to === 'project' && (item.kind === 'skill' || item.kind === 'command' || item.kind === 'agent');

  useEffect(() => {
    let alive = true;
    setPreview(null);
    setError(null);
    previewSkillMove(item.id, to, keepPersonal).then(
      (p) => alive && setPreview(p),
      (e) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [item.id, to, keepPersonal]);

  async function go() {
    setBusy(true);
    try {
      await moveSkill(item.id, to, keepPersonal);
      if (!preview?.viaReview) toast(`${item.name} is in ${TIER_LABEL[to]} now`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet-backdrop" onMouseDown={onClose}>
      <form className="sheet" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => (e.preventDefault(), void go())}>
        <h2>
          Move {item.name} to {TIER_LABEL[to]}
        </h2>
        <p className="sheet-subtitle">
          From {TIER_LABEL[item.tier]} ({TIER_HINT[item.tier]}) to {TIER_LABEL[to]} ({TIER_HINT[to]}).
        </p>
        {asksKeep ? (
          <label className="check-row">
            <input type="checkbox" checked={keepPersonal} onChange={(e) => setKeepPersonal(e.target.checked)} /> Keep it in Personal too, for my other projects
          </label>
        ) : null}
        {!preview && !error ? (
          <p className="small">
            <LoaderCircle size={12} className="spin" /> Checking…
          </p>
        ) : null}
        {preview ? (
          <ul className="move-steps">
            {preview.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        ) : null}
        {preview?.warnings.length ? (
          <div className="alert amber">
            {preview.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        ) : null}
        {error ? <p className="form-error">{error}</p> : null}
        <div className="sheet-actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !preview}>
            {busy ? <LoaderCircle size={13} className="spin" /> : null}
            {preview?.viaReview ? 'Commit and send to Review' : 'Move'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function BackToSkills() {
  return (
    <a className="detail-back index-back" href="#" onClick={(e) => (e.preventDefault(), selectSkill(null))}>
      <ChevronLeft size={17} /> Skills
    </a>
  );
}
