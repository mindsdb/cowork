/*
 * What the Start box's Start does for the Cowork project's coordinator. Every
 * Cowork project has a coordinator, so Start starts it when the project has
 * none, or resumes a Stopped one whose process ended, or one whose process
 * failed, on its own conversation, before Plan. Start's tooltip names
 * it first, so the click is the user's go on it.
 *
 * A Stopped coordinator whose process still runs in this app, as right after
 * the user's Stop, which only wraps its turn up, is there to take the user's
 * words, so Start leaves it alone. A coordinator that couldn't start never
 * holds Plan back.
 *
 * Then the coordinator prepares the new work item when it takes typed text
 * (coordinatorTakesLine): Start opens Plan's card with no go, and the
 * window types the prepare line into it. Otherwise Plan starts at once.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  COORDINATOR_RUNNING, type FactoryCoordinatorSession, type FactoryCoordinatorStartRequest, type FactoryStartPick, type SessionState,
} from '../../../../shared/factory-contract';
import { isHeldRefusal, type LaunchOptions, type LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';
import { readStartPrefill } from '../start/startRequest';
import type { StartCatalog } from '../start/StartPicks';
import { shownComposerPick, UNTOUCHED_COMPOSER_PICK } from './composerPick';
import { readCoordinator, startCoordinator } from './coordinatorApi';
import { heldCoordinatorStart, holdCoordinatorStart, releaseCoordinatorStart } from './heldStart';

export type CoordinatorStep =
  | { readonly kind: 'start' }
  | { readonly kind: 'resume'; readonly session: FactoryCoordinatorSession };

/* The coordinator states Start resumes: a Stopped one, and one whose process
   failed, which the sidecar keeps as the project's coordinator until a resume
   or End agent. */
const RESUMED_STATES: ReadonlySet<FactoryCoordinatorSession['state']> = new Set(['stopped', 'failed']);

/* What Start does for the coordinator: start one when the project has none,
   resume a Stopped or failed one whose process isn't running here, else
   nothing. */
export function coordinatorStep(coordinator: FactoryCoordinatorSession | null, runningHere: boolean): CoordinatorStep | null {
  if (coordinator === null) return { kind: 'start' };
  if (RESUMED_STATES.has(coordinator.state) && !runningHere) return { kind: 'resume', session: coordinator };
  return null;
}

/* True when both steps name the same thing for the line to say: no step,
   a start, or a resume of the same launch. */
export function sameCoordinatorStep(a: CoordinatorStep | null, b: CoordinatorStep | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === 'start' || b.kind === 'start') return a.kind === b.kind;
  return a.session.session_id === b.session.session_id && a.session.launch_seq === b.session.launch_seq;
}

/* The project's coordinator as Start reads it: what Start does for it, and
   the coordinator itself, or null when the project has none. */
export interface CoordinatorRead {
  readonly step: CoordinatorStep | null;
  readonly coordinator: FactoryCoordinatorSession | null;
}

/* The states of a coordinator that isn't running: Stopped, on its way there,
   failed or ended. Any other state takes the send queue's lines, which wait
   in the queue until its tab can take them. */
const NOT_RUNNING_STATES: ReadonlySet<SessionState> = new Set(['stopped', 'stopping', 'failed', 'done']);

/* The watch level at which a Codex tab takes no typed text: Cowork sees only
   its telemetry, so the send queue holds every line for it. */
const NO_TYPED_TEXT_WATCH = 'telemetry';

/* Whether the coordinator takes a typed line once Start's step ran: it runs,
   or the step starts or resumes it, and it isn't a Codex tab Cowork watches at
   `telemetry`. `watchLevel` is the coordinator's row's level in the Inbox
   snapshot, or null when the snapshot doesn't list it. A coordinator Start
   starts runs on Claude Code, on the picks its start card opens on. A Stopped coordinator
   whose process still runs takes no line, since Start leaves it alone. */
