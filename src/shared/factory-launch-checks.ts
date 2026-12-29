/*
 * The checks desktop main runs before a Claude Code or Codex agent launches, which the
 * Start box shows for Plan and the next-agent ask shows under "Before
 * <agent> starts". runLaunchPreflight() in src/main/factory/launch-checks.ts
 * makes them, a Codex launch adds its config's (codexConfigChecks() in
 * src/main/factory/codex-config.ts) and, for a first launch, its repository
 * checkouts' trust (codexCheckoutChecks() there), and the window keys each
 * line's text on `code`.
 *
 * A refusal keeps Start off, a warning lets the user start anyway, and a wait
 * holds the launch until it clears.
 */

import type { CodexCheckout } from './factory-launch';
import type { FlowAgent, HostedHarness } from './factory-contract';
import type { CodexConfigKey } from './factory-permission';

export const LAUNCH_CHECK_CODES = [
  'cli_missing',
  'sidecar_waiting',
  'shell_read_failed',
  'claude_version_unread',
  'claude_below_2_1_337',
  'claude_below_2_1_310',
  'effort_env_exported',
  'shim_missing',
  'codex_missing',
  'codex_below_minimum',
  'codex_folder_untrusted',
  'codex_folder_trust_unknown',
  'codex_project_config_untrusted',
  'codex_project_server_url_private',
  'codex_server_name_unaddressable',
  'codex_server_name_reserved',
  'sideload_no_worktree',
  'factory_plugin_disabled',
  'codex_skills_no_repository',
  'codex_managed_config_skips_asks',
  'codex_config_retired_setting',
  'codex_config_invalid_setting',
] as const;

export type LaunchCheckCode = (typeof LAUNCH_CHECK_CODES)[number];

export type LaunchCheckLevel = 'refusal' | 'warning' | 'wait';

/* The helpers in <cowork home>/bin that a tab's hooks and MCP servers name. */
export type ShimHelper = 'cowork-hook' | 'cowork-mcp' | 'cowork-mail';

/* Why the login shell read failed, as readLoginShellEnv() in
   src/main/factory/login-shell-env.ts reports it. */
export type ShellReadFailureReason = 'unsupported_platform' | 'timed_out' | 'shell_failed' | 'no_output';

/* How the user gets past a Codex setting Codex won't start on: remove the
   line from their own config.toml or a project file, set the same key in
   their own config.toml, which outranks the system file's, or ask the
   administrator who sets the system or managed file. */
export type CodexSettingFix = 'remove' | 'outrank' | 'administrator';

/* A Codex config file's setting that Codex 0.175.0 won't start on, and how
   the user gets past it. */
export interface CodexSettingRefusal {
  /* The file that sets it. */
  readonly file: string;
  /* The top-level key it sets, which the `outrank` fix names. */
  readonly key: CodexConfigKey | 'profile';
  /* The setting as the refusal shows it: `profile`, a key and its value,
     such as `sandbox_mode = "bogus"`, or a table's header, such as
     `[approval_policy.granular]`. */
  readonly setting: string;
  readonly fix: CodexSettingFix;
}

/* Why `claude --version` gave no version. */
export type ClaudeVersionFailureReason = 'timed_out' | 'failed' | 'unrecognized';

export interface ShellReadFailedDetail {
  readonly reason: ShellReadFailureReason;
  /* The shell that ran, such as /bin/zsh. */
  readonly shell: string;
  /* The startup file the warning names, such as ~/.zshrc, or null for a
     shell whose file Cowork doesn't know, when the warning names the shell. */
  readonly shellFile: string | null;
  /* The shell's exit code or the signal that ended it, or null. */
  readonly exit: string | null;
  /* A recognized startup filename and line number, or null when unavailable. */
  readonly stderr: string | null;
}

