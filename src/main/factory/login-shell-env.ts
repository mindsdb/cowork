/*
 * The environment a factory agent and its repository's setup commands run in:
 * the user's interactive login shell's whole environment, minus Cowork's own
 * variables.
 *
 * The read runs `$SHELL -ilc` the way primeLoginShellPath() in uv-paths.ts
 * reads PATH alone: an execFile timeout with SIGKILL, since an interactive
 * shell can ignore SIGTERM, and a race one second later in case even SIGKILL
 * is deferred. The shell's stdin is closed at once, so an rc file that reads
 * input or execs another shell ends the read instead of waiting for the kill.
 * The read waits 10 seconds where primeLoginShellPath() waits 3: a zsh with
 * plugins takes 2.5 seconds on an idle Mac and over 4 while test suites run.
 * A factory run starts it in the background at app ready
 * (initFactoryWorktrees() in worktrees.ts), so an agent's launch finds it done
 * or under way.
 *
 * The shell starts in the home folder, from desktop main's values of
 * shellLaunchNames() alone, so nothing main set on its own environment, such
 * as the uv tool folders applyChannelUvIsolation() in uv-paths.ts sets,
 * reaches the result. The command runs `/usr/bin/env -0` by its path, so an rc
 * file's alias or function named env can't stand in for it, between two
 * markers joined with `&&`, so the end marker prints only after env succeeded.
 * Whatever an rc file prints before or after stays out of the result, and a
 * value that holds a newline survives. fish 3 and later run the same command.
 * The result leaves out PWD, OLDPWD, SHLVL and _, which describe the shell
 * that printed them, not the folder a command later runs in.
 *
 * A successful read is cached. A failed read is a failure, never an empty
 * environment, and an output without PATH counts as one. A failed read is not
 * cached, so the next agent reads again: factoryAgentEnv() falls back to
 * desktop main's own values of shellLaunchNames(), filtered the same way, and
 * says that it fell back, so the caller can warn that the agent starts with a
 * plain environment. readLoginShellEnv({ fresh: true }) reads again, for a
 * caller that found a CLI missing from the cached PATH. While it runs, other
 * callers get the last successful read, or join the fresh read when no read
 * has succeeded. Reads rank by when they started. A read that succeeds becomes
 * the cached read unless a read started after it has already succeeded, so
 * when two overlapping reads both succeed, the one started later stays cached,
 * whichever ends first. A read that fails changes the cache only when it is
 * the read callers without `fresh` share: later callers then get the last
 * successful read, or read again when there is none. A caller that already
 * joined a read gets that read's result, a failure included.
 *
 * sanitizedParentEnv() in agent-env.ts removes the COWORK_ and MINDSHUB_
 * families and a factory dev run's own launch values, and folds names on
 * Windows. Factory agents run on macOS and Linux, so Windows reads report
 * `unsupported_platform` and fall back.
 */

import { execFile } from 'child_process';
import * as os from 'os';
import { sanitizedParentEnv } from '../agent-env';
import { userShell } from './user-shell';

const START_MARKER = '__cowork_login_env_start__';
const END_MARKER = '__cowork_login_env_end__';
const SHELL_TIMEOUT_MS = 10_000;
const HARD_TIMEOUT_MS = 11_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/* The variables the shell starts from, when desktop main has them: what macOS
   gives an app opened from Finder, plus SSH_AUTH_SOCK so git over SSH reaches
   the user's keys. PASSED_THROUGH in scripts/factory-dev.sh keeps the same list
   for a factory run's app, and login-shell-env.test.ts pins the two together. */
export const SHELL_LAUNCH_NAMES: readonly string[] = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'PATH', 'LANG', 'SSH_AUTH_SOCK'];

/* The variables that name the desktop session on Linux. A program finds the
   screen and the session bus through them, and xdg-open tells the desktop and
   its version from them (KDE_SESSION_VERSION on Plasma), so without them a
   vendor's sign-in opens no browser. macOS has no such variables. LINUX_SESSION in
   scripts/factory-dev.sh keeps the same list, pinned by the same test. */
export const LINUX_SESSION_NAMES: readonly string[] = [
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'KDE_SESSION_VERSION', 'XDG_DATA_DIRS', 'DBUS_SESSION_BUS_ADDRESS',
];

function shellLaunchNames(): readonly string[] {
  return process.platform === 'linux' ? [...SHELL_LAUNCH_NAMES, ...LINUX_SESSION_NAMES] : SHELL_LAUNCH_NAMES;
}

/* The shell's own state, which describes the shell that printed it. */
const SHELL_STATE_NAMES: ReadonlySet<string> = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

export type LoginShellFailureReason = 'unsupported_platform' | 'timed_out' | 'shell_failed' | 'no_output';

export interface LoginShellFailure {
  readonly reason: LoginShellFailureReason;
  /* The shell that ran, so a warning can name its rc file. */
  readonly shell: string;
  /* The exit code or signal when the shell failed, else null. */
  readonly detail: string | null;
}

/* A failed read also carries the startup file and line number, or null when it
   printed none, for the warning's Show the error. Only the launch warning
   shows it; nothing logs or stores it. */
export type LoginShellRead =
  | { readonly ok: true; readonly shell: string; readonly env: Record<string, string> }
  | ({ readonly ok: false; readonly stderr: string | null } & LoginShellFailure);

export interface FactoryAgentEnv {
  readonly env: Record<string, string>;
  /* Set when the shell read failed and env holds desktop main's own values of
     shellLaunchNames(), filtered. */
  readonly fallback: LoginShellFailure | null;
}

const READ_COMMAND = `printf '%s' '${START_MARKER}' && /usr/bin/env -0 && printf '%s' '${END_MARKER}'`;

