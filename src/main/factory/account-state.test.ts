import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryEditScope } from '../server-process';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windows: [] as { isDestroyed: () => boolean; webContents: { send: ReturnType<typeof vi.fn> } }[],
  diagnostic: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handlers.set(channel, handler) },
  BrowserWindow: { getAllWindows: () => h.windows },
}));
vi.mock('../server-process', () => ({ factoryEditScope: vi.fn() }));
vi.mock('../token-store', () => ({ factorySessionAccountChangesAt: vi.fn() }));
vi.mock('../../shared/diagnostics', () => ({ diagnostic: h.diagnostic }));

import { factoryEditScope } from '../server-process';
import { factorySessionAccountChangesAt } from '../token-store';
import { IPC } from '../../shared/ipc-channels';
import { factoryAccountState, pushFactoryAccountState, registerFactoryAccountIpc } from './account-state';

const SCOPE: FactoryEditScope = { owner: 'acct-1', orgId: 'org-1', storeRoot: '/home/orgs/org-1' };

function openWindow(destroyed = false, send = vi.fn()) {
  const shown = { isDestroyed: () => destroyed, webContents: { send } };
  h.windows.push(shown);
  return shown;
}

beforeEach(() => {
  h.handlers.clear();
  h.windows.length = 0;
  vi.mocked(factoryEditScope).mockReset();
  vi.mocked(factorySessionAccountChangesAt).mockReset().mockReturnValue(null);
  h.diagnostic.mockReset();
});

describe("the window's Factory account state", () => {
  it('is signed in exactly while main names a Factory account for the current store', () => {
    expect(factoryAccountState(SCOPE)).toBe('signed_in');
    expect(factoryAccountState(null)).toBe('signed_out');
  });

  it('answers the read with the state now, which needs no running sidecar', () => {
    registerFactoryAccountIpc();
    const read = h.handlers.get(IPC.FACTORY_ACCOUNT_STATE_GET)!;
    vi.mocked(factoryEditScope).mockReturnValue(SCOPE);
    expect(read()).toBe('signed_in');
    vi.mocked(factoryEditScope).mockReturnValue(null);
    expect(read()).toBe('signed_out');
  });

  it('pushes the state to every open window, past one that fails to take it', () => {
    vi.mocked(factoryEditScope).mockReturnValue(null);
    const closing = openWindow(false, vi.fn(() => { throw new Error('closing'); }));
    const destroyed = openWindow(true);
    const open = openWindow();
    pushFactoryAccountState();
    expect(closing.webContents.send).toHaveBeenCalledWith(IPC.FACTORY_ACCOUNT_CHANGED, 'signed_out');
    expect(destroyed.webContents.send).not.toHaveBeenCalled();
    expect(open.webContents.send).toHaveBeenCalledWith(IPC.FACTORY_ACCOUNT_CHANGED, 'signed_out');
  });

  it('logs a state it cannot read and pushes nothing', () => {
    const error = new Error('record unreadable');
    vi.mocked(factoryEditScope).mockImplementation(() => { throw error; });
    const open = openWindow();
    expect(() => pushFactoryAccountState()).not.toThrow();
    expect(open.webContents.send).not.toHaveBeenCalled();
    expect(h.diagnostic).toHaveBeenCalledWith('main.factory.account-state', 'WARNING', 'factory_account_state_unreadable', error);
  });
});

describe('a session whose tokens lapse with no auth transition', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const pushed = (window: ReturnType<typeof openWindow>) => window.webContents.send.mock.calls.map(([, state]) => state);

  it('pushes the state again when the access token that names the account expires', () => {
    const open = openWindow();
    vi.mocked(factoryEditScope).mockReturnValue(SCOPE);
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(Date.now() + 5_000);
    pushFactoryAccountState();
    vi.mocked(factoryEditScope).mockReturnValue(null);
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(null);
    vi.advanceTimersByTime(4_999);
    expect(pushed(open)).toEqual(['signed_in']);
    vi.advanceTimersByTime(1);
    expect(pushed(open)).toEqual(['signed_in', 'signed_out']);
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(pushed(open)).toEqual(['signed_in', 'signed_out']);
  });

  it('replaces the timer on each push, so a refresh that moved the expiry pushes at the new one alone', () => {
    const open = openWindow();
    vi.mocked(factoryEditScope).mockReturnValue(SCOPE);
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(Date.now() + 5_000);
    pushFactoryAccountState();
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(Date.now() + 60_000);
    pushFactoryAccountState();
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(null);
    vi.advanceTimersByTime(59_999);
    expect(pushed(open)).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(pushed(open)).toHaveLength(3);
  });

  /* A timer's clock stops while the machine sleeps: the wall clock passes
     the lapse with the timer still pending, and app.ts pushes on 'resume'. */
  it('reads a lapse that passed during sleep by the wall clock when pushed on wake', () => {
    const open = openWindow();
    vi.mocked(factoryEditScope).mockReturnValue(SCOPE);
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(Date.now() + 2 * 60 * 60_000);
    pushFactoryAccountState();
    vi.setSystemTime(Date.now() + 10 * 60 * 60_000);
    vi.mocked(factoryEditScope).mockReturnValue(null);
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(null);
    expect(pushed(open)).toEqual(['signed_in']);
    pushFactoryAccountState();
    expect(pushed(open)).toEqual(['signed_in', 'signed_out']);
    vi.advanceTimersByTime(2 * 60 * 60_000);
    expect(pushed(open)).toEqual(['signed_in', 'signed_out']);
  });

  it('waits out a lapse past the longest timer setTimeout takes instead of pushing at once', () => {
    const open = openWindow();
    vi.mocked(factoryEditScope).mockReturnValue(SCOPE);
    vi.mocked(factorySessionAccountChangesAt).mockReturnValue(Date.now() + 30 * 24 * 60 * 60_000);
    pushFactoryAccountState();
    vi.advanceTimersByTime(60_000);
    expect(pushed(open)).toHaveLength(1);
  });
});
