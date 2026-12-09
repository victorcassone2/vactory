/**
 * The Skills screen's vocabulary (docs/plans/skill-tiers.md): what helps Claude Code work, in three
 * tiers. Personal: on this Mac, in every project. Experimental: in this project, not committed.
 * Project: committed, so everyone who clones the repository has it.
 */
export const TIERS = ['personal', 'experimental', 'project'] as const;
export type Tier = (typeof TIERS)[number];

export const TIER_LABEL: Record<Tier, string> = { personal: 'Personal', experimental: 'Experimental', project: 'Project' };
export const TIER_HINT: Record<Tier, string> = {
  personal: 'This Mac · every project',
  experimental: 'This project · only you · not committed',
  project: 'This project · everyone · in the repository',
};
/** Claude Code's own name for each tier's scope (its docs and CLI use these). */
export const TIER_SCOPE: Record<Tier, 'user' | 'local' | 'project'> = { personal: 'user', experimental: 'local', project: 'project' };

export type TierKind = 'skill' | 'command' | 'agent' | 'plugin' | 'mcp-server';
export const TIER_KIND_LABEL: Record<TierKind, string> = { skill: 'Skill', command: 'Command', agent: 'Agent', plugin: 'Plugin', 'mcp-server': 'MCP server' };
export const KIND_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'skill', label: 'Skills' },
  { id: 'command', label: 'Commands' },
  { id: 'agent', label: 'Agents' },
  { id: 'plugin', label: 'Plugins' },
  { id: 'mcp-server', label: 'MCP servers' },
] as const;
export type KindFilter = (typeof KIND_FILTERS)[number]['id'];

/** Where an item can go from here; `reason` says why not, when it cannot. */
export interface TierMove {
  to: Tier;
  allowed: boolean;
  /** Through a branch and Review (to or from Project), not at once. */
  viaReview: boolean;
  reason?: string;
}

export interface TierItem {
  /** Stable while the item stays where it is: "<kind>:<tier>:<path or name>". */
  id: string;
  kind: TierKind;
  /** What Claude Code calls it: the skill's name, /command, the agent's name, plugin@marketplace, the server's name. */
  name: string;
  description?: string;
  invocation?: 'both' | 'manual' | 'claude';
  tier: Tier;
  /** Why it is in this tier, in a few words ("Ignored by .git/info/exclude, line 7"). */
  why: string;
  /** Where it lives, for display (~ for the home folder; relative to the project). */
  displayPath?: string;
  /** The file to show on its page (a skill's SKILL.md, a command's or agent's file). */
  file?: string;
  /** The same item in System's inventory: its page reuses System's artifact detail and files. */
  artifactId?: string;
  /** Not committed and not ignored: the next `git add -A` would commit it (T-D2). */
  notIgnored?: boolean;
  /** Committed, with changes in the project's folder that are not. */
  changed?: boolean;
  /** Another item has the same name; `wins` when Claude Code's documented order says which one is used. */
  sameName?: { tier: Tier; kind: TierKind; wins?: 'this' | 'other' };
  plugin?: { marketplace: string; version?: string; enabled: boolean; installed: boolean; contents: string[]; fromFolder: boolean };
  mcp?: { transport: string; target?: string };
  /** A move through Review that is open. */
  pending?: { workItemId: string; to: Tier; title: string };
  moves: TierMove[];
}

export interface TierBoard {
  items: TierItem[];
  /** Available but not movable: claude.ai's, plugins' and the organization's. */
  provided: { anthropic: number; plugin: number; organization: number };
  /** The project folder's branch, when it is not the base: Project shows what is committed there. */
  folderBranch?: string;
  base?: string;
  isRepo: boolean;
  readAt: string;
}
