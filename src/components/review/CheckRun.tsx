/**
 * How a check stands, the same on both check screens (Review's, and an open pull request's): at work and
 * on what, waiting for the person, finished, or stopped before it finished, with a way to go on from there.
 */
import { Check as CheckIcon, Clock, LoaderCircle, Pause, Play, RotateCw, SquareArrowOutUpRight, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { CheckRun } from '../../../shared/work';
import { api } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { describeToolInProgress, leadParagraph, relativeTime } from '../../lib/format';
import { openSessionTab, sessionHref, toast, useStore } from '../../lib/store';
import { Markdown } from '../Markdown';
import { MenuButton, Sheet } from '../Sheet';
import { SkillChooser, type ChoosableSkill } from '../SkillChooser';
import type { StatusTone } from '../StatusDot';

const STATE: Record<CheckRun['state'], { label: string; tone: StatusTone }> = {
  running: { label: 'Running', tone: 'working' },
  waiting: { label: 'Waiting for you', tone: 'amber' },
  background: { label: 'Working in the background', tone: 'working' },
  finished: { label: 'Finished', tone: 'green' },
  interrupted: { label: 'Interrupted before it finished', tone: 'amber' },
  error: { label: 'Ended with an error', tone: 'red' },
};
const AT_WORK: CheckRun['state'][] = ['running', 'waiting', 'background'];
/** Read again this often while a check is at work, for its step and its last output. */
const POLL_MS = 15_000;
/** Said nothing for this long: it may be stuck, or in one long step (a test suite, a sub-agent). */
const QUIET_MS = 10 * 60_000;
const CONTINUE = 'Continue from where you stopped.';

/** The checks' reports, read again when a check's session changes state, and every 15 s while one is at work. */
export function useCheckReports<R extends { checkId: string; run: CheckRun }>(url: string, checks: { sessionId: string }[], version: unknown = ''): Record<string, R> {
  const [reports, setReports] = useState<Record<string, R>>({});
  const live = useStore((s) => checks.map((c) => `${s.statuses[c.sessionId]?.status}|${s.statuses[c.sessionId]?.turnEndedAt ?? ''}|${s.statuses[c.sessionId]?.background ?? 0}`).join(','));
  const atWork = Object.values(reports).some((r) => AT_WORK.includes(r.run.state));
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!atWork) return;
    const t = setInterval(() => setTick((n) => n + 1), POLL_MS);
    return () => clearInterval(t);
  }, [atWork]);
  useEffect(() => {
    if (!checks.length) return;
    let alive = true;
    void api<R[]>(url).then((list) => alive && setReports(Object.fromEntries(list.map((r) => [r.checkId, r]))), () => {});
    return () => {
      alive = false;
    };
  }, [url, checks.length, live, tick, version]);
  return reports;
}

/** The state's dot and words, for the check's first line; nothing until its report is read. */
export function checkRunLabel(run: CheckRun | undefined) {
  return run ? STATE[run.state] : { label: '', tone: '' as StatusTone };
}

