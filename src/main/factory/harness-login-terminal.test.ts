import { EventEmitter } from 'events';
import { existsSync } from 'fs';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(), spawn: vi.fn(), access: vi.fn(), mkdtemp: vi.fn(), rm: vi.fn(), writeFile: vi.fn(),
}));
vi.mock('child_process', () => ({ execFile: mocks.execFile, spawn: mocks.spawn }));
vi.mock('fs/promises', () => mocks);
const panel = vi.hoisted(() => ({ runSignInTab: vi.fn(), showSignInTab: vi.fn() }));
vi.mock('./user-terminal-wiring', () => panel);
const app = vi.hoisted(() => ({ isPackaged: true, getAppPath: vi.fn<() => string>() }));
vi.mock('electron', () => ({ app }));

import { runHarnessLoginInTerminal, showHarnessLoginTerminal } from './harness-login-terminal';

const originalPlatform = process.platform;
const originalResources = process.resourcesPath;
const REPO = path.join(__dirname, '..', '..', '..');
const dir = '/private/tmp/cowork-login-fixture';
const env = { HOME: '/own', CODEX_HOME: '/custom/codex', PATH: '/vendor/bin', FIXTURE_PROVIDER_KEY: 'never persist this value' };

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  Object.defineProperty(process, 'resourcesPath', { value: '/opt/MindsHub Cowork/resources', configurable: true });
  mocks.mkdtemp.mockResolvedValue(dir);
  mocks.writeFile.mockResolvedValue(undefined);
  mocks.access.mockResolvedValue(undefined);
  mocks.execFile.mockImplementation((_path, _args, _options, callback) => callback(null, '', ''));
  mocks.spawn.mockImplementation(() => {
    const proc = new EventEmitter();
    queueMicrotask(() => proc.emit('exit', 0));
    return proc;
  });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  Object.defineProperty(process, 'resourcesPath', { value: originalResources, configurable: true });
  app.isPackaged = true;
  vi.restoreAllMocks();
});

it('opens a fixed Terminal document and runs the vendor in its own terminal with no Cowork output pipes', async () => {
  await expect(runHarnessLoginInTerminal('codexOwn', '/vendor/bin/codex', ['login'], env)).resolves.toBe(true);
  expect(mocks.execFile).toHaveBeenCalledWith('/usr/bin/open', ['-b', 'com.apple.Terminal', dir + '/Sign in.command'],
    expect.objectContaining({ timeout: 15_000 }), expect.any(Function));
  expect(mocks.spawn).toHaveBeenCalledWith('/usr/bin/screen',
    expect.arrayContaining([dir + '/done', '/vendor/bin/codex', 'login']),
    expect.objectContaining({ env: expect.objectContaining(env), stdio: 'ignore', timeout: 600_000 }));
  const written = JSON.stringify(mocks.writeFile.mock.calls);
  for (const value of Object.values(env)) expect(written).not.toContain(value);
  expect(written).not.toContain('/vendor/bin/codex');
  expect(written).toContain('autodetach off');
  expect(written).toContain('deflog off');
  // Off the alternate screen, so the vendor's last words stay in the window.
  expect(written).toContain("termcapinfo * 'ti@:te@'");
  expect(mocks.rm).toHaveBeenCalledWith(dir, { recursive: true, force: true });
  expect(panel.runSignInTab).not.toHaveBeenCalled();
});

it('returns false after terminal cancellation even if the terminal host itself exits zero', async () => {
  mocks.access.mockImplementation(async (path: string) => {
    if (path.endsWith('/done')) throw new Error('missing');
  });
  await expect(runHarnessLoginInTerminal('claudeOwn', '/vendor/bin/claude', ['auth', 'login'], env)).resolves.toBe(false);
  expect(mocks.rm).toHaveBeenCalledOnce();
});

it('cleans the launcher document and never starts the CLI when Terminal cannot open', async () => {
  mocks.execFile.mockImplementation((_file, _args, _options, callback) => callback(new Error('no Terminal')));
  await expect(runHarnessLoginInTerminal('claudeOwn', '/vendor/bin/claude', ['auth', 'login'], env)).rejects.toThrow('no Terminal');
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.rm).toHaveBeenCalledOnce();
});

it('brings Terminal forward only while a login window is up, and opens no second document', async () => {
  let opened!: () => void;
  mocks.execFile.mockImplementationOnce((_file, _args, _options, callback) => { opened = () => callback(null, '', ''); });
  const host = new EventEmitter();
  mocks.spawn.mockReturnValue(host);
  const login = runHarnessLoginInTerminal('codexOwn', '/vendor/bin/codex', ['login'], env);
  await vi.waitFor(() => expect(mocks.execFile).toHaveBeenCalledOnce());
  // Terminal is still opening the login's own window.
  await showHarnessLoginTerminal('codexOwn');
  expect(mocks.execFile).toHaveBeenCalledOnce();
  opened();
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
  await showHarnessLoginTerminal('codexOwn');
  expect(mocks.execFile).toHaveBeenCalledTimes(2);
  expect(mocks.execFile.mock.calls[1].slice(0, 2)).toEqual(['/usr/bin/open', ['-b', 'com.apple.Terminal']]);
  host.emit('exit', 0);
  await expect(login).resolves.toBe(true);
  await showHarnessLoginTerminal('codexOwn');
  expect(mocks.execFile).toHaveBeenCalledTimes(2);
});

/* What Linux adds, so the browser the login opens outlives it. */
const OPENER = { PATH: '/opt/MindsHub Cowork/resources/linux-bin:/vendor/bin', BROWSER: 'cowork-open-browser' };

it.each([['linux', OPENER], ['win32', {}]])('runs the same login in the Terminal panel on %s, with the same limit, and opens no macOS Terminal', async (platform, added) => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  for (const signedIn of [true, false]) {
    panel.runSignInTab.mockResolvedValueOnce(signedIn);
    await expect(runHarnessLoginInTerminal('claudeOwn', '/vendor/bin/claude', ['auth', 'login'], env)).resolves.toBe(signedIn);
  }
  expect(panel.runSignInTab).toHaveBeenCalledWith({ harness: 'claudeOwn', file: '/vendor/bin/claude', args: ['auth', 'login'], env: { ...env, ...added }, timeoutMs: 600_000 });
  await showHarnessLoginTerminal('claudeOwn');
  expect(panel.showSignInTab).toHaveBeenCalledExactlyOnceWith('claudeOwn');
  for (const call of [mocks.execFile, mocks.spawn, mocks.mkdtemp]) expect(call).not.toHaveBeenCalled();
});

it("keeps the person's own BROWSER for the opener on Linux, and finds the opener in a development checkout", async () => {
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  app.isPackaged = false;
  // `electron dist/main/main/index.js`, as make dev and npm start run it, makes the app's path that script's folder.
  app.getAppPath.mockReturnValue(path.join(REPO, 'dist', 'main', 'main'));
  await runHarnessLoginInTerminal('codexOwn', '/vendor/bin/codex', ['login'], { ...env, BROWSER: 'firefox %s' });
  const folder = path.join(REPO, 'build', 'linux-bin');
  expect(existsSync(path.join(folder, 'cowork-open-browser'))).toBe(true);
  expect(panel.runSignInTab.mock.calls[0][0].env).toEqual({
    ...env, PATH: folder + ':/vendor/bin', BROWSER: 'cowork-open-browser', COWORK_LOGIN_BROWSER: 'firefox %s',
  });
});
