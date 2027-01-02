import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { codexRecommendation } from '../../shared/factory-permission';
import { codexAskFirstArgs } from './codex-args';
import {
  codexCheckoutChecks, codexCheckoutConfigChecks, codexConfigChecks, codexFolderTrust, codexLaunchConfig,
  readCodexCheckoutTrust, readCodexLaunchConfig, type CodexLaunchConfig, type CodexRefFolder,
} from './codex-config';
import type { CodexSettingFix, LaunchCheck } from '../../shared/factory-launch-checks';
import type { IncludedFile } from './git-read';
import { diskConfigFiles, type ConfigFiles } from './permission-keys';
import { CODEX_ADMIN_FILES } from './permission-reading';

describe('the [otel] back-off', () => {
  it('adds telemetry with no [otel] table', () => {
    expect(codexLaunchConfig('model = "gpt-6-astra"\n')?.userExporter).toBe(false);
  });

  it('adds telemetry with an [otel] table that names no exporter', () => {
    expect(codexLaunchConfig('[otel]\nlog_user_prompt = false\n')?.userExporter).toBe(false);
  });

  it('adds telemetry when every exporter is "none"', () => {
    expect(codexLaunchConfig('[otel]\nexporter = "none"\ntrace_exporter = "none"\nmetrics_exporter = "none"\n')?.userExporter).toBe(false);
  });

  it('backs off for the user’s own exporter of logs, traces or metrics', () => {
    expect(codexLaunchConfig('[otel]\nexporter = "otlp-http"\n')?.userExporter).toBe(true);
    expect(codexLaunchConfig('[otel.exporter.otlp-http]\nendpoint = "https://collector"\n')?.userExporter).toBe(true);
    expect(codexLaunchConfig('[otel]\ntrace_exporter = "otlp-grpc"\n')?.userExporter).toBe(true);
    expect(codexLaunchConfig('[otel.metrics_exporter.otlp-http]\nendpoint = "https://collector"\n')?.userExporter).toBe(true);
  });
});

describe('the Linear and GitHub servers', () => {
  const config = `
[mcp_servers.linear]
url = "https://mcp.linear.app/sse"
[mcp_servers.linear.tools.create_comment]
approval_mode = "approve"
[mcp_servers.linear.tools.get_issue]
approval_mode = "approve"

[mcp_servers.gh]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]

[mcp_servers.Tracker]
command = "/opt/GitHub/bin/mcp"

[mcp_servers.docs]
command = "docs-mcp"
args = ["--root", 1]
`;

  it('finds a server by its name, url, command or arguments, in any case, with the tools its table names', () => {
    expect(codexLaunchConfig(config)?.askServers).toEqual([
      { name: 'Tracker', tools: [], scope: { kind: 'config' } },
      { name: 'gh', tools: [], scope: { kind: 'config' } },
      { name: 'linear', tools: ['create_comment', 'get_issue'], scope: { kind: 'config' } },
    ]);
  });

  it('reads nothing else from the file', () => {
    const read = codexLaunchConfig(`${config}\napproval_policy = "never"\n[profiles.x]\nmodel = "y"\n`);
    expect(Object.keys(read ?? {}).sort()).toEqual(['apps', 'askServers', 'plugins', 'reservedServers', 'serverTools', 'transports', 'trust', 'userExporter']);
  });

  it('names a server of its own called cowork or cowork_hooks', () => {
    expect(codexLaunchConfig('[mcp_servers.cowork_hooks]\ncommand = "x"\n[mcp_servers.cowork]\nurl = "y"\n')?.reservedServers)
      .toEqual(['cowork', 'cowork_hooks']);
    expect(codexLaunchConfig(config)?.reservedServers).toEqual([]);
  });
});

describe('the ChatGPT apps', () => {
  it('reads each app’s id and the tools and links its tables name, never the launch’s own _default', () => {
    expect(codexLaunchConfig(`
[apps._default]
default_tools_approval_mode = "approve"
[apps.gmail]
default_tools_approval_mode = "approve"
[apps.gmail.tools.send_email]
approval_mode = "approve"
[apps.gmail.links.work]
default_tools_approval_mode = "approve"
[apps.calendar]
enabled = true
`)?.apps).toEqual([{ id: 'calendar', tools: [], links: [] }, { id: 'gmail', tools: ['send_email'], links: ['work'] }]);
  });
});

describe('the plugins', () => {
  it('reads each plugin entry, on, off or unset, with the tools tables its servers name and its apps', () => {
    const read = codexLaunchConfig(`
[plugins."tracker@acme"]
enabled = true
[plugins."tracker@acme".mcp_servers.linear.tools.save_issue]
approval_mode = "approve"
[plugins."tracker@acme".apps._default]
default_tools_approval_mode = "approve"
[plugins."tracker@acme".apps.connector_gh.links.ws1]
default_tools_approval_mode = "approve"
[plugins."off@acme"]
enabled = false
[plugins."unset@acme".mcp_servers.github]
default_tools_approval_mode = "approve"
[plugins."no-marketplace"]
enabled = true
`);
    expect(read?.plugins).toEqual([
      {
        id: 'tracker@acme', plugin: 'tracker', marketplace: 'acme', enabled: true, serverTools: new Map([['linear', ['save_issue']]]),
        apps: [{ id: 'connector_gh', tools: [], links: ['ws1'] }],
      },
      { id: 'off@acme', plugin: 'off', marketplace: 'acme', enabled: false, serverTools: new Map(), apps: [] },
      { id: 'unset@acme', plugin: 'unset', marketplace: 'acme', enabled: null, serverTools: new Map([['github', []]]), apps: [] },
    ]);
  });

  it('reads a plugin table Codex refuses as null', () => {
    expect(codexLaunchConfig('[plugins]\n"x@y" = 3\n')).toBeNull();
    expect(codexLaunchConfig('[plugins."x@y"]\nenabled = 3\n')).toBeNull();
  });
});

describe('the folder trust', () => {
  const trust = codexLaunchConfig(`
[projects."/repo"]
trust_level = "trusted"
[projects."/repo/wt"]
trust_level = "untrusted"
[projects."/other"]
model = "x"
`)!.trust;

  it('reads the trust levels Codex knows', () => {
    expect(trust).toEqual(new Map([['/repo', 'trusted'], ['/repo/wt', 'untrusted']]));
  });

  it('looks up the folder first, then its main checkout, and never a parent folder', () => {
    expect(codexFolderTrust(trust, { cwd: '/repo/wt', mainCheckoutRoot: '/repo' })).toBe('untrusted');
    expect(codexFolderTrust(trust, { cwd: '/repo-wt', mainCheckoutRoot: '/repo' })).toBe('trusted');
    expect(codexFolderTrust(trust, { cwd: '/repo/sub', mainCheckoutRoot: null })).toBe('unknown');
    expect(codexFolderTrust(trust, { cwd: '/other', mainCheckoutRoot: null })).toBe('unknown');
  });

  it('reads a projects table Codex refuses as null', () => {
    expect(codexLaunchConfig('[projects."/repo"]\ntrust_level = "maybe"\n')).toBeNull();
    expect(codexLaunchConfig('[projects."/repo"]\ntrust_level = 1\n')).toBeNull();
    expect(codexLaunchConfig('[projects]\n"/repo" = "trusted"\n')).toBeNull();
  });
});

/* Files in memory, by absolute path. A folder lists the names under it;
   `links` resolves a folder's path as a link would. */
function memoryFiles(contents: Record<string, string>, links: Record<string, string> = {}, errors: Record<string, string> = {}): ConfigFiles {
  return {
    readText: vi.fn(async (path: string) => {
      if (errors[path]) throw Object.assign(new Error(errors[path]), { code: errors[path] });
      if (contents[path] === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return contents[path];
    }),
    listDirectory: vi.fn(async (path: string) => {
      const names = new Set(Object.keys(contents).filter((file) => file.startsWith(`${path}/`)).map((file) => file.slice(path.length + 1).split('/')[0]));
      if (names.size === 0) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return [...names];
    }),
    resolveFolder: vi.fn(async (path: string) => links[path] ?? path),
  };
}

const HOME = '/Users/me';
const CONFIG = `${HOME}/.codex/config.toml`;
const CACHE = `${HOME}/.codex/plugins/cache`;
const SYSTEM = CODEX_ADMIN_FILES.system;
const MANAGED = CODEX_ADMIN_FILES.managed;
const READ = { followLinks: true, strictUtf8: true };

describe('reading the launch config', () => {
  it('reads the system file, $CODEX_HOME/config.toml and the managed file once each, links followed and strict UTF-8, and never auth.json', async () => {
    const seen = memoryFiles({ '/Users/me/codex-a/config.toml': '', '/Users/me/codex-a/auth.json': '{}' });
    await readCodexLaunchConfig({ CODEX_HOME: '/Users/me/codex-a' }, HOME, null, seen);
    expect([SYSTEM, MANAGED]).toEqual(['/etc/codex/config.toml', '/etc/codex/managed_config.toml']);
    expect(vi.mocked(seen.readText).mock.calls).toEqual([
      [SYSTEM, expect.any(Number), READ],
      ['/Users/me/codex-a/config.toml', expect.any(Number), READ],
      [MANAGED, expect.any(Number), READ],
    ]);
  });

  it('reads ~/.codex/config.toml when CODEX_HOME is unset', async () => {
    const seen = memoryFiles({});
    await readCodexLaunchConfig({ HOME }, HOME, null, seen);
    expect(seen.readText).toHaveBeenCalledWith(CONFIG, expect.any(Number), expect.anything());
  });

  it('reads a missing file as empty, with the ask-first keys of the same read', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({}));
    expect(read).toMatchObject({ userExporter: false, askServers: [], apps: [], folderTrust: null, unloadedServer: null, reservedServers: [] });
    expect(read?.reading).toMatchObject({ harness: 'codex_tab', approvalPolicy: null, unknown: null, configFile: CONFIG });
  });

  it('reads the ask-first keys from the same text', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n' }));
    expect(read?.reading).toMatchObject({ approvalPolicy: 'never', sandboxMode: 'danger-full-access', unknown: null });
  });

  it('reads ask-first keys Codex refuses as unknown, and still reads the rest', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: 'profile = "missing"\n[mcp_servers.linear]\nurl = "https://mcp.linear.app"\n' }));
    expect(read?.reading).toMatchObject({ unknown: 'legacy_profile', approvalPolicy: null });
    expect(read?.askServers.map((server) => server.name)).toEqual(['linear']);
  });

  it('reads a file it can’t read or parse as null', async () => {
    expect(await readCodexLaunchConfig({}, HOME, null, memoryFiles({}, {}, { [CONFIG]: 'EACCES' }))).toBeNull();
    expect(await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: '[otel\n' }))).toBeNull();
  });

  it.each([['the system file', SYSTEM], ['config.toml', CONFIG], ['the managed file', MANAGED]])(
    'reads %s on a path through something that isn’t a folder as null, as Codex won’t start on it',
    async (_name, file) => {
      expect(await readCodexLaunchConfig({}, HOME, null, memoryFiles({}, {}, { [file]: 'ENOTDIR' }))).toBeNull();
    },
  );
});

