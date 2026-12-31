// Shared uv / path / version helpers used by installer, server-updater,
// and server-process. Single source of truth — no more copy-paste.

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { diagnostic } from '../shared/diagnostics';
import { parseInstalledVersion } from './update-logic';
import { coworkHome, buildKind } from './cowork-home';

// PyO3 (used by pywinpty on Windows) doesn't support 3.14 yet.
// Keep in sync with cowork-server requires-python. PYTHON_RANGE and the
// interpreter check below are derived from the same bounds so they can't drift.
export const PYTHON_MIN: readonly [number, number] = [3, 12];
export const PYTHON_MAX_EXCL: readonly [number, number] = [3, 14];
export const PYTHON_RANGE = `>=${PYTHON_MIN[0]}.${PYTHON_MIN[1]},<${PYTHON_MAX_EXCL[0]}.${PYTHON_MAX_EXCL[1]}`;

/** True when a `major.minor` interpreter satisfies PYTHON_RANGE. */
export function isSupportedPython(major: number, minor: number): boolean {
  const geMin = major > PYTHON_MIN[0] || (major === PYTHON_MIN[0] && minor >= PYTHON_MIN[1]);
  const ltMax = major < PYTHON_MAX_EXCL[0] || (major === PYTHON_MAX_EXCL[0] && minor < PYTHON_MAX_EXCL[1]);
  return geMin && ltMax;
}

export function getLocalBin(): string {
  return path.join(os.homedir(), '.local', 'bin');
}

// Per-channel uv tool isolation. Build kinds used to share one `uv tool install`ed
// cowork-server in ~/.local/bin, so whichever kind installed last won — a stable
// build could leave prod pointed at a staging-branch binary. Give each non-prod
// channel its own uv tool/bin dir under its data home; prod keeps the historical
// global location, so (like COWORK_HOME) prod stays byte-for-byte unchanged.
export function coworkUvToolDir(): string {
  return path.join(coworkHome(), 'uv', 'tools');
}

export function coworkUvBinDir(): string {
  return path.join(coworkHome(), 'uv', 'bin');
}

/** Point uv at this channel's isolated tool dir/bin dir by exporting the env
 *  vars uv honors (UV_TOOL_DIR / UV_TOOL_BIN_DIR). Must run before any uv
 *  invocation (installer, updater, version probe). No-op for prod and when the
 *  caller has already pinned the vars. Idempotent. */
export function applyChannelUvIsolation(): void {
  if (buildKind() === 'prod') return;
  if (!process.env.UV_TOOL_DIR) process.env.UV_TOOL_DIR = coworkUvToolDir();
  if (!process.env.UV_TOOL_BIN_DIR) process.env.UV_TOOL_BIN_DIR = coworkUvBinDir();
}

// undefined = not yet primed, null = primed but unavailable (win32, or the
// spawn failed/timed out), string = the resolved login-shell PATH.
let cachedLoginShellPath: string | null | undefined;

// Precedes the printed PATH so we can find our own output regardless of what
// an rc file prints before OR after it (banners, async job-control lines).
const SHELL_PATH_MARKER = '__cowork_shell_path__';

/** Resolve the user's real login-shell PATH once, so getEnvPath() can see
 *  any package manager's bin dir without a hardcoded list. Never throws;
 *  a failure or timeout just leaves getEnvPath() at its prior behavior. */
