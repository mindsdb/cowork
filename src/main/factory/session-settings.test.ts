import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { buildAskRules } from './ask-rules';
import {
  COWORK_ALLOW_RULE,
  HOOK_EVENTS,
  OBSERVATIONAL_HOOK_TIMEOUT_SECONDS,
  PERMISSION_REQUEST_STATUS,
  PERMISSION_REQUEST_TIMEOUT_SECONDS,
  SESSION_END_HOOK_TIMEOUT_SECONDS,
  TOOL_GATE_HOOK_TIMEOUT_SECONDS,
  buildSessionSettings,
  hookCommand,
  type SessionSettingsInput,
} from './session-settings';

const HOME = '/Users/tester/Library/Application Support/MindsHub Cowork/accounts/a1';
const FOLDER = `${HOME}/factory/sessions/9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23`;
const TOKEN = 'dGVsZW1ldHJ5LXRva2VuLWZvci10ZXN0cy1vbmx5LTAw';

function input(overrides: Partial<SessionSettingsInput> = {}): SessionSettingsInput {
  return {
    accountHome: HOME,
    sessionFolder: FOLDER,
    claudeVersion: '2.1.337',
    askRules: buildAskRules(['linear']),
    telemetry: { choice: 'cowork', sidecarPort: 47_831, token: TOKEN },
    ultracodeInSettings: false,
    autoMemoryDirectory: null,
    ...overrides,
  };
}

/* The words /bin/sh splits a hook command into, as Claude Code runs it. */
function shellWords(command: string): string[] {
  return execFileSync('/bin/sh', ['-c', `printf '%s\\0' ${command}`], { encoding: 'utf8' }).split('\0').slice(0, -1);
}

