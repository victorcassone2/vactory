/**
 * Uncommitted files, in Review's Changes step and at the top of a pull request's page: not in the pull
 * request until they are committed. The commit box comes first (design-pass.md: the next step above the
 * list), then the files, grouped by folder when there are many. The person commits the ones they tick, as
 * they are shown here (the server refuses if anything changed since); in PRs the same click pushes. Claude
 * can draft the message, like the person's own last ones, without a session.
 */
import { ChevronDown, ChevronRight, GitCommitHorizontal, LoaderCircle, Sparkles, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isWorking } from '../../../shared/session';
import { canCommit, type WorkGitSummary, type WorkItemListed } from '../../../shared/work';
import { ApiError } from '../../lib/api';
import { useAutoGrow } from '../../lib/autoGrow';
import { commitWork, draftCommit, toast, useStore } from '../../lib/store';
import { LETTER, LoadedDiff } from '../DiffView';

/** Where Create pull request sends the person when files are not committed. */
export const COMMIT_MESSAGE = 'commit-message';

const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;
/** More files than this are grouped by folder. */
const FLAT = 12;

/** Pushing, in PRs: `run` reports what went wrong itself. `waiting`: there is something to push without a commit. */
interface Push {
  run: () => Promise<void>;
  waiting: boolean;
  busy: boolean;
}

type File = WorkGitSummary['uncommitted'][number];

/** A file's folder for grouping: its first two folders (app/services), or its one folder, or the repository's top. */
const folderOf = (path: string) => {
  const parts = path.split('/');
  return parts.length > 2 ? parts.slice(0, 2).join('/') : parts.length === 2 ? parts[0] : '';
};

export function UncommittedFiles({ item, git, reload, push }: { item: WorkItemListed; git: WorkGitSummary; reload: () => void; push?: Push }) {
  /** Files the person unticked; a file that appears later is ticked. */
  const [left, setLeft] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(box, message, 64, 320);
  const [busy, setBusy] = useState<'commit' | 'draft' | null>(null);
  const [refused, setRefused] = useState<{ error: string; output?: string } | null>(null);
  const working = useStore((s) => item.sessions.some((x) => x.role !== 'improve' && s.statuses[x.sessionId] && (isWorking(s.statuses[x.sessionId].status) || s.statuses[x.sessionId].background)));
  // With the pull request open, the person commits where they push: in PRs.
  const here = item.phase === 'review' || !!push;
  const able = git.uncommitted.filter(canCommit).map((f) => f.path);
  const chosen = able.filter((p) => !left.includes(p));
  /** PRs, with every file unticked: the commits that are there can still be pushed. */
  const pushOnly = !!push && !chosen.length;
  const tick = (paths: string[], on: boolean) => setLeft(on ? left.filter((p) => !paths.includes(p)) : [...new Set([...left, ...paths])]);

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
        <h3>{files(git.uncommitted.length).replace('file', 'uncommitted file')}</h3>
        <span className="small">{push ? 'Not on GitHub until they are committed and pushed.' : 'Not in the pull request until you commit them.'}</span>
      </div>
      {here && able.length ? (
        <form className="commit-form" onSubmit={(e) => (e.preventDefault(), void (pushOnly ? (setRefused(null), push!.run()) : commit()))}>
          <div className="commit-box">
            <textarea ref={box} id={COMMIT_MESSAGE} className="field" rows={2} value={message} disabled={!!busy} onChange={(e) => setMessage(e.target.value)} placeholder="Commit message" aria-label="Commit message" />
            <button type="button" className="link claude-link" disabled={!!busy || !chosen.length} onClick={() => void draft()} title="Claude writes it from these files’ changes, like your own last commit messages. No session is opened.">
              {busy === 'draft' ? <LoaderCircle size={11} className="spin" /> : <Sparkles size={11} />} {busy === 'draft' ? 'Drafting…' : 'Draft with Claude'}
            </button>
          </div>
          {refused ? (
            <div className="pr-blocked pr-raw">
              <p>{refused.error}</p>
              {refused.output ? <pre>{refused.output}</pre> : null}
            </div>
          ) : null}
          <div className="commit-actions">
            <button className="primary" disabled={!!busy || !!push?.busy || (pushOnly ? !push!.waiting : !message.trim() || !chosen.length || !git.head || !git.tree)}>
              {busy === 'commit' || push?.busy ? <LoaderCircle size={13} className="spin" /> : push ? <Upload size={13} /> : <GitCommitHorizontal size={13} />} {pushOnly ? 'Push' : `${push ? 'Commit and push' : 'Commit'} ${chosen.length ? files(chosen.length) : ''}`}
            </button>
            <span className="small">{able.length > 1 ? 'Untick a file to leave it out.' : ''}</span>
            {able.length > 1 ? (
              <button type="button" className="link" disabled={!!busy} onClick={() => setLeft(chosen.length ? able : [])}>
                {chosen.length ? 'Untick all' : 'Tick all'}
              </button>
            ) : null}
          </div>
          {working ? <p className="card-note">A session is still working here and may change these files again.</p> : null}
        </form>
      ) : null}
      {git.uncommitted.length > FLAT ? <FileGroups item={item} list={git.uncommitted} here={here} chosen={chosen} busy={!!busy} tick={tick} /> : git.uncommitted.map((f) => <FileLine key={`${f.status}:${f.path}`} item={item} f={f} name={f.path} here={here} chosen={chosen} busy={!!busy} tick={tick} />)}
    </div>
  );
}

