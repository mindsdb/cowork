import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { calVerToUpdaterSemVer } from '../src/shared/version.ts';

export function windowsInstallerName({ buildKind, displayVersion, expectedVersion, sourceSha, updaterVersion }) {
  if (!['preview', 'stable', 'prod'].includes(buildKind)) throw new Error('Unknown Windows build kind.');
  if (typeof sourceSha !== 'string' || sourceSha.length !== 40 || /[^0-9a-f]/.test(sourceSha)) {
    throw new Error('Expected a full lowercase source commit SHA.');
  }
  // The version helper also accepts tag prefixes and trims its input. CI writes the
  // unprefixed display version into the app and uses it verbatim in the filename.
  if (typeof displayVersion !== 'string' || !/^\d/.test(displayVersion) || displayVersion !== displayVersion.trim()) {
    throw new Error('Invalid Windows display version.');
  }
  const derivedVersion = calVerToUpdaterSemVer(displayVersion);
  if (!derivedVersion || updaterVersion !== derivedVersion) {
    throw new Error('Windows display and updater versions do not match.');
  }
  if (expectedVersion && (expectedVersion !== expectedVersion.trim() || !calVerToUpdaterSemVer(expectedVersion))) {
    throw new Error('Invalid expected Windows release version.');
  }
  if (buildKind === 'prod' && expectedVersion && expectedVersion.replace(/^v/, '') !== displayVersion) {
    throw new Error('Windows display version differs from the release tag.');
  }

  const gitDescribe = /-\d+-g([0-9a-f]+)$/i.exec(displayVersion);
  if (gitDescribe && !sourceSha.startsWith(gitDescribe[1].toLowerCase())) {
    throw new Error('Windows display version identifies a different commit.');
  }
  if (buildKind === 'prod') return `mindshub-cowork-${displayVersion}.exe`;
  const tagVersion = gitDescribe ? displayVersion.slice(0, gitDescribe.index) : displayVersion;
  return `mindshub-cowork-${tagVersion}-${buildKind}-${sourceSha.slice(0, 7)}.exe`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = windowsInstallerName({
    buildKind: process.env.COWORK_BUILD_KIND,
    displayVersion: process.env.DISPLAY_VERSION,
    expectedVersion: process.env.EXPECTED_VERSION,
    sourceSha: process.env.SOURCE_SHA,
    updaterVersion: process.env.UPDATER_VERSION,
  });
  appendFileSync(process.env.GITHUB_OUTPUT, `artifact_name=${name}\n`);
}
