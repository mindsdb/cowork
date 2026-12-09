/*
 * Entry points for opening an agent in Factory's active workspace, and the
 * metadata its hosted Terminal displays above the output.
 */

import type { EngineAgentInfo, HostedAgentInfo } from '../../../../shared/factory-launch';
import { modelLabel } from '../../lib/settingsTransform';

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

/* "Opus 5.5" for claude-opus-5-5: the line already says Claude Code. */
export function modelName(model: string): string {
  return modelLabel(model).replace(/^Claude /, '');
}

/* "Claude Code 2.1.322", or "Codex 0.173.0" for the user's own Codex. */
function cliName(agent: HostedAgentInfo, t: Translate): string {
  const version = agent.claudeVersion;
  if (agent.harness === 'codex_tab') return version ? t('agent.codexVersion', { version }) : t('agent.codex');
  return version ? t('agent.claudeCodeVersion', { version }) : t('agent.claudeCode');
}

/* "Claude Code 2.1.322 · Opus 5.5 · xhigh · ultracode · plan mode", or
   "Codex 0.173.0 · default model · high". */
export function agentTopLine(agent: HostedAgentInfo, t: Translate): string {
  const parts = [cliName(agent, t), agent.model ? modelName(agent.model) : t('agent.defaultModel')];
  if (agent.effort) parts.push(agent.effort);
  if (agent.ultracode) parts.push(t('agent.ultracode'));
  /* With no mode from the go or the user's settings, Claude Code starts in
     its own default, which can be auto mode, so the line names no mode. */
  if (agent.permissionMode && PERMISSION_MODES.has(agent.permissionMode)) {
    parts.push(t(`agent.permissionModes.${agent.permissionMode}`));
  }
  return parts.join(' · ');
}

/* The working folder, and the commit a detached worktree sits at. */
export function agentFolderLine(agent: HostedAgentInfo, t: Translate): string {
  return agent.commit
    ? t('agent.worktree', { path: agent.cwd, commit: agent.commit.slice(0, 7) })
    : t('agent.folder', { path: agent.cwd });
}
