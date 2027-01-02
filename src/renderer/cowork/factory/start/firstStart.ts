import {
  CLAUDE_MODEL_ALIASES, CODEX_START_EFFORTS, ENGINE_PERMISSION_MODES, FLOW_AGENTS, WORK_ITEM_MODES, WORK_KINDS, MODEL_ID_PATTERN, PREFILL_SOURCES, START_HARNESSES, firstAgentFor, harnessOffers,
  isServiceHarness, isOneOf,
  type EnginePermissionMode, type FactoryFirstStart, type FactoryLaunchOpening, type FactoryStartPick, type StartHarness, type StartPrefill,
} from '../../../../shared/factory-contract';
import type { CodexCheckout, LaunchOptions } from '../../../../shared/factory-launch';
import { authFetch, BASE } from '../../api';

export function validPick(pick: { harness?: string; launch_mode?: unknown; model: string | null; effort: string | null; ultracode: boolean; ask_first?: unknown;
  engine_permission_mode?: EnginePermissionMode | null } | null | undefined): pick is FactoryStartPick {
  if (!pick || (pick.harness !== undefined && !isOneOf(START_HARNESSES, pick.harness))) return false;
  const harness = pick.harness ?? 'claude_code';
  const engine = harness === 'codex_engine';
  if (pick.launch_mode != null && !(harness === 'claude_code' && (pick.launch_mode === 'own_login' || pick.launch_mode === 'mindshub'))) return false;
  return (pick.model === null || (typeof pick.model === 'string' && MODEL_ID_PATTERN.test(pick.model)))
    && harnessOffers({ harness, effort: pick.effort })
    && typeof pick.ultracode === 'boolean' && (harness === 'claude_code' || !pick.ultracode)
    && (pick.ask_first === undefined || typeof pick.ask_first === 'boolean')
    && (pick.engine_permission_mode == null || (engine && ENGINE_PERMISSION_MODES.includes(pick.engine_permission_mode)));
}

export type ResolvedStartPrefill = StartPrefill & { prefill: FactoryStartPick & { harness: StartHarness } };

/* A Start's prefill, a Draft's reopened opening or a hand-off's opening,
   with the work item's own mode, Manual or Auto, and picks a Start sends. */
export function validStartPrefill(opening: StartPrefill | null | undefined): opening is ResolvedStartPrefill {
  const pick = opening?.prefill;
  return !!opening && PREFILL_SOURCES.includes(opening.prefill_source) && isOneOf(WORK_ITEM_MODES, pick?.mode) && validPick(pick)
    && (opening.model_alias == null || (pick.harness === 'claude_code' && isOneOf(CLAUDE_MODEL_ALIASES, opening.model_alias)))
    && ((pick.harness === 'claude_code' && (pick.launch_mode === 'own_login' || pick.launch_mode === 'mindshub')) || (pick.harness === 'codex_engine' && pick.launch_mode === null
      && (pick.effort === null || CODEX_START_EFFORTS.some(level => level === pick.effort)))
      || ((pick.harness === 'codex_tab' || pick.harness === 'anton') && pick.launch_mode === null));
}

/* What a launch names of its pick's harness: a Codex tab names it, so desktop
   main checks for `codex` and runs it, with the repository checkouts the
   surface read (`codexCheckouts`), whose Codex config main reads before the
   go. Claude Code, the default, and the engine, which names its work item
   instead, name none. */
export function launchHarness(pick: FactoryStartPick, codexCheckouts: readonly CodexCheckout[] = [],
  workItemId?: string | null): Pick<LaunchOptions, 'harness' | 'codexCheckouts' | 'engineWorkItemId' | 'antonWorkItemId'> {
  if (workItemId && pick.harness === 'codex_engine') return { engineWorkItemId: workItemId };
  if (workItemId && pick.harness === 'anton') return { antonWorkItemId: workItemId };
  if (pick.harness !== 'codex_tab') return {};
  return { harness: 'codex_tab', ...(codexCheckouts.length > 0 && { codexCheckouts }) };
}

/* A proposal's picks as Start sends them: its harness when it isn't Claude
   Code, its model, effort and Ultracode, and its launch mode on Claude ·
   MindsHub. A harness no Start runs opens on Claude Code. */
export function proposalPick(proposal: { harness?: string; launch_mode?: FactoryStartPick['launch_mode']; model: string | null; effort: string | null;
  ultracode: boolean }): FactoryStartPick {
  const harness: StartHarness = isOneOf(START_HARNESSES, proposal.harness) ? proposal.harness : 'claude_code';
  return {
    model: proposal.model, effort: proposal.effort, ultracode: proposal.ultracode,
    ...(harness !== 'claude_code' && { harness }),
    ...(proposal.launch_mode === 'mindshub' && { launch_mode: proposal.launch_mode }),
  };
}

