/*
 * Desktop main's poll of Claude Code's own agent list, which follows an agent
 * whose hooks don't arrive.
 *
 * Every AGENT_LIST_POLL_MS while a `claude` that desktop main launched still
 * runs, whether its tab is open or closed, the poll groups the current
 * store's running processes by config folder (CLAUDE_CONFIG_DIR, or
 * ~/.claude when it is unset) and runs `<claude> agents --json` once per
 * folder. Each run uses the newest process's path and environment without
 * CLAUDE_CODE_DISABLE_AGENT_VIEW, which would hide the list, and, for an
 * agent on MindsHub, without MindsHub's address and token, which launcher.ts's
 * spawnTab() takes out. It runs with
 * `--settings '{"disableAgentView":false}'`, since a user or project setting
 * of disableAgentView makes every run exit 1 (a managed setting still wins),
 * through execFile with no shell, a timeout and a bounded output. A folder
 * whose previous run is still in flight gets no second run. The poll matches
 * each row to a process by pid alone, within that folder, and POSTs the rows
 * to the sidecar's AGENT_VIEW_PATH with each process's spawn time and the
 * dialog that blocks the agent on its tab's screen. A process whose folder's
 * run failed is left out of the post, since its list wasn't read, and so is
 * a process whose only row has a status or waitingFor the poll can't read; a
 * process the list doesn't hold is posted with no row. The sidecar answers
 * the current turn of each live tab that had a row. A folder's first failed
 * run after a good one (or after none) logs factory_agent_list_run_failed
 * with its reason code, and the next log waits until a run of that folder
 * succeeds. The first failed post after a good one (or after none) logs
 * factory_agent_view_post_failed with the answer's HTTP status or the
 * error's type, and the next log waits until a post succeeds.
 *
 * Each poll reads every posted process's screen from its tab's pty host
 * mirror while the runs go, and claude-screen.ts's readScreenDialog reads the
 * dialog on it: `permission` with the tool's label and the name of the
 * teammate or subagent whose dialog it is, each cut to
 * AGENT_VIEW_SCREEN_TOOL_MAX_CHARS, or `unreadable`, each with
 * `header_shown`, which says whether the dialog's header, the row the name
 * is read from, was on the screen with a name that reads (false for
 * `unreadable`, for a tall dialog whose header is off the top, and for a
 * header that holds " · from" with no name that reads or that the window
 * cut with "…" before a name could show, whose null name says nothing of
 * whose dialog it is). A permission dialog
 * posts whatever the row says. An `unreadable` dialog posts while the
 * process's row reads `waiting` for something other than "dialog open"
 * (PANEL_WAITING_FOR), as under an MCP server's request for input ("input
 * needed"). It also posts while the row doesn't read `waiting` for "dialog
 * open" and the last screen the session posted in this launch, of those
 * the sidecar took, was a dialog, `permission` or `unreadable`, of the same
 * shape (claude-screen.ts's readDialogShape and sameDialogShape: the same
 * first row or the same row over its first choice), so a dialog already on
 * the screen keeps posting through a redraw while the row lags behind it,
 * and no other screen that reads `unreadable` posts there. Claude Code
 * 2.1.355 lists an agent as waiting for "dialog open" while a panel the
 * user's own keys open shows, as /mcp's, even over a busy agent, and such a
 * panel blocks nothing. A screen read that found no
 * dialog, or a dialog the row doesn't let through, posts a null screen. A
 * tab whose screen can't be read for as long as its pty host lasts (no
 * mirror, a dropped mirror or a host that is gone) posts a null screen with
 * screen_lost, since the sidecar holds a Terminal-only ask open while its
 * last reading shows a dialog, and screen_lost tells it the dialog may still
 * show. A read that fails only this once, a timeout or a read that throws,
 * leaves the screen out of that session, so the sidecar keeps its last
 * reading, and so does a read of a view Claude Code draws over the whole
 * screen, which hides any dialog under it (claude-screen.ts's
 * coveringViewShows: Ctrl+O's transcript view).
 *
 * The poll keeps the newest read of each session: the row's status and what
 * it waits for, with the sidecar's turn. agent-stop.ts reads it before a
 * Claude Code stop writes a key. A read older than READ_STALE_MS is no read.
 * A fresh read starts a poll at once.
 *
 * The processes' environments hold the user's credentials. They stay in
 * desktop main's memory: nothing here logs them, or the run's output, or sends
 * them to the window or the sidecar.
 */

