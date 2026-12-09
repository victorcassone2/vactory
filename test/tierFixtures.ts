/** A project with items in every tier, for the skill-tiers tests. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRepo } from './helpers';

export function write(root: string, rel: string, text = 'body\n') {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}
export const skill = (name: string, extra = '') => `---\nname: ${name}\ndescription: The ${name} skill\n${extra}---\nDo ${name}.\n`;

/** A project like the person's: committed items, items in .git/info/exclude (with and without a trailing slash), and one neither. */
export function tieredProject(dir: string) {
  const { root } = gitRepo(dir);
  write(root, '.claude/skills/shared/SKILL.md', skill('shared'));
  write(root, '.claude/skills/edited/SKILL.md', skill('edited'));
  write(root, '.claude/commands/ship.md', '---\ndescription: Ship it\n---\nShip.\n');
  git(root, 'add', '.claude');
  git(root, 'commit', '-q', '-m', 'shared items');
  git(root, 'push', '-q', 'origin', 'staging');
  write(root, '.claude/skills/edited/SKILL.md', skill('edited') + 'More.\n');
  write(root, '.claude/skills/trying/SKILL.md', skill('trying', 'disable-model-invocation: true\n'));
  write(root, '.claude/skills/slashed/SKILL.md', skill('slashed'));
  write(root, '.claude/skills/loose/SKILL.md', skill('loose'));
  write(root, '.claude/agents/helper.md', '---\nname: helper\ndescription: Helps\n---\nHelp.\n');
  writeFileSync(join(root, '.git', 'info', 'exclude'), '# git ls-files --others --exclude-from=.git/info/exclude\n/.claude/skills/trying\n/.claude/skills/slashed/\n/.claude/agents/helper.md\n');
  return root;
}
