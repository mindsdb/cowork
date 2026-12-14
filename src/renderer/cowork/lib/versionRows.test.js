import { describe, it, expect } from 'vitest';
import { versionRows, BUILD_KIND_LABELS } from './versionRows';

const info = (over = {}) => ({ app: '1.2.3', ui: null, source: 'bundled', buildKind: null, ...over });
const DIGEST = '0123456789ab';
const FACTORY = { kind: 'version', version: DIGEST, markers: ['api-markers', 'factory-api-110'], branch: null, commit: null };

describe('versionRows', () => {
  it('reports the components in the settings panel order', () => {
    expect(versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion: FACTORY,
    })).toEqual([
      ['App shell', '1.2.3'],
      ['UI', '1.2.3 (bundled)'],
      ['Server', '4.5.6'],
      ['Agent', '7.8.9'],
      ['Factory', DIGEST],
    ]);
  });

  it('shows the integer version of a sidecar that predates API markers', () => {
    const rows = versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion: { ...FACTORY, version: '91', markers: null },
    });
    expect(rows.at(-1)).toEqual(['Factory', '91']);
  });

  it('keeps the Factory row right after Agent when the Build row is present', () => {
    const rows = versionRows({
      versionInfo: info({ buildKind: 'dev' }),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion: FACTORY,
    });
    expect(rows.map(([k]) => k)).toEqual(['App shell', 'Build', 'UI', 'Server', 'Agent', 'Factory']);
  });

  it('shows a dash in the Factory row, whatever the placeholders, when the server has no factory route', () => {
    /* A cowork-server without Factory routes answers the route with a 404;
       the dash is how a reader tells that such a server ran, so the row never
       hides. */
    const rows = versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion: { kind: 'missing' },
      backendPlaceholder: 'Loading…',
      factoryPlaceholder: 'Unavailable',
    });
    expect(rows.slice(-3)).toEqual([['Server', '4.5.6'], ['Agent', '7.8.9'], ['Factory', '—']]);
  });

  it('shows factoryPlaceholder for a failed read and backendPlaceholder before an answer', () => {
    const factoryRow = (factoryVersion) => versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion,
      backendPlaceholder: 'Loading…',
      factoryPlaceholder: 'Unavailable',
    }).at(-1);
    expect(factoryRow({ kind: 'failed' })).toEqual(['Factory', 'Unavailable']);
    expect(factoryRow(null)).toEqual(['Factory', 'Loading…']);
    expect(factoryRow(undefined)).toEqual(['Factory', 'Loading…']);
  });

  it('shows factoryPendingPlaceholder before an answer, while the Server row already has its version', () => {
    expect(versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion: null,
      backendPlaceholder: '—',
      factoryPendingPlaceholder: 'Loading…',
    }).at(-1)).toEqual(['Factory', 'Loading…']);
  });

  it('shows backendPlaceholder for a failed read when no factoryPlaceholder is given', () => {
    expect(versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion: { kind: 'failed' },
      backendPlaceholder: 'Unavailable',
    }).at(-1)).toEqual(['Factory', 'Unavailable']);
    expect(versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      factoryVersion: { kind: 'failed' },
    }).at(-1)).toEqual(['Factory', '—']);
  });

  it('carries the Build row only when the build kind is known', () => {
    const rows = versionRows({
      versionInfo: info({ buildKind: 'preview' }),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
    });
    expect(rows[1]).toEqual(['Build', BUILD_KIND_LABELS.preview]);
    expect(versionRows({
      versionInfo: info(),
      bakedVersion: '1.2.3',
      serverVersion: '',
      antonVersion: '',
    }).map(([k]) => k)).not.toContain('Build');
  });

  it('prefers the running renderer bundle over main-process cache metadata', () => {
    // The baked version is compiled into whichever bundle actually loaded;
    // versionInfo.ui can lag it after a rollback or with OTA off.
    const [, ui] = versionRows({
      versionInfo: info({ ui: '0.9.0', source: 'ota' }),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
    });
    expect(ui).toEqual(['UI', '1.2.3 (OTA)']);
  });

  it('falls back to an em dash per row rather than dropping the row', () => {
    expect(versionRows({
      versionInfo: { app: '', ui: null, source: 'web', buildKind: null },
      bakedVersion: '',
      serverVersion: '',
      antonVersion: '',
    })).toEqual([
      ['App shell', '—'],
      ['UI', '—'],
      ['Server', '—'],
      ['Agent', '—'],
      ['Factory', '—'],
    ]);
  });

  it('marks a shell outside the supported window', () => {
    const [shell] = versionRows({
      versionInfo: info({ app: '0.1.0' }),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      shellTooOld: true,
    });
    expect(shell).toEqual(['App shell', '0.1.0 (too old)']);
  });

  it('marks a shell that macOS keeps from updating', () => {
    const [shell] = versionRows({
      versionInfo: info({ app: '0.1.0' }),
      bakedVersion: '1.2.3',
      serverVersion: '4.5.6',
      antonVersion: '7.8.9',
      osCappedMacosMajor: 12,
    });
    expect(shell).toEqual(['App shell', '0.1.0 (no updates on macOS 12)']);
  });

  it('shows the given placeholder for backend versions that have not answered', () => {
    const rows = versionRows({
      versionInfo: info({}),
      bakedVersion: '1.2.3',
      serverVersion: '',
      antonVersion: '',
      backendPlaceholder: 'Unavailable',
    });
    expect(rows.slice(-3)).toEqual([['Server', 'Unavailable'], ['Agent', 'Unavailable'], ['Factory', 'Unavailable']]);
  });
});
