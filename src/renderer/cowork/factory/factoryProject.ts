/*
 * Factory's own project: the last project the user picked in the Start box's
 * chip, in the side bar's project switcher or on the Projects page, or the
 * one the window followed to when it opened another project's item. Factory's
 * views read it before the project last open in Cowork mode, so the
 * Coordinator row, the Library and the Start box open on the project the user
 * picked in Factory.
 *
 * It is kept per account and server (the store key), in the app's local
 * storage, so it outlives a restart. A pick rerenders only its readers.
 */
import { useCallback, useSyncExternalStore } from 'react';

/** How a pick came: absent for the user's own pick (the side bar's switcher,
    the Projects page, the Start box's chip), 'follow' when the window followed the work item, the
    agent or the coordinator on screen to its project. */
export interface FactoryProjectPick {
  readonly source?: 'follow';
}

type PickListener = (storeKey: string, projectId: string, pick: FactoryProjectPick) => void;

const listeners = new Set<PickListener>();

function storageKey(storeKey: string): string {
  return 'factory.project.' + storeKey;
}

/** The project the user last picked in Factory, or null when none is kept. */
export function readFactoryProject(storeKey: string): string | null {
  try {
    const value = localStorage.getItem(storageKey(storeKey));
    return value || null;
  } catch {
    /* Storage is optional in a restricted renderer. */
    return null;
  }
}

/** Keeps `projectId` as Factory's project, and tells its readers how the pick came. */
export function pickFactoryProject(storeKey: string, projectId: string, pick: FactoryProjectPick = {}): void {
  if (readFactoryProject(storeKey) === projectId) return;
  try {
    localStorage.setItem(storageKey(storeKey), projectId);
  } catch {
    /* Storage is optional in a restricted renderer. Its readers then keep
       Cowork mode's project, and the Start box keeps its own pick. */
    return;
  }
  for (const listener of listeners) listener(storeKey, projectId, pick);
}

/** Calls `listener` with each pick for `storeKey`; returns its removal. */
export function onFactoryProjectPicked(storeKey: string, listener: (projectId: string, pick: FactoryProjectPick) => void): () => void {
  const forKey: PickListener = (key, projectId, pick) => { if (key === storeKey) listener(projectId, pick); };
  listeners.add(forKey);
  return () => { listeners.delete(forKey); };
}

/** Factory's project for `storeKey`, rerendering on each pick. */
export function useFactoryProject(storeKey: string): string | null {
  const subscribe = useCallback((listener: () => void) => onFactoryProjectPicked(storeKey, listener), [storeKey]);
  return useSyncExternalStore(subscribe, () => readFactoryProject(storeKey));
}

/** Where Factory's views can take a project from, in the order they ask. */
export interface FactoryProjectSources {
  /** The project of the work item or the agent on screen. */
  readonly onScreen?: string | null;
  /** The project the route on screen names, for a route that has one of its
      own (a Start or a Library route only seeds its view). */
  readonly route?: string | null;
  /** Factory's own project (readFactoryProject). */
  readonly picked?: string | null;
  /** Cowork mode's project: the Code task's, the Cowork task's or Cowork's
      selected project. Read only when nothing before it answers. */
  readonly cowork: () => string | null | undefined;
}

/** The project Factory's views open on: the work item or agent on screen,
    then the route's own project, then the user's last pick in Factory while
    Cowork can still run it, then Cowork mode's project. */
export function factorySourceProject(sources: FactoryProjectSources, canRun: (projectId: string) => boolean): string | undefined {
  if (sources.onScreen) return sources.onScreen;
  if (sources.route) return sources.route;
  if (sources.picked && canRun(sources.picked)) return sources.picked;
  return sources.cowork() ?? undefined;
}
