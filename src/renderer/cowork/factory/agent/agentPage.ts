/*
 * Entry points for opening an agent in Factory's active workspace, and the
 * metadata its hosted Terminal displays above the output.
 */

import { CLAUDE_MODEL_ALIASES, type PlanRestart } from '../../../../shared/factory-contract';
import type { EngineAgentInfo, HostedAgentInfo } from '../../../../shared/factory-launch';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { modelLabel } from '../../lib/settingsTransform';
import { displayFolder } from '../../terminal/userTerminalLabels';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type AgentTarget = string | EngineAgentInfo;
type SelectionListener = (target: AgentTarget, terminalOnly?: boolean) => void;

const selectionListeners = new Set<SelectionListener>();

/* An engine row can open its chat directly. A generic agent link may need to look up its harness. */
export function openFactoryAgentPage(target: AgentTarget): void {
  for (const listener of selectionListeners) listener(target);
}

export function openFactoryAgentTerminal(sessionId: string): void {
  for (const listener of selectionListeners) listener(sessionId, true);
}

export function onOpenFactoryAgentPage(listener: (target: AgentTarget) => void): () => void {
  return onFactoryAgentPageSelection(target => listener(target));
}

export function onFactoryAgentPageSelection(listener: SelectionListener): () => void {
  selectionListeners.add(listener);
  return () => { selectionListeners.delete(listener); };
}

const PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);

/* A model's name without "Claude ": the line already names the harness. */
function withoutClaude(name: string): string {
  return name.replace(/^Claude /, '');
}

/** Claude Code's model aliases, which an agent may name in place of an id,
 * and the name each shows, as the Start box's model menu lists them too. */
export const CLAUDE_ALIASES: ReadonlyMap<string, string> = new Map(
  CLAUDE_MODEL_ALIASES.map(alias => [alias, alias[0].toUpperCase() + alias.slice(1)]),
);

/* "Opus 5.5" for claude-opus-5-5, and "Haiku" for Claude Code's haiku
   alias: the line already says Claude Code. */
export function modelName(model: string): string {
  return CLAUDE_ALIASES.get(model) ?? withoutClaude(modelLabel(model));
}

/* The name Cowork's composer gives a model, as its picker shows it:
   "Sonnet 5.5" for MindsHub's sonnet-5-5 and "GPT-6.1 Sol" for gpt-sol-6-1.
   `models` is the composer's catalog, whose names come from MindsHub's labels
   (displayModelLabel in lib/settingsTransform). The name drops "Claude ", as
   modelName does. An id the catalog doesn't list reads as modelName names it. */
export function catalogModelName(model: string, models: readonly ModelPickerSource[] | undefined): string {
  const name = models?.find(option => option.id === model)?.name;
  return name ? withoutClaude(name) : modelName(model);
}

/* "Claude Code 2.1.322", or "Claude Code" while nothing named the version. */
export function claudeVersion(agent: Pick<HostedAgentInfo, 'cliVersion'>, t: Translate): string {
  return agent.cliVersion ? t('agent.claudeCodeVersion', { version: agent.cliVersion }) : t('agent.claudeCode');
}

/* "Claude Code 2.1.322 · Opus 5.5 · xhigh · ultracode · plan mode". The
   user's own Codex reads "codex · <folder>": its command and its working
   folder, with no folder line under it. */
export function agentTopLine(agent: HostedAgentInfo, t: Translate): string {
  if (agent.harness === 'codex_tab') return t('agent.codexTopLine', { path: agent.cwd });
  const parts = [
    claudeVersion(agent, t),
    agent.model ? modelName(agent.model) : t('agent.defaultModel'),
  ];
  if (agent.effort) parts.push(agent.effort);
  if (agent.ultracode) parts.push(t('agent.ultracode'));
  /* With no mode from the go or the user's settings, Claude Code starts in
     its own default, which can be auto mode, so the line names no mode. */
  const mode = modeLabel(agent, t);
  if (mode) parts.push(mode);
  return parts.join(' · ');
}

/* The mode the agent is in now: the one its hooks or its footer named last,
   else the one it started in. null for one this build has no words for. */
export function modeLabel(agent: Pick<HostedAgentInfo, 'currentMode' | 'permissionMode'>, t: Translate): string | null {
  const mode = agent.currentMode ?? agent.permissionMode;
  return mode && PERMISSION_MODES.has(mode) ? t(`agent.permissionModes.${mode}`) : null;
}

/* "Restarting Build on effort high with Ultracode off.": the line the agent's
   page shows while desktop main starts the agent again for its plan
   (HostedAgentInfo.planRestart). The effort is the lowercase word the
   sidecar's stop at the plan's PostToolUse names, in every locale. */
export function planRestartingLine(t: Translate, agent: string, picks: PlanRestart): string {
  return t('agent.restartingForPlan', { agent, effort: picks.effort, ultracode: picks.ultracode ? 'on' : 'off' });
}

/* The line the agent's page shows while desktop main starts it again, for its
   plan or for the picks the window saved, or null while it doesn't. */
export function restartingLine(t: Translate, agent: string, hosted: HostedAgentInfo | null | undefined): string | null {
  if (hosted?.planRestart) return planRestartingLine(t, agent, hosted.planRestart);
  return hosted?.picksRestart ? t('agent.picks.restarting', { agent }) : null;
}

/* The working folder with the home folder as "~", then the branch it works
   on, or the commit a detached worktree sits at:
   "~/.cowork/worktrees/add-retry (feat/add-retry)". */
export function agentFolderLine(agent: HostedAgentInfo, home: string, branch?: string | null): string {
  const folder = displayFolder(agent.cwd, home);
  const at = branch || agent.commit?.slice(0, 7);
  return at ? `${folder} (${at})` : folder;
}
