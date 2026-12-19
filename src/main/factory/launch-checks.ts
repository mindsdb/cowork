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
 * failed read isn't cached, so it was already fresh. A caller that passes
 * `fresh` gets a fresh read from the start: the launcher does, for a go or
 * a relaunch after its Library folder check stopped a launch, since the
 * user moves the config folder in the shell's startup file (launcher.ts).
 *
 * A missing cowork-hook is reinstalled here in the form that keeps a running
 * hook relay (reinstallHookShim() in hook-relay.ts). The sidecar validates
 * and repairs cowork-mcp and cowork-mail at the same account-local endpoint.
 *
 * `launch` holds the user's own credentials in the tab's environment. It
 * stays in desktop main: only `checks` and `harnessVersion` reach the window,
 * and nothing here logs or stores the environment.
 */

import { lstatSync } from 'fs';
import { basename, join } from 'path';
import { diagnostic } from '../../shared/diagnostics';
import type { LaunchCheck, LaunchCheckContext, ShellReadFailedDetail, ShimHelper } from '../../shared/factory-launch-checks';
import { CLAUDE_CODE_INBOX_ANSWERS_VERSION, type HostedHarness, type SideloadAnswer } from '../../shared/factory-contract';
import { isOlderVersion, MIN_RECORDED_CODEX_VERSION } from '../../shared/factory-cli';
import { writesCode } from '../../shared/factory-worktree';
import { envKey } from '../coding-resume';
import {
  CLAUDE_CODE_FULL_RECORDS_VERSION,
  claudeCodeAtLeast,
  findOnTabPath,
  readClaudeVersion,
  readCodexVersion,
  type TabCliVersionRead,
} from './claude-cli';
import { reinstallHookShim } from './hook-relay';
import { buildTabEnv, type TabEnv, type TabEnvOptions } from './launch-env';
import { type LoginShellRead, readLoginShellEnv, shellErrorLocation } from './login-shell-env';

export interface LaunchPreflight {
  readonly checks: readonly LaunchCheck[];
  /* The version the harness's `--version` printed, or null when there is no
     CLI or no version. The go records it as the session's harness_version. */
  readonly harnessVersion: string | null;
  /* What the go launches with, or null when the CLI is missing: the path of
     the harness's `claude` or `codex`, and the tab's environment. */
  readonly launch: { readonly cliPath: string; readonly tabEnv: TabEnv } | null;
}

/* How a preflight reads the login shell (readLoginShellEnv() in
   login-shell-env.ts): `fresh` reads it again rather than taking the
   cached read. */
export interface ShellRead {
  readonly fresh?: boolean;
}

