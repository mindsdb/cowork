import { describe, it, expect } from 'vitest';
import { deriveBootStatus, launchDownloadPercent, type BootPhase } from './boot-status';
import { EMPTY_UPDATE_INPUT, coordinateUpdates, legacyOtaInput, type OtaStatus, type ShellSnapshot, type UpdateCoordinatorInput } from './update-coordinator';

const shell = (phase: ShellSnapshot['phase']): ShellSnapshot => ({ phase, mode: 'auto', channel: 'prod', currentVersion: '1' });
// `ota` is a legacy-channel status, split into the offer and apply inputs.
const from = ({ ota, ...input }: Partial<UpdateCoordinatorInput> & { ota?: OtaStatus | null }, phase: BootPhase | null = null) =>
  deriveBootStatus(coordinateUpdates({ ...EMPTY_UPDATE_INPUT, ...(ota !== undefined ? legacyOtaInput(ota) : {}), ...input }), phase);

describe('deriveBootStatus', () => {
  it('returns null when no boot-time OTA is in flight', () => {
    expect(deriveBootStatus(null)).toBeNull();
    expect(deriveBootStatus(undefined)).toBeNull();
    expect(from({})).toBeNull();
    expect(from({ ota: { phase: 'idle' } })).toBeNull();
    // `available`/`error`/`shell-available` are banner concerns, not boot ones.
    expect(from({ ota: { phase: 'available' } })).toBeNull();
    expect(from({ ota: { phase: 'error' } })).toBeNull();
    expect(from({ shellManual: { version: 'v' } })).toBeNull();
  });

  it('downloading → "Downloading the latest update…"', () => {
    expect(from({ ota: { phase: 'downloading' } })).toBe('Downloading the latest update…');
  });

  it('reloading → "Finishing up…", never a completion claim', () => {
    const out = from({ ota: { phase: 'reloading' } });
    expect(out).toBe('Finishing up…');
    expect(out).not.toBe('Almost ready…');
  });

  it('ignores a shell update the gate does not apply', () => {
    for (const phase of ['available', 'downloading', 'ready-to-install', 'failed'] as const) {
      expect(from({ ota: { phase: 'reloading' }, shell: shell(phase) })).toBe('Finishing up…');
      expect(from({ shell: shell(phase) })).toBeNull();
    }
  });

  it('names a shell download only while the launch waits on it, once bytes move', () => {
    const moving = { ...shell('downloading'), progress: { percent: 42 } };
    const held = coordinateUpdates({ ...EMPTY_UPDATE_INPUT, shell: moving, launchHold: true });
    expect(deriveBootStatus(held, 'workspace')).toBe('Downloading an update. Cowork will reopen when it’s ready.');
    expect(launchDownloadPercent(held)).toBe(42);
    expect(from({ shell: moving }, 'workspace')).toBe('Loading your workspace…');
    expect(from({ shell: shell('downloading'), launchHold: true }, 'workspace')).toBe('Loading your workspace…');
    expect(from({ shell: moving, launchHold: true, ota: { phase: 'reloading' } })).toBe('Finishing up…');
  });

  it('installing → says the app will reopen, over any OTA line', () => {
    const installing = 'Installing the update — Cowork will reopen…';
    expect(from({ shell: shell('installing') })).toBe(installing);
    expect(from({ ota: { phase: 'downloading' }, shell: shell('installing') })).toBe(installing);
  });

  it('names the boot step when no update is applying', () => {
    expect(deriveBootStatus(null, 'signingIn')).toBe('Signing in…');
    expect(deriveBootStatus(null, 'starting')).toBe('Starting the engine…');
    expect(from({ ota: { phase: 'idle' } }, 'workspace')).toBe('Loading your workspace…');
  });

  it('lets an applying update outrank the boot step', () => {
    expect(from({ ota: { phase: 'downloading' } }, 'workspace')).toBe('Downloading the latest update…');
    expect(from({ shell: shell('installing') }, 'starting')).toBe('Installing the update — Cowork will reopen…');
  });
});
