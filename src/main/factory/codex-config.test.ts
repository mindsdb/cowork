import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CODEX_SYSTEM_CONFIG_FILE, codexCheckoutChecks, codexCheckoutConfigChecks, codexConfigChecks, codexFolderTrust, codexLaunchConfig,
  readCodexCheckoutTrust, readCodexLaunchConfig, type CodexLaunchConfig, type CodexRefFolder,
} from './codex-config';
import { diskConfigFiles, type ConfigFiles } from './permission-keys';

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
const SYSTEM = CODEX_SYSTEM_CONFIG_FILE;
const READ = { followLinks: true, strictUtf8: true };

describe('reading the launch config', () => {
  it('reads the system file and $CODEX_HOME/config.toml once each, links followed and strict UTF-8, and never auth.json', async () => {
    const seen = memoryFiles({ '/Users/me/codex-a/config.toml': '', '/Users/me/codex-a/auth.json': '{}' });
    await readCodexLaunchConfig({ CODEX_HOME: '/Users/me/codex-a' }, HOME, null, seen);
    expect(SYSTEM).toBe('/etc/codex/config.toml');
    expect(vi.mocked(seen.readText).mock.calls).toEqual([
      [SYSTEM, expect.any(Number), READ],
      ['/Users/me/codex-a/config.toml', expect.any(Number), READ],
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
    expect(read?.reading).toMatchObject({ harness: 'codex_tab', approvalPolicy: null, unknown: false, configFile: CONFIG });
  });

  it('reads the ask-first keys from the same text', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n' }));
    expect(read?.reading).toMatchObject({ approvalPolicy: 'never', sandboxMode: 'danger-full-access', unknown: false });
  });

  it('reads ask-first keys Codex refuses as unknown, and still reads the rest', async () => {
    const read = await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: 'profile = "missing"\n[mcp_servers.linear]\nurl = "https://mcp.linear.app"\n' }));
    expect(read?.reading).toMatchObject({ unknown: true, approvalPolicy: null });
    expect(read?.askServers.map((server) => server.name)).toEqual(['linear']);
  });

  it('reads a file it can’t read or parse as null', async () => {
    expect(await readCodexLaunchConfig({}, HOME, null, memoryFiles({}, {}, { [CONFIG]: 'EACCES' }))).toBeNull();
    expect(await readCodexLaunchConfig({}, HOME, null, memoryFiles({ [CONFIG]: '[otel\n' }))).toBeNull();
  });
});

