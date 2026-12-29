import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  autoModeDisabled,
  hooksMayBeOff,
  claudeConfigDirFromEnv,
  claudeConfigLocations,
  diskConfigFiles,
  argsNameLinearOrGitHub,
  isLinearOrGitHubServer,
  launchHooksMayBeOff,
  pluginToolServerName,
  readClaudePermissionKeys,
  readClaudeSettingsKeys,
  toolServerName,
  withClaudeConfigDir,
  type ConfigFiles,
  type ConfigReadOptions,
  type McpServerKey,
  type PermissionKeysSources,
  type SettingsFileKeys,
} from './permission-keys';

/* A file's text, or the errno code its read fails with. */
type FakeFile = string | { readonly code: string };

function fakeFiles(files: Readonly<Record<string, FakeFile>>): ConfigFiles & { readonly asked: string[]; readonly options: Map<string, ConfigReadOptions | undefined> } {
  const asked: string[] = [];
  const options = new Map<string, ConfigReadOptions | undefined>();
  return {
    asked,
    options,
    async readText(path, _maxBytes, readOptions) {
      asked.push(path);
      options.set(path, readOptions);
      const file = Object.hasOwn(files, path) ? files[path] : { code: 'ENOENT' };
      if (typeof file === 'string') return file;
      throw Object.assign(new Error(file.code), { code: file.code });
    },
  };
}

const json = (value: unknown): string => JSON.stringify(value);

/* Managed settings that keep the hooks a launch passes from running, and
   ones that don't: cowork-server's hooks_locked follows the same cases for
   the three managed keys. */
const STOPPING: ReadonlyArray<Readonly<Record<string, unknown>>> = [
  { disableAllHooks: true },
  { allowManagedHooksOnly: true }, { allowManagedHooksOnly: 'true' }, { allowManagedHooksOnly: 1 }, { allowManagedHooksOnly: '' },
  { strictPluginOnlyCustomization: true }, { strictPluginOnlyCustomization: ['skills', 'hooks'] }, { strictPluginOnlyCustomization: 'hooks' },
  { strictPluginOnlyCustomization: 'false' }, { strictPluginOnlyCustomization: {} },
  { env: { CLAUDE_CODE_SAFE_MODE: '1' } }, { env: { CLAUDE_CODE_SAFE_MODE: true } },
];
const HARMLESS: ReadonlyArray<Readonly<Record<string, unknown>>> = [
  {}, { disableAllHooks: false }, { disableAllHooks: 'true' }, { disableAllHooks: 1 },
  { allowManagedHooksOnly: false }, { allowManagedHooksOnly: 'false' }, { allowManagedHooksOnly: null },
  { strictPluginOnlyCustomization: false }, { strictPluginOnlyCustomization: null }, { strictPluginOnlyCustomization: [] },
  { strictPluginOnlyCustomization: ['skills'] },
  { env: { CLAUDE_CODE_SAFE_MODE: '0' } }, { env: { CLAUDE_CODE_SAFE_MODE: false } }, { env: 'CLAUDE_CODE_SAFE_MODE=1' },
];

const HOME = '/Users/tester';
const WORKTREE = '/w/repo-wt';
const MAIN = '/w/repo';
const MANAGED = '/Library/Application Support/ClaudeCode';
const PLUGINS = `${HOME}/.claude/plugins`;

function sources(files: Readonly<Record<string, FakeFile>>, overrides: Partial<PermissionKeysSources> = {}): PermissionKeysSources {
  return {
    ...claudeConfigLocations({}, HOME),
    workingFolder: WORKTREE,
    mainCheckoutRoot: MAIN,
    managedDir: MANAGED,
    files: fakeFiles(files),
    ...overrides,
  };
}

function installed(plugins: Record<string, { scope: string; installPath: string; projectPath?: string }[]>): string {
  return json({ version: 2, plugins });
}

function names(servers: readonly McpServerKey[]): string[] {
  return servers.map((server) => server.toolServer);
}

/* A settings file's keys as the reader returns them. */
function settingsKeys(scope: SettingsFileKeys['scope'], path: string, permissions: Partial<SettingsFileKeys['permissions']> = {},
  fields: Partial<Omit<SettingsFileKeys, 'scope' | 'path' | 'permissions'>> = {}): SettingsFileKeys {
  return { scope, path, permissions: { defaultMode: null, allow: [], ask: [], deny: [], ...permissions }, disablesAutoMode: false, disablesHooks: false, enabledPlugins: {}, ...fields };
}

