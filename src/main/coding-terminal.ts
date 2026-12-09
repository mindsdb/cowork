import { diagnostic } from '../shared/diagnostics';
/*
 * The embedded Claude Code terminal: runs the user's own `claude` CLI in a
 * real PTY, keyed by task id, so a saved Claude Code task relaunches as its
 * own reconnectable session.
 *
 * The default relaunch uses the user's own sign-in and config. A MindsHub
 * relaunch uses the saved model, per-project config, and a local proxy token
 * bound to this launch. In both modes Claude handles its own trust prompts. It
 * starts only when the user picks it in the task view, and it never types the
 * task's first message again. Which conversation it resumes is
 * coding-resume.ts's, the repaired copy it may resume instead is
 * coding-transcript-repair.ts's, and which folder it runs in is
 * coding-workspace.ts's.
 *
 * The PTY itself lives in a separate `utilityProcess` (coding-pty-host.ts),
 * not inline here: node-pty's native spawn crashed the whole app when called
 * directly from Electron's main process. node-pty is an optional dependency,
 * so the host reports a clear error where its native build is missing. Each
 * relaunch forks one host, and the host stops when its `claude` exits, fails
 * to start, times out or is killed, so no idle host outlives its session.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { utilityProcess } from 'electron';
import type { UtilityProcess, WebContents } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { AnthropicTerminalClient, TerminalToken } from './coding-anthropic';
import { claudeLoginPinned } from './coding-managed-login';
import { sanitizedParentEnv } from './agent-env';
import { MIN_RELAUNCH_VERSION, claudeCodeVersion, detectClaudeCode, isOlderVersion } from './coding-mode';
import {
  SessionRecordUnreadable,
  envKey,
  forgetRepairedFolder,
  forgetRepairedTranscripts,
  forgetSessionId,
  mindshubConfigDir,
  ownClaudeConfig,
  planRelaunch,
  PLAUSIBLE_MODEL_ID,
  prepareMindsHubConfig,
  readSessionIds,
  recordSessionId,
  repairedTranscriptPath,
  transcriptFolderName,
  userModel,
  type RelaunchPlan,
} from './coding-resume';
import { writeRepairedTranscript } from './coding-transcript-repair';
import {
  TaskFolderRefused,
  TaskRemovalFailed,
  checkTaskWork,
  legacyConfigDir,
  newWorkSince,
  removeTaskWorktree,
  repositoryKey,
  taskBranchName,
  taskFolder,
  taskWorktreePath,
  type TaskFolder,
  type TaskFolderRefusal,
  type TaskWork,
} from './coding-workspace';
import { coworkHome, ensureAccountDataRoot } from './cowork-home';
import { getEnvPath } from './uv-paths';

const START_TIMEOUT_MS = 15_000;
/* How long a stop waits for a killed host process, or a start in flight, to end. */
const HOST_EXIT_WAIT_MS = 3_000;
/* How long a delete waits for claude itself to exit once the host stops it.
   Claude Code runs its SessionEnd hooks as it exits, for at most their
   budget, and forces its own exit 5 s after that. The budget is 1.5 s by
   default, and a hook's own timeout raises it up to 60 s, so the wait covers
   65 s. CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS sets the budget outright,
   which claudeExitWaitMs adds when it is in the launch's environment; one
   set only in a settings file's "env" block isn't read here. A claude that
   outlasts the wait keeps the task's worktree and branch. */
const SESSION_END_HOOKS_MAX_MS = 60_000;
const SESSION_END_MARGIN_MS = 5_000;
const CLAUDE_EXIT_WAIT_MS = SESSION_END_HOOKS_MAX_MS + SESSION_END_MARGIN_MS;
/* How long a close, or a start that ends without a session, waits for its
   MindsHub token's revoke. The revoke keeps retrying in the background after
   that, for a bounded number of tries (coding-anthropic.ts). */
const REVOKE_WAIT_MS = 3_000;
/* The user's own CLAUDE_* settings a MindsHub launch keeps, since none of
   them picks a provider or a sign-in: Windows needs the Git Bash path for the
   Bash tool, and the rest choose the shell, the temporary folder and whether
   Claude Code sends nonessential traffic such as telemetry. */
const HOSTED_KEPT_CLAUDE_SETTINGS = new Set([
  'CLAUDE_CODE_GIT_BASH_PATH',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_SHELL',
  'CLAUDE_CODE_TMPDIR',
]);
/* The names a MindsHub launch adds to NO_PROXY, so a proxy the user set for
   HTTPS never carries a turn meant for Cowork's local proxy. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost'];
const SESSIONS_FILE = 'claude-code-sessions.json';
/* Cowork's folder of repaired transcripts, in the account's data folder. */
const REPAIRED_DIR = 'claude-code';

export interface CodingTerminalOptions {
  readonly mode?: 'own_login' | 'mindshub';
  readonly model?: string;
  readonly projectPath: string;
  /* The task's project id, which names the MindsHub-backed mode's config folder. */
  readonly projectId?: string | null;
}

