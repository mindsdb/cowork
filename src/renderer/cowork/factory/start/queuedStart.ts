import type { BranchTarget } from '../../../../shared/factory-branch';
import type { CodexCheckout, LaunchAnswer } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { QUEUED_START_MARKER, type QueuedStart, type QueueStartRequest } from '../../../../shared/factory-queued-start';
import type { WorktreePreview } from '../../../../shared/factory-worktree';
import { currentServerLocale } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { servesFactoryApiMarker } from '../factoryVersion';
import { readFactoryVersion, useFactoryVersion } from '../useFactoryVersion';
import type { ShownChecks } from './useHostedPreflight';

/*
 * The window's side of a queued Start (factory-queued-start.ts). A Start
 * whose folder another agent still works in puts its click on the sidecar,
 * and the ask's snapshot row then says what it waits on and what the click
 * chose, so a Start the person makes on that row sends it again.
 */

/* This desktop starts a queued ask and cancels it. An older one does neither. */
function shellCancelsQueue(): boolean {
  return factoryLaunch.cancelQueuedStart !== undefined;
}

/** Whether a Start can queue: the sidecar keeps it and this desktop starts it.
 * False until the window has read the sidecar's version. */
export function useQueuedStartServed(): boolean {
  return servesFactoryApiMarker(useFactoryVersion().result, QUEUED_START_MARKER) && shellCancelsQueue();
}

/** The same for a Start that no card sends, such as a sign-off's. */
export async function queuedStartServed(): Promise<boolean> {
  return shellCancelsQueue() && servesFactoryApiMarker(await readFactoryVersion(), QUEUED_START_MARKER);
}

/** The session a Start queues behind: the agent that works in the writer's
 * folder. Null where the folder is free, where only End agent frees it, and
 * where the preview names no one agent, as for a shared folder. */
export function queueHolder(preview: WorktreePreview | null): string | null {
  return preview?.holder_busy && preview.holder_reason !== 'holder_codex_terminal' ? preview.holder_session_id : null;
}

/** The PUT's body for the Start `answer` that waits for `holder`, with what
 * its checks showed and the branch name its card held. */
export function queueRequest(answer: LaunchAnswer, holder: string, checks: ShownChecks, branch: BranchTarget | undefined,
  codexCheckouts: readonly CodexCheckout[] = []): QueueStartRequest {
  return {
    answer,
    holder_session_id: holder,
    accepted: {
      acknowledged_warnings: checks.acknowledgedWarnings ?? [], skill_warning_revision: checks.skillWarningRevision ?? null,
      codex_checkouts: codexCheckouts, check_context: checks.checkContext ?? null,
    },
    branch_name: branch?.name ?? null,
    ui_locale: currentServerLocale(),
  };
}

const listeners = new Set<() => void>();

/** Tells the window's asks to read again, after a Start queued or a queue
 * ended. */
export function queueChanged(): void {
  listeners.forEach(notify => notify());
}

export function subscribeQueueChanges(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/** The one launch warning a queue waits for the person to accept, which its
 * row names in full, so the row's Start goes past it. Null where there are
 * several, or a check refuses, and the checks then open instead. */
export function heldOnWarning(queue: QueuedStart | null | undefined): LaunchCheck | null {
  const checks = queue?.hold?.checks ?? [];
  return checks.length === 1 && checks[0].level === 'warning' ? checks[0] : null;
}
