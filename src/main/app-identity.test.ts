import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CHANNELS } from './channels';

// app-identity.ts runs its logic as a MODULE-LOAD side effect (it calls
// app.setName for non-prod kinds so the userData dir is picked before token-store
// reads it). channels.test.ts only checks the CHANNELS *data*; these tests pin
// that app-identity correctly CONSUMES it — specifically that prod is never
// re-named (its userData stays "anton", byte-for-byte as shipped) and every
// non-prod kind is renamed to its channel appName. A flipped guard would
// silently break channel isolation, so it gets a direct test.

const appMock = { setName: vi.fn(), getName: vi.fn(() => 'mock-name'), setPath: vi.fn(), commandLine: { hasSwitch: vi.fn(() => false) } };
vi.mock('electron', () => ({ app: appMock }));

const startCrashReporterMock = vi.fn();
vi.mock('./crash-reporter', () => ({ startCrashReporter: () => startCrashReporterMock() }));

const passStartGate = vi.fn(() => true);
vi.mock('./start-gate', () => ({ passStartGate: () => passStartGate() }));

const buildKindMock = vi.fn();
const devUserDataMock = vi.fn<(hasSwitch: boolean) => string | null>(() => null);
vi.mock('./cowork-home', () => ({ buildKind: () => buildKindMock(), devUserDataDir: (h: boolean) => devUserDataMock(h) }));

async function loadForKind(kind: string): Promise<void> {
  buildKindMock.mockReturnValue(kind);
  vi.resetModules(); // re-run app-identity's load-time side effect for this kind
  await import('./app-identity');
}

describe('app-identity — per-channel app name (userData isolation)', () => {
  beforeEach(() => {
    appMock.setName.mockClear();
    startCrashReporterMock.mockClear();
  });

  it('prod: NEVER calls app.setName (userData stays "anton", unchanged)', async () => {
    await loadForKind('prod');
    expect(appMock.setName).not.toHaveBeenCalled();
    expect(startCrashReporterMock).toHaveBeenCalledOnce();
  });

  // Order matters: see crash-reporter.ts.
  it.each(['dev', 'preview', 'stable'] as const)(
    'non-prod %s: sets the channel appName from CHANNELS, then starts the crash reporter',
    async (kind) => {
      await loadForKind(kind);
      expect(appMock.setName).toHaveBeenCalledExactlyOnceWith(CHANNELS[kind].appName);
      expect(startCrashReporterMock).toHaveBeenCalledOnce();
      expect(appMock.setName.mock.invocationCallOrder[0]).toBeLessThan(
        startCrashReporterMock.mock.invocationCallOrder[0],
      );
    },
  );
});

describe('app-identity — a dev home keeps its own Electron data', () => {
  it('checks the custom home before Electron uses it for its lock', async () => {
    devUserDataMock.mockReturnValueOnce('/tmp/override/electron');
    passStartGate.mockReturnValueOnce(false);
    appMock.setPath.mockClear();
    await loadForKind('dev');
    expect(passStartGate).toHaveBeenCalledOnce();
    expect(appMock.setPath).not.toHaveBeenCalled();
  });

  it('moves userData into COWORK_DEV_HOME when cowork-home says so, and leaves it otherwise', async () => {
    devUserDataMock.mockReturnValueOnce('/dev-home/electron');
    appMock.setPath.mockClear();
    await loadForKind('dev');
    expect(devUserDataMock).toHaveBeenLastCalledWith(false);
    expect(appMock.setPath).toHaveBeenCalledWith('userData', '/dev-home/electron');
    appMock.setPath.mockClear();
    await loadForKind('dev');
    expect(appMock.setPath).not.toHaveBeenCalled();
  });
});