const oneLine = (s: string, max: number) => {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

/**
 * What a check not finished is doing, or where it stopped (Observed). `again` runs the skill as a new
 * check; Continue sends its session a message, unless it checked code that has changed since (`stale`).
 */
export function CheckRunDetail({ run, excerpt, sessionId, stale, again }: { run: CheckRun; excerpt?: string; sessionId: string; stale: boolean; again?: () => Promise<void> }) {
  useClock();
  const [busy, setBusy] = useState(false);
  if (run.state === 'finished') return null;
  const at = run.at ? Date.parse(run.at) : 0;
  const since = at ? relativeTime(at).toLowerCase() : '';
  const quiet = run.state !== 'waiting' && AT_WORK.includes(run.state) && at > 0 && Date.now() - at > QUIET_MS;
  const step = run.step ? describeToolInProgress(run.step) : null;
  const doing =
    run.state === 'running'
      ? step
        ? `${step.verb} ${step.target}`.trim()
        : run.thinking
          ? 'Thinking'
          : 'Working'
      : run.state === 'waiting'
        ? run.step?.name === 'AskUserQuestion'
          ? 'Asks you a question'
          : `Asks permission${step ? `: ${`${step.verb} ${step.target}`.trim()}` : ''}`
        : run.state === 'background'
          ? `${run.background ?? 0} ${run.background === 1 ? 'task' : 'tasks'} in the background`
          : run.state === 'error'
            ? oneLine(run.error ?? 'Claude Code reported an error.', 300)
            : '';
  const act = async (what: () => Promise<void>) => {
    setBusy(true);
    try {
      await what();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const goOn = () =>
    act(async () => {
      await api(`/sessions/${sessionId}/messages`, { method: 'POST', body: { text: CONTINUE } });
      toast('The check goes on in its session.', 'info', { label: 'Open', run: () => openSessionTab(sessionId) });
    });
  const stopped = run.state === 'interrupted' || run.state === 'error';
  return (
    <div className="check-run">
      <p className="small">
        {doing}
        {since ? <span className={quiet ? 'check-quiet' : ''}>{`${doing ? ' · ' : ''}${stopped ? (doing ? 'stopped' : 'Stopped') : run.state === 'waiting' ? 'asked' : 'last output'} ${since}`}</span> : null}
      </p>
      {excerpt && run.state !== 'waiting' ? (
        <p className="small check-last" title={excerpt}>
          Its last message: “{oneLine(excerpt, 200)}”
        </p>
      ) : null}
      {stopped && again ? (
        <div className="flex check-verdict">
          {stale ? null : (
            <button className="secondary bordered tiny" disabled={busy} title="Send its session a message to go on where it stopped" onClick={() => void goOn()}>
              Continue
            </button>
          )}
          <button className="secondary bordered tiny" disabled={busy} title="Start the skill again as a new check" onClick={() => void act(again)}>
            Run again
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** A finished check's report: its first paragraph (what it found, in a line), and the rest on Show more. */
export function ReportText({ text }: { text: string }) {
  const [more, setMore] = useState(false);
  const { lead, rest } = leadParagraph(text);
  return (
    <div className="check-report">
      <Markdown text={more || !rest ? text : lead} />
      {rest ? (
        <button className="link-button check-more" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ a check, as a card (design-pass.md)

/** The check's state as an icon whose colour and shape agree with its words. */
function CheckIconOf({ run, quiet }: { run?: CheckRun; quiet: boolean }) {
  const state = run?.state;
  const [Icon, tone, spin] =
    state === 'finished'
      ? [CheckIcon, 'green', false]
      : state === 'running' || state === 'background'
        ? quiet
          ? [Clock, 'amber', false]
          : [LoaderCircle, 'blue', true]
        : state === 'waiting'
          ? [null, 'amber', false]
          : state === 'interrupted'
            ? [Pause, 'amber', false]
            : state === 'error'
              ? [X, 'red', false]
              : [null, '', false];
  return (
    <span className={`check-icon ${tone}`} aria-hidden>
      {Icon ? <Icon size={11} strokeWidth={2.6} className={spin ? 'spin' : ''} /> : state === 'waiting' ? '?' : null}
    </span>
  );
}

const QUIET = 10 * 60_000;

/**
 * One check: its state, whether its code changed since (`staleText`), the way to run it again and to open its
 * session; then where it stands if it has not finished, Claude's report, and what it proposes (`children`).
 * The same on Review and on someone else's pull request.
 */
export function CheckCard({ skill, sessionId, startedAt, run, excerpt, finished, stale, staleText, meta, again, children }: { skill: string; sessionId: string; startedAt: string; run?: CheckRun; excerpt?: string; finished: boolean; stale: boolean; staleText: string; meta?: ReactNode; again?: () => Promise<void>; children?: ReactNode }) {
  useClock();
  const href = useStore((s) => sessionHref(s, sessionId));
  const [busy, setBusy] = useState(false);
  const label = checkRunLabel(run).label;
  const at = run?.at ? Date.parse(run.at) : 0;
  const quiet = !!run && (run.state === 'running' || run.state === 'background') && at > 0 && Date.now() - at > QUIET;
  const stopped = run?.state === 'interrupted' || run?.state === 'error';
  const runAgain = async () => {
    if (!again) return;
    setBusy(true);
    try {
      await again();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="check-card" aria-label={`/${skill}`}>
      <div className="check-card-head">
        <CheckIconOf run={run} quiet={quiet} />
        <b className="check-card-name">{skill}</b>
        <span className="check-card-state">
          {finished ? `Finished ${relativeTime(at || Date.parse(startedAt)).toLowerCase()}` : `${label ? `${label} · started` : 'Started'} ${relativeTime(Date.parse(startedAt)).toLowerCase()}`}
          {meta}
        </span>
        {stale ? (
          <span className="pill amber" title={staleText}>
            Out of date
          </span>
        ) : null}
        <span className="spacer" />
        {again && (finished || stale) && !stopped ? (
          <button className={stale ? 'secondary bordered tiny' : 'link'} disabled={busy} onClick={() => void runAgain()} title="Start the skill again as a new check">
            {busy ? <LoaderCircle size={12} className="spin" /> : <RotateCw size={12} />} Run again
          </button>
        ) : null}
        <a className="icon-button" href={href} target="_blank" rel="noopener" title="Open its session" aria-label={`Open the session of /${skill}`}>
          <SquareArrowOutUpRight size={13} />
        </a>
      </div>
      {run && !finished ? <CheckRunDetail run={run} excerpt={excerpt} sessionId={sessionId} stale={stale} again={again} /> : null}
      {!run ? (
        <p className="check-card-body small">
          <LoaderCircle size={11} className="spin" /> Reading its session…
        </p>
      ) : null}
      {finished && excerpt ? (
        <div className="check-card-report">
          <span className="check-card-claude" title="What Claude reported in the check's session. Not verified by Vactory.">
            Claude’s report
          </span>
          <ReportText text={excerpt} />
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * Run a check (V3): a session starts only from a choice in this menu. It lists the skills chosen for checks
 * (or, until the person chooses, the suggested ones) with when each last ran here; its last item chooses them.
 */
export function RunCheckMenu({ skills, pref, suggest, lastRun, onChoose, run, primary = false }: { skills: ChoosableSkill[]; pref: string[] | null; suggest: (s: ChoosableSkill) => boolean; lastRun: (skill: string) => string | undefined; onChoose: (names: string[]) => Promise<void>; run: (skill: string) => Promise<void>; primary?: boolean }) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const chosen = pref ? skills.filter((s) => pref.includes(s.name)) : skills.filter(suggest);
  async function start(skill: string) {
    setBusy(skill);
    try {
      await run(skill);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      <MenuButton
        className={primary ? 'primary tiny' : 'secondary bordered tiny'}
        label={
          <>
            {busy ? <LoaderCircle size={12} className="spin" /> : <Play size={11} />} Run a check
          </>
        }
        items={[
          ...chosen.map((s) => {
            const last = lastRun(s.name);
            return { label: s.name, hint: last ? `Ran ${last}` : s.description || 'Not run here yet', disabled: !!busy, run: () => void start(s.name) };
          }),
          { label: chosen.length ? 'Choose which skills appear…' : 'Choose the skills for checks…', run: () => setChoosing(true), separated: chosen.length > 0 },
        ]}
      />
      {choosing ? (
        <Sheet
          title="Skills in Run a check"
          subtitle="The skills that verify or review a change. Each runs in its own Claude Code session when you choose it."
          onClose={() => setChoosing(false)}
          actions={
            <button className="primary" onClick={() => setChoosing(false)}>
              Done
            </button>
          }
        >
          <SkillChooser skills={skills} chosen={chosen.map((s) => s.name)} onChange={onChoose} />
        </Sheet>
      ) : null}
    </>
  );
}
