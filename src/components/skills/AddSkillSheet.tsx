/**
 * Add… (skill-tiers §4, §6.5): from a link, a marketplace, a folder or zip on this Mac, or written with
 * Claude. What comes from outside is shown first (its files, what would run on its own, its tools) and
 * added only when the person says so (S-I5).
 */
import { FolderOpen, LoaderCircle, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TIER_HINT, TIER_KIND_LABEL, TIER_LABEL, TIERS, type Tier } from '../../../shared/skills';
import { INVOCATION_HINT, INVOCATION_LABEL } from '../../../shared/system';
import { api } from '../../lib/api';
import { addSkill, closeAddSkill, installMarketplacePlugin, toast, useStore, writeSkillWithClaude } from '../../lib/store';

type Tab = 'link' | 'marketplace' | 'mac' | 'write';
const TABS: { id: Tab; label: string }[] = [
  { id: 'link', label: 'Link' },
  { id: 'marketplace', label: 'Marketplace' },
  { id: 'mac', label: 'From your Mac' },
  { id: 'write', label: 'Write with Claude' },
];

interface Candidate {
  kind: 'skill' | 'command' | 'agent' | 'plugin' | 'marketplace';
  name: string;
  description?: string;
  path: string;
  files: { path: string; size: number }[];
  runs: string[];
  allowedTools?: string;
  invocation?: 'both' | 'manual' | 'claude';
  plugins?: { name: string; description?: string }[];
}
interface Preview {
  id: string;
  source: string;
  marketplaceSource?: string;
  candidates: Candidate[];
}
interface Market {
  name: string;
  source: string;
  fromFolder: boolean;
  plugins: { name: string; key: string; description?: string; tiers: Tier[] }[];
}

const SUGGESTED = ['anthropics/skills', 'anthropics/claude-plugins-community'];

