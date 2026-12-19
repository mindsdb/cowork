import { afterEach, describe, expect, it } from 'vitest';

import { sanitizedParentEnv } from './agent-env';

const originalPlatform = process.platform;
function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value, configurable: true });
}

/* Every name the Claude Code launch drops: what Claude Code 2.1.322's
   child-environment builder sets on its tools' and hooks' processes, what it
   sets on its MCP servers, what an IDE, the desktop app or the Agent SDK sets
   on the claude it starts, what turns off transcript saving or trusts a
   folder without asking, and a file descriptor number, which names nothing in
   the relaunched claude. */
const DROPPED_FOR_CLAUDE_CODE: NodeJS.ProcessEnv = {
  CLAUDECODE: '1',
  CLAUDE_CODE_SESSION_ID: 'outer-session',
  CLAUDE_CODE_CHILD_SESSION: '1',
  CLAUDE_CODE_SESSION_ATTENDED: '1',
  CLAUDE_PID: '4242',
  CLAUDE_EFFORT: 'high',
  AI_AGENT: 'claude-code_2-1-322_agent',
  TRACEPARENT: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
  CLAUDE_CODE_CHROME_MCP_ORG_DENIED: '1',
  CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
  CLAUDE_CODE_SSE_PORT: '12345',
  CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: '3',
  CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR: '4',
  CLAUDE_CODE_SANDBOXED: '1',
  CLAUDE_CODE_SESSION_KIND: 'bg',
  CLAUDE_BG_WORKSPACE_TRUSTED: '1',
  CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/4242.sock',
  CLAUDE_CODE_MESSAGING_TOKEN: 'outer-messaging-token',
  CLAUDE_CODE_EXECPATH: '/Users/me/.local/bin/claude',
  CLAUDE_CODE_CHILD_NOTES_DIR: '/tmp/claude-notes/outer-session',
};

/* The user's own CLAUDE_CODE_* settings, which reach the Claude Code CLI:
   provider and sign-in, a gateway workaround, privacy, limits and tuning, and
   a name this list doesn't know. */
const USERS_OWN_CLAUDE_CODE_SETTINGS: NodeJS.ProcessEnv = {
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '1',
  CLAUDE_CODE_SKIP_BEDROCK_AUTH: '1',
  CLAUDE_CODE_OAUTH_TOKEN: 'the-users-own-sign-in',
  CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'the-users-own-refresh',
  CLAUDE_CODE_CLIENT_CERT: '/Users/someone/certs/client.crt',
  CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Program Files\\Git\\bin\\bash.exe',
  CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
  CLAUDE_CODE_API_KEY_HELPER_TTL_MS: '600000',
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000',
  CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS: '20000',
  CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
  CLAUDE_CODE_SOME_LATER_SETTING: '1',
  CLAUDE_ENV_FILE: '/Users/someone/.claude-env.sh',
};

