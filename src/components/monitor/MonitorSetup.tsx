/**
 * Where Monitor reads Sentry for this project (S-D2, S-D3): the person's own auth token, kept in their
 * macOS keychain; the organization, its projects, and which environments are staging and production.
 */
import { Activity, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ENV_LABEL, MONITOR_ENVS, type MonitorEnv, type SentrySettings } from '../../../shared/monitor';
import { api } from '../../lib/api';
import { connectSentry, disconnectSentry, loadConnection, removeSettings, saveSettings } from '../../lib/monitor';
import { toast, useStore } from '../../lib/store';
import { IndexPage } from '../IndexPage';

type Org = { slug: string; name: string; region: string };
type Project = { id: string; slug: string; name: string };

/** Suggested by name: "staging", "stage" are Staging; "production", "prod" are Production. */
const suggest = (name: string): MonitorEnv | null => (/stag/i.test(name) ? 'staging' : /prod/i.test(name) ? 'production' : null);

export function MonitorSetup({ current, onDone }: { current: SentrySettings | null; onDone: () => void }) {
  const connection = useStore((s) => s.monitor.connection);
  useEffect(() => {
    void loadConnection(true);
  }, []);
  return (
    <IndexPage list="monitor" title={current ? 'Monitor settings' : undefined} lead="What staging and production report. Sentry is Monitor’s first source: Vactory reads it with your own token, and never writes to it.">
      <div className="monitor-setup">
        {!connection ? <LoaderCircle size={16} className="spin" /> : connection.status === 'connected' ? <Choose current={current} onDone={onDone} /> : <Connect status={connection.status} error={connection.error} />}
      </div>
    </IndexPage>
  );
}

function Connect({ status, error }: { status: string; error?: string }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  async function connect() {
    setBusy(true);
    try {
      await connectSentry(token);
      setToken('');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card">
      <h3>
        <Activity size={14} /> Connect Sentry
      </h3>
      <p className="small">
        Create a personal token in Sentry under <i>User settings › Personal tokens</i> with only <code>org:read</code>, <code>project:read</code> and <code>event:read</code>. It is checked with Sentry, then kept in your macOS keychain; the page never gets it back.
      </p>
      {status === 'rejected' ? <p className="form-error">Sentry refused the saved token. Connect with a new one.</p> : error ? <p className="form-error">{error}</p> : null}
      <input className="field" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="sntryu_…" aria-label="Sentry auth token" />
      <button className="primary" disabled={busy || !token.trim()} onClick={() => void connect()}>
        {busy ? <LoaderCircle size={13} className="spin" /> : null} Connect
      </button>
    </section>
  );
}

function Choose({ current, onDone }: { current: SentrySettings | null; onDone: () => void }) {
  const [orgs, setOrgs] = useState<Org[] | null>(null);
  const [org, setOrg] = useState(current?.org ?? '');
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [chosen, setChosen] = useState<string[]>(current?.projects.map((p) => p.id) ?? []);
  const [envNames, setEnvNames] = useState<string[]>([]);
  const [envs, setEnvs] = useState<Record<string, MonitorEnv | ''>>(() => Object.fromEntries(MONITOR_ENVS.flatMap((e) => (current?.environments[e] ?? []).map((n) => [n, e]))));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ orgs: Org[] }>('/monitor/sentry/orgs')
      .then((r) => {
        setOrgs(r.orgs);
        if (!org && r.orgs.length === 1) setOrg(r.orgs[0].slug);
      })
      .catch((e: Error) => toast(e.message, 'error'));
  }, []);
  useEffect(() => {
    if (!org) return;
    setProjects(null);
    api<{ projects: Project[] }>(`/monitor/sentry/orgs/${encodeURIComponent(org)}/projects`)
      .then((r) => setProjects(r.projects))
      .catch((e: Error) => toast(e.message, 'error'));
  }, [org]);
  // The environments of the chosen projects, each suggested by its name unless already chosen.
  useEffect(() => {
    const slugs = (projects ?? []).filter((p) => chosen.includes(p.id)).map((p) => p.slug);
    if (!slugs.length) return setEnvNames([]);
    Promise.all(slugs.map((s) => api<{ environments: string[] }>(`/monitor/sentry/orgs/${encodeURIComponent(org)}/projects/${encodeURIComponent(s)}/environments`).then((r) => r.environments)))
      .then((lists) => {
        const names = [...new Set(lists.flat())].sort();
        setEnvNames(names);
        setEnvs((had) => Object.fromEntries(names.map((n) => [n, n in had ? had[n] : (suggest(n) ?? '')])));
      })
      .catch((e: Error) => toast(e.message, 'error'));
  }, [projects, chosen.join(',')]);

  const region = orgs?.find((o) => o.slug === org)?.region ?? '';
  const settings: SentrySettings = {
    org,
    region,
    projects: (projects ?? []).filter((p) => chosen.includes(p.id)).map((p) => ({ id: p.id, slug: p.slug })),
    environments: { staging: envNames.filter((n) => envs[n] === 'staging'), production: envNames.filter((n) => envs[n] === 'production') },
  };
  const ready = !!org && settings.projects.length > 0 && settings.environments.staging.length + settings.environments.production.length > 0;

  async function save() {
    setBusy(true);
    try {
      await saveSettings(settings);
      onDone();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h3>Where to read</h3>
      <label className="field-label">
        Organization
        <select className="field-select" value={org} onChange={(e) => (setOrg(e.target.value), setChosen([]))}>
          <option value="">{orgs ? 'Choose…' : 'Reading…'}</option>
          {orgs?.map((o) => (
            <option key={o.slug} value={o.slug}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
      {org ? (
        <fieldset className="monitor-choose">
          <legend>Sentry projects whose code is in this repository (up to 5)</legend>
          {!projects ? <LoaderCircle size={13} className="spin" /> : null}
          {projects?.map((p) => (
            <label key={p.id} className="check-line">
              <input type="checkbox" checked={chosen.includes(p.id)} disabled={!chosen.includes(p.id) && chosen.length >= 5} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id))} /> {p.name} <span className="small muted">{p.slug}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {envNames.length ? (
        <fieldset className="monitor-choose">
          <legend>Environments</legend>
          {envNames.map((n) => (
            <label key={n} className="monitor-env">
              <code>{n}</code>
              <select className="field-select" value={envs[n] ?? ''} onChange={(e) => setEnvs({ ...envs, [n]: e.target.value as MonitorEnv | '' })}>
                <option value="">Not read</option>
                {MONITOR_ENVS.map((e) => (
                  <option key={e} value={e}>
                    {ENV_LABEL[e]}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="row-actions">
        <button className="primary" disabled={!ready || busy} onClick={() => void save()}>
          {busy ? <LoaderCircle size={13} className="spin" /> : null} Save
        </button>
        {current ? (
          <button className="link-button" onClick={onDone}>
            Cancel
          </button>
        ) : null}
        <span className="spacer" />
        {current ? (
          <button className="link-button" onClick={() => void removeSettings().then(onDone).catch((e: Error) => toast(e.message, 'error'))}>
            Stop monitoring this project
          </button>
        ) : null}
        <button className="link-button" onClick={() => void disconnectSentry().catch((e: Error) => toast(e.message, 'error'))} title="Removes the token from your keychain, for every project">
          Disconnect Sentry
        </button>
      </div>
    </section>
  );
}
