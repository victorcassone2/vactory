/** Read-only diffs, as git prints them. Shared by the Inspector's Changes and Review. */
import { useEffect, useState } from 'react';
import { api } from '../lib/api';

/** The letter a file's change shows as, as in git status. */
export const LETTER: Record<string, string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflicted: '!', other: '·' };

export function DiffText({ diff, truncated }: { diff: string; truncated: boolean }) {
  if (!diff.trim()) return <p className="notice">No differences.</p>;
  return (
    <div className="code tall">
      {diff.split('\n').map((l, i) => (
        <span key={i} className={`line ${l.startsWith('+') && !l.startsWith('+++') ? 'diffadd' : l.startsWith('-') && !l.startsWith('---') ? 'diffdel' : l.startsWith('@@') ? 'diffhunk' : ''}`}>
          {l || ' '}
        </span>
      ))}
      {truncated ? <span className="line diffhunk">… diff truncated</span> : null}
    </div>
  );
}

/** Loads a diff from a Vactory endpoint that answers { diff, truncated }. */
export function LoadedDiff({ url }: { url: string }) {
  const [diff, setDiff] = useState<{ diff: string; truncated: boolean } | null>(null);
  useEffect(() => {
    void api<{ diff: string; truncated: boolean }>(url).then(setDiff, () => setDiff({ diff: 'Could not load the diff.', truncated: false }));
  }, [url]);
  return diff ? <DiffText {...diff} /> : null;
}
