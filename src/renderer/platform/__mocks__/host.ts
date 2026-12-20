// platform/host as the App tests see it (`vi.mock('../platform/host')`): the
// real web module, with the calls the app makes on boot stubbed. It spreads the
// real host rather than listing methods, so a new host call in a mount effect
// does not break every test that renders App; the real methods are safe to
// keep because isElectron is false here and each returns its web default.
// `host` is a plain object, so a test changes what it needs after its imports:
//   host.isWeb = false;
//   host.customMcpDisconnect = spies.customMcpDisconnect;
import { vi } from 'vitest';
import type * as Real from '../host';

const real = await vi.importActual<typeof Real>('../host');

export * from '../host';

export const isElectron = false;
export const getAccessToken = vi.fn(async () => null);
export const getVersionInfo = vi.fn(async () => ({ app: '', ui: null, source: 'web' }));

export const host = {
  ...real.host,
  isElectron: false,
  isMac: () => false,
  getApiOrigin: () => 'http://localhost:1',
  getAccessToken: vi.fn(async () => null),
  getKeychainPref: vi.fn(async () => false),
  openPath: vi.fn(),
  openExternal: vi.fn(),
  onUpdateStatus: () => () => {},
  onOAuthRefreshError: () => () => {},
  onMindsHubAuthChanged: () => () => {},
  serverDiagnostics: vi.fn(async () => ({})),
  getShellUpdate: vi.fn(async () => null),
  removeCodingTask: vi.fn(async () => ({})),
};