describe('buildSessionSettings', () => {
  it('runs the cowork-hook shim on every event, with the timeouts and the PermissionRequest status line', () => {
    const settings = buildSessionSettings(input());
    const command = hookCommand(HOME, FOLDER);
    expect(Object.keys(settings.hooks)).toEqual([...HOOK_EVENTS]);
    for (const event of HOOK_EVENTS) {
      const timeout = event === 'PermissionRequest'
        ? PERMISSION_REQUEST_TIMEOUT_SECONDS
        : event === 'SessionEnd' ? SESSION_END_HOOK_TIMEOUT_SECONDS
          : event === 'PreToolUse' || event === 'PermissionDenied' ? TOOL_GATE_HOOK_TIMEOUT_SECONDS : OBSERVATIONAL_HOOK_TIMEOUT_SECONDS;
      const hook = event === 'PermissionRequest'
        ? { type: 'command', command, timeout, statusMessage: PERMISSION_REQUEST_STATUS }
        : { type: 'command', command, timeout };
      expect(settings.hooks[event]).toEqual([{ hooks: [hook] }]);
    }
    expect([PERMISSION_REQUEST_TIMEOUT_SECONDS, SESSION_END_HOOK_TIMEOUT_SECONDS, OBSERVATIONAL_HOOK_TIMEOUT_SECONDS, TOOL_GATE_HOOK_TIMEOUT_SECONDS])
      .toEqual([86_400, 1.5, 3, 2]);
  });

  it('adds PostModelSwitch only from Claude Code 2.1.251', () => {
    expect(buildSessionSettings(input({ claudeVersion: '2.1.250' })).hooks).not.toHaveProperty('PostModelSwitch');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.251' })).hooks).toHaveProperty('PostModelSwitch');
    expect(buildSessionSettings(input({ claudeVersion: null })).hooks).not.toHaveProperty('PostModelSwitch');
    expect(Object.keys(buildSessionSettings(input({ claudeVersion: '2.1.250' })).hooks)).toHaveLength(HOOK_EVENTS.length - 3);
  });

  it('adds Interrupt only from Claude Code 2.1.337, the release that fired it', () => {
    expect(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks).not.toHaveProperty('Interrupt');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks).toHaveProperty('PostModelSwitch');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.337' })).hooks).toHaveProperty('Interrupt');
    expect(buildSessionSettings(input({ claudeVersion: null })).hooks).not.toHaveProperty('Interrupt');
    expect(Object.keys(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks)).toHaveLength(HOOK_EVENTS.length - 2);
  });

  /* Cowork's Enter holds from a tool's PreToolUse to its end, since a lone
     Enter that reaches a permission dialog approves it, and Claude Code
     awaits PreToolUse before its permission check. */
  it('adds PreToolUse for every tool on every version, with the tool gate timeout', () => {
    for (const claudeVersion of ['2.1.250', '2.1.337', null]) {
      expect(buildSessionSettings(input({ claudeVersion })).hooks.PreToolUse, String(claudeVersion)).toEqual([{
        hooks: [{ type: 'command', command: hookCommand(HOME, FOLDER), timeout: TOOL_GATE_HOOK_TIMEOUT_SECONDS }],
      }]);
    }
  });

  it('adds PermissionDenied, which clears a tool that auto mode denied, only from Claude Code 2.1.337', () => {
    expect(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks).not.toHaveProperty('PermissionDenied');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.337' })).hooks.PermissionDenied).toEqual([{
      hooks: [{ type: 'command', command: hookCommand(HOME, FOLDER), timeout: TOOL_GATE_HOOK_TIMEOUT_SECONDS }],
    }]);
    expect(buildSessionSettings(input({ claudeVersion: null })).hooks).not.toHaveProperty('PermissionDenied');
  });

  /* The screen tells what a turn showed, so no hook runs per streamed batch
     of a reply, and none holds each batch of tool calls, where a shim run
     added a median of more than 25 ms. */
  it('never adds PostToolBatch or MessageDisplay', () => {
    for (const claudeVersion of ['2.1.250', '2.1.337', null]) {
      const { hooks } = buildSessionSettings(input({ claudeVersion }));
      expect(hooks, String(claudeVersion)).not.toHaveProperty('PostToolBatch');
      expect(hooks, String(claudeVersion)).not.toHaveProperty('MessageDisplay');
    }
  });

  it('runs no other hook command', () => {
    const settings = buildSessionSettings(input());
    const commands = Object.values(settings.hooks).flatMap((matchers) => matchers!.flatMap((matcher) => matcher.hooks.map((hook) => hook.command)));
    expect(new Set(commands)).toEqual(new Set([hookCommand(HOME, FOLDER)]));
    expect(JSON.stringify(settings)).not.toContain('cowork-mail');
  });

  it('allows Cowork tools, asks with the given rules, and denies nothing', () => {
    const askRules = buildAskRules(['linear']);
    const settings = buildSessionSettings(input({ askRules }));
    expect(settings.permissions).toEqual({ allow: [COWORK_ALLOW_RULE], ask: askRules });
    expect(COWORK_ALLOW_RULE).toBe('mcp__cowork__*');
  });

  it('sends telemetry to the sidecar on loopback when Cowork owns it', () => {
    expect(buildSessionSettings(input()).env).toEqual({
      CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      OTEL_LOGS_EXPORTER: 'otlp',
      OTEL_LOGS_EXPORT_INTERVAL: '1000',
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:47831/api/v1/factory/otlp',
      OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://127.0.0.1:47831/api/v1/factory/otlp/v1/logs',
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: `Authorization=Bearer ${TOKEN}`,
      OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://127.0.0.1:47831/api/v1/factory/otlp/v1/metrics',
      OTEL_EXPORTER_OTLP_METRICS_HEADERS: `Authorization=Bearer ${TOKEN}`,
      OTEL_LOG_MANAGED_SETTINGS: '1',
    });
  });

  it('leaves the user exporter alone and keeps MCP calls in the foreground', () => {
    expect(buildSessionSettings(input({ telemetry: { choice: 'user_exporter' } })).env).toEqual({ CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' });
  });

  it('sets nothing else: no status line, model, login variable or usage-limit choice', () => {
    for (const telemetry of [input().telemetry, { choice: 'user_exporter' } as const]) {
      const settings = buildSessionSettings(input({ telemetry }));
      expect(Object.keys(settings).sort()).toEqual(['env', 'hooks', 'permissions']);
      for (const key of Object.keys(settings.env)) {
        expect(key).toMatch(/^(CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS|CLAUDE_CODE_ENABLE_TELEMETRY|OTEL_[A-Z_]+)$/);
      }
    }
    const text = JSON.stringify(buildSessionSettings(input()));
    for (const key of ['statusLine', 'model', 'autoContinueAtUsageLimit', 'apiKeyHelper', 'ANTHROPIC_', 'CLAUDE_CODE_OAUTH', 'deny']) {
      expect(text).not.toContain(key);
    }
  });

  it('turns Ultracode on in settings only when asked to', () => {
    expect(buildSessionSettings(input({ ultracodeInSettings: true })).ultracode).toBe(true);
    expect(buildSessionSettings(input())).not.toHaveProperty('ultracode');
  });

  it('names the memory folder only when one is in effect', () => {
    const folder = '/Users/tester/notes/claude-memory';
    expect(buildSessionSettings(input({ autoMemoryDirectory: folder })).autoMemoryDirectory).toBe(folder);
    expect(buildSessionSettings(input())).not.toHaveProperty('autoMemoryDirectory');
  });

  it('throws on a port or token desktop main made wrong', () => {
    for (const sidecarPort of [0, 65_536, 1.5, Number.NaN]) {
      expect(() => buildSessionSettings(input({ telemetry: { choice: 'cowork', sidecarPort, token: TOKEN } }))).toThrow();
    }
    for (const token of ['', 'a b', 'tok\nX-Other=1', 'a,b']) {
      expect(() => buildSessionSettings(input({ telemetry: { choice: 'cowork', sidecarPort: 1, token } }))).toThrow();
    }
  });
});

describe('hookCommand', () => {
  it('reaches the shim as three words through the shell, whatever the paths hold', () => {
    const home = "/Users/o'brien/MindsHub Cowork/$(id) `id`";
    const folder = `${home}/factory/sessions/9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23`;
    expect(shellWords(hookCommand(home, folder))).toEqual([`${home}/bin/cowork-hook`, 'claude', folder]);
    expect(shellWords(hookCommand(HOME, FOLDER))).toEqual([`${HOME}/bin/cowork-hook`, 'claude', FOLDER]);
  });
});
