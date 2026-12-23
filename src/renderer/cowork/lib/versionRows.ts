// The per-component version readout, shared by the Updates settings panel and
// the diagnostics a user copies off a failed turn. One assembly on purpose:
// the two have to agree, and a second hand-rolled copy drifts the moment
// either side changes.

import type { VersionInfo } from '../../platform/host';
import type { FactoryVersionResult } from '../factory/factoryVersion';

type Versions = {
  versionInfo?: Partial<VersionInfo> | null;
  bakedVersion?: string | null;
  serverVersion?: string | null;
  antonVersion?: string | null;
  shellTooOld?: boolean;
  osCappedMacosMajor?: number | null;
  backendPlaceholder?: string;
  factoryVersion?: FactoryVersionResult | null;
  factoryPlaceholder?: string;
  factoryPendingPlaceholder?: string;
};

// Naming the ring makes an rc Server version self-explanatory in bug reports:
// staging-ring builds (preview/stable) follow the pre-release server stream.
export const BUILD_KIND_LABELS = {
  dev: 'dev (local source)',
  preview: 'preview (staging update ring)',
  stable: 'stable (staging update ring)',
  prod: 'prod',
};

const DASH = '—';

/**
 * Build the version table as ordered [label, value] pairs.
 *
 * Only show Build when the shell reports its kind. The Server and Agent
 * rows use the placeholder until the health check returns their versions.
 * The Factory row shows the sidecar's /factory/version answer: the digest of its API
 * markers, or the integer of a sidecar that predates them. `missing` shows an em dash,
 * since a cowork-server without Factory routes answers with a 404 and the dash is how a
 * reader tells that such a server ran; `failed` shows factoryPlaceholder, and null,
 * before the read answers, shows factoryPendingPlaceholder. Both default to
 * backendPlaceholder.
 */
export function versionRows({
  versionInfo, bakedVersion, serverVersion, antonVersion, factoryVersion = null,
  shellTooOld = false, osCappedMacosMajor = null, backendPlaceholder = DASH,
  factoryPlaceholder = backendPlaceholder, factoryPendingPlaceholder = backendPlaceholder,
}: Versions): [string, string][] {
  const info = versionInfo || {};
  const baked = bakedVersion || '';
  // App shell = installed Electron shell (changes only when the shell
  // relaunches into a new build — auto-update or reinstall).
  const shellVer = info.app || baked;
  // The running renderer's own baked version is authoritative for the UI
  // version — it's compiled into whichever bundle actually loaded (OTA or
  // bundled). Main-process cache metadata (`info.ui`) can lag the loaded
  // renderer (OTA off, missing cache, post-rollback), so it only informs the
  // source label, never the version.
  const uiVer = baked || info.ui || '';
  const uiSource = info.source === 'ota' ? 'OTA'
    : info.source === 'web' ? 'web' : 'bundled';
  const buildLabel = info.buildKind && BUILD_KIND_LABELS[info.buildKind];
  const factory = factoryVersion?.kind === 'version' ? factoryVersion.version
    : factoryVersion?.kind === 'missing' ? DASH
    : factoryVersion?.kind === 'failed' ? factoryPlaceholder
    : factoryPendingPlaceholder;

  return [
    ['App shell', shellTooOld
      ? `${shellVer} (too old)`
      : osCappedMacosMajor ? `${shellVer} (no updates on macOS ${osCappedMacosMajor})` : (shellVer || DASH)],
    ...(buildLabel ? [['Build', buildLabel] satisfies [string, string]] : []),
    ['UI', uiVer ? `${uiVer} (${uiSource})` : DASH],
    ['Server', serverVersion || backendPlaceholder],
    ['Agent', antonVersion || backendPlaceholder],
    ['Factory', factory],
  ];
}
