import { readFileSync } from 'fs';
import { resolve } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ipcRenderer } from 'electron';
import type { InAppBrowserBridge } from '../shared/browser-contract';
import { IPC } from '../shared/ipc-channels';
import { computerControlArgument, mainWindowWebPreferences } from './main-window-preferences';

const exposed = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: Record<string, unknown>) => { exposed.current = api; },
  },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn(), send: vi.fn(), sendSync: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}));

describe('the preload flag', () => {
  it('reports supportsDocumentPreview as literal true on a shell with the guard', async () => {
    vi.resetModules();
    await import('./preload');
    expect(exposed.current?.supportsDocumentPreview).toBe(true);
  });
});

describe('the preview listener flag in the preload', () => {
  it('reports supportsPreviewListener as literal true', async () => {
    vi.resetModules();
    await import('./preload');
    expect(exposed.current?.supportsPreviewListener).toBe(true);
  });
});

describe('the in-app browser in the preload', () => {
  it.each([
    ['39.8.10', false],
    ['43.2.0', false],
    ['44.0.0', true],
    ['45.2.3', true],
    [undefined, false],
  ])('on Electron %s exposes the pane: %s', async (version, supported) => {
    const { inAppBrowserExposure } = await import('./preload');
    const browser = {} as InAppBrowserBridge;
    expect(inAppBrowserExposure(version, browser)).toEqual({ supportsInAppBrowser: supported, browser: supported ? browser : undefined });
  });

  it("exposes the pane by this shell's own Electron version", async () => {
    // Node runs the tests, so there is no Electron version: below the floor.
    vi.resetModules();
    await import('./preload');
    expect(exposed.current?.supportsInAppBrowser).toBe(false);
    expect(exposed.current?.browser).toBeUndefined();
    Object.defineProperty(process.versions, 'electron', { value: '45.2.3', configurable: true });
    try {
      vi.resetModules();
      await import('./preload');
      expect(exposed.current?.supportsInAppBrowser).toBe(true);
      expect(exposed.current?.browser).toMatchObject({ ready: expect.any(Function), clearData: expect.any(Function) });
    } finally {
      delete (process.versions as Record<string, unknown>).electron;
    }
  });
});

describe('the home folder in the preload', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['HOME', '/Users/me', 'C:\\Users\\me', '/Users/me'],
    ['USERPROFILE when HOME is unset, as on Windows', undefined, 'C:\\Users\\me', 'C:\\Users\\me'],
    ['neither', undefined, undefined, null],
  ])('reads %s', async (_label, home, userProfile, homeDir) => {
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', userProfile);
    vi.resetModules();
    await import('./preload');
    expect(exposed.current?.homeDir).toBe(homeDir);
  });
});

