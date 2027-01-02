import { isServiceHarness, type FactoryStartPick } from '../../../../shared/factory-contract';
import { settingsStopStart, type PermissionReading } from '../../../../shared/factory-permission';
import type { WorktreePreview } from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { queueHolder } from './queuedStart';

/*
 * The gate a next-agent ask's Start waits on beside the repositories, the
 * checks and the skill preview, which HostedStartComposer reads. The card's
 * Start (ProposalStart) stays off while it holds, and Auto's Start
 * (startCall in useAutoAnswers) sends nothing, so Auto sends no Start that
 * these holds keep off on the card. The branch line's own checks stay in
 * useBranchLine, and the branch route refuses those Starts before it records
 * any go. Why it holds:
 * - `shell`: this desktop can't launch the pick's harness, as on an older
 *   shell or a Mac where hosted agents don't run.
 * - `folder_unread`: the writer's branch folder has no preview yet, or the
 *   preview couldn't read it.
 * - `holder_busy`: the agent that holds that folder is mid-turn, still
 *   preparing, or shared, so desktop main would refuse the launch with
 *   worktree_busy after the go. A Start that can queue behind that agent
 *   (queueHolder) doesn't hold on it.
 * - `settings_unknown`: one of the user's own Claude Code settings files
 *   reads as unknown, which the launcher refuses only after the branch and
 *   the worktree exist (settingsStopStart).
 */
export type StartHold = 'shell' | 'folder_unread' | 'holder_busy' | 'settings_unknown';

export interface StartGateFacts {
  /* The pick the Start sends. Its harness is Claude Code when it names none. */
  readonly pick: Pick<FactoryStartPick, 'harness'>;
  /* The Start's agent writes code (writesCode), so its launch opens the
     branch's folder. */
  readonly writer: boolean;
  /* That folder as the preview read it, or null while the read runs or after
     it failed. */
  readonly preview: WorktreePreview | null;
  /* The user's own permission setting for the Start's harness, or null where
     none was read. */
  readonly reading: PermissionReading | null;
  /* The Start's click can queue behind a busy holder (queuedStart.ts). */
  readonly queues?: boolean;
}

/* Whether this desktop launches an agent on `harness`: the Codex engine and
   Anton on a shell that runs the engine, and a terminal tab where hosted
   agents run. useHostedStart keeps a card's Start off with it too. */
export function shellRunsHarness(harness: FactoryStartPick['harness']): boolean {
  return isServiceHarness(harness) ? factoryLaunch.supportsEngine?.() === true : factoryLaunch.supportsHostedClaude();
}

/* Whether this desktop launches a pick on `launchMode`. An older shell has no
   MindsHub launch, and a card's click on a Claude · MindsHub pick there sends
   nothing and says to update the desktop instead (useHostedStart's submit),
   so the card's Start stays on to say it. */
export function shellRunsLaunchMode(launchMode: FactoryStartPick['launch_mode']): boolean {
  return launchMode !== 'mindshub' || factoryLaunch.mindshubNotices !== undefined;
}

/* What holds the Start now, or null when nothing does. */
export function startHold({ pick, writer, preview, reading, queues = false }: StartGateFacts): StartHold | null {
  if (!shellRunsHarness(pick.harness)) return 'shell';
  if (writer && preview === null) return 'folder_unread';
  if (writer && preview?.holder_busy && !(queues && queueHolder(preview))) return 'holder_busy';
  if (reading !== null && settingsStopStart(reading)) return 'settings_unknown';
  return null;
}
