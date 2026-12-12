import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';

import type { FactoryNotificationPreferences, FactoryNotificationPreferenceState } from '../../shared/factory-notification-bridge';
import { IPC } from '../../shared/ipc-channels';
import { fromMainWindowTopFrame } from './sender-frame';

const FILE_NAME = 'factory-notifications.json';
export const DEFAULT_NOTIFICATION_PREFERENCES: Readonly<FactoryNotificationPreferences> = Object.freeze({
  asks: true, failures: true, notes: true, parts: true, badge: true,
});

const QUIET_PREFERENCES: Readonly<FactoryNotificationPreferences> = Object.freeze({
  asks: false, failures: false, notes: false, parts: false, badge: false,
});

function preferenceKey(key: unknown): key is keyof FactoryNotificationPreferences {
  return typeof key === 'string' && Object.hasOwn(DEFAULT_NOTIFICATION_PREFERENCES, key);
}

function readValues(root: string): FactoryNotificationPreferences {
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(path.join(root, FILE_NAME), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    if (error instanceof SyntaxError) return { ...QUIET_PREFERENCES };
    throw new Error('Could not read notification preferences', { cause: error });
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return { ...QUIET_PREFERENCES };
  const values = { ...DEFAULT_NOTIFICATION_PREFERENCES };
  for (const [key, value] of Object.entries(saved)) {
    if (!preferenceKey(key)) continue;
    // An invalid switch stays quiet until the person explicitly enables it.
    // Missing switches retain their defaults for older preference files.
    values[key] = value === true;
  }
  return values;
}

/** Electron main is the single writer. A switch update reads and replaces the
 * five values synchronously, so concurrent IPC calls observe prior writes. */
export class NotificationPreferencesStore {
  private cached?: { root: string; state: FactoryNotificationPreferenceState };

  constructor(private readonly accountRoot: () => string | null) {}

  private root(): string {
    const root = this.accountRoot();
    if (root !== this.cached?.root) this.cached = undefined;
    if (!root) throw new Error('Notification preferences require an active account');
    return root;
  }

  read(): FactoryNotificationPreferenceState {
    const root = this.root();
    const values = readValues(root);
    const state = { scope: this.cached?.state.scope ?? randomUUID(), values };
    this.cached = { root, state };
    return state;
  }

  /** The notifier reads the current account's switches on every new event. */
  current(): Readonly<FactoryNotificationPreferences> {
    this.root();
    return this.cached?.state.values ?? this.read().values;
  }

  set(scope: unknown, key: unknown, enabled: unknown): FactoryNotificationPreferenceState {
    const root = this.root();
    // A window which displayed the previous account's settings cannot write
    // them into the new account, even when the IPC call arrives after a switch.
    if (!this.cached || typeof scope !== 'string' || scope !== this.cached.state.scope) {
      throw new Error('Notification preferences changed account');
    }
    if (!preferenceKey(key) || typeof enabled !== 'boolean') throw new Error('Invalid notification preference');
    const values = { ...readValues(root), [key]: enabled };
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const file = path.join(root, FILE_NAME);
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(values) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    const state = { scope, values };
    this.cached = { root, state };
    return state;
  }
}

export function registerNotificationPreferencesIpc(
  mainWindow: () => BrowserWindow | null,
  store: NotificationPreferencesStore,
  changed: (values: FactoryNotificationPreferences) => void,
): void {
  function requireWindow(event: IpcMainInvokeEvent): void {
    if (!fromMainWindowTopFrame(event, mainWindow())) throw new Error('refused');
  }
  ipcMain.handle(IPC.FACTORY_NOTIFICATION_PREFERENCES_GET, event => {
    requireWindow(event);
    return store.read();
  });
  ipcMain.handle(IPC.FACTORY_NOTIFICATION_PREFERENCE_SET, (event, scope: unknown, key: unknown, enabled: unknown) => {
    requireWindow(event);
    const state = store.set(scope, key, enabled);
    changed(state.values);
    return state;
  });
}
