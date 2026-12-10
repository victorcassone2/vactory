/**
 * How a check stands, the same on both check screens (Review's, and an open pull request's): at work and
 * on what, waiting for the person, finished, or stopped before it finished, with a way to go on from there.
 */
import { useEffect, useState } from 'react';
import type { CheckRun } from '../../../shared/work';
import { api } from '../../lib/api';
import { useClock } from '../../lib/clock';
import { describeToolInProgress, leadParagraph, relativeTime } from '../../lib/format';
import { openSessionTab, toast, useStore } from '../../lib/store';
import { Markdown } from '../Markdown';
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
