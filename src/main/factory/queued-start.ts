/*
 * Starts the agent of each queued Start once its folder is free, with no page
 * behind it, so a window that reloads changes nothing. The sidecar keeps the
 * user's click on the open ask and lists it as ready while the folder is free
 * (read_queued_starts in cowork-server's cowork/factory/queued_starts.py). Each
 * launch sends that click back with its `queued_at`, and the sidecar records
 * the go only while the queue stands and the folder is free, so one click
 * starts one agent. A refusal from before the go becomes the queue's hold,
 * which waits for the user. One that passes by itself leaves the queue for the
 * next read.
 */

import { diagnostic } from '../../shared/diagnostics';
import { makesBranch } from '../../shared/factory-branch';
import { isOneOf } from '../../shared/factory-contract';
import type { LaunchAnswer, LaunchOptions, LaunchRefusal, LaunchResult } from '../../shared/factory-launch';
import type { CancelQueuedStartResult, QueuedStartChange, QueuedStartHold, ReadyQueuedStart } from '../../shared/factory-queued-start';
import { writesCode } from '../../shared/factory-worktree';
import type { MarkerRead, QueuedStartClient } from './launch-client';
import type { FactoryLauncher, QueuedLaunch } from './launcher';

const LOGGER = 'main.factory.queued-start';

/* The wait before the next read of the list while a queued Start waits. */
export const QUEUED_START_RETRY_MS = 2_000;

/* Refusals from before the go that end by themselves: another launch of the
   ask runs, its tab's row isn't confirmed yet, its folder is busy again, or
   the sidecar didn't answer. None of them is the user's to fix. */
const PASSING_REFUSALS = ['launch_running', 'row_pending', 'worktree_busy', 'go_unanswered', 'not_main_frame'] as const satisfies readonly LaunchRefusal['code'][];

/* A launch that ended with no refusal of its own, or a listed click desktop
   main can't launch. */
const NOT_STARTED: LaunchResult = { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } };

export interface QueuedStarterDeps {
  readonly client: QueuedStartClient;
  /* Whether the running sidecar lists QUEUED_START_MARKER. */
  readonly servesMarker: () => Promise<MarkerRead>;
  readonly launcher: Pick<FactoryLauncher, 'launchQueued' | 'runningStarts'>;
  /* The signed-in account's store, or null (factoryScopeKey). */
  readonly scope: () => string | null;
  /* The listed click's launch options, or null when they don't read. */
  readonly options: (row: ReadyQueuedStart) => LaunchOptions | null;
  readonly push: (change: QueuedStartChange) => void;
}

export interface QueuedStarter {
  /* Reads the list and starts each queued Start it holds. One read runs at a
     time, and a call during one reads once more. Never rejects. */
  ready(): Promise<void>;
  cancel(askId: string, queuedAt: string): Promise<CancelQueuedStartResult>;
  /* Reads nothing more until start(), so a store whose agents stop starts
     none. */
  stop(): void;
  start(): Promise<void>;
}

interface QueuedRun {
  readonly queuedAt: string;
  readonly queued: QueuedLaunch;
  readonly abort: AbortController;
}

/* Why no agent started, as the sidecar keeps it on the queue, or null for a
   refusal that passes by itself. `reason` holds only a code: the words of a
   mindshub_unavailable are for the card that showed them. */
export function holdFor(refusal: LaunchRefusal): QueuedStartHold | null {
  if (isOneOf(PASSING_REFUSALS, refusal.code)) return null;
  const hold: QueuedStartHold = { code: refusal.code, go: null, reason: null, checks: [] };
  switch (refusal.code) {
    case 'checks':
    case 'spawn_checks': return { ...hold, checks: refusal.checks };
    case 'go_refused': return { ...hold, go: refusal.go };
    case 'launch_failed':
    case 'start_answer_refused': return { ...hold, reason: refusal.reason };
    case 'branch_refused': return { ...hold, reason: refusal.refusal.error };
    default: return hold;
  }
}

/* The stored click as it goes back to the sidecar, marked with its queue. */
function queuedClick(row: ReadyQueuedStart): LaunchAnswer {
  return { ...row.answer, queued_at: row.queued_at };
}

/* The launch options a direct Start of the same click sends: the harness as
   launchHarness() in the renderer's firstStart.ts names it, the checks as
   shownStartChecks() in its useHostedPreflight.ts does, and the folder as
   startWorktreeTarget() does. */
export function queuedLaunchOptions(row: ReadyQueuedStart): LaunchOptions {
  const { answer: { opened_seq: openedSeq, pick }, accepted, flow_agent: flowAgent, work_item_id: workItemId } = row;
  const context = accepted.check_context;
  return {
    expectedOpenedSeq: openedSeq,
    ...(accepted.acknowledged_warnings.length > 0 && { acknowledgedWarnings: accepted.acknowledged_warnings }),
    ...(accepted.skill_warning_revision !== null && { skillWarningRevision: accepted.skill_warning_revision }),
    ...(context && { checkContext: context }),
    ...(context && pick.launch_mode === 'mindshub' && { hostedProjectId: context.projectId }),
    ...(pick.harness === 'codex_engine' && { engineWorkItemId: workItemId }),
    ...(pick.harness === 'anton' && { antonWorkItemId: workItemId }),
    ...(pick.harness === 'codex_tab' && {
      harness: pick.harness, ...(accepted.codex_checkouts.length > 0 && { codexCheckouts: accepted.codex_checkouts }),
    }),
    ...(writesCode(flowAgent) && (row.expected_holder !== null || row.part_label !== null) && {
      worktree: { workItemId, flowAgent, expectedHolder: row.expected_holder, ...(row.part_label !== null && { partLabel: row.part_label }) },
    }),
    ...(makesBranch(flowAgent, row.work_kind) && {
      branch: { workItemId, flowAgent, workKind: row.work_kind, name: row.branch_name }, branchApproval: queuedClick(row),
    }),
    ...(row.ui_locale !== null && { uiLocale: row.ui_locale }),
  };
}