export type LaunchCheck =
  /* `claude` is on no PATH entry of the tab's environment, even after a
     fresh read of the login shell. */
  | { readonly code: 'cli_missing'; readonly level: 'refusal' }
  /* The sidecar this app spawned isn't healthy yet. */
  | { readonly code: 'sidecar_waiting'; readonly level: 'wait' }
  /* The login shell read failed, so the tab runs in this app's own starting
     environment with ~/.local/bin first on PATH. */
  | { readonly code: 'shell_read_failed'; readonly level: 'warning'; readonly detail: ShellReadFailedDetail }
  /* `claude --version` gave no version, so the agent's asks are answered in
     its terminal. */
  | { readonly code: 'claude_version_unread'; readonly level: 'warning'; readonly detail: { readonly reason: ClaudeVersionFailureReason } }
  /* Below 2.1.337, the agent's asks can be answered only in its terminal. */
  | { readonly code: 'claude_below_2_1_337'; readonly level: 'warning'; readonly detail: { readonly version: string } }
  /* Below 2.1.310, telemetry leaves out subagent ids and cache writes. */
  | { readonly code: 'claude_below_2_1_310'; readonly level: 'warning'; readonly detail: { readonly version: string } }
  /* The tab's environment sets CLAUDE_CODE_EFFORT_LEVEL, which outranks
     --effort. */
  | { readonly code: 'effort_env_exported'; readonly level: 'warning' }
  /* Helpers still missing from <cowork home>/bin after desktop main
     reinstalled the one it owns. */
  | { readonly code: 'shim_missing'; readonly level: 'warning'; readonly detail: { readonly helpers: readonly ShimHelper[] } }
  /* `codex` is on no PATH entry of the tab's environment, even after a
     fresh read of the login shell. */
  | { readonly code: 'codex_missing'; readonly level: 'refusal' }
  /* `codex --version` printed a release below MIN_RECORDED_CODEX_VERSION, or
     none (version null), so Cowork can't record the tab in full. */
  | { readonly code: 'codex_below_minimum'; readonly level: 'warning'; readonly detail: { readonly version: string | null } }
  /* The system file or the user's config.toml marks the tab's folder, or
     its main checkout, untrusted, so Codex would load none of the folder's
     rules and Cowork's asks before git push and gh's writes would never
     come. The user trusts the folder in Codex, then retries. */
  | { readonly code: 'codex_folder_untrusted'; readonly level: 'refusal' }
  /* No Codex config layer holds a trust entry for a repository's main
     checkout, so Codex asks "Trust this folder?" itself as the tab opens,
     with "Trust and continue" and "Back to Agent Command Center". Codex
     loads the folder's rules, and so Cowork's asks before git push and gh's
     writes, only once the user picks "Trust and continue". */
  | { readonly code: 'codex_folder_trust_unknown'; readonly level: 'warning' }
  /* The folder has no trust entry, and its .codex/config.toml (`file`)
     defines a Linear or GitHub server (`name`) no other layer defines.
     "Trust and continue" would load the server with no ask, and no `-c`
     override reaches a server Codex hasn't loaded. The user trusts the
     repository in Codex, then starts again. */
  | { readonly code: 'codex_project_config_untrusted'; readonly level: 'refusal'; readonly detail: { readonly file: string; readonly name: string } }
  /* The folder is trusted, and its .codex/config.toml (`file`) alone defines
     a Linear or GitHub server (`name`) at a url with a user name, a query,
     a fragment or a path part that looks like a key (codexUrlMayHoldSecret()
     in codex-args.ts). Codex's loads with no folder need the server's url from
     a `-c` override, and a url that may hold a secret never goes into
     Codex's arguments, which other processes can read. The user defines the
     server in their own config.toml, then starts again. */
  | { readonly code: 'codex_project_server_url_private'; readonly level: 'refusal'; readonly detail: { readonly file: string; readonly name: string } }
  /* A Linear or GitHub server, one of its tools, its plugin, or a ChatGPT
     app, one of its links or tools has a name no `-c` override can reach,
     such as one with a dot, so it can't be made to ask first. */
  | { readonly code: 'codex_server_name_unaddressable'; readonly level: 'refusal'; readonly detail: { readonly name: string } }
  /* The system file, the user's config.toml, the folder's
     .codex/config.toml or the managed file names a server `cowork` or
     `cowork_hooks`, which Codex would merge into Cowork's server of that
     name. */
  | { readonly code: 'codex_server_name_reserved'; readonly level: 'refusal'; readonly detail: { readonly name: string } }
  /* The administrator's managed file (`file`, /etc/codex/managed_config.toml),
     which Codex 0.175.0 takes over the launch's own `-c` values, sets
     `setting`, a dotted key: an approval mode other than "prompt" for an app
     or a Linear or GitHub server, or a reviewer other than "user"
     (managedSkipsAsks() in src/main/factory/codex-config.ts). A tool would
     run, or an ask go to a reviewer agent, with no ask to the user. */
  | { readonly code: 'codex_managed_config_skips_asks'; readonly level: 'refusal'; readonly detail: { readonly file: string; readonly setting: string } }
  /* A Codex config file sets a setting Codex 0.175.0 no longer supports
     and won't start on: a top-level `profile`, or approval_policy
     "untrusted" as the files merge (retiredSetting() in
     src/main/factory/codex-config.ts). The go would make the branch and the
     worktree before Codex exits. */
  | { readonly code: 'codex_config_retired_setting'; readonly level: 'refusal'; readonly detail: CodexSettingRefusal }
  /* A Codex config file sets a value Codex 0.175.0 never takes and won't
     start on: an approval_policy or a sandbox_mode it doesn't know, or a
     default_permissions that names no profile it finds, as the files merge
     (invalidSetting() in src/main/factory/codex-config.ts). */
  | { readonly code: 'codex_config_invalid_setting'; readonly level: 'refusal'; readonly detail: CodexSettingRefusal }
  /* Managed settings set disableSideloadFlags, and the agent runs in its
     Project's own folder, which Cowork doesn't own, so it starts without
     Cowork's skills and MCP entry. */
  | { readonly code: 'sideload_no_worktree'; readonly level: 'warning' }
  | { readonly code: 'factory_plugin_disabled'; readonly level: 'warning' }
  | { readonly code: 'codex_skills_no_repository'; readonly level: 'refusal' }
  | { readonly code: 'codex_skills_no_repository'; readonly level: 'warning' };

