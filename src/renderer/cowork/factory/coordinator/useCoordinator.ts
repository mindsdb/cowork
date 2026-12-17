/*
 * The coordinator's panel's data: one read of the project's coordinator, read
 * again on `reload`, which the panel calls each time the asks' stream moves
 * the store (asks/useFactoryAsks.ts) and after a start. The read keeps the
 * last answer it got, so a failed read again leaves the panel as it was.
 * While Factory is signed out and Cowork's service answers
 * (useFactorySignedOut), nothing reads, and a sign-in reads again from
 * loading.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FactoryCoordinator } from '../../../../shared/factory-contract';
import { useFactorySignedOut } from '../account/useFactoryAccount';
import { readCoordinator } from './coordinatorApi';

export type CoordinatorLoad =
  | { readonly status: 'loading' }
  /* The read failed and nothing loaded before it. */
  | { readonly status: 'failed' }
  | { readonly status: 'loaded'; readonly coordinator: FactoryCoordinator }
  /* Factory is signed out, so nothing was read, and the panel offers a start
     that waits on the sign-in. */
  | { readonly status: 'signedOut' };

export interface CoordinatorView {
  load: CoordinatorLoad;
  /* Reads the coordinator again now, as after a start or a store change. */
  reload: () => void;
  /* Starts the read over after a failed load. */
  retry: () => void;
}

interface CoordinatorRead {
  readonly key: string;
  readonly coordinator: FactoryCoordinator | null;
  readonly failed: boolean;
}

export function useCoordinator(storeKey: string, projectId: string): CoordinatorView {
  const [attempt, setAttempt] = useState(0);
  const signedOut = useFactorySignedOut();
  /* Each run below writes under its own key, so a new project, a retry or a
     sign-in starts again from loading with no reset in the effect. */
  const runKey = JSON.stringify([storeKey, projectId, attempt, signedOut]);
  const [read, setRead] = useState<CoordinatorRead | null>(null);
  const readAgain = useRef<() => void>(() => {});

  useEffect(() => {
    if (signedOut) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let reading = false;
    let dirty = false;
    async function run() {
      if (signal.aborted) return;
      if (reading) { dirty = true; return; }
      reading = true;
      try {
        do {
          dirty = false;
          try {
            const coordinator = await readCoordinator(projectId, signal);
            if (!signal.aborted) setRead({ key: runKey, coordinator, failed: false });
          } catch {
            if (!signal.aborted) {
              setRead(previous => ({ key: runKey, coordinator: previous?.key === runKey ? previous.coordinator : null, failed: true }));
            }
          }
        } while (dirty && !signal.aborted);
      } finally {
        reading = false;
      }
    }
    readAgain.current = () => { void run(); };
    void run();
    return () => {
      controller.abort();
      readAgain.current = () => {};
    };
  }, [projectId, runKey, signedOut]);

  const reload = useCallback(() => readAgain.current(), []);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const current = read?.key === runKey ? read : null;
  const load: CoordinatorLoad = signedOut ? { status: 'signedOut' }
    : current?.coordinator ? { status: 'loaded', coordinator: current.coordinator }
    : current?.failed ? { status: 'failed' } : { status: 'loading' };
  return { load, reload, retry };
}
