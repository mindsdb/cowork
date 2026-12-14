import { vi } from 'vitest';

type HostModule = { host: Record<string, unknown> } & Record<string, unknown>;

// The platform/host module as a signed-out web shell that mounts the whole
// app sees it: the real module, with every call the app makes on boot
// stubbed. vi.mock is hoisted, but its factory runs only when the host module
// is first imported, so import this helper ahead of anything that loads host:
//   import { mockAppHost } from '../../../tests/helpers/mockHost';
//   vi.mock('../platform/host', (importOriginal) => mockAppHost(importOriginal, { host: { isWeb: true } }));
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