/* The checks that depend on the start's LaunchCheckContext. The window
   reads them per project, apart from the others, which it reads once. */
export const PROJECT_CHECK_CODES: readonly LaunchCheckCode[] = ['sideload_no_worktree', 'factory_plugin_disabled', 'codex_skills_no_repository'];

/* What the launch checks know of the start the window shows: the project an
   agent starts in, which decides the folder it gets, and the agent. */
export interface LaunchCheckContext {
  readonly projectId: string;
  readonly flowAgent: FlowAgent;
  readonly harness?: HostedHarness;
  readonly skillDependencies?: true;
  /* A selected resource with a remote identity can supply a session worktree.
     A plain local folder can be present in checkouts for trust checks. */
  readonly hasSkillRepository?: boolean;
  readonly checkouts?: readonly CodexCheckout[];
  readonly launchMode?: 'mindshub' | 'own_login';
}

/** One built-in command of the packaged Factory preview. */
export const PACKAGED_HOOK_SWITCH = '--cowork-factory-hook';

/** The Chromium switches a packaged hook starts with on Linux, right after
 * PACKAGED_HOOK_SWITCH. A hook runs in an empty environment, so it knows no
 * display, and Electron exits without one unless it starts headless. The
 * sandbox and its zygote only confine pages, and a hook opens none. */
export const LINUX_HOOK_SWITCHES: readonly string[] = ['--ozone-platform=headless', '--no-sandbox', '--no-zygote', '--disable-gpu'];

/** The file a Linux Factory preview holds in resources/factory, which
 * scripts/after-pack.js writes. A hook starts the app only beside it. */
export const LINUX_FACTORY_MARKER = 'factory-preview';

/** The hook's own arguments when `argv` starts the app as a packaged hook, else
 * null. A Linux command without exactly LINUX_HOOK_SWITCHES is no hook of
 * Cowork's, so it gets no arguments, which runPackagedHook refuses. */
export function packagedHookArgs(argv: readonly string[], platform: string): readonly string[] | null {
  if (argv[1] !== PACKAGED_HOOK_SWITCH) return null;
  const args = argv.slice(2);
  if (platform !== 'linux') return args;
  return LINUX_HOOK_SWITCHES.every((name, index) => args[index] === name) ? args.slice(LINUX_HOOK_SWITCHES.length) : [];
}
