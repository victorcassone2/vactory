/**
 * A card of skill buttons: the skills the person chose for it (a preference), or until they choose,
 * the ones whose name or description suggests them. Used to refine tickets, run checks in Review and
 * reflect on finished work.
 */
import { Diamond, LoaderCircle } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { toast } from '../lib/store';

export interface ChoosableSkill {
  name: string;
  description: string;
  scopeLabel?: string;
}

export function SkillButtons({
  title,
  intro,
  skills,
  pref,
  suggest,
  suggestNote,
  emptyHint,
  onChoose,
  run,
  children,
}: {
  title: string;
  intro?: ReactNode;
  skills: ChoosableSkill[];
  /** The person's choice; null until they choose. */
  pref: string[] | null;
  suggest: (s: ChoosableSkill) => boolean;
  /** Why the suggested ones are suggested. */
  suggestNote?: string;
  /** What the skills are for, after "Choose the skills". */
  emptyHint: string;
  onChoose: (names: string[]) => Promise<void>;
  run: (skill: string) => Promise<void>;
  /** Shown under the buttons (e.g. the runs so far). */
  children?: ReactNode;
}) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const chosen = useMemo(() => (pref ? skills.filter((s) => pref.includes(s.name)) : skills.filter(suggest)), [pref, skills, suggest]);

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
    <section className="card">
      <div className="card-head">
        <h3>{title}</h3>
        <button className="link" onClick={() => setChoosing(!choosing)}>
          {choosing ? 'Done' : 'Choose skills'}
        </button>
      </div>
      {intro ? <p className="small">{intro}</p> : null}
      {chosen.length ? (
        <div className="skill-buttons">
          {chosen.map((s) => (
            <button key={s.name} className="skill-button" title={s.description} disabled={!!busy} onClick={() => void start(s.name)}>
              {busy === s.name ? <LoaderCircle size={12} className="spin" /> : <Diamond size={12} />} {s.name}
            </button>
          ))}
        </div>
      ) : !choosing ? (
        <p className="small">
          No skills chosen.{' '}
          <button className="link" onClick={() => setChoosing(true)}>
            Choose the skills
          </button>{' '}
          {emptyHint}
        </p>
      ) : null}
      {suggestNote && !pref && chosen.length && !choosing ? <p className="card-note">{suggestNote}</p> : null}
      {choosing ? <SkillChooser skills={skills} chosen={chosen.map((s) => s.name)} onChange={onChoose} /> : null}
      {children}
    </section>
  );
}

export function SkillChooser({ skills, chosen, onChange }: { skills: ChoosableSkill[]; chosen: string[]; onChange: (names: string[]) => Promise<void> }) {
  if (!skills.length) return <p className="small">This project has no skills you can start. Skills live in .claude/skills, in the project or in your home folder.</p>;
  const toggle = (name: string, on: boolean) => void onChange(on ? [...chosen, name] : chosen.filter((n) => n !== name)).catch((err: Error) => toast(err.message, 'error'));
  return (
    <div className="skill-chooser">
      {skills.map((s) => (
        <label key={s.name} className="skill-option">
          <input type="checkbox" checked={chosen.includes(s.name)} onChange={(e) => toggle(s.name, e.target.checked)} />
          <span>
            <span className="skill-option-name">/{s.name}</span>
            <small className="small">{s.description || s.scopeLabel}</small>
          </span>
        </label>
      ))}
    </div>
  );
}
