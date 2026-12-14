import { vi } from 'vitest';

type HostModule = { host: Record<string, unknown> } & Record<string, unknown>;

// The platform/host module as a signed-out web shell that mounts the whole
// app sees it: the real module, with every call the app makes on boot
// stubbed. Load it inside the vi.mock factory, which runs before imports:
//   vi.mock('../platform/host', async (importOriginal) =>
//     (await import('../../../tests/helpers/mockHost')).mockAppHost(importOriginal, { host: { isWeb: true } }));
// `host` entries change or add host methods, getters included; other entries
// change module exports.
export async function mockAppHost(
  importOriginal: () => Promise<unknown>,
  { host = {}, ...exports }: { host?: Record<string, unknown> } & Record<string, unknown> = {},
): Promise<HostModule> {
  const actual = (await importOriginal()) as HostModule;
  return {
    ...actual,
    // Descriptors, not a spread, so a test's getter stays live.
    host: Object.defineProperties({
      ...actual.host,
      isElectron: false,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
      removeCodingTask: vi.fn(async () => ({})),
    }, Object.getOwnPropertyDescriptors(host)),
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
    ...exports,
  };
}
