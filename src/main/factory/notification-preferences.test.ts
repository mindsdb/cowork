import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../shared/ipc-channels';
import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationPreferencesStore, registerNotificationPreferencesIpc } from './notification-preferences';

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, handler: (...args: unknown[]) => unknown) => handlers.set(key, handler) },
}));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

let dir: string;
let account: string | null;
let store: NotificationPreferencesStore;
const newStore = () => new NotificationPreferencesStore(() => account && path.join(dir, account));
const file = () => path.join(dir, account!, 'factory-notifications.json');

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'factory-notification-prefs-'));
  account = 'first';
  store = newStore();
  handlers.clear();
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('Factory notification preferences', () => {
  it('starts with all switches on, saves independent switches and restores them after relaunch', () => {
    const first = store.read();
    expect(first.values).toEqual({ asks: true, failures: true, notes: true, parts: true, badge: true });
    expect(readdirSync(dir)).toEqual([]);
    store.set(first.scope, 'failures', false);
    store.set(first.scope, 'badge', false);
    expect(newStore().current()).toEqual({ ...DEFAULT_NOTIFICATION_PREFERENCES, failures: false, badge: false });
  });

  it('keeps accounts isolated and refuses writes using a previous account or previous launch', () => {
    const first = store.read();
    store.set(first.scope, 'asks', false);
    account = 'second';
    expect(() => store.set(first.scope, 'parts', false)).toThrow();
    const second = store.read();
    expect(second.scope).not.toBe(first.scope);
    expect(second.values).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(() => newStore().set(second.scope, 'parts', false)).toThrow();
    account = null;
    expect(() => store.current()).toThrow();
    expect(() => store.set(second.scope, 'parts', false)).toThrow();
    account = 'first';
    expect(store.read().values.asks).toBe(false);
  });

  it('merges defaults for missing fields, caches the notifier read, and preserves saved data if a write fails', () => {
    mkdirSync(path.dirname(file()));
    writeFileSync(file(), '{"notes":false}');
    const initial = store.read();
    expect(initial.values).toEqual({ ...DEFAULT_NOTIFICATION_PREFERENCES, notes: false });
    expect(store.current()).toBe(initial.values);
    vi.mocked(renameSync).mockImplementationOnce(() => { throw new Error('Disk full'); });
    expect(() => store.set(initial.scope, 'badge', false)).toThrow('Disk full');
    expect(readdirSync(path.dirname(file()))).toEqual(['factory-notifications.json']);
    expect(readFileSync(file(), 'utf8')).toBe('{"notes":false}');
    expect(store.current().badge).toBe(true);
    expect(() => store.set(initial.scope, '__proto__', false)).toThrow();
    expect(() => store.set(initial.scope, 'notes', 0)).toThrow();
  });

  it('reads valid switches independently and repairs invalid switches only on an explicit save', () => {
    mkdirSync(path.dirname(file()));
    const partial = '{"asks":"false","failures":false,"notes":true,"badge":1}';
    writeFileSync(file(), partial);
    const first = store.read();
    expect(first.values).toEqual({ asks: false, failures: false, notes: true, parts: true, badge: false });
    expect(newStore().current()).toEqual(first.values);
    expect(readFileSync(file(), 'utf8')).toBe(partial);
    store.set(first.scope, 'asks', true);
    expect(newStore().current()).toEqual({ ...first.values, asks: true });
  });

  it.each(['{', 'null', '[]', '42', '"unexpected"'])('keeps an unreadable preference document quiet and lets Settings repair it (%s)', raw => {
    mkdirSync(path.dirname(file()));
    writeFileSync(file(), raw);
    const quiet = { asks: false, failures: false, notes: false, parts: false, badge: false };
    expect(newStore().current()).toEqual(quiet);
    const first = store.read();
    expect(readFileSync(file(), 'utf8')).toBe(raw);
    store.set(first.scope, 'parts', true);
    expect(newStore().current()).toEqual({ ...quiet, parts: true });
  });

  it('allows the main window top frame to read and update only the displayed account', () => {
    const mainFrame = {};
    const window = { isDestroyed: () => false, webContents: { mainFrame } } as unknown as BrowserWindow;
    const changed = vi.fn();
    registerNotificationPreferencesIpc(() => window, store, changed);
    const read = handlers.get(IPC.FACTORY_NOTIFICATION_PREFERENCES_GET)!;
    const write = handlers.get(IPC.FACTORY_NOTIFICATION_PREFERENCE_SET)!;
    expect(read({ senderFrame: mainFrame })).toEqual(store.read());
    const scope = store.read().scope;
    for (const senderFrame of [null, {}]) {
      expect(() => read({ senderFrame })).toThrow('refused');
      expect(() => write({ senderFrame }, scope, 'asks', false)).toThrow('refused');
    }
    expect(changed).not.toHaveBeenCalled();
    expect(write({ senderFrame: mainFrame }, scope, 'failures', false)).toMatchObject({ scope, values: { failures: false } });
    expect(changed).toHaveBeenCalledOnce();
    account = 'second';
    expect(() => write({ senderFrame: mainFrame }, scope, 'parts', false)).toThrow();
    expect(changed).toHaveBeenCalledOnce();
  });
});