/* The variables between the last start marker and the end marker after it,
   without the shell's own state. Null when a marker is missing, when the text
   between them is not `env -0` output, which ends every entry with a NUL, or
   when it holds no PATH. */
export function parseLoginShellOutput(stdout: string): Record<string, string> | null {
  const start = stdout.lastIndexOf(START_MARKER);
  if (start === -1) return null;
  const body = stdout.slice(start + START_MARKER.length);
  const end = body.indexOf(END_MARKER);
  if (end === -1) return null;
  const entries = body.slice(0, end);
  if (!entries.endsWith('\0')) return null;
  const env: Record<string, string> = {};
  for (const entry of entries.slice(0, -1).split('\0')) {
    const equals = entry.indexOf('=');
    if (equals <= 0) continue;
    const name = entry.slice(0, equals);
    if (SHELL_STATE_NAMES.has(name)) continue;
    env[name] = entry.slice(equals + 1);
  }
  return Object.hasOwn(env, 'PATH') ? env : null;
}

/* Desktop main's values of shellLaunchNames(). */
export function shellLaunchEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of shellLaunchNames()) {
    const value = parent[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/* Only a recognized startup filename and line number may leave main. The
   remainder can contain environment values expanded by shell tracing. */
export function shellErrorLocation(stderr: unknown): string | null {
  if (typeof stderr !== 'string') return null;
  const match = /(?:^|[\s/])(?:\.config\/fish\/)?(\.zshrc|\.zprofile|\.zshenv|\.bashrc|\.bash_profile|\.profile|\.cshrc|config\.fish):(?: line )?([1-9][0-9]{0,6})(?=:|\s|$)/m.exec(stderr);
  if (!match) return null;
  const file = match[1] === 'config.fish' ? '.config/fish/config.fish' : match[1];
  return `~/${file}:${match[2]}`;
}

function runShell(shell: string): Promise<LoginShellRead> {
  const probe = new Promise<LoginShellRead>((resolve) => {
    const child = execFile(
      shell,
      ['-ilc', READ_COMMAND],
      {
        cwd: os.homedir(),
        env: shellLaunchEnv(process.env),
        timeout: SHELL_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          const timedOut = error.killed === true || error.signal === 'SIGKILL';
          const detail = error.code !== undefined && error.code !== null ? String(error.code) : error.signal ?? null;
          resolve({ ok: false, reason: timedOut ? 'timed_out' : 'shell_failed', shell, detail, stderr: shellErrorLocation(stderr) });
          return;
        }
        const env = parseLoginShellOutput(String(stdout));
        resolve(env
          ? { ok: true, shell, env }
          : { ok: false, reason: 'no_output', shell, detail: null, stderr: shellErrorLocation(stderr) });
      },
    );
    child.stdin?.end();
  });
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  const hardTimeout = new Promise<LoginShellRead>((resolve) => {
    hardTimer = setTimeout(() => resolve({ ok: false, reason: 'timed_out', shell, detail: null, stderr: null }), HARD_TIMEOUT_MS);
    hardTimer.unref?.();
  });
  return Promise.race([probe, hardTimeout]).finally(() => clearTimeout(hardTimer));
}

/* The read callers without `fresh` share: the last successful one, or, while
   none has succeeded, the one started last until it fails. */
let cached: Promise<LoginShellRead> | null = null;
let lastSuccessful: Promise<LoginShellRead> | null = null;
/* `started` counts the reads started so far, which numbers each read in the
   order reads started. lastSuccessfulOrder is the number of the read in
   lastSuccessful, or 0 when there is none. */
let started = 0;
let lastSuccessfulOrder = 0;
/* resetLoginShellEnvCache() moves this on, so a read started before the reset
   changes nothing when it ends. */
let generation = 0;

export function readLoginShellEnv(options: { readonly fresh?: boolean } = {}): Promise<LoginShellRead> {
  if (cached && !options.fresh) return cached;
  const shell = userShell(process.env);
  const shellRead: Promise<LoginShellRead> = process.platform === 'win32'
    ? Promise.resolve({ ok: false, reason: 'unsupported_platform', shell, detail: null, stderr: null })
    : runShell(shell);
  const order = ++started;
  const readGeneration = generation;
  /* A read that succeeds becomes the last successful read and the cached one,
     unless a read started after it has already succeeded. A read that fails or
     throws hands later callers the last successful read only when it is the
     cached read. */
  const read = shellRead.then(
    (result) => {
      if (readGeneration !== generation) return result;
      if (result.ok && order > lastSuccessfulOrder) {
        lastSuccessful = read;
        lastSuccessfulOrder = order;
        cached = read;
      } else if (!result.ok && cached === read) {
        cached = lastSuccessful;
      }
      return result;
    },
    (error: unknown) => {
      if (readGeneration === generation && cached === read) cached = lastSuccessful;
      throw error;
    },
  );
  /* Callers that don't ask for a fresh read join this one only while no read
     has succeeded. Once one has, a failed fresh read reaches its own caller
     alone. */
  if (!lastSuccessful) cached = read;
  return read;
}

function definedValues(env: NodeJS.ProcessEnv): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) values[name] = value;
  }
  return values;
}

export async function factoryAgentEnv(options: { readonly fresh?: boolean } = {}): Promise<FactoryAgentEnv> {
  const read = await readLoginShellEnv(options);
  if (read.ok) return { env: definedValues(sanitizedParentEnv(read.env)), fallback: null };
  const { reason, shell, detail } = read;
  return { env: definedValues(sanitizedParentEnv(shellLaunchEnv(process.env))), fallback: { reason, shell, detail } };
}

export function resetLoginShellEnvCache(): void {
  generation += 1;
  cached = null;
  lastSuccessful = null;
  lastSuccessfulOrder = 0;
}
