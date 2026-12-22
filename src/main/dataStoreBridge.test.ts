/* The two native boundaries the data-store actions cross, which neither the
   renderer tests (they stub the bridge) nor server-process.test.ts (it calls
   the functions directly) can see: preload sends each action on its own
   channel, and each channel's handler in app.ts runs that action. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { IPC } from '../shared/ipc-channels';

const invoke = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const exposed = vi.hoisted(() => ({ current: null as Record<string, (...args: unknown[]) => unknown> | null }));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: Record<string, (...args: unknown[]) => unknown>) => { exposed.current = api; },
  },
  ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}));

describe('preload sends each data-store action on its own channel', () => {
  beforeEach(async () => {
    invoke.mockClear();
    vi.resetModules();
    await import('./preload');
  });

  it.each([
    ['dataStoreStartFresh', IPC.SERVER_DATA_STORE_START_FRESH],
    ['dataStoreUpgrade', IPC.SERVER_DATA_STORE_UPGRADE],
    ['quitApp', IPC.APP_QUIT],
  ])('%s invokes %s', async (method, channel) => {
    await exposed.current![method]();

    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith(channel);
  });

  it('passes nothing from the window on: main decides from its own record', async () => {
    await exposed.current!.dataStoreStartFresh('/etc/passwd');
    await exposed.current!.dataStoreUpgrade({ force: true });

    expect(invoke.mock.calls).toEqual([[IPC.SERVER_DATA_STORE_START_FRESH], [IPC.SERVER_DATA_STORE_UPGRADE]]);
  });
});

describe('each data-store channel runs its own action in main', () => {
  /* Read from source, not executed: app.ts registers every handler in the
     app at import and pulls in Electron, the server process and the installer
     with them. mindshubFinalizeBridge.test.ts pins its handler the same way. */
  const src = readFileSync(resolve(__dirname, 'app.ts'), 'utf-8');
  const handlerOf = (channel: string): string => {
    const start = src.indexOf(`ipcMain.handle(IPC.${channel},`);
    return start < 0 ? '' : src.slice(start, src.indexOf('\n', start));
  };

  it.each([
    ['SERVER_DATA_STORE_START_FRESH', '() => startFreshDataStore()'],
    ['SERVER_DATA_STORE_UPGRADE', '() => upgradeDataStoreAndStart()'],
    ['APP_QUIT', '() => { app.quit(); }'],
  ])('%s runs %s, with no argument from the window', (channel, action) => {
    expect(handlerOf(channel)).toBe(`ipcMain.handle(IPC.${channel}, ${action});`);
  });
});