import { execFile, type ExecFileException } from 'child_process';
import { homedir } from 'os';
import { resolve } from 'path';
import { diagnostic } from '../../shared/diagnostics';
import {
  AGENT_VIEW_PATH, AGENT_VIEW_SCREEN_TOOL_MAX_CHARS, AGENT_VIEW_SESSIONS_MAX, AGENT_VIEW_STATUSES, AGENT_VIEW_WAITING_FOR_MAX_CHARS,
  type AgentViewAnswer, type AgentViewRequest, type AgentViewSession, type AgentViewStatus, type AgentViewTurn,
} from '../../shared/factory-contract';
import { createAgentStops, validStopSessionId, type AgentStops, type ClaudeAgentRead, type StopConnection } from './agent-stop';
import {
  coveringViewShows, readDialogShape, readScreenDialog, sameDialogShape, type DialogShape, type ScreenDialog, type ScreenRead,
} from './claude-screen';
import { DISABLE_AGENT_VIEW } from './launch-env';
import type { FactoryLauncher } from './launcher';
import { claudeConfigLocations } from './permission-keys';
import type { TypingTurns } from './tray-send';

export const AGENT_LIST_POLL_MS = 5_000;
const AGENT_LIST_TIMEOUT_MS = 4_000;
const AGENT_LIST_OUTPUT_BYTES = 1024 * 1024;
const AGENT_VIEW_POST_TIMEOUT_MS = 10_000;
/* The settings each run passes, over a user or project disableAgentView. */
export const AGENT_LIST_SETTINGS = JSON.stringify({ disableAgentView: false });
/* A read this old is no read. */
const READ_STALE_MS = 15_000;
/* How long a fresh read waits for a poll that reads its folder. */
const FRESH_READ_WAIT_MS = 12_000;
const LOGGER = 'main.factory.agent-list';

/* A `claude` desktop main launched that still runs, with what it started with. */
export interface ClaudeProcess {
  readonly sessionId: string;
  readonly launchSeq: number;
  readonly pid: number;
  /* When the pty host reported the pid, in epoch ms. */
  readonly spawnedAt: number;
  readonly claudePath: string;
  /* The tab's spawn environment, which holds the user's credentials, without
     MindsHub's address and token for an agent on MindsHub. */
  readonly env: Readonly<Record<string, string>>;
  /* The tab's screen as its pty host's mirror renders it, or why there is
     none (launcher.ts's PtyHostHandle.readScreen). */
  readScreen(): Promise<ScreenRead>;
}

/* Why a folder's run gave no list: `missing` binary, non-zero `exit`,
   `timeout`, output that is `not_json` (or not an array), or `other`. The
   diagnostics allowlist (shared/diagnostics.ts) holds the same codes. */
export type AgentListFailure = 'missing' | 'exit' | 'timeout' | 'not_json' | 'other';

export type AgentListRun = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly reason: AgentListFailure };

/* One row of `claude agents --json`, reduced to the fields the poll reads. */
export interface AgentListRow {
  readonly pid: number;
  readonly status: AgentViewStatus;
  readonly waitingFor: string | null;
}

export type AgentViewConnection = Pick<StopConnection, 'origin' | 'headers' | 'current'>;

export interface AgentListDeps {
  /* The current store's running `claude` processes whose tab the sidecar confirmed. */
  processes(): readonly ClaudeProcess[];
  /* Whether any CLI desktop main launched, `claude` or `codex`, still runs,
     in any store. */
  running(): boolean;
  run(claudePath: string, env: Readonly<Record<string, string>>): Promise<AgentListRun>;
  connect(): AgentViewConnection | null;
  fetch: typeof fetch;
  homeDir?: string;
  now?: () => number;
}

interface Observed {
  readonly claude: ClaudeProcess;
  readonly row: AgentListRow | null;
}

