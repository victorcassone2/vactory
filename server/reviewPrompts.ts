/**
 * Messages Vactory sends to Claude Code for the Review phase. Same style as ticketPrompts.ts and
 * system/prompts.ts: the skill first (when there is one), then context, then ground rules that
 * separate what was verified from what is inferred and say "unknown" rather than guess.
 */
import type { CommitInfo, Finding, WorkItem } from '../shared/work';

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(truncated)` : s);

/** Back to Work: the person's note, and the findings they chose, to the session that did the work. */
export function sendBackPrompt(note: string, findings: Finding[], item: WorkItem): string {
  const list = findings.length
    ? `\n\nFindings from review to address:\n${findings.map((f, i) => `${i + 1}. ${clip(f.text.trim(), 4000)}${f.file ? `\n   File: ${f.file}` : ''}`).join('\n')}`
    : '';
  return `I reviewed this work${item.ticket ? ` (${item.ticket.identifier})` : ''} and it needs more before a pull request.

${clip(note.trim(), 20_000)}${list}

When you are done, say what you changed for each point, and what you verified and how.`;
}

export interface CheckContext {
  base: string;
  branch: string;
  stat: string;
  commits: CommitInfo[];
}

function workContext(item: WorkItem, c: CheckContext): string {
  const ticket = item.ticket ? `Ticket: ${item.ticket.identifier}${item.ticket.title ? ` ${item.ticket.title}` : ''}${item.ticket.url ? `\n${item.ticket.url}` : ''}\n` : '';
  const log = c.commits.length ? c.commits.slice(0, 50).map((x) => `- ${x.sha.slice(0, 7)} ${x.subject}`).join('\n') : '(no commits yet; the changes are uncommitted)';
  return `${ticket}Branch: ${c.branch}, against ${c.base}

Changes (git diff --stat against the merge-base):
${clip(c.stat || '(none committed)', 8000)}

Commits:
${log}`;
}

/** A check: one skill, run in its own session in the work's checkout. Claude reports; the person decides. */
export function checkPrompt(skill: string, item: WorkItem, c: CheckContext): string {
  return `/${skill}${item.ticket ? ` ${item.ticket.identifier}` : ''}

This session checks finished work before a pull request: ${item.title || 'the changes on this branch'}.

${workContext(item, c)}

Ground rules:
- Use the ${skill} skill to review or verify the changes on this branch against ${c.base}. That is the scope.
- Report findings as a list. Give each a severity (blocker, major or minor) and its evidence: the file and line, the command you ran and what it printed, or what you observed.
- Separate what you verified from what you infer, and say "unknown" rather than guessing.
- Do not modify tracked files, commit or push. Commands that run tests, build or read are fine.
- End with one line: "Verdict: passed" or "Verdict: found issues". I make the final decision.`;
}

/**
 * Reflect on this work: the person's improvement skills, run on the item's sessions in plan mode. The
 * subject is how the work was done (the production system), not the code.
 */
export function reflectPrompt(skill: string, item: WorkItem, sessions: { sessionId: string; role: string; skill?: string; transcript: string | null }[]): string {
  const list = sessions.map((s) => `- ${s.role}${s.skill ? ` /${s.skill}` : ''}: session ${s.sessionId}${s.transcript ? `, transcript ${s.transcript}` : ''}`).join('\n');
  const checks = item.checks.map((c) => `- /${c.skill}: ${c.verdict ? (c.verdict.result === 'passed' ? 'passed' : 'found issues') : 'no verdict'} (my decision)`).join('\n');
  const findings = item.findings.map((f) => `- [${f.status}] ${clip(f.text.trim(), 600)}`).join('\n');
  return `/${skill} ${sessions.map((s) => s.sessionId).join(' ')}

Reflect on a finished piece of work: ${item.title || 'untitled'}${item.ticket ? ` (${item.ticket.identifier})` : ''}. The subject is how the work was done here, the production system (ticket, instructions, skills, verification, tooling), not the code.

Its Claude Code sessions:
${list}
${checks ? `\nChecks in Review:\n${checks}` : ''}${findings ? `\n\nFindings in Review:\n${findings}` : ''}

Ground rules:
- This session is in plan mode: propose changes; do not make them until I approve.
- Separate what the transcripts show from what you infer, and say "unknown" rather than guessing.`;
}

/** Draft with Claude: a title and description for the pull request, from the work and its context. */
export function prDraftPrompt(item: WorkItem, c: CheckContext, workSummary: string | null, template: { path: string; text: string } | null): string {
  return `Draft the title and description of a pull request for this work: ${item.title || 'the changes on this branch'}.

${workContext(item, c)}
${workSummary ? `\nWhat the work session reported at the end (Reported by Claude, not verified):\n${clip(workSummary, 6000)}\n` : ''}${template ? `\nThe repository's pull request template (${template.path}); follow its structure:\n${clip(template.text, 8000)}\n` : ''}
Write it for the reviewer: what changed and why, how it was verified, and anything they should look at closely. If the work produced an Evidence section (for example from the implement-spec skill), include it. Say "unknown" rather than claiming verification that did not happen.${item.ticket ? ` Mention ${item.ticket.identifier}.` : ''}

Answer with exactly two blocks and nothing else:
\`\`\`pr-title
one line
\`\`\`
\`\`\`pr-body
the description, in Markdown
\`\`\``;
}

/** The title and body from a draft answer; null when the answer does not follow the contract. */
export function parsePrDraft(text: string): { title: string; body: string } | null {
  const title = /```pr-title[^\n]*\n([\s\S]*?)\n```/.exec(text)?.[1]?.trim();
  const start = text.indexOf('```pr-body');
  if (!title || start < 0) return null;
  const from = text.indexOf('\n', start) + 1;
  const end = text.lastIndexOf('\n```');
  if (from <= 0 || end < from) return null;
  return { title: title.split('\n')[0].slice(0, 250), body: text.slice(from, end).trim() };
}
