import { useCallback, useSyncExternalStore } from 'react';
import type { LaunchOptions } from '../../../../shared/factory-launch';
import type { LaunchCheck, LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';

/* What a Start click carries from the checks it showed into its launch
   options: the warnings the user starts past, and the context the checks ran
   with, so the go runs them the same way. */
export type ShownChecks = Pick<LaunchOptions, 'acknowledgedWarnings' | 'checkContext'>;

/* The checks for one project an agent starts in, or for a card with no
   project, under null. Each keeps its own answer, so two cards for different
   projects never show each other's checks, and cards for the same project
   share one read. */
interface ProjectChecks {
  readonly context: LaunchCheckContext | undefined;
  readonly listeners: Set<() => void>;
  checks: readonly LaunchCheck[] | null;
  activeRead: object | undefined;
}

const byProject = new Map<string | null, ProjectChecks>();

function show(entry: ProjectChecks, next: readonly LaunchCheck[] | null) {
  entry.activeRead = undefined;
  entry.checks = next;
  entry.listeners.forEach(notify => notify());
}

function read(entry: ProjectChecks) {
  if (entry.activeRead || !entry.listeners.size) return;
  show(entry, null);
  const pending = {};
  entry.activeRead = pending;
  /* A card with no project keeps the call without an argument. An older
     preload ignores the context and runs the checks without it. */
  const answer = entry.context ? factoryLaunch.preflight(entry.context) : factoryLaunch.preflight();
  answer.then(next => {
    if (entry.activeRead === pending) show(entry, next);
  }, () => {
    if (entry.activeRead === pending) show(entry, [{ code: 'sidecar_waiting', level: 'wait' }]);
  });
}

function readAll() {
  byProject.forEach(read);
}

/* Replaces the checks a context shows, as with the checks a launch refused on. */
export function setHostedChecks(next: readonly LaunchCheck[] | null, context?: LaunchCheckContext) {
  const entry = byProject.get(context?.projectId ?? null);
  if (entry) show(entry, next);
}

export function refreshHostedChecks(context?: LaunchCheckContext) {
  const entry = byProject.get(context?.projectId ?? null);
  if (entry) read(entry);
}

function entryFor(projectId: string | null): ProjectChecks {
  const known = byProject.get(projectId);
  if (known) return known;
  const entry: ProjectChecks = {
    context: projectId === null ? undefined : { projectId }, listeners: new Set(), checks: null, activeRead: undefined,
  };
  byProject.set(projectId, entry);
  return entry;
}

function subscribe(projectId: string | null, notify: () => void) {
  if (!byProject.size) {
    window.addEventListener('focus', readAll);
    window.addEventListener('anton:projects-changed', readAll);
  }
  const entry = entryFor(projectId);
  entry.listeners.add(notify);
  if (entry.listeners.size === 1) read(entry);
  return () => {
    entry.listeners.delete(notify);
    if (entry.listeners.size) return;
    /* The last card for this context left: drop its answer and any read
       still running, so the next card reads afresh. */
    entry.activeRead = undefined;
    byProject.delete(projectId);
    if (!byProject.size) {
      window.removeEventListener('focus', readAll);
      window.removeEventListener('anton:projects-changed', readAll);
    }
  };
}

const inactive = () => () => {};

/* The checks for the agent a card starts, run with the project it starts in. */
export function useHostedPreflight(enabled: boolean, context?: LaunchCheckContext) {
  const projectId = context?.projectId ?? null;
  const subscribeTo = useCallback((notify: () => void) => subscribe(projectId, notify), [projectId]);
  return useSyncExternalStore(enabled ? subscribeTo : inactive, () => enabled ? byProject.get(projectId)?.checks ?? null : null);
}
