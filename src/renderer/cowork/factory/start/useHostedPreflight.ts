import { useCallback, useSyncExternalStore } from 'react';
import type { FlowAgent } from '../../../../shared/factory-contract';
import type { LaunchOptions } from '../../../../shared/factory-launch';
import { PROJECT_CHECK_CODES, type LaunchCheck, type LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';

/* What a Start click carries from the checks it showed into its launch
   options: the warnings the user starts past, and the context the checks ran
   with, so the go runs them the same way. */
export type ShownChecks = Pick<LaunchOptions, 'acknowledgedWarnings' | 'checkContext'>;

/* One read that cards share, and the answer it keeps. */
interface Read {
  readonly ask: () => Promise<readonly LaunchCheck[]>;
  readonly listeners: Set<() => void>;
  checks: readonly LaunchCheck[] | null;
  activeRead: object | undefined;
}

/* The checks of one project and agent, and the list a card shows: the
   shared checks, then these. */
interface ProjectRead extends Read {
  shown?: { readonly shared: readonly LaunchCheck[]; readonly own: readonly LaunchCheck[]; readonly checks: readonly LaunchCheck[] };
}

const WAITING: readonly LaunchCheck[] = [{ code: 'sidecar_waiting', level: 'wait' }];
const NONE: readonly LaunchCheck[] = [];

/* The checks that depend on no project, which every card shows: one read
   however many projects show cards. */
const shared: Read = { ask: () => factoryLaunch.preflight(), listeners: new Set(), checks: null, activeRead: undefined };
/* Each project and agent's own checks, so two cards for different projects
   never show each other's, and cards for the same project and agent share
   one read. */
const byContext = new Map<string, ProjectRead>();

function contextKey(context: LaunchCheckContext): string {
  return JSON.stringify([context.projectId, context.flowAgent]);
}

function isProjectCheck(check: LaunchCheck): boolean {
  return PROJECT_CHECK_CODES.includes(check.code);
}

function show(entry: Read, next: readonly LaunchCheck[] | null) {
  entry.activeRead = undefined;
  entry.checks = next;
  entry.listeners.forEach(notify => notify());
}

function read(entry: Read) {
  if (entry.activeRead || !entry.listeners.size) return;
  show(entry, null);
  const pending = {};
  entry.activeRead = pending;
  entry.ask().then(next => {
    if (entry.activeRead === pending) show(entry, next);
  }, () => {
    if (entry.activeRead === pending) show(entry, WAITING);
  });
}

function readAll() {
  read(shared);
  byContext.forEach(read);
}

/* Shows the checks a launch refused on: the shared ones on every card, and
   the project's own on its cards. */
export function setHostedChecks(next: readonly LaunchCheck[], context?: LaunchCheckContext) {
  show(shared, next.filter(check => !isProjectCheck(check)));
  const entry = context && byContext.get(contextKey(context));
  if (entry) show(entry, next.filter(isProjectCheck));
}

export function refreshHostedChecks(context?: LaunchCheckContext) {
  read(shared);
  const entry = context && byContext.get(contextKey(context));
  if (entry) read(entry);
}

function entryFor(context: LaunchCheckContext): ProjectRead {
  const key = contextKey(context);
  const known = byContext.get(key);
  if (known) return known;
  /* A shell from before the project checks has none to run. */
  const entry: ProjectRead = {
    ask: () => factoryLaunch.projectChecks?.(context) ?? Promise.resolve(NONE), listeners: new Set(), checks: null, activeRead: undefined,
  };
  byContext.set(key, entry);
  return entry;
}

function subscribe(context: LaunchCheckContext | undefined, notify: () => void) {
  if (!shared.listeners.size) {
    window.addEventListener('focus', readAll);
    window.addEventListener('anton:projects-changed', readAll);
  }
  const key = context && contextKey(context);
  const own = context && entryFor(context);
  /* A read runs for the first card of a read that holds no answer: the
     shared checks a card that moved to another project kept answer it. */
  for (const entry of own ? [shared, own] : [shared]) {
    entry.listeners.add(notify);
    if (entry.listeners.size === 1 && entry.checks === null) read(entry);
  }
  return () => {
    shared.listeners.delete(notify);
    /* The last card for a project left: its answer and any read still
       running go, so the next card reads afresh. */
    if (own && key) {
      own.listeners.delete(notify);
      if (!own.listeners.size) {
        own.activeRead = undefined;
        byContext.delete(key);
      }
    }
    /* React drops a card's old subscription before it makes the new one
       when the card moves to another project or agent, so the shared
       checks go only once no card took them back by the next microtask. */
    queueMicrotask(() => {
      if (shared.listeners.size) return;
      shared.activeRead = undefined;
      shared.checks = null;
      window.removeEventListener('focus', readAll);
      window.removeEventListener('anton:projects-changed', readAll);
    });
  };
}

/* The list a card shows: null until both reads answered. */
function snapshot(key: string | null): readonly LaunchCheck[] | null {
  if (shared.checks === null) return null;
  if (key === null) return shared.checks;
  const entry = byContext.get(key);
  if (!entry || entry.checks === null) return null;
  if (entry.shown?.shared !== shared.checks || entry.shown.own !== entry.checks) {
    const checks = entry.checks.length ? [...shared.checks, ...entry.checks] : shared.checks;
    entry.shown = { shared: shared.checks, own: entry.checks, checks };
  }
  return entry.shown.checks;
}

const inactive = () => () => {};

/* The checks for the agent a card starts: those of every card, and those of
   the project and agent it starts. */
export function useHostedPreflight(enabled: boolean, context?: LaunchCheckContext) {
  const projectId = context?.projectId ?? null;
  const flowAgent: FlowAgent | null = context?.flowAgent ?? null;
  const subscribeTo = useCallback(
    (notify: () => void) => subscribe(projectId === null || flowAgent === null ? undefined : { projectId, flowAgent }, notify),
    [projectId, flowAgent],
  );
  const key = projectId === null || flowAgent === null ? null : contextKey({ projectId, flowAgent });
  return useSyncExternalStore(enabled ? subscribeTo : inactive, () => enabled ? snapshot(key) : null);
}