/* What the task view says after a relaunch starts. */
export type RelaunchNotice = 'resumed' | 'new-no-transcript' | 'new-project-folder';

/* How a running session reached its model. 'mindshub_revoked' says its
   MindsHub token was revoked, and 'mindshub_restarted' says the local server
   that minted it restarted, so the token no longer works though a new
   MindsHub relaunch can. Mirrored by CodingTerminalMode in
   src/renderer/platform/host.ts. */
export type CodingTerminalMode = 'own_login' | 'mindshub' | 'mindshub_revoked' | 'mindshub_restarted';

/* Why a relaunch didn't start. Every reason main gives carries a code, so the
   renderer says it in the user's language, with `path` for the file or folder
   the sentence names and `detail` for text it can't translate, such as an OS
   error. 'updateDesktop' and 'unsupported' come only from the renderer's host
   bridge, and 'oldClaudeCode' says the installed `claude` is too old to resume
   the saved conversation. `reason` is main's English sentence. */
export type StartResult =
  | { readonly ok: true; readonly notice?: RelaunchNotice; readonly mode?: 'own_login' | 'mindshub' }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly code?:
        | TaskFolderRefusal
        | 'updateDesktop'
        | 'unsupported'
        | 'oldClaudeCode'
        | 'notInstalled'
        | 'recordUnreadable'
        | 'timedOut'
        | 'hostExited'
        | 'stopped'
        | 'prepareFailed'
        | 'hostError'
        | 'managedLogin'
        | 'missingModel'
        | 'mintFailed';
      readonly path?: string;
      readonly detail?: string;
      /* With 'oldClaudeCode': the installed version and the oldest that works. */
      readonly version?: string;
      readonly minimum?: string;
    };

/* What removing a deleted task's worktree came to. 'newWork' kept the
   worktree and branch, because once the task's claude stopped, the worktree
   held work the user didn't confirm. 'worktree' kept both, or stopped while
   removing the worktree: 'stillRunning' says claude didn't exit in time, and
   a failed check or a refused folder carries its code, path and git's own
   text in `detail`. It names the worktree and branch that stay when known:
   each is null when the task has none, and left out when nothing could
   tell.
   'branch' removed the worktree and kept the branch: 'branchHasUnheldCommits'
   says the branch holds `count` commits no other branch holds, which the
   delete prompt couldn't name. */
export type RemoveTaskResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly step: 'newWork'; readonly newWork: TaskWork }
  | {
      readonly ok: false;
      readonly step: 'worktree';
      readonly reason: string;
      readonly code?: TaskFolderRefusal | 'notAWorktree' | 'stillRunning' | 'gitFailed';
      readonly path?: string;
      readonly detail?: string;
      readonly worktree?: string | null;
      readonly branch?: string | null;
    }
  | {
      readonly ok: false;
      readonly step: 'branch';
      readonly reason: string;
      readonly code?: 'gitFailed' | 'branchHasUnheldCommits';
      readonly branch: string;
      readonly count?: number;
      readonly detail?: string;
    };

/* What stopCodingTerminal came to. */
export interface StopResult {
  /* Whether the task's claude exited, or never started, before the stop
     stopped waiting. */
  readonly claudeExited: boolean;
}

interface PreparedRelaunch {
  readonly plan: RelaunchPlan;
  readonly sessionsFile: string;
  readonly repairedDir: string;
  readonly cwd: string;
  readonly ownConfigDir: string;
  readonly env: NodeJS.ProcessEnv;
}

/* What coding-pty-host.ts posts back. */
type HostMessage =
  | { readonly type: 'started' }
  | { readonly type: 'data'; readonly data: string }
  | { readonly type: 'exit'; readonly exitCode: number }
  | { readonly type: 'error'; readonly reason: string; readonly where: string; readonly stack: string | null };

/* A forked PTY host. `exited` settles once its process ends, and
   `claudeExited` once it says its claude exited. */
interface Host {
  readonly lease?: TerminalToken;
  readonly child: UtilityProcess;
  readonly exited: Promise<void>;
  readonly claudeExited: Promise<void>;
  /* How long a delete waits for its claude to exit. */
  readonly claudeExitWaitMs: number;
}

/* A relaunch not yet answered. `host` is set at the fork. `stopped` says a
   kill came first, so the start forks nothing and registers no session. */
interface StartState {
  host: Host | null;
  stopped: boolean;
  lease?: TerminalToken;
}

interface PendingStart {
  readonly state: StartState;
  readonly result: Promise<StartResult>;
}

const STOPPED: StartResult = { ok: false, reason: 'The coding terminal was stopped before it started.', code: 'stopped' };

/* Each task's running session. */
const sessions = new Map<string, Host>();
/* Each task's start in flight, so a second start for the same task gets the
   same answer instead of a second host. */
