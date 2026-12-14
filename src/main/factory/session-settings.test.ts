import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  memoryFolderReachesConfig,
  realPathOfNearest,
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
      const mail = { type: 'command', command: join(HOME, 'bin', 'cowork-mail'), args: ['wait', FOLDER], asyncRewake: true, timeout: 86_400 };
      expect(settings.hooks[event]).toEqual([{ hooks: event === 'Stop' ? [hook, mail] : [hook] }]);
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
    expect(new Set(commands)).toEqual(new Set([hookCommand(HOME, FOLDER), join(HOME, 'bin', 'cowork-mail')]));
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

describe('memoryFolderReachesConfig', () => {
  const ME = '/Users/me';
  const PLAIN = { HOME: ME };
  /* A login shell that moves every folder the check reads. */
  const MOVED = {
    HOME: ME,
    CLAUDE_CONFIG_DIR: `${ME}/claude-config`,
    CLAUDE_CODE_PLUGIN_CACHE_DIR: `${ME}/plugin-cache`,
    CODEX_HOME: `${ME}/codex-home`,
  };

  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([
    `${ME}/notes/claude-memory`,
    `${ME}/.claude/projects/-Users-me-src-repo`,
    `${ME}/.claude/projects/-Users-me-src-repo/memory`,
    /* Names that only start like a config folder's. */
    `${ME}/.claude-memory`,
    `${ME}/.agents-notes`,
    `${ME}/.codexes`,
  ])('keeps %s with the default folders', (folder) => {
    expect(memoryFolderReachesConfig(folder, PLAIN, ME, 'linux')).toBe(false);
  });

  it.each([
    /* Claude Code's config folder, what holds it, and what sits inside it
       outside its projects folder. */
    `${ME}/.claude`,
    `${ME}/.claude/`,
    ME,
    '/',
    `${ME}/.claude/agents`,
    `${ME}/.claude/commands`,
    `${ME}/.claude/skills/review`,
    `${ME}/.claude/plugins/cache/some-plugin`,
    `${ME}/.claude/projects/../agents`,
    /* The projects folder itself spans every repository's memory. */
    `${ME}/.claude/projects`,
    `${ME}/.claude/projects/`,
    `${ME}/.claude/projects/.`,
    /* Codex's home and ~/.agents, what holds them, and what sits inside them. */
    `${ME}/.codex`,
    `${ME}/.codex/prompts`,
    `${ME}/.agents`,
    `${ME}/.agents/skills`,
    `${ME}/.agents/skills/review`,
  ])('drops %s with the default folders', (folder) => {
    expect(memoryFolderReachesConfig(folder, PLAIN, ME, 'linux')).toBe(true);
  });

  it('reads the folders the tab environment moves', () => {
    const reaches = (folder: string) => memoryFolderReachesConfig(folder, MOVED, ME, 'linux');
    expect(reaches(`${ME}/claude-config`)).toBe(true);
    expect(reaches(`${ME}/claude-config/agents`)).toBe(true);
    expect(reaches(`${ME}/claude-config/projects`)).toBe(true);
    expect(reaches(`${ME}/claude-config/projects/-Users-me-src-repo/memory`)).toBe(false);
    expect(reaches(`${ME}/plugin-cache`)).toBe(true);
    expect(reaches(`${ME}/plugin-cache/some-plugin/skills`)).toBe(true);
    expect(reaches(`${ME}/codex-home`)).toBe(true);
    expect(reaches(`${ME}/codex-home/prompts`)).toBe(true);
    expect(reaches(`${ME}/.agents/skills`)).toBe(true);
    expect(reaches(`${ME}/notes/claude-memory`)).toBe(false);
  });

  /* The sidecar reads its own environment, which it inherits from desktop
     main, so the check must read the tab's alone. */
  it("reads the tab's environment, never this process's", () => {
    vi.stubEnv('HOME', '/Users/someone-else');
    vi.stubEnv('CLAUDE_CONFIG_DIR', `${ME}/.claude`);
    vi.stubEnv('CODEX_HOME', `${ME}/.codex`);
    expect(memoryFolderReachesConfig(`${ME}/claude-config/agents`, MOVED, ME, 'linux')).toBe(true);
    expect(memoryFolderReachesConfig(`${ME}/codex-home/prompts`, MOVED, ME, 'linux')).toBe(true);
    expect(memoryFolderReachesConfig(`${ME}/claude-config/projects/-Users-me-src-repo`, MOVED, ME, 'linux')).toBe(false);
  });

  it('takes the given home folder when the environment names none', () => {
    expect(memoryFolderReachesConfig(`${ME}/.claude/agents`, {}, ME, 'linux')).toBe(true);
    expect(memoryFolderReachesConfig(`${ME}/.codex`, { HOME: 'relative/home' }, ME, 'linux')).toBe(true);
    expect(memoryFolderReachesConfig(`${ME}/notes`, {}, ME, 'linux')).toBe(false);
  });

  it('ignores a relative CLAUDE_CONFIG_DIR or CODEX_HOME, as Claude Code and Codex do', () => {
    const relative = { HOME: ME, CLAUDE_CONFIG_DIR: 'claude-config', CODEX_HOME: 'codex-home' };
    expect(memoryFolderReachesConfig(`${ME}/.claude/agents`, relative, ME, 'linux')).toBe(true);
    expect(memoryFolderReachesConfig(`${ME}/.codex/prompts`, relative, ME, 'linux')).toBe(true);
  });

  /* Windows makes a link only with a privilege CI's user lacks. */
  it.skipIf(process.platform === 'win32')('follows a link to a config folder on this computer, and keeps names that do not exist yet', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-folder-')));
    try {
      const config = join(home, 'claude-config');
      mkdirSync(join(config, 'projects', 'repo'), { recursive: true });
      symlinkSync(config, join(home, 'dotfiles'));
      const env = { HOME: home, CLAUDE_CONFIG_DIR: config };
      expect(memoryFolderReachesConfig(join(home, 'dotfiles', 'agents'), env, home)).toBe(true);
      expect(memoryFolderReachesConfig(join(home, 'dotfiles'), env, home)).toBe(true);
      expect(memoryFolderReachesConfig(join(home, 'dotfiles', 'projects', 'repo', 'memory'), env, home)).toBe(false);
      expect(realPathOfNearest(join(home, 'dotfiles', 'new', 'memory'))).toBe(join(config, 'new', 'memory'));
      expect(memoryFolderReachesConfig(join(home, 'notes'), env, home)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('folds case and the Unicode form on macOS, folds case on Windows, and folds neither on Linux', () => {
    expect(memoryFolderReachesConfig(`${ME}/.CLAUDE/Agents`, PLAIN, ME, 'darwin')).toBe(true);
    expect(memoryFolderReachesConfig(`${ME}/.Codex`, PLAIN, ME, 'darwin')).toBe(true);
    expect(memoryFolderReachesConfig(`${ME}/.CLAUDE/Projects/-Users-me-src-repo`, PLAIN, ME, 'darwin')).toBe(false);
    expect(memoryFolderReachesConfig(`${ME}/.CLAUDE/agents`, PLAIN, ME, 'linux')).toBe(false);
    /* é composed in HOME and decomposed in the folder. */
    const composed = { HOME: '/Users/zo\u00e9' };
    expect(memoryFolderReachesConfig('/Users/zoe\u0301/.claude/agents', composed, ME, 'darwin')).toBe(true);
    expect(memoryFolderReachesConfig('/Users/zoe\u0301/.claude/agents', composed, ME, 'linux')).toBe(false);
    expect(memoryFolderReachesConfig('c:\\users\\ME\\.Claude\\agents', {}, 'C:\\Users\\me', 'win32')).toBe(true);
    expect(memoryFolderReachesConfig('C:\\Users\\me\\.claude\\projects\\C--src-repo', {}, 'C:\\Users\\me', 'win32')).toBe(false);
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