/* The picks the menus set, without the engine mode a next-agent ask adds
   from its permission line or the ask_first a go recorded. */
export function menuPick(pick: FactoryStartPick): FactoryStartPick {
  return { ...(pick.harness && { harness: pick.harness }), ...(pick.launch_mode === 'mindshub' && { launch_mode: pick.launch_mode }), model: pick.model, effort: pick.effort, ultracode: pick.ultracode };
}

/* The pick a Start box start sends, with no ask_first: the work item's Mode
   sets the agent's permission at the go (FactoryStartPick.go_pick in
   cowork-server's cowork/factory/first_start.py), whatever a reopened
   opening's pick recorded. */
export function startBoxPick(pick: FactoryStartPick): FactoryStartPick {
  const { ask_first: _dropped, ...rest } = pick;
  return rest;
}

/* Whether two picks start the same agent. ask_first isn't compared: the
   window sends none, and the go records the one its work item's Mode sets
   (FactoryStartPick.go_pick in cowork-server's cowork/factory/first_start.py),
   so a recorded go matches the click that made it in either Mode. */
export function samePick(a: FactoryStartPick, b: FactoryStartPick): boolean {
  return (a.harness ?? 'claude_code') === (b.harness ?? 'claude_code') && (a.launch_mode ?? 'own_login') === (b.launch_mode ?? 'own_login')
    && a.model === b.model && a.effort === b.effort && a.ultracode === b.ultracode
    && (a.engine_permission_mode ?? null) === (b.engine_permission_mode ?? null);
}

/* Whether `pick` is the person's own for the start of an ask that proposes
   `proposal`, not the one the ask would start on by itself. A pick they saw
   and left as it was is no choice: Auto may start on it too. */
export function isOwnPick(pick: FactoryStartPick, proposal: Parameters<typeof proposalPick>[0]): boolean {
  return !samePick(menuPick(pick), proposalPick(proposal));
}

export type LaunchOpening = FactoryLaunchOpening | (FactoryFirstStart & { start_line?: never });

function validOpeningSession(record: LaunchOpening): boolean {
  if (record.session_id === null) return record.state !== 'used';
  if (typeof record.session_id !== 'string' || !record.session_id) return false;
  // A hosted hand-off reserves its session during setup. The spawn receipt changes approved to used.
  return record.state === 'used' || (record.state === 'approved' && typeof record.start_line === 'string'
    && !isServiceHarness(record.pick.harness));
}

async function readOpening(workItemId: string, route: string, signal: AbortSignal): Promise<LaunchOpening | null> {
  const response = await authFetch(BASE + '/factory/work-items/' + encodeURIComponent(workItemId) + route, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(String(response.status));
  const record: LaunchOpening = await response.json();
  if (!record || record.work_item_id !== workItemId || typeof record.ask_id !== 'string' || !record.ask_id
    || !Number.isSafeInteger(record.opened_seq) || record.opened_seq < 1 || typeof record.original_opening !== 'boolean'
    || (record.work_kind !== null && !WORK_KINDS.includes(record.work_kind))
    || !FLOW_AGENTS.includes(record.flow_agent) || !validPick(record.pick)
    || (record.opening != null && !validStartPrefill(record.opening))
    || !['open', 'approved', 'used'].includes(record.state)
    || !validOpeningSession(record)) {
    throw new Error(String(response.status));
  }
  return record;
}

export async function readFirstStart(workItemId: string, signal: AbortSignal): Promise<FactoryFirstStart | null> {
  const record = await readOpening(workItemId, '/first-start', signal);
  if (!record) return null;
  const flow_agent = firstAgentFor(record.work_kind);
  if (record.flow_agent !== flow_agent) throw new Error('Unexpected first agent');
  return { ...record, flow_agent };
}

export async function readLaunchOpening(workItemId: string, signal: AbortSignal, askId?: string): Promise<FactoryLaunchOpening | null> {
  const query = askId ? '?ask_id=' + encodeURIComponent(askId) : '';
  const record = await readOpening(workItemId, '/launch-opening' + query, signal);
  if (!record) return null;
  if ((askId && record.ask_id !== askId) || typeof record.start_line !== 'string' || !record.start_line.trim()) {
    throw new Error('Unexpected hand-off opening');
  }
  return record;
}
