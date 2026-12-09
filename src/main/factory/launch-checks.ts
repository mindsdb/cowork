/*
 * The checks before a Claude Code or Codex agent launches (LaunchCheck in
 * src/shared/factory-launch-checks.ts). Desktop main runs them when the Start
 * box or the next-agent ask opens, so their lines show before the go, and
 * again at the go, whose `claude --version` or `codex --version` read is the
 * session record's harness_version.
 *
 * The preflight builds the tab's environment from the login shell read
 * (launch-env.ts) and looks for the harness's CLI on its PATH (claude-cli.ts).
 * When it is missing after a good read, it reads the shell again, fresh,
 * since the read is cached and the user may have installed Claude Code or
 * changed PATH since. It does so at the box's open as well as at the go,
 * because the refusal keeps Start off, so a go never comes to read again. A
 * failed read isn't cached, so it was already fresh.
 *
 * A missing cowork-hook is reinstalled here in the form that keeps a running
 * hook relay (reinstallHookShim() in hook-relay.ts). The sidecar validates
 * and repairs cowork-mcp before this check reports whether it is available.
 *
 * `launch` holds the user's own credentials in the tab's environment. It
 * stays in desktop main: only `checks` and `harnessVersion` reach the window,
 * and nothing here logs or stores the environment.
 */

import { lstatSync } from 'fs';
import { basename, join } from 'path';
import { diagnostic } from '../../shared/diagnostics';
import type { LaunchCheck, ShellReadFailedDetail, ShimHelper } from '../../shared/factory-launch-checks';
import { CLAUDE_CODE_INBOX_ANSWERS_VERSION, type HostedHarness } from '../../shared/factory-contract';
import { isOlderVersion, MIN_RECORDED_CODEX_VERSION } from '../../shared/factory-cli';
import { envKey } from '../coding-resume';
import {
  CLAUDE_CODE_FULL_RECORDS_VERSION,
  type ClaudeVersionRead,
  claudeCodeAtLeast,
  findOnTabPath,
  readClaudeVersion,
  readCodexVersion,
} from './claude-cli';
import { reinstallHookShim } from './hook-relay';
import { buildTabEnv, type TabEnv, type TabEnvOptions } from './launch-env';
import { type LoginShellRead, readLoginShellEnv, shellErrorLocation } from './login-shell-env';

export interface LaunchPreflight {
  readonly checks: readonly LaunchCheck[];
  /* The version the harness's `--version` printed, or null when there is no
     CLI or no version. The go records it as the session's harness_version. */
  readonly harnessVersion: string | null;
  /* What the go launches with, or null when the CLI is missing. claudePath
     is the pty host's name for the program: `codex` on a Codex tab. */
  readonly launch: { readonly claudePath: string; readonly tabEnv: TabEnv } | null;
}

export interface LaunchPreflightDeps {
  /* The account's Cowork home, whose bin folder holds cowork-hook and
     cowork-mcp: activeAccountDataRoot() in server-process.ts. */
  readonly coworkHome: string;
  /* Whether the sidecar this app spawned passed its health check and still
     runs: isServerRunning() in server-process.ts. */
  readonly sidecarHealthy: () => boolean;
  readonly readShell?: (options: { readonly fresh?: boolean }) => Promise<LoginShellRead>;
  readonly envOptions?: TabEnvOptions;
  readonly findClaude?: (env: Readonly<Record<string, string>>) => string | null;
  readonly readVersion?: (claudePath: string, env: Readonly<Record<string, string>>) => Promise<ClaudeVersionRead>;
  readonly findCodex?: (env: Readonly<Record<string, string>>) => string | null;
  readonly readCodexVersion?: (codexPath: string, env: Readonly<Record<string, string>>) => Promise<ClaudeVersionRead>;
  /* Whether `file` is an installed helper. */
  readonly helperInstalled?: (file: string) => boolean;
  readonly repairMcpShim?: () => Promise<boolean>;
  readonly reinstallHookShim?: (coworkHome: string) => void;
}

/* The startup file a failed read's warning names. */
export function shellStartupFile(shell: string): string | null {
  switch (basename(shell)) {
    case 'zsh': return '~/.zshrc';
    case 'bash': return '~/.bash_profile';
    case 'fish': return '~/.config/fish/config.fish';
    case 'sh':
    case 'dash':
    case 'ksh': return '~/.profile';
    case 'tcsh':
    case 'csh': return '~/.cshrc';
    default: return null;
  }
}

function shellReadFailed(tabEnv: Extract<TabEnv, { source: 'fallback' }>): LaunchCheck {
  const { reason, shell, detail } = tabEnv.failure;
  const failure: ShellReadFailedDetail = { reason, shell, shellFile: shellStartupFile(shell), exit: detail, stderr: shellErrorLocation(tabEnv.stderr) };
  return { code: 'shell_read_failed', level: 'warning', detail: failure };
}

