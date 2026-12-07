/**
 * Work › Tickets › Drafts: the tickets that were started and not created yet, from every project, by the
 * person or by Claude in a session. Choosing one opens the New ticket form on it.
 */
import { LoaderCircle, Paperclip, Plus, Trash2 } from 'lucide-react';
import { useEffect } from 'react';
import { draftName, isBlank, type NewTicketDraft } from '../../../shared/newTicketDraft';
import { useClock } from '../../lib/clock';
import { relativeTime } from '../../lib/format';
import { discardDraft, loadDrafts, newTicket, openDraft } from '../../lib/newTicket';
import { useStore } from '../../lib/store';

export function Drafts() {
  useClock();
  const all = useStore((s) => s.newTicket.drafts);
  useEffect(() => void loadDrafts(), []);
  const drafts = Object.entries(all)
    .filter(([, d]) => !isBlank(d))
    .sort(([, a], [, b]) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  return (
    <div className="system-scroll">
      <div className="system-inner narrow">
        <div className="section-head">
          <h1 className="ticket-title">Drafts</h1>
          <button className="secondary bordered" onClick={() => newTicket()}>
            <Plus size={13} /> New ticket
          </button>
        </div>
        <p className="small">Tickets you or Claude started and you have not created yet. They are kept on this computer; nobody else sees them, and nothing is in Linear until you create it.</p>
        {drafts.length ? (
          <ul className="draft-list">
            {drafts.map(([key, d]) => (
              <DraftRow key={key} at={key} d={d} />
            ))}
          </ul>
        ) : (
          <p className="small draft-none">No drafts.</p>
        )}
      </div>
    </div>
  );
}

function DraftRow({ at, d }: { at: string; d: NewTicketDraft }) {
  const generating = useStore((s) => !!s.newTicket.generating[d.id]);
  const project = useStore((s) => (s.projects.length > 1 ? s.projects.find((p) => p.id === d.projectId)?.name : undefined));
  const name = draftName(d);
  const facts = [d.team, project, d.from, d.byClaude ? 'drafted by Claude' : '', d.updatedAt ? relativeTime(Date.parse(d.updatedAt)) : ''].filter(Boolean);
  // What is under the title, unless that is what stands in for it.
  const text = d.title.trim() ? (d.description.trim() || d.prompt.trim()).replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim() : '';
  return (
    <li className="draft-row">
      <button className="draft-open" onClick={() => openDraft(at)} aria-label={`Open the draft “${name}”`}>
        <span className="draft-name">{name}</span>
        {text ? <span className="draft-text">{text}</span> : null}
        <span className="small">
          {generating ? (
            <>
              <LoaderCircle size={11} className="spin" /> Claude is drafting ·{' '}
            </>
          ) : null}
          {facts.join(' · ')}
          {d.files?.length ? (
            <>
              {' · '}
              <Paperclip size={11} /> {d.files.length}
            </>
          ) : null}
        </span>
      </button>
      <button className="icon-button" title="Discard this draft" aria-label={`Discard the draft “${name}”`} onClick={() => discardDraft(at, true)}>
        <Trash2 size={13} />
      </button>
    </li>
  );
}
