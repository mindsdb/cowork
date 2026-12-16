/*
 * The one way the window tells the project's coordinator about new work: a
 * fixed line desktop main types into the coordinator's hosted tab, as the
 * user's own input, under the send queue's delivery rules. The Start box's
 * Start sends `coordinator_prepare` for its new work item, and Capture's Add
 * and Start work send `coordinator_suggest` for the new to-do. The window
 * names the box and the id alone; desktop main builds the line from the id
 * (coordinatorLine), so a title, a note or a selection never reaches it.
 *
 * Capture shows its line only while the coordinator runs, isn't Stopped and
 * "Suggest each agent's picks" is on. A Codex tab Cowork watches at
 * `telemetry` takes no typed text, so its line waits in the send queue, and
 * Capture says so.
 */
import { useEffect, useState } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { CoordinatorLineBox, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { askFactoryCoordinator, factoryLaunch } from '../../../platform/host';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { readWorkSettings } from '../work/workSettings';
import { readCoordinator } from './coordinatorApi';
import { coordinatorTakesLine } from './coordinatorOnStart';

const LOGGER = 'renderer.factory';

export interface CoordinatorAsk {
  /* The coordinator's Cowork session. */
  readonly sessionId: string;
  readonly box: CoordinatorLineBox;
  /* The new work item's or to-do's id. */
  readonly workItemId: string;
}

/* Types the box's fixed line for the work item into the coordinator once. A
   refusal or a failure is logged, and nothing else retries it: the user's
   Start on the work item's card, or the coordinator's first turn for an
   open to-do with no suggestion, still goes on. */
export async function askCoordinator({ sessionId, box, workItemId }: CoordinatorAsk): Promise<SendTypeOutcome> {
  let outcome: SendTypeOutcome;
  try {
    outcome = await askFactoryCoordinator(sessionId, box, workItemId);
  } catch {
    outcome = { kind: 'failed', failure: 'unavailable' };
  }
  if (outcome.kind === 'refused' || outcome.kind === 'failed') {
    diagnostic(LOGGER, 'WARNING', `factory_coordinator_line_${outcome.kind === 'refused' ? outcome.refusal : outcome.failure}`);
  }
  return outcome;
}

/* What Capture's Add and Start work do for the project's coordinator: ask it
   to suggest picks (`asks`), or queue that ask for a Codex tab that takes no
   typed text yet (`queues`). Null: no line, and nothing typed. */
export interface CaptureCoordinatorLine {
  readonly kind: 'asks' | 'queues';
  readonly sessionId: string;
  /* The coordinator's name, such as coord-auth. */
  readonly name: string;
}

/* The line for the project's coordinator, from its read, the setting and the
   coordinator's watch level. A Stopped coordinator, one that isn't running,
   and the setting off give no line, and so does a read that fails. A sidecar
   that predates the setting reads it as on. */
export async function readCaptureCoordinatorLine(projectId: string, watchLevel: (sessionId: string) => string | null,
  signal: AbortSignal): Promise<CaptureCoordinatorLine | null> {
  if (!factoryLaunch.supportsHostedClaude()) return null;
  const [{ coordinator }, settings] = await Promise.all([readCoordinator(projectId, signal), readWorkSettings(signal)]);
  if (coordinator === null || (settings.kind === 'settings' && !settings.settings.suggest_picks)) return null;
  const read = { step: null, coordinator };
  if (coordinatorTakesLine(read, watchLevel(coordinator.session_id))) {
    return { kind: 'asks', sessionId: coordinator.session_id, name: coordinator.name };
  }
  /* The one coordinator that runs and takes no line is a Codex tab at
     `telemetry`: the line waits in its queue. */
  return coordinatorTakesLine(read, null) ? { kind: 'queues', sessionId: coordinator.session_id, name: coordinator.name } : null;
}

export function sameCaptureLine(a: CaptureCoordinatorLine | null, b: CaptureCoordinatorLine | null): boolean {
  return a === null || b === null ? a === b : a.kind === b.kind && a.sessionId === b.sessionId;
}

/* Capture's line for `projectId`, read as the box opens and when its project
   changes, with the coordinator's watch level from the Inbox snapshot. Null
   until the read answers. `confirm` reads it again as Add or Start work
   goes: the click types the line only while it still says what the box
   showed. */
export function useCaptureCoordinatorLine(projectId: string | null): {
  line: CaptureCoordinatorLine | null;
  confirm: (shown: CaptureCoordinatorLine) => Promise<boolean>;
} {
  const snapshot = useInboxSnapshot();
  const watchLevel = (sessionId: string) => snapshot?.sessions.find(row => row.session_id === sessionId)?.watch_level ?? null;
  const [read, setRead] = useState<{ projectId: string; line: CaptureCoordinatorLine | null } | null>(null);
  const levels = JSON.stringify(snapshot?.sessions.filter(row => row.flow_agent === 'coordinator').map(row => [row.session_id, row.watch_level]) ?? []);
  useEffect(() => {
    if (projectId === null) return;
    const controller = new AbortController();
    const known = new Map<string, string>(JSON.parse(levels));
    readCaptureCoordinatorLine(projectId, sessionId => known.get(sessionId) ?? null, controller.signal).then(
      line => { if (!controller.signal.aborted) setRead({ projectId, line }); },
      () => { if (!controller.signal.aborted) setRead({ projectId, line: null }); },
    );
    return () => controller.abort();
  }, [projectId, levels]);
  const line = read !== null && read.projectId === projectId ? read.line : null;
  const confirm = async (shown: CaptureCoordinatorLine) => {
    if (projectId === null) return false;
    try {
      return sameCaptureLine(await readCaptureCoordinatorLine(projectId, watchLevel, new AbortController().signal), shown);
    } catch {
      /* Capture said it would ask the coordinator, so the log says why no line went. */
      diagnostic(LOGGER, 'WARNING', 'factory_coordinator_line_unconfirmed');
      return false;
    }
  };
  return { line, confirm };
}