function codexVersionChecks(version: ClaudeVersionRead): LaunchCheck[] {
  if (version.ok && !isOlderVersion(version.version, MIN_RECORDED_CODEX_VERSION)) return [];
  return [{ code: 'codex_below_minimum', level: 'warning', detail: { version: version.ok ? version.version : null } }];
}

function versionChecks(version: ClaudeVersionRead): LaunchCheck[] {
  if (!version.ok) return [{ code: 'claude_version_unread', level: 'warning', detail: { reason: version.reason } }];
  const checks: LaunchCheck[] = [];
  if (!claudeCodeAtLeast(version.version, CLAUDE_CODE_INBOX_ANSWERS_VERSION)) {
    checks.push({ code: 'claude_below_2_1_337', level: 'warning', detail: { version: version.version } });
  }
  if (!claudeCodeAtLeast(version.version, CLAUDE_CODE_FULL_RECORDS_VERSION)) {
    checks.push({ code: 'claude_below_2_1_310', level: 'warning', detail: { version: version.version } });
  }
  return checks;
}

/* Claude Code reads the name exactly on macOS, through envKey()'s match. An
   empty value sets no effort. */
function exportsEffort(env: Readonly<Record<string, string>>): boolean {
  const key = envKey(env, 'CLAUDE_CODE_EFFORT_LEVEL');
  return key !== undefined && env[key].trim() !== '';
}

function isInstalledHelper(file: string): boolean {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat !== undefined && stat.isFile() && (stat.mode & 0o100) !== 0;
}

/* The helpers still missing after cowork-hook's reinstall. A helper Cowork
   can't look at counts as missing, so cowork-hook is installed again, and
   installHookShim() refuses a bin folder another account owns or can write. */
async function missingHelpers(deps: LaunchPreflightDeps): Promise<ShimHelper[]> {
  const installed = (name: ShimHelper): boolean => {
    try {
      return (deps.helperInstalled ?? isInstalledHelper)(join(deps.coworkHome, 'bin', name));
    } catch {
      return false;
    }
  };
  const missing: ShimHelper[] = [];
  if (!installed('cowork-hook')) {
    try {
      (deps.reinstallHookShim ?? reinstallHookShim)(deps.coworkHome);
    } catch (error) {
      diagnostic('main.factory.launch-checks', 'WARNING', 'factory_hook_reinstall_failed', 'Could not reinstall cowork-hook before a launch', error);
    }
    if (!installed('cowork-hook')) missing.push('cowork-hook');
  }
  try {
    if (!(await deps.repairMcpShim?.())) missing.push('cowork-mcp');
  } catch {
    missing.push('cowork-mcp');
  }
  return missing;
}

export async function runLaunchPreflight(deps: LaunchPreflightDeps, harness: HostedHarness = 'claude_code'): Promise<LaunchPreflight> {
  const readShell = deps.readShell ?? readLoginShellEnv;
  const codex = harness === 'codex_tab';
  const findCli = codex ? deps.findCodex ?? ((env) => findOnTabPath('codex', env)) : deps.findClaude ?? ((env) => findOnTabPath('claude', env));
  const readVersion = codex ? deps.readCodexVersion ?? readCodexVersion : deps.readVersion ?? readClaudeVersion;

  let read = await readShell({});
  let tabEnv = buildTabEnv(read, deps.envOptions);
  let cliPath = findCli(tabEnv.env);
  if (!cliPath && read.ok) {
    read = await readShell({ fresh: true });
    tabEnv = buildTabEnv(read, deps.envOptions);
    cliPath = findCli(tabEnv.env);
  }
  const version = cliPath ? await readVersion(cliPath, tabEnv.env) : null;

  const checks: LaunchCheck[] = [];
  if (!cliPath) checks.push(codex ? { code: 'codex_missing', level: 'refusal' } : { code: 'cli_missing', level: 'refusal' });
  if (!deps.sidecarHealthy()) checks.push({ code: 'sidecar_waiting', level: 'wait' });
  if (tabEnv.source === 'fallback') checks.push(shellReadFailed(tabEnv));
  if (version) checks.push(...(codex ? codexVersionChecks(version) : versionChecks(version)));
  /* CLAUDE_CODE_EFFORT_LEVEL is Claude Code's alone. */
  if (!codex && exportsEffort(tabEnv.env)) checks.push({ code: 'effort_env_exported', level: 'warning' });
  const helpers = await missingHelpers(deps);
  if (helpers.length) checks.push({ code: 'shim_missing', level: 'warning', detail: { helpers } });

  return {
    checks,
    harnessVersion: version?.ok ? version.version : null,
    launch: cliPath ? { claudePath: cliPath, tabEnv } : null,
  };
}