const starting = new Map<string, PendingStart>();
/* The last removal queued in each repository, by removalKey, so the next one
   starts after it settles. */
const repositoryRemovals = new Map<string, Promise<void>>();

export function isCodingTerminalRunning(taskId: string): boolean {
  return sessions.has(taskId);
}

export async function getCodingTerminalMode(taskId: string): Promise<CodingTerminalMode | null> {
  const host = sessions.get(taskId);
  if (!host) return null;
  if (!host.lease) return 'own_login';
  const access = await host.lease.access();
  if (access === 'revoked') return 'mindshub_revoked';
  if (access === 'restarted') return 'mindshub_restarted';
  return 'mindshub';
}

function hostScriptPath(): string {
  return path.join(__dirname, 'coding-pty-host.js');
}

/* Cowork's record of each task's session ids, in the signed-in account's own
   data folder, outside every project. */
function sessionsFile(): string {
  return path.join(ensureAccountDataRoot(), SESSIONS_FILE);
}

/* Cowork's folder of repaired transcripts, in the signed-in account's own
   data folder, outside every project and the user's Claude config. */
function repairedDir(): string {
  return path.join(ensureAccountDataRoot(), REPAIRED_DIR);
}

/* A transcript saved by the MindsHub-backed mode, or by an earlier build in
   the legacy folder, names a MindsHub model, and so does the repaired copy of
   one. A resume keeps the saved model unless --model says otherwise, so such
   a resume names the user's own model, read from their environment and their
   Claude Code settings for `cwd` without writing anything, or `default`, the
   account's own default model, when they named none. A transcript in the
   user's own folder keeps the user's pick. */
function launchArgs(plan: RelaunchPlan, env: NodeJS.ProcessEnv, ownConfigDir: string, cwd: string): string[] {
  if (plan.kind === 'new') return ['--session-id', plan.sessionId];
  if (plan.savedIn === 'own') return ['--resume', plan.transcript];
  return ['--resume', plan.transcript, '--model', userModel(env, ownConfigDir, cwd) ?? 'default'];
}

/* The arguments a claude older than MIN_RELAUNCH_VERSION resumes `plan`
   with, or null when it can't resume it. Such a claude reads --resume's
   value as a session id or name, never as a path, and looks an id up in its
   own config folder, in the folder Claude Code names for `cwd`. So it
   reopens a transcript that sits there in the user's own config folder,
   where such a claude wrote it, but no transcript in the legacy folder or
   the MindsHub-backed mode's folder. */
function olderClaudeResumeArgs(plan: RelaunchPlan, cwd: string): string[] | null {
  if (plan.kind !== 'resume' || plan.savedIn !== 'own') return null;
  if (path.basename(path.dirname(plan.transcript)) !== transcriptFolderName(cwd)) return null;
  return ['--resume', plan.sessionId];
}

function noticeFor(plan: RelaunchPlan): RelaunchNotice {
  if (plan.kind === 'resume') return 'resumed';
  return plan.reason === 'project-folder' ? 'new-project-folder' : 'new-no-transcript';
}

/* Plans the relaunch without writing anything. Throws TaskFolderRefused for a
   folder Cowork won't use and SessionRecordUnreadable for a record it can't
   read. */