describe('the system layer', () => {
  const OTHER_SYSTEM = '/opt/codex-system/config.toml';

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
    const read = await readCodexLaunchConfig({}, HOME, null, files, OTHER_SYSTEM);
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
  const included = (answer: boolean | Error) => vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer ? COPIED : null;
  });
  /* The checkout's own .codex/config.toml adds a server named as Cowork's own, which a read of it refuses. */
  const read = (user: string, git: ReturnType<typeof gitBlob>, at: CodexRefFolder = folder, links: Record<string, string> = {},
    include: ReturnType<typeof included> = included(false), errors: Record<string, string> = {}) =>
    readCodexLaunchConfig({ PATH: '/usr/bin' }, HOME, at, memoryFiles({ [CONFIG]: user, [COPIED]: '[mcp_servers.cowork]\ncommand = "x"\n' }, links, errors),
      undefined, git, include);

  it('takes the main checkout root’s trust and the file the ref holds, through Git, never the working copy', async () => {
    const git = gitBlob('[mcp_servers.linear]\ncommand = "linear-mcp"\n');
    const include = included(true);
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
    const include = included(false);
    const config = await read(trusted, gitBlob(missing()), folder, {}, include);
    expect(config).toMatchObject({ folderTrust: 'trusted', askServers: [], reservedServers: [] });
    expect(include).toHaveBeenCalledExactlyOnceWith('/repo', '.codex/config.toml', { PATH: '/usr/bin' });
  });

  it('reads the checkout’s own file, with no link followed, when the include copy puts it in the worktree', async () => {
    const files = memoryFiles({ [CONFIG]: trusted, [COPIED]: '[mcp_servers.cowork]\ncommand = "x"\n' }, { '/link/repo': ROOT });
    const include = included(true);
    const config = await readCodexLaunchConfig({ PATH: '/usr/bin' }, HOME, { ...folder, checkout: '/link/repo' }, files, undefined, gitBlob(missing()), include);
    expect(include).toHaveBeenCalledExactlyOnceWith(ROOT, '.codex/config.toml', { PATH: '/usr/bin' });
    expect(files.readText).toHaveBeenCalledWith(COPIED, expect.any(Number), { followLinks: false, strictUtf8: true });
    expect(config?.reservedServers).toEqual(['cowork']);
    expect(codexCheckoutConfigChecks(config!)).toEqual([{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }]);
    const secret = await readCodexLaunchConfig({ PATH: '/usr/bin' }, HOME, folder,
      memoryFiles({ [CONFIG]: trusted, [COPIED]: '[mcp_servers.linear]\nurl = "https:///u:p@mcp.linear.app/mcp"\n' }), undefined, gitBlob(missing()), included(true));
    expect(secret?.privateUrlServer).toEqual({ file: COPIED, name: 'linear' });
  });

  it('reads as null a copied file that is a link, isn’t text, or doesn’t parse, and one Git can’t say it copies', async () => {
    expect(await read(trusted, gitBlob(missing()), folder, {}, included(true), { [COPIED]: 'ELOOP' })).toBeNull();
    expect(await read(trusted, gitBlob(missing()), folder, {}, included(true), { [COPIED]: 'EILSEQ' })).toBeNull();
    expect(await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: trusted, [COPIED]: '[mcp_servers\n' }), undefined, gitBlob(missing()), included(true)))
      .toBeNull();
    expect(await read(trusted, gitBlob(missing()), folder, {}, included(new Error('git ls-files exited 128')))).toBeNull();
    expect(await readCodexLaunchConfig({}, HOME, folder, memoryFiles({ [CONFIG]: trusted }), undefined, gitBlob(missing()))).toBeNull();
  });

  it('reads no copy for a worktree the go copies nothing into, as the coordinator’s', async () => {
    const include = included(true);
    const config = await read(trusted, gitBlob(missing()), { ...folder, includeCopy: false }, {}, include);
    expect(config).toMatchObject({ folderTrust: 'trusted', askServers: [], reservedServers: [] });
    expect(include).not.toHaveBeenCalled();
  });

  it('takes no project file at a ref that names no commit yet, which the go fetches, and leaves it to the read after the go', async () => {
    const include = included(true);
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
    const include = included(true);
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
      const read = await readCodexLaunchConfig({ CODEX_HOME: home }, home, null, diskConfigFiles, join(home, 'no-system.toml'));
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

  it('looks up each checkout’s resolved path alone, in order, and reads the system file and config.toml once each and never auth.json', async () => {
    const files = memoryFiles({ [CONFIG]: config, [`${HOME}/.codex/auth.json`]: '{}' }, { '/link/a': '/repo-a' });
    expect(await readCodexCheckoutTrust({}, HOME, ['/link/a', '/repo-b', '/repo-c'], files)).toEqual(['trusted', 'untrusted', 'unknown']);
    expect(vi.mocked(files.readText).mock.calls).toEqual([[SYSTEM, expect.any(Number), READ], [CONFIG, expect.any(Number), READ]]);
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
      reading: {
        harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, profile: null, unknown: false,
        configFile: CONFIG, rulesFile: `${HOME}/.codex/rules/default.rules`, codexHomeFromEnv: false,
      },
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
    expect(codexConfigChecks(config({ folderTrust: 'unknown' }))).toEqual([]);
  });

  it('refuses a folder Codex doesn’t trust', () => {
    expect(codexConfigChecks(config({ folderTrust: 'untrusted' }))).toEqual([{ code: 'codex_folder_untrusted', level: 'refusal' }]);
  });

  it('refuses a Linear or GitHub server only the project file of a folder with no trust entry defines, by the file and the server', () => {
    expect(codexConfigChecks(config({ folderTrust: 'unknown', unloadedServer: unloaded })))
      .toEqual([{ code: 'codex_project_config_untrusted', level: 'refusal', detail: unloaded }]);
  });

  it('refuses a server, tool, plugin, app or link name a -c path can’t reach, by its name', () => {
    expect(codexConfigChecks(config({ askServers: [{ name: 'linear.app', tools: [], scope: { kind: 'config' } }] })))
      .toEqual([{ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'linear.app' } }]);
    expect(codexConfigChecks(config({ askServers: [{ name: 'linear', tools: ['issues.list'], scope: { kind: 'config' } }] })))
      .toEqual([{ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'issues.list' } }]);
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
