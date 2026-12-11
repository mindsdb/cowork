/*
 * Brings the signed-in owner's hosted agents, Claude Code's and Codex
 * tabs, back once the sidecar starts: after a quit, a crash, a power loss,
 * a sign-out or an account or organization switch. launch-wiring.ts runs
 * `run()` from the server-started hook, right after the running agents'
 * tokens are registered again, and the hook runs on every start, a no-op
 * `server:start` included, so a pass runs at most once per sidecar
 * generation and store.
 *
 * A pass reads the sidecar's restorable list and relaunches its rows one at
 * a time with the `restore` intent (launcher.ts). A row whose session already
 * has a live process or a start in this run is left alone: that is how a
 * sidecar that restarted alone keeps its agents. A recorded pid whose
 * command line still names the session's folder, or the row's conversation,
 * is a `claude` or `codex` a previous run left behind, so its process group
 * gets SIGHUP, then SIGKILL after STALE_PROCESS_WAIT_MS, before the
 * relaunch: two processes never run one agent at once. The folder is the
 * mark that holds after the row moved to another conversation than the one
 * the process started on, or before a Codex tab's first id reached Cowork:
 * Claude Code's settings file, or a Codex tab's `cowork` MCP server argument
 * (codexSessionArg in codex-args.ts). A Codex trust step passes neither, and
 * it runs no start line, so a leftover one is left alone. A restore opens no
 * page, so it never takes over the view. A relaunch that fails logs its
 * reason and launches nothing: the agent stays down until a Resume. One that
 * a Project's extra folder stopped, by the sidecar's refusal or the
 * launcher's own check, is the exception: the agent stays restorable, so the
 * next start or the notice's Retry tries it again, and the launcher tells the
 * window which folder is missing (factory:extra-folder-unavailable) and keeps
 * that notice for a window that opens later. A stop that lands during the
 * pass (a sign-out, or an account or organization switch) ends it before its
 * next relaunch.
 *
 * A list read that no sidecar answered, that a 5xx refused, or whose body
 * couldn't be read leaves the pass to run again: at the next started hook,
 * and after LIST_RETRY_DELAYS_MS while the sidecar and the store stay the
 * same. A 4xx is the sidecar's own answer, and the pass is done.
 *
 * When the last run closed unexpectedly, the run's first pass that read the
 * list for the store that run had open saves the restore card for that store
 * (close-marker.ts) and tells the window. A pass for another store saves
 * none, since its agents stopped before the close. The card names every
 * restorable agent, and whether it came back, idle or not.
 */

import { diagnostic } from '../../shared/diagnostics';
import type { RestorableTab } from '../../shared/factory-contract';
import type { RestoreCard, RestoreCardBack, ResumeResult } from '../../shared/factory-launch';
import type { UnexpectedClose } from './close-marker';
import type { RestorableTabsResult } from './launch-client';
import { codexSessionArg } from './codex-args';
import type { RelaunchOptions } from './launcher';
import { sessionFilePaths, sessionFolderPath } from './session-files';

/* How long a stale `claude` or `codex` gets to exit after SIGHUP before SIGKILL. */
export const STALE_PROCESS_WAIT_MS = 2_000;
/* How long a pass whose list read failed waits before each new try. */
export const LIST_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000];
const STALE_PROCESS_POLL_MS = 100;
const LOGGER = 'main.factory.restore';

