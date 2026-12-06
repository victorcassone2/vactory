/**
 * First messages for sessions Vactory starts on the person's behalf.
 * These sessions run in plan mode, so Claude cannot change files until the
 * person approves a plan through Claude Code's normal permission flow.
 */
import type { Experiment, Observation } from '../improve';
import type { Artifact } from './discovery';
import type { ArtifactDetail } from './detail';

const MAX = 6000;
const clip = (s: string | undefined, n = 1500) => (s && s.length > n ? `${s.slice(0, n)}…` : s);

function describe(a: Artifact): string {
  const lines = [`- ${a.name} (${a.kind}, ${a.scopeLabel})`];
  if (a.path) lines.push(`  path: ${a.path}`);
  if (a.description) lines.push(`  description: ${clip(a.description, 300)}`);
  for (const f of a.facts.slice(0, 6)) lines.push(`  ${f.label.toLowerCase()}: ${clip(f.value, 200)}`);
  if (a.loadNote) lines.push(`  when it applies: ${a.loadNote}`);
  return lines.join('\n');
}

function observationText(o: Observation): string {
  const i = o.investigation;
  return [
    `### ${o.title}`,
    `Status: ${o.status}. Source: ${o.source}${o.detectedIn ? `. Detected during: ${o.detectedIn}` : ''}.`,
    o.description && `Description: ${clip(o.description)}`,
    o.evidence && `Evidence: ${clip(o.evidence)}`,
    i.actual && `Actual condition: ${clip(i.actual)}`,
    i.expected && `Expected / target condition: ${clip(i.expected)}`,
    i.cause && `Potential cause (hypothesis): ${clip(i.cause)}`,
    i.originatedIn && `Where it may have originated (hypothesis): ${clip(i.originatedIn, 300)}`,
    i.experiment && `Proposed experiment: ${clip(i.experiment)}`,
    i.result && `Result so far: ${clip(i.result)}`,
    i.learning && `Learning: ${clip(i.learning)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

const GROUND_RULES = `Ground rules:
- Do not modify any files. This session is in plan mode; if you believe a change is warranted, present it as a plan and wait for my approval.
- Distinguish clearly between what you observed in files or output (facts), what you infer, and what is a hypothesis.
- Say "unknown" rather than guessing.`;

export function investigateArtifactPrompt(a: Artifact, d: ArtifactDetail | null, observations: Observation[]): string {
  const related = d?.relationships.filter((r) => r.evidence === 'declared').slice(0, 12).map((r) => `- ${r.direction === 'out' ? 'it' : ''} ${r.how} ${r.label}`.replace(/^- {2}/, '- ')) ?? [];
  return clipAll(`I want to understand one part of the production system Claude Code works within in this project (its configuration: instructions, skills, rules, hooks, permissions, tools).

Artifact:
${describe(a)}
${related.length ? `\nRelationships Vactory found declared in the files:\n${related.join('\n')}` : ''}
${observations.length ? `\nObservations already linked to it:\n${observations.map(observationText).join('\n\n')}` : ''}

Please investigate and explain:
1. Its purpose — what it is meant to achieve.
2. Its behavior — when and how it influences what Claude Code does (load conditions, triggers, scope).
3. Its relationships to other parts of the configuration (CLAUDE.md, rules, skills, hooks, permissions, tools, tests) — read them as needed.
4. Potential limitations, ambiguities, conflicts or risks, and situations where it may not work as intended.

${GROUND_RULES}`);
}

export function improveArtifactPrompt(a: Artifact, observations: Observation[], experiments: Experiment[]): string {
  return clipAll(`I want to consider improving one part of the production system Claude Code works within in this project.

Artifact:
${describe(a)}

${observations.length ? `Observations that may relate to it:\n${observations.map(observationText).join('\n\n')}` : 'No observations are linked to it yet.'}
${experiments.length ? `\nPrevious experiments:\n${experiments.map((e) => `- ${e.change}${e.result ? ` → result: ${clip(e.result, 300)}` : ' (not yet evaluated)'}${e.decision ? ` → decision: ${e.decision}` : ''}`).join('\n')}` : ''}

Please:
1. Read the artifact and whatever it interacts with.
2. Judge whether a change is actually warranted. A change to the production system is not always the right response.
3. If it is, propose the smallest change you would try, why you expect it to help, and how we could evaluate whether it did (what we would observe in future sessions).
4. Present the proposal as a plan. Do not edit anything until I approve it.

${GROUND_RULES}`);
}

export function investigateObservationPrompt(o: Observation, artifacts: Artifact[], sessionContext: string | null, workContext: string | null = null): string {
  return clipAll(`I want to investigate an observation about how work gets done in this project — the production system around Claude Code (product intent, specifications, CLAUDE.md and rules, skills and procedures, permissions, hooks, tools, tests and verification, and human procedures), not only the immediate defect.

Observation:
${observationText(o)}
${sessionContext ? `\nContext from the session where it was observed:\n${sessionContext}` : ''}
${workContext ? `\nThe work it was found in, during Review (before a pull request):\n${workContext}\n\nThis defect got through the work and was caught in Review. Say where it most likely originated: the ticket or specification, the instructions (CLAUDE.md, rules), a skill, a missing or weak verification, or tooling. Then name the smallest change to the production system that would have prevented it, or caught it earlier.` : ''}
${artifacts.length ? `\nProduction artifacts possibly involved:\n${artifacts.map(describe).join('\n')}` : ''}

Please investigate:
1. What actually happened, based on evidence you can find (files, configuration, history). Separate observed facts from hypotheses.
2. Where the issue may have originated, which can differ from where it was detected. Consider: unclear product intent, incomplete specifications, missing knowledge, incorrect or insufficient instructions, inadequate procedures (skills), missing constraints, missing verification, ineffective tooling, human procedures, or an interaction between several of these.
3. Whether a change to the production system is warranted at all, or whether this was an isolated occurrence.
4. If a change seems warranted, the smallest experiment worth trying and how we would know whether it helped.

${GROUND_RULES}`);
}

function clipAll(s: string) {
  const t = s.replace(/\n{3,}/g, '\n\n').trim();
  return t.length > MAX * 2 ? `${t.slice(0, MAX * 2)}\n…(truncated)` : t;
}