export function coordinatorTakesLine(read: CoordinatorRead, watchLevel: string | null): boolean {
  const { step, coordinator } = read;
  if (step?.kind === 'start') return true;
  if (coordinator === null) return false;
  if (coordinator.harness === 'codex_tab' && watchLevel === NO_TYPED_TEXT_WATCH) return false;
  return step !== null || !NOT_RUNNING_STATES.has(coordinator.state);
}

/* The coordinator for `projectId` as the sidecar and this app's tabs have it
   now. Throws when a read fails. */
export async function readCoordinatorOnStart(projectId: string, signal: AbortSignal): Promise<CoordinatorRead> {
  const { coordinator } = await readCoordinator(projectId, signal);
  const runningHere = coordinator !== null && RESUMED_STATES.has(coordinator.state)
    && (await factoryLaunch.agents()).some(agent => agent.sessionId === coordinator.session_id && agent.running);
  return { step: coordinatorStep(coordinator, runningHere), coordinator };
}

/* The start a project's Start sent whose answer never came. The next Start
   sends it again with its request_id, as the panel does, so a go the sidecar
   recorded before the answer was lost isn't recorded twice. */
const unanswered = new Map<string, FactoryCoordinatorStartRequest>();

/* How long a start waits for the picks its start card opens on. */
const OPENING_WAIT_MS = 5_000;

/* The pick an untouched start card opens on for Claude Code, which Start's
   coordinator takes: the sidecar's opening for the project, as the card
   shows it (shownComposerPick). A read that fails or takes too long leaves
   the harness's own default, so it never holds the start back. */
async function startCardPick(projectId: string, catalog: StartCatalog): Promise<FactoryStartPick> {
  try {
    const opening = await readStartPrefill(projectId, null, AbortSignal.timeout(OPENING_WAIT_MS), 'claude_code');
    return shownComposerPick(UNTOUCHED_COMPOSER_PICK, opening, catalog, null);
  } catch {
    return UNTOUCHED_COMPOSER_PICK.pick;
  }
}

/* True when the launch leaves the coordinator running or on its way: a tab
   row the sidecar hasn't confirmed yet, or another start's coordinator that
   the go check found open. A held refusal keeps the go, with the pick it
   recorded, for the panel. */
function launched(projectId: string, askId: string, pick: FactoryStartPick, result: LaunchResult): boolean {
  if (!result.ok && isHeldRefusal(result.refusal)) holdCoordinatorStart(projectId, { askId, pick });
  else releaseCoordinatorStart(projectId, askId);
  return result.ok || result.refusal.code === 'row_pending'
    || (result.refusal.code === 'go_refused' && result.refusal.go === COORDINATOR_RUNNING);
}

/* Starts or resumes the coordinator. True when it runs after this, as when
   another start beat this one to it. The start takes the picks the start
   card opens on, which `catalog`'s menus offer, and runs the checks the
   panel's start card runs. `seenWarnings` are the
   warnings the Start box showed for a Claude Code start, whose Start is the
   user's go on them, as on the panel's. Any other warning refuses the start
   and leaves its go held: the panel's Start, or the next Start here,
   launches that go again rather than recording another. */
export async function bringCoordinator(projectId: string, step: CoordinatorStep, seenWarnings: readonly LaunchCheck[] = [],
  catalog: StartCatalog = {}): Promise<boolean> {
  const options: LaunchOptions = {
    ...(seenWarnings.length > 0 && { acknowledgedWarnings: seenWarnings }),
    checkContext: { projectId, flowAgent: 'coordinator' },
  };
  try {
    if (step.kind === 'resume') {
      const { session } = step;
      const result = await factoryLaunch.resumeStopped?.(session.session_id, {
        launchSeq: session.launch_seq, harness: session.harness,
        ...(session.launch_mode === 'mindshub' && { hostedProjectId: projectId }),
      });
      return result !== undefined && (result.ok || result.reason === 'running');
    }
    const held = heldCoordinatorStart(projectId);
    if (held) return launched(projectId, held.askId, held.pick, await factoryLaunch.launch(held.askId, undefined, options));
    const request = unanswered.get(projectId)
      ?? { request_id: crypto.randomUUID(), project_id: projectId, pick: await startCardPick(projectId, catalog), memory_level: null };
    unanswered.set(projectId, request);
    const started = await startCoordinator(request);
    unanswered.delete(projectId);
    if (started.kind === 'running') return true;
    const askId = started.receipt.proposal_ask_id;
    return launched(projectId, askId, request.pick, await factoryLaunch.launch(askId, undefined, options));
  } catch {
    return false;
  }
}

