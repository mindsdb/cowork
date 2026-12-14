/*
 * What the Start box's Start does for the Cowork project's coordinator while
 * "Use a coordinator for new work" is on (Settings › Factory › Work): it
 * starts the coordinator when the project has none, or resumes a Stopped one
 * whose process ended, or one whose process failed, on its own conversation,
 * before Start work. The line
 * under Start names it first, so the click is the user's go on it.
 *
 * A Stopped coordinator whose process still runs in this app, as right after
 * the user's Stop, which only wraps its turn up, is there to take the user's
 * words, so Start leaves it alone. A coordinator that couldn't start never
 * holds Start work back.
 */
import { useCallback, useEffect, useState } from 'react';
import { COORDINATOR_RUNNING, type FactoryCoordinatorSession, type FactoryCoordinatorStartRequest } from '../../../../shared/factory-contract';
import { isHeldRefusal, type LaunchOptions, type LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { newWorkCoordinatorChanges, readNewWorkCoordinator } from '../work/newWorkCoordinator';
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

interface StepRead {
  /* The setting is on. */
  readonly on: boolean;
  readonly step: CoordinatorStep | null;
}

/* The step for `projectId` as the sidecar and this app's tabs have it now:
   none while the setting is off. Throws when a read fails. */
async function readCoordinatorStep(projectId: string, signal: AbortSignal): Promise<StepRead> {
  const setting = await readNewWorkCoordinator(signal);
  if (setting.kind !== 'setting' || !setting.useCoordinator) return { on: false, step: null };
  const { coordinator } = await readCoordinator(projectId, signal);
  const runningHere = coordinator !== null && RESUMED_STATES.has(coordinator.state)
    && (await factoryLaunch.agents()).some(agent => agent.sessionId === coordinator.session_id && agent.running);
  return { on: true, step: coordinatorStep(coordinator, runningHere) };
}

/* The start a project's Start sent whose answer never came. The next Start
   sends it again with its request_id, as the panel does, so a go the sidecar
   recorded before the answer was lost isn't recorded twice. */
const unanswered = new Map<string, FactoryCoordinatorStartRequest>();

/* True when the launch leaves the coordinator running or on its way: a tab
   row the sidecar hasn't confirmed yet, or another start's coordinator that
   the go check found open. A held refusal keeps the go for the panel. */
function launched(projectId: string, askId: string, result: LaunchResult): boolean {
  if (!result.ok && isHeldRefusal(result.refusal)) holdCoordinatorStart(projectId, { askId, pick: DEFAULT_START_PICK });
  else releaseCoordinatorStart(projectId, askId);
  return result.ok || result.refusal.code === 'row_pending'
    || (result.refusal.code === 'go_refused' && result.refusal.go === COORDINATOR_RUNNING);
}

/* Starts or resumes the coordinator. True when it runs after this, as when
   another start beat this one to it. The start takes the start card's picks
   and runs the checks the panel's start card runs. `seenWarnings` are the
   warnings the Start box showed for a Claude Code start, whose Start is the
   user's go on them, as on the panel's. Any other warning refuses the start
   and leaves its go held: the panel's Start, or the next Start here,
   launches that go again rather than recording another. */
export async function bringCoordinator(projectId: string, step: CoordinatorStep, seenWarnings: readonly LaunchCheck[] = []): Promise<boolean> {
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
    if (held) return launched(projectId, held.askId, await factoryLaunch.launch(held.askId, undefined, options));
    const request = unanswered.get(projectId)
      ?? { request_id: crypto.randomUUID(), project_id: projectId, pick: DEFAULT_START_PICK, memory_level: null };
    unanswered.set(projectId, request);
    const started = await startCoordinator(request);
    unanswered.delete(projectId);
    if (started.kind === 'running') return true;
    const askId = started.receipt.proposal_ask_id;
    return launched(projectId, askId, await factoryLaunch.launch(askId, undefined, options));
  } catch {
    return false;
  }
}

export interface CoordinatorOnStart {
  /* null while the setting is off, the read hasn't answered, or the
     coordinator needs nothing. */
  readonly step: CoordinatorStep | null;
  /* Reads the setting and the coordinator again, as after a Start. */
  readonly reload: () => void;
  /* Reads the step again as a click goes. The click is the user's go only
     on the step the line shows, so when the step changed since, the line
     shows the new one and the answer is false. A read that fails keeps the
     line's step. With the setting read off, it answers true at once, so
     such a Start waits on no read. */
  readonly confirm: (shown: CoordinatorStep | null, signal: AbortSignal) => true | Promise<boolean>;
}

interface OnStartRead extends StepRead {
  readonly key: string;
}

/* The coordinator step for `projectId`, read when the Start box opens on a
   project, again on `reload`, after the setting's save, when the window
   takes focus, and when one of this app's agent tabs opens or relaunches,
   as the panel's start does. A tab's exit reaches the window before its
   receipt reaches the sidecar, so an exit reads again only at the next
   focus or click (`confirm`). Only a shell that runs Claude Code tabs starts one, since the
   coordinator starts on the start card's Claude Code picks. A failed read
   reads as no step: Start then works as with the setting off. */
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
      const answer = await readCoordinatorStep(projectId, signal).catch(() => ({ on: false, step: null }));
      if (!signal.aborted) setRead({ key, ...answer });
    })();
    return () => controller.abort();
  }, [projectId, hosted, key, refresh]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);
  const settingOff = read?.key === key && !read.on;
  const confirm = useCallback((shown: CoordinatorStep | null, signal: AbortSignal): true | Promise<boolean> => {
    if (projectId === null || !hosted || settingOff) return true;
    return (async () => {
      let answer: StepRead;
      try {
        answer = await readCoordinatorStep(projectId, signal);
      } catch {
        return true;
      }
      if (sameCoordinatorStep(answer.step, shown)) return true;
      if (!signal.aborted) setRead({ key, ...answer });
      return false;
    })();
  }, [projectId, hosted, key, settingOff]);
  useEffect(() => {
    /* A saved setting reads as unknown until its read comes, so a Start in
       between brings no coordinator the user just turned off. */
    const changed = () => setAttempt(value => value + 1);
    const focused = () => setRefresh(value => value + 1);
    const stops = [
      newWorkCoordinatorChanges(changed),
      factoryLaunch.onOpened(() => focused()),
      factoryLaunch.onRelaunched?.(() => focused()) ?? (() => {}),
    ];
    window.addEventListener('focus', focused);
    return () => {
      for (const stop of stops) stop();
      window.removeEventListener('focus', focused);
    };
  }, []);
  return { step: projectId !== null && hosted && read?.key === key ? read.step : null, reload, confirm };
}
