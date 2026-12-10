/**
 * The vocabulary of the System and Improve workspaces, shared by server and UI.
 * Data types are defined next to the code that produces them and re-exported
 * here as types only (nothing server-side is bundled into the UI).
 */
import type { Artifact } from '../server/system/discovery';
import type { EffectiveConfig } from '../server/system/effective';
export type { Artifact, Category, Inventory, Kind, Scope } from '../server/system/discovery';
export type { EffectiveConfig } from '../server/system/effective';
export type { ArtifactDetail, ObservedUse, ProcedureStep, Relationship } from '../server/system/detail';
export type { Experiment, GitSnapshot, Observation, SessionLink } from '../server/improve';

/** The conceptual roles in the production system map. */
export const CATEGORIES = [
  { id: 'intent', label: 'Intent & specifications', role: 'What should be true', examples: 'README, specs, plans' },
  { id: 'instructions', label: 'Instructions', role: 'What Claude is told', examples: 'CLAUDE.md and imports' },
  { id: 'procedures', label: 'Procedures', role: 'How work is done', examples: 'Skills, commands, agents' },
  { id: 'constraints', label: 'Constraints', role: 'What is allowed', examples: 'Rules, permissions, settings' },
  { id: 'capabilities', label: 'Capabilities', role: 'What Claude can use', examples: 'MCP servers, plugins' },
  { id: 'interventions', label: 'Interventions', role: 'What runs automatically', examples: 'Hooks' },
  { id: 'verification', label: 'Verification', role: 'How results are checked', examples: 'Tests, CI checks' },
] as const;
export type CategoryId = (typeof CATEGORIES)[number]['id'];

export const KIND_LABEL: Record<string, string> = {
  'claude-md': 'Instructions file',
  rule: 'Rule',
  skill: 'Skill',
  command: 'Command',
  agent: 'Sub-agent',
  hook: 'Hook',
  settings: 'Settings',
  'mcp-server': 'MCP server',
  plugin: 'Plugin',
  spec: 'Specification',
  verification: 'Verification',
};

/** Who can start a skill or command, as a short list label (the detail panel gives the full sentence). */
export const INVOCATION_LABEL = {
  both: 'Auto or manual',
  manual: 'Manual',
  claude: 'Auto only',
} as const;
export const INVOCATION_HINT = {
  both: 'Claude uses it on its own when its description fits; you can also run it with /',
  manual: 'Runs only when you type / and its name (disable-model-invocation: true)',
  claude: 'Only Claude uses it; it is not in your / menu (user-invocable: false)',
} as const;

export const STATUS_LABEL = {
  observed: 'Observed',
  investigating: 'Investigating',
  experimenting: 'Experimenting',
  evaluated: 'Evaluated',
  closed: 'Closed',
} as const;
export const STATUSES = Object.keys(STATUS_LABEL) as (keyof typeof STATUS_LABEL)[];

export const SOURCE_LABEL = {
  'factory-session': 'Claude Code session',
  'human-correction': 'Human correction',
  'agent-assumption': 'Incorrect agent assumption',
  'spec-ambiguity': 'Specification ambiguity',
  'verification-failure': 'Verification failure',
  'code-review': 'Code review',
  qa: 'QA defect',
  production: 'Production bug',
  'manual-intervention': 'Repeated manual intervention',
  tooling: 'Tooling issue',
  'delay-rework': 'Delay or rework',
  other: 'Other',
} as const;

/** Suggestions for where in the process something was detected (free text is allowed). */
export const PROCESS_POINTS = ['Specification', 'Implementation', 'Verification', 'Review', 'Code review', 'Staging', 'QA', 'Release', 'Production'];

const SOURCE_FOR_SCOPE: Record<string, string> = { user: 'userSettings', project: 'projectSettings', local: 'localSettings', managed: 'policySettings', plugin: 'pluginHook' };

/**
 * Whether Claude Code reported this artifact as in effect in the last configuration read.
 * undefined: Claude Code does not report this kind of artifact individually (CLAUDE.md, rules, agents, tests).
 */
export function reportedStatus(a: Artifact, eff: EffectiveConfig): { status: 'reported' | 'not-reported'; detail: string; capturedAt: string } | undefined {
  const yes = (detail: string) => ({ status: 'reported' as const, detail, capturedAt: eff.capturedAt });
  const no = (detail: string) => ({ status: 'not-reported' as const, detail, capturedAt: eff.capturedAt });
  const name = a.name.replace(/^\//, '');
  switch (a.kind) {
    case 'skill':
    case 'command': {
      const c = eff.commands.find((x) => x.name === name || x.name.endsWith(`:${name}`));
      return c ? yes(`Available in the session${c.source ? ` (${c.source})` : ''}`) : no('Not in the command list Claude Code reported');
    }
    case 'hook': {
      const h = eff.hooks.find((x) => x.event === a.hook?.event && (x.matcher ?? '') === (a.hook?.matcher ?? '') && x.source === SOURCE_FOR_SCOPE[a.scope]);
      return h ? yes(`Registered (${h.sourceLabel ?? h.source})`) : no('Not in the hook list Claude Code reported');
    }
    case 'settings': {
      const key = SOURCE_FOR_SCOPE[a.scope];
      const rules = eff.permissionRules.filter((r) => r.source === key).length;
      return key && eff.settingSources.includes(key) ? yes(`Loaded as ${key}${rules ? `; ${rules} permission rule${rules > 1 ? 's' : ''}` : ''}`) : no('Not among the setting sources Claude Code reported');
    }
    case 'mcp-server': {
      const m = eff.mcp.find((x) => x.name === a.name);
      return m ? yes(`Status: ${m.status}${m.tools ? ` · ${m.tools} tools` : ''}`) : no('Not in the MCP servers Claude Code reported');
    }
    case 'plugin':
      return eff.enabledPlugins.some((k) => a.id.endsWith(`:${k}`)) ? yes('Enabled in the effective settings') : no('Not enabled in the effective settings');
    default:
      return undefined;
  }
}