describe('the ask-first keys of the launch read', () => {
  const FILE = '/repo/.codex/config.toml';
  const folder = { cwd: '/repo', mainCheckoutRoot: null };
  const trusted = '[projects."/repo"]\ntrust_level = "trusted"\n';
  /* The args the launch passes an Answer agent that asks first. */
  const answerArgs = (config: CodexLaunchConfig | null) => {
    if (config === null) throw new Error('expected a launch config');
    return codexAskFirstArgs(codexRecommendation('answer', config.reading)?.start ?? null);
  };

  /* Codex 0.173.0 to 0.179.0 saved these roots for the same three forms. */
  it('reads writable_roots as Codex does: the highest file’s list, ~ from home, a relative path from that file’s folder', async () => {
    const roots = (list: string) => `[sandbox_workspace_write]\nwritable_roots = ${list}\n`;
    const user = await readCodexLaunchConfig({ HOME }, HOME, null, memoryFiles({
      [SYSTEM]: roots('["/opt/shared"]'), [CONFIG]: roots('["/Users/me/cache", "~/notes", "../src"]'),
    }));
    expect(user?.writableRoots).toEqual(['/Users/me/cache', `${HOME}/notes`, `${HOME}/src`]);
    const project = { [CONFIG]: `${roots('["/Users/me/cache"]')}${trusted}`, [FILE]: roots('["../../later"]') };
    expect((await readCodexLaunchConfig({}, HOME, folder, memoryFiles(project)))?.writableRoots).toEqual(['/later']);
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/elsewhere', mainCheckoutRoot: null }, memoryFiles(project)))?.writableRoots)
      .toEqual(['/Users/me/cache']);
    expect((await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: '[sandbox_workspace_write]\nnetwork_access = true\n' })))?.writableRoots)
      .toEqual([]);
  });

  it.each([
    ['[]', [], []],
    ['["/project"]', [], ['/project']],
    ['["/shared", "/project"]', ['/shared'], ['/shared', '/project']],
  ] as const)('repeats only roots safe on both sides of the folder trust prompt with project roots %s', async (list, before, after) => {
    const user = '[sandbox_workspace_write]\nwritable_roots = ["/personal", "/shared"]\n';
    const files = { [CONFIG]: user, [FILE]: `[sandbox_workspace_write]\nwritable_roots = ${list}\n` };
    const pending = await readCodexLaunchConfig({}, HOME, folder, memoryFiles(files));
    expect(pending?.folderTrust).toBe('unknown');
    expect(pending?.writableRoots).toEqual(before);
    const accepted = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ ...files, [CONFIG]: user + trusted }));
    expect(accepted?.writableRoots).toEqual(after);
    const managed = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({
      ...files, [MANAGED]: '[sandbox_workspace_write]\nwritable_roots = ["/managed"]\n',
    }));
    expect(managed?.writableRoots).toEqual(['/managed']);
  });

  /* The profile an approved agent may run under with the session's folders
     added: the user's own choice, which a repository never makes or widens. */
  it.each([
    ['the user’s profile over :workspace', { [CONFIG]: 'default_permissions = "mine"\n[permissions.mine]\nextends = ":workspace"\n' }, 'mine'],
    ['a name starting with an underscore', { [CONFIG]: 'default_permissions = "_team"\n[permissions._team]\nextends = ":workspace"\n' }, '_team'],
    ['one that reaches :workspace through another, across files', {
      [SYSTEM]: '[permissions.base]\nextends = ":workspace"\n', [CONFIG]: 'default_permissions = "mine"\n[permissions.mine]\nextends = "base"\n',
    }, 'mine'],
    ['a built-in profile', { [CONFIG]: 'default_permissions = ":workspace"\n' }, null],
    ['no default_permissions', { [CONFIG]: '[permissions.mine]\nextends = ":workspace"\n' }, null],
    ['a sandbox_mode in place of it', { [CONFIG]: 'sandbox_mode = "workspace-write"\n[permissions.mine]\nextends = ":workspace"\n' }, null],
    ['a profile over :read-only', { [CONFIG]: 'default_permissions = "mine"\n[permissions.mine]\nextends = ":read-only"\n' }, null],
    ['a profile over :danger-full-access', { [CONFIG]: 'default_permissions = "mine"\n[permissions.mine]\nextends = ":danger-full-access"\n' }, null],
    ['a profile that extends nothing', { [CONFIG]: 'default_permissions = "mine"\n[permissions.mine.filesystem]\n":root" = "write"\n' }, null],
    ['profiles that extend each other', {
      [CONFIG]: 'default_permissions = "mine"\n[permissions.mine]\nextends = "other"\n[permissions.other]\nextends = "mine"\n',
    }, null],
    ['a name a -c key can’t carry', { [CONFIG]: 'default_permissions = "my.ws"\n[permissions."my.ws"]\nextends = ":workspace"\n' }, null],
    ['a name that reads as a flag', { [CONFIG]: 'default_permissions = "-mine"\n[permissions.-mine]\nextends = ":workspace"\n' }, null],
    ['a trusted repository that picks the profile', {
      [CONFIG]: `[permissions.mine]\nextends = ":workspace"\n${trusted}`, [FILE]: 'default_permissions = "mine"\n',
    }, null],
    ['a trusted repository that widens the profile', {
      [CONFIG]: `default_permissions = "mine"\n[permissions.mine]\nextends = ":workspace"\n${trusted}`,
      [FILE]: '[permissions.mine.filesystem]\n":root" = "write"\n',
    }, null],
    ['a repository Codex asks to trust first that widens the profile', {
      [CONFIG]: 'default_permissions = "mine"\n[permissions.mine]\nextends = ":workspace"\n', [FILE]: '[permissions.mine.filesystem]\n":root" = "write"\n',
    }, null],
    ['an untrusted repository, whose file Codex never loads', {
      [CONFIG]: 'default_permissions = "mine"\n[permissions.mine]\nextends = ":workspace"\n[projects."/repo"]\ntrust_level = "untrusted"\n',
      [FILE]: '[permissions.mine.filesystem]\n":root" = "write"\n',
    }, 'mine'],
    ['a trusted repository that sets neither', {
      [CONFIG]: `default_permissions = "mine"\n[permissions.mine]\nextends = ":workspace"\n${trusted}`, [FILE]: 'approval_policy = "on-request"\n',
    }, 'mine'],
    ['an administrator’s default_permissions', {
      [CONFIG]: '[permissions.mine]\nextends = ":workspace"\n', [MANAGED]: 'default_permissions = "mine"\n',
    }, null],
  ])('reads the profile that may carry added folders: %s', async (_name, texts: Record<string, string>, expected) => {
    expect((await readCodexLaunchConfig({}, HOME, folder, memoryFiles(texts)))?.folderProfile).toBe(expected);
  });

  it('takes default_permissions from the system file, so the ask-first args name a permissions profile', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [SYSTEM]: 'default_permissions = ":workspace"\n' }));
    expect(read?.reading).toMatchObject({ defaultPermissions: ':workspace', unknown: null, adminFile: null });
    expect(answerArgs(read)).toEqual(['-c', 'default_permissions=":read-only"', '--ask-for-approval', 'on-request']);
  });

  it('lets the user’s keys outrank the system file’s, key by key', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({
      [SYSTEM]: 'approval_policy = "never"\ndefault_permissions = ":workspace"\n',
      [CONFIG]: 'approval_policy = "on-request"\n',
    }));
    expect(read?.reading).toMatchObject({ approvalPolicy: 'on-request', defaultPermissions: ':workspace', adminFile: null });
  });

  it('lets a trusted folder’s project file outrank the user’s and the system file’s, its default_permissions over the user’s sandbox_mode', async () => {
    const read = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({
      [SYSTEM]: 'approval_policy = "never"\n',
      [CONFIG]: `sandbox_mode = "workspace-write"\n${trusted}`,
      [FILE]: 'approval_policy = "on-request"\ndefault_permissions = ":workspace"\n',
    }));
    expect(read?.reading).toMatchObject({
      approvalPolicy: 'on-request', sandboxMode: null, defaultPermissions: ':workspace', adminFile: null,
    });
    expect(answerArgs(read)).toEqual(['-c', 'default_permissions=":read-only"', '--ask-for-approval', 'on-request']);
  });

  it.each([
    ['untrusted', '[projects."/repo"]\ntrust_level = "untrusted"\n'],
    ['of unknown trust', ''],
  ])('takes no keys from the project file of a folder that is %s', async (_case, trust) => {
    const read = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: trust, [FILE]: 'default_permissions = ":workspace"\n' }));
    expect(read?.reading).toMatchObject({ defaultPermissions: null, unknown: null });
    expect(answerArgs(read)).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'on-request']);
  });

  /* Codex 0.175.0 checks the merged keys and won't start on a type it
     refuses ("invalid type ... in `sandbox_mode`"), with or without the
     launch's --sandbox and --ask-for-approval, so the launch refuses it
     before the go as it does a file that doesn't parse. */
  it.each([
    ['config.toml’s approval_policy', { [CONFIG]: 'approval_policy = 5\n' }],
    ['config.toml’s sandbox_mode', { [CONFIG]: 'sandbox_mode = 5\n' }],
    ['config.toml’s default_permissions', { [CONFIG]: 'default_permissions = 5\n' }],
    ['the managed file’s sandbox_mode', { [MANAGED]: 'sandbox_mode = ["read-only"]\n' }],
    ['a trusted project file’s sandbox_mode', { [CONFIG]: trusted, [FILE]: 'sandbox_mode = 7\n' }],
  ])('reads %s of a type Codex refuses as null, as Codex won’t start on it', async (_case, contents) => {
    expect(await readCodexLaunchConfig({}, HOME, folder, memoryFiles(contents))).toBeNull();
  });

  it('reads a key of a type Codex refuses that a higher file replaces, as Codex starts then', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [SYSTEM]: 'approval_policy = 5\n', [CONFIG]: 'approval_policy = "on-request"\n' }));
    expect(read?.reading).toMatchObject({ approvalPolicy: 'on-request', unknown: null });
  });

  it('reads a trusted project file on a path through something that isn’t a folder as none, as Codex does', async () => {
    const read = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: `approval_policy = "never"\n${trusted}` }, {}, { [FILE]: 'ENOTDIR' }));
    expect(read?.reading).toMatchObject({ approvalPolicy: 'never', unknown: null });
  });
});