describe('the in-app browser registration in the preload', () => {
  it('hands the renderer each registration main reports, until it stops listening', async () => {
    vi.resetModules();
    await import('./preload');
    const onBrowserRegistered = exposed.current?.onBrowserRegistered as (cb: () => void) => () => void;
    const cb = vi.fn();
    const stop = onBrowserRegistered(cb);
    const [channel, listener] = (ipcRenderer.on as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(channel).toBe(IPC.BROWSER_REGISTERED);
    (listener as () => void)();
    expect(cb).toHaveBeenCalledTimes(1);
    stop();
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(IPC.BROWSER_REGISTERED, listener);
  });
});

describe('mainWindowWebPreferences', () => {
  it('hands the renderer the server port and the preload beside it', () => {
    const preferences = mainWindowWebPreferences(43210);
    expect(preferences.additionalArguments).toEqual(['--cowork-server-port=43210']);
    expect(preferences.preload).toBe(resolve(__dirname, 'preload.js'));
  });

  it('adds the computer-control flag only where the shell supports it', () => {
    expect(mainWindowWebPreferences(43210, computerControlArgument(true)).additionalArguments)
      .toEqual(['--cowork-server-port=43210', '--cowork-computer-control=1']);
    expect(mainWindowWebPreferences(43210, computerControlArgument(false)).additionalArguments).toEqual(['--cowork-server-port=43210']);
    // An unpackaged run on macOS without the helper: Settings says how to build it.
    expect(computerControlArgument(false, true)).toEqual(['--cowork-computer-helper-missing=1']);
    expect(computerControlArgument(true, true)).toEqual(['--cowork-computer-control=1']);
    expect(computerControlArgument(true, false, 'win32')).toEqual(['--cowork-computer-control=1', '--cowork-computer-os=win32']);
    expect(computerControlArgument(false, true, 'darwin')).toEqual(['--cowork-computer-helper-missing=1', '--cowork-computer-os=darwin']);
    expect(computerControlArgument(false, false, 'win32')).toEqual(['--cowork-computer-os=win32']);
  });
});

describe('the main window wiring in app.ts', () => {
  /*
   * Read from source rather than run: app.ts registers the whole app at import.
   * The seams are the window's preferences, the guard's registration and the
   * token listener app.ts registers, the way mindshubFinalizeBridge.test.ts
   * pins its handler. A slice whose anchors go missing is empty, so the checks
   * on it fail instead of reading a wider text. server-token-listener.test.ts
   * runs the listener, and the Electron spec runs it with the guard for real.
   */
  const source = readFileSync(resolve(__dirname, 'app.ts'), 'utf-8');
  const start = source.indexOf('function createWindow()');
  const end = start < 0 ? -1 : source.indexOf('\n}\n', start);
  const createWindow = end > start ? source.slice(start, end) : '';
  const listenerStart = createWindow.indexOf('webRequest.onBeforeSendHeaders(');
  const firstLoad = listenerStart < 0 ? -1 : createWindow.indexOf('loadMainRenderer(mainWindow);', listenerStart);
  const listener = firstLoad > listenerStart ? createWindow.slice(listenerStart, firstLoad) : '';

  it('locates createWindow, the token listener and the first load after it, so the checks below are not vacuous', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(listenerStart).toBeGreaterThan(-1);
    expect(firstLoad).toBeGreaterThan(listenerStart);
  });

  it('builds the main window from mainWindowWebPreferences', () => {
    // The second argument is "Talk to your Mac"'s flag (computerControlArgument).
    expect(createWindow).toContain('webPreferences: mainWindowWebPreferences(getServerPort(), computerControlArgument(computerControl.supported(), DEV_HELPER_OS, computerOs?.os ?? null))');
  });

  it('registers the guard on the main window before the window loads anything', () => {
    const registered = createWindow.indexOf('mainPreviewGuard = guardDocumentPreviewFrames(mainWindow.webContents);');
    expect(registered).toBeGreaterThan(-1);
    for (const load of ['loadMainRenderer(mainWindow);']) {
      expect(createWindow.indexOf(load)).toBeGreaterThan(registered);
    }
  });

  it('attaches the main window to the frame access before the window loads anything', () => {
    const attached = createWindow.indexOf('shellWindow(mainWindow);');
    expect(attached).toBeGreaterThan(-1);
    expect(createWindow.indexOf('loadMainRenderer(mainWindow);')).toBeGreaterThan(attached);
  });

  it('attaches every other window app.ts creates to the frame access as it creates it', () => {
    const outside = source.slice(0, start) + source.slice(end);
    const created = outside.match(/new BrowserWindow\(/g) ?? [];
    const attached = outside.match(/(?:widgetShellWindow|shellWindow)\(new BrowserWindow\(options\)\)/g) ?? [];
    expect(created.length).toBeGreaterThan(0);
    expect(attached).toHaveLength(created.length);
  });

  it('registers artifact frames for the window that asks, from the frame that asks', () => {
    expect(source).toContain('ipcMain.handle(IPC.ARTIFACT_FRAME_REGISTER, (event, url) => (\n    serverFrameAccess.registerFrame(event.sender.id, event.senderFrame, url)\n  ));');
  });

  it('registers serverTokenListener with the frame access and the per-request port, token and proof getters', () => {
    for (const dep of ['serverTokenListener({', 'access: serverFrameAccess,', 'serverPort: getServerPort,', 'token: getServerAuthToken,', 'windowProof: getWindowProof,', 'viteDevPort,', 'viteProxyPort,']) {
      expect(listener).toContain(dep);
    }
  });

  it("gives the listener this window's contents as the main window, and nothing once it is destroyed", () => {
    const captured = createWindow.indexOf('const proofWindow = mainWindow;');
    expect(captured).toBeGreaterThan(-1);
    expect(captured).toBeLessThan(listenerStart);
    expect(listener).toContain('mainWindow: () => (proofWindow.isDestroyed() ? null : proofWindow.webContents),');
  });

  it("holds the server's requests while a start is pending, before the Minds gate sees them", () => {
    expect(listener).toMatch(/gate: beforeLoopbackRouteCheck\(gatesInOrder\(\s*holdWhileServerStarts\(getServerPort, untilServerStartSettles\),\s*\(details, settle\) => gateMindsResponseCreationRequest\(/);
  });

  it('leaves the frame to the listener and hands the Minds gate\'s answer back to it', () => {
    expect(listener).not.toContain('.frame');
    expect(listener).toContain('gateMindsResponseCreationRequest(');
    expect(listener).toContain('settle(ready);');
  });
});