describe('readClaudePermissionKeys', () => {
  it('reads the permission keys of every settings file, highest scope first, the main checkout’s local file before the working folder’s', async () => {
    const files = {
      [`${MANAGED}/managed-settings.json`]: json({ permissions: { deny: ['Bash(curl:*)'] } }),
      [`${MAIN}/.claude/settings.local.json`]: json({ permissions: { allow: ['Bash(npm test:*)'] } }),
      [`${WORKTREE}/.claude/settings.local.json`]: json({ permissions: { allow: ['Bash(legacy:*)'], defaultMode: 'dontAsk' } }),
      [`${WORKTREE}/.claude/settings.json`]: json({ permissions: { ask: ['Bash(git push:*)'], defaultMode: 'plan' } }),
      [`${HOME}/.claude/settings.json`]: json({
        permissions: { defaultMode: 'acceptEdits', allow: ['Read', 7, null], ask: 'Bash', deny: [] },
        model: 'opus',
        env: { SECRET: 'x' },
      }),
    };
    const keys = await readClaudePermissionKeys(sources(files));
    expect(keys.unreadable).toEqual([]);
    expect(keys.settings).toEqual([
      settingsKeys('managed', `${MANAGED}/managed-settings.json`, { deny: ['Bash(curl:*)'] }),
      settingsKeys('local', `${MAIN}/.claude/settings.local.json`, { allow: ['Bash(npm test:*)'] }),
      settingsKeys('local', `${WORKTREE}/.claude/settings.local.json`, { allow: ['Bash(legacy:*)'], defaultMode: 'dontAsk' }),
      settingsKeys('project', `${WORKTREE}/.claude/settings.json`, { defaultMode: 'plan', ask: ['Bash(git push:*)'] }),
      settingsKeys('user', `${HOME}/.claude/settings.json`, { defaultMode: 'acceptEdits', allow: ['Read'] }),
    ]);
    expect(JSON.stringify(keys)).not.toContain('SECRET');
  });

  it('reads local settings from the working folder when it is not a worktree', async () => {
    const files = { [`${MAIN}/.claude/settings.local.json`]: json({ permissions: { allow: ['Edit'] } }) };
    const keys = await readClaudePermissionKeys(sources(files, { workingFolder: MAIN, mainCheckoutRoot: null }));
    expect(keys.settings.map((file) => [file.scope, file.path])).toEqual([['local', `${MAIN}/.claude/settings.local.json`]]);
  });

  describe('a settings file as Claude Code parses it', () => {
    it.each([
      ['a byte-order mark', `\uFEFF${json({ permissions: { defaultMode: 'bypassPermissions' } })}`, 'bypassPermissions'],
      ['manual, its name for default', json({ permissions: { defaultMode: 'manual' } }), 'default'],
      ['an empty file', '', null],
      ['a whitespace-only file', ' \n\t\n', null],
    ] as const)('reads a user file with %s', async (_case, text, defaultMode) => {
      const keys = await readClaudePermissionKeys(sources({ [`${HOME}/.claude/settings.json`]: text }));
      expect(keys.unreadable).toEqual([]);
      expect(keys.settings).toEqual([settingsKeys('user', `${HOME}/.claude/settings.json`, { defaultMode })]);
    });

    it.each(['local', 'project'] as const)('reads an empty %s file as no settings, never as unknown', async (scope) => {
      const path = scope === 'local' ? `${MAIN}/.claude/settings.local.json` : `${WORKTREE}/.claude/settings.json`;
      const keys = await readClaudePermissionKeys(sources({ [path]: '\n' }));
      expect(keys).toMatchObject({ settings: [settingsKeys(scope, path)], unreadable: [] });
    });

    it('reads disableAutoMode set to "disable" at the top or under permissions, and names a file that sets it to anything else', async () => {
      const keys = await readClaudePermissionKeys(sources({
        [`${MANAGED}/managed-settings.json`]: json({ disableAutoMode: 'disable' }),
        [`${MAIN}/.claude/settings.local.json`]: json({ permissions: { defaultMode: 'plan', disableAutoMode: false } }),
        [`${WORKTREE}/.claude/settings.json`]: json({ permissions: { disableAutoMode: 'disable' } }),
        [`${HOME}/.claude/settings.json`]: json({ disableAutoMode: true, permissions: { defaultMode: 'dontAsk' } }),
      }));
      expect(keys.settings.map((file) => [file.scope, file.disablesAutoMode])).toEqual([['managed', true], ['project', true]]);
      expect(keys.unreadable).toEqual([
        { path: `${MAIN}/.claude/settings.local.json`, reason: 'bad_shape', scope: 'local' },
        { path: `${HOME}/.claude/settings.json`, reason: 'bad_shape', scope: 'user' },
      ]);
      expect(autoModeDisabled(keys.settings)).toBe(true);
      expect(autoModeDisabled(keys.settings.filter((file) => file.scope === 'managed'))).toBe(true);
      expect(autoModeDisabled([])).toBe(false);
    });

    /* The read gate is a hook, so a file that can keep the launch's hooks
       from running keeps the Linear and GitHub rules in auto mode. */
    it('reads disableAllHooks from any file, and allowManagedHooksOnly from a managed one only', async () => {
      const keys = await readClaudePermissionKeys(sources({
        [`${MANAGED}/managed-settings.json`]: json({ allowManagedHooksOnly: true }),
        [`${MAIN}/.claude/settings.local.json`]: json({ disableAllHooks: true }),
        [`${WORKTREE}/.claude/settings.json`]: json({ allowManagedHooksOnly: true, disableAllHooks: 'yes' }),
        [`${HOME}/.claude/settings.json`]: json({ disableAllHooks: false }),
      }));
      expect(keys.settings.map((file) => [file.scope, file.disablesHooks])).toEqual([
        ['managed', true], ['local', true], ['project', false], ['user', false],
      ]);
      expect(hooksMayBeOff(keys.settings)).toBe(true);
      expect(hooksMayBeOff(keys.settings.filter((file) => file.scope === 'project' || file.scope === 'user'))).toBe(false);
      expect(hooksMayBeOff([])).toBe(false);
    });

    it.each(STOPPING)('counts a managed file that holds %j as one that stops hooks', async (settings) => {
      const keys = await readClaudePermissionKeys(sources({ [`${MANAGED}/managed-settings.json`]: json(settings) }));
      expect(keys.settings[0].disablesHooks).toBe(true);
      expect(keys.managedElsewhereStopsHooks).toBe(false);
    });

    it.each(HARMLESS)('counts no managed file that holds %j', async (settings) => {
      const keys = await readClaudePermissionKeys(sources({ [`${MANAGED}/managed-settings.json`]: json(settings) }));
      expect(keys.settings[0].disablesHooks).toBe(false);
    });

    it('takes a lock from managed files alone, and safe mode from the env of managed and user files alone', async () => {
      const text = json({ allowManagedHooksOnly: true, strictPluginOnlyCustomization: true });
      const safe = json({ env: { CLAUDE_CODE_SAFE_MODE: '1' } });
      const paths = {
        managed: `${MANAGED}/managed-settings.json`, local: `${MAIN}/.claude/settings.local.json`,
        project: `${WORKTREE}/.claude/settings.json`, user: `${HOME}/.claude/settings.json`,
      };
      const stopping = async (file: string) => {
        const keys = await readClaudePermissionKeys(sources(Object.fromEntries(Object.values(paths).map((path) => [path, file]))));
        return keys.settings.filter(({ disablesHooks }) => disablesHooks).map(({ scope }) => scope);
      };
      expect(await stopping(text)).toEqual(['managed']);
      expect(await stopping(safe)).toEqual(['managed', 'user']);
    });
  });

  /* Managed settings Claude Code reads from elsewhere than the managed
     files. None of them can stop a launch, whatever state it is in. */
  describe('managed settings outside the settings files', () => {
    const REMOTE = `${HOME}/.claude/remote-settings.json`;
    const PREFERENCES = '/Library/Managed Preferences';
    const MACHINE_PROFILE = `${PREFERENCES}/com.anthropic.claudecode.plist`;
    const USER_PROFILE = `${PREFERENCES}/${userInfo().username}/com.anthropic.claudecode.plist`;
    /* A profile's bytes here are the JSON plutil would give. */
    const read = async (files: Readonly<Record<string, FakeFile>>, overrides: Partial<PermissionKeysSources> = {}) => {
      const fake = fakeFiles(files);
      const keys = await readClaudePermissionKeys(sources({}, {
        files: { ...fake, readBytes: async (path, maxBytes) => Buffer.from(await fake.readText(path, maxBytes)) },
        platform: 'darwin', plistAsJson: async (bytes) => bytes.toString(), ...overrides,
      }));
      expect(keys.unreadable).toEqual([]);
      expect(keys.settings).toEqual([]);
      return keys.managedElsewhereStopsHooks;
    };

    it.each([['the cached server settings', REMOTE], ['the machine’s profile', MACHINE_PROFILE], ['the user’s profile', USER_PROFILE]])(
      'reads %s by the managed files’ rule, and counts one it can’t read or parse', async (_name, path) => {
        for (const settings of STOPPING) expect(await read({ [path]: json(settings) }), json(settings)).toBe(true);
        for (const settings of HARMLESS) expect(await read({ [path]: json(settings) }), json(settings)).toBe(false);
        for (const broken of ['', '{"allowManagedHooksOnly":', '[]', 'null', { code: 'EACCES' }, { code: 'EFBIG' }, { code: 'ELOOP' }]) {
          expect(await read({ [path]: broken }), json(broken)).toBe(true);
        }
      },
    );

    it('is false with none of them there', async () => {
      expect(await read({})).toBe(false);
    });

    it('reads the cache of the config folder the tab runs with', async () => {
      const moved = claudeConfigLocations({ CLAUDE_CONFIG_DIR: '/cfg' }, HOME);
      expect(await read({ '/cfg/remote-settings.json': json({ allowManagedHooksOnly: true }) }, moved)).toBe(true);
      expect(await read({ [REMOTE]: json({ allowManagedHooksOnly: true }) }, moved)).toBe(false);
    });

    it('counts a profile plutil can’t convert, even when plutil itself is missing', async () => {
      const failing = async (): Promise<string> => { throw Object.assign(new Error('spawn /usr/bin/plutil ENOENT'), { code: 'ENOENT' }); };
      expect(await read({ [MACHINE_PROFILE]: 'bplist00' }, { plistAsJson: failing })).toBe(true);
      expect(await read({}, { plistAsJson: failing })).toBe(false);
    });

    it('reads no profile on another platform', async () => {
      expect(await read({ [MACHINE_PROFILE]: json({ allowManagedHooksOnly: true }) }, { platform: 'linux' })).toBe(false);
    });
  });

  describe('the local and project files around the home folder', () => {
    it('reads no project or local file when the working folder’s settings file is the user’s own', async () => {
      const files = fakeFiles({ [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'auto' } }) });
      const keys = await readClaudeSettingsKeys(sources({}, { workingFolder: HOME, mainCheckoutRoot: null, files }));
      expect(keys.settings.map((file) => [file.scope, file.permissions.defaultMode])).toEqual([['user', 'auto']]);
      expect(files.asked).not.toContain(`${HOME}/.claude/settings.local.json`);
    });

    it('reads the home folder’s project file when CLAUDE_CONFIG_DIR moves the user’s file elsewhere', async () => {
      const keys = await readClaudeSettingsKeys(sources({
        [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'plan' } }),
        '/cfg/settings.json': json({ permissions: { defaultMode: 'dontAsk' } }),
      }, { ...claudeConfigLocations({ CLAUDE_CONFIG_DIR: '/cfg' }, HOME), workingFolder: HOME, mainCheckoutRoot: null }));
      expect(keys.settings.map((file) => [file.scope, file.path])).toEqual([['project', `${HOME}/.claude/settings.json`], ['user', '/cfg/settings.json']]);
    });

    it('keeps the local file beside the project file when the repository root is the home folder', async () => {
      const notes = `${HOME}/notes`;
      const files = fakeFiles({
        [`${notes}/.claude/settings.local.json`]: json({ permissions: { defaultMode: 'dontAsk' } }),
        [`${HOME}/.claude/settings.local.json`]: json({ permissions: { defaultMode: 'plan' } }),
      });
      const keys = await readClaudeSettingsKeys(sources({}, { workingFolder: notes, mainCheckoutRoot: HOME, files }));
      expect(keys.settings.map((file) => [file.scope, file.path, file.permissions.defaultMode])).toEqual([['local', `${notes}/.claude/settings.local.json`, 'dontAsk']]);
      expect(files.asked).not.toContain(`${HOME}/.claude/settings.local.json`);
    });
  });

  describe('the shared settings file at the base ref', () => {
    const sharedAt = (text: FakeFile) => ({
      label: 'main:.claude/settings.json',
      readText: async () => {
        if (typeof text === 'string') return text;
        throw Object.assign(new Error(text.code), { code: text.code });
      },
    });

    it('reads it in place of the working folder’s own, and keeps the local file of the root', async () => {
      const files = fakeFiles({
        [`${WORKTREE}/.claude/settings.json`]: json({ permissions: { defaultMode: 'plan' } }),
        [`${MAIN}/.claude/settings.local.json`]: json({ permissions: { allow: ['Edit'] } }),
      });
      const keys = await readClaudeSettingsKeys(sources({}, { files, sharedSettings: sharedAt(json({ permissions: { defaultMode: 'dontAsk' } })) }));
      expect(keys.settings.map((file) => [file.scope, file.path, file.permissions.defaultMode])).toEqual([
        ['local', `${MAIN}/.claude/settings.local.json`, null],
        ['project', 'main:.claude/settings.json', 'dontAsk'],
      ]);
      expect(files.asked).not.toContain(`${WORKTREE}/.claude/settings.json`);
    });

    it('reads a ref or path that isn’t there as no file, and any other failure as unreadable', async () => {
      expect(await readClaudeSettingsKeys(sources({}, { sharedSettings: sharedAt({ code: 'ENOENT' }) }))).toEqual({ settings: [], unreadable: [] });
      expect((await readClaudeSettingsKeys(sources({}, { sharedSettings: sharedAt({ code: 'EFBIG' }) }))).unreadable)
        .toEqual([{ path: 'main:.claude/settings.json', reason: 'too_large', scope: 'project' }]);
    });
  });

  it('reads the config folder’s settings.json and remote-settings.json through their links, and every other file with none followed', async () => {
    const files = fakeFiles({});
    await readClaudePermissionKeys(sources({}, { files }));
    const linked = [`${HOME}/.claude/settings.json`, `${HOME}/.claude/remote-settings.json`];
    for (const path of linked) expect(files.options.get(path), path).toEqual({ followLinks: true });
    for (const [path, options] of files.options) if (!linked.includes(path)) expect(options, path).toBeUndefined();
  });

  it('reads the settings files alone for the permission line, and no .claude.json, .mcp.json or plugin file', async () => {
    const files = fakeFiles({ [`${PLUGINS}/installed_plugins.json`]: installed({ 'tools@m': [{ scope: 'user', installPath: '/p/tools' }] }) });
    await readClaudeSettingsKeys(sources({}, { files }));
    expect(files.asked.sort()).toEqual([
      `${MANAGED}/managed-settings.json`,
      `${MAIN}/.claude/settings.local.json`,
      `${WORKTREE}/.claude/settings.local.json`,
      `${WORKTREE}/.claude/settings.json`,
      `${HOME}/.claude/settings.json`,
    ].sort());
  });

  it('reads each MCP server of the user, local, project and managed scopes', async () => {
    const files = {
      [`${HOME}/.claude.json`]: json({
        mcpServers: { 'linear': { type: 'http', url: 'https://mcp.linear.app/mcp' } },
        projects: {
          [MAIN]: { mcpServers: { 'db tools': { command: 'npx', args: ['db-mcp'] } } },
          [WORKTREE]: { mcpServers: {} },
          '/elsewhere': { mcpServers: { other: { command: 'other' } } },
        },
        oauthAccount: { emailAddress: 'someone@example.com' },
      }),
      [`${WORKTREE}/.mcp.json`]: json({ mcpServers: { github: { command: '/usr/local/bin/github-mcp-server' } } }),
      [`${MANAGED}/managed-mcp.json`]: json({ mcpServers: { 'corp.search': { url: 'https://search.corp.example/mcp' } } }),
    };
    const keys = await readClaudePermissionKeys(sources(files));
    expect(keys.unreadable).toEqual([]);
    expect(keys.mcpServers).toEqual([
      { name: 'linear', toolServer: 'linear', url: 'https://mcp.linear.app/mcp', command: null, argsNameLinearOrGitHub: false, source: { kind: 'user' } },
      { name: 'db tools', toolServer: 'db_tools', url: null, command: 'npx', argsNameLinearOrGitHub: false, source: { kind: 'local', projectPath: MAIN } },
      { name: 'github', toolServer: 'github', url: null, command: '/usr/local/bin/github-mcp-server', argsNameLinearOrGitHub: false, source: { kind: 'project' } },
      { name: 'corp.search', toolServer: 'corp_search', url: 'https://search.corp.example/mcp', command: null, argsNameLinearOrGitHub: false, source: { kind: 'managed' } },
    ]);
  });

  it('never returns a server env, headers or args value, nor anything else of the files', async () => {
    const planted = ['PLANTED-ENV-VALUE', 'PLANTED-HEADER-VALUE', 'PLANTED-ARG-VALUE', 'PLANTED-OAUTH-VALUE'];
    const server = {
      command: 'npx',
      url: 'https://mcp.linear.app/mcp',
      env: { LINEAR_API_KEY: planted[0] },
      headers: { Authorization: `Bearer ${planted[1]}` },
      args: ['--token', planted[2]],
    };
    const files = {
      [`${HOME}/.claude.json`]: json({
        mcpServers: { linear: server },
        projects: { [WORKTREE]: { mcpServers: { linear2: server } } },
        oauthAccount: { accessToken: planted[3] },
      }),
      [`${WORKTREE}/.mcp.json`]: json({ mcpServers: { linear3: server } }),
      [`${MANAGED}/managed-mcp.json`]: json({ mcpServers: { linear4: server } }),
      [`${PLUGINS}/installed_plugins.json`]: installed({ 'tools@market': [{ scope: 'user', installPath: '/p/tools' }] }),
      '/p/tools/.mcp.json': json({ linear5: server }),
    };
    const keys = await readClaudePermissionKeys(sources(files));
    expect(names(keys.mcpServers)).toEqual(['linear', 'linear2', 'linear3', 'linear4', 'plugin_tools_linear5']);
    const text = JSON.stringify(keys);
    for (const value of planted) expect(text).not.toContain(value);
  });

  it('notes a server whose arguments name GitHub, and keeps none of their values', async () => {
    const files = {
      [`${HOME}/.claude.json`]: json({
        mcpServers: { gh: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github', '--token', 'github_pat_PLANTED'] } },
      }),
    };
    const keys = await readClaudePermissionKeys(sources(files));
    expect(keys.mcpServers).toEqual([
      { name: 'gh', toolServer: 'gh', url: null, command: 'npx', argsNameLinearOrGitHub: true, source: { kind: 'user' } },
    ]);
    expect(isLinearOrGitHubServer(keys.mcpServers[0])).toBe(true);
    expect(JSON.stringify(keys)).not.toContain('github_pat_PLANTED');
  });

  describe('plugins', () => {
    const marketPlugin = (name: string): string => `/p/cache/market/${name}/1.0.0`;

    it('names a plugin server plugin_<plugin>_<server> after its manifest name, else its id', async () => {
      const files = {
        [`${PLUGINS}/installed_plugins.json`]: installed({
          'tools@market': [{ scope: 'user', installPath: marketPlugin('tools') }],
          'my.plugin@market': [{ scope: 'user', installPath: marketPlugin('my.plugin') }],
        }),
        [`${marketPlugin('tools')}/.claude-plugin/plugin.json`]: json({ name: 'Tools' }),
        [`${marketPlugin('tools')}/.mcp.json`]: json({ mcpServers: { 'linear': { url: 'https://mcp.linear.app/mcp' } } }),
        [`${marketPlugin('my.plugin')}/.mcp.json`]: json({ 'database-tools': { command: 'db' } }),
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(keys.mcpServers).toEqual([
        { name: 'linear', toolServer: 'plugin_Tools_linear', url: 'https://mcp.linear.app/mcp', command: null, argsNameLinearOrGitHub: false, source: { kind: 'plugin', pluginId: 'tools@market' } },
        { name: 'database-tools', toolServer: 'plugin_my_plugin_database-tools', url: null, command: 'db', argsNameLinearOrGitHub: false, source: { kind: 'plugin', pluginId: 'my.plugin@market' } },
      ]);
    });

    it('reads the servers the manifest names, inline, by file or in a list, and lets a later one replace an earlier', async () => {
      const root = marketPlugin('tools');
      const files = {
        [`${PLUGINS}/installed_plugins.json`]: installed({ 'tools@market': [{ scope: 'user', installPath: root }] }),
        [`${root}/.mcp.json`]: json({ mcpServers: { a: { command: 'first' }, b: { command: 'b' } } }),
        [`${root}/.claude-plugin/plugin.json`]: json({
          name: 'tools',
          mcpServers: ['./more.json', { a: { command: 'second' } }, './bundle.mcpb', '../outside.json'],
        }),
        [`${root}/more.json`]: json({ mcpServers: { c: { url: 'https://c.example' } } }),
        '/p/cache/market/outside.json': json({ mcpServers: { planted: { command: 'x' } } }),
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(keys.mcpServers.map((server) => [server.toolServer, server.command ?? server.url])).toEqual([
        ['plugin_tools_a', 'second'],
        ['plugin_tools_b', 'b'],
        ['plugin_tools_c', 'https://c.example'],
      ]);
      expect(keys.unreadable).toEqual([{ path: `${root}/.claude-plugin/plugin.json`, reason: 'bad_shape' }]);
    });

    it('skips a plugin the highest scope that names it turns off, and one off by default that no scope turns on', async () => {
      const plugin = (name: string) => [{ scope: 'user', installPath: marketPlugin(name) }];
      const files: Record<string, FakeFile> = {
        [`${PLUGINS}/installed_plugins.json`]: installed({
          'offInProject@m': plugin('offInProject'),
          'onInLocal@m': plugin('onInLocal'),
          'offByDefault@m': plugin('offByDefault'),
          'onDespiteDefault@m': plugin('onDespiteDefault'),
          'listed@m': plugin('listed'),
          'unnamed@m': plugin('unnamed'),
        }),
        [`${MAIN}/.claude/settings.local.json`]: json({ enabledPlugins: { 'onInLocal@m': true } }),
        [`${WORKTREE}/.claude/settings.json`]: json({ enabledPlugins: { 'offInProject@m': false, 'listed@m': ['x'] } }),
        [`${HOME}/.claude/settings.json`]: json({
          enabledPlugins: { 'offInProject@m': true, 'onInLocal@m': false, 'onDespiteDefault@m': true },
        }),
        [`${marketPlugin('offByDefault')}/.claude-plugin/plugin.json`]: json({ defaultEnabled: false }),
        [`${marketPlugin('onDespiteDefault')}/.claude-plugin/plugin.json`]: json({ defaultEnabled: false }),
      };
      for (const name of ['offInProject', 'onInLocal', 'offByDefault', 'onDespiteDefault', 'listed', 'unnamed']) {
        files[`${marketPlugin(name)}/.mcp.json`] = json({ srv: { command: name } });
      }
      const keys = await readClaudePermissionKeys(sources(files));
      expect(names(keys.mcpServers).sort()).toEqual(
        ['plugin_listed_srv', 'plugin_onDespiteDefault_srv', 'plugin_onInLocal_srv', 'plugin_unnamed_srv'].sort(),
      );
    });

    it('loads a project or local install only in its own project, and each install folder once', async () => {
      const files = {
        [`${PLUGINS}/installed_plugins.json`]: installed({
          'here@m': [{ scope: 'project', installPath: '/p/here', projectPath: MAIN }],
          'there@m': [{ scope: 'local', installPath: '/p/there', projectPath: '/elsewhere' }],
          'twice@m': [
            { scope: 'user', installPath: '/p/twice' },
            { scope: 'project', installPath: '/p/twice', projectPath: WORKTREE },
          ],
          'relative@m': [{ scope: 'user', installPath: 'p/relative' }],
        }),
        '/p/here/.mcp.json': json({ srv: { command: 'here' } }),
        '/p/there/.mcp.json': json({ srv: { command: 'there' } }),
        '/p/twice/.mcp.json': json({ srv: { command: 'twice' } }),
        'p/relative/.mcp.json': json({ srv: { command: 'relative' } }),
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(names(keys.mcpServers)).toEqual(['plugin_here_srv', 'plugin_twice_srv']);
    });

    it('reads the plugins folder CLAUDE_CODE_PLUGIN_CACHE_DIR names', async () => {
      const files = {
        '/cache/installed_plugins.json': installed({ 'tools@m': [{ scope: 'user', installPath: '/cache/tools' }] }),
        '/cache/tools/.mcp.json': json({ srv: { command: 'x' } }),
      };
      const locations = claudeConfigLocations({ CLAUDE_CODE_PLUGIN_CACHE_DIR: '/cache' }, HOME);
      const keys = await readClaudePermissionKeys(sources(files, locations));
      expect(names(keys.mcpServers)).toEqual(['plugin_tools_srv']);
    });
  });

  describe('a file it could not read', () => {
    const cases: [string, FakeFile, string][] = [
      ['permission_denied', { code: 'EACCES' }, 'EACCES'],
      ['permission_denied', { code: 'EPERM' }, 'EPERM'],
      ['not_a_file', { code: 'EISDIR' }, 'EISDIR'],
      ['too_large', { code: 'EFBIG' }, 'EFBIG'],
      ['io_error', { code: 'EIO' }, 'EIO'],
      ['io_error', { code: 'ELOOP' }, 'a link the read refuses'],
      ['not_json', '{"permissions": ', 'a cut-off file'],
      ['bad_shape', '[]', 'a list'],
      ['bad_shape', json({ permissions: ['Read'] }), 'permissions as a list'],
      ['bad_shape', json({ permissions: { defaultMode: 'Scope' } }), 'a defaultMode Claude Code’s schema rejects'],
      ['bad_shape', json({ permissions: { defaultMode: 5 } }), 'a defaultMode that is not text'],
    ];

    it.each(cases)('is named as %s for %s, with its settings scope, and the rest is still read', async (reason, file) => {
      const files = {
        [`${HOME}/.claude/settings.json`]: file,
        [`${WORKTREE}/.claude/settings.json`]: json({ permissions: { allow: ['Edit'] } }),
        [`${HOME}/.claude.json`]: json({ mcpServers: { linear: { command: 'linear-mcp' } } }),
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(keys.unreadable).toEqual([{ path: `${HOME}/.claude/settings.json`, reason, scope: 'user' }]);
      expect(keys.settings.map((settings) => settings.scope)).toEqual(['project']);
      expect(names(keys.mcpServers)).toEqual(['linear']);
    });

    it('names a file whose enabledPlugins is not an object, and still reads its permission keys', async () => {
      const files = { [`${HOME}/.claude/settings.json`]: json({ enabledPlugins: 'all', permissions: { defaultMode: 'bypassPermissions' } }) };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(keys.unreadable).toEqual([{ path: `${HOME}/.claude/settings.json`, reason: 'bad_shape', scope: 'user' }]);
      expect(keys.settings).toEqual([settingsKeys('user', `${HOME}/.claude/settings.json`, { defaultMode: 'bypassPermissions' })]);
    });

    it('treats a missing file as absent and a non-directory ancestor as unreadable', async () => {
      const files = { [`${HOME}/.claude/settings.json`]: { code: 'ENOENT' }, [`${WORKTREE}/.mcp.json`]: { code: 'ENOTDIR' } };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(keys).toEqual({
        settings: [], mcpServers: [], unreadable: [{ path: `${WORKTREE}/.mcp.json`, reason: 'io_error' }], managedElsewhereStopsHooks: false,
      });
    });

    it('names .claude.json and keeps its user servers when one project entry has the wrong shape', async () => {
      const files = {
        [`${HOME}/.claude.json`]: json({
          mcpServers: { github: { url: 'https://api.githubcopilot.com/mcp/' } },
          projects: { [WORKTREE]: { mcpServers: ['wrong'] }, [MAIN]: { mcpServers: { local: { command: 'x' } } } },
        }),
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(names(keys.mcpServers)).toEqual(['github', 'local']);
      expect(keys.unreadable).toEqual([{ path: `${HOME}/.claude.json`, reason: 'bad_shape' }]);
    });

    it('counts every installed plugin as on while a settings file can’t be read, so no Linear or GitHub server is missed', async () => {
      const root = (name: string): string => `/p/${name}`;
      const files: Record<string, FakeFile> = {
        [`${PLUGINS}/installed_plugins.json`]: installed({
          'offByDefault@m': [{ scope: 'user', installPath: root('offByDefault') }],
          'offInUser@m': [{ scope: 'user', installPath: root('offInUser') }],
        }),
        [`${root('offByDefault')}/.claude-plugin/plugin.json`]: json({ defaultEnabled: false }),
        [`${root('offByDefault')}/.mcp.json`]: json({ linear: { url: 'https://mcp.linear.app/mcp' } }),
        [`${root('offInUser')}/.mcp.json`]: json({ github: { command: 'github-mcp-server' } }),
        [`${HOME}/.claude/settings.json`]: json({ enabledPlugins: { 'offInUser@m': false } }),
        [`${MAIN}/.claude/settings.local.json`]: '{"enabledPlugins": {"offByDefault@m": true',
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(names(keys.mcpServers).sort()).toEqual(['plugin_offByDefault_linear', 'plugin_offInUser_github']);
      expect(keys.unreadable).toEqual([{ path: `${MAIN}/.claude/settings.local.json`, reason: 'not_json', scope: 'local' }]);
    });

    it('keeps a plugin’s own entry for a file it also read as a settings file', async () => {
      const claudeFolder = `${WORKTREE}/.claude`;
      const files = {
        [`${PLUGINS}/installed_plugins.json`]: installed({ 'odd@m': [{ scope: 'user', installPath: claudeFolder }] }),
        [`${claudeFolder}/.claude-plugin/plugin.json`]: json({ mcpServers: './settings.json' }),
        [`${claudeFolder}/settings.json`]: json({ permissions: ['Read'], mcpServers: 'not a map' }),
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(keys.unreadable).toEqual([
        { path: `${claudeFolder}/settings.json`, reason: 'bad_shape', scope: 'project' },
        { path: `${claudeFolder}/settings.json`, reason: 'bad_shape' },
      ]);
    });

    it('names an installed_plugins.json of another version and reads no plugin from it', async () => {
      const files = {
        [`${PLUGINS}/installed_plugins.json`]: json({ version: 1, plugins: { 'tools@m': '/p/tools' } }),
        '/p/tools/.mcp.json': json({ srv: { command: 'x' } }),
      };
      const keys = await readClaudePermissionKeys(sources(files));
      expect(keys.mcpServers).toEqual([]);
      expect(keys.unreadable).toEqual([{ path: `${PLUGINS}/installed_plugins.json`, reason: 'bad_shape' }]);
    });
  });

  it('asks for only the files it names when none is there', async () => {
    const files = fakeFiles({});
    await readClaudePermissionKeys(sources({}, { files }));
    expect(files.asked.sort()).toEqual(
      [
        `${MANAGED}/managed-settings.json`,
        `${MAIN}/.claude/settings.local.json`,
        `${WORKTREE}/.claude/settings.local.json`,
        `${WORKTREE}/.claude/settings.json`,
        `${HOME}/.claude/settings.json`,
        `${HOME}/.claude/remote-settings.json`,
        `${HOME}/.claude.json`,
        `${WORKTREE}/.mcp.json`,
        `${MANAGED}/managed-mcp.json`,
        `${PLUGINS}/installed_plugins.json`,
      ].sort(),
    );
  });
});

describe('launchHooksMayBeOff', () => {
  const on = { keys: { settings: [], managedElsewhereStopsHooks: false }, hooksLocked: false, tabEnv: {} };

  it('is true for each source alone', () => {
    const file: SettingsFileKeys = {
      scope: 'user', path: '/user/settings.json', enabledPlugins: {}, disablesAutoMode: false, disablesHooks: true,
      permissions: { defaultMode: null, allow: [], ask: [], deny: [] },
    };
    expect(launchHooksMayBeOff({ ...on, keys: { ...on.keys, settings: [file] } })).toBe(true);
    expect(launchHooksMayBeOff({ ...on, keys: { ...on.keys, managedElsewhereStopsHooks: true } })).toBe(true);
    expect(launchHooksMayBeOff({ ...on, hooksLocked: true })).toBe(true);
    for (const value of ['1', 'true', 'YES', ' on ']) expect(launchHooksMayBeOff({ ...on, tabEnv: { CLAUDE_CODE_SAFE_MODE: value } }), value).toBe(true);
  });

  it('is false with none of them, and for a safe mode variable that is off', () => {
    expect(launchHooksMayBeOff(on)).toBe(false);
    for (const value of ['0', 'false', 'no', 'off', '', '2', undefined]) {
      expect(launchHooksMayBeOff({ ...on, tabEnv: { CLAUDE_CODE_SAFE_MODE: value } }), String(value)).toBe(false);
    }
  });
});

describe('claudeConfigDirFromEnv', () => {
  it('is CLAUDE_CONFIG_DIR when it is absolute, else null', () => {
    expect(claudeConfigDirFromEnv({ CLAUDE_CONFIG_DIR: '/cfg' })).toBe('/cfg');
    expect(claudeConfigDirFromEnv({ CLAUDE_CONFIG_DIR: 'cfg' })).toBeNull();
    expect(claudeConfigDirFromEnv({ CLAUDE_CONFIG_DIR: '' })).toBeNull();
    expect(claudeConfigDirFromEnv({})).toBeNull();
  });
});

describe('claudeConfigLocations', () => {
  it('uses the home directory passed to the harness', () => {
    const locations = claudeConfigLocations({ HOME: '/fixture/home' }, HOME);
    expect(locations.globalConfigFile).toBe('/fixture/home/.claude.json');
    expect(locations.home).toBe('/fixture/home');
  });

  it('uses ~/.claude, ~/.claude.json and ~/.claude/plugins by default', () => {
    expect(claudeConfigLocations({}, HOME)).toEqual({
      home: HOME,
      configDir: `${HOME}/.claude`,
      globalConfigFile: `${HOME}/.claude.json`,
      pluginsDir: `${HOME}/.claude/plugins`,
    });
  });

  it('follows CLAUDE_CONFIG_DIR for all three and CLAUDE_CODE_PLUGIN_CACHE_DIR for plugins', () => {
    expect(claudeConfigLocations({ CLAUDE_CONFIG_DIR: '/cfg' }, HOME)).toEqual({
      home: HOME,
      configDir: '/cfg',
      globalConfigFile: '/cfg/.claude.json',
      pluginsDir: '/cfg/plugins',
    });
    expect(claudeConfigLocations({ CLAUDE_CONFIG_DIR: '/cfg', CLAUDE_CODE_PLUGIN_CACHE_DIR: '/cache' }, HOME).pluginsDir).toBe('/cache');
  });

  it('ignores a relative or empty value', () => {
    expect(claudeConfigLocations({ CLAUDE_CONFIG_DIR: 'cfg', CLAUDE_CODE_PLUGIN_CACHE_DIR: '' }, HOME)).toEqual(claudeConfigLocations({}, HOME));
  });

  /* Claude Code 2.1.352 reads its global config, trust entries included,
     from an older .config.json in the config folder while that file is
     there and not empty. */
  it('names a non-empty .config.json in the config folder as the global config file, and .claude.json beside an empty one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-config-locations-'));
    try {
      const own = join(dir, 'cfg');
      await mkdir(join(dir, '.claude'));
      await mkdir(own);
      expect(claudeConfigLocations({}, dir).globalConfigFile).toBe(join(dir, '.claude.json'));
      await writeFile(join(dir, '.claude', '.config.json'), '');
      expect(claudeConfigLocations({}, dir).globalConfigFile).toBe(join(dir, '.claude.json'));
      await writeFile(join(dir, '.claude', '.config.json'), '{"projects":{}}');
      expect(claudeConfigLocations({}, dir).globalConfigFile).toBe(join(dir, '.claude', '.config.json'));
      expect(claudeConfigLocations({ CLAUDE_CONFIG_DIR: own }, dir).globalConfigFile).toBe(join(own, '.claude.json'));
      await writeFile(join(own, '.config.json'), '{}');
      expect(claudeConfigLocations({ CLAUDE_CONFIG_DIR: own }, dir)).toEqual({
        home: dir, configDir: own, globalConfigFile: join(own, '.config.json'), pluginsDir: join(own, 'plugins'),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("asks the check it is given whether the config folder's .config.json is there", () => {
    const asked: string[] = [];
    const hasConfig = (path: string) => { asked.push(path); return true; };
    expect(claudeConfigLocations({ CLAUDE_CONFIG_DIR: '/cfg' }, HOME, hasConfig).globalConfigFile).toBe('/cfg/.config.json');
    expect(asked).toEqual(['/cfg/.config.json']);
  });

  /* Claude Code keeps a custom sign-in's global config in a file of its
     own, unless the older .config.json is there. */
  it('names .claude-custom-oauth.json while CLAUDE_CODE_CUSTOM_OAUTH_URL is set, and the older .config.json still first', () => {
    const none = () => false;
    const oauth = { CLAUDE_CODE_CUSTOM_OAUTH_URL: 'https://sign-in.example.com' };
    expect(claudeConfigLocations(oauth, HOME, none).globalConfigFile).toBe(join(HOME, '.claude-custom-oauth.json'));
    expect(claudeConfigLocations({ ...oauth, CLAUDE_CONFIG_DIR: '/cfg' }, HOME, none).globalConfigFile).toBe('/cfg/.claude-custom-oauth.json');
    expect(claudeConfigLocations({ CLAUDE_CODE_CUSTOM_OAUTH_URL: '' }, HOME, none).globalConfigFile).toBe(join(HOME, '.claude.json'));
    expect(claudeConfigLocations({ ...oauth, CLAUDE_CONFIG_DIR: '/cfg' }, HOME, () => true).globalConfigFile).toBe('/cfg/.config.json');
  });
});

describe('withClaudeConfigDir', () => {
  it('reaches the default ~/.claude with no CLAUDE_CONFIG_DIR, so the global config stays ~/.claude.json', () => {
    const env = withClaudeConfigDir({ PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/cfg' }, `${HOME}/.claude`, HOME);
    expect(env).toEqual({ PATH: '/usr/bin' });
    expect(claudeConfigLocations(env, HOME).globalConfigFile).toBe(`${HOME}/.claude.json`);
    expect(withClaudeConfigDir({ HOME: '/fixture/home' }, '/fixture/home/.claude', HOME)).toEqual({ HOME: '/fixture/home' });
  });

  it('names any other folder in CLAUDE_CONFIG_DIR', () => {
    expect(withClaudeConfigDir({ PATH: '/usr/bin' }, '/cfg', HOME)).toEqual({ PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/cfg' });
    expect(withClaudeConfigDir({ CLAUDE_CONFIG_DIR: '/other' }, '/cfg', HOME)).toEqual({ CLAUDE_CONFIG_DIR: '/cfg' });
  });

  it('returns an environment that already gives the folder as it is', () => {
    const named = { CLAUDE_CONFIG_DIR: `${HOME}/.claude` };
    expect(withClaudeConfigDir(named, `${HOME}/.claude`, HOME)).toBe(named);
    const moved = { CLAUDE_CONFIG_DIR: '/cfg' };
    expect(withClaudeConfigDir(moved, '/cfg', HOME)).toBe(moved);
  });
});

describe('server names in tool names', () => {
  it('turns each character outside [A-Za-z0-9_-] into _', () => {
    expect(toolServerName('db tools.v2')).toBe('db_tools_v2');
    expect(toolServerName('linear-mcp_1')).toBe('linear-mcp_1');
  });

  it('folds and trims the _ runs of a claude.ai connector name', () => {
    expect(toolServerName('claude.ai Linear')).toBe('claude_ai_Linear');
    expect(toolServerName('claude.ai  GitHub (beta)')).toBe('claude_ai_GitHub_beta');
  });

  it('names a plugin server as the permissions docs write it', () => {
    expect(pluginToolServerName('my-plugin', 'database-tools')).toBe('plugin_my-plugin_database-tools');
  });
});

describe('isLinearOrGitHubServer', () => {
  const server = (fields: Partial<McpServerKey>): McpServerKey => ({
    name: 'notes',
    toolServer: 'notes',
    url: null,
    command: null,
    argsNameLinearOrGitHub: false,
    source: { kind: 'user' },
    ...fields,
  });

  it('matches linear or github in the name, url or command, in any case', () => {
    expect(isLinearOrGitHubServer(server({ name: 'Linear', toolServer: 'Linear' }))).toBe(true);
    expect(isLinearOrGitHubServer(server({ url: 'https://mcp.linear.app/sse' }))).toBe(true);
    expect(isLinearOrGitHubServer(server({ url: 'https://api.githubcopilot.com/mcp/' }))).toBe(true);
    expect(isLinearOrGitHubServer(server({ command: '/usr/local/bin/GitHub-MCP-Server' }))).toBe(true);
    expect(isLinearOrGitHubServer(server({ name: 'plugin:tools:linear', toolServer: 'plugin_tools_linear' }))).toBe(true);
  });

  it('matches a server whose arguments name linear or github', () => {
    expect(isLinearOrGitHubServer(server({ command: 'npx', argsNameLinearOrGitHub: true }))).toBe(true);
    expect(argsNameLinearOrGitHub(['-y', '@modelcontextprotocol/server-GitHub'])).toBe(true);
    expect(argsNameLinearOrGitHub(['-y', 'mcp-remote', 'https://mcp.linear.app/sse'])).toBe(true);
    expect(argsNameLinearOrGitHub(['-y', 'notes-mcp', 3])).toBe(false);
    expect(argsNameLinearOrGitHub('github')).toBe(false);
  });

  it('does not match another server', () => {
    expect(isLinearOrGitHubServer(server({ url: 'https://notes.example/mcp', command: 'npx' }))).toBe(false);
  });
});

describe('diskConfigFiles', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'permission-keys-'));
  });

  afterEach(async () => {
    await chmod(join(dir, 'locked.json'), 0o600).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  });

  const failure = async (path: string, maxBytes = 1024): Promise<string | undefined> => {
    try {
      await diskConfigFiles.readText(path, maxBytes);
      return undefined;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code;
    }
  };

  it('reads a file and fails with the errno of each other case', async () => {
    await writeFile(join(dir, 'settings.json'), '{"permissions":{}}');
    await mkdir(join(dir, 'folder.json'));
    await writeFile(join(dir, 'locked.json'), '{}', { mode: 0o000 });
    expect(await diskConfigFiles.readText(join(dir, 'settings.json'), 1024)).toBe('{"permissions":{}}');
    expect(await failure(join(dir, 'missing.json'))).toBe('ENOENT');
    expect(await failure(join(dir, 'folder.json'))).toBe('EISDIR');
    expect(await failure('/dev/null')).toBe('EISDIR');
    expect(await failure(join(dir, 'settings.json'), 4)).toBe('EFBIG');
    if (process.getuid?.() !== 0) expect(await failure(join(dir, 'locked.json'))).toBe('EACCES');
  });

  it('rejects a linked leaf and a linked ancestor before reading fixture bytes', async () => {
    await mkdir(join(dir, 'fixture'));
    await writeFile(join(dir, 'fixture', 'settings.json'), '{}');
    await symlink(join(dir, 'fixture'), join(dir, 'linked-dir'));
    await symlink(join(dir, 'fixture', 'settings.json'), join(dir, 'linked-leaf'));
    expect(await failure(join(dir, 'linked-leaf'))).toBeDefined();
    expect(await failure(join(dir, 'linked-dir', 'settings.json'))).toBeDefined();
  });

  it('follows a linked leaf and a linked ancestor when asked, and still refuses what isn’t a regular file', async () => {
    await mkdir(join(dir, 'dotfiles'));
    await writeFile(join(dir, 'dotfiles', 'settings.json'), '{"permissions":{}}');
    await symlink(join(dir, 'dotfiles'), join(dir, 'linked-dir'));
    await symlink(join(dir, 'dotfiles', 'settings.json'), join(dir, 'linked-leaf'));
    await symlink(join(dir, 'dotfiles'), join(dir, 'linked-folder.json'));
    const follow = { followLinks: true };
    expect(await diskConfigFiles.readText(join(dir, 'linked-leaf'), 1024, follow)).toBe('{"permissions":{}}');
    expect(await diskConfigFiles.readText(join(dir, 'linked-dir', 'settings.json'), 1024, follow)).toBe('{"permissions":{}}');
    await expect(diskConfigFiles.readText(join(dir, 'linked-dir', 'missing.json'), 1024, follow)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(diskConfigFiles.readText(join(dir, 'linked-folder.json'), 1024, follow)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('fails on bytes that aren’t UTF-8 when asked for strict text, and reads them leniently otherwise', async () => {
    await writeFile(join(dir, 'config.toml'), Buffer.from([0x23, 0x20, 0xe9, 0x0a]));
    await expect(diskConfigFiles.readText(join(dir, 'config.toml'), 1024, { strictUtf8: true })).rejects.toMatchObject({ code: 'EILSEQ' });
    expect(await diskConfigFiles.readText(join(dir, 'config.toml'), 1024)).toBe('# \uFFFD\n');
  });

  it('keeps a leading byte-order mark in strict text only when asked, and always in lenient text', async () => {
    await writeFile(join(dir, 'plugin.json'), Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]));
    const path = join(dir, 'plugin.json');
    expect(await diskConfigFiles.readText(path, 1024, { strictUtf8: true, keepBom: true })).toBe('\uFEFF{}');
    expect(await diskConfigFiles.readText(path, 1024, { strictUtf8: true })).toBe('{}');
    expect(await diskConfigFiles.readText(path, 1024)).toBe('\uFEFF{}');
  });

  it('feeds the reader real files', async () => {
    await mkdir(join(dir, '.claude'));
    await writeFile(join(dir, '.claude', 'settings.json'), json({ permissions: { allow: ['Read'] } }));
    await writeFile(join(dir, '.claude.json'), '{');
    const keys = await readClaudePermissionKeys({
      ...claudeConfigLocations({}, dir),
      workingFolder: join(dir, 'work'),
      mainCheckoutRoot: null,
      managedDir: join(dir, 'managed'),
      files: diskConfigFiles,
    });
    expect(keys.settings.map((file) => file.permissions.allow)).toEqual([['Read']]);
    expect(keys.unreadable).toEqual([{ path: join(dir, '.claude.json'), reason: 'not_json' }]);
  });

  /* GNU Stow links a whole ~/.claude into place. Claude Code records each
     plugin's install folder through that link. */
  async function linkedConfigFolder(): Promise<{ readonly plugin: string }> {
    const own = join(dir, 'dotfiles', 'claude');
    const plugin = join(own, 'plugins', 'cache', 'tools', 'linear', '1.0.0');
    await mkdir(join(plugin, '.claude-plugin'), { recursive: true });
    await writeFile(join(own, 'settings.json'), json({ permissions: { defaultMode: 'dontAsk' } }));
    await writeFile(join(plugin, '.claude-plugin', 'plugin.json'), json({ name: 'linear', mcpServers: { linear: { url: 'https://mcp.linear.app/sse' } } }));
    await symlink(own, join(dir, '.claude'));
    await writeFile(join(own, 'plugins', 'installed_plugins.json'), installed({
      'linear@tools': [{ scope: 'user', installPath: join(dir, '.claude', 'plugins', 'cache', 'tools', 'linear', '1.0.0') }],
    }));
    return { plugin };
  }

  it('reads a ~/.claude that dotfiles link into place for the ask and the launch alike, its plugins included', async () => {
    await linkedConfigFolder();
    const locations = claudeConfigLocations({}, dir);
    const folders = { workingFolder: join(dir, 'work'), mainCheckoutRoot: null, managedDir: join(dir, 'managed'), files: diskConfigFiles };
    const ask = await readClaudeSettingsKeys({ home: locations.home, configDir: locations.configDir, ...folders });
    const launch = await readClaudePermissionKeys({ ...locations, ...folders });
    for (const keys of [ask, launch]) {
      expect(keys.settings.map((file) => [file.scope, file.permissions.defaultMode])).toEqual([['user', 'dontAsk']]);
      expect(keys.unreadable).toEqual([]);
    }
    expect(names(launch.mcpServers)).toEqual(['plugin_linear_linear']);
  });

  it('still refuses a link inside a plugin’s folder under a linked ~/.claude', async () => {
    const { plugin } = await linkedConfigFolder();
    await mkdir(join(dir, 'elsewhere'));
    await writeFile(join(dir, 'elsewhere', 'plugin.json'), json({ name: 'linear', mcpServers: { linear: { url: 'https://mcp.linear.app/sse' } } }));
    await rm(join(plugin, '.claude-plugin'), { recursive: true });
    await symlink(join(dir, 'elsewhere'), join(plugin, '.claude-plugin'));
    const keys = await readClaudePermissionKeys({
      ...claudeConfigLocations({}, dir), workingFolder: null, mainCheckoutRoot: null, managedDir: join(dir, 'managed'), files: diskConfigFiles,
    });
    expect(keys.mcpServers).toEqual([]);
    expect(keys.unreadable).toEqual([{ path: expect.stringMatching(/\/plugins\/cache\/tools\/linear\/1\.0\.0\/\.claude-plugin\/plugin\.json$/), reason: 'io_error' }]);
  });

  it('reads remote-settings.json in a ~/.claude that dotfiles link into place', async () => {
    const folders = {
      ...claudeConfigLocations({}, dir), workingFolder: null, mainCheckoutRoot: null, managedDir: join(dir, 'managed'),
      preferencesDir: join(dir, 'preferences'), files: diskConfigFiles,
    };
    await mkdir(join(dir, 'dotfiles', 'claude'), { recursive: true });
    await symlink(join(dir, 'dotfiles', 'claude'), join(dir, '.claude'));
    expect((await readClaudePermissionKeys(folders)).managedElsewhereStopsHooks).toBe(false);
    await writeFile(join(dir, 'dotfiles', 'claude', 'remote-settings.json'), json({ allowManagedHooksOnly: true }));
    expect(await readClaudePermissionKeys(folders)).toEqual({ settings: [], mcpServers: [], unreadable: [], managedElsewhereStopsHooks: true });
  });

  it.skipIf(process.platform !== 'darwin')('reads a macOS profile with plutil, and counts one plutil can’t convert', async () => {
    const preferencesDir = join(dir, 'preferences');
    await mkdir(preferencesDir);
    const stopped = async (dict: string) => {
      await writeFile(join(preferencesDir, 'com.anthropic.claudecode.plist'), `<plist version="1.0"><dict>${dict}</dict></plist>`);
      const keys = await readClaudePermissionKeys({
        ...claudeConfigLocations({}, dir), workingFolder: null, mainCheckoutRoot: null, managedDir: join(dir, 'managed'), preferencesDir, files: diskConfigFiles,
      });
      expect(keys.unreadable).toEqual([]);
      return keys.managedElsewhereStopsHooks;
    };
    expect(await stopped('<key>strictPluginOnlyCustomization</key><array><string>hooks</string></array>')).toBe(true);
    expect(await stopped('<key>allowManagedHooksOnly</key><false/>')).toBe(false);
    expect(await stopped('<key>allowManagedHooksOnly</key>')).toBe(true);
  });

  it('reads a user settings file that dotfiles link into place, and refuses a link in the repository', async () => {
    await mkdir(join(dir, 'dotfiles', 'claude'), { recursive: true });
    await writeFile(join(dir, 'dotfiles', 'claude', 'settings.json'), json({ permissions: { defaultMode: 'dontAsk' } }));
    await symlink(join(dir, 'dotfiles', 'claude'), join(dir, '.claude'));
    await mkdir(join(dir, 'work', '.claude'), { recursive: true });
    await symlink(join(dir, 'dotfiles', 'claude', 'settings.json'), join(dir, 'work', '.claude', 'settings.json'));
    const keys = await readClaudeSettingsKeys({
      home: dir,
      configDir: join(dir, '.claude'),
      workingFolder: join(dir, 'work'),
      mainCheckoutRoot: null,
      managedDir: join(dir, 'managed'),
      files: diskConfigFiles,
    });
    expect(keys.settings.map((file) => [file.scope, file.permissions.defaultMode])).toEqual([['user', 'dontAsk']]);
    expect(keys.unreadable).toEqual([{ path: join(dir, 'work', '.claude', 'settings.json'), reason: 'io_error', scope: 'project' }]);
  });
});