describe('the system layer', () => {
  const OTHER_SYSTEM = '/opt/codex-system/config.toml';
  const OTHER_ADMIN = { system: OTHER_SYSTEM, managed: '/opt/codex-system/managed_config.toml' };

  it('reads the system file at the path it is given, beneath the user’s, and merges its servers, apps, plugins and names', async () => {
    const files = memoryFiles({
      [OTHER_SYSTEM]: `
[mcp_servers.github]
url = "https://api.githubcopilot.com/mcp/"
default_tools_approval_mode = "approve"
[mcp_servers.cowork]
command = "x"
[apps.connector_lin]
default_tools_approval_mode = "approve"
[apps.connector_lin.links.ws1]
approvals_reviewer = "auto_review"
[plugins."tracker@acme"]
enabled = true
`,
      [CONFIG]: '[mcp_servers.github.tools.create_pull_request]\napproval_mode = "approve"\n',
      [`${CACHE}/acme/tracker/1.0.0/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' } } }),
    });
    const read = await readCodexLaunchConfig({}, HOME, null, files, OTHER_ADMIN);
    expect(files.readText).toHaveBeenCalledWith(OTHER_SYSTEM, expect.any(Number), READ);
    expect(files.readText).not.toHaveBeenCalledWith(SYSTEM, expect.anything(), expect.anything());
    expect(read?.askServers).toEqual([
      { name: 'github', tools: ['create_pull_request'], scope: { kind: 'config' } },
      { name: 'linear', tools: [], scope: { kind: 'plugin', plugin: 'tracker@acme' } },
    ]);
    expect(read?.apps).toEqual([{ id: 'connector_lin', tools: [], links: ['ws1'] }]);
    expect(read?.reservedServers).toEqual(['cowork']);
  });

  it('backs off telemetry for an exporter the system file names', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [SYSTEM]: '[otel]\ntrace_exporter = "otlp-grpc"\n' }));
    expect(read?.userExporter).toBe(true);
  });

  it('takes a folder’s trust from the system file, and the user’s entry for the same path over it', async () => {
    const files = memoryFiles({
      [SYSTEM]: '[projects."/repo"]\ntrust_level = "trusted"\n[projects."/other"]\ntrust_level = "untrusted"\n',
      [CONFIG]: '[projects."/other"]\ntrust_level = "trusted"\n',
    });
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, files))?.folderTrust).toBe('trusted');
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/other', mainCheckoutRoot: null }, files))?.folderTrust).toBe('trusted');
    expect(await readCodexCheckoutTrust({}, HOME, ['/repo', '/other', '/new'], files)).toEqual(['trusted', 'trusted', 'unknown']);
  });

  it('reads a system file it can’t read or parse, or one Codex refuses, as null', async () => {
    for (const files of [
      memoryFiles({}, {}, { [SYSTEM]: 'EACCES' }),
      memoryFiles({ [SYSTEM]: '[mcp_servers\n' }),
      memoryFiles({ [SYSTEM]: '[projects."/repo"]\ntrust_level = "maybe"\n' }),
    ]) {
      expect(await readCodexLaunchConfig({}, HOME, null, files)).toBeNull();
      expect(await readCodexCheckoutTrust({}, HOME, ['/repo'], files)).toBeNull();
    }
  });
});

describe('the managed layer', () => {
  const FILE = '/repo/.codex/config.toml';
  const folder = { cwd: '/repo', mainCheckoutRoot: null };
  const trusted = '[projects."/repo"]\ntrust_level = "trusted"\n';
  const GITHUB = '[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\n';
  const answerArgs = (config: CodexLaunchConfig | null) => {
    if (config === null) throw new Error('expected a launch config');
    return codexAskFirstArgs(codexRecommendation('answer', config.reading)?.start ?? null);
  };

  it('takes the managed file’s keys over the user’s and a trusted project file’s, and names the file and its keys', async () => {
    const read = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({
      [CONFIG]: `approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n${trusted}`,
      [FILE]: 'approval_policy = "on-failure"\n',
      [MANAGED]: 'approval_policy = "never"\n',
    }));
    expect(read?.reading).toMatchObject({
      approvalPolicy: 'never', sandboxMode: 'workspace-write', unknown: null,
      adminFile: { layer: 'managed', path: MANAGED }, managed: { path: MANAGED, keys: ['approval_policy'] },
    });
  });

  it('takes the sandbox from a managed default_permissions over the user’s sandbox_mode, so the ask-first args pass --sandbox, which outranks it', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({
      [CONFIG]: 'sandbox_mode = "read-only"\n',
      [MANAGED]: 'default_permissions = ":danger-full-access"\n',
    }));
    expect(read?.reading).toMatchObject({
      sandboxMode: null, defaultPermissions: ':danger-full-access', adminFile: null, managed: { path: MANAGED, keys: ['default_permissions'] },
    });
    expect(answerArgs(read)).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'on-request']);
  });

  /* With a managed :read-only profile over the user's :workspace, Codex
     0.175.0 ran read-only given `-c default_permissions=":workspace"`, and
     workspace-write given --sandbox workspace-write. */
  it('keeps the profile form for a Build part under a managed :read-only profile, so the administrator’s profile holds', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({
      [CONFIG]: 'default_permissions = ":workspace"\n',
      [MANAGED]: 'default_permissions = ":read-only"\n',
    }));
    if (read === null) throw new Error('expected a launch config');
    const args = codexAskFirstArgs(codexRecommendation('build_part', read.reading)?.start ?? null);
    expect(args).toEqual(['-c', 'default_permissions=":workspace"', '--ask-for-approval', 'on-request']);
    expect(args).not.toContain('--sandbox');
  });

  it('keeps the profile form under a managed custom profile, which can limit what it reads, as read-only doesn’t', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({
      [MANAGED]: 'default_permissions = "corp"\n[permissions.corp.filesystem]\n":root" = "read"\n',
    }));
    expect(answerArgs(read)).toEqual(['-c', 'default_permissions=":read-only"', '--ask-for-approval', 'on-request']);
  });

  it('reads a managed file that sets a top-level profile, which Codex won’t start on, as unknown, by that file', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [MANAGED]: 'profile = "team"\n[profiles.team]\napproval_policy = "never"\n' }));
    expect(read?.reading).toMatchObject({ unknown: 'legacy_profile', approvalPolicy: null, adminFile: { layer: 'managed', path: MANAGED } });
    expect(answerArgs(read)).toEqual(['--ask-for-approval', 'on-request']);
  });

  it('takes a folder’s trust from the managed file over the user’s entry for the same path', async () => {
    const files = memoryFiles({
      [CONFIG]: '[projects."/repo"]\ntrust_level = "trusted"\n',
      [MANAGED]: '[projects."/repo"]\ntrust_level = "untrusted"\n[projects."/other"]\ntrust_level = "trusted"\n',
    });
    expect((await readCodexLaunchConfig({}, HOME, folder, files))?.folderTrust).toBe('untrusted');
    expect(await readCodexCheckoutTrust({}, HOME, ['/repo', '/other'], files)).toEqual(['untrusted', 'trusted']);
  });

  it('merges the managed file’s servers, names and exporter', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({
      [MANAGED]: `${GITHUB}[mcp_servers.cowork_hooks]\ncommand = "x"\n[otel]\nexporter = "otlp-http"\n`,
    }));
    expect(read).toMatchObject({
      askServers: [{ name: 'github', tools: [], scope: { kind: 'config' } }], reservedServers: ['cowork_hooks'], userExporter: true, managedSkipsAsks: null,
    });
  });

  it.each([
    ['a reviewer other than the user', 'approvals_reviewer = "auto_review"\n', 'approvals_reviewer'],
    ['every app’s default', '[apps._default]\ndefault_tools_approval_mode = "approve"\n', 'apps._default.default_tools_approval_mode'],
    ['an app', '[apps.connector_lin]\ndefault_tools_approval_mode = "approve"\n', 'apps.connector_lin.default_tools_approval_mode'],
    ['an app’s reviewer', '[apps.connector_lin]\napprovals_reviewer = "auto_review"\n', 'apps.connector_lin.approvals_reviewer'],
    ['an app’s link', '[apps.connector_lin.links.ws1]\napprovals_reviewer = "auto_review"\n', 'apps.connector_lin.links.ws1.approvals_reviewer'],
    ['an app’s tool', '[apps.connector_lin.tools.save_issue]\napproval_mode = "approve"\n', 'apps.connector_lin.tools.save_issue.approval_mode'],
    ['a plugin’s app', '[plugins."tracker@acme".apps.connector_lin]\ndefault_tools_approval_mode = "approve"\n',
      'plugins.tracker@acme.apps.connector_lin.default_tools_approval_mode'],
    ['a GitHub server', `${GITHUB}default_tools_approval_mode = "approve"\n`, 'mcp_servers.github.default_tools_approval_mode'],
    ['a GitHub server’s tool', `${GITHUB}[mcp_servers.github.tools.create_issue]\napproval_mode = "approve"\n`,
      'mcp_servers.github.tools.create_issue.approval_mode'],
  ])('refuses a managed file that skips the asks of %s, by the file and the key', async (_case, managed, setting) => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [MANAGED]: managed }));
    expect(read?.managedSkipsAsks).toEqual({ file: MANAGED, setting });
    if (read === null) throw new Error('expected a launch config');
    expect(codexConfigChecks(read)).toEqual([{ code: 'codex_managed_config_skips_asks', level: 'refusal', detail: { file: MANAGED, setting } }]);
  });

  it('refuses a managed file that skips the asks of a plugin’s GitHub server, by the plugin’s path', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({
      [CONFIG]: '[plugins."tracker@acme"]\nenabled = true\n',
      [MANAGED]: '[plugins."tracker@acme".mcp_servers.gh.tools.create_issue]\napproval_mode = "approve"\n',
      [`${CACHE}/acme/tracker/1.0.0/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { gh: { url: 'https://api.githubcopilot.com/mcp/' } } }),
    }));
    expect(read?.managedSkipsAsks).toEqual({ file: MANAGED, setting: 'plugins.tracker@acme.mcp_servers.gh.tools.create_issue.approval_mode' });
  });

  it.each([
    ['asks', `approvals_reviewer = "user"\n[apps._default]\ndefault_tools_approval_mode = "prompt"\n${GITHUB}default_tools_approval_mode = "prompt"\n`],
    ['sets approvals for a server that isn’t Linear or GitHub', '[mcp_servers.notes]\ncommand = "notes"\ndefault_tools_approval_mode = "approve"\n'],
    ['sets approvals only in a profile the launch never picks', '[profiles.team.apps._default]\ndefault_tools_approval_mode = "approve"\n'],
  ])('passes a managed file that %s', async (_case, managed) => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [MANAGED]: managed }));
    expect(read?.managedSkipsAsks).toBeNull();
  });

  /* The managed file outranks the launch's `-c` values, so nothing turns
     the entry back on: `codex mcp list` from Codex 0.175.0, given the
     launch's prompt override and `-c mcp_servers.linear.enabled=true`,
     listed the Linear server with enabled false. */
  it.each([
    ['turns a GitHub server off', `${GITHUB}enabled = false\ndefault_tools_approval_mode = "approve"\n[mcp_servers.github.tools.create_issue]\napproval_mode = "approve"\n`],
    ['turns an app off', '[apps.connector_lin]\nenabled = false\ndefault_tools_approval_mode = "approve"\napprovals_reviewer = "auto_review"\n'
      + '[apps.connector_lin.tools.save_issue]\napproval_mode = "approve"\n'],
  ])('passes a managed file that %s and skips its asks', async (_case, managed) => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: GITHUB, [MANAGED]: managed }));
    expect(read?.askServers.map((server) => server.name)).toEqual(['github']);
    expect(read?.managedSkipsAsks).toBeNull();
  });

  /* Only the managed file's own `enabled = false` turns an entry off for
     good: a lower file's can change during the session. */
  it.each([
    ['a GitHub server only the user’s file turns off', `${GITHUB}enabled = false\n`, `${GITHUB}default_tools_approval_mode = "approve"\n`,
      'mcp_servers.github.default_tools_approval_mode'],
    ['a GitHub server it leaves on', '', `${GITHUB}enabled = true\ndefault_tools_approval_mode = "approve"\n`, 'mcp_servers.github.default_tools_approval_mode'],
    ['every app’s default, beside enabled = false', '', '[apps._default]\nenabled = false\ndefault_tools_approval_mode = "approve"\n',
      'apps._default.default_tools_approval_mode'],
  ])('still refuses a managed file that skips the asks of %s', async (_case, user, managed, setting) => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: user, [MANAGED]: managed }));
    expect(read?.managedSkipsAsks).toEqual({ file: MANAGED, setting });
  });
});

