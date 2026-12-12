import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

import { buildTabEnv, CLASSIC_RENDERER, TAB_ENV_ADDED, withWorktreePorts } from './launch-env';
import { readLoginShellEnv, resetLoginShellEnvCache, type LoginShellRead } from './login-shell-env';

const START = '__cowork_login_env_start__';
const END = '__cowork_login_env_end__';

/* Values shaped like what Cowork or a parent Cowork tab sets. */
const COWORK_SET = {
  COWORK_SERVER_PORT: '26866',
  COWORK_DEV_HOME: '/Users/me/.cowork-factory',
  COWORK_AUTH_TOKEN: 'cw_fixture_bearer_7f3a9c2e',
  MINDSHUB_API_KEY: 'mdb_abcd1234.0123456789abcdef0123456789abcdef',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:26866/api/v1/factory/inference',
  ANTHROPIC_AUTH_TOKEN: 'cw_lease_fixture_4b1d9e',
  ANTHROPIC_API_KEY: 'sk-ant-api03-cowork-set-fixture',
  OPENAI_API_KEY: 'sk-proj-cowork-set-fixture',
  OPENAI_BASE_URL: 'http://127.0.0.1:26866/v1',
};

function envOutput(entries: Record<string, string>): string {
  return Object.entries(entries).map(([name, value]) => `${name}=${value}`).join('\0') + '\0';
}

const failedRead: LoginShellRead = {
  ok: false, reason: 'shell_failed', shell: '/bin/zsh', detail: '1', stderr: 'zsh: command not found: nvm_use\n',
};