function prepareRelaunch(taskId: string, opts: CodingTerminalOptions): PreparedRelaunch {
  const folder = taskFolder(opts.projectPath, taskId);
  const env = sanitizedParentEnv(process.env, { forClaudeCode: true });
  const own = ownClaudeConfig(env, folder.projectPath);
  const configKey = envKey(env, 'CLAUDE_CONFIG_DIR');
  if (own.dropEnv && configKey) delete env[configKey];

  const cwd = folder.kind === 'worktree' ? folder.path : folder.projectPath;
  const file = sessionsFile();
  const repaired = repairedDir();
  const plan = planRelaunch({
    cwd,
    inWorktree: folder.kind === 'worktree',
    folders: {
      legacy: legacyConfigDir(folder.projectPath),
      mindshub: mindshubConfigDir(coworkHome(), opts.projectId),
      own: own.dir,
      repaired,
    },
    recordedSessionIds: readSessionIds(file)[taskId] ?? [],
  });
  return {
    plan,
    sessionsFile: file,
    repairedDir: repaired,
    cwd,
    ownConfigDir: own.dir,
    env: { ...env, PATH: getEnvPath(), TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  };
}

/* `plan` with its resume pointed at a repaired copy of its transcript, which
   coding-transcript-repair.ts writes when the transcript holds a call id
   Anthropic's API refuses or a repeated one. Every resumed transcript is
   read, whichever folder holds it: a MindsHub relaunch appends its turns to
   whatever transcript it resumes, the user's own and a repaired copy
   included, so any of them can hold MindsHub's ids. A copy that needs repair
   again is replaced in place. Any other transcript itself is never changed. */
async function withRepairedTranscript(plan: RelaunchPlan, launch: PreparedRelaunch, state: StartState): Promise<RelaunchPlan> {
  if (plan.kind !== 'resume') return plan;
  const copy = repairedTranscriptPath(launch.repairedDir, launch.cwd, plan.sessionId);
  if (!(await writeRepairedTranscript(plan.transcript, copy, () => state.stopped))) return plan;
  return { ...plan, transcript: copy, savedIn: 'repaired' };
}

/* Removes the repaired copies of `sessionIds`. A copy only helps a later
   relaunch, so a failure only goes to the log. */
function forgetCopies(repaired: string, sessionIds: readonly string[], which: string): void {
  try {
    forgetRepairedTranscripts(repaired, sessionIds);
  } catch (err: any) {
    diagnostic('main.coding-terminal', 'WARNING', 'coding_terminal_repaired_copy_not_removed', `[coding-terminal] could not remove the repaired copies ${which}`, err?.message || err);
  }
}

/* A relaunch that couldn't be prepared or recorded, as an answer. */
function notPrepared(err: unknown): StartResult {
  if (err instanceof TaskFolderRefused) return { ok: false, reason: err.message, code: err.code, path: err.path };
  const message = err instanceof Error ? err.message : String(err);
  diagnostic('main.coding-terminal', 'ERROR', 'coding_terminal_relaunch_not_prepared', '[coding-terminal] could not prepare the relaunch', message);
  if (err instanceof SessionRecordUnreadable) return { ok: false, reason: err.message, code: 'recordUnreadable', path: err.path };
  return { ok: false, reason: `Couldn't prepare the relaunch: ${message}`, code: 'prepareFailed', detail: message };
}

/* Adds the loopback names to the launch's NO_PROXY, keeping the user's own
   entries once each, and sets both NO_PROXY and no_proxy to the result, since
   tools read either spelling. */
function bypassProxyForLoopback(env: NodeJS.ProcessEnv): void {
  const entries: string[] = [];
  const add = (entry: string) => {
    const trimmed = entry.trim();
    if (trimmed && !entries.some((seen) => seen.toLowerCase() === trimmed.toLowerCase())) entries.push(trimmed);
  };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== 'NO_PROXY') continue;
    for (const entry of (env[key] ?? '').split(',')) add(entry);
    delete env[key];
  }
  for (const host of LOOPBACK_HOSTS) add(host);
  env.NO_PROXY = entries.join(',');
  env.no_proxy = env.NO_PROXY;
}

/* CLAUDE_EXIT_WAIT_MS, or the launch's own SessionEnd budget plus Claude
   Code's margin when that is longer. Claude Code reads the budget as a whole
   number of milliseconds, at least 1. */
function claudeExitWaitMs(env: NodeJS.ProcessEnv): number {
  const key = envKey(env, 'CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS');
  const budget = key ? Number(env[key]) : Number.NaN;
  if (!Number.isInteger(budget) || budget < 1) return CLAUDE_EXIT_WAIT_MS;
  return Math.max(CLAUDE_EXIT_WAIT_MS, budget + SESSION_END_MARGIN_MS);
}

function forkHost(claudeExitWait: number, lease?: TerminalToken): Host {
  const child = utilityProcess.fork(hostScriptPath(), [], { stdio: 'ignore', env: sanitizedParentEnv(process.env, { forClaudeCode: true }) });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const claudeExited = new Promise<void>((resolve) => {
    child.on('message', (msg: HostMessage) => {
      if (msg?.type === 'exit') resolve();
    });
  });
  return { child, exited, claudeExited, claudeExitWaitMs: claudeExitWait, lease };
}

/* Stops the host's PTY, then the host process itself, which would otherwise
   idle until the app quits. Killing the host closes the PTY, so a claude
   still running gets SIGHUP and exits after its SessionEnd hooks. */
function stopHost(host: Host): void {
  host.lease?.revoke();
  try {
    host.child.postMessage({ type: 'kill' });
    host.child.kill();
  } catch { /* already gone */ }
}

/* The window may be gone by the time a host reports, as once it closed. */
function notify(sender: WebContents, channel: string, ...args: unknown[]): void {
  if (!sender.isDestroyed()) sender.send(channel, ...args);
}

/* What `promise` settles to, or `fallback` when it rejects or `ms` pass first. */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    const done = (value: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(done, () => done(fallback));
  });
}

