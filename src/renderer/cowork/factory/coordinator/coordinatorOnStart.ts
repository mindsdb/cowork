/*
 * What the Start box's Start does for the Cowork project's coordinator while
 * "Use a coordinator for new work" is on (Settings › Factory › Work): it
 * starts the coordinator when the project has none, or resumes a Stopped one
 * whose process ended on its own conversation, before Start work. The line
 * under Start names it first, so the click is the user's go on it.
 *
 * A Stopped coordinator whose process still runs in this app, as right after
 * the user's Stop, which only wraps its turn up, is there to take the user's
 * words, so Start leaves it alone. A coordinator that couldn't start never
 * holds Start work back.
 */
import { useCallback, useEffect, useState } from 'react';
import type { FactoryCoordinatorSession } from '../../../../shared/factory-contract';
import { factoryLaunch } from '../../../platform/host';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { readNewWorkCoordinator } from '../work/newWorkCoordinator';
import { readCoordinator, startCoordinator } from './coordinatorApi';

export type CoordinatorStep =
  | { readonly kind: 'start' }
  | { readonly kind: 'resume'; readonly session: FactoryCoordinatorSession };

/* What Start does for the coordinator: start one when the project has none,
   resume a Stopped one whose process isn't running here, else nothing. */
export function coordinatorStep(coordinator: FactoryCoordinatorSession | null, runningHere: boolean): CoordinatorStep | null {
  if (coordinator === null) return { kind: 'start' };
  if (coordinator.state === 'stopped' && !runningHere) return { kind: 'resume', session: coordinator };
  return null;
}

/* Starts or resumes the coordinator. True when it runs after this, as when
   another start beat this one to it. The start takes the start card's picks,
   with no warning the user saw, so a launch check that warns refuses it. */
export async function bringCoordinator(projectId: string, step: CoordinatorStep): Promise<boolean> {
  try {
    if (step.kind === 'resume') {
      const { session } = step;
      const result = await factoryLaunch.resumeStopped?.(session.session_id, { launchSeq: session.launch_seq, harness: session.harness });
      return result !== undefined && (result.ok || result.reason === 'running');
    }
    const started = await startCoordinator({
      request_id: crypto.randomUUID(), project_id: projectId, pick: DEFAULT_START_PICK, memory_level: null,
    });
    if (started.kind === 'running') return true;
    const result = await factoryLaunch.launch(started.receipt.proposal_ask_id, undefined, {});
    return result.ok;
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
}

interface OnStartRead {
  readonly key: string;
  readonly step: CoordinatorStep | null;
}

/* The coordinator step for `projectId`, read when the Start box opens on a
   project and again on `reload`. Only a shell that runs Claude Code tabs
   starts one, since the coordinator starts on the start card's Claude Code
   picks. A failed read reads as no step: Start then works as with the
   setting off. */
export function useCoordinatorOnStart(projectId: string | null): CoordinatorOnStart {
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([projectId, attempt]);
  const [read, setRead] = useState<OnStartRead | null>(null);
  const hosted = factoryLaunch.supportsHostedClaude();

  useEffect(() => {
    if (projectId === null || !hosted) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      let step: CoordinatorStep | null = null;
      try {
        const setting = await readNewWorkCoordinator(signal);
        if (setting.kind === 'setting' && setting.useCoordinator) {
          const { coordinator } = await readCoordinator(projectId, signal);
          const runningHere = coordinator !== null && coordinator.state === 'stopped'
            && (await factoryLaunch.agents()).some(agent => agent.sessionId === coordinator.session_id && agent.running);
          step = coordinatorStep(coordinator, runningHere);
        }
      } catch {
        step = null;
      }
      if (!signal.aborted) setRead({ key, step });
    })();
    return () => controller.abort();
  }, [projectId, hosted, key]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);
  return { step: projectId !== null && hosted && read?.key === key ? read.step : null, reload };
}
