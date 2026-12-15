import { useCallback, useSyncExternalStore } from 'react';
import { isServiceHarness, type FactoryStartPick, type FlowAgent, type HostedHarness, type StartHarness } from '../../../../shared/factory-contract';
import type { CodexCheckout, LaunchOptions } from '../../../../shared/factory-launch';
import { PROJECT_CHECK_CODES, type LaunchCheck, type LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';

/* What a Start click carries from the checks it showed into its launch
   options: the warnings the user starts past, and the context the checks ran
   with, so the go runs them the same way. */
export type ShownChecks = Pick<LaunchOptions, 'acknowledgedWarnings' | 'checkContext' | 'hostedProjectId'>;

/* The context a start's checks run with: Claude Code's alone, since a Codex
   tab, and a harness the sidecar runs (the Codex engine or Anton), run none
   of the checks that depend on the project and the agent. */
export function startCheckContext(projectId: string | null, flowAgent: FlowAgent, harness: StartHarness | undefined): LaunchCheckContext | undefined {
  return projectId && harness !== 'codex_tab' && !isServiceHarness(harness) ? { projectId, flowAgent } : undefined;
}

/* What a Start carries into its launch options from the checks: the
   warnings it starts past, the context the checks ran with, and for a
   Claude · MindsHub pick the project whose profile its telemetry reads. */
export function shownStartChecks(checkContext: LaunchCheckContext | undefined, launchMode: FactoryStartPick['launch_mode'],
  warnings: readonly LaunchCheck[]): ShownChecks {
  return {
    ...(warnings.length > 0 && { acknowledgedWarnings: warnings }), ...(checkContext && { checkContext }),
    ...(checkContext && launchMode === 'mindshub' && { hostedProjectId: checkContext.projectId }),
  };
}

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
const NO_CHECKOUTS: readonly CodexCheckout[] = [];

/* The checks that depend on no project, one read per harness and, on a Codex
   tab, per set of repository checkouts, which every card on them shares,
   by storeKey(). */
const shared = new Map<string, Read>();
/* Each project and agent's own checks, so two cards for different projects
   never show each other's, and cards for the same project and agent share
   one read. */
const byContext = new Map<string, ProjectRead>();
/* The cards subscribed, for the window listeners that read again. */
let subscribed = 0;

function storeKey(harness: HostedHarness, checkouts: readonly CodexCheckout[]): string {
  return JSON.stringify([harness, checkouts]);
}

function contextKey(context: LaunchCheckContext): string {
  return JSON.stringify([context.projectId, context.flowAgent]);
}

function isProjectCheck(check: LaunchCheck): boolean {
  return PROJECT_CHECK_CODES.includes(check.code);
}

/* Claude Code's read names no harness, as before Codex tabs, and a Codex
   tab's names its checkouts only when it has some. */
function sharedAsk(harness: HostedHarness, checkouts: readonly CodexCheckout[]): () => Promise<readonly LaunchCheck[]> {
  if (harness === 'claude_code') return () => factoryLaunch.preflight();
  return checkouts.length ? () => factoryLaunch.preflight(harness, checkouts) : () => factoryLaunch.preflight(harness);
}

/* A project and agent's own checks. A shell from before the project checks
   has none to run. */
function projectAsk(context: LaunchCheckContext): () => Promise<readonly LaunchCheck[]> {
  return () => factoryLaunch.projectChecks?.(context) ?? Promise.resolve(NONE);
}

/* One read of the checks a Start's card reads, for a Start that no card
   sends: those of every card on `harness` with these `checkouts`, then the
   project and agent's own when a context names them. It keeps nothing: a
   card that shows the same Start reads its own. */
export async function readStartChecks(
  harness: HostedHarness, checkouts: readonly CodexCheckout[] = NO_CHECKOUTS, context?: LaunchCheckContext,
): Promise<readonly LaunchCheck[]> {
  const [all, own] = await Promise.all([sharedAsk(harness, checkouts)(), context ? projectAsk(context)() : NONE]);
  return own.length ? [...all, ...own] : all;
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
  shared.forEach(read);
  byContext.forEach(read);
}

/* Shows the checks a launch refused on: the shared ones on every card on
   `harness` with these `checkouts`, and the project's own on its cards. */
export function setHostedChecks(
  harness: HostedHarness, next: readonly LaunchCheck[], checkouts: readonly CodexCheckout[] = NO_CHECKOUTS, context?: LaunchCheckContext,
) {
  const store = shared.get(storeKey(harness, checkouts));
  if (store) show(store, next.filter(check => !isProjectCheck(check)));
  const entry = context && byContext.get(contextKey(context));
  if (entry) show(entry, next.filter(isProjectCheck));
}

/* Reads every shown card's shared checks again, and the project's own when
   a context names it. */
export function refreshHostedChecks(context?: LaunchCheckContext) {
  shared.forEach(read);
  const entry = context && byContext.get(contextKey(context));
  if (entry) read(entry);
}

function sharedFor(harness: HostedHarness, checkouts: readonly CodexCheckout[]): Read {
  const key = storeKey(harness, checkouts);
  const known = shared.get(key);
  if (known) return known;
  const entry: Read = { ask: sharedAsk(harness, checkouts), listeners: new Set(), checks: null, activeRead: undefined };
  shared.set(key, entry);
  return entry;
}

function entryFor(context: LaunchCheckContext): ProjectRead {
  const key = contextKey(context);
  const known = byContext.get(key);
  if (known) return known;
  const entry: ProjectRead = { ask: projectAsk(context), listeners: new Set(), checks: null, activeRead: undefined };
  byContext.set(key, entry);
  return entry;
}

function subscribe(
  harness: HostedHarness, checkouts: readonly CodexCheckout[], context: LaunchCheckContext | undefined, notify: () => void,
) {
  if (subscribed++ === 0) {
    window.addEventListener('focus', readAll);
    window.addEventListener('anton:projects-changed', readAll);
  }
  const sharedKey = storeKey(harness, checkouts);
  const store = sharedFor(harness, checkouts);
  const key = context && contextKey(context);
  const own = context && entryFor(context);
  /* A read runs for the first card of a read that holds no answer: the
     shared checks a card that moved to another project kept answer it. */
  for (const entry of own ? [store, own] : [store]) {
    entry.listeners.add(notify);
    if (entry.listeners.size === 1 && entry.checks === null) read(entry);
  }
  return () => {
    subscribed -= 1;
    store.listeners.delete(notify);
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
      if (!store.listeners.size && shared.get(sharedKey) === store) {
        store.activeRead = undefined;
        shared.delete(sharedKey);
      }
      if (subscribed === 0) {
        window.removeEventListener('focus', readAll);
        window.removeEventListener('anton:projects-changed', readAll);
      }
    });
  };
}