async function relaunch(
  taskId: string,
  opts: CodingTerminalOptions,
  cols: number,
  rows: number,
  sender: WebContents,
  state: StartState,
  hosted?: AnthropicTerminalClient,
): Promise<StartResult> {
  const detection = await detectClaudeCode();
  if (!detection.installed || !detection.path) {
    return { ok: false, reason: 'Claude Code CLI not found on PATH.', code: 'notInstalled' };
  }
  if (state.stopped) return STOPPED;

  let launch: PreparedRelaunch;
  try {
    launch = prepareRelaunch(taskId, opts);
  } catch (err) {
    return notPrepared(err);
  }
  if (state.stopped) return STOPPED;
  /* Only a resume needs the floor, since an older claude reads a transcript's
     path as a session name and sends what MindsHub's models wrote as saved.
     A new session's --session-id works on any version, and an older claude
     resumes a transcript in the user's own config folder by its session id.
     A version that can't be read doesn't block: the worst an older CLI does
     is open its session picker or fail the first turn. The floor comes before
     the repair, so a refused relaunch writes no copy. */
  let olderArgs: string[] | null = null;
  if (launch.plan.kind === 'resume') {
    const version = await claudeCodeVersion(detection.path);
    if (version && isOlderVersion(version, MIN_RELAUNCH_VERSION)) {
      olderArgs = olderClaudeResumeArgs(launch.plan, launch.cwd);
      if (!olderArgs || opts.mode === 'mindshub') {
        return {
          ok: false,
          reason: `Claude Code ${version} can't reopen a saved conversation. Update it to ${MIN_RELAUNCH_VERSION} or later.`,
          code: 'oldClaudeCode',
          version,
          minimum: MIN_RELAUNCH_VERSION,
        };
      }
    }
  }
  if (state.stopped) return STOPPED;

  const isHosted = opts.mode === 'mindshub';
  const alias = opts.model;
  if (isHosted) {
    if (typeof alias !== 'string' || !PLAUSIBLE_MODEL_ID.test(alias)) {
      return { ok: false, code: 'missingModel', reason: 'The saved task has no valid MindsHub model.' };
    }
    /* Checked before the mint, so a launch refused for it mints no token. */
    if (!mindshubConfigDir(coworkHome(), opts.projectId)) {
      return notPrepared(new Error('The saved task has no valid project identifier.'));
    }
    try {
      if (await claudeLoginPinned({ projectDir: launch.cwd })) {
        return { ok: false, code: 'managedLogin', reason: 'Claude Code settings require a specific sign-in or provider.' };
      }
    } catch {
      return { ok: false, code: 'prepareFailed', reason: 'Could not check the Claude Code settings.' };
    }
    if (state.stopped) return STOPPED;
    try {
      state.lease = await hosted?.mint(taskId);
      if (!state.lease) throw new Error();
    } catch {
      return { ok: false, code: 'mintFailed', reason: 'Could not get a MindsHub session token.' };
    }
    if (state.stopped) return STOPPED;
    try {
      const configDir = prepareMindsHubConfig(coworkHome(), opts.projectId, opts.projectPath, launch.ownConfigDir);
      for (const key of Object.keys(launch.env)) {
        if (/^(ANTHROPIC_|CLAUDE_|OPENAI_)/i.test(key) && !HOSTED_KEPT_CLAUDE_SETTINGS.has(key.toUpperCase())) delete launch.env[key];
      }
      Object.assign(launch.env, {
        ANTHROPIC_BASE_URL: state.lease.baseUrl,
        ANTHROPIC_AUTH_TOKEN: state.lease.token,
        CLAUDE_CONFIG_DIR: configDir,
        CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1',
      });
      bypassProxyForLoopback(launch.env);
    } catch (error) {
      return notPrepared(error);
    }
  }

  /* Recorded before the repair and the fork, so a refused relaunch records
     nothing, a delete finds the copy by its session id while the record
     names it, and the next relaunch finds this session even when this one
     ends before Claude Code writes its first line. A session the record drops
     is never resumed again, so its copy goes at once. */
  let dropped: string[];
  try {
    dropped = await recordSessionId(launch.sessionsFile, taskId, launch.plan.sessionId);
  } catch (err) {
    return notPrepared(err);
  }
  forgetCopies(launch.repairedDir, dropped, 'dropped from the record');
  if (state.stopped) return STOPPED;

  /* The repair stops within one read block once the start is stopped. A stop
     that came while it ran, such as a delete's, may have looked for the copy
     before it was written, so the relaunch removes the copy it wrote. A copy
     the relaunch resumed from holds the session's later turns, so a rewrite
     of it in place stays, and a delete's own cleanup removes it. */
  let plan: RelaunchPlan;
  try {
    plan = await withRepairedTranscript(launch.plan, launch, state);
  } catch (err) {
    return state.stopped ? STOPPED : notPrepared(err);
  }
  if (state.stopped) {
    const resumedCopy = launch.plan.kind === 'resume' && launch.plan.savedIn === 'repaired';
    if (plan !== launch.plan && !resumedCopy) forgetCopies(launch.repairedDir, [plan.sessionId], 'of a stopped relaunch');
    return STOPPED;
  }
  /* A MindsHub launch loads the same setting sources as the user's own
     sign-in, so the repository's settings, deny rules, hooks and CLAUDE.md
     apply in both modes. */
  const args = isHosted && alias
    ? [...(plan.kind === 'new' ? ['--session-id', plan.sessionId] : ['--resume', plan.transcript]), '--model', alias]
    : olderArgs ?? launchArgs(plan, launch.env, launch.ownConfigDir, launch.cwd);

  const host = forkHost(claudeExitWaitMs(launch.env), state.lease);
  state.host = host;
  const { child } = host;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: StartResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    /* Forgets the session this host runs and tells the renderer it exited,
       once. A host that isn't the task's session any more, after a kill or
       before it started, tells no one, so a late exit never reaches a newer
       session of the same task. */
    const forget = (exitCode: number) => {
      if (sessions.get(taskId) !== host) return;
      sessions.delete(taskId);
      notify(sender, IPC.CODING_TERMINAL_EXIT, taskId, exitCode);
    };
    const timeout = setTimeout(() => {
      stopHost(host);
      finish({ ok: false, reason: 'Timed out starting the coding terminal.', code: 'timedOut' });
    }, START_TIMEOUT_MS);

    child.on('message', (msg: HostMessage) => {
      switch (msg?.type) {
        case 'started':
          /* A kill during the start, or a start that already timed out,
             leaves nothing running. */
          if (state.stopped || settled) {
            stopHost(host);
            finish(STOPPED);
            break;
          }
          sessions.set(taskId, host);
          finish({ ok: true, notice: noticeFor(plan), ...(isHosted ? { mode: 'mindshub' as const } : {}) });
          break;
        case 'data':
          if (sessions.get(taskId) === host) notify(sender, IPC.CODING_TERMINAL_DATA, taskId, msg.data);
          break;
        case 'exit':
          forget(typeof msg.exitCode === 'number' ? msg.exitCode : -1);
          stopHost(host);
          break;
        case 'error':
          diagnostic('main.coding-terminal', 'ERROR', 'coding_terminal_host_process_error', '[coding-terminal] host process error', msg.where, msg.reason, msg.stack);
          /* Before 'started', the start failed. After it, the PTY may still
             run, so the session stays. */
          if (!settled) {
            stopHost(host);
            finish({ ok: false, reason: msg.reason, code: 'hostError', detail: msg.reason });
          }
          break;
      }
    });
    child.on('exit', () => {
      host.lease?.revoke();
      forget(-1);
      finish(state.stopped ? STOPPED : { ok: false, reason: 'Coding terminal process exited unexpectedly.', code: 'hostExited' });
    });

    child.postMessage({
      type: 'start',
      claudePath: detection.path,
      args,
      cwd: launch.cwd,
      cols,
      rows,
      env: launch.env,
    });
  });
}

