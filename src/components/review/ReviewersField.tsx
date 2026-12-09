/**
 * Who is asked to review the pull request, once it is created: people GitHub says can be, those who
 * review for the person most often first. Someone it does not list can be named by login. Nobody is
 * chosen to begin with: GitHub notifies whoever is.
 */
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Person } from '../../../shared/work';
import { api } from '../../lib/api';
import { matchPeople } from '../../lib/people';
import { useStore } from '../../lib/store';

export function ReviewersField({ itemId, chosen, onChange, typed, onType }: { itemId: string; chosen: string[]; onChange: (logins: string[]) => void; typed: string; onType: (text: string) => void }) {
  const projectId = useStore((s) => s.projectId);
  /** null: GitHub could not say; undefined: not answered yet. */
  const [people, setPeople] = useState<Person[] | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    void api<{ people: Person[] | null }>(`/projects/${projectId}/work/${itemId}/pr/people`).then(
      (r) => alive && setPeople(r.people),
      () => alive && setPeople(null),
    );
    return () => {
      alive = false;
    };
  }, [projectId, itemId]);

  const matches = matchPeople(people ?? [], typed, chosen);
  const login = typed.trim().replace(/^@/, '');
  // Someone GitHub did not list: it says whether they can review.
  const other = !matches.length && /^[A-Za-z0-9][\w-]*$/.test(login) && !chosen.includes(login) ? login : null;
  // The list opens when the field is entered or a name typed, and closes once someone is chosen or removed.
  const add = (l: string) => {
    onChange([...chosen, l]);
    onType('');
    setOpen(false);
  };
  const remove = (l: string) => {
    onChange(chosen.filter((x) => x !== l));
    setOpen(false);
  };
  const nameOf = (l: string) => people?.find((p) => p.login === l)?.name;
  return (
    <div className="reviewers" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <label className="field-label" htmlFor="pr-reviewers">
        Reviewers (optional)
      </label>
      {chosen.length ? (
        <div className="reviewers-chosen">
          {chosen.map((l) => (
            <span key={l} className="reviewer" title={l}>
              {nameOf(l) ?? l}
              <button type="button" aria-label={`Do not ask ${l}`} onMouseDown={(e) => e.preventDefault()} onClick={() => remove(l)}>
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <input
        id="pr-reviewers"
        className="field"
        value={typed}
        autoComplete="off"
        spellCheck={false}
        placeholder="Name or GitHub login"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onType(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onType('');
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const first = typed.trim() ? (matches[0]?.login ?? other) : null;
          if (first) add(first);
        }}
      />
      {open || typed.trim() ? (
        // Clicking a person leaves the cursor in the field, ready for the next name.
        <div className="picker" onMouseDown={(e) => e.preventDefault()}>
          {matches.map((p) => (
            <button key={p.login} type="button" className="item" onClick={() => add(p.login)}>
              <span>
                <span className="item-title">{p.name ?? p.login}</span>
                {p.name || p.times ? (
                  <small className="small" title={p.times ? `Asked to review, or reviewed, ${p.times} of your last 50 pull requests here` : undefined}>
                    {[p.name && p.login, p.times && `${p.times} recent pull request${p.times === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                  </small>
                ) : null}
              </span>
            </button>
          ))}
          {people === undefined ? <p className="small">Asking GitHub who can review…</p> : null}
          {people === null ? <p className="small">GitHub did not say who can review. Type a login.</p> : null}
          {people !== undefined && other ? (
            <button type="button" className="item" onClick={() => add(other)}>
              <span className="item-title">Ask {other}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {typed.trim() && !open ? <p className="card-note">“{typed.trim()}” is not chosen yet: pick a person, or clear it.</p> : null}
    </div>
  );
}