function FileLine({ item, f, name, here, chosen, busy, tick }: { item: WorkItemListed; f: File; name: string; here: boolean; chosen: string[]; busy: boolean; tick: (paths: string[], on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="uncommitted-line">
        {here ? (
          <input
            type="checkbox"
            aria-label={`Commit ${f.path}`}
            checked={chosen.includes(f.path)}
            disabled={busy || !canCommit(f)}
            title={canCommit(f) ? undefined : f.status === 'conflicted' ? 'It has conflicts: resolve them first' : 'Another repository, not files of this one'}
            onChange={(e) => tick([f.path], e.target.checked)}
          />
        ) : null}
        <button className="file-line" onClick={() => setOpen(!open)} title={f.path}>
          <span className={`st ${LETTER[f.status] ?? ''}`}>{LETTER[f.status] ?? '·'}</span>
          <span className="p">{name}</span>
        </button>
      </div>
      {open ? <LoadedDiff url={`/projects/${item.projectId}/work/${item.id}/diff?path=${encodeURIComponent(f.path)}&uncommitted=1`} /> : null}
    </div>
  );
}

/** Many files: one row per folder, ticked or unticked as a whole, opened to tick its files one by one. */
function FileGroups({ item, list, here, chosen, busy, tick }: { item: WorkItemListed; list: File[]; here: boolean; chosen: string[]; busy: boolean; tick: (paths: string[], on: boolean) => void }) {
  const groups = [...list.reduce((m, f) => m.set(folderOf(f.path), [...(m.get(folderOf(f.path)) ?? []), f]), new Map<string, File[]>())].sort((a, b) => b[1].length - a[1].length);
  const [opened, setOpened] = useState<string[]>([]);
  return (
    <div className="file-groups">
      {groups.map(([folder, fs]) => {
        const paths = fs.filter(canCommit).map((f) => f.path);
        const n = paths.filter((p) => chosen.includes(p)).length;
        const open = opened.includes(folder);
        const fresh = fs.filter((f) => f.status === 'untracked' || f.status === 'added').length;
        return (
          <div key={folder} className="file-group">
            <div className="file-group-head">
              <button className="icon-button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the files in ${folder || 'the top folder'}`} onClick={() => setOpened(open ? opened.filter((x) => x !== folder) : [...opened, folder])}>
                {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
              {here ? <GroupBox paths={paths} n={n} busy={busy} tick={tick} label={folder || 'the top folder'} /> : null}
              <code className="file-group-name">{folder || '(top folder)'}</code>
              <span className="small">
                {fs.length - fresh ? `${fs.length - fresh} changed` : ''}
                {fs.length - fresh && fresh ? ' · ' : ''}
                {fresh ? `${fresh} new` : ''}
              </span>
            </div>
            {open ? fs.map((f) => <FileLine key={`${f.status}:${f.path}`} item={item} f={f} name={folder ? f.path.slice(folder.length + 1) : f.path} here={here} chosen={chosen} busy={busy} tick={tick} />) : null}
          </div>
        );
      })}
    </div>
  );
}

/** A folder's box: ticked when all its files are, a dash when some are. */
function GroupBox({ paths, n, busy, tick, label }: { paths: string[]; n: number; busy: boolean; tick: (paths: string[], on: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = n > 0 && n < paths.length;
  }, [n, paths.length]);
  return <input ref={ref} type="checkbox" aria-label={`Commit the files in ${label}`} checked={paths.length > 0 && n === paths.length} disabled={busy || !paths.length} onChange={(e) => tick(paths, e.target.checked)} />;
}