export interface CoordinatorOnStart {
  /* What the last read found, or null before it answers, in a shell that
     runs no Claude Code tab, and with no project. A read that fails reads as
     no step and no coordinator. */
  readonly read: CoordinatorRead | null;
  /* Reads the coordinator again, as after a Start. */
  readonly reload: () => void;
  /* Reads the coordinator again as a click goes. The click is the user's go
     only on the step the tooltip shows, so when the step changed since, the
     tooltip shows the new one and the answer is null. A read that fails
     answers the tooltip's step with no coordinator, so the click brings what
     the tooltip named, and the coordinator prepares the work item only when
     that step starts one (coordinatorTakesLine): a resume, or no step,
     prepares nothing. With no project, or in a shell that runs no Claude Code
     tab, it answers no step at once, so such a Start waits on no read. */
  readonly confirm: (shown: CoordinatorStep | null, signal: AbortSignal) => Promise<CoordinatorRead | null>;
}

const NO_COORDINATOR: CoordinatorRead = { step: null, coordinator: null };

interface OnStartRead extends CoordinatorRead {
  readonly key: string;
}

/* The coordinator for `projectId`, read when the Start box opens on a
   project, again on `reload`, when the window takes focus, and when one of
   this app's agent tabs opens or relaunches, as the panel's start does. A
   tab's exit reaches the window before its receipt reaches the sidecar, so an
   exit reads again only at the next focus or click (`confirm`). Only a shell
   that runs Claude Code tabs starts one, since the coordinator starts on
   Claude Code. A failed read reads as no coordinator:
   Start then starts Start work at once. */
export function useCoordinatorOnStart(projectId: string | null): CoordinatorOnStart {
  const [attempt, setAttempt] = useState(0);
  /* A read again that keeps the last answer until its own comes, as on focus. */
  const [refresh, setRefresh] = useState(0);
  const key = JSON.stringify([projectId, attempt]);
  const [read, setRead] = useState<OnStartRead | null>(null);
  const hosted = factoryLaunch.supportsHostedClaude();

  useEffect(() => {
    if (projectId === null || !hosted) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const answer = await readCoordinatorOnStart(projectId, signal).catch(() => NO_COORDINATOR);
      if (!signal.aborted) setRead({ key, ...answer });
    })();
    return () => controller.abort();
  }, [projectId, hosted, key, refresh]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);
  const confirm = useCallback(async (shown: CoordinatorStep | null, signal: AbortSignal): Promise<CoordinatorRead | null> => {
    if (projectId === null || !hosted) return NO_COORDINATOR;
    let answer: CoordinatorRead;
    try {
      answer = await readCoordinatorOnStart(projectId, signal);
    } catch {
      return { step: shown, coordinator: null };
    }
    if (sameCoordinatorStep(answer.step, shown)) return answer;
    if (!signal.aborted) setRead({ key, ...answer });
    return null;
  }, [projectId, hosted, key]);
  useEffect(() => {
    const focused = () => setRefresh(value => value + 1);
    const stops = [
      factoryLaunch.onOpened(() => focused()),
      factoryLaunch.onRelaunched?.(() => focused()) ?? (() => {}),
    ];
    window.addEventListener('focus', focused);
    return () => {
      for (const stop of stops) stop();
      window.removeEventListener('focus', focused);
    };
  }, []);
  return { read: projectId !== null && hosted && read?.key === key ? read : null, reload, confirm };
}
