/**
 * First messages for sessions started from a ticket. The ticket is included as Linear has it now, so
 * Claude works from the version the person honed even where the Linear integration is not available.
 */
import { descriptionImages, type TicketDetail } from '../shared/tickets';

const MAX_DESCRIPTION = 60_000;

/** `attached`: how many images are attached to the message alongside the text. */
function ticketText(t: TicketDetail, attached = 0): string {
  const facts = [
    `Status: ${t.state.name}`,
    `Priority: ${t.priorityLabel}`,
    `Assignee: ${t.assignee?.name ?? 'unassigned'}`,
    `Team: ${t.team.name}`,
    t.project ? `Project: ${t.project.name}` : '',
    t.labels.length ? `Labels: ${t.labels.map((l) => l.name).join(', ')}` : '',
  ].filter(Boolean);
  const description = t.description.trim()
    ? t.description.length > MAX_DESCRIPTION
      ? `${t.description.slice(0, MAX_DESCRIPTION)}\n…(truncated; the full description is in Linear)`
      : t.description.trim()
    : '(no description)';
  const head = [`Ticket ${t.identifier}: ${t.title}`, t.url, facts.join(' · '), ...(t.parent ? [`Parent: ${t.parent.identifier} ${t.parent.title}`] : [])].join('\n');
  const images = descriptionImages(t.description).length;
  const where = !attached ? 'the Linear integration can show them if you need them' : attached >= images ? 'they are attached to this message' : `${attached} of them are attached to this message`;
  const imageNote = images ? `\n\n(The description embeds ${images} image${images > 1 ? 's' : ''} stored in Linear; ${where}.)` : '';
  return `${head}\n\nDescription (from Linear, as of ${new Date().toISOString()}):\n${description}${imageNote}`;
}

/** Refining starts in plan mode: Claude reviews and proposes; the ticket and the code stay as they are. */
export function refineTicketPrompt(t: TicketDetail, skill: string): string {
  return `/${skill} ${t.identifier}

This session is for improving Linear ticket ${t.identifier} before development starts: the ticket, not the code.

${ticketText(t)}

Please:
1. Use the ${skill} skill to review the ticket: what is missing, ambiguous or contradictory, and which questions only product can answer.
2. Check what the ticket says about how things work today against the code where that helps, and say what you verified.
3. Propose an improved description, written out in full as Markdown, so I can apply it.

Ground rules:
- Do not write code or modify files. This session is in plan mode.
- Do not change the Linear issue or post to Linear unless I ask you to.
- Separate what you verified from what you infer, and say "unknown" rather than guessing.`;
}

/** The handoff into development: the ticket as honed, plus the person's own notes. */
/** The branch work in the project's folder goes on (a worktree has its own): whether it exists, else what it starts from. */
export interface FolderBranch {
  name: string;
  exists: boolean;
  from: string;
}

/**
 * Starting work on a ticket. In the project's folder, Claude is asked to put the work on its own
 * branch first: Claude Code switches branches, never Vactory, and Vactory then records the branch
 * the session works on (K6).
 */
export function workTicketPrompt(t: TicketDetail, notes: string, skill?: string, ticketImagesAttached = 0, branch?: FolderBranch): string {
  const head = skill ? `/${skill} ${t.identifier}\n\n` : '';
  const onBranch = branch
    ? `\n\nThis work happens in the project's own folder (not a worktree), on its own branch, \`${branch.name}\`. Before you change any code, ${
        branch.exists ? `switch to it (\`git switch ${branch.name}\`)` : `create it from \`${branch.from}\` (\`git switch -c ${branch.name} ${branch.from}\`)`
      }, and stay on it for this work. If the folder has uncommitted changes, ask me what to do with them first: they would come along to the branch.`
    : '';
  return `${head}Let's start work on Linear ticket ${t.identifier}.${onBranch}

${ticketText(t, ticketImagesAttached)}${notes.trim() ? `\n\nNotes from me before you start:\n${notes.trim()}` : ''}`;
}