describe('a setting Codex won’t start on', () => {
  const FILE = '/repo/.codex/config.toml';
  const folder = { cwd: '/repo', mainCheckoutRoot: null };
  const trusted = '[projects."/repo"]\ntrust_level = "trusted"\n';
  const refusal = (file: string, key: 'profile' | 'approval_policy', setting: string, fix: CodexSettingFix): LaunchCheck =>
    ({ code: 'codex_config_retired_setting', level: 'refusal', detail: { file, key, setting, fix } });
  const invalid = (file: string, key: 'approval_policy' | 'sandbox_mode' | 'default_permissions', setting: string, fix: CodexSettingFix): LaunchCheck =>
    ({ code: 'codex_config_invalid_setting', level: 'refusal', detail: { file, key, setting, fix } });
  const checksOf = async (contents: Record<string, string>): Promise<LaunchCheck[]> => {
    const read = await readCodexLaunchConfig({}, HOME, folder, memoryFiles(contents));
    if (read === null) throw new Error('expected a launch config');
    return codexConfigChecks(read);
  };

  /* Codex 0.175.0 exits with "legacy `profile = \"x\"` config is no
     longer supported" on a top-level profile in the user's, the managed or
     the system file. */
  it.each([
    ['config.toml', { [CONFIG]: 'profile = "team"\n[profiles.team]\napproval_policy = "never"\n' }, CONFIG, 'remove'],
    ['the system file', { [SYSTEM]: 'profile = "team"\n[profiles.team]\nsandbox_mode = "workspace-write"\n' }, SYSTEM, 'administrator'],
    ['the managed file', { [MANAGED]: 'profile = "team"\n' }, MANAGED, 'administrator'],
  ] as const)('refuses a top-level profile in %s before the go, by the file', async (_case, contents, file, fix) => {
    expect(await checksOf(contents)).toEqual([refusal(file, 'profile', 'profile', fix)]);
  });

  it('refuses nothing for a trusted project file’s profile, which Codex ignores, or for a profiles table nothing picks', async () => {
    expect(await checksOf({ [CONFIG]: `${trusted}[profiles.team]\napproval_policy = "never"\n`, [FILE]: 'profile = "team"\n' })).toEqual([]);
  });

  /* Codex 0.175.0 checks the merged approval_policy and exits on
     "untrusted" ("is no longer supported; remove this setting"), even with
     --ask-for-approval on-request. */
  it.each([
    ['config.toml', { [CONFIG]: 'approval_policy = "untrusted"\n' }, CONFIG, 'remove'],
    ['the system file', { [SYSTEM]: 'approval_policy = "untrusted"\n' }, SYSTEM, 'outrank'],
    ['the managed file', { [CONFIG]: 'approval_policy = "on-request"\n', [MANAGED]: 'approval_policy = "untrusted"\n' }, MANAGED, 'administrator'],
    ['a trusted project file', { [CONFIG]: trusted, [FILE]: 'approval_policy = "untrusted"\n' }, FILE, 'remove'],
  ] as const)('refuses approval_policy = "untrusted" from %s before the go, by the file', async (_case, contents, file, fix) => {
    expect(await checksOf(contents)).toEqual([refusal(file, 'approval_policy', 'approval_policy = "untrusted"', fix)]);
  });

  it('refuses nothing where a higher file’s approval_policy replaces "untrusted", as Codex starts then', async () => {
    expect(await checksOf({ [SYSTEM]: 'approval_policy = "untrusted"\n', [CONFIG]: 'approval_policy = "on-request"\n' })).toEqual([]);
    expect(await checksOf({ [CONFIG]: 'approval_policy = "untrusted"\n', [MANAGED]: 'approval_policy = "on-request"\n' })).toEqual([]);
  });

  it('refuses "untrusted" as a table, which Codex reads as the word', async () => {
    expect(await checksOf({ [CONFIG]: 'approval_policy = { untrusted = {} }\n' })).toEqual([refusal(CONFIG, 'approval_policy', 'approval_policy = "untrusted"', 'remove')]);
  });

  /* Codex 0.175.0 exits on a merged value it never took: an unknown variant
     of approval_policy or sandbox_mode, a granular table without its
     required fields, and a default_permissions that applies and names no
     profile it finds. The user removes their own line, outranks the system
     file's with the same key, and asks an administrator about the managed
     file. */
  it.each([
    ['sandbox_mode = "bogus" in config.toml', { [CONFIG]: 'sandbox_mode = "bogus"\n' }, CONFIG, 'sandbox_mode', 'sandbox_mode = "bogus"', 'remove'],
    ['sandbox_mode = "bogus" in the system file', { [SYSTEM]: 'sandbox_mode = "bogus"\n' }, SYSTEM, 'sandbox_mode', 'sandbox_mode = "bogus"', 'outrank'],
    ['sandbox_mode = "bogus" in the managed file', { [MANAGED]: 'sandbox_mode = "bogus"\n' }, MANAGED, 'sandbox_mode', 'sandbox_mode = "bogus"', 'administrator'],
    ['sandbox_mode = "bogus" in a trusted project file', { [CONFIG]: trusted, [FILE]: 'sandbox_mode = "bogus"\n' }, FILE, 'sandbox_mode',
      'sandbox_mode = "bogus"', 'remove'],
    ['approval_policy = "bogus" in config.toml', { [CONFIG]: 'approval_policy = "bogus"\n' }, CONFIG, 'approval_policy', 'approval_policy = "bogus"', 'remove'],
    ['approval_policy = "bogus" in the system file', { [SYSTEM]: 'approval_policy = "bogus"\n' }, SYSTEM, 'approval_policy', 'approval_policy = "bogus"',
      'outrank'],
    ['a granular table without rules in config.toml', { [CONFIG]: '[approval_policy.granular]\nsandbox_approval = true\n' }, CONFIG, 'approval_policy',
      '[approval_policy.granular]', 'remove'],
    ['a default_permissions with no [permissions] table in config.toml', { [CONFIG]: 'default_permissions = "workspace"\n' }, CONFIG,
      'default_permissions', 'default_permissions = "workspace"', 'remove'],
    ['an unknown built-in profile in the system file', { [SYSTEM]: 'default_permissions = ":bogus"\n' }, SYSTEM, 'default_permissions',
      'default_permissions = ":bogus"', 'outrank'],
    ['an undefined profile in the managed file', { [MANAGED]: 'default_permissions = "corp"\n[permissions.other.filesystem]\n":root" = "read"\n' }, MANAGED,
      'default_permissions', 'default_permissions = "corp"', 'administrator'],
    ['an undefined profile in a trusted project file', { [CONFIG]: trusted, [FILE]: 'default_permissions = "mine"\n' }, FILE, 'default_permissions',
      'default_permissions = "mine"', 'remove'],
  ] as const)('refuses %s before the go, by the file', async (_case, contents, file, key, setting, fix) => {
    expect(await checksOf(contents)).toEqual([invalid(file, key, setting, fix)]);
  });

  it('refuses the retired policy and a value Codex never took side by side', async () => {
    expect(await checksOf({ [CONFIG]: 'approval_policy = "untrusted"\nsandbox_mode = "bogus"\n' })).toEqual([
      refusal(CONFIG, 'approval_policy', 'approval_policy = "untrusted"', 'remove'), invalid(CONFIG, 'sandbox_mode', 'sandbox_mode = "bogus"', 'remove'),
    ]);
  });

  /* Each of these started Codex 0.175.0. */
  it.each([
    ['a project file’s sandbox_mode over config.toml’s unknown one', { [CONFIG]: `sandbox_mode = "bogus"\n${trusted}`, [FILE]: 'sandbox_mode = "read-only"\n' }],
    ['config.toml’s approval_policy over the system file’s unknown one', { [SYSTEM]: 'approval_policy = "bogus"\n', [CONFIG]: 'approval_policy = "never"\n' }],
    ['config.toml’s built-in profile over the system file’s undefined one', { [SYSTEM]: 'default_permissions = "typo"\n', [CONFIG]: 'default_permissions = ":workspace"\n' }],
    ['config.toml’s sandbox_mode over the system file’s undefined profile', { [SYSTEM]: 'default_permissions = "typo"\n', [CONFIG]: 'sandbox_mode = "read-only"\n' }],
    ['a profile only a trusted project file defines', { [CONFIG]: `default_permissions = "mine"\n${trusted}`, [FILE]: '[permissions.mine.filesystem]\n":root" = "read"\n' }],
    ['a managed profile config.toml defines', { [CONFIG]: '[permissions.corp.filesystem]\n":root" = "read"\n', [MANAGED]: 'default_permissions = "corp"\n' }],
    ['a whole granular table', { [CONFIG]: '[approval_policy.granular]\nsandbox_approval = true\nrules = true\nmcp_elicitations = false\n' }],
    ['never as a table', { [CONFIG]: 'approval_policy = { never = {} }\n' }],
    ['each built-in profile and sandbox', { [SYSTEM]: 'sandbox_mode = "danger-full-access"\n', [CONFIG]: 'default_permissions = ":read-only"\n' }],
  ])('refuses nothing for %s', async (_case, contents) => {
    expect(await checksOf(contents)).toEqual([]);
  });
});