describe('the environment an agent or a repository hook runs with', () => {
  afterEach(() => {
    setPlatform(originalPlatform);
  });

  const parent: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    HOME: '/Users/someone',
    SSH_AUTH_SOCK: '/tmp/agent.sock',
    GIT_AUTHOR_NAME: 'Someone',
    SOME_UNRELATED_VAR: 'keep-me',
    CLAUDECODE: '1',
    CLAUDE_CODE_CHILD_SESSION: '1',
    ANTHROPIC_API_KEY: 'sk-the-users-own',
    COWORK_AUTH_TOKEN: 'ab'.repeat(32),
    COWORK_HOME: '/Users/someone/.cowork-dev',
    COWORK_APP_SECRET_STDIN: '2',
    MINDSHUB_API_KEY: 'mdb_should_not_leak',
    OPENAI_API_KEY: 'sk-the-users-own-too',
    OPENAI_BASE_URL: 'https://example.test/v1',
  };

  it("drops only this app's and its server's families for a git call, and keeps the user's provider keys", () => {
    expect(sanitizedParentEnv(parent)).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/someone',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
      GIT_AUTHOR_NAME: 'Someone',
      SOME_UNRELATED_VAR: 'keep-me',
      CLAUDECODE: '1',
      CLAUDE_CODE_CHILD_SESSION: '1',
      ANTHROPIC_API_KEY: 'sk-the-users-own',
      OPENAI_API_KEY: 'sk-the-users-own-too',
      OPENAI_BASE_URL: 'https://example.test/v1',
    });
  });

  it("keeps a parent session's markers for a git call, which they don't change", () => {
    const env = { PATH: '/usr/bin', ...DROPPED_FOR_CLAUDE_CODE, ...USERS_OWN_CLAUDE_CODE_SETTINGS };

    expect(sanitizedParentEnv(env)).toEqual(env);
  });

  it("also drops Claude Code's own markers for the Claude Code CLI, and keeps the user's own ANTHROPIC_* and OPENAI_*", () => {
    expect(sanitizedParentEnv(parent, { forClaudeCode: true })).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/someone',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
      GIT_AUTHOR_NAME: 'Someone',
      SOME_UNRELATED_VAR: 'keep-me',
      ANTHROPIC_API_KEY: 'sk-the-users-own',
      OPENAI_API_KEY: 'sk-the-users-own-too',
      OPENAI_BASE_URL: 'https://example.test/v1',
    });
  });

  it('drops exactly what a parent session sets on its children and what would turn off transcript saving or skip the trust prompt, for the Claude Code CLI', () => {
    expect(sanitizedParentEnv({ PATH: '/usr/bin', ...DROPPED_FOR_CLAUDE_CODE }, { forClaudeCode: true })).toEqual({ PATH: '/usr/bin' });
  });

  it("keeps every other CLAUDE_CODE_* name, the user's own settings, for the Claude Code CLI", () => {
    const env = { PATH: '/usr/bin', ...USERS_OWN_CLAUDE_CODE_SETTINGS, ...DROPPED_FOR_CLAUDE_CODE };

    expect(sanitizedParentEnv(env, { forClaudeCode: true })).toEqual({ PATH: '/usr/bin', ...USERS_OWN_CLAUDE_CODE_SETTINGS });
  });

  it("drops a factory dev run's launch values for both the Claude Code CLI and a git call", () => {
    const factoryRun = {
      ...parent,
      COWORK_DEV_HOME: '/Users/someone/factory-home',
      COWORK_SERVER_DIR: '/Users/someone/cowork-server',
      MINDS_API_HOST: 'https://api.mindshub.ai',
      UV_NO_SYNC: '1',
    };

    for (const env of [sanitizedParentEnv(factoryRun), sanitizedParentEnv(factoryRun, { forClaudeCode: true })]) {
      expect(env).not.toHaveProperty('COWORK_DEV_HOME');
      expect(env).not.toHaveProperty('COWORK_SERVER_DIR');
      expect(env).not.toHaveProperty('MINDS_API_HOST');
      expect(env).not.toHaveProperty('UV_NO_SYNC');
      expect(env).toHaveProperty('PATH', '/usr/bin');
    }
  });

  it('matches the names whole, so a name that merely contains or starts with one stays', () => {
    const kept = { MY_COWORK_SETTING: 'a', NOT_ANTHROPIC_KEY: 'b', XMINDSHUB_URL: 'c', CLAUDECODE_EXTRA: 'd', CLAUDE_PIDS: 'e', CLAUDE_CODE_SESSION_ID_FILE: 'f', MY_CLAUDE_CODE_ENTRYPOINT: 'g' };

    expect(sanitizedParentEnv(kept, { forClaudeCode: true })).toEqual(kept);
  });

  it('matches the families in any case on Windows, whose variable names ignore case', () => {
    setPlatform('win32');
    const mixed = { Path: 'C:\\Windows', Cowork_Home: 'C:\\cowork', mindshub_api_key: 'mdb_x', Anthropic_Api_Key: 'sk-x', ClaudeCode: '1' };

    expect(sanitizedParentEnv(mixed)).toEqual({ Path: 'C:\\Windows', Anthropic_Api_Key: 'sk-x', ClaudeCode: '1' });
    expect(sanitizedParentEnv(mixed, { forClaudeCode: true })).toEqual({ Path: 'C:\\Windows', Anthropic_Api_Key: 'sk-x' });
  });

  it("keeps and drops Claude Code's names in any case on Windows", () => {
    setPlatform('win32');
    const mixed = {
      Path: 'C:\\Windows',
      Claude_Code_Use_Bedrock: '1',
      claude_code_disable_experimental_betas: '1',
      Claude_Code_Git_Bash_Path: 'C:\\Git\\bin\\bash.exe',
      claude_code_child_session: '1',
      Claude_Code_Entrypoint: 'claude-vscode',
      claude_code_sandboxed: '1',
      Claude_Pid: '4242',
      Ai_Agent: 'claude-code_2-1-322_agent',
      TraceParent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
    };

    expect(sanitizedParentEnv(mixed, { forClaudeCode: true })).toEqual({
      Path: 'C:\\Windows',
      Claude_Code_Use_Bedrock: '1',
      claude_code_disable_experimental_betas: '1',
      Claude_Code_Git_Bash_Path: 'C:\\Git\\bin\\bash.exe',
    });
  });

  it('matches the families by case elsewhere, where a differently cased name is another variable', () => {
    setPlatform('linux');
    const mixed = { Cowork_Home: '/home/someone/cowork', COWORK_HOME: '/home/someone/.cowork', Claude_Pid: '1', CLAUDE_PID: '2' };

    expect(sanitizedParentEnv(mixed)).toEqual({ Cowork_Home: '/home/someone/cowork', Claude_Pid: '1', CLAUDE_PID: '2' });
    expect(sanitizedParentEnv(mixed, { forClaudeCode: true })).toEqual({ Cowork_Home: '/home/someone/cowork', Claude_Pid: '1' });
  });

  it("reads this process's own environment by default", () => {
    process.env.MINDSHUB_SECRET_FOR_THIS_TEST = 'x';
    try {
      expect(sanitizedParentEnv()).not.toHaveProperty('MINDSHUB_SECRET_FOR_THIS_TEST');
    } finally {
      delete process.env.MINDSHUB_SECRET_FOR_THIS_TEST;
    }
  });
});