interface SessionRead {
  /* The poll that last read the session's folder. */
  readonly seq: number;
  readonly read: ClaudeAgentRead | null;
}

interface FreshWaiter {
  readonly sessionId: string;
  /* Only a poll after this one answers. */
  readonly afterPoll: number;
  settle(read: ClaudeAgentRead | null): void;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/* `value` cut to `max` UTF-16 code units. Lone surrogates become U+FFFD,
   and a cut never leaves half a pair. */
function boundedText(value: string, max: number): string {
  const wellFormed = value.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
  const cut = wellFormed.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

export function boundedWaitingFor(value: string): string {
  return boundedText(value, AGENT_VIEW_WAITING_FOR_MAX_CHARS);
}

/* What `claude agents --json` printed, as the poll reads it. */
export interface ParsedAgentList {
  readonly rows: readonly AgentListRow[];
  /* The pids of rows whose status or waitingFor the poll can't read, such as
     a status a newer Claude Code adds. */
  readonly unreadablePids: ReadonlySet<number>;
}

/* One element of the list: a row, the pid of a row the poll can't read, or
   null for an element with no valid pid. */
function agentListRow(value: unknown): { readonly row: AgentListRow } | { readonly unreadablePid: number } | null {
  if (!record(value)) return null;
  const { pid, status, waitingFor } = value;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return null;
  const known = AGENT_VIEW_STATUSES.find(candidate => candidate === status);
  if (!known) return { unreadablePid: pid };
  if (waitingFor !== undefined && waitingFor !== null && typeof waitingFor !== 'string') return { unreadablePid: pid };
  return { row: { pid, status: known, waitingFor: waitingFor?.trim() ? boundedWaitingFor(waitingFor) : null } };
}

/* The rows of `claude agents --json` and the pids of the rows it can't read,
   skipping elements with no valid pid, or null when the output is not a JSON
   array: a failed run, never an empty list. */
export function parseAgentList(stdout: string): ParsedAgentList | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const rows: AgentListRow[] = [];
  const unreadablePids = new Set<number>();
  for (const element of parsed.map(agentListRow)) {
    if (element && 'row' in element) rows.push(element.row);
    else if (element) unreadablePids.add(element.unreadablePid);
  }
  return { rows, unreadablePids };
}

function agentViewTurn(value: unknown): value is AgentViewTurn {
  if (!record(value) || !validStopSessionId(value.session_id)) return false;
  const { turn_index: turnIndex, harness_session_id: harnessSessionId } = value;
  return (turnIndex === null || (typeof turnIndex === 'number' && Number.isSafeInteger(turnIndex) && turnIndex >= 0))
    && (harnessSessionId === null || (typeof harnessSessionId === 'string' && harnessSessionId !== ''));
}

function agentViewAnswer(value: unknown): value is AgentViewAnswer {
  return record(value) && Array.isArray(value.sessions) && value.sessions.every(agentViewTurn);
}

/* Each answered session's turn, or null when the answer names a session twice. */
function agentViewTurns(answer: AgentViewAnswer): ReadonlyMap<string, AgentViewTurn> | null {
  const turns = new Map(answer.sessions.map((turn): [string, AgentViewTurn] => [turn.session_id, turn]));
  return turns.size === answer.sessions.length ? turns : null;
}

/* What Claude Code 2.1.355's row waits for while a panel the user's own
   keys open shows, over an idle or a busy agent alike. AskUserQuestion and
   an MCP server's request for input wait for "input needed", and a
   permission dialog and plan approval for "permission prompt". */
const PANEL_WAITING_FOR = 'dialog open';

/* The last screen one session posted that the sidecar took: the shape of
   its dialog, or null when it posted no dialog, and the launch and the
   process that posted it. */
interface PostedScreen {
  readonly launchSeq: number;
  readonly pid: number;
  readonly shape: DialogShape | null;
}

/* What one agent-view post got back: whether the sidecar took it, and the
   turns its answer holds. */
interface AgentViewPost {
  readonly taken: boolean;
  readonly turns: ReadonlyMap<string, AgentViewTurn> | null;
}

/* What a poll's screen read found: the dialog that blocks the agent and
   its shape (claude-screen.ts's readDialogShape), each null when the screen
   shows none or the tab has no screen to read, and whether the tab has no
   screen to read (`lost`). */
export interface ScreenDialogRead {
  readonly dialog: ScreenDialog | null;
  readonly shape: DialogShape | null;
  readonly lost: boolean;
}

/* A tab with no screen to read for as long as its pty host lasts. */
const NO_SCREEN_DIALOG: ScreenDialogRead = { dialog: null, shape: null, lost: true };

/* The screen dialog a session posts: a permission dialog whatever the row
   says. An `unreadable` one posts while the row says the agent waits for
   something other than a panel (PANEL_WAITING_FOR). It also posts while
   the row doesn't wait for a panel and the last screen the session posted
   in its launch, of those the sidecar took, was a dialog of the same shape
   (`posted`, sameDialogShape: the same first row or the same row over the
   first choice), so a dialog already on the screen keeps posting through a
   redraw while the row lags behind it, and any other screen that reads
   `unreadable` there, such as a startup screen or a different dialog's
   rows, does not. A panel the user's own keys open blocks nothing,
   so a row that waits for one never lets `unreadable` through. */
function postedScreen(row: AgentListRow | null, read: ScreenDialogRead, posted: DialogShape | null): ScreenDialog | null {
  const { dialog, shape } = read;
  if (!dialog) return null;
  if (dialog.dialog === 'unreadable') {
    const panel = row?.status === 'waiting' && row.waitingFor === PANEL_WAITING_FOR;
    const redraw = posted !== null && shape !== null && sameDialogShape(posted, shape);
    if (panel || !(row?.status === 'waiting' || redraw)) return null;
  }
  const bounded = (text: string | null) => (text === null ? null : boundedText(text, AGENT_VIEW_SCREEN_TOOL_MAX_CHARS));
  return { dialog: dialog.dialog, tool: bounded(dialog.tool), agent: bounded(dialog.agent), header_shown: dialog.header_shown };
}

/* One session of an agent-view post: the process, its spawn time, its row
   and the dialog on its screen (postedScreen, given the shape of the dialog
   the session last posted in its launch, or null), with the tool's label
   and the agent's name cut to their bound; a null screen with screen_lost
   when the tab has no screen to read; or no screen at all when this one
   read failed. */
export function agentViewSession(
  claude: ClaudeProcess, row: AgentListRow | null, read: ScreenDialogRead | undefined, posted: DialogShape | null,
): AgentViewSession {
  const session: AgentViewSession = {
    session_id: claude.sessionId, launch_seq: claude.launchSeq, pid: claude.pid,
    spawned_at: new Date(claude.spawnedAt).toISOString(),
    row: row && { status: row.status, waiting_for: row.waitingFor },
  };
  if (read === undefined) return session;
  if (read.lost) return { ...session, screen: null, screen_lost: true };
  return { ...session, screen: postedScreen(row, read, posted) };
}

/* The dialog that blocks the agent on the process's screen and its shape,
   each null when none shows or when the tab has no screen to read for as
   long as its pty host lasts (ScreenUnread, read as `lost`), or undefined
   when the read timed out or threw, or when a view Claude Code draws over
   the whole screen hides any dialog (claude-screen.ts's coveringViewShows,
   Ctrl+O's transcript view), which is a missed read as a timeout is. A
   lasting failure must post a screen, null with screen_lost: the sidecar
   keeps its last reading while the screen is left out, and a held dialog
   would keep its Terminal-only ask open after the user answered it. */
export async function screenDialog(claude: ClaudeProcess): Promise<ScreenDialogRead | undefined> {
  try {
    const read = await claude.readScreen();
    if (read.kind === 'read') {
      if (coveringViewShows(read.screen)) return undefined;
      return { dialog: readScreenDialog(read.screen), shape: readDialogShape(read.screen), lost: false };
    }
    return read.reason === 'timeout' ? undefined : NO_SCREEN_DIALOG;
  } catch {
    return undefined;
  }
}

/* The tab's environment without the switch that hides the agent list. */
export function agentListEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== DISABLE_AGENT_VIEW));
}