/* Relaunches a saved task's `claude`, or reconnects when it already runs: the
   user left the task view and came back, and the session keeps running. A
   second call while the first still starts gets the first one's answer. */
export async function startCodingTerminal(
  taskId: string,
  opts: CodingTerminalOptions,
  cols: number,
  rows: number,
  sender: WebContents,
  hosted?: AnthropicTerminalClient,
): Promise<StartResult> {
  const existing = sessions.get(taskId);
  if (existing) return existing.lease ? { ok: true, mode: 'mindshub' } : { ok: true };
  const inFlight = starting.get(taskId);
  if (inFlight) return inFlight.result;

  const state: StartState = { host: null, stopped: false };
  const pending: PendingStart = { state, result: relaunch(taskId, opts, cols, rows, sender, state, hosted) };
  starting.set(taskId, pending);
  try {
    return await pending.result;
  } finally {
    if (state.lease && (!state.host || sessions.get(taskId) !== state.host)) {
      await within(state.lease.revoke(), REVOKE_WAIT_MS, undefined);
    }
    if (starting.get(taskId) === pending) starting.delete(taskId);
  }
}

export function writeToCodingTerminal(taskId: string, data: string): void {
  sessions.get(taskId)?.child.postMessage({ type: 'write', data });
}

export function resizeCodingTerminal(taskId: string, cols: number, rows: number): void {
  sessions.get(taskId)?.child.postMessage({ type: 'resize', cols, rows });
}

/* Stops a task's session, or its start, and its host process at once. A
   start that hasn't forked yet forks nothing. Then it waits, for at most
   HOST_EXIT_WAIT_MS, for a start in flight to settle, since its mint may
   still hand it a token, and for at most REVOKE_WAIT_MS for the MindsHub
   token to be revoked. A revoke the sidecar hasn't confirmed by then keeps
   retrying in the background. */
export async function killCodingTerminal(taskId: string): Promise<void> {
  const pending = starting.get(taskId);
  if (pending) {
    pending.state.stopped = true;
    pending.state.lease?.revoke();
    if (pending.state.host) stopHost(pending.state.host);
  }
  const host = sessions.get(taskId);
  if (host) {
    sessions.delete(taskId);
    stopHost(host);
  }
  if (pending) await within(pending.result, HOST_EXIT_WAIT_MS, STOPPED);
  const lease = host?.lease ?? pending?.state.lease;
  if (lease) await within(lease.revoke(), REVOKE_WAIT_MS, undefined);
}