describe('buildTabEnv on a good read', () => {
  it('drops relative Claude config overrides for both discovery and the launched process', () => {
    const { env } = buildTabEnv({ ok: true, shell: '/bin/zsh', env: {
      CLAUDE_CONFIG_DIR: './claude', CLAUDE_CODE_PLUGIN_CACHE_DIR: 'plugins',
    } });
    expect(env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(env).not.toHaveProperty('CLAUDE_CODE_PLUGIN_CACHE_DIR');
  });

  it("keeps the user's own exports, provider keys included, and adds the tab's variables", () => {
    const env = buildTabEnv({ ok: true, shell: '/bin/zsh', env: {
      PATH: '/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin',
      HOME: '/Users/me',
      ANTHROPIC_API_KEY: 'sk-ant-api03-users-own-export',
      OPENAI_API_KEY: 'sk-proj-users-own-export',
      CLAUDE_CODE_EFFORT_LEVEL: 'high',
    } });
    expect(env).toEqual({ source: 'login_shell', env: {
      PATH: '/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin',
      HOME: '/Users/me',
      ANTHROPIC_API_KEY: 'sk-ant-api03-users-own-export',
      OPENAI_API_KEY: 'sk-proj-users-own-export',
      CLAUDE_CODE_EFFORT_LEVEL: 'high',
      CLAUDE_CODE_DISABLE_AGENT_VIEW: '1',
      CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
      CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1',
      CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1',
    } });
  });

  it("drops Cowork's families, a parent Claude Code session's names, credentials and the reading shell's own names", () => {
    const env = buildTabEnv({ ok: true, shell: '/bin/zsh', env: {
      PATH: '/usr/bin',
      COWORK_SERVER_PORT: COWORK_SET.COWORK_SERVER_PORT,
      COWORK_AUTH_TOKEN: COWORK_SET.COWORK_AUTH_TOKEN,
      MINDSHUB_API_KEY: COWORK_SET.MINDSHUB_API_KEY,
      MINDS_API_HOST: 'https://api.mindshub.ai',
      GATEWAY_HEADERS: `{"Authorization": "Bearer ${COWORK_SET.MINDSHUB_API_KEY}"}`,
      CLAUDECODE: '1',
      CLAUDE_CODE_CHILD_SESSION: '1',
      PWD: '/Users/me',
      OLDPWD: '/Users/me/Projects/cowork',
      SHLVL: '2',
      _: '/usr/bin/env',
    } });
    expect(env.env).toEqual({ PATH: '/usr/bin', ...TAB_ENV_ADDED, ...CLASSIC_RENDERER });
  });

  it.each([
    ['CLAUDE_CODE_NO_FLICKER', '1'],
    ['CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN', '0'],
  ])("leaves Claude Code's renderer to a user who sets %s", (name, value) => {
    const env = buildTabEnv({ ok: true, shell: '/bin/zsh', env: { PATH: '/usr/bin', [name]: value } });
    expect(env.env).toEqual({ PATH: '/usr/bin', [name]: value, ...TAB_ENV_ADDED });
  });

  it("replaces a user's own value of the tab's variables", () => {
    const env = buildTabEnv({ ok: true, shell: '/bin/zsh', env: {
      PATH: '/usr/bin', CLAUDE_CODE_DISABLE_AGENT_VIEW: '0', CLAUDE_CODE_FORCE_SYNC_OUTPUT: '',
    } });
    expect(env.env.CLAUDE_CODE_DISABLE_AGENT_VIEW).toBe('1');
    expect(env.env.CLAUDE_CODE_FORCE_SYNC_OUTPUT).toBe('1');
  });
});

describe('buildTabEnv on a failed read', () => {
  it("starts from this app's environment with ~/.local/bin first on PATH, and carries the failure and its stderr", () => {
    const env = buildTabEnv(failedRead, {
      parentEnv: { PATH: '/usr/bin:/bin', HOME: '/Users/me', LANG: 'en_US.UTF-8' },
      localBin: '/Users/me/.local/bin',
    });
    expect(env).toEqual({
      source: 'fallback',
      env: { PATH: '/Users/me/.local/bin:/usr/bin:/bin', HOME: '/Users/me', LANG: 'en_US.UTF-8', ...TAB_ENV_ADDED, ...CLASSIC_RENDERER },
      failure: { reason: 'shell_failed', shell: '/bin/zsh', detail: '1' },
      stderr: 'zsh: command not found: nvm_use\n',
    });
  });

  it('drops every COWORK_, MINDSHUB_, ANTHROPIC_ and OPENAI_ variable and the uv folders this app set', () => {
    const env = buildTabEnv(failedRead, {
      parentEnv: {
        PATH: '/usr/bin',
        ...COWORK_SET,
        UV_TOOL_DIR: '/Users/me/.cowork-factory/uv/tools',
        UV_TOOL_BIN_DIR: '/Users/me/.cowork-factory/uv/bin',
        KEPT_PROBE: 'kept',
      },
      localBin: '/Users/me/.local/bin',
    });
    expect(env.env).toEqual({ PATH: '/Users/me/.local/bin:/usr/bin', KEPT_PROBE: 'kept', ...TAB_ENV_ADDED, ...CLASSIC_RENDERER });
  });

  it('puts ~/.local/bin alone on PATH when this app has none', () => {
    const env = buildTabEnv(failedRead, { parentEnv: { HOME: '/Users/me' }, localBin: '/Users/me/.local/bin' });
    expect(env.env.PATH).toBe('/Users/me/.local/bin');
  });
});

describe('the tab environment from a real read', () => {
  const platform = process.platform;

  beforeEach(() => {
    resetLoginShellEnvCache();
    execFileMock.mockReset();
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.unstubAllEnvs();
  });

  /* The shell prints what it started with, as a real one does for every
     variable no startup file changes, plus what the user's .zshrc exports.
     Like execFile, it starts from this process's environment when the call
     passes none. */
  function shellWithStartupFile(exports: Record<string, string>): void {
    execFileMock.mockImplementation((_file: string, _args: string[], options: { env?: NodeJS.ProcessEnv }, callback: (error: null, stdout: string, stderr: string) => void) => {
      const started = Object.fromEntries(Object.entries(options.env ?? process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
      callback(null, `${START}${envOutput({ ...started, ...exports })}${END}`, '');
    });
  }

  it("holds no provider or Cowork variable this app was launched with, and keeps the one the user's startup file exports", async () => {
    for (const [name, value] of Object.entries(COWORK_SET)) vi.stubEnv(name, value);
    vi.stubEnv('PATH', '/usr/bin:/bin');
    shellWithStartupFile({ ANTHROPIC_API_KEY: 'sk-ant-api03-users-own-export', PATH: '/Users/me/.local/bin:/usr/bin:/bin' });
    const { env } = buildTabEnv(await readLoginShellEnv());
    const names = Object.keys(env);
    expect(names.filter((name) => /^(COWORK_|MINDSHUB_|OPENAI_)/.test(name))).toEqual([]);
    expect(names.filter((name) => name.startsWith('ANTHROPIC_'))).toEqual(['ANTHROPIC_API_KEY']);
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-api03-users-own-export');
    expect(env.PATH).toBe('/Users/me/.local/bin:/usr/bin:/bin');
  });
});

describe('withWorktreePorts', () => {
  const env = { PATH: '/usr/bin', HOME: '/Users/me', PORT: '3000' };

  it('sets each port as a string and replaces the shell value of the same name', () => {
    expect(withWorktreePorts(env, { PORT: 41020, API_PORT: 41021 })).toEqual({
      ok: true, env: { PATH: '/usr/bin', HOME: '/Users/me', PORT: '41020', API_PORT: '41021' },
    });
  });

  it.each(['PATH', 'path', 'Home', 'TERM', 'CLAUDE_CONFIG_DIR', 'mindshub_codex_api_key', 'COLORTERM', ...Object.keys(TAB_ENV_ADDED), ...Object.keys(CLASSIC_RENDERER)])(
    'refuses the reserved name %s and leaves the environment alone', (name) => {
      expect(withWorktreePorts(env, { PORT: 41020, [name]: 41021 })).toEqual({ ok: false, name });
      expect(env).toEqual({ PATH: '/usr/bin', HOME: '/Users/me', PORT: '3000' });
    });
});