export function primeLoginShellPath(): Promise<void> {
  if (cachedLoginShellPath !== undefined) return Promise.resolve();
  if (process.platform === 'win32') {
    cachedLoginShellPath = null;
    return Promise.resolve();
  }
  const shell = process.env.SHELL || '/bin/sh';
  // fish's $PATH is a list variable — plain interpolation space-joins it,
  // so it needs `string join :` where every other shell just uses "$PATH".
  const cmd = path.basename(shell) === 'fish'
    ? `echo "${SHELL_PATH_MARKER}"(string join : $PATH)`
    : `echo "${SHELL_PATH_MARKER}$PATH"`;
  const probe = new Promise<void>((resolve) => {
    // SIGKILL, not the execFile default SIGTERM: an interactive shell (-i)
    // can ignore SIGTERM outright, and one blocked reading stdin (an rc
    // file's `read`, a first-run wizard) then never exits — confirmed to
    // hang the default SIGTERM timeout indefinitely.
    execFile(shell, ['-ilc', cmd], { timeout: 3000, killSignal: 'SIGKILL' }, (err, stdout) => {
      if (err) {
        cachedLoginShellPath = null;
        resolve();
        return;
      }
      const out = String(stdout);
      const idx = out.lastIndexOf(SHELL_PATH_MARKER);
      const value = idx === -1 ? '' : out.slice(idx + SHELL_PATH_MARKER.length).split('\n')[0].trim();
      cachedLoginShellPath = value || null;
      resolve();
    });
  });
  // Belt-and-suspenders: even SIGKILL can be deferred by an uninterruptible
  // kernel sleep (a hung NFS/network-mount syscall). This gates app startup,
  // so resolution must never depend on the child actually dying.
  const hardTimeout = new Promise<void>((resolve) => {
    setTimeout(() => {
      if (cachedLoginShellPath === undefined) cachedLoginShellPath = null;
      resolve();
    }, 4000);
  });
  return Promise.race([probe, hardTimeout]);
}

export function resetLoginShellPathCache(): void {
  cachedLoginShellPath = undefined;
}

export function getEnvPath(): string {
  const localBin = getLocalBin();
  const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
  const currentPath = process.env.PATH || '';
  // Include the per-channel uv bin dir (where a non-prod build's cowork-server
  // shim lives) so anything resolving the binary by name finds this channel's.
  // EXTRA_UV_BIN_DIRS goes LAST: it's a fallback for known package managers,
  // not a preference — this PATH governs every subprocess cowork-server
  // spawns, so a user's own ordering (pyenv shims ahead of Homebrew, say)
  // must not be shadowed by it.
  const extraDirs = process.platform === 'win32' ? [] : EXTRA_UV_BIN_DIRS;
  const shellPath = cachedLoginShellPath ? [cachedLoginShellPath] : [];
  const parts = [localBin, cargoBin, ...shellPath, currentPath, ...extraDirs];
  if (process.env.UV_TOOL_BIN_DIR) parts.unshift(process.env.UV_TOOL_BIN_DIR);
  return parts.join(path.delimiter);
}

/** A uv overrides file and the env fragment (`{ UV_OVERRIDE }`) that points
 *  uv at it. `remove` deletes the file's folder; callers run it once uv has
 *  exited. */
export interface UvOverrides {
  env: NodeJS.ProcessEnv;
  remove(): void;
}

/** Materialize uv dependency overrides into a temp requirements file. Overrides
 *  let us repoint a single `[tool.uv.sources]` pin (anton-agent) at another ref
 *  without uv's version-gated `--no-sources-package` flag, which older uv
 *  builds reject. With no overrides the env is `{}`, so callers can spread it
 *  unconditionally into the install env.
 *
 *  On Linux os.tmpdir() is the shared /tmp, where another account could create
 *  a fixed name first. The file therefore goes in a fresh folder from mkdtemp,
 *  which only this user can enter, and is created there exclusively at 0600. */