/* Asks the host to stop its claude and waits for claude's own exit, for at
   most the host's wait. A host process that ends first leaves claude's exit
   unknown. Then stops the host. Answers whether claude exited. */
async function stopClaude(host: Host): Promise<boolean> {
  try {
    host.child.postMessage({ type: 'kill' });
  } catch { /* already gone */ }
  const claudeExited = await within(
    Promise.race([host.claudeExited.then(() => true), host.exited.then(() => false)]),
    host.claudeExitWaitMs,
    false,
  );
  stopHost(host);
  await within(host.exited, HOST_EXIT_WAIT_MS, undefined);
  return claudeExited;
}

/* Stops a task's session for a delete. A running session's claude is asked
   to stop, and the stop waits for claude itself to exit, since Claude Code
   runs its SessionEnd hooks as it exits and they can still write into the
   worktree. A start in flight is killed at once, as killCodingTerminal does,
   and counts as exited: its claude never reached the user. */
export async function stopCodingTerminal(taskId: string): Promise<StopResult> {
  const host = sessions.get(taskId);
  const pending = starting.get(taskId);
  const waits: Promise<unknown>[] = [];
  if (pending) {
    pending.state.stopped = true;
    pending.state.lease?.revoke();
    const forked = pending.state.host;
    if (forked && forked !== host) {
      stopHost(forked);
      waits.push(forked.exited);
    }
    waits.push(pending.result);
  }
  let claudeExited = true;
  if (host) {
    sessions.delete(taskId);
    host.lease?.revoke();
    claudeExited = await stopClaude(host);
  }
  if (waits.length > 0) await within(Promise.allSettled(waits), HOST_EXIT_WAIT_MS, []);
  return { claudeExited };
}

export function killAllCodingTerminals(): void {
  for (const taskId of new Set([...sessions.keys(), ...starting.keys()])) void killCodingTerminal(taskId);
}

/* A removal that threw, as an answer: a refused folder with its code and
   path, or the step a removal stopped at with its code. */
function failedRemoval(taskId: string, err: unknown): Extract<RemoveTaskResult, { readonly ok: false }> {
  if (err instanceof TaskFolderRefused) return { ok: false, step: 'worktree', reason: err.message, code: err.code, path: err.path };
  if (err instanceof TaskRemovalFailed) {
    const { code, count, detail, path: where } = err.extra;
    if (err.step === 'branch') {
      return {
        ok: false,
        step: 'branch',
        reason: err.message,
        code: code === 'notAWorktree' ? undefined : code,
        branch: taskBranchName(taskId),
        count,
        detail,
      };
    }
    return { ok: false, step: 'worktree', reason: err.message, code: code === 'branchHasUnheldCommits' ? undefined : code, path: where, detail };
  }
  return { ok: false, step: 'worktree', reason: err instanceof Error ? err.message : String(err) };
}

/* The project's real path, or the path as given when it can't be resolved. */
function realPathOr(projectPath: string): string {
  try {
    return fs.realpathSync.native(projectPath);
  } catch {
    return projectPath;
  }
}

/* What keys a project's queue of removals: its repository, as repositoryKey
   names it, since the projects in one repository, such as a nested folder or
   a linked worktree, share one set of branches. The project's real path keys
   it when that lookup fails, so the removal still runs and answers. */
async function removalKey(projectPath: string): Promise<string> {
  try {
    return await repositoryKey(projectPath);
  } catch {
    return realPathOr(projectPath);
  }
}

/* Runs `run` once every removal queued before it in the same repository has
   settled. Two removals that overlap there would each check while the other
   task's branch still holds a commit both branches share, and then both
   branches would go, with that commit named nowhere. */
async function inRepositoryOrder<T>(projectPath: string, run: () => Promise<T>): Promise<T> {
  const key = await removalKey(projectPath);
  const result = (repositoryRemovals.get(key) ?? Promise.resolve()).then(run);
  const settled = result.then(() => undefined, () => undefined);
  repositoryRemovals.set(key, settled);
  void settled.then(() => {
    if (repositoryRemovals.get(key) === settled) repositoryRemovals.delete(key);
  });
  return result;
}

/* The worktree and branch a removal keeps when it stops before removing
   anything, as far as the confirmed work names them. */
function keptFolders(confirmed: TaskWork): { readonly worktree: string | null; readonly branch: string | null } {
  return { worktree: confirmed.worktree, branch: confirmed.branch };
}

/* Whether `branch` exists in the repository around `dir`, or null when git
   can't tell, as outside a repository. Git runs as coding-workspace.ts runs
   it: without this app's own variables, and without taking the index lock. */
function branchExists(dir: string, branch: string): Promise<boolean | null> {
  return new Promise((resolve) => {
    execFile('git', ['--no-optional-locks', 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: dir, env: sanitizedParentEnv() }, (err) => {
      /* --verify --quiet exits 1, with no message, when the ref doesn't exist. */
      if (!err) resolve(true);
      else resolve(err.code === 1 ? false : null);
    });
  });
}

