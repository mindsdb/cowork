/*
 * The settings.json a Claude Code agent's launch passes with --settings. It
 * holds only what the session needs from Cowork:
 *
 * - hooks: one command on each event, `<account data root>/bin/cowork-hook
 *   claude <session folder>` (the shim hook-shim.ts installs, which runs
 *   cowork-hook.ts with those two arguments). Hook entries merge with the
 *   user's own. Observational hooks time out after 3 seconds and SessionEnd
 *   after 1.5; PermissionRequest waits up to a day for an answer from the
 *   tab or the Inbox. PostModelSwitch goes in only from Claude Code 2.1.251,
 *   and Interrupt, which a stopping Esc or Ctrl+C fires in place of Stop,
 *   only from 2.1.337.
 * - The tool gate: PreToolUse for every tool, and from Claude Code 2.1.337
 *   PermissionDenied, each with TOOL_GATE_HOOK_TIMEOUT_SECONDS. A lone Enter
 *   that reaches a permission dialog approves it, and Claude Code 2.1.337
 *   makes the dialog live up to about 36 ms before it draws, so no screen
 *   read can keep a tray send's Enter out of it. Claude Code awaits
 *   PreToolUse before its permission check, so desktop main marks the tool
 *   pending at that hook and holds Cowork's Enter until the call's
 *   PostToolUse, PostToolUseFailure or PermissionDenied (the one auto mode's
 *   denial fires in place of the others), or the turn's end
 *   (redirects.ts). The relay answers a PreToolUse once any Enter of
 *   Cowork's on its way to the pty has its receipt (hook-relay.ts), so that
 *   Enter reaches the prompt before the dialog is live. Neither hook goes
 *   to the sidecar, which has no model for them: cowork-hook taps them and
 *   answers with no output and no post. The gate costs each tool step one
 *   shim run: on the warm relay, its native client and its peer check spawn
 *   two processes, and the cold shim starts a node, which taps nothing, so
 *   there only the screen gates the Enter (claude-screen.ts's toolMayAsk).
 *   A long tool holds a send's Enter until it ends, with Cowork's words in
 *   the box meanwhile.
 * - No PostToolBatch goes in: Claude Code waits on it before each batch of
 *   tool calls goes on, and a shim run added a median of more than 25 ms
 *   there, so the sidecar folds a queued prompt at the PostToolUse of the
 *   batch's tool call and ends a drained turn no hook confirmed from the
 *   screen's idle read (its phantom backstop). No MessageDisplay goes in:
 *   what the writer's turn showed comes from the tab's screen
 *   (redirects.ts), and the hook would hold each batch of a reply's lines
 *   for a shim run.
 * - permissions: `mcp__cowork__*` allowed, the ask rules of ask-rules.ts,
 *   and no deny rule. Permission arrays merge with the user's own, and an ask
 *   rule wins over any allow rule.
 * - env: CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0 always, so an MCP call that
 *   waits on the user stays in the foreground; and Cowork's telemetry block
 *   unless the user exports telemetry themselves (telemetry-choice.ts), since
 *   --settings outranks the user's settings and would take their telemetry
 *   over.
 * - `"ultracode": true` when Ultracode is on at a level other than xhigh
 *   (launch-args.ts, ultracodeCarrier).
 * - `autoMemoryDirectory`: the memory folder the sidecar names for the
 *   launch's project (GoCheckPick.auto_memory_directory), only when one is
 *   in effect. Without it, Claude Code keeps its own memory folder. Claude
 *   Code reads the key from --settings, and Cowork never reads or writes
 *   inside the folder.
 *
 * It never sets statusLine (one passed with --settings replaces the user's
 * own), model, any authentication variable, or autoContinueAtUsageLimit.
 */

import { COWORK_MCP_SERVER, OTLP_PATH } from '../../shared/factory-contract';
import {
  CLAUDE_CODE_INTERRUPT_HOOK_VERSION, CLAUDE_CODE_POST_MODEL_SWITCH_VERSION, claudeCodeAtLeast,
} from './claude-cli';
import { coworkHookPath } from './session-files';
import type { TelemetryChoice } from './telemetry-choice';

export type { TelemetryChoice };

/* The only allow rule: Cowork's own MCP tools run without an ask, except the
   ones ask-rules.ts names. */
export const COWORK_ALLOW_RULE = `mcp__${COWORK_MCP_SERVER}__*`;

/* The sidecar listens on loopback only (SERVER_HOST in server-process.ts). */
const SIDECAR_HOST = '127.0.0.1';

export const PERMISSION_REQUEST_TIMEOUT_SECONDS = 86_400;
export const PERMISSION_REQUEST_STATUS = 'Waiting for an answer here or in Cowork';
export const OBSERVATIONAL_HOOK_TIMEOUT_SECONDS = 3;
export const SESSION_END_HOOK_TIMEOUT_SECONDS = 1.5;
/* The tool gate's hooks, which Claude Code awaits at each tool step: short,
   since the relay answers within ENTER_RECEIPT_WAIT_MS (hook-relay.ts). */
export const TOOL_GATE_HOOK_TIMEOUT_SECONDS = 2;
/* The oldest Claude Code whose binary holds the PermissionDenied hook event.
   Below it the launch leaves that hook out of settings.json. */