export function AddSkillSheet() {
  const projectId = useStore((s) => s.projectId);
  const initial = useStore((s) => s.skills.adding) ?? 'experimental';
  const [tier, setTier] = useState<Tier>(initial);
  const [tab, setTab] = useState<Tab>('link');
  const [preview, setPreview] = useState<Preview | null>(null);

  const close = () => {
    if (preview) void api(`/projects/${projectId}/skill-tiers/discard`, { method: 'POST', body: { id: preview.id } }).catch(() => {});
    closeAddSkill();
  };

  return (
    <div className="sheet-backdrop tall" onMouseDown={close}>
      <div className="sheet add-skill" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Add">
        <h2>Add</h2>
        <div className="add-tier" role="radiogroup" aria-label="To which tier">
          {TIERS.map((t) => (
            <button key={t} role="radio" aria-checked={tier === t} className={`add-tier-option ${tier === t ? 'active' : ''}`} onClick={() => setTier(t)}>
              <b>{TIER_LABEL[t]}</b>
              <span className="small">{TIER_HINT[t]}</span>
            </button>
          ))}
        </div>
        {tier === 'project' ? <p className="small">It is added to Experimental first, then committed on a branch of its own and sent to Review, where you create the pull request.</p> : null}
        <div className="mini-tabs add-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        {tab === 'link' ? <FromLink tier={tier} preview={preview} setPreview={setPreview} onDone={closeAddSkill} /> : null}
        {tab === 'mac' ? <FromMac tier={tier} preview={preview} setPreview={setPreview} onDone={closeAddSkill} /> : null}
        {tab === 'marketplace' ? <FromMarketplace tier={tier} /> : null}
        {tab === 'write' ? <WriteWithClaude tier={tier} /> : null}
        <div className="sheet-actions">
          <button type="button" className="secondary" onClick={close}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function useInspect(setPreview: (p: Preview | null) => void) {
  const projectId = useStore((s) => s.projectId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function inspect(body: object) {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const r = await api<Preview & { cancelled?: boolean }>(`/projects/${projectId}/skill-tiers/inspect`, { method: 'POST', body });
      if (!r.cancelled) setPreview(r);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, inspect };
}

function FromLink({ tier, preview, setPreview, onDone }: { tier: Tier; preview: Preview | null; setPreview: (p: Preview | null) => void; onDone: () => void }) {
  const [link, setLink] = useState('');
  const { busy, error, inspect } = useInspect(setPreview);
  return (
    <>
      <form className="add-row" onSubmit={(e) => (e.preventDefault(), link.trim() && void inspect({ link }))}>
        <input autoFocus value={link} onChange={(e) => setLink(e.target.value)} placeholder="owner/repo, a GitHub folder or file, or a link to a .zip or .md" spellCheck={false} />
        <button className="secondary bordered" disabled={busy || !link.trim()}>
          {busy ? <LoaderCircle size={13} className="spin" /> : <Search size={13} />} Look
        </button>
      </form>
      <p className="small">Nothing is added, and nothing in it runs, until you have seen what it holds.</p>
      {error ? <p className="form-error">{error}</p> : null}
      {preview ? <PreviewList preview={preview} tier={tier} onDone={onDone} /> : null}
    </>
  );
}

function FromMac({ tier, preview, setPreview, onDone }: { tier: Tier; preview: Preview | null; setPreview: (p: Preview | null) => void; onDone: () => void }) {
  const [path, setPath] = useState('');
  const { busy, error, inspect } = useInspect(setPreview);
  return (
    <>
      <div className="flex" style={{ gap: 8 }}>
        <button className="secondary bordered" disabled={busy} onClick={() => void inspect({ choose: 'folder' })}>
          <FolderOpen size={14} /> Choose Folder…
        </button>
        <button className="secondary bordered" disabled={busy} onClick={() => void inspect({ choose: 'zip' })}>
          Choose Zip…
        </button>
        {busy ? <LoaderCircle size={14} className="spin" /> : null}
      </div>
      <form className="add-row" onSubmit={(e) => (e.preventDefault(), path.trim() && void inspect({ path }))}>
        <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="or a path: /Users/you/Downloads/plugin.zip" spellCheck={false} />
        <button className="secondary bordered" disabled={busy || !path.trim()}>
          Look
        </button>
      </form>
      {error ? <p className="form-error">{error}</p> : null}
      {preview ? <PreviewList preview={preview} tier={tier} onDone={onDone} /> : null}
    </>
  );
}

/** What was fetched: one or more things that can be added, each with what it holds and what would run. */
function PreviewList({ preview, tier, onDone }: { preview: Preview; tier: Tier; onDone: () => void }) {
  const [chosen, setChosen] = useState(preview.candidates[0]?.path ?? '');
  const [kind, setKind] = useState<'command' | 'agent' | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = preview.candidates.find((x) => x.path === chosen);
  useEffect(() => setKind(undefined), [chosen]);

  async function add() {
    if (!c) return;
    setBusy(true);
    setError(null);
    try {
      await addSkill(preview.id, c.path, tier, kind);
      if (c.kind === 'marketplace') toast(`Added the ${c.name} marketplace. Its plugins are under Marketplace.`);
      else if (tier !== 'project') toast(`${c.name} is in ${TIER_LABEL[tier]} now`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const noProject = tier === 'project' && c && (c.kind === 'plugin' || c.kind === 'marketplace');
  return (
    <div className="add-preview">
      {preview.candidates.length > 1 ? <p className="small">{preview.candidates.length} found. Choose one:</p> : null}
      {preview.candidates.map((x) => (
        <label key={x.path} className={`add-candidate ${chosen === x.path ? 'active' : ''}`}>
          {preview.candidates.length > 1 ? <input type="radio" name="candidate" checked={chosen === x.path} onChange={() => setChosen(x.path)} /> : null}
          <span>
            <span className="tier-card-name">
              {x.name}
              <span className="artifact-kind">{x.kind === 'marketplace' ? 'Marketplace' : TIER_KIND_LABEL[x.kind]}</span>
              {x.invocation ? (
                <span className={`invocation ${x.invocation}`} title={INVOCATION_HINT[x.invocation]}>
                  {INVOCATION_LABEL[x.invocation]}
                </span>
              ) : null}
            </span>
            {x.description ? <span className="tier-card-desc">{x.description}</span> : null}
          </span>
        </label>
      ))}
      {c ? (
        <div className="add-detail">
          {c.kind === 'marketplace' ? (
            <p className="small">
              {c.plugins?.length ?? 0} plugin{c.plugins?.length === 1 ? '' : 's'}: {c.plugins?.map((p) => p.name).join(', ')}. Adding the marketplace installs none of them; you choose under Marketplace.
            </p>
          ) : (
            <>
              <p className="small">
                {c.files.length} file{c.files.length === 1 ? '' : 's'}: {c.files.slice(0, 6).map((f) => f.path).join(', ')}
                {c.files.length > 6 ? ` and ${c.files.length - 6} more` : ''}
              </p>
              {c.allowedTools ? <p className="small">Allowed tools without asking: {c.allowedTools}</p> : null}
              {c.runs.length ? (
                <div className="alert amber">
                  {c.runs.map((r) => (
                    <p key={r}>{r}</p>
                  ))}
                </div>
              ) : (
                <p className="small">No hooks, scripts or MCP servers.</p>
              )}
            </>
          )}
          {c.kind === 'command' || c.kind === 'agent' ? (
            <label className="check-row">
              Add it as
              <select value={kind ?? c.kind} onChange={(e) => setKind(e.target.value as 'command' | 'agent')}>
                <option value="command">a command</option>
                <option value="agent">an agent</option>
              </select>
            </label>
          ) : null}
          {noProject ? <p className="form-error">{c.kind === 'plugin' ? 'A plugin from a folder or zip cannot go to Project: teammates could not reach it.' : 'A marketplace is added on this Mac; choose its plugins under Marketplace.'}</p> : null}
          {error ? <p className="form-error">{error}</p> : null}
          <button className="primary" disabled={busy || (noProject && c.kind === 'plugin')} onClick={() => void add()}>
            {busy ? <LoaderCircle size={13} className="spin" /> : null}
            {c.kind === 'marketplace' ? 'Add the marketplace' : tier === 'project' ? 'Add, and send to Review' : `Add to ${TIER_LABEL[tier]}`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function FromMarketplace({ tier }: { tier: Tier }) {
  const projectId = useStore((s) => s.projectId);
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void api<Market[]>(`/projects/${projectId}/skill-tiers/marketplaces`).then(setMarkets, (e) => setError(e.message));
  }, [projectId]);

  async function addMarket(a: string) {
    setBusy('market');
    setError(null);
    try {
      setMarkets(await api<Market[]>(`/projects/${projectId}/skill-tiers/marketplaces`, { method: 'POST', body: { address: a } }));
      setAddress('');
      toast(`Added the marketplace ${a}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function install(key: string, fromFolder: boolean) {
    if (tier === 'project' && fromFolder) return setError('A plugin from a marketplace in a folder on this Mac cannot go to Project: teammates could not reach it.');
    setBusy(key);
    setError(null);
    try {
      await installMarketplacePlugin(key, tier);
      if (tier !== 'project') toast(`${key} is installed for ${tier === 'personal' ? 'all your projects' : 'this project'}`);
      setMarkets(await api<Market[]>(`/projects/${projectId}/skill-tiers/marketplaces`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const q = query.trim().toLowerCase();
  const known = new Set((markets ?? []).map((m) => m.source));
  return (
    <>
      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search plugins" spellCheck={false} />
      {error ? <p className="form-error">{error}</p> : null}
      {!markets && !error ? (
        <p className="small">
          <LoaderCircle size={12} className="spin" /> Reading the marketplaces Claude Code knows…
        </p>
      ) : null}
      <div className="market-list">
        {(markets ?? []).map((m) => {
          const plugins = m.plugins.filter((p) => !q || p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q));
          if (q && !plugins.length) return null;
          return (
            <section key={m.name}>
              <p className="section-label">
                {m.name} <span className="small">· {m.source}</span>
              </p>
              {plugins.length === 0 ? <p className="small">No plugins listed.</p> : null}
              {plugins.map((p) => (
                <div key={p.key} className="market-plugin">
                  <span>
                    <span className="tier-card-name">{p.name}</span>
                    {p.description ? <span className="tier-card-desc">{p.description}</span> : null}
                  </span>
                  {p.tiers.length ? <span className="small">In {p.tiers.map((t) => TIER_LABEL[t]).join(', ')}</span> : null}
                  <button className="secondary bordered" disabled={busy !== null || p.tiers.includes(tier)} onClick={() => void install(p.key, m.fromFolder)}>
                    {busy === p.key ? <LoaderCircle size={12} className="spin" /> : null} Install
                  </button>
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <form className="add-row" onSubmit={(e) => (e.preventDefault(), address.trim() && void addMarket(address.trim()))}>
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Add a marketplace: owner/repo, a git or https address" spellCheck={false} />
        <button className="secondary bordered" disabled={busy !== null || !address.trim()}>
          {busy === 'market' ? <LoaderCircle size={13} className="spin" /> : null} Add
        </button>
      </form>
      {SUGGESTED.filter((s) => !known.has(s)).length ? (
        <p className="small">
          Suggested:{' '}
          {SUGGESTED.filter((s) => !known.has(s)).map((s, i) => (
            <span key={s}>
              {i ? ', ' : ''}
              <button className="link" disabled={busy !== null} onClick={() => void addMarket(s)}>
                {s}
              </button>
            </span>
          ))}
        </p>
      ) : null}
    </>
  );
}

function WriteWithClaude({ tier }: { tier: Tier }) {
  const [name, setName] = useState('');
  const [what, setWhat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      await writeSkillWithClaude(name.trim(), what.trim());
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => (e.preventDefault(), void go())} className="add-write">
      {tier !== 'experimental' ? <p className="small">A new skill is written in Experimental, where you can try it. Move it to {TIER_LABEL[tier]} when it works.</p> : null}
      <input value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} placeholder="Its name: review-sql" spellCheck={false} />
      <textarea className="field" value={what} onChange={(e) => setWhat(e.target.value)} placeholder="What it should do, and when Claude should use it" />
      {error ? <p className="form-error">{error}</p> : null}
      <button className="primary" disabled={busy || !name.trim() || !what.trim()}>
        {busy ? <LoaderCircle size={13} className="spin" /> : null} Start a session that writes it
      </button>
    </form>
  );
}