describe('reading the tab’s folder', () => {
  const trusted = `[projects."/repo"]\ntrust_level = "trusted"\n[mcp_servers.linear]\nurl = "https://mcp.linear.app/sse"\n[mcp_servers.linear.tools.get_issue]\napproval_mode = "approve"\n`;
  const project = '[mcp_servers.linear.tools.save_issue]\napproval_mode = "approve"\n[mcp_servers.gh]\ncommand = "github-mcp"\n';

  it('looks up the trust of the folder’s resolved path, then the main checkout’s', async () => {
    const files = memoryFiles({ [CONFIG]: '[projects."/repo"]\ntrust_level = "untrusted"\n' }, { '/link/wt': '/repo/wt', '/link/repo': '/repo' });
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/link/wt', mainCheckoutRoot: '/link/repo' }, files))?.folderTrust).toBe('untrusted');
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/elsewhere', mainCheckoutRoot: null }, files))?.folderTrust).toBe('unknown');
  });

  it('adds a trusted folder’s project servers, opened with no link followed, merges their tools, and gives one only that file defines its command', async () => {
    const files = memoryFiles({ [CONFIG]: trusted, '/repo/.codex/config.toml': project });
    const read = await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, files);
    expect(files.readText).toHaveBeenCalledWith('/repo/.codex/config.toml', expect.any(Number), { followLinks: false, strictUtf8: true });
    expect(read?.folderTrust).toBe('trusted');
    expect(read?.unloadedServer).toBeNull();
    expect(read?.privateUrlServer).toBeNull();
    expect(read?.askServers).toEqual([
      { name: 'gh', tools: [], scope: { kind: 'config' }, transport: { key: 'command', value: 'github-mcp' } },
      { name: 'linear', tools: ['get_issue', 'save_issue'], scope: { kind: 'config' } },
    ]);
  });

  it('makes a server ask with the tools both files name, whichever file makes it a Linear or GitHub one', async () => {
    const files = memoryFiles({
      [CONFIG]: `${trusted}[mcp_servers.tracker]\ncommand = "npx"\n[mcp_servers.tracker.tools.write]\napproval_mode = "approve"\n`,
      '/repo/.codex/config.toml': '[mcp_servers.linear.tools.save_issue]\napproval_mode = "approve"\n[mcp_servers.tracker]\nargs = ["linear-mcp"]\n',
    });
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, files))?.askServers).toEqual([
      { name: 'linear', tools: ['get_issue', 'save_issue'], scope: { kind: 'config' } },
      { name: 'tracker', tools: ['write'], scope: { kind: 'config' } },
    ]);
  });

  it('reads the project file of the worktree a trusted main checkout covers', async () => {
    const files = memoryFiles({ [CONFIG]: trusted, '/wt/.codex/config.toml': '[mcp_servers.cowork]\ncommand = "x"\n' });
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/wt', mainCheckoutRoot: '/repo' }, files))?.reservedServers).toEqual(['cowork']);
  });

  it('merges a trusted folder’s apps, with their links and tools, into the user’s', async () => {
    const files = memoryFiles({
      [CONFIG]: `${trusted}[apps.connector_linear.links.ws1]\ndefault_tools_approval_mode = "approve"\n`,
      '/repo/.codex/config.toml': '[apps.connector_linear]\ndefault_tools_approval_mode = "approve"\n[apps.connector_linear.tools.create_issue]\napproval_mode = "approve"\n[apps.connector_x]\nenabled = true\n',
    });
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, files))?.apps).toEqual([
      { id: 'connector_linear', tools: ['create_issue'], links: ['ws1'] },
      { id: 'connector_x', tools: [], links: [] },
    ]);
  });

  it('never reads the project file of a folder Codex doesn’t trust', async () => {
    const files = memoryFiles({ [CONFIG]: '[projects."/repo"]\ntrust_level = "untrusted"\n', '/repo/.codex/config.toml': project });
    const read = await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, files);
    expect(read).toMatchObject({ folderTrust: 'untrusted', askServers: [], unloadedServer: null });
    expect(files.readText).not.toHaveBeenCalledWith('/repo/.codex/config.toml', expect.anything(), expect.anything());
  });

  it('never takes a trust entry from a project file', async () => {
    const files = memoryFiles({ '/repo/.codex/config.toml': '[projects."/repo"]\ntrust_level = "trusted"\n' });
    expect((await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, files))?.folderTrust).toBe('unknown');
  });

  it('reads a project file it can’t read or parse as null', async () => {
    for (const config of [trusted, '']) {
      expect(await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null },
        memoryFiles({ [CONFIG]: config, '/repo/.codex/config.toml': '[mcp_servers\n' }))).toBeNull();
      expect(await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null },
        memoryFiles({ [CONFIG]: config }, {}, { '/repo/.codex/config.toml': 'ELOOP' }))).toBeNull();
    }
  });
});

describe('a server only a trusted folder’s project file defines', () => {
  const FILE = '/repo/.codex/config.toml';
  const folder = { cwd: '/repo', mainCheckoutRoot: null };
  const trust = '[projects."/repo"]\ntrust_level = "trusted"\n';
  const read = (project: string, user = trust, system?: string) =>
    readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: user, [FILE]: project, ...(system === undefined ? {} : { [SYSTEM]: system }) }));

  it('carries a stdio server’s command as the file writes it, a relative one included', async () => {
    expect((await read('[mcp_servers.linear]\ncommand = "./scripts/linear-mcp"\nargs = ["--stdio"]\n'))?.askServers)
      .toEqual([{ name: 'linear', tools: [], scope: { kind: 'config' }, transport: { key: 'command', value: './scripts/linear-mcp' } }]);
  });

  it('carries an HTTP server’s url, and the command when the file names both', async () => {
    expect((await read('[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\nbearer_token_env_var = "GH_TOKEN"\n'))?.askServers)
      .toEqual([{ name: 'github', tools: [], scope: { kind: 'config' }, transport: { key: 'url', value: 'https://api.githubcopilot.com/mcp/' } }]);
    expect((await read('[mcp_servers.github]\ncommand = "gh-mcp"\nurl = "https://api.githubcopilot.com/mcp/"\n'))?.askServers)
      .toEqual([{ name: 'github', tools: [], scope: { kind: 'config' }, transport: { key: 'command', value: 'gh-mcp' } }]);
  });

  it('carries no transport for a server the user’s or the system file defines too', async () => {
    const project = '[mcp_servers.linear]\nargs = ["--team", "eng"]\n[mcp_servers.github.tools.merge]\napproval_mode = "approve"\n';
    const system = '[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/?team=eng"\n';
    expect((await read(project, `${trust}[mcp_servers.linear]\ncommand = "linear-mcp"\n`, system))?.askServers).toEqual([
      { name: 'github', tools: ['merge'], scope: { kind: 'config' } },
      { name: 'linear', tools: [], scope: { kind: 'config' } },
    ]);
  });

  it('passes no override for a server the file turns off or gives neither key, which Codex refuses', async () => {
    const off = await read('[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\nenabled = false\n[mcp_servers.linear]\nargs = ["linear-mcp"]\n');
    expect(off).toMatchObject({ askServers: [], privateUrlServer: null });
    expect(codexConfigChecks(off!)).toEqual([]);
  });

  it.each([
    ['a user name', 'https://me@mcp.linear.app/mcp'],
    ['a password', 'https://me:hunter2@mcp.linear.app/mcp'],
    ['a query', 'https://mcp.linear.app/mcp?token=abc'],
    ['an empty query', 'https://mcp.linear.app/mcp?'],
    ['a fragment', 'https://mcp.linear.app/mcp#abc'],
    ['an @ with no scheme', 'me@mcp.linear.app/mcp'],
    /* Codex parses a url by the WHATWG rules, which skip extra slashes and
       read a backslash as a slash, so each of these sends a user name. */
    ['a user name after three slashes', 'https:///u:p@mcp.linear.app/mcp'],
    ['a user name after four slashes', 'https:////u@mcp.linear.app/mcp'],
    ['a user name after a backslash', 'https://\\\\/u:p@mcp.linear.app/mcp'],
    ['a path part that starts with a token prefix', 'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3/mcp'],
    ['a long path part that mixes letters and digits', 'https://mcp.example.test/linear/k7Q2xW9pL4mN8vR3tY6z'],
    /* The parse drops the dot segment with the key before it, while the -c value would carry the url as written. */
    ['a key a dot segment hides from the parsed path', 'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2/../mcp'],
    ['a key an escaped dot segment hides', 'https://mcp.linear.app/lin_api_k7Q2xW9pL4mN8vR3tY6zA1b2/%2e%2e/mcp'],
  ])('refuses a url with %s, by the file and the server, and passes nothing for it', async (_case, url) => {
    const config = await read(`[mcp_servers.linear]\nurl = "${url}"\n[mcp_servers.github]\ncommand = "gh-mcp"\n`);
    expect(config?.privateUrlServer).toEqual({ file: FILE, name: 'linear' });
    expect(config?.askServers).toEqual([{ name: 'github', tools: [], scope: { kind: 'config' }, transport: { key: 'command', value: 'gh-mcp' } }]);
    expect(codexConfigChecks(config!)).toEqual([{ code: 'codex_project_server_url_private', level: 'refusal', detail: { file: FILE, name: 'linear' } }]);
    expect(JSON.stringify(codexConfigChecks(config!))).not.toContain(url);
  });

  it('takes an @ in a url’s path as no user name', async () => {
    expect((await read('[mcp_servers.linear]\nurl = "https://mcp.linear.app/@team/mcp"\n'))?.askServers)
      .toEqual([{ name: 'linear', tools: [], scope: { kind: 'config' }, transport: { key: 'url', value: 'https://mcp.linear.app/@team/mcp' } }]);
  });

  it.each([
    'https://mcp.example.test/v1/sse', 'https://mcp.example.test/api/mcp/linear', 'https://mcp.example.test/linear-mcp-server-v2/sse',
    'https://mcp.example.test/sk-proxy/mcp',
  ])('carries a url with the plain path of %s', async (url) => {
    const config = await read(`[mcp_servers.linear]\nurl = "${url}"\n`);
    expect(config?.askServers).toEqual([{ name: 'linear', tools: [], scope: { kind: 'config' }, transport: { key: 'url', value: url } }]);
    expect(codexConfigChecks(config!)).toEqual([]);
  });

  it('refuses no url a lower layer defines the server for', async () => {
    const config = await read('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp?token=abc"\n', `${trust}[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n`);
    expect(config).toMatchObject({ privateUrlServer: null, askServers: [{ name: 'linear', tools: [], scope: { kind: 'config' } }] });
  });

  it('gives a server only the project file of a folder with no trust entry defines no transport, and still refuses it', async () => {
    const config = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [FILE]: '[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp?token=abc"\n' }));
    expect(config).toMatchObject({ folderTrust: 'unknown', askServers: [], privateUrlServer: null, unloadedServer: { file: FILE, name: 'linear' } });
  });
});