/* Made up, in the shape auth issues: "mdb_", an 8-character prefix, a dot
   and a 32-character secret. */
const KEY_SHAPED = ['mdb_tEst0nly', 'Q7wErTy9uIoP3aSdFgH2jKlZxCvBnM45'].join('.');

describe('the account credentials a Claude Code process never inherits', () => {
  it('drops a variable that holds a key-shaped mdb_ value or a MindsDB sign-in token anywhere in its value', () => {
    const jwt = ['eyJ0eXAiOiJKV1QifQ', Buffer.from(JSON.stringify({ iss: 'https://login.example.test/realms/mindsdb' })).toString('base64url'), 'test'].join('.');
    const result = sanitizedParentEnv({
      HEADER: JSON.stringify({ Authorization: 'Bearer ' + jwt }),
      CUSTOM: JSON.stringify({ key: KEY_SHAPED }),
      BARE_KEY: KEY_SHAPED,
      GATEWAY_URL: `https://gateway.example.test/v1?key=${KEY_SHAPED}`,
      ANTHROPIC_API_KEY: 'own-anthropic-key',
    }, { forClaudeCode: true });
    expect(Object.keys(result)).toEqual(['ANTHROPIC_API_KEY']);
  });

  it('keeps a variable that merely contains "mdb_", and keeps every value for a git call', () => {
    const unrelated = {
      PATH: '/usr/bin:/Users/someone/tools/cmdb_cli/bin',
      HF_DATASETS: 'imdb_reviews',
      DATABASE_URL: 'postgres://db.example.test/mdb_analytics',
      PYTHONPATH: '/Users/someone/src/rmdb_utils',
      SHORT_SECRET: 'mdb_tEst0nly.tooShort',
    };
    expect(sanitizedParentEnv(unrelated, { forClaudeCode: true })).toEqual(unrelated);
    expect(sanitizedParentEnv({ BARE_KEY: KEY_SHAPED })).toEqual({ BARE_KEY: KEY_SHAPED });
  });
});
