// The per-component version readout, shared by the Updates settings panel and
// the diagnostics a user copies off a failed turn. One assembly on purpose:
// the two have to agree, and a second hand-rolled copy drifts the moment
// either side changes.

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
 * @param {object} args
 * @param {{app?: string, ui?: string|null, source?: string, buildKind?: string|null}} args.versionInfo
 *   The main-process snapshot from getVersionInfo().
 * @param {string} args.bakedVersion  The renderer's own compiled-in version.
 * @param {string} args.serverVersion From /health.
 * @param {string} args.antonVersion  From /health.
 * @param {boolean} [args.shellTooOld] The shell is outside the supported
 *   window; its row says so.
 * @param {number|null} [args.osCappedMacosMajor] The macOS major the shell is
 *   stuck on because the newest app needs a later macOS; its row says so.
 * @param {import('../factory/factoryVersion').FactoryVersionResult|null} [args.factoryVersion]
 *   What fetchFactoryVersion() read off the sidecar's /factory/version
 *   route, or null before it answers. A version shows as itself: the digest
 *   of the sidecar's API markers, or the integer of a sidecar that predates
 *   them. `missing`
 *   shows an em dash: a cowork-server without Factory routes answers the
 *   route with a 404, and the row never hides, because that dash is how a
 *   reader tells that such a server ran. `failed` shows factoryPlaceholder,
 *   and null shows factoryPendingPlaceholder.
 * @param {string} [args.backendPlaceholder] What the Server, Agent and Factory
 *   rows show while no version has answered. Defaults to an em dash.
 * @param {string} [args.factoryPlaceholder] What the Factory row shows for a
 *   failed read. Defaults to backendPlaceholder.
 * @param {string} [args.factoryPendingPlaceholder] What the Factory row shows
 *   before its read answers, which can be after /health has. Defaults to
 *   backendPlaceholder.
 * @returns {[string, string][]} Rows in display order. `Build` appears only
 *   when the build kind is known; every other row falls back to a placeholder
 *   so the shape stays fixed.
 */
export function versionRows({
  versionInfo, bakedVersion, serverVersion, antonVersion, factoryVersion = null,
  shellTooOld = false, osCappedMacosMajor = null, backendPlaceholder = DASH,
  factoryPlaceholder = backendPlaceholder, factoryPendingPlaceholder = backendPlaceholder,
}) {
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
  const buildLabel = BUILD_KIND_LABELS[info.buildKind];
  const factory = factoryVersion?.kind === 'version' ? factoryVersion.version
    : factoryVersion?.kind === 'missing' ? DASH
    : factoryVersion?.kind === 'failed' ? factoryPlaceholder
    : factoryPendingPlaceholder;

  return [
    ['App shell', shellTooOld
      ? `${shellVer} (too old)`
      : osCappedMacosMajor ? `${shellVer} (no updates on macOS ${osCappedMacosMajor})` : (shellVer || DASH)],
    ...(buildLabel ? [['Build', buildLabel]] : []),
    ['UI', uiVer ? `${uiVer} (${uiSource})` : DASH],
    ['Server', serverVersion || backendPlaceholder],
    ['Agent', antonVersion || backendPlaceholder],
    ['Factory', factory],
  ];
}
