/*
 * The one way the window tells the project's coordinator about new work: a
 * fixed line desktop main types into the coordinator's hosted tab, as the
 * user's own input, under the send queue's delivery rules. New work item's
 * Create sends `coordinator_prepare` for a work item that starts with Plan
 * (prepareWithCoordinator), and Capture's Add and Add and open send
 * `coordinator_suggest` for the new to-do. The window names the box and the
 * id alone; desktop main builds the line from the id (coordinatorLine), so a
 * title, a note or a selection never reaches it.
 *
 * Capture shows its line only while the coordinator runs, isn't Stopped and
 * "Suggest each agent's picks" is on.
 */
import { useEffect, useState } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { CoordinatorLineBox, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { askFactoryCoordinator, factoryLaunch } from '../../../platform/host';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { readWorkSettings } from '../work/workSettings';
import type { StartCatalog } from '../start/StartPicks';
import { readCoordinator } from './coordinatorApi';
import { bringCoordinatorForSend, coordinatorTakesLine, readCoordinatorOnStart } from './coordinatorOnStart';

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

/* Has the project's coordinator prepare a new work item for Plan, in the
   background after its Create: it starts or resumes the coordinator, then
   types the prepare line into it once. A shell that runs no Claude Code tabs
   brings nothing. A coordinator that can't come or takes no line
   (coordinatorTakesLine) gets none and only logs why, since Plan's card
   already waits for the user's Start. */
export async function prepareWithCoordinator({ projectId, workItemId, catalog }: {
  readonly projectId: string;
  readonly workItemId: string;
  readonly catalog: StartCatalog;
}): Promise<void> {
  if (!factoryLaunch.supportsHostedClaude()) return;
  /* No view owns this, so nothing aborts it. */
  const { signal } = new AbortController();
  try {
    /* The step the bring takes: a resumed coordinator still reads as Stopped
       until its tab takes input, and it takes the line then. */
    const { step } = await readCoordinatorOnStart(projectId, signal);
    const bring = await bringCoordinatorForSend(projectId, catalog, signal);
    if (bring !== 'ready') {
      diagnostic(LOGGER, 'WARNING', `factory_coordinator_prepare_${bring}`);
      return;
    }
    const { coordinator } = await readCoordinator(projectId, signal);
    if (coordinator === null || !coordinatorTakesLine({ step, coordinator })) return;
    await askCoordinator({ sessionId: coordinator.session_id, box: 'coordinator_prepare', workItemId });
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'factory_coordinator_prepare_failed', error);
  }
}

/* The project's coordinator that Capture's two buttons ask to suggest
   picks. Null: no line, and nothing typed. */
export interface CaptureCoordinatorLine {
  readonly sessionId: string;
  /* The coordinator's name, such as coord-auth. */
  readonly name: string;
}

/* The line for the project's coordinator, from its read and the setting. A
   Stopped coordinator, one that isn't running, and the setting off give no
   line, and so does a read that fails. A sidecar that predates the setting
   reads it as on. */
export async function readCaptureCoordinatorLine(projectId: string, signal: AbortSignal): Promise<CaptureCoordinatorLine | null> {
  if (!factoryLaunch.supportsHostedClaude()) return null;
  const [{ coordinator }, settings] = await Promise.all([readCoordinator(projectId, signal), readWorkSettings(signal)]);
  if (coordinator === null || (settings.kind === 'settings' && !settings.settings.suggest_picks)) return null;
  return coordinatorTakesLine({ step: null, coordinator }) ? { sessionId: coordinator.session_id, name: coordinator.name } : null;
}

export function sameCaptureLine(a: CaptureCoordinatorLine | null, b: CaptureCoordinatorLine | null): boolean {
  return a?.sessionId === b?.sessionId;
}

/* Capture's line for `projectId`, read as the box opens, when its project
   changes, and when a coordinator joins the Inbox snapshot, as one that
   starts while the box is open. Null until the read answers. `confirm`
   reads it again as either button goes: the click types the line only while
   it still says what the box showed. */
export function useCaptureCoordinatorLine(projectId: string | null): {
  line: CaptureCoordinatorLine | null;
  confirm: (shown: CaptureCoordinatorLine) => Promise<boolean>;
} {
  const snapshot = useInboxSnapshot();
  const [read, setRead] = useState<{ projectId: string; line: CaptureCoordinatorLine | null } | null>(null);
  const coordinators = JSON.stringify(snapshot?.sessions.filter(row => row.flow_agent === 'coordinator').map(row => row.session_id) ?? []);
  useEffect(() => {
    if (projectId === null) return;
    const controller = new AbortController();
    readCaptureCoordinatorLine(projectId, controller.signal).then(
      line => { if (!controller.signal.aborted) setRead({ projectId, line }); },
      () => { if (!controller.signal.aborted) setRead({ projectId, line: null }); },
    );
    return () => controller.abort();
  }, [projectId, coordinators]);
  const line = read !== null && read.projectId === projectId ? read.line : null;
  const confirm = async (shown: CaptureCoordinatorLine) => {
    if (projectId === null) return false;
    try {
      return sameCaptureLine(await readCaptureCoordinatorLine(projectId, new AbortController().signal), shown);
    } catch {
      /* Capture said it would ask the coordinator, so the log says why no line went. */
      diagnostic(LOGGER, 'WARNING', 'factory_coordinator_line_unconfirmed');
      return false;
    }
  };
  return { line, confirm };
}
