import { useEffect, useSyncExternalStore } from 'react';

import { fetchFactoryVersion, type FactoryVersionResult } from './factoryVersion';

/*
 * One read of the sidecar's /factory/version, shared by every mounted
 * reader through this module's store, so no React provider is needed.
 * Readers that mount while a read runs share it. A `version` or `missing`
 * answer is kept for the app run: the sidecar either has the Factory route or
 * it doesn't. A `failed` answer is kept on screen but read again on the next
 * mount or refresh(), so a sidecar that was still starting gets a second
 * chance.
 *
 * A restart into other code is the one case a kept answer misses. A reader
 * that sees the sidecar refuse a body written for the kept version, as the
 * Project rail's Connections card does, reads the route again with
 * rereadFactoryVersion(), and every reader then shows the new answer.
 *
 * The copied diagnostics read the route themselves (CopyDiagnosticsButton),
 * since they want a fresh answer at copy time.
 */

interface FactoryVersionStore {
  /* Null until the first read settles. */
  result: FactoryVersionResult | null;
  /* The read in flight, shared by every reader that asks while it runs. */
  inFlight: Promise<void> | null;
  /* Bumped by the test reset, so a read started before it can't publish after it. */
  generation: number;
}

const store: FactoryVersionStore = { result: null, inFlight: null, generation: 0 };
const listeners = new Set<() => void>();

function publish(result: FactoryVersionResult | null): void {
  store.result = result;
  listeners.forEach((listener) => listener());
}

function holdsFinalAnswer(): boolean {
  return store.result !== null && store.result.kind !== 'failed';
}

/* Start a read unless one is running, and answer the read that runs. Unless
   `overFinalAnswer`, a kept `version` or `missing` answer stops it too. */
function startRead(overFinalAnswer: boolean): Promise<void> {
  if (store.inFlight) return store.inFlight;
  if (!overFinalAnswer && holdsFinalAnswer()) return Promise.resolve();
  const generation = store.generation;
  store.inFlight = fetchFactoryVersion()
    /* fetchFactoryVersion never rejects. Should that change, a rejection
       reads as the failed answer it is, rather than leaving inFlight set and
       the store unable to read again. */
    .catch((): FactoryVersionResult => ({ kind: 'failed' }))
    .then((result) => {
      if (generation !== store.generation) return;
      store.inFlight = null;
      /* A failed read says nothing about which code the sidecar runs, so it
         never replaces a kept `version` or `missing` answer. */
      if (result.kind === 'failed' && holdsFinalAnswer()) return;
      publish(result);
    });
  return store.inFlight;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function snapshot(): FactoryVersionResult | null {
  return store.result;
}

/**
 * Read the route again if the kept answer is `failed` and no read is running.
 * A `version` or `missing` answer stays as it is. Settles once the read that
 * runs, if any, has published; it never rejects.
 */
export function refreshFactoryVersion(): Promise<void> {
  return startRead(false);
}

/**
 * Read the route again even over a kept `version` or `missing` answer, for a
 * caller that has seen the sidecar refuse a body written for the kept
 * version. The kept answer stays on screen until the new one lands, and a
 * failed read leaves it in place.
 */
export function rereadFactoryVersion(): Promise<void> {
  return startRead(true);
}

/**
 * The shared answer for code outside React, such as Auto's Start: it reads
 * the route first when no answer is kept yet or the kept one failed, as a
 * mounting reader does. Null only when that read published nothing.
 */
export async function readFactoryVersion(): Promise<FactoryVersionResult | null> {
  await startRead(false);
  return store.result;
}

export interface FactoryVersionState {
  /* Null while the first read runs, and while the read is not enabled. */
  result: FactoryVersionResult | null;
  refresh: () => Promise<void>;
}

export interface FactoryVersionOptions {
  /* False reads nothing and answers a null result, for a host that never
     shows the Factory, such as the web build. Defaults to true. */
  enabled?: boolean;
}

/** The shared /factory/version answer, read on mount when there is none yet or it failed. */
export function useFactoryVersion({ enabled = true }: FactoryVersionOptions = {}): FactoryVersionState {
  const result = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => { if (enabled) void startRead(false); }, [enabled]);
  return { result: enabled ? result : null, refresh: refreshFactoryVersion };
}

/**
 * True only while the shared answer is `version`: the sidecar's Factory
 * route answered. False does not only mean a cowork-server without Factory
 * routes (`missing`): it also covers "not yet known", while the first read
 * runs, a read that `failed`, and a read that is not enabled. Callers that
 * need to tell those apart read useFactoryVersion.
 */
export function useFactoryAvailable(options: FactoryVersionOptions = {}): boolean {
  return useFactoryVersion(options).result?.kind === 'version';
}

/** Forget the kept answer and any read in flight. Tests only. */
export function resetFactoryVersionStoreForTests(): void {
  store.generation += 1;
  store.inFlight = null;
  publish(null);
}