/* The list a card shows: null until both reads answered. */
function snapshot(sharedKey: string, key: string | null): readonly LaunchCheck[] | null {
  const store = shared.get(sharedKey);
  if (!store || store.checks === null) return null;
  if (key === null) return store.checks;
  const entry = byContext.get(key);
  if (!entry || entry.checks === null) return null;
  if (entry.shown?.shared !== store.checks || entry.shown.own !== entry.checks) {
    const checks = entry.checks.length ? [...store.checks, ...entry.checks] : store.checks;
    entry.shown = { shared: store.checks, own: entry.checks, checks };
  }
  return entry.shown.checks;
}

const inactive = () => () => {};

/* The checks for the agent a card starts on `harness`: those of every card
   on it, and on Claude Code those of the project and agent it starts. The
   project checks say whether disableSideloadFlags leaves the agent without
   Cowork's skills and MCP entry, which binds Claude Code alone.
   `checkouts` matter only on a Codex tab, whose read names them. */
export function useHostedPreflight(
  enabled: boolean, harness: HostedHarness = 'claude_code', checkouts: readonly CodexCheckout[] = NO_CHECKOUTS, context?: LaunchCheckContext,
) {
  const sharedKey = storeKey(harness, checkouts);
  const projectId = harness === 'claude_code' ? context?.projectId ?? null : null;
  const flowAgent: FlowAgent | null = harness === 'claude_code' ? context?.flowAgent ?? null : null;
  /* Keyed on the checkouts' contents, so a render with an equal new list
     keeps its read and reads nothing again. */
  const subscribeTo = useCallback((notify: () => void) => {
    const [keyedHarness, keyedCheckouts] = JSON.parse(sharedKey) as [HostedHarness, CodexCheckout[]];
    return subscribe(keyedHarness, keyedCheckouts, projectId === null || flowAgent === null ? undefined : { projectId, flowAgent }, notify);
  }, [sharedKey, projectId, flowAgent]);
  const key = projectId === null || flowAgent === null ? null : contextKey({ projectId, flowAgent });
  return useSyncExternalStore(enabled ? subscribeTo : inactive, () => enabled ? snapshot(sharedKey, key) : null);
}