export function createQueuedStarter(deps: QueuedStarterDeps): QueuedStarter {
  const running = new Map<string, QueuedRun>();
  const canceling = new Set<string>();
  let pass: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  let stops = 0;
  /* Whether the last list that read held a queued Start, so a read that fails
     is tried again. */
  let queues = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function readLater(): void {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void ready();
    }, QUEUED_START_RETRY_MS);
    timer.unref();
  }

  /* What the window hears once a launch started no agent: the refusal once
     the go is recorded, since the sidecar reopened the ask, or null, since the
     queue's own row says why it waits. */
  async function settle(row: ReadyQueuedStart, run: QueuedRun, refusal: LaunchRefusal): Promise<LaunchRefusal | null> {
    const { queued, abort } = run;
    if (queued.go === 'recorded') return refusal;
    if (abort.signal.aborted) return null;
    const hold = holdFor(refusal);
    if (!hold) {
      readLater();
      return null;
    }
    const kept = await deps.client.hold(row.ask_id, row.queued_at, hold);
    if (kept === 'failed') readLater();
    /* The go's answer was lost, and no hold says the queue still stands, so
       the sidecar may have recorded the go. */
    return kept !== 'held' && queued.go === 'sent' && !abort.signal.aborted ? refusal : null;
  }

  async function start(row: ReadyQueuedStart, scope: string): Promise<void> {
    const askId = row.ask_id;
    if (running.has(askId) || canceling.has(askId) || deps.launcher.runningStarts().includes(askId)) {
      readLater();
      return;
    }
    const abort = new AbortController();
    const queued: QueuedLaunch = { signal: abort.signal, answer: () => deps.client.answer(askId, queuedClick(row)), go: 'before' };
    const run: QueuedRun = { queuedAt: row.queued_at, queued, abort };
    const current = () => running.get(askId) === run && deps.scope() === scope;
    running.set(askId, run);
    try {
      const options = deps.options(row);
      const launched: Promise<LaunchResult> = options ? deps.launcher.launchQueued(askId, options, queued) : Promise.resolve(NOT_STARTED);
      /* Pushed once the launch runs, so a window that reads the running starts
         on it finds this one. */
      deps.push({ askId, phase: 'began', refusal: null });
      const result = await launched.catch((err: unknown) => {
        diagnostic(LOGGER, 'WARNING', 'factory_queued_start_failed', err);
        return NOT_STARTED;
      });
      if (!current()) return;
      const refusal = result.ok ? null : await settle(row, run, result.refusal);
      if (current()) deps.push({ askId, phase: 'ended', refusal });
    } finally {
      if (running.get(askId) === run) running.delete(askId);
    }
  }

  async function readList(scope: string): Promise<void> {
    const before = stops;
    const live = () => !stopped && stops === before && deps.scope() === scope;
    const served = await deps.servesMarker();
    if (!live()) return;
    if (served === 'not_served') {
      queues = false;
      return;
    }
    const list = served === 'served' ? await deps.client.list() : null;
    if (!live()) return;
    if (!list) {
      if (queues) readLater();
      return;
    }
    queues = list.waiting > 0 || list.ready.length > 0;
    if (list.waiting > 0) readLater();
    /* No launch waits for another: one in a long setup would hold up the
       rest. */
    for (const row of list.ready) {
      void start(row, scope).catch((err: unknown) => diagnostic(LOGGER, 'WARNING', 'factory_queued_start_failed', err));
    }
  }

  async function readLists(): Promise<void> {
    do {
      again = false;
      const scope = deps.scope();
      if (scope !== null) await readList(scope);
    } while (again);
  }

  function ready(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (pass) {
      again = true;
      return pass;
    }
    pass = readLists().catch((err: unknown) => diagnostic(LOGGER, 'WARNING', 'factory_queued_start_read_failed', err)).finally(() => {
      pass = null;
      /* A call that came after the last read's check. */
      if (again) void ready();
    });
    return pass;
  }

  return {
    ready,
    async cancel(askId, queuedAt) {
      const held = running.get(askId);
      const run = held?.queuedAt === queuedAt ? held : undefined;
      if (run?.queued.go === 'recorded') return { ok: false, reason: 'began' };
      /* A launch that sent no go ends at its next step and sends none. One
         whose go is out runs on until the sidecar says which came first: its
         Cancel takes the queue at once, and a click whose queue is gone
         records nothing. */
      if (run?.queued.go === 'before') run.abort.abort();
      canceling.add(askId);
      let result: CancelQueuedStartResult | null = null;
      try {
        result = await deps.client.cancel(askId, queuedAt);
        if (result.ok) run?.abort.abort();
        return result;
      } finally {
        canceling.delete(askId);
        /* The queue may stand, and the launch this call ended was its start. */
        if (!result?.ok) void ready();
      }
    },
    stop() {
      stopped = true;
      stops += 1;
      queues = false;
      again = false;
      running.clear();
      if (timer) clearTimeout(timer);
      timer = null;
    },
    start() {
      stopped = false;
      return ready();
    },
  };
}