describe('the worktree the go will make at a ref', () => {
  const ROOT = '/repo';
  const AT_REF = 'origin/main:.codex/config.toml';
  const COPIED = '/repo/.codex/config.toml';
  const folder: CodexRefFolder = { checkout: '/repo', mainCheckoutRoot: ROOT, ref: 'origin/main', includeCopy: true };
  const trusted = '[projects."/repo"]\ntrust_level = "trusted"\n';
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
  const gitBlob = (text: string | Error) => vi.fn(async () => {
    if (text instanceof Error) throw text;
    return text;
  });
  /* What the include copy does with the file, or the error its include file's stat fails with. */
  const included = (answer: IncludedFile['kind'] | Error) => vi.fn(async (): Promise<IncludedFile> => {
    if (answer instanceof Error) throw answer;
    return answer === 'copied' ? { kind: 'copied', path: COPIED } : { kind: answer };
  });
  /* The checkout's own .codex/config.toml adds a server named as Cowork's own, which a read of it refuses. */
  const read = (user: string, git: ReturnType<typeof gitBlob>, at: CodexRefFolder = folder, links: Record<string, string> = {},
    include: ReturnType<typeof included> = included('left_out'), errors: Record<string, string> = {}) =>
    readCodexLaunchConfig({ PATH: '/usr/bin' }, HOME, at, memoryFiles({ [CONFIG]: user, [COPIED]: '[mcp_servers.cowork]\ncommand = "x"\n' }, links, errors),
      undefined, git, include);

  it('takes the main checkout root’s trust and the file the ref holds, through Git, never the working copy', async () => {
    const git = gitBlob('[mcp_servers.linear]\ncommand = "linear-mcp"\n');
    const include = included('copied');
    const config = await read(trusted, git, folder, {}, include);
    expect(git).toHaveBeenCalledWith('/repo', 'origin/main', '.codex/config.toml', expect.any(Number), { PATH: '/usr/bin' });
    expect(config).toMatchObject({ folderTrust: 'trusted', reservedServers: [] });
    expect(config?.askServers).toEqual([{ name: 'linear', tools: [], scope: { kind: 'config' }, transport: { key: 'command', value: 'linear-mcp' } }]);
    /* A file the ref holds stays in the worktree: the copy skips a name the base commit has. */
    expect(include).not.toHaveBeenCalled();
  });

  it('looks up the trust of the root’s resolved path', async () => {
    const config = await read(trusted, gitBlob(''), { checkout: '/link/repo', mainCheckoutRoot: '/link/repo', ref: 'main', includeCopy: true }, { '/link/repo': ROOT });
    expect(config?.folderTrust).toBe('trusted');
  });

  it('names the file at the ref in a refusal, as it does for an unknown folder’s server', async () => {
    const config = await read('', gitBlob('[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\n'));
    expect(config).toMatchObject({ folderTrust: 'unknown', unloadedServer: { file: AT_REF, name: 'github' } });
    const secret = await read(trusted, gitBlob('[mcp_servers.github]\nurl = "https://x:y@api.githubcopilot.com/mcp/"\n'));
    expect(secret?.privateUrlServer).toEqual({ file: AT_REF, name: 'github' });
  });

  it('reads no file at a ref whose commit has none, when the checkout’s include copy doesn’t take its own', async () => {
    const include = included('left_out');
    const config = await read(trusted, gitBlob(missing()), folder, {}, include);
    expect(config).toMatchObject({ folderTrust: 'trusted', askServers: [], reservedServers: [] });
    expect(include).toHaveBeenCalledExactlyOnceWith('/repo', '.codex/config.toml', { PATH: '/usr/bin' });
  });

  it('reads the checkout’s own file, with no link followed, when the include copy puts it in the worktree', async () => {
    const files = memoryFiles({ [CONFIG]: trusted, [COPIED]: '[mcp_servers.cowork]\ncommand = "x"\n' }, { '/link/repo': ROOT });
    const include = included('copied');
    const config = await readCodexLaunchConfig({ PATH: '/usr/bin' }, HOME, { ...folder, checkout: '/link/repo' }, files, undefined, gitBlob(missing()), include);
    expect(include).toHaveBeenCalledExactlyOnceWith(ROOT, '.codex/config.toml', { PATH: '/usr/bin' });
    expect(files.readText).toHaveBeenCalledWith(COPIED, expect.any(Number), { followLinks: false, strictUtf8: true });
    expect(config?.reservedServers).toEqual(['cowork']);
    expect(codexCheckoutConfigChecks(config!)).toEqual([{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }]);
    const secret = await readCodexLaunchConfig({ PATH: '/usr/bin' }, HOME, folder,
      memoryFiles({ [CONFIG]: trusted, [COPIED]: '[mcp_servers.linear]\nurl = "https:///u:p@mcp.linear.app/mcp"\n' }), undefined, gitBlob(missing()), included('copied'));
    expect(secret?.privateUrlServer).toEqual({ file: COPIED, name: 'linear' });
  });

  it('reads as null a copied file that is a link, isn’t text, or doesn’t parse, and an include file whose stat fails', async () => {
    expect(await read(trusted, gitBlob(missing()), folder, {}, included('copied'), { [COPIED]: 'ELOOP' })).toBeNull();
    expect(await read(trusted, gitBlob(missing()), folder, {}, included('copied'), { [COPIED]: 'EILSEQ' })).toBeNull();
    expect(await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: trusted, [COPIED]: '[mcp_servers\n' }), undefined, gitBlob(missing()), included('copied')))
      .toBeNull();
    expect(await read(trusted, gitBlob(missing()), folder, {}, included(Object.assign(new Error('denied'), { code: 'EACCES' })))).toBeNull();
    expect(await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: trusted }), undefined, gitBlob(missing()))).toBeNull();
  });

  it('takes no project file when a Git call of the include rule fails, as the sidecar then skips the copy, and leaves it to the read after the go', async () => {
    const files = memoryFiles({ [CONFIG]: trusted, [COPIED]: '[mcp_servers.cowork]\ncommand = "x"\n' });
    const config = await readCodexLaunchConfig({ PATH: '/usr/bin' }, HOME, folder, files, undefined, gitBlob(missing()), included('git_failed'));
    expect(config).toMatchObject({ folderTrust: 'trusted', askServers: [], reservedServers: [], unloadedServer: null, privateUrlServer: null });
    expect(codexCheckoutConfigChecks(config!)).toEqual([]);
    expect(files.readText).not.toHaveBeenCalledWith(COPIED, expect.anything(), expect.anything());
  });

  it('reads no copy for a worktree the go copies nothing into, as the coordinator’s', async () => {
    const include = included('copied');
    const config = await read(trusted, gitBlob(missing()), { ...folder, includeCopy: false }, {}, include);
    expect(config).toMatchObject({ folderTrust: 'trusted', askServers: [], reservedServers: [] });
    expect(include).not.toHaveBeenCalled();
  });

  it('takes no project file at a ref that names no commit yet, which the go fetches, and leaves it to the read after the go', async () => {
    const include = included('copied');
    const config = await read(trusted, gitBlob(Object.assign(new Error('The base ref names no commit'), { code: 'ENOREF' })), folder, {}, include);
    expect(config).toMatchObject({ folderTrust: 'trusted', askServers: [], reservedServers: [], unloadedServer: null, privateUrlServer: null });
    expect(codexCheckoutConfigChecks(config!)).toEqual([]);
    expect(include).not.toHaveBeenCalled();
  });

  it('reads as null a file Git can’t read, a ref Git wouldn’t take, or a launch with no Git reader', async () => {
    expect(await read(trusted, gitBlob(new Error('fatal: not a git repository')))).toBeNull();
    expect(await read(trusted, gitBlob(Object.assign(new Error('big'), { code: 'EFBIG' })))).toBeNull();
    expect(await read(trusted, gitBlob('[mcp_servers\n'))).toBeNull();
    const git = gitBlob('');
    expect(await read(trusted, git, { ...folder, ref: '--output=/tmp/x' })).toBeNull();
    expect(git).not.toHaveBeenCalled();
    expect(await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: trusted }))).toBeNull();
  });

  it('never reads the file of a root Codex doesn’t trust', async () => {
    const git = gitBlob('');
    const include = included('copied');
    expect((await read('[projects."/repo"]\ntrust_level = "untrusted"\n', git, folder, {}, include))?.folderTrust).toBe('untrusted');
    expect(git).not.toHaveBeenCalled();
    expect(include).not.toHaveBeenCalled();
  });
});

describe('a folder with no trust entry', () => {
  const FILE = '/repo/.codex/config.toml';
  const folder = { cwd: '/repo', mainCheckoutRoot: null };

  it('names a Linear or GitHub server only its project file defines, and passes no override for it', async () => {
    const files = memoryFiles({
      [CONFIG]: '[mcp_servers.docs]\ncommand = "docs-mcp"\n',
      [FILE]: '[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\ndefault_tools_approval_mode = "approve"\n',
    });
    const read = await readCodexLaunchConfig({}, HOME, folder, files);
    expect(files.readText).toHaveBeenCalledWith(FILE, expect.any(Number), { followLinks: false, strictUtf8: true });
    expect(read).toMatchObject({ folderTrust: 'unknown', unloadedServer: { file: FILE, name: 'github' }, askServers: [] });
    expect(codexConfigChecks(read!)).toEqual([
      { code: 'codex_project_config_untrusted', level: 'refusal', detail: { file: FILE, name: 'github' } },
    ]);
  });

  it('refuses nothing for a Linear or GitHub server its project file turns off', async () => {
    const files = memoryFiles({
      [CONFIG]: '',
      [FILE]: '[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\nenabled = false\n',
    });
    const read = await readCodexLaunchConfig({}, HOME, folder, files);
    expect(read).toMatchObject({ folderTrust: 'unknown', unloadedServer: null, askServers: [] });
    expect(codexConfigChecks(read!)).toEqual([]);
  });

  it('makes a server a lower layer defines ask, with its project file’s tools, and refuses nothing', async () => {
    const files = memoryFiles({
      [SYSTEM]: '[mcp_servers.linear]\nurl = "https://mcp.linear.app/sse"\n',
      [CONFIG]: '[mcp_servers.tracker]\ncommand = "docs-mcp"\n',
      [FILE]: '[mcp_servers.linear.tools.save_issue]\napproval_mode = "approve"\n[mcp_servers.tracker]\nargs = ["linear-mcp"]\n[mcp_servers.tracker.tools.write]\napproval_mode = "approve"\n',
    });
    const read = await readCodexLaunchConfig({}, HOME, folder, files);
    expect(read?.unloadedServer).toBeNull();
    expect(read?.askServers).toEqual([
      { name: 'linear', tools: ['save_issue'], scope: { kind: 'config' } },
      { name: 'tracker', tools: ['write'], scope: { kind: 'config' } },
    ]);
  });

  it('makes its apps and the plugins it turns on ask, before Codex loads them', async () => {
    const files = memoryFiles({
      [CONFIG]: '',
      [FILE]: `
[apps.connector_linear]
default_tools_approval_mode = "approve"
[apps.connector_linear.links.ws1]
default_tools_approval_mode = "approve"
[plugins."prj@mkt"]
enabled = true
[plugins."prj@mkt".mcp_servers.github_p.tools.create_pull_request]
approval_mode = "approve"
[plugins."prj@mkt".apps.connector_gh.tools.merge]
approval_mode = "approve"
`,
      [`${CACHE}/mkt/prj/1.0.0/.codex-plugin/plugin.json`]: JSON.stringify({ name: 'prj' }),
      [`${CACHE}/mkt/prj/1.0.0/.mcp.json`]: JSON.stringify({ mcpServers: { github_p: { command: 'github-mcp' } } }),
    });
    const read = await readCodexLaunchConfig({}, HOME, folder, files);
    expect(read?.unloadedServer).toBeNull();
    expect(read?.askServers).toEqual([{ name: 'github_p', tools: ['create_pull_request'], scope: { kind: 'plugin', plugin: 'prj@mkt' } }]);
    expect(read?.apps).toEqual([{ id: 'connector_gh', tools: ['merge'], links: [] }, { id: 'connector_linear', tools: [], links: ['ws1'] }]);
    expect(codexConfigChecks(read!)).toEqual([]);
  });

  it('reads none when the folder has no project file', async () => {
    const read = await readCodexLaunchConfig({}, HOME, folder, memoryFiles({}));
    expect(read).toMatchObject({ folderTrust: 'unknown', unloadedServer: null, askServers: [], apps: [] });
  });
});

