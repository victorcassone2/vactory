/**
 * One item's page (skill-tiers §4): its source, its files, which tier it is in and why, and Move to….
 * The source and files come from System's artifact detail, the same item in its inventory.
 */
import { GitPullRequest, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ArtifactDetail } from '../../../shared/system';
import { TIER_HINT, TIER_KIND_LABEL, TIER_LABEL, TIER_SCOPE, type Tier, type TierItem } from '../../../shared/skills';
import { api } from '../../lib/api';
import { languageFor } from '../../lib/format';
import { openReview, toast, useStore } from '../../lib/store';
import { CodeBlock, Markdown } from '../Markdown';
import { BackToSkills, Badges, Facts, MoveMenu } from './SkillsWorkspace';

export function SkillPage({ item, loading, onMove }: { item: TierItem | undefined; loading: boolean; onMove: (to: Tier) => void }) {
  const projectId = useStore((s) => s.projectId)!;
  const [d, setD] = useState<ArtifactDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<{ path: string; content: string; binary: boolean } | null>(null);
  const artifactId = item?.artifactId;

  useEffect(() => {
    let alive = true;
    setD(null);
    setFile(null);
    setError(null);
    if (artifactId)
      void api<ArtifactDetail>(`/projects/${projectId}/system/artifacts/${encodeURIComponent(artifactId)}`).then(
        (r) => alive && setD(r),
        (e) => alive && setError(e.message),
      );
    return () => {
      alive = false;
    };
  }, [projectId, artifactId]);

  async function openFile(path: string) {
    try {
      setFile(await api(`/projects/${projectId}/system/artifacts/${encodeURIComponent(artifactId!)}/file?path=${encodeURIComponent(path)}`));
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  if (!item) {
    return (
      <main className="main overview index skills-page">
        <div className="overview-scroll">
          <div className="overview-inner">
            <BackToSkills />
            <p className="small">{loading ? 'Reading…' : 'It is no longer where it was: it may have moved. Go back to Skills to find it.'}</p>
          </div>
        </div>
      </main>
    );
  }

  const fileKind = item.kind === 'skill' || item.kind === 'command' || item.kind === 'agent';
  return (
    <main className="main overview index skills-page">
      <div className="overview-scroll">
        <div className="overview-inner">
          <header className="ov-head">
            <div>
              <BackToSkills />
              <h1>{item.name}</h1>
              <p className="small index-lead">
                {TIER_KIND_LABEL[item.kind]} · {TIER_LABEL[item.tier]}: {TIER_HINT[item.tier]} · Claude Code’s {TIER_SCOPE[item.tier]} scope
              </p>
            </div>
            <div className="index-actions">
              <MoveMenu item={item} onMove={onMove} label="Move to…" />
            </div>
          </header>
          {item.description ? <p className="lead">{item.description}</p> : null}
          <Badges item={item} />
          <section className="card skill-facts">
            <div className="statusline">
              <span className="label">Why it is {TIER_LABEL[item.tier]}</span>
              <span className="value">{item.why}</span>
            </div>
            {item.displayPath ? (
              <div className="statusline">
                <span className="label">Where</span>
                <span className="value mono">{item.displayPath}</span>
              </div>
            ) : null}
            {item.plugin || item.mcp ? (
              <div className="statusline">
                <span className="label">What it is</span>
                <span className="value">{item.mcp ? [item.mcp.transport, item.mcp.target].filter(Boolean).join(' · ') : <Facts item={item} />}</span>
              </div>
            ) : null}
            {fileKind && item.tier === 'experimental' ? (
              <p className="small">Available to sessions in the project folder, and to Vactory’s sessions in its worktrees ({item.kind === 'skill' ? 'at once' : 'from their next start'}).</p>
            ) : null}
            {item.pending ? (
              <p className="small">
                <button className="link" onClick={() => openReview(item.pending!.workItemId)}>
                  <GitPullRequest size={11} /> {item.pending.title}
                </button>{' '}
                is in Review. {item.pending.to === 'project' && item.tier === 'experimental' ? 'Changes you make to it now are not in that pull request.' : ''}
              </p>
            ) : null}
          </section>

          {error ? <p className="form-error">{error}</p> : null}
          {artifactId && !d && !error ? (
            <p className="small">
              <LoaderCircle size={12} className="spin" /> Reading…
            </p>
          ) : null}
          {d?.files.length ? (
            <section>
              <h3 className="section-label">Files</h3>
              <ul className="skill-files">
                {d.files.map((f) => (
                  <li key={f.path}>
                    <button className="link mono" onClick={() => void openFile(f.path)}>
                      {f.name}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {file ? (
            <section className="card">
              <div className="flex between">
                <h3 className="mono">{file.path.split('/').pop()}</h3>
                <button className="link" onClick={() => setFile(null)}>
                  Close
                </button>
              </div>
              {file.binary ? <p className="small">Not a text file.</p> : <CodeBlock code={file.content} language={languageFor(file.path)} />}
            </section>
          ) : null}
          {d?.source ? (
            <section className="card skill-source">
              {d.source.format === 'markdown' ? <Markdown text={d.source.text} className="file-markdown" /> : <CodeBlock code={d.source.text} language={d.source.format === 'json' ? 'json' : languageFor(item.file ?? '')} />}
            </section>
          ) : null}
        </div>
      </div>
    </main>
  );
}
