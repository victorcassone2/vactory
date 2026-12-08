/**
 * Uncommitted files, in Review at the top of the change and in Monitor on the Push card: not in the pull
 * request until they are committed. The person commits the ones they tick, as they are shown here (the
 * server refuses if anything changed since); in Monitor the same click pushes. Claude can draft the
 * message, like the person's own last ones, without a session.
 */
import { GitCommitHorizontal, LoaderCircle, Sparkles, TriangleAlert, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { isWorking } from '../../../shared/session';
import { canCommit, checkIsStale, type WorkGitSummary, type WorkItemListed } from '../../../shared/work';
import { ApiError } from '../../lib/api';
import { useAutoGrow } from '../../lib/autoGrow';
import { commitWork, draftCommit, toast, useStore } from '../../lib/store';
import { LETTER, LoadedDiff } from '../DiffView';

/** Where Create pull request sends the person when files are not committed. */
export const COMMIT_MESSAGE = 'commit-message';

const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

/** Pushing, in Monitor: `run` reports what went wrong itself. `waiting`: there is something to push without a commit. */
interface Push {
  run: () => Promise<void>;
  waiting: boolean;
  busy: boolean;
}

export function UncommittedFiles({ item, git, reload, push }: { item: WorkItemListed; git: WorkGitSummary; reload: () => void; push?: Push }) {
  const [open, setOpen] = useState<string | null>(null);
  /** Files the person unticked; a file that appears later is ticked. */
  const [left, setLeft] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(box, message, 54, 320);
  const [busy, setBusy] = useState<'commit' | 'draft' | null>(null);
  const [refused, setRefused] = useState<{ error: string; output?: string } | null>(null);
  const working = useStore((s) => item.sessions.some((x) => x.role !== 'improve' && s.statuses[x.sessionId] && (isWorking(s.statuses[x.sessionId].status) || s.statuses[x.sessionId].background)));
  // With the pull request open, the person commits where they push: in Monitor.
  const here = item.phase === 'review' || !!push;
  const able = git.uncommitted.filter(canCommit).map((f) => f.path);
  const chosen = able.filter((p) => !left.includes(p));
  /** Monitor, with every file unticked: the commits that are there can still be pushed. */
  const pushOnly = !!push && !chosen.length;

  async function commit() {
    setBusy('commit');
    setRefused(null);
    try {
      const r = await commitWork(item.id, { message, paths: chosen, head: git.head!, tree: git.tree! });
      setMessage('');
      toast(`Committed ${files(chosen.length)} to ${r.branch} (${r.head.slice(0, 7)})`);
      await push?.run();
    } catch (err) {
      setRefused({ error: (err as Error).message, output: err instanceof ApiError ? (err.data?.output as string | undefined) : undefined });
    } finally {
      setBusy(null);
      reload(); // also when refused: the files may have changed, or a hook may have changed them
    }
  }

  async function draft() {
    setBusy('draft');
    setRefused(null);
    try {
      setMessage((await draftCommit(item.id, { paths: chosen, message })).message);
    } catch (err) {
      setRefused({ error: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="review-uncommitted">
      <div className="card-head">
        <h3>
          <TriangleAlert size={14} /> Uncommitted · {git.uncommitted.length}
        </h3>
        {here && able.length > 1 ? (
          <button className="link" disabled={!!busy} onClick={() => setLeft(chosen.length ? able : [])}>
            {chosen.length ? 'Untick all' : 'Tick all'}
          </button>
        ) : null}
      </div>
      <p className="small">Not in the pull request until they are committed.</p>
      {git.uncommitted.map((f) => (
        <div key={`${f.status}:${f.path}`}>
          <div className="uncommitted-line">
            {here ? (
              <input
                type="checkbox"
                aria-label={`Commit ${f.path}`}
                checked={chosen.includes(f.path)}
                disabled={!!busy || !canCommit(f)}
                title={canCommit(f) ? undefined : f.status === 'conflicted' ? 'It has conflicts: resolve them first' : 'Another repository, not files of this one'}
                onChange={(e) => setLeft(e.target.checked ? left.filter((p) => p !== f.path) : [...left, f.path])}
              />
            ) : null}
            <button className="file-line" onClick={() => setOpen(open === f.path ? null : f.path)}>
              <span className={`st ${LETTER[f.status] ?? ''}`}>{LETTER[f.status] ?? '·'}</span>
              <span className="p">{f.path}</span>
            </button>
          </div>
          {open === f.path ? <LoadedDiff url={`/projects/${item.projectId}/work/${item.id}/diff?path=${encodeURIComponent(f.path)}&uncommitted=1`} /> : null}
        </div>
      ))}
      {here && able.length ? (
        <form className="commit-form" onSubmit={(e) => (e.preventDefault(), void (pushOnly ? (setRefused(null), push!.run()) : commit()))}>
          <textarea ref={box} id={COMMIT_MESSAGE} className="field" rows={2} value={message} disabled={!!busy} onChange={(e) => setMessage(e.target.value)} placeholder="Commit message" aria-label="Commit message" />
          {refused ? (
            <div className="pr-blocked pr-raw">
              <p>{refused.error}</p>
              {refused.output ? <pre>{refused.output}</pre> : null}
            </div>
          ) : null}
          <div className="commit-actions">
            <button className="primary" disabled={!!busy || !!push?.busy || (pushOnly ? !push!.waiting : !message.trim() || !chosen.length || !git.head || !git.tree)}>
              {busy === 'commit' || push?.busy ? <LoaderCircle size={13} className="spin" /> : push ? <Upload size={13} /> : <GitCommitHorizontal size={13} />} {pushOnly ? 'Push' : push ? 'Commit and push' : `Commit ${chosen.length ? files(chosen.length) : ''}`}
            </button>
            <button type="button" className="link" disabled={!!busy || !chosen.length} onClick={() => void draft()} title="Claude writes it from these files’ changes, like your own last commit messages. No session is opened.">
              {busy === 'draft' ? <LoaderCircle size={11} className="spin" /> : <Sparkles size={11} />} {busy === 'draft' ? 'Drafting…' : 'Draft message'}
            </button>
          </div>
          <p className="card-note">
            To <code>{git.branch}</code>, with your git name and commit hooks{push ? ', then git push, never with force' : ''}. {push ? 'Files you untick stay uncommitted.' : 'Nothing is pushed.'}
            {item.checks.some((c) => !checkIsStale(c, git)) ? ' Checks you already ran will say the code changed since.' : ''}
            {working ? ' A session is still working here and may change these files again.' : ''}
          </p>
        </form>
      ) : null}
    </div>
  );
}