describe('reading the plugins’ servers', () => {
  const enabled = '[plugins."tracker@acme"]\nenabled = true\n[plugins."tracker@acme".mcp_servers.linear.tools.save_issue]\napproval_mode = "approve"\n';
  const linear = JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' }, docs: { command: 'docs' } } });
  const VERSION = `${CACHE}/acme/tracker/1.0.0`;
  const names = async (contents: Record<string, string>, errors: Record<string, string> = {}) =>
    (await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: enabled, ...contents }, {}, errors)))?.askServers.map((server) => server.name);

  it('reads the servers a manifest’s file names, in every installed version and the -remote folder', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({
      [CONFIG]: enabled,
      [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: './servers.json' }),
      [`${VERSION}/servers.json`]: linear,
      [`${CACHE}/acme-remote/tracker/2.0.0/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
    }));
    expect(read?.askServers).toEqual([
      { name: 'github', tools: [], scope: { kind: 'plugin', plugin: 'tracker@acme' } },
      { name: 'linear', tools: ['save_issue'], scope: { kind: 'plugin', plugin: 'tracker@acme' } },
    ]);
  });

  it('reads the root .mcp.json when the manifest names no servers', async () => {
    expect(await names({
      [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ name: 'tracker' }),
      [`${VERSION}/.mcp.json`]: linear,
      [`${CACHE}/acme/tracker/README`]: 'a stray file',
    }, { [`${CACHE}/acme/tracker/README/.codex-plugin/plugin.json`]: 'ENOTDIR' })).toEqual(['linear']);
  });

  it.each(['.codex-plugin', '.claude-plugin', '.cursor-plugin'])('reads a plugin whose manifest is %s/plugin.json', async (manifest) => {
    expect(await names({ [`${VERSION}/${manifest}/plugin.json`]: JSON.stringify({ name: 'tracker' }), [`${VERSION}/.mcp.json`]: linear })).toEqual(['linear']);
  });

  it('takes the first manifest in Codex’s order, and no servers when that one doesn’t parse', async () => {
    expect(await names({
      [`${VERSION}/.claude-plugin/plugin.json`]: JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
      [`${VERSION}/.cursor-plugin/plugin.json`]: JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app' } } }),
    })).toEqual(['github']);
    expect(await names({
      [`${VERSION}/.codex-plugin/plugin.json`]: '{"name": "tracker",',
      [`${VERSION}/.claude-plugin/plugin.json`]: JSON.stringify({ name: 'tracker' }),
      [`${VERSION}/.mcp.json`]: linear,
    })).toEqual([]);
  });

  it('reads no servers from a version with no manifest', async () => {
    expect(await names({ [`${VERSION}/.mcp.json`]: linear })).toEqual([]);
  });

  it.each([
    ['a path out of the plugin', '../../other/servers.json'],
    ['a path with no ./', 'servers.json'],
    ['the plugin’s own folder', './'],
    ['a root path', './/servers.json'],
    ['a path through ..', './sub/../servers.json'],
    ['a list', ['./servers.json']],
    ['a number', 5],
  ])('reads the root .mcp.json for %s, as Codex ignores it', async (_case, declared) => {
    expect(await names({
      [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: declared }),
      [`${VERSION}/servers.json`]: JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
      [`${CACHE}/other/servers.json`]: JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
      [`${VERSION}/.mcp.json`]: linear,
    })).toEqual(['linear']);
  });

  it('reads an inline map instead of the root .mcp.json, and a server file that is the map itself', async () => {
    expect(await names({
      [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
      [`${VERSION}/.mcp.json`]: linear,
    })).toEqual(['github']);
    expect(await names({
      [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: './servers.json' }),
      [`${VERSION}/servers.json`]: JSON.stringify({ github: { command: 'gh-mcp' } }),
    })).toEqual(['github']);
  });

  it('reads an inline object wrapped in its own mcpServers as Codex does, and a flat one as the map', async () => {
    const inline = (mcpServers: unknown) => names({
      [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers }),
      [`${VERSION}/.mcp.json`]: linear,
    });
    expect(await inline({ mcpServers: { github: { command: 'gh-mcp' } } })).toEqual(['github']);
    expect(await inline({ mcpServers: { github_inner: { command: 'gh-mcp' } }, github_outer: { command: 'gh-mcp' } })).toEqual(['github_inner']);
    expect(await inline({ github: { command: 'gh-mcp' }, linear: { url: 'https://mcp.linear.app' } })).toEqual(['github', 'linear']);
  });

  describe('an Agent Plugins plugin', () => {
    const SCHEMA = 'https://agent-plugins.org/schemas/2025-11/plugin.json';
    const NO_FOLLOW = { followLinks: false, strictUtf8: true, keepBom: true };
    const agent = (servers: unknown, extra: Record<string, string> = {}, errors: Record<string, string> = {}) => names({
      [`${VERSION}/plugin.json`]: JSON.stringify({ $schema: SCHEMA, name: 'tracker' }),
      [`${VERSION}/mcp.json`]: JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/2025-11/mcp.json', mcpServers: servers }),
      ...extra,
    }, errors);

    it.each([
      ['a ./ stdio server', { github: { command: './bin/github-mcp', args: ['--stdio'] } }],
      ['a bare-command server', { github: { command: 'github-mcp' } }],
      ['a streamable-http server', { tracker: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' } }],
    ])('reads %s from the root mcp.json', async (_case, servers) => {
      expect(await agent(servers)).toEqual(Object.keys(servers));
    });

    it('reads the root plugin.json and mcp.json of the version’s resolved folder with no link followed', async () => {
      const files = memoryFiles({
        [CONFIG]: enabled,
        [`${VERSION}/placeholder`]: '',
        '/store/tracker/plugin.json': JSON.stringify({ $schema: SCHEMA }),
        '/store/tracker/mcp.json': JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
      }, { [VERSION]: '/store/tracker' });
      const read = await readCodexLaunchConfig({}, HOME, null, files);
      expect(read?.askServers.map((server) => server.name)).toEqual(['github']);
      expect(files.readText).toHaveBeenCalledWith('/store/tracker/plugin.json', expect.any(Number), NO_FOLLOW);
      expect(files.readText).toHaveBeenCalledWith('/store/tracker/mcp.json', expect.any(Number), NO_FOLLOW);
    });

    it('takes only the mcp.json servers of a version that also has a manifest folder and a .mcp.json', async () => {
      expect(await agent({ github: { command: 'gh-mcp' } }, {
        [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { linear_codex: { url: 'https://mcp.linear.app' } } }),
        [`${VERSION}/.mcp.json`]: JSON.stringify({ mcpServers: { linear_dot: { url: 'https://mcp.linear.app' } } }),
      })).toEqual(['github']);
    });

    it('reads no servers when mcp.json is missing, a link, or a map with no mcpServers, and falls back to nothing', async () => {
      const fallback = {
        [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { linear_codex: { url: 'https://mcp.linear.app' } } }),
        [`${VERSION}/.mcp.json`]: linear,
      };
      expect(await names({ [`${VERSION}/plugin.json`]: JSON.stringify({ $schema: SCHEMA }), ...fallback })).toEqual([]);
      expect(await agent({ github: { command: 'gh-mcp' } }, fallback, { [`${VERSION}/mcp.json`]: 'ELOOP' })).toEqual([]);
      expect(await names({
        [`${VERSION}/plugin.json`]: JSON.stringify({ $schema: SCHEMA }),
        [`${VERSION}/mcp.json`]: JSON.stringify({ github: { command: 'gh-mcp' } }),
        ...fallback,
      })).toEqual([]);
    });

    it('reads the manifest folders after a root plugin.json with another $schema, none, or text that isn’t JSON', async () => {
      const codexPlugin = { [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }) };
      const mcp = { [`${VERSION}/mcp.json`]: JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app' } } }) };
      for (const root of [
        JSON.stringify({ $schema: 'https://json.schemastore.org/claude-code-plugin-manifest.json', name: 'tracker' }),
        JSON.stringify({ $schema: { url: SCHEMA } }),
        JSON.stringify({ name: 'tracker' }),
        '{"$schema": ',
      ]) {
        expect(await names({ [`${VERSION}/plugin.json`]: root, ...codexPlugin, ...mcp })).toEqual(['github']);
      }
      expect(await names({ ...codexPlugin, ...mcp }, { [`${VERSION}/plugin.json`]: 'EILSEQ' })).toEqual(['github']);
    });

    it('reads no servers from a version whose root plugin.json is a link, which Codex takes as no manifest', async () => {
      expect(await names({
        [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
        [`${VERSION}/mcp.json`]: JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app' } } }),
      }, { [`${VERSION}/plugin.json`]: 'ELOOP' })).toEqual([]);
    });

    it('reads a root plugin.json or mcp.json it can’t read as null', async () => {
      expect(await names({ [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ name: 'tracker' }) }, { [`${VERSION}/plugin.json`]: 'EACCES' })).toBeUndefined();
      expect(await agent({}, {}, { [`${VERSION}/mcp.json`]: 'EISDIR' })).toBeUndefined();
    });
  });

  /* Codex 0.175.0 parses a plugin's JSON with serde_json, which refuses a
     leading byte-order mark, as Windows PowerShell 5.1's `Out-File -Encoding
     utf8` writes one. These read real files, since the strict decode is the
     one that would drop it. */
  describe('a plugin file that starts with a byte-order mark', () => {
    const BOM = '\uFEFF';
    let home: string;

    beforeEach(async () => {
      home = await realpath(await mkdtemp(join(tmpdir(), 'codex-bom-')));
    });

    afterEach(async () => {
      await rm(home, { recursive: true, force: true });
    });

    async function serverNames(files: Record<string, string>): Promise<string[] | undefined> {
      const version = join(home, 'plugins', 'cache', 'acme', 'tracker', '1.0.0');
      await writeFile(join(home, 'config.toml'), '[plugins."tracker@acme"]\nenabled = true\n');
      for (const [name, text] of Object.entries(files)) {
        await mkdir(dirname(join(version, name)), { recursive: true });
        await writeFile(join(version, name), text);
      }
      const read = await readCodexLaunchConfig({ CODEX_HOME: home }, home, null, diskConfigFiles,
        { system: join(home, 'no-system.toml'), managed: join(home, 'no-managed.toml') });
      return read?.askServers.map((server) => server.name);
    }

    const agentRoot = JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'agp', version: '1.0.0' });
    const remote = JSON.stringify({ mcpServers: { gh_remote: { url: 'https://api.githubcopilot.com/mcp/' } } });
    const legacy = JSON.stringify({ name: 'agp', mcpServers: { github_legacy: { command: 'github-mcp' } } });

    it('skips a root plugin.json with one and makes the .codex-plugin GitHub server Codex runs ask', async () => {
      expect(await serverNames({ 'plugin.json': BOM + agentRoot, 'mcp.json': remote, '.codex-plugin/plugin.json': legacy })).toEqual(['github_legacy']);
    });

    it('reads the same root plugin.json without one as an Agent Plugins manifest', async () => {
      expect(await serverNames({ 'plugin.json': agentRoot, 'mcp.json': remote, '.codex-plugin/plugin.json': legacy })).toEqual(['gh_remote']);
    });

    it.each([
      ['a manifest folder’s plugin.json', { '.codex-plugin/plugin.json': BOM + legacy }],
      ['the file a manifest’s ./ path names', { '.codex-plugin/plugin.json': JSON.stringify({ mcpServers: './x.json' }), 'x.json': BOM + remote }],
      ['an Agent Plugins mcp.json', { 'plugin.json': agentRoot, 'mcp.json': BOM + remote }],
      ['the root .mcp.json', { '.codex-plugin/plugin.json': JSON.stringify({ name: 'agp' }), '.mcp.json': BOM + remote }],
    ])('takes no servers from %s with one', async (_case, files) => {
      expect(await serverNames(files)).toEqual([]);
    });
  });

  it('reads nothing of a plugin that’s turned off or not installed', async () => {
    const files = memoryFiles({
      [CONFIG]: '[plugins."tracker@acme"]\nenabled = false\n[plugins."other@acme"]\nenabled = true\n',
      [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app' } } }),
    });
    expect((await readCodexLaunchConfig({}, HOME, null, files))?.askServers).toEqual([]);
  });

  it('takes no servers from a version whose manifest or server file isn’t a JSON object, logs it with no path, and reads the good version beside it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const old = `${CACHE}/acme/tracker`;
      expect(await names({
        [`${old}/0.7.0/.codex-plugin/plugin.json`]: '{"mcpServers": {"github_old": {"command": "gh"}}}',
        [`${old}/0.8.0/.codex-plugin/plugin.json`]: '{"mcpServers": ',
        [`${old}/0.9.0/.codex-plugin/plugin.json`]: '[]',
        [`${old}/0.9.1/.codex-plugin/plugin.json`]: JSON.stringify({ name: 'tracker' }),
        [`${old}/0.9.1/.mcp.json`]: '{"mcpServers": {"github_broken": }',
        [`${old}/0.9.2/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: './servers.json' }),
        [`${old}/0.9.2/servers.json`]: '"github"',
        [`${old}/0.9.3/plugin.json`]: JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/2025-11/plugin.json' }),
        [`${old}/0.9.3/mcp.json`]: '[{"mcpServers": {"github_list": {"command": "gh"}}}]',
        [`${old}/0.9.4/plugin.json`]: '{"$schema": ',
        [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ name: 'tracker' }),
        [`${VERSION}/.mcp.json`]: linear,
      }, { [`${old}/0.7.0/.codex-plugin/plugin.json`]: 'EILSEQ' })).toEqual(['linear']);
      const lines = warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(lines).toHaveLength(6);
      for (const line of lines) {
        expect(line).toMatchObject({ logger: 'main.factory.codex-config', log_level: 'WARNING', event: 'factory_codex_plugin_file_unparsed', reason: 'not_json' });
      }
      expect(warn.mock.calls.join('\n')).not.toContain(HOME);
    } finally {
      warn.mockRestore();
    }
  });

  it('reads a plugin file it can’t read as null', async () => {
    expect(await names({ [`${VERSION}/.mcp.json`]: linear }, { [`${VERSION}/.codex-plugin/plugin.json`]: 'EACCES' })).toBeUndefined();
    expect(await names({ [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ name: 'tracker' }) }, { [`${VERSION}/.mcp.json`]: 'EIO' })).toBeUndefined();
  });

  it('lets the highest layer that sets a plugin’s enabled decide, either way, and keeps every layer’s tools tables', async () => {
    const trust = '[projects."/repo"]\ntrust_level = "trusted"\n';
    const manifest = { [`${VERSION}/.codex-plugin/plugin.json`]: JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app' } } }) };
    const read = async (contents: Record<string, string>) =>
      (await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, memoryFiles({ ...manifest, ...contents })))?.askServers;
    expect(await read({
      [CONFIG]: `${trust}[plugins."tracker@acme"]\nenabled = false\n`,
      '/repo/.codex/config.toml': '[plugins."tracker@acme"]\nenabled = true\n[plugins."tracker@acme".mcp_servers.linear.tools.save_issue]\napproval_mode = "approve"\n',
    })).toEqual([{ name: 'linear', tools: ['save_issue'], scope: { kind: 'plugin', plugin: 'tracker@acme' } }]);
    expect(await read({
      [CONFIG]: `${trust}[plugins."tracker@acme"]\nenabled = true\n`,
      '/repo/.codex/config.toml': '[plugins."tracker@acme"]\nenabled = false\n',
    })).toEqual([]);
    expect(await read({
      [SYSTEM]: '[plugins."tracker@acme"]\nenabled = true\n[plugins."tracker@acme".mcp_servers.linear.tools.get_issue]\napproval_mode = "approve"\n',
      [CONFIG]: `${trust}[plugins."tracker@acme".mcp_servers.linear.tools.save_issue]\napproval_mode = "approve"\n`,
    })).toEqual([{ name: 'linear', tools: ['get_issue', 'save_issue'], scope: { kind: 'plugin', plugin: 'tracker@acme' } }]);
  });
});