export function writeUvOverrides(overrides: string[]): UvOverrides {
  if (!overrides.length) return { env: {}, remove: () => {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-uv-'));
  const remove = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      diagnostic("main.uv-paths", "WARNING", "uv_paths_could_not_remove_the_uv_overrides_folder", '[uv-paths] could not remove the uv overrides folder', err);
    }
  };
  const file = path.join(dir, 'overrides.txt');
  try {
    fs.writeFileSync(file, overrides.join('\n') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (err) {
    remove();
    throw err;
  }
  return { env: { UV_OVERRIDE: file }, remove };
}

export function getCoworkServerBinary(): string {
  const ext = process.platform === 'win32' ? '.exe' : '';
  // Honor the per-channel bin dir when isolation is active (non-prod); falls
  // back to the historical ~/.local/bin for prod and when unset (e.g. tests).
  const binDir = process.env.UV_TOOL_BIN_DIR || getLocalBin();
  return path.join(binDir, `cowork-server${ext}`);
}

/** Candidate locations for the installed cowork-server binary, first-existing
 *  wins (see server-process.getCoworkServerBin). The global `%LOCALAPPDATA%\bin`
 *  Windows fallback predates per-channel isolation and is PROD-ONLY: a non-prod
 *  channel with a missing binary must reinstall into its own bin dir, not adopt
 *  a binary another channel (or an old global install) left behind — likely built
 *  from the wrong branch, reintroducing the drift ENG-676 removes. `platform`/
 *  `localAppData` are params only so the Windows branch is testable from any OS. */
export function coworkServerBinCandidates(
  platform: string = process.platform,
  localAppData: string | undefined = process.env.LOCALAPPDATA,
): string[] {
  const candidates = [getCoworkServerBinary()];
  if (buildKind() === 'prod' && platform === 'win32' && localAppData) {
    candidates.push(path.join(localAppData, 'bin', 'cowork-server.exe'));
  }
  return candidates;
}

function getUvBinary(): string {
  const ext = process.platform === 'win32' ? '.exe' : '';
  return path.join(getLocalBin(), `uv${ext}`);
}

// Package-manager bin dirs a GUI-launched parent's inherited PATH may miss.
// Checked on every non-Windows platform; harmless if the "wrong" OS's dir
// doesn't exist. Keep in sync with anton's _find_uv().
const EXTRA_UV_BIN_DIRS = [
  '/opt/homebrew/bin', // Homebrew, Apple Silicon
  '/usr/local/bin', // Homebrew, Intel Mac
  '/opt/local/bin', // MacPorts
  '/home/linuxbrew/.linuxbrew/bin', // Linuxbrew
];

/** Locate uv on disk — checks ~/.local/bin, ~/.cargo/bin, then common
 *  package-manager locations. */
export function findUv(): string | null {
  const explicit = getUvBinary();
  if (fs.existsSync(explicit)) return explicit;

  if (process.platform === 'win32') {
    const scoopCandidate = path.join(os.homedir(), 'scoop', 'shims', 'uv.exe');
    if (fs.existsSync(scoopCandidate)) return scoopCandidate;
    if (process.env.LOCALAPPDATA) {
      const winCandidate = path.join(process.env.LOCALAPPDATA, 'bin', 'uv.exe');
      if (fs.existsSync(winCandidate)) return winCandidate;
      const wingetCandidate = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'uv.exe');
      if (fs.existsSync(wingetCandidate)) return wingetCandidate;
    }
  }

  const cargoBin = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv');
  if (fs.existsSync(cargoBin)) return cargoBin;

  if (process.platform !== 'win32') {
    for (const dir of EXTRA_UV_BIN_DIRS) {
      const p = path.join(dir, 'uv');
      if (fs.existsSync(p)) return p;
    }
  }

  return null;
}

/** Resolve a command on the augmented PATH. Returns the first resolved
 *  location (null when absent, and when the lookup itself fails, which
 *  lookUpOnPath tells apart) so callers can log WHICH binary a machine
 *  uses — e.g. a preinstalled uv from winget/scoop/pip living outside the
 *  dirs findUv probes.
 *
 *  POSIX uses the `command -v` shell builtin rather than the `which`
 *  binary: `which` is a separate package (debianutils on Debian) that
 *  isn't guaranteed present on a minimal install, and its own absence
 *  (ENOENT) would be indistinguishable from `cmd` itself being absent —
 *  silently reporting git/uv/cowork-server as missing and aborting
 *  first-run on a machine that actually has them on PATH. A shell builtin
 *  can't ENOENT that way. */
export async function findOnPath(cmd: string): Promise<string | null> {
  const found = await lookUpOnPath(cmd);
  return found.kind === 'found' ? found.path : null;
}

/* What one PATH lookup found. `not_found`: the lookup ran and the command
   isn't on PATH. `failed`: the lookup itself didn't run to an answer, such as
   a spawn error (EAGAIN, EMFILE) or a signal, so whether the command is there
   is unknown. */
export type PathLookup =
  | { kind: 'found'; path: string }
  | { kind: 'not_found' }
  | { kind: 'failed' };

/* What a finished `command -v` or `where` run says. The lookup exits non-zero
   when the command isn't there, and execFile then hands back an error whose
   `code` is that exit status, a number. Any other error never ran the lookup
   to its end: a spawn error carries an errno name such as 'EAGAIN' as its
   `code`, and a killed run carries a null `code`. */
export function pathLookupFromRun(err: unknown, stdout: string): PathLookup {
  if (err) {
    return typeof (err as { code?: unknown }).code === 'number' ? { kind: 'not_found' } : { kind: 'failed' };
  }
  const first = String(stdout).split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return first ? { kind: 'found', path: first } : { kind: 'not_found' };
}

/** findOnPath's lookup, telling "not on PATH" apart from "the lookup failed". */
export function lookUpOnPath(cmd: string): Promise<PathLookup> {
  return new Promise((resolve) => {
    const env = { ...process.env, PATH: getEnvPath() };
    const resolveRun = (err: unknown, stdout: string) => resolve(pathLookupFromRun(err, stdout));
    if (process.platform === 'win32') {
      execFile('where', [cmd], { env }, resolveRun);
      return;
    }
    // `--` becomes $0, cmd becomes $1 — avoids interpolating cmd into the
    // shell script string, regardless of what it contains.
    execFile('/bin/sh', ['-c', 'command -v "$1"', '--', cmd], { env }, resolveRun);
  });
}

/** uv wherever it can be found: the probed locations first (what the
 *  installer itself lays down), then PATH. Shared by the installer and the
 *  updater so first-install and update/repair agree on which uv a machine
 *  uses. Null only when uv is genuinely absent. */
export async function resolveUv(): Promise<string | null> {
  return findUv() ?? await findOnPath('uv');
}

// Pure version comparison lives in update-logic.ts (fully unit-tested,
// coverage-locked at 100%); re-exported here so uv-paths stays the one-stop
// import for uv-related helpers.
export { compareVersions } from './update-logic';

// One `uv tool list` right after `uv tool install` can come back empty or
// late on a slow machine (seen on a fresh Windows VM: the first-run verify
// step reported "version could not be determined" although the very next
// listing answered in under a second). A second look a moment later is cheap
// and turns that into a non-event; a machine where uv really is broken still
// reports null, just two seconds later.
const VERSION_PROBE_ATTEMPTS = 2;
const VERSION_PROBE_RETRY_DELAY_MS = 2000;

/** The installed cowork-server version, or why `uv tool list` gave none. */
export type InstalledVersionProbe =
  | { version: string }
  | { version: null; reason: string };

function probeInstalledVersion(uvBin: string): Promise<InstalledVersionProbe> {
  return new Promise((resolve) => {
    // NO_COLOR: a forced-color env (concurrently sets FORCE_COLOR in dev)
    // makes uv emit ANSI codes that break the parser's anchored regex.
    const env = { ...process.env, PATH: getEnvPath(), NO_COLOR: '1' };
    execFile(uvBin, ['tool', 'list'], { env, timeout: 10000 }, (err, stdout, stderr) => {
      if (err) {
        // uv's own first line says what it refused, e.g. a folder in the
        // tool dir that it cannot read as a tool. Without stderr (a timeout
        // kill), take the first line of Node's `Command failed: <cmd>` message.
        const said = String(stderr || err.message).split('\n').map((line) => line.trim()).find(Boolean);
        resolve({ version: null, reason: `uv tool list failed: ${said}` });
        return;
      }
      const version = parseInstalledVersion(stdout);
      resolve(version ? { version } : { version: null, reason: 'uv tool list does not list cowork-server' });
    });
  });
}

/** Read the installed cowork-server version from `uv tool list`, keeping
 *  uv's reason when it has none so a failed check can say why. */
export async function inspectInstalledVersion(uv?: string): Promise<InstalledVersionProbe> {
  // resolveUv covers uv installed via winget/scoop/pip, which lives outside
  // every probed dir but still resolves on PATH. Without the fallback the
  // post-install verification reported "binary not found" for a perfectly
  // good install.
  const uvBin = uv ?? await resolveUv();
  if (!uvBin) return { version: null, reason: 'uv was not found' };
  for (let attempt = 1; ; attempt += 1) {
    const probe = await probeInstalledVersion(uvBin);
    if (probe.version !== null || attempt >= VERSION_PROBE_ATTEMPTS) return probe;
    await new Promise((resolve) => setTimeout(resolve, VERSION_PROBE_RETRY_DELAY_MS));
  }
}

/** Get the installed cowork-server version from `uv tool list`. */
export async function getInstalledVersion(uv?: string): Promise<string | null> {
  return (await inspectInstalledVersion(uv)).version;
}