export interface LaunchPreflightDeps {
  /* The account's Cowork home, whose bin folder holds cowork-hook and
     cowork-mcp: activeAccountDataRoot() in server-process.ts. */
  readonly coworkHome: string;
  /* Whether the sidecar this app spawned passed its health check and still
     runs: isServerRunning() in server-process.ts. */
  readonly sidecarHealthy: () => boolean;
  readonly readShell?: (options: ShellRead) => Promise<LoginShellRead>;
  readonly envOptions?: TabEnvOptions;
  readonly findClaude?: (env: Readonly<Record<string, string>>) => string | null;
  readonly readVersion?: (claudePath: string, env: Readonly<Record<string, string>>) => Promise<TabCliVersionRead>;
  readonly findCodex?: (env: Readonly<Record<string, string>>) => string | null;
  readonly readCodexVersion?: (codexPath: string, env: Readonly<Record<string, string>>) => Promise<TabCliVersionRead>;
  /* Whether `file` is an installed helper. */
  readonly helperInstalled?: (file: string) => boolean;
  readonly repairMcpShim?: (helper: 'cowork-mcp' | 'cowork-mail') => Promise<boolean>;
  readonly reinstallHookShim?: (coworkHome: string) => void;
  /* The sidecar's answer on the sideload lock and the project's folder, or
     null when it gave none (launch-client.ts). */
  readonly pluginDisabled?: (context: LaunchCheckContext) => Promise<boolean>;
  readonly sideload?: (projectId: string) => Promise<SideloadAnswer | null>;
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

function codexVersionChecks(version: TabCliVersionRead): LaunchCheck[] {
  if (version.ok && !isOlderVersion(version.version, MIN_RECORDED_CODEX_VERSION)) return [];
  return [{ code: 'codex_below_minimum', level: 'warning', detail: { version: version.ok ? version.version : null } }];
}

function versionChecks(version: TabCliVersionRead): LaunchCheck[] {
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
async function missingHelpers(deps: LaunchPreflightDeps, codex: boolean): Promise<ShimHelper[]> {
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
  const expected = codex ? ['cowork-mcp'] as const : ['cowork-mcp', 'cowork-mail'] as const;
  for (const helper of expected) {
    try {
      if (await deps.repairMcpShim?.(helper)) continue;
    } catch {
      // The sidecar could not complete this helper's repair.
    }
    missing.push(helper);
  }
  return missing;
}

/* The checks that depend on the start's project and agent. Under
   disableSideloadFlags, an agent on a project with no repository whose own
   folder sits outside Cowork's storage runs in that folder, which Cowork
   doesn't own, so Cowork's skills and MCP entry have nowhere to go; the
   sidecar's `project_folder` says so. A writer gets no check: the sidecar
   refuses it a Project with no repository. A sidecar that doesn't answer adds no check:
   the go's own answer carries the lock, and the launch refuses an agent that
   would go without the tools unseen. */
export async function projectLaunchChecks(deps: Pick<LaunchPreflightDeps, 'sideload' | 'pluginDisabled'>, context: LaunchCheckContext): Promise<LaunchCheck[]> {
  if (context.harness === 'codex_tab') {
    const noRepository = context.hasSkillRepository === undefined ? context.checkouts?.length === 0 : !context.hasSkillRepository;
    if (context.skillDependencies && noRepository) {
      return [{ code: 'codex_skills_no_repository', level: writesCode(context.flowAgent) ? 'refusal' : 'warning' }];
    }
    return [];
  }
  const checks: LaunchCheck[] = [];
  const writer = writesCode(context.flowAgent);
  let answer: SideloadAnswer | null = null;
  if (deps.sideload && (context.skillDependencies || !writer)) {
    try { answer = await deps.sideload(context.projectId); } catch { /* The go rechecks the sidecar. */ }
  }
  if (context.skillDependencies) {
    const enabled = answer?.factory_plugin_enabled;
    const disabled = typeof enabled === 'boolean' ? !enabled : await deps.pluginDisabled?.(context);
    if (disabled) checks.push({ code: 'factory_plugin_disabled', level: 'warning' });
  }
  if (!writer && answer?.sideload_locked && answer.project_folder) checks.push({ code: 'sideload_no_worktree', level: 'warning' });
  return checks;
}

export async function runLaunchPreflight(
  deps: LaunchPreflightDeps, harness: HostedHarness = 'claude_code', context?: LaunchCheckContext, shellRead: ShellRead = {},
): Promise<LaunchPreflight> {
  const readShell = deps.readShell ?? readLoginShellEnv;
  const codex = harness === 'codex_tab';
  const findCli = codex ? deps.findCodex ?? ((env) => findOnTabPath('codex', env)) : deps.findClaude ?? ((env) => findOnTabPath('claude', env));
  const readVersion = codex ? deps.readCodexVersion ?? readCodexVersion : deps.readVersion ?? readClaudeVersion;

  let read = await readShell(shellRead);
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
  const helpers = await missingHelpers(deps, codex);
  if (helpers.length) checks.push({ code: 'shim_missing', level: 'warning', detail: { helpers } });
  /* The project checks are about disableSideloadFlags, which binds Claude
     Code alone. */
  if (context && (!codex || context.skillDependencies)) checks.push(...await projectLaunchChecks(deps, { ...context, harness }));

  return {
    checks,
    harnessVersion: version?.ok ? version.version : null,
    launch: cliPath ? { cliPath, tabEnv } : null,
  };
}
