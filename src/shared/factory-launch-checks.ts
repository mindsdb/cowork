/*
 * The checks desktop main runs before a Claude Code or Codex agent launches, which the
 * Start box shows for Start work and the next-agent ask shows under "Before
 * <agent> starts". runLaunchPreflight() in src/main/factory/launch-checks.ts
 * makes them, and the window keys each line's text on `code`.
 *
 * A refusal keeps Start off, a warning lets the user start anyway, and a wait
 * holds the launch until it clears.
 */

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
] as const;

export type LaunchCheckCode = (typeof LAUNCH_CHECK_CODES)[number];

export type LaunchCheckLevel = 'refusal' | 'warning' | 'wait';

/* The helpers in <cowork home>/bin that a tab's hooks and MCP servers name. */
export type ShimHelper = 'cowork-hook' | 'cowork-mcp';

/* Why the login shell read failed, as readLoginShellEnv() in
   src/main/factory/login-shell-env.ts reports it. */
export type ShellReadFailureReason = 'unsupported_platform' | 'timed_out' | 'shell_failed' | 'no_output';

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
  | { readonly code: 'codex_below_minimum'; readonly level: 'warning'; readonly detail: { readonly version: string | null } };