export const CLAUDE_CODE_PERMISSION_DENIED_HOOK_VERSION = '2.1.337';

export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PermissionDenied',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'SessionEnd',
  'Elicitation',
  'PostModelSwitch',
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export interface CommandHook {
  readonly type: 'command';
  readonly command: string;
  readonly timeout: number;
  readonly statusMessage?: string;
}

export interface HookMatcher {
  readonly hooks: readonly CommandHook[];
}

export interface SessionSettings {
  readonly hooks: Readonly<Partial<Record<HookEvent, readonly HookMatcher[]>>>;
  readonly permissions: {
    readonly allow: readonly string[];
    readonly ask: readonly string[];
  };
  readonly env: Readonly<Record<string, string>>;
  readonly ultracode?: true;
  readonly autoMemoryDirectory?: string;
}

export type SessionTelemetry =
  | { readonly choice: Extract<TelemetryChoice, 'cowork'>; readonly sidecarPort: number; readonly token: string }
  | { readonly choice: Extract<TelemetryChoice, 'user_exporter'> };

export interface SessionSettingsInput {
  readonly accountHome: string;
  readonly sessionFolder: string;
  /* The `claude --version` read at the go, or null when it gave none; then
     PostModelSwitch, Interrupt and PermissionDenied, which need a known
     version, are left out. */
  readonly claudeVersion: string | null;
  /* buildAskRules() in ask-rules.ts. */
  readonly askRules: readonly string[];
  readonly telemetry: SessionTelemetry;
  /* True when ultracodeCarrier() in launch-args.ts says 'settings'. */
  readonly ultracodeInSettings: boolean;
  /* The absolute memory folder in effect for the launch's project, or null
     for none. */
  readonly autoMemoryDirectory: string | null;
}

/* POSIX single quotes, so a path with a space or quote stays one word when
   Claude Code runs the hook command through the shell. */
function shellWord(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function hookCommand(accountHome: string, sessionFolder: string): string {
  return [coworkHookPath(accountHome), 'claude', sessionFolder].map(shellWord).join(' ');
}

function hookTimeout(event: HookEvent): number {
  if (event === 'PermissionRequest') return PERMISSION_REQUEST_TIMEOUT_SECONDS;
  if (event === 'SessionEnd') return SESSION_END_HOOK_TIMEOUT_SECONDS;
  if (event === 'PreToolUse' || event === 'PermissionDenied') return TOOL_GATE_HOOK_TIMEOUT_SECONDS;
  return OBSERVATIONAL_HOOK_TIMEOUT_SECONDS;
}

function telemetryEnv(telemetry: SessionTelemetry): Record<string, string> {
  if (telemetry.choice === 'user_exporter') return {};
  const { sidecarPort, token } = telemetry;
  if (!Number.isInteger(sidecarPort) || sidecarPort < 1 || sidecarPort > 65_535) throw new Error('Not a sidecar port');
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('Not a telemetry token');
  const endpoint = `http://${SIDECAR_HOST}:${sidecarPort}${OTLP_PATH}`;
  const headers = `Authorization=Bearer ${token}`;
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_LOGS_EXPORT_INTERVAL: '1000',
    OTEL_METRICS_EXPORTER: 'otlp',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
    OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${endpoint}/v1/logs`,
    OTEL_EXPORTER_OTLP_LOGS_HEADERS: headers,
    OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `${endpoint}/v1/metrics`,
    OTEL_EXPORTER_OTLP_METRICS_HEADERS: headers,
    OTEL_LOG_MANAGED_SETTINGS: '1',
  };
}

export function buildSessionSettings(input: SessionSettingsInput): SessionSettings {
  const command = hookCommand(input.accountHome, input.sessionFolder);
  const atLeast = (minimum: string) => input.claudeVersion !== null && claudeCodeAtLeast(input.claudeVersion, minimum);
  const withModelSwitch = atLeast(CLAUDE_CODE_POST_MODEL_SWITCH_VERSION);
  const withInterrupt = atLeast(CLAUDE_CODE_INTERRUPT_HOOK_VERSION);
  const withPermissionDenied = atLeast(CLAUDE_CODE_PERMISSION_DENIED_HOOK_VERSION);
  const hooks: Partial<Record<HookEvent, readonly HookMatcher[]>> = {};
  for (const event of HOOK_EVENTS) {
    if (event === 'PostModelSwitch' && !withModelSwitch) continue;
    if (event === 'Interrupt' && !withInterrupt) continue;
    if (event === 'PermissionDenied' && !withPermissionDenied) continue;
    const hook: CommandHook = event === 'PermissionRequest'
      ? { type: 'command', command, timeout: hookTimeout(event), statusMessage: PERMISSION_REQUEST_STATUS }
      : { type: 'command', command, timeout: hookTimeout(event) };
    hooks[event] = [{ hooks: [hook] }];
  }
  return {
    hooks,
    permissions: { allow: [COWORK_ALLOW_RULE], ask: [...input.askRules] },
    env: { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0', ...telemetryEnv(input.telemetry) },
    ...(input.ultracodeInSettings ? { ultracode: true as const } : {}),
    ...(input.autoMemoryDirectory !== null ? { autoMemoryDirectory: input.autoMemoryDirectory } : {}),
  };
}