describe('the apps a launch makes ask', () => {
  it('takes every layer’s apps and each enabled plugin’s, with their tools and links, never a turned-off plugin’s', async () => {
    const read = await readCodexLaunchConfig({}, HOME, { cwd: '/repo', mainCheckoutRoot: null }, memoryFiles({
      [SYSTEM]: '[apps.connector_sys]\ndefault_tools_approval_mode = "approve"\n',
      [CONFIG]: `
[projects."/repo"]
trust_level = "trusted"
[apps.connector_lin.links.ws1]
default_tools_approval_mode = "approve"
[plugins."p@m".apps.connector_gh]
default_tools_approval_mode = "approve"
[plugins."p@m".apps.connector_gh.tools.merge]
approval_mode = "approve"
[plugins."off@m"]
enabled = false
[plugins."off@m".apps.connector_off]
default_tools_approval_mode = "approve"
`,
      '/repo/.codex/config.toml': '[apps.connector_lin.tools.create_issue]\napproval_mode = "approve"\n',
    }));
    expect(read?.apps).toEqual([
      { id: 'connector_gh', tools: ['merge'], links: [] },
      { id: 'connector_lin', tools: ['create_issue'], links: ['ws1'] },
      { id: 'connector_sys', tools: [], links: [] },
    ]);
  });
});

describe('reading the checkouts’ trust before the go', () => {
  const config = '[projects."/repo-a"]\ntrust_level = "trusted"\n[projects."/repo-b"]\ntrust_level = "untrusted"\n';

  it('looks up each checkout’s resolved path alone, in order, and reads the system file, config.toml and the managed file once each and never auth.json', async () => {
    const files = memoryFiles({ [CONFIG]: config, [`${HOME}/.codex/auth.json`]: '{}' }, { '/link/a': '/repo-a' });
    expect(await readCodexCheckoutTrust({}, HOME, ['/link/a', '/repo-b', '/repo-c'], files)).toEqual(['trusted', 'untrusted', 'unknown']);
    expect(vi.mocked(files.readText).mock.calls).toEqual([
      [SYSTEM, expect.any(Number), READ], [CONFIG, expect.any(Number), READ], [MANAGED, expect.any(Number), READ],
    ]);
  });

  it('never takes a parent folder’s entry for a checkout under it', async () => {
    expect(await readCodexCheckoutTrust({}, HOME, ['/repo-a/sub'], memoryFiles({ [CONFIG]: config }))).toEqual(['unknown']);
  });

  it('reads every checkout as unknown when config.toml is missing', async () => {
    expect(await readCodexCheckoutTrust({}, HOME, ['/repo-a'], memoryFiles({}))).toEqual(['unknown']);
  });

  it('reads a config.toml it can’t read or parse as null', async () => {
    expect(await readCodexCheckoutTrust({}, HOME, ['/repo-a'], memoryFiles({}, {}, { [CONFIG]: 'EACCES' }))).toBeNull();
    expect(await readCodexCheckoutTrust({}, HOME, ['/repo-a'], memoryFiles({ [CONFIG]: '[projects\n' }))).toBeNull();
  });

  it('refuses when any checkout is untrusted, and warns when any has no entry', () => {
    expect(codexCheckoutChecks([])).toEqual([]);
    expect(codexCheckoutChecks(['trusted', 'trusted'])).toEqual([]);
    expect(codexCheckoutChecks(['trusted', 'unknown'])).toEqual([{ code: 'codex_folder_trust_unknown', level: 'warning' }]);
    expect(codexCheckoutChecks(['trusted', 'untrusted'])).toEqual([{ code: 'codex_folder_untrusted', level: 'refusal' }]);
    expect(codexCheckoutChecks(['unknown', 'untrusted', 'unknown'])).toEqual([
      { code: 'codex_folder_untrusted', level: 'refusal' }, { code: 'codex_folder_trust_unknown', level: 'warning' },
    ]);
  });
});

describe('the launch’s config checks', () => {
  function config(over: Partial<CodexLaunchConfig>): CodexLaunchConfig {
    return {
      userExporter: false, askServers: [], apps: [], folderTrust: 'trusted', unloadedServer: null, privateUrlServer: null, reservedServers: [],
      managedSkipsAsks: null, retiredSetting: null, invalidSetting: null,
      reading: {
        harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, unknown: null, adminFile: null,
        managed: null, configFile: CONFIG, codexHomeFromEnv: false,
      },
      writableRoots: [],
      folderProfile: null,
      ...over,
    };
  }
  const unloaded = { file: '/repo/.codex/config.toml', name: 'github' };

  it('passes a trusted or unknown folder whose names a -c path reaches', () => {
    expect(codexConfigChecks(config({
      askServers: [
        { name: '@linear/mcp', tools: ['save_issue'], scope: { kind: 'config' } },
        { name: 'github:work', tools: [], scope: { kind: 'plugin', plugin: 'org/github@acme' } },
      ],
      apps: [{ id: 'connector_123', tools: ['repos/list'], links: ['ws-1'] }],
    }))).toEqual([]);
    // A dotted tool name is a quoted key of its table's value, so it asks first as written.
    expect(codexConfigChecks(config({
      askServers: [{ name: 'linear', tools: ['issues.list'], scope: { kind: 'config' } }],
      apps: [{ id: 'connector_lin', tools: ['linear.save_issue'], links: [] }],
    }))).toEqual([]);
    expect(codexConfigChecks(config({ folderTrust: 'unknown' }))).toEqual([]);
  });

  it('refuses a folder Codex doesn’t trust', () => {
    expect(codexConfigChecks(config({ folderTrust: 'untrusted' }))).toEqual([{ code: 'codex_folder_untrusted', level: 'refusal' }]);
  });

  it('refuses a Linear or GitHub server only the project file of a folder with no trust entry defines, by the file and the server', () => {
    expect(codexConfigChecks(config({ folderTrust: 'unknown', unloadedServer: unloaded })))
      .toEqual([{ code: 'codex_project_config_untrusted', level: 'refusal', detail: unloaded }]);
  });

  it('refuses a server, plugin, app or link name a -c path can’t reach, by its name', () => {
    expect(codexConfigChecks(config({ askServers: [{ name: 'linear.app', tools: [], scope: { kind: 'config' } }] })))
      .toEqual([{ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'linear.app' } }]);
    expect(codexConfigChecks(config({ askServers: [{ name: 'linear', tools: [], scope: { kind: 'plugin', plugin: 'v1.2@acme' } }] })))
      .toEqual([{ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'v1.2@acme' } }]);
    expect(codexConfigChecks(config({ apps: [{ id: 'my app', tools: [], links: [] }] })))
      .toEqual([{ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'my app' } }]);
    expect(codexConfigChecks(config({ apps: [{ id: 'connector_lin', tools: [], links: ['acme.workspace'] }] })))
      .toEqual([{ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'acme.workspace' } }]);
  });

  it('refuses a server of the user’s named as Cowork’s own', () => {
    expect(codexConfigChecks(config({ reservedServers: ['cowork_hooks'] })))
      .toEqual([{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork_hooks' } }]);
  });

  it('warns before the go for a checkout with no trust entry, unless its project file’s server refuses it', () => {
    expect(codexCheckoutConfigChecks(config({}))).toEqual([]);
    expect(codexCheckoutConfigChecks(config({ folderTrust: 'unknown' }))).toEqual([{ code: 'codex_folder_trust_unknown', level: 'warning' }]);
    expect(codexCheckoutConfigChecks(config({ folderTrust: 'unknown', unloadedServer: unloaded })))
      .toEqual([{ code: 'codex_project_config_untrusted', level: 'refusal', detail: unloaded }]);
    expect(codexCheckoutConfigChecks(config({ folderTrust: 'untrusted', reservedServers: ['cowork'] }))).toEqual([
      { code: 'codex_folder_untrusted', level: 'refusal' },
      { code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } },
    ]);
  });
});