/* Why execFile failed. `killed` marks execFile's own timeout; a run cut at
   AGENT_LIST_OUTPUT_BYTES carries the string code
   ERR_CHILD_PROCESS_STDIO_MAXBUFFER instead and reads as `other`. */
function runFailure(error: ExecFileException): AgentListFailure {
  if (error.code === 'ENOENT') return 'missing';
  if (error.killed) return 'timeout';
  if (typeof error.code === 'number') return 'exit';
  return 'other';
}

/* `<claudePath> agents --json` with AGENT_LIST_SETTINGS from the home folder,
   with stdin closed and a timeout that ends in SIGKILL. */
export function runClaudeAgents(claudePath: string, env: Readonly<Record<string, string>>): Promise<AgentListRun> {
  return new Promise((done) => {
    const child = execFile(
      claudePath,
      ['agents', '--json', '--settings', AGENT_LIST_SETTINGS],
      { env, cwd: homedir(), timeout: AGENT_LIST_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: AGENT_LIST_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout) => { done(error ? { ok: false, reason: runFailure(error) } : { ok: true, stdout: String(stdout) }); },
    );
    child.stdin?.end();
  });
}

/* The agent-list poll over a launcher's running `claude` processes, and the
   agent stops whose Claude Code reads it answers, wired as desktop main runs
   them (launch-wiring.ts). */
