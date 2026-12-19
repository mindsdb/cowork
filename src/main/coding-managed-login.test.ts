import { execFileSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CONFIG_FILE_BYTES } from './factory/permission-keys';
import { claudeLoginPinned, type PolicyStores } from './coding-managed-login';

let root: string;
let managedDir: string;
let projectDir: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-managed-login-'));
  managedDir = path.join(root, 'managed');
  projectDir = path.join(root, 'project');
  fs.mkdirSync(managedDir);
  fs.mkdirSync(projectDir);
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function dropIn(value: unknown): void {
  writeJson(path.join(managedDir, 'managed-settings.d', '10-login.json'), value);
}

/* Stores that must not be asked, for platforms that have neither. */
const noStores: PolicyStores = {
  plistAsJson: vi.fn(async () => { throw new Error('not read on this platform'); }),
  queryRegistry: vi.fn(async () => { throw new Error('not read on this platform'); }),
};

const linux = () => claudeLoginPinned({ managedDir, platform: 'linux', stores: noStores });

describe('managed settings files', () => {
  it.each([
    ['forceLoginMethod', 'claudeai'],
    ['forceLoginOrgUUID', 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'],
    ['forceLoginOrgUUID', ['xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx']],
    ['forceLoginOrgUUID', []],
    ['forceLoginGatewayUrl', 'https://gateway.example.test'],
    ['forceLoginMethod', ''],
  ])('refuses a %s pin of %j', async (key, value) => {
    dropIn({ [key]: value });
    expect(await linux()).toBe(true);
  });

  it('allows a pin key whose value is null', async () => {
    dropIn({ forceLoginMethod: null, forceLoginOrgUUID: null, forceLoginGatewayUrl: null });
    expect(await linux()).toBe(false);
  });

  const offTheProxy: Array<[string, Record<string, unknown>]> = [
    ['an allowedProviders list', { allowedProviders: ['anthropic'] }],
    ['an empty allowedProviders list', { allowedProviders: [] }],
    ...['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'].map((name): [string, Record<string, unknown>] => [`an env block naming ${name}`, { env: { [name]: 'set-by-policy' } }]),
    ...['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_ANTHROPIC_AWS',
      'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_GATEWAY']
      .map((name): [string, Record<string, unknown>] => [`an env block switching providers with ${name}`, { env: { [name]: '1' } }]),
  ];
  it.each(offTheProxy)('refuses %s, which keeps Claude Code off the proxy', async (_label, settings) => {
    writeJson(path.join(managedDir, 'managed-settings.json'), settings);
    expect(await linux()).toBe(true);
  });

  it('allows an env block that names other variables', async () => {
    writeJson(path.join(managedDir, 'managed-settings.json'), { env: { ANTHROPIC_MODEL: 'opus', HTTPS_PROXY: 'http://proxy.example.test', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' } });
    expect(await linux()).toBe(false);
  });

  it('matches an env name in any case on Windows only', async () => {
    writeJson(path.join(managedDir, 'managed-settings.json'), { env: { anthropic_base_url: 'set-by-policy' } });
    const stores: PolicyStores = { ...noStores, queryRegistry: vi.fn(async () => { throw Object.assign(new Error('no value'), { code: 1 }); }) };
    expect(await linux()).toBe(false);
    expect(await claudeLoginPinned({ managedDir, platform: 'win32', stores })).toBe(true);
  });

  it('allows an absent policy and fails closed when the drop-ins cannot be read', async () => {
    expect(await linux()).toBe(false);
    fs.writeFileSync(path.join(managedDir, 'managed-settings.d'), 'not a directory');
    await expect(linux()).rejects.toThrow();
  });

  it('fails closed on a managed file that is not JSON', async () => {
    fs.writeFileSync(path.join(managedDir, 'managed-settings.json'), '{not json');
    await expect(linux()).rejects.toThrow();
  });
});

describe("the task folder's own settings", () => {
  const check = () => claudeLoginPinned({ managedDir, projectDir, platform: 'linux', stores: noStores });

  it.each([
    ['settings.json', { forceLoginMethod: 'console' }],
    ['settings.local.json', { forceLoginOrgUUID: ['xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'] }],
    ['settings.json', { forceLoginGatewayUrl: 'https://gateway.example.test' }],
  ])('refuses a login pin in .claude/%s', async (name, settings) => {
    writeJson(path.join(projectDir, '.claude', name), settings);
    expect(await check()).toBe(true);
  });

  it('refuses a project provider override on the MindsHub route', async () => {
    writeJson(path.join(projectDir, '.claude', 'settings.json'), { env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' }, allowedProviders: ['anthropic'] });
    expect(await check()).toBe(true);
  });

  it('checks the main checkout’s BOM-prefixed local policy from a linked worktree', async () => {
    const worktree = path.join(root, 'task-worktree');
    execFileSync('git', ['init', '--quiet', projectDir]);
    execFileSync('git', ['-C', projectDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'fixture']);
    execFileSync('git', ['-C', projectDir, 'worktree', 'add', '--quiet', '--detach', worktree]);
    const local = path.join(projectDir, '.claude', 'settings.local.json');
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, '\uFEFF{"forceLoginMethod":"console"}' + ' '.repeat(1050000));
    expect(await claudeLoginPinned({ managedDir, projectDir: worktree, platform: 'linux', stores: noStores })).toBe(true);
  });

  it.each([
    ['127.0.0.1,localhost', false], ['127.0.0.1:8765', false], ['*', false],
    ['127.0.0.1:9876', true], ['localhost,example.com', true], ['', true],
  ] as const)('checks whether NO_PROXY=%s excludes the sidecar endpoint', async (value, blocked) => {
    writeJson(path.join(projectDir, '.claude', 'settings.json'), { env: { NO_PROXY: value } });
    expect(await claudeLoginPinned({ managedDir, projectDir, platform: 'linux', stores: noStores, proxyPort: 8765 })).toBe(blocked);
  });

  it('allows a project with no settings, or with .claude as a file', async () => {
    expect(await check()).toBe(false);
    fs.writeFileSync(path.join(projectDir, '.claude'), 'not a folder');
    expect(await check()).toBe(false);
  });

  /* Claude Code skips a project settings file with errors whole, so a pin in
     it never takes effect. */
  it.each([
    ['a trailing comma', '{"forceLoginMethod": "console",}'],
    ['a comment', '// pinned\n{"forceLoginMethod": "console"}'],
  ])('reads a project settings file with %s as holding no pin', async (_label, text) => {
    fs.mkdirSync(path.join(projectDir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.claude', 'settings.local.json'), text);
    expect(await check()).toBe(false);
  });

  it('reads a settings path that is not a file as holding no pin, and still reads the other file', async () => {
    fs.mkdirSync(path.join(projectDir, '.claude', 'settings.local.json'), { recursive: true });
    expect(await check()).toBe(false);
    writeJson(path.join(projectDir, '.claude', 'settings.json'), { forceLoginMethod: 'console' });
    expect(await check()).toBe(true);
  });

  it('refuses to launch when a project file exceeds the read limit', async () => {
    const file = path.join(projectDir, '.claude', 'settings.json');
    writeJson(file, {});
    fs.truncateSync(file, MAX_CONFIG_FILE_BYTES + 1);
    await expect(check()).rejects.toThrow('Could not check the Claude Code settings.');
  });

  it('still fails closed on a managed file it cannot read', async () => {
    writeJson(path.join(projectDir, '.claude', 'settings.json'), { permissions: {} });
    fs.writeFileSync(path.join(managedDir, 'managed-settings.json'), '{"forceLoginMethod": "console",}');
    await expect(check()).rejects.toThrow();
  });
});

describe('the operating system policy stores', () => {
  let preferencesDir: string;
  beforeEach(() => {
    preferencesDir = path.join(root, 'Managed Preferences');
  });

  function profile(folder: string): string {
    const file = path.join(folder, 'com.anthropic.claudecode.plist');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, '<plist/>');
    return file;
  }

  it("reads the user's macOS profile, then the device's, as JSON", async () => {
    const userProfile = profile(path.join(preferencesDir, os.userInfo().username));
    const deviceProfile = profile(preferencesDir);
    const replies: Record<string, unknown> = { [userProfile]: { permissions: {} }, [deviceProfile]: { forceLoginOrgUUID: ['xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'] } };
    const stores: PolicyStores = { ...noStores, plistAsJson: vi.fn(async (file: string) => JSON.stringify(replies[file])) };
    expect(await claudeLoginPinned({ managedDir, platform: 'darwin', preferencesDir, stores })).toBe(true);
    expect(stores.plistAsJson).toHaveBeenNthCalledWith(1, userProfile);
    expect(stores.plistAsJson).toHaveBeenNthCalledWith(2, deviceProfile);
  });

  it('allows a Mac with no profile, and fails closed when a profile cannot be converted', async () => {
    const stores: PolicyStores = { ...noStores, plistAsJson: vi.fn(async () => { throw new Error('plutil failed'); }) };
    expect(await claudeLoginPinned({ managedDir, platform: 'darwin', preferencesDir, stores })).toBe(false);
    expect(stores.plistAsJson).not.toHaveBeenCalled();
    profile(preferencesDir);
    await expect(claudeLoginPinned({ managedDir, platform: 'darwin', preferencesDir, stores })).rejects.toThrow();
  });

  it('reads both Windows hives, skips one without the value, and refuses a pin in the other', async () => {
    const queryRegistry = vi.fn(async (args: readonly string[]) => {
      if (args[1].startsWith('HKLM')) throw Object.assign(new Error('no value'), { code: 1 });
      return `\r\nHKEY_CURRENT_USER\\SOFTWARE\\Policies\\ClaudeCode\r\n    Settings    REG_SZ    ${JSON.stringify({ forceLoginGatewayUrl: 'https://gateway.example.test' })}\r\n`;
    });
    expect(await claudeLoginPinned({ managedDir, platform: 'win32', stores: { ...noStores, queryRegistry } })).toBe(true);
    expect(queryRegistry.mock.calls.map(([args]) => args[1])).toEqual(['HKLM\\SOFTWARE\\Policies\\ClaudeCode', 'HKCU\\SOFTWARE\\Policies\\ClaudeCode']);
  });

  it('allows Windows hives without the value, and fails closed when reg.exe fails another way', async () => {
    const missing = vi.fn(async () => { throw Object.assign(new Error('no value'), { code: 1 }); });
    expect(await claudeLoginPinned({ managedDir, platform: 'win32', stores: { ...noStores, queryRegistry: missing } })).toBe(false);
    const broken = vi.fn(async () => { throw Object.assign(new Error('access denied'), { code: 5 }); });
    await expect(claudeLoginPinned({ managedDir, platform: 'win32', stores: { ...noStores, queryRegistry: broken } })).rejects.toThrow();
  });
});