/* The worktree and branch that stay, read from the disk: the task's folder
   when it is still there, and claude/<taskId> when it exists. Each read is
   best effort, and one that can't tell leaves its name out, so the answer
   never names a folder or a branch the task doesn't have. */
async function keptOnDisk(projectPath: string, taskId: string): Promise<{ readonly worktree?: string | null; readonly branch?: string | null }> {
  let folder: TaskFolder;
  try {
    folder = taskFolder(projectPath, taskId);
  } catch {
    /* A refused folder or task id names nothing. */
    return {};
  }
  const branch = taskBranchName(taskId);
  const exists = await branchExists(folder.projectPath, branch);
  return {
    worktree: folder.kind === 'worktree' ? folder.path : null,
    ...(exists === null ? {} : { branch: exists ? branch : null }),
  };
}

/* Removes the folder of repaired copies named for the task's worktree, the
   copies of the task's recorded sessions, and then the task's record. The
   worktree's folder holds only this task's copies, so it goes even when the
   record can't name them. All of these only help a later relaunch, so a
   failure to remove them never changes what the removal answers; the log
   says what failed. When the record can't be read, it stays, and so do the
   copies of a task that ran in the project folder. */
async function forgetSessions(taskId: string, projectPath: string): Promise<void> {
  const repaired = repairedDir();
  try {
    forgetRepairedFolder(repaired, taskWorktreePath(projectPath, taskId));
  } catch (err: any) {
    diagnostic('main.coding-terminal', 'WARNING', 'coding_terminal_repaired_copy_not_removed', "[coding-terminal] could not remove the repaired copies in a deleted task's folder", err?.message || err);
  }
  try {
    const file = sessionsFile();
    forgetRepairedTranscripts(repaired, readSessionIds(file)[taskId] ?? []);
    await forgetSessionId(file, taskId);
  } catch (err: any) {
    diagnostic('main.coding-terminal', 'WARNING', 'coding_terminal_session_ids_not_forgotten', "[coding-terminal] could not forget a deleted task's session ids", err?.message || err);
  }
}

async function removeStoppedTask(
  taskId: string,
  projectPath: string,
  confirmed: TaskWork | null,
  alsoDeleting: readonly string[],
): Promise<RemoveTaskResult> {
  if (confirmed) {
    const check = await checkTaskWork(projectPath, taskId, alsoDeleting);
    if (!check.ok) {
      return { ok: false, step: 'worktree', reason: check.reason, code: check.code, path: check.path, detail: check.detail, ...keptFolders(confirmed) };
    }
    const newWork = newWorkSince(confirmed, check.work);
    if (newWork) return { ok: false, step: 'newWork', newWork };
  }

  let result: RemoveTaskResult = { ok: true };
  try {
    /* Under a failed check the prompt named no commit, so a branch that holds
       one no other branch holds stays. */
    await removeTaskWorktree(projectPath, taskId, { keepUnheldBranch: confirmed === null, alsoDeleting });
  } catch (err) {
    const failed = failedRemoval(taskId, err);
    /* A removal that stopped at the worktree may have removed part of it,
       so the disk, not the check, says what stays. */
    result = failed.step === 'worktree' ? { ...failed, ...(await keptOnDisk(projectPath, taskId)) } : failed;
  }
  await forgetSessions(taskId, projectPath);
  return result;
}

/* Called once a Claude Code task's conversation is deleted. It stops the
   task's claude and waits for claude itself to exit, so nothing writes into
   the worktree any more; a claude that doesn't exit in time keeps the
   worktree and branch. `confirmed` is the work the delete prompt named: the
   worktree is checked again, and when that check fails or finds work the user
   didn't confirm, the worktree and branch stay. A null `confirmed` means the
   user deleted under a failed check: the worktree goes, and the branch stays
   when it holds a commit no other branch holds. `alsoDeleting` holds the
   other tasks of the same delete, whose branches don't count as holding a
   commit, as in the prompt's own check. Then it forgets the task's session
   ids. Removals in one repository run one at a time. It answers every
   outcome instead of throwing. */
export async function removeCodingTask(
  taskId: string,
  projectPath: string,
  confirmed: TaskWork | null,
  alsoDeleting: readonly string[] = [],
): Promise<RemoveTaskResult> {
  const { claudeExited } = await stopCodingTerminal(taskId);
  if (!claudeExited) {
    /* The confirmed work names what stays. Under a failed check, which
       named nothing, the disk does. */
    const kept = confirmed ? keptFolders(confirmed) : await keptOnDisk(projectPath, taskId);
    await forgetSessions(taskId, projectPath);
    return {
      ok: false,
      step: 'worktree',
      reason: "Claude Code didn't exit in time, so Cowork left everything in place.",
      code: 'stillRunning',
      ...kept,
    };
  }
  return inRepositoryOrder(projectPath, () => removeStoppedTask(taskId, projectPath, confirmed, alsoDeleting));
}