export function wireAgentList(
  launcher: Pick<FactoryLauncher, 'claudeProcesses' | 'cliRunning' | 'stopTerminal' | 'releaseStoppedWriter' | 'end' | 'endStopped'>,
  wiring: Pick<AgentListDeps, 'run' | 'fetch' | 'homeDir'> & { connect(): StopConnection | null; typingTurns: TypingTurns },
): { readonly list: AgentList; readonly stops: AgentStops } {
  const list = createAgentList({
    processes: () => launcher.claudeProcesses(),
    running: () => launcher.cliRunning(),
    run: wiring.run,
    connect: () => wiring.connect(),
    fetch: wiring.fetch,
    homeDir: wiring.homeDir,
  });
  const stops = createAgentStops({
    terminal: sessionId => launcher.stopTerminal(sessionId),
    releaseStoppedWriter: (holder, release) => launcher.releaseStoppedWriter(holder, release),
    endClosedAgent: agent => launcher.end(agent.session_id, null, { work_item_id: agent.work_item_id, launch_seq: agent.launch_seq }),
    endStopped: coordinator => launcher.endStopped(coordinator),
    endCoordinator: sessionId => launcher.end(sessionId, null),
    claudeRow: (sessionId, fresh) => list.read(sessionId, fresh),
    typingTurns: wiring.typingTurns,
    connect: () => wiring.connect(),
    fetch: wiring.fetch,
  });
  return { list, stops };
}

