/*
 * The user's own `claude` or `codex`, as an agent's tab will run it: found on the tab
 * environment's PATH (launch-env.ts) and asked for its version, so the
 * preflight (launch-checks.ts) can refuse a missing CLI and warn about an old
 * one, the launch can leave out what an old one rejects, and the session
 * record keeps the version as harness_version.
 *
 * The lookup walks PATH itself, with no shell, and takes the first entry that
 * holds `claude` as an executable regular file, links followed, as execvp()
 * does. It skips empty and relative entries, which name a file in whatever
 * folder a process runs in, such as a repository's own `claude`. An entry it
 * can't search counts as not holding `claude`, as it does for a shell.
 *
 * The version comes from `<path> --version`, run with execFile in the tab's
 * environment, from the home folder, with stdin closed and a 10-second
 * timeout that ends in SIGKILL. The launch preflight only reads versions. The
 * harness menu checks personal CLI sign-ins separately in personal-harness-sign-in.ts.
 */

import { execFile } from 'child_process';
import { accessSync, constants, statSync } from 'fs';
import { homedir } from 'os';
import { delimiter, isAbsolute, join } from 'path';
import { isOlderVersion } from '../coding-mode';
import { envKey } from '../coding-resume';
import type { ClaudeVersionFailureReason } from '../../shared/factory-launch-checks';

/* The oldest Claude Code with the PostModelSwitch hook event. Below it the
   launch leaves that hook out of settings.json. */
export const CLAUDE_CODE_POST_MODEL_SWITCH_VERSION = '2.1.251';
/* The oldest Claude Code whose Interrupt hook event Cowork has seen fire, at
   the user's Esc or Ctrl+C that stops a turn and fires no Stop. Below it the
   launch leaves that hook out of settings.json. */
export const CLAUDE_CODE_INTERRUPT_HOOK_VERSION = '2.1.337';
/* The oldest Claude Code whose telemetry carries subagent ids. */
export const CLAUDE_CODE_FULL_RECORDS_VERSION = '2.1.310';

const VERSION_TIMEOUT_MS = 10_000;
const VERSION_OUTPUT_BYTES = 64 * 1024;

/* What `claude --version` or `codex --version` gave in the tab's environment. */
export type TabCliVersionRead =
  | { readonly ok: true; readonly version: string }
  /* `detail` is the exit code or signal of a run that failed, else null. */
  | { readonly ok: false; readonly reason: ClaudeVersionFailureReason; readonly detail: string | null };

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/* The path of the first `name` on `env`'s PATH, or null. */
export function findOnTabPath(
  name: 'claude' | 'codex',
  env: Readonly<Record<string, string>>,
  isExecutable: (file: string) => boolean = isExecutableFile,
): string | null {
  const key = envKey(env, 'PATH');
  for (const dir of (key ? env[key] : '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

export function findClaudeOnPath(
  env: Readonly<Record<string, string>>,
  isExecutable: (file: string) => boolean = isExecutableFile,
): string | null {
  return findOnTabPath('claude', env, isExecutable);
}

/* "2.1.335" from "2.1.335 (Claude Code)", or null for anything else. The
   same parse as claudeCodeVersion() in coding-mode.ts, which runs on this
   app's own PATH and gives one null for every failure. */
export function parseClaudeCodeVersion(stdout: string): string | null {
  const match = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(stdout);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

/* Codex prints a name before its version, as in "codex-cli 0.175.0", so this
   takes the first x.y.z anywhere on the first line, with the prerelease
   suffix that follows it, as in "0.173.0-alpha.1". The record keeps what
   Codex printed, and isOlderVersion() reads a prerelease as older than its
   release. The suffix is cut at 32 characters, which keeps the version inside
   the go body's harness_version bound (HarnessVersionText in cowork-server's
   cowork/factory/contract.py). */
export function codexVersionFromOutput(stdout: string): string | null {
  const match = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?/.exec(stdout.split(/\r?\n/, 1)[0] ?? '');
  return match ? match[0] : null;
}

export function readClaudeVersion(
  claudePath: string,
  env: Readonly<Record<string, string>>,
  cwd: string = homedir(),
): Promise<TabCliVersionRead> {
  return readTabCliVersion(claudePath, env, parseClaudeCodeVersion, cwd);
}

export function readCodexVersion(
  codexPath: string,
  env: Readonly<Record<string, string>>,
  cwd: string = homedir(),
): Promise<TabCliVersionRead> {
  return readTabCliVersion(codexPath, env, codexVersionFromOutput, cwd);
}

function readTabCliVersion(
  cliPath: string,
  env: Readonly<Record<string, string>>,
  parse: (stdout: string) => string | null,
  cwd: string,
): Promise<TabCliVersionRead> {
  return new Promise((resolve) => {
    const child = execFile(
      cliPath,
      ['--version'],
      { env, cwd, timeout: VERSION_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: VERSION_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout) => {
        if (error) {
          const timedOut = error.killed === true || error.signal === 'SIGKILL';
          const detail = error.code !== undefined && error.code !== null ? String(error.code) : error.signal ?? null;
          resolve({ ok: false, reason: timedOut ? 'timed_out' : 'failed', detail });
          return;
        }
        const version = parse(String(stdout));
        resolve(version ? { ok: true, version } : { ok: false, reason: 'unrecognized', detail: null });
      },
    );
    child.stdin?.end();
  });
}

/* Whether Claude Code `version` is `minimum` or newer. */
export function claudeCodeAtLeast(version: string, minimum: string): boolean {
  return !isOlderVersion(version, minimum);
}