export interface FactoryRestoreDeps {
  readonly generation: () => string | null;
  readonly currentScope: () => string | null;
  readonly restorableTabs: () => Promise<RestorableTabsResult>;
  /* launcher.holdsSession */
  readonly holdsSession: (sessionId: string) => boolean;
  /* launcher.relaunch */
  readonly relaunch: (sessionId: string, options: RelaunchOptions) => Promise<ResumeResult>;
  /* launcher.stopCount: a pass relaunches nothing more once it changes. */
  readonly stops: () => number;
  /* The account data root the session folders sit under, or null. */
  readonly accountHome: () => string | null;
  /* The command line `pid` runs, or null when it is gone (processIdentity
     in server-os.ts). */
  readonly commandLine: (pid: number) => Promise<string | null>;
  /* Signals the process group `pid` leads, or `pid` alone (signalGroup in
     server-os.ts). */
  readonly signalGroup: (pid: number, signal: 'SIGHUP' | 'SIGKILL') => void;
  readonly isAlive: (pid: number) => boolean;
  /* The last run's unexpected close, or null (close-marker.ts). */
  readonly unexpectedClose: () => UnexpectedClose | null;
  /* Saves the store's card and tells the window. */
  readonly saveCard: (scope: string, card: RestoreCard) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface FactoryRestore {
  run(): Promise<void>;
  /* A new pass for the current sidecar and store, once any pass under way
     for them settles: an organization switch that failed after its hosted
     agents stopped leaves the sidecar running, so no started hook brings
     them back. */
  again(): Promise<void>;
}

/* Whether a command line runs the conversation `harnessSessionId`, as
   `--session-id <id>` or `--resume <id>` names it. */
export function namesConversation(commandLine: string, harnessSessionId: string): boolean {
  return commandLine.split(/\s+/).includes(harnessSessionId);
}

/* Whether a command line is the row's agent: it names the session's folder,
   which never moves, or the row's conversation. Every Claude Code launch and
   relaunch passes the folder's settings file with --settings, and every
   Codex launch and resume past the trust step passes the folder to Cowork's
   MCP server. The folder is matched as text, since the account data root can
   hold a space. */
export function runsAgent(commandLine: string, row: RestorableTab, accountHome: string | null): boolean {
  if (accountHome !== null) {
    const folder = sessionFolderPath(accountHome, row.session_id);
    const mark = row.harness === 'codex_tab' ? codexSessionArg(folder) : sessionFilePaths(folder).settings;
    if (commandLine.includes(mark)) return true;
  }
  return row.harness_session_id !== null && namesConversation(commandLine, row.harness_session_id);
}

/* How a pass ended. `done`: it read the list, so it need not run again.
   `cut`: the store changed or a stop landed, and the next started hook or
   again() runs a new one. `list_failed`: the list read failed in a way a
   later try can get past. */
type PassEnd = 'done' | 'cut' | 'list_failed';

/* `back_idle` marks an agent that was idle when the last run closed, and
   `back` one that was mid-step. The row's state is from before the restore,
   which starts no turn, so every agent it brings back is idle afterwards. */
function cardBack(row: RestorableTab, back: boolean): RestoreCardBack {
  if (!back) return 'not_back';
  return row.state === 'idle' ? 'back_idle' : 'back';
}

export function createFactoryRestore(deps: FactoryRestoreDeps): FactoryRestore {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  /* The passes per [generation, scope]: one runs, or ran, for each. */
  const passes = new Map<string, Promise<void>>();
  /* The retry waiting after a failed list read, per [generation, scope]. */
  const retries = new Map<string, ReturnType<typeof setTimeout>>();
  /* The card belongs to the run's first pass that read the list for the
     store open at the close, or, when the marker couldn't name that store,
     to the run's first pass that read the list. */
  let cardPassDone = false;

  /* Ends a `claude` or `codex` the last run left for the row's agent. */
  async function endStaleProcess(row: RestorableTab): Promise<void> {
    if (row.pid === null) return;
    const commandLine = await deps.commandLine(row.pid);
    if (commandLine === null || !runsAgent(commandLine, row, deps.accountHome())) return;
    diagnostic(LOGGER, 'INFO', 'factory_restore_stale_process', { session_id: row.session_id, pid: row.pid });
    deps.signalGroup(row.pid, 'SIGHUP');
    for (let waited = 0; waited < STALE_PROCESS_WAIT_MS && deps.isAlive(row.pid); waited += STALE_PROCESS_POLL_MS) {
      await sleep(STALE_PROCESS_POLL_MS);
    }
    if (deps.isAlive(row.pid)) deps.signalGroup(row.pid, 'SIGKILL');
  }

  async function pass(scope: string): Promise<PassEnd> {
    const stopsAtStart = deps.stops();
    const cut = () => deps.currentScope() !== scope || deps.stops() !== stopsAtStart;
    const listed = await deps.restorableTabs();
    if (!listed.ok) {
      /* The log carries only a 4xx or 5xx status, so the event names the
         other two outcomes: no proven sidecar answered, or its 2xx body
         couldn't be read. */
      const event = listed.status === null ? 'factory_restore_list_unanswered'
        : listed.status < 400 ? 'factory_restore_list_unreadable' : 'factory_restore_list_failed';
      diagnostic(LOGGER, 'WARNING', event, { status: listed.status });
      /* Only a 4xx is the sidecar's own refusal. No proven sidecar, a 5xx or
         a body that couldn't be read can pass at a later try. */
      return listed.status !== null && listed.status >= 400 && listed.status < 500 ? 'done' : 'list_failed';
    }
    const back = new Map<string, boolean>();
    for (const row of listed.tabs) {
      if (cut()) return 'cut';
      if (deps.holdsSession(row.session_id)) {
        back.set(row.session_id, true);
        continue;
      }
      await endStaleProcess(row);
      if (cut()) return 'cut';
      const result = await deps.relaunch(row.session_id, { intent: 'restore', harness: row.harness, announce: false, seq: row.launch_seq });
      back.set(row.session_id, result.ok);
    }
    const closed = deps.unexpectedClose();
    if (cardPassDone || closed === null || (closed.scopeKnown && closed.scope !== scope)) return 'done';
    cardPassDone = true;
    if (listed.tabs.length > 0) {
      deps.saveCard(scope, {
        closedAt: closed.closedAt,
        agentCount: listed.tabs.length,
        agents: listed.tabs.map((row) => ({
          sessionId: row.session_id, name: row.name, flowAgent: row.flow_agent, workItemTitle: row.work_item_title,
          projectLabel: row.project_label, back: cardBack(row, back.get(row.session_id) === true),
        })),
      });
    }
    return 'done';
  }

  function currentKey(): { readonly key: string; readonly scope: string } | null {
    const generation = deps.generation();
    const scope = deps.currentScope();
    return generation === null || scope === null ? null : { key: JSON.stringify([generation, scope]), scope };
  }

  /* Runs the pass again after LIST_RETRY_DELAYS_MS[attempt], while the
     sidecar and the store stay the ones whose list read failed. */
  function retryLater(key: string, attempt: number): void {
    const delay = LIST_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    clearTimeout(retries.get(key));
    const timer = setTimeout(() => {
      retries.delete(key);
      if (currentKey()?.key === key) void run(attempt + 1);
    }, delay);
    timer.unref?.();
    retries.set(key, timer);
  }

  /* `attempt` counts the retries after failed list reads. */
  function run(attempt = 0): Promise<void> {
    const current = currentKey();
    if (!current) return Promise.resolve();
    const { key, scope } = current;
    const running = passes.get(key);
    if (running) return running;
    const started = pass(scope).then(
      (end) => {
        if (end === 'done') return;
        passes.delete(key);
        if (end === 'list_failed') retryLater(key, attempt);
      },
      (error: unknown) => {
        passes.delete(key);
        diagnostic(LOGGER, 'WARNING', 'factory_restore_failed', error);
      },
    );
    passes.set(key, started);
    return started;
  }

  return {
    run: () => run(),
    async again() {
      const current = currentKey();
      if (!current) return;
      const settled = passes.get(current.key);
      if (settled) {
        await settled;
        /* Another again() that waited on the same pass already started the new one. */
        const next = passes.get(current.key);
        if (next !== undefined && next !== settled) return next;
        passes.delete(current.key);
      }
      return run();
    },
  };
}