export function createAgentList(deps: AgentListDeps) {
  const now = deps.now ?? Date.now;
  const homeDir = deps.homeDir ?? homedir();
  const inFlight = new Set<string>();
  /* Folders whose last run failed, logged once until a run succeeds. */
  const failing = new Set<string>();
  /* Whether the last post failed, logged once until a post succeeds. */
  let postFailing = false;
  const latest = new Map<string, SessionRead>();
  /* The shape of the dialog each session last posted that the sidecar
     took, or null when that screen was no dialog, for the launch and the
     process that posted it (postedScreen). */
  const postedScreens = new Map<string, PostedScreen>();
  const waiters = new Set<FreshWaiter>();
  /* Folders a fresh read found mid-run. The run's end starts another poll at
     once, so the read waits for one more run, not for the next interval. */
  const rerun = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let polls = 0;
  let generation = 0;

  function stopTimer() {
    clearInterval(timer);
    timer = undefined;
  }

  /* Starts the poll when a process spawned, and stops it when the last one exited. */
  function update(): void {
    if (!deps.running()) {
      stopTimer();
      return;
    }
    if (timer) return;
    timer = setInterval(() => { void poll(); }, AGENT_LIST_POLL_MS);
    timer.unref();
  }

  function configFolder(env: Readonly<Record<string, string>>): string {
    return resolve(claudeConfigLocations(env, homeDir).configDir);
  }

  function currentRead(sessionId: string): ClaudeAgentRead | null {
    const read = latest.get(sessionId)?.read;
    return read && now() - Date.parse(read.at) <= READ_STALE_MS ? read : null;
  }

  async function readFolder(folder: string, members: readonly ClaudeProcess[]): Promise<Observed[] | null> {
    if (inFlight.has(folder)) {
      if (waiters.size > 0) rerun.add(folder);
      return null;
    }
    inFlight.add(folder);
    const newest = members[members.length - 1];
    let run: AgentListRun;
    try {
      run = await deps.run(newest.claudePath, agentListEnv(newest.env));
    } catch {
      run = { ok: false, reason: 'other' };
    } finally {
      inFlight.delete(folder);
      if (rerun.delete(folder)) queueMicrotask(() => { void poll(); });
    }
    const list = run.ok ? parseAgentList(run.stdout) : null;
    if (!list) {
      runFailed(folder, run.ok ? 'not_json' : run.reason);
      return null;
    }
    failing.delete(folder);
    return members.flatMap((claude) => {
      const row = list.rows.find(listed => listed.pid === claude.pid) ?? null;
      /* A row the poll can't read is no observation, as a failed run is none. */
      return row || !list.unreadablePids.has(claude.pid) ? [{ claude, row }] : [];
    });
  }

  /* Logs only the reason code: the output and the environment can hold the
     user's credentials. */
  function runFailed(folder: string, reason: AgentListFailure): void {
    if (failing.has(folder)) return;
    failing.add(folder);
    diagnostic(LOGGER, 'WARNING', 'factory_agent_list_run_failed', { reason });
  }

  /* Logs only the answer's status or the error's type: the body names the
     user's sessions. */
  function postFailed(detail: unknown): void {
    if (postFailing) return;
    postFailing = true;
    diagnostic(LOGGER, 'WARNING', 'factory_agent_view_post_failed', detail);
  }

  /* Whether the sidecar took the post (it answered 200), and the turns its
     answer holds, or null when the answer is no valid one. A post that went
     to a connection no longer current reads as not taken. */
  async function postAgentView(connection: AgentViewConnection, body: AgentViewRequest): Promise<AgentViewPost> {
    const refused: AgentViewPost = { taken: false, turns: null };
    if (!connection.current()) return refused;
    let response: Response;
    try {
      response = await deps.fetch(connection.origin + AGENT_VIEW_PATH, {
        method: 'POST',
        headers: { ...connection.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(AGENT_VIEW_POST_TIMEOUT_MS),
      });
    } catch (error) {
      if (connection.current()) postFailed(error);
      return refused;
    }
    if (!connection.current()) return refused;
    if (response.status !== 200) {
      postFailed({ http_status: response.status });
      return refused;
    }
    postFailing = false;
    try {
      const answer: unknown = await response.json();
      return { taken: true, turns: connection.current() && agentViewAnswer(answer) ? agentViewTurns(answer) : null };
    } catch (error) {
      if (connection.current()) postFailed(error);
      return { taken: true, turns: null };
    }
  }

  /* The shape of the dialog the session last posted that the sidecar took,
     in this launch of this process, or null when that screen was no dialog;
     a new launch or a new process starts with none. */
  function postedShape(claude: ClaudeProcess): DialogShape | null {
    const posted = postedScreens.get(claude.sessionId);
    return posted !== undefined && posted.launchSeq === claude.launchSeq && posted.pid === claude.pid ? posted.shape : null;
  }

  function agentRead(seq: number, at: string, row: AgentListRow, turn: AgentViewTurn): ClaudeAgentRead {
    return {
      seq, at, turnIndex: turn.turn_index, harnessSessionId: turn.harness_session_id,
      status: row.status === 'idle' ? 'idle' : 'busy',
      waitingFor: row.waitingFor ?? (row.status === 'waiting' ? 'waiting' : null),
    };
  }

  async function pollOnce(): Promise<void> {
    if (!deps.running()) {
      stopTimer();
      return;
    }
    const processes = deps.processes().filter(claude => validStopSessionId(claude.sessionId));
    const listed = new Set(processes.map(claude => claude.sessionId));
    for (const sessionId of latest.keys()) if (!listed.has(sessionId)) latest.delete(sessionId);
    for (const sessionId of postedScreens.keys()) if (!listed.has(sessionId)) postedScreens.delete(sessionId);
    for (const waiter of [...waiters]) if (!listed.has(waiter.sessionId)) waiter.settle(null);
    if (processes.length === 0) return;
    const connection = deps.connect();
    if (!connection) return;
    const lifecycle = generation;
    const seq = ++polls;
    const polledAt = new Date(now()).toISOString();
    const folders = new Map<string, ClaudeProcess[]>();
    for (const claude of processes) {
      const folder = configFolder(claude.env);
      folders.set(folder, [...(folders.get(folder) ?? []), claude]);
    }
    /* screenDialog never rejects. */
    const screens = new Map(processes.map(claude => [claude.sessionId, screenDialog(claude)]));
    const results = await Promise.all([...folders].map(([folder, members]) => readFolder(folder, members)));
    const observed = results.flatMap(result => result ?? []).slice(0, AGENT_VIEW_SESSIONS_MAX);
    const dialogs = await Promise.all(observed.map(({ claude }) => screens.get(claude.sessionId)));
    if (lifecycle !== generation || observed.length === 0) return;
    const sessions = observed.map(({ claude, row }, index) => agentViewSession(claude, row, dialogs[index], postedShape(claude)));
    const { taken, turns } = await postAgentView(connection, { polled_at: polledAt, sessions });
    if (lifecycle !== generation) return;
    /* Only a screen the sidecar took counts as posted. */
    if (taken) {
      for (const [index, session] of sessions.entries()) {
        const { claude } = observed[index];
        const read = dialogs[index];
        if (session.screen !== undefined && read !== undefined) {
          postedScreens.set(claude.sessionId, { launchSeq: claude.launchSeq, pid: claude.pid, shape: session.screen === null ? null : read.shape });
        }
      }
    }
    for (const { claude, row } of observed) {
      if ((latest.get(claude.sessionId)?.seq ?? 0) > seq) continue;
      const turn = row ? turns?.get(claude.sessionId) : undefined;
      latest.set(claude.sessionId, { seq, read: row && turn ? agentRead(seq, polledAt, row, turn) : null });
    }
    const seen = new Set(observed.map(({ claude }) => claude.sessionId));
    for (const waiter of [...waiters]) {
      if (waiter.afterPoll < seq && seen.has(waiter.sessionId)) waiter.settle(currentRead(waiter.sessionId));
    }
  }

  async function poll(): Promise<void> {
    try {
      await pollOnce();
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_agent_list_poll_failed', 'Could not read the Claude Code agent list', error);
    }
  }

  /* The newest read of a session this store launched, or null when no recent
     poll had a row and a turn for it. A fresh read starts a poll at once and
     waits for the first poll that starts after the call and reads the
     session's folder, for at most FRESH_READ_WAIT_MS. A folder whose run is
     still in flight gets its next run as soon as that one ends. */
  async function read(sessionId: string, fresh = false): Promise<ClaudeAgentRead | null> {
    if (!fresh) return currentRead(sessionId);
    if (!deps.processes().some(claude => claude.sessionId === sessionId)) return null;
    const answer = new Promise<ClaudeAgentRead | null>((done) => {
      const waiter: FreshWaiter = {
        sessionId,
        afterPoll: polls,
        settle(result) {
          clearTimeout(timeout);
          waiters.delete(waiter);
          done(result);
        },
      };
      const timeout = setTimeout(() => waiter.settle(null), FRESH_READ_WAIT_MS);
      timeout.unref();
      waiters.add(waiter);
    });
    /* poll() logs its own failure and never rejects. */
    void poll();
    return answer;
  }

  return {
    update,
    read,
    /* Polls now, as after the sidecar starts and takes the agents' tokens again. */
    kick(): Promise<void> {
      update();
      return poll();
    },
    /* Stops polling and forgets every read, as the main window closes. */
    stop(): void {
      generation++;
      stopTimer();
      latest.clear();
      postedScreens.clear();
      for (const waiter of [...waiters]) waiter.settle(null);
    },
  };
}

export type AgentList = ReturnType<typeof createAgentList>;
