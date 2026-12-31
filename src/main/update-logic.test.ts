import { describe, it, expect } from 'vitest';
import {
  compareVersions,
  installerStepPlan,
  meetsMinVersion,
  selectLatestPypiVersion,
  parseInstalledVersion,
  isFullCommitSha,
  parseLsRemote,
  parseVcsInfo,
  decideGitUpdate,
  decidePypiUpdate,
  decideStreamRepair,
  isPrereleaseVersion,
  parseUiManifest,
  looksLikeBrokenInstall,
  decideUpdateApply,
  otaUiEnabled,
  otaCacheIsFresh,
  uiUpdateIsNewer,
  uiServerCompatSkipReason,
  decideStartWait,
  startFailureMessage,
  serverStartRefusal,
  shellUpdateIsNewer,
  shellDownloadUrl,
  shellAutoUpdateIsActive,
  shellManualNoticeIsFallback,
  shellUpdaterNeverStarted,
  summarizeUpdateCheck,
  decideBootShellInstall,
  decideMigrationRestore,
  decideMigrationCleanup,
  restoreRewritesCredentialClear,
  type FileIdentity,
  type MigrationBackupFile,
  type MigrationRestoreIntent,
  type MigrationRestoreMoment,
} from './update-logic';

describe('compareVersions', () => {
  it('orders plain X.Y.Z versions', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.2.4', '1.2.3')).toBeGreaterThan(0);
    expect(compareVersions('1.2.3', '1.10.0')).toBeLessThan(0); // numeric, not lexicographic
  });

  it('treats missing segments as zero (1.2 == 1.2.0, 1.2.1 > 1.2)', () => {
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('1.2.1', '1.2')).toBeGreaterThan(0);
  });
});

describe('meetsMinVersion', () => {
  it('gates on the floor, inclusive', () => {
    expect(meetsMinVersion('0.1.10', '0.1.10')).toBe(true);
    expect(meetsMinVersion('0.2.0', '0.1.10')).toBe(true);
    expect(meetsMinVersion('0.1.9', '0.1.10')).toBe(false);
  });
});

describe('parseInstalledVersion', () => {
  it('parses plain `uv tool list` output', () => {
    const stdout = 'cowork-server v0.1.12\n- cowork-server\nother-tool v2.0.0\n';
    expect(parseInstalledVersion(stdout)).toBe('0.1.12');
  });

  it('strips ANSI escapes (FORCE_COLOR regression: version read as null in dev)', () => {
    const stdout = '\x1b[1mcowork-server v0.1.6\x1b[0m\n- cowork-server\n';
    expect(parseInstalledVersion(stdout)).toBe('0.1.6');
  });

  it('does not match the package as a dependency line or substring', () => {
    expect(parseInstalledVersion('- cowork-server\n')).toBeNull();
    expect(parseInstalledVersion('not-cowork-server v1.0.0\n')).toBeNull();
    expect(parseInstalledVersion('')).toBeNull();
  });

  it('accepts a version without the v prefix', () => {
    expect(parseInstalledVersion('cowork-server 0.1.12\n')).toBe('0.1.12');
  });

  it('keeps the rc suffix intact (staging pre-release stream)', () => {
    // Truncating to the phantom base release froze rc→rc updates and made
    // rollback pin a version that does not exist on PyPI.
    expect(parseInstalledVersion('cowork-server v0.26.7.23.2rc1\n')).toBe('0.26.7.23.2rc1');
  });

  it('drops dev/local tails but keeps the release (and any rc) prefix', () => {
    expect(parseInstalledVersion('cowork-server v0.26.7.6.4.dev40+g82a1da968\n')).toBe('0.26.7.6.4');
    expect(parseInstalledVersion('cowork-server v0.26.7.23.2rc2.dev3+gabc1234\n')).toBe('0.26.7.23.2rc2');
  });
});

describe('isFullCommitSha', () => {
  it('accepts exactly 40 hex chars, case-insensitive', () => {
    expect(isFullCommitSha('a'.repeat(40))).toBe(true);
    expect(isFullCommitSha('ABCDEF0123456789abcdef0123456789abcdef01')).toBe(true);
    expect(isFullCommitSha('a'.repeat(39))).toBe(false); // short sha ≠ commit
    expect(isFullCommitSha('main')).toBe(false);
    expect(isFullCommitSha('g'.repeat(40))).toBe(false); // non-hex
  });
});

describe('parseLsRemote', () => {
  const sha1 = '1111111111111111111111111111111111111111';
  const sha2 = '2222222222222222222222222222222222222222';

  it('prefers the heads/ match over a non-matching earlier line', () => {
    // Classic ls-remote shape: HEAD first, then the branch ref. The heads/
    // line must win over the positional first line. (Matching is substring —
    // fine in practice because `git ls-remote repo <ref>` already filters to
    // exact ref-component matches, so `main-archive` can't appear here.)
    const stdout = `${sha1}\tHEAD\n${sha2}\trefs/heads/main\n`;
    expect(parseLsRemote(stdout, 'main')).toBe(sha2);
  });

  it('matches tags/ for tag refs', () => {
    const stdout = `${sha1}\trefs/tags/v1.2.3\n`;
    expect(parseLsRemote(stdout, 'v1.2.3')).toBe(sha1);
  });

  it('falls back to the first line when no exact match', () => {
    const stdout = `${sha1.toUpperCase()}\tHEAD\n`;
    expect(parseLsRemote(stdout, 'main')).toBe(sha1); // also lowercased
  });

  it('returns null on empty output (unknown ref)', () => {
    expect(parseLsRemote('', 'nonexistent-branch')).toBeNull();
    expect(parseLsRemote('\n\n', 'x')).toBeNull();
  });
});

describe('parseVcsInfo (direct_url.json → git-vs-PyPI channel switch)', () => {
  it('parses a git install', () => {
    const json = JSON.stringify({
      url: 'https://github.com/mindsdb/cowork-server.git',
      vcs_info: { vcs: 'git', commit_id: 'abc123', requested_revision: 'main' },
    });
    expect(parseVcsInfo(json)).toEqual({ commit: 'abc123', requestedRevision: 'main' });
  });

  it('defaults requestedRevision to empty when absent', () => {
    const json = JSON.stringify({ vcs_info: { commit_id: 'abc123' } });
    expect(parseVcsInfo(json)).toEqual({ commit: 'abc123', requestedRevision: '' });
  });

  it('returns null for a PyPI install (no vcs_info) — this switches the updater to the PyPI path', () => {
    expect(parseVcsInfo(JSON.stringify({ url: 'https://files.pythonhosted.org/...' }))).toBeNull();
  });

  it('returns null for missing commit_id, malformed JSON, and non-object JSON', () => {
    expect(parseVcsInfo(JSON.stringify({ vcs_info: { vcs: 'git' } }))).toBeNull();
    expect(parseVcsInfo('{not json')).toBeNull();
    expect(parseVcsInfo('null')).toBeNull();
    expect(parseVcsInfo('"str"')).toBeNull();
  });
});

describe('decideGitUpdate', () => {
  const commit = (c: string) => ({ commit: c, requestedRevision: 'main' });
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);

  it('no update when both remotes match the installed commits', () => {
    const d = decideGitUpdate({
      coworkRemote: A,
      antonRemote: B,
      coworkVcs: commit(A),
      antonVcs: commit(B),
    });
    expect(d).toEqual({ coworkChanged: false, antonChanged: false, needsUpdate: false });
  });

  it('updates when cowork-server moved', () => {
    const d = decideGitUpdate({
      coworkRemote: B,
      antonRemote: B,
      coworkVcs: commit(A),
      antonVcs: commit(B),
    });
    expect(d.coworkChanged).toBe(true);
    expect(d.needsUpdate).toBe(true);
  });

  it('updates when only anton moved (dependency updates alone must trigger)', () => {
    const d = decideGitUpdate({
      coworkRemote: A,
      antonRemote: A,
      coworkVcs: commit(A),
      antonVcs: commit(B),
    });
    expect(d).toEqual({ coworkChanged: false, antonChanged: true, needsUpdate: true });
  });

  it('compares commits case-insensitively (installed commit may be uppercase)', () => {
    const d = decideGitUpdate({
      coworkRemote: A,
      antonRemote: null,
      coworkVcs: commit(A.toUpperCase()),
      antonVcs: null,
    });
    expect(d.needsUpdate).toBe(false);
  });

  it('fails safe to "no update" when offline (null remotes)', () => {
    const d = decideGitUpdate({
      coworkRemote: null,
      antonRemote: null,
      coworkVcs: commit(A),
      antonVcs: commit(B),
    });
    expect(d.needsUpdate).toBe(false);
  });

  it('ignores anton when it has no VCS record (never a surprise reinstall)', () => {
    const d = decideGitUpdate({
      coworkRemote: A,
      antonRemote: B,
      coworkVcs: commit(A),
      antonVcs: null,
    });
    expect(d.antonChanged).toBe(false);
    expect(d.needsUpdate).toBe(false);
  });
});

describe('decidePypiUpdate', () => {
  it('updates only on a strictly newer version', () => {
    expect(decidePypiUpdate('0.1.10', '0.1.11')).toEqual({
      action: 'update',
      from: '0.1.10',
      to: '0.1.11',
    });
    expect(decidePypiUpdate('0.1.10', '0.1.10')).toEqual({ action: 'up-to-date' });
    // A yanked/rolled-back PyPI latest must never "downgrade-update".
    expect(decidePypiUpdate('0.1.11', '0.1.10')).toEqual({ action: 'up-to-date' });
  });

  it('skips with a reported reason when the installed version is unknown', () => {
    expect(decidePypiUpdate(null, '0.1.11')).toEqual({
      action: 'skip',
      reason: 'unknown-installed-version',
    });
  });

  it('skips silently when PyPI is unreachable (offline is normal)', () => {
    expect(decidePypiUpdate('0.1.10', null)).toEqual({
      action: 'skip',
      reason: 'no-latest-version',
    });
  });
});

describe('isPrereleaseVersion', () => {
  it('detects an rc suffix and nothing else', () => {
    expect(isPrereleaseVersion('0.1.10.1rc2')).toBe(true);
    expect(isPrereleaseVersion('0.1.10.1')).toBe(false);
    // Dev/local tails are not the rc stream and must not trigger repairs.
    expect(isPrereleaseVersion('0.1.10.dev4')).toBe(false);
  });
});

describe('decideStreamRepair', () => {
  it('repairs a prod build holding a pre-release back to the latest stable', () => {
    // The stable target sorts BELOW the rc — the whole point is that this
    // deliberate downgrade is allowed where the update path never goes back.
    expect(decideStreamRepair({ buildKind: 'prod', currentVersion: '0.1.12.1rc7', latestVersion: '0.1.10.1' })).toEqual({
      action: 'repair',
      from: '0.1.12.1rc7',
      to: '0.1.10.1',
    });
  });

  it('leaves non-prod builds alone even when they hold a pre-release', () => {
    for (const kind of ['stable', 'preview', 'dev', null, undefined]) {
      expect(decideStreamRepair({ buildKind: kind, currentVersion: '0.1.12.1rc7', latestVersion: '0.1.10.1' })).toEqual({
        action: 'skip',
        reason: 'not-prod',
      });
    }
  });

  it('never touches a prod install already on a stable version', () => {
    expect(decideStreamRepair({ buildKind: 'prod', currentVersion: '0.1.10.1', latestVersion: '0.1.11.1' })).toEqual({
      action: 'skip',
      reason: 'on-stream',
    });
  });

  it('skips when the installed version is unknown', () => {
    expect(decideStreamRepair({ buildKind: 'prod', currentVersion: null, latestVersion: '0.1.10.1' })).toEqual({
      action: 'skip',
      reason: 'unknown-installed-version',
    });
  });

  it('skips when PyPI is unreachable rather than reinstalling blind', () => {
    expect(decideStreamRepair({ buildKind: 'prod', currentVersion: '0.1.12.1rc7', latestVersion: null })).toEqual({
      action: 'skip',
      reason: 'no-latest-version',
    });
  });

  it('never repairs onto another pre-release', () => {
    expect(decideStreamRepair({ buildKind: 'prod', currentVersion: '0.1.12.1rc7', latestVersion: '0.1.13.1rc1' })).toEqual({
      action: 'skip',
      reason: 'latest-not-stable',
    });
  });
});

describe('parseUiManifest', () => {
  const SHA = 'ab'.repeat(32); // 64 hex chars
  const valid = { version: '1.2.3', url: 'https://x/ui.tar.gz', sha256: SHA };

  it('accepts a complete manifest (sha case-insensitive) and strips extra fields', () => {
    expect(parseUiManifest(JSON.stringify(valid))).toEqual(valid);
    expect(parseUiManifest(JSON.stringify({ ...valid, sha256: SHA.toUpperCase() }))).toEqual({
      ...valid,
      sha256: SHA.toUpperCase(),
    });
    expect(parseUiManifest(JSON.stringify({ ...valid, extra: 'field' }))).toEqual(valid);
  });

  it('rejects manifests missing any required field, and malformed JSON', () => {
    expect(parseUiManifest(JSON.stringify({ version: '1', url: 'u' }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ version: '1', sha256: SHA }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ url: 'u', sha256: SHA }))).toBeNull();
    expect(parseUiManifest('{oops')).toBeNull();
    expect(parseUiManifest('null')).toBeNull();
  });

  it('rejects non-string field types (this output drives the OTA download)', () => {
    expect(parseUiManifest(JSON.stringify({ ...valid, version: 123 }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, url: ['https://x'] }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, sha256: { hex: SHA } }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, version: '' }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, url: '' }))).toBeNull();
  });

  it('rejects a sha256 that is not exactly 64 hex chars', () => {
    expect(parseUiManifest(JSON.stringify({ ...valid, sha256: 'abc' }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, sha256: SHA + 'ab' }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, sha256: 'zz'.repeat(32) }))).toBeNull();
  });

  it('picks up an optional min server version (snake_case or camelCase)', () => {
    expect(parseUiManifest(JSON.stringify({ ...valid, min_server_version: '2.26.7.6.1' }))).toEqual({
      ...valid,
      minServerVersion: '2.26.7.6.1',
    });
    expect(parseUiManifest(JSON.stringify({ ...valid, minServerVersion: '2.26.7.6.1' }))).toEqual({
      ...valid,
      minServerVersion: '2.26.7.6.1',
    });
    // Field absent entirely → unconstrained (the publisher's opt-out).
    expect(parseUiManifest(JSON.stringify(valid))).toEqual(valid);
  });

  it('rejects a manifest whose min server version is present but malformed', () => {
    // A declared-but-invalid floor is an error, not an opt-out — don't silently
    // ship it as unconstrained.
    expect(parseUiManifest(JSON.stringify({ ...valid, min_server_version: 123 }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, min_server_version: '' }))).toBeNull();
    expect(parseUiManifest(JSON.stringify({ ...valid, minServerVersion: {} }))).toBeNull();
  });

  it('keeps the signed fields as raw strings for the verifier', () => {
    expect(parseUiManifest(JSON.stringify({ ...valid, signed: 'c2lnbmVk', signature: 'c2ln' }))).toEqual({
      ...valid,
      signed: 'c2lnbmVk',
      signature: 'c2ln',
    });
  });

  it('drops a signed field that is not a non-empty string, without rejecting the manifest', () => {
    // An older shell still reads the unsigned fields; the verifier then refuses the missing pair.
    expect(parseUiManifest(JSON.stringify({ ...valid, signed: 7, signature: '' }))).toEqual(valid);
    expect(parseUiManifest(JSON.stringify({ ...valid, signed: 'c2lnbmVk' }))).toEqual({ ...valid, signed: 'c2lnbmVk' });
  });
});

describe('looksLikeBrokenInstall', () => {
  it('does not take a failed credential clear for a broken install', () => {
    // A reinstall cannot fix it, and one racing a retry can corrupt a healthy venv.
    const log = [
      '[ERROR] cowork.services.pending_credential_clear: pending credential clear failed for store /home/u/.cowork (OperationalError)',
      'ERROR:    Traceback (most recent call last):',
      'cowork.services.pending_credential_clear.PendingCredentialClearFailed: pending credential clear failed for store /home/u/.cowork',
      'ERROR:    Application startup failed. Exiting.',
    ].join('\n');
    expect(looksLikeBrokenInstall(log)).toBe(false);
  });

  it('matches the import-failure markers a broken/partial venv produces', () => {
    // The two real incidents this gate is built around.
    expect(
      looksLikeBrokenInstall("ImportError: cannot import name 'Doc' from 'annotated_doc' (unknown location)"),
    ).toBe(true);
    expect(looksLikeBrokenInstall("ModuleNotFoundError: No module named 'sqlalchemy.util.typing'")).toBe(true);
    expect(looksLikeBrokenInstall('  File "x.py"\nImportError: bad thing')).toBe(true);
  });

  it('does NOT match a runtime/data failure that a reinstall cannot fix', () => {
    // An Alembic "database ahead" trace — note it contains benign frames like
    // `<frozen importlib._bootstrap>`, which must NOT be mistaken for an import
    // failure (that false positive is exactly what caused the bad reinstall).
    const migration = [
      '  File "<frozen importlib._bootstrap>", line 488, in _call_with_frames_removed',
      '  File ".../alembic/script/revision.py", line 637, in _revision_for_ident',
      "alembic.script.revision.ResolutionError: No such revision or branch 'e8b3c5d7a9f1'",
      "alembic.util.exc.CommandError: Can't locate revision identified by 'e8b3c5d7a9f1'",
    ].join('\n');
    expect(looksLikeBrokenInstall(migration)).toBe(false);
    expect(looksLikeBrokenInstall('[Errno 48] Address already in use')).toBe(false);
    expect(looksLikeBrokenInstall('Server did not respond on /health within 15000ms.')).toBe(false);
  });

  it('is false for empty / missing logs (fail safe: no reinstall)', () => {
    expect(looksLikeBrokenInstall('')).toBe(false);
    expect(looksLikeBrokenInstall(undefined)).toBe(false);
    expect(looksLikeBrokenInstall(null)).toBe(false);
  });
});

describe('decideUpdateApply', () => {
  const base = {
    serverUpdateAvailable: true,
    uiUpdateAvailable: true,
    serverDown: false,
    isBootCheck: true,
    mode: 'auto' as const,
  };

  it('auto mode boot check applies both server and UI', () => {
    expect(decideUpdateApply(base)).toEqual({ applyServer: true, applyUi: true });
  });

  it('manual mode with a healthy server applies nothing (banner only)', () => {
    expect(decideUpdateApply({ ...base, mode: 'manual' })).toEqual({ applyServer: false, applyUi: false });
  });

  it('periodic re-check (not boot) applies nothing even in auto mode', () => {
    expect(decideUpdateApply({ ...base, isBootCheck: false })).toEqual({ applyServer: false, applyUi: false });
  });

  /* The server is down because the start refused the home or its uv, and
   * an update would run uv against that environment. */
  it('a DOWN server whose start was refused applies no server update, in any mode', () => {
    expect(decideUpdateApply({ ...base, serverDown: true, startRefused: true })).toEqual({ applyServer: false, applyUi: true });
    expect(decideUpdateApply({ ...base, serverDown: true, mode: 'manual', isBootCheck: false, startRefused: true }).applyServer).toBe(false);
  });

  it('a DOWN server applies an available server update regardless of mode', () => {
    // The recovery case: manual mode, and even a periodic (non-boot) check.
    expect(decideUpdateApply({ ...base, serverDown: true, mode: 'manual' }).applyServer).toBe(true);
    expect(decideUpdateApply({ ...base, serverDown: true, mode: 'manual', isBootCheck: false }).applyServer).toBe(true);
  });

  it('never force-applies UI just because the server is down', () => {
    // A dead backend is a server problem; forcing a UI swap adds churn.
    expect(decideUpdateApply({ ...base, serverDown: true, mode: 'manual' }).applyUi).toBe(false);
  });

  it('a repair-only update applies at boot in any mode and never mid-session', () => {
    // Repairs get no banner fallback, so boot must apply them even in manual
    // mode; mid-session they stay silent, including the serverDown override.
    expect(decideUpdateApply({ ...base, repairOnly: true }).applyServer).toBe(true);
    expect(decideUpdateApply({ ...base, repairOnly: true, mode: 'manual' }).applyServer).toBe(true);
    expect(decideUpdateApply({ ...base, repairOnly: true, isBootCheck: false }).applyServer).toBe(false);
    expect(decideUpdateApply({ ...base, repairOnly: true, isBootCheck: false, serverDown: true }).applyServer).toBe(false);
  });

  it('applies nothing when there is nothing to apply, even for a down server', () => {
    expect(
      decideUpdateApply({ ...base, serverUpdateAvailable: false, uiUpdateAvailable: false, serverDown: true }),
    ).toEqual({ applyServer: false, applyUi: false });
  });
});

describe('otaUiEnabled', () => {
  it('is ON only for prod builds by default', () => {
    expect(otaUiEnabled({ buildKind: 'prod' })).toBe(true);
    expect(otaUiEnabled({ buildKind: 'stable' })).toBe(false);
    expect(otaUiEnabled({ buildKind: 'preview' })).toBe(false);
    expect(otaUiEnabled({ buildKind: 'dev' })).toBe(false);
  });

  it('fails safe to OFF for an unknown/missing build kind', () => {
    expect(otaUiEnabled({ buildKind: null })).toBe(false);
    expect(otaUiEnabled({ buildKind: undefined })).toBe(false);
    expect(otaUiEnabled({ buildKind: 'something-else' })).toBe(false);
  });

  it('lets an explicit env override win over the build kind (both directions)', () => {
    // Force ON even on a non-prod build...
    for (const v of ['on', 'enable', '1', 'true', 'TRUE', ' On ']) {
      expect(otaUiEnabled({ buildKind: 'stable', envOverride: v })).toBe(true);
    }
    // ...and force OFF even on prod.
    for (const v of ['off', 'disable', '0', 'false', 'FALSE', ' Off ']) {
      expect(otaUiEnabled({ buildKind: 'prod', envOverride: v })).toBe(false);
    }
  });

  it('ignores a blank/unrecognized override and falls back to build kind', () => {
    expect(otaUiEnabled({ buildKind: 'prod', envOverride: '' })).toBe(true);
    expect(otaUiEnabled({ buildKind: 'prod', envOverride: 'maybe' })).toBe(true);
    expect(otaUiEnabled({ buildKind: 'stable', envOverride: 'maybe' })).toBe(false);
  });
});

describe('otaCacheIsFresh', () => {
  it('serves the cache only when it is strictly newer than the bundled renderer', () => {
    expect(otaCacheIsFresh('2.26.7.13.1', '2.26.7.6.1')).toBe(true);
    expect(otaCacheIsFresh('2.26.7.6.1', '2.26.7.13.1')).toBe(false); // older cache → bundled wins
    expect(otaCacheIsFresh('2.26.7.6.1', '2.26.7.6.1')).toBe(false); // equal → bundled wins
  });

  it('compares on the CalVer date, not the raw string (git-describe suffix ok)', () => {
    // A newer cache carrying a git-describe suffix still reads as fresh.
    expect(otaCacheIsFresh('2.26.7.13.1-4-gabc1234', '2.26.7.6.1')).toBe(true);
  });

  it('fails safe to bundled when either version is missing or non-CalVer', () => {
    expect(otaCacheIsFresh(null, '2.26.7.6.1')).toBe(false);
    expect(otaCacheIsFresh('bundled', '2.26.7.6.1')).toBe(false);
    expect(otaCacheIsFresh('2.26.7.13.1', '2.0.7')).toBe(false); // legacy pkg.json fallback
  });
});

describe('uiUpdateIsNewer', () => {
  it('only when strictly newer than the newest of bundled + current cache', () => {
    // Newer than both → yes.
    expect(uiUpdateIsNewer('2.26.7.20.1', '2.26.7.6.1', '2.26.7.13.1')).toBe(true);
    // Equal to the effective installed → no (the fresh-install re-download loop).
    expect(uiUpdateIsNewer('2.26.7.6.1', '2.26.7.6.1', null)).toBe(false);
    // Older than the current cache → no (blocks a regressed-manifest downgrade).
    expect(uiUpdateIsNewer('2.26.7.6.1', '2.26.7.6.1', '2.26.7.13.1')).toBe(false);
    // Newer than bundled but there's no cache yet → yes.
    expect(uiUpdateIsNewer('2.26.7.13.1', '2.26.7.6.1', null)).toBe(true);
  });

  it('unparseable manifest never announces; nothing-parseable-installed treats it as newer', () => {
    expect(uiUpdateIsNewer('bundled', '2.26.7.6.1', null)).toBe(false);
    expect(uiUpdateIsNewer('2.26.7.6.1', '2.0.7', null)).toBe(true); // legacy bundled fallback
  });
});

describe('uiServerCompatSkipReason', () => {
  it('allows only when no floor is declared (absence is the explicit opt-out)', () => {
    expect(uiServerCompatSkipReason({ serverVersion: '0.26.7.6.4.dev40+g82a1da968' })).toBeNull();
    expect(uiServerCompatSkipReason({ minServerVersion: '', serverVersion: '0.26.7.6.4' })).toBeNull();
    expect(uiServerCompatSkipReason({ minServerVersion: null, serverVersion: '0.26.7.6.4' })).toBeNull();
  });

  it('fails closed on a declared-but-uninterpretable floor', () => {
    // A non-CalVer floor we can't compare is not a licence to ship.
    expect(uiServerCompatSkipReason({ minServerVersion: '0.1.6', serverVersion: '0.26.7.6.4' }))
      .toBe('invalid min_server_version "0.1.6"');
  });

  it('fails closed when a floor is declared but the server version is unknown', () => {
    expect(uiServerCompatSkipReason({ minServerVersion: '2.26.7.6.1', serverVersion: null }))
      .toBe('server version unknown (need >= 2.26.7.6.1)');
    expect(uiServerCompatSkipReason({ minServerVersion: '2.26.7.6.1', serverVersion: 'bundled' }))
      .toBe('server version unknown (need >= 2.26.7.6.1)');
  });

  it('withholds when the running server is older than the floor (by CalVer)', () => {
    expect(uiServerCompatSkipReason({ minServerVersion: '0.26.7.6.4', serverVersion: '0.26.7.6.1' }))
      .toBe('server 0.26.7.6.1 < required 0.26.7.6.4');
    // Earlier date is older regardless of a higher seq.
    expect(uiServerCompatSkipReason({ minServerVersion: '0.26.7.6.1', serverVersion: '0.26.7.5.9' }))
      .toBe('server 0.26.7.5.9 < required 0.26.7.6.1');
  });

  it('allows when the server meets or exceeds the floor, tolerating a PEP 440 dev suffix', () => {
    expect(uiServerCompatSkipReason({ minServerVersion: '0.26.7.6.1', serverVersion: '0.26.7.6.1' })).toBeNull();
    expect(uiServerCompatSkipReason({ minServerVersion: '0.26.7.6.1', serverVersion: '0.26.7.13.1' })).toBeNull();
    expect(uiServerCompatSkipReason({ minServerVersion: '0.26.7.6.1', serverVersion: '0.26.7.6.4.dev40+g82a1da968' })).toBeNull();
  });
});

describe('compareVersions rc ordering (staging pre-release stream)', () => {
  it('an rc precedes its own base release', () => {
    expect(compareVersions('0.26.7.23.1rc2', '0.26.7.23.1')).toBeLessThan(0);
    expect(compareVersions('0.26.7.23.1', '0.26.7.23.1rc2')).toBeGreaterThan(0);
  });

  it('rc numbers order among themselves', () => {
    expect(compareVersions('0.26.7.23.1rc2', '0.26.7.23.1rc1')).toBeGreaterThan(0);
    expect(compareVersions('0.26.7.23.1rc2', '0.26.7.23.1rc2')).toBe(0);
  });

  it('an rc of a higher base beats a lower stable', () => {
    expect(compareVersions('0.26.7.23.2rc1', '0.26.7.23.1')).toBeGreaterThan(0);
  });

  it('plain versions keep their historical numeric ordering', () => {
    expect(compareVersions('0.26.7.23.2', '0.26.7.23.10')).toBeLessThan(0);
    expect(compareVersions('0.26.7.23', '0.26.7.23.0')).toBe(0);
  });

  it('rc segments deeper comparisons continue past an equal rc pair', () => {
    expect(compareVersions('0.1rc1.5', '0.1rc1.4')).toBeGreaterThan(0);
  });
});

describe('selectLatestPypiVersion', () => {
  const releases = {
    '0.26.7.20.1': [{ yanked: false }],
    '0.26.7.23.1rc1': [{ yanked: false }],
    '0.26.7.23.1rc2': [{ yanked: false }],
  };

  it('prod path trusts info.version and never scans pre-releases', () => {
    expect(selectLatestPypiVersion({ infoVersion: '0.26.7.20.1', releases, includePrereleases: false }))
      .toBe('0.26.7.20.1');
  });

  it('pre-release path picks the PEP 440 maximum across stable and rc', () => {
    expect(selectLatestPypiVersion({ infoVersion: '0.26.7.20.1', releases, includePrereleases: true }))
      .toBe('0.26.7.23.1rc2');
  });

  it('a newer stable beats older rcs on the pre-release path too', () => {
    const withNewStable = { ...releases, '0.26.7.24.1': [{ yanked: false }] };
    expect(selectLatestPypiVersion({ infoVersion: '0.26.7.24.1', releases: withNewStable, includePrereleases: true }))
      .toBe('0.26.7.24.1');
  });

  it('is order-independent (max survives older candidates listed after it)', () => {
    const descending = { '0.26.7.24.1': [{ yanked: false }], '0.26.7.23.1rc1': [{ yanked: false }] };
    expect(selectLatestPypiVersion({ infoVersion: null, releases: descending, includePrereleases: true }))
      .toBe('0.26.7.24.1');
  });

  it('skips fully-yanked, empty, and unparseable releases', () => {
    const messy = {
      '0.26.7.23.1rc1': [{ yanked: false }],
      '0.26.7.25.1': [{ yanked: true }],
      '0.26.7.26.1': [],
      '0.26.7.23.1rc3+local': [{ yanked: false }],
      '0.26.7.23.1.dev4': [{ yanked: false }],
    };
    expect(selectLatestPypiVersion({ infoVersion: null, releases: messy, includePrereleases: true }))
      .toBe('0.26.7.23.1rc1');
  });

  it('a partially-yanked release (one live file) still counts', () => {
    const partial = { '0.26.7.27.1': [{ yanked: true }, { yanked: false }] };
    expect(selectLatestPypiVersion({ infoVersion: null, releases: partial, includePrereleases: true }))
      .toBe('0.26.7.27.1');
  });

  it('tolerates malformed release entries (non-array files, null file objects)', () => {
    const malformed = {
      '0.26.7.28.1': null,
      '0.26.7.23.1rc1': [null, { yanked: false }],
    } as unknown as Record<string, Array<{ yanked?: boolean }>>;
    expect(selectLatestPypiVersion({ infoVersion: null, releases: malformed, includePrereleases: true }))
      .toBe('0.26.7.23.1rc1');
  });

  it('falls back to info.version when nothing scannable remains', () => {
    expect(selectLatestPypiVersion({ infoVersion: '0.26.7.20.1', releases: {}, includePrereleases: true }))
      .toBe('0.26.7.20.1');
    expect(selectLatestPypiVersion({ infoVersion: null, releases: null, includePrereleases: true }))
      .toBeNull();
    expect(selectLatestPypiVersion({ infoVersion: '', releases: undefined, includePrereleases: false }))
      .toBeNull();
  });
});

describe('installerStepPlan', () => {
  it('git channel on macOS needs the Xcode CLT step, shows git, and hard-requires it', () => {
    expect(installerStepPlan('darwin', 'git')).toEqual({ needsXcodeStep: true, showGitStep: true, gitRequired: true });
  });

  it('pypi channel on macOS skips Xcode AND omits the git step entirely (uv only)', () => {
    expect(installerStepPlan('darwin', 'pypi')).toEqual({ needsXcodeStep: false, showGitStep: false, gitRequired: false });
  });

  it('never plans an Xcode step off macOS, but git is shown + required on the git channel', () => {
    expect(installerStepPlan('win32', 'git')).toEqual({ needsXcodeStep: false, showGitStep: true, gitRequired: true });
    expect(installerStepPlan('linux', 'git')).toEqual({ needsXcodeStep: false, showGitStep: true, gitRequired: true });
  });

  it('pypi channel omits the git step on every platform (git is never shown or required)', () => {
    expect(installerStepPlan('win32', 'pypi')).toEqual({ needsXcodeStep: false, showGitStep: false, gitRequired: false });
    expect(installerStepPlan('linux', 'pypi')).toEqual({ needsXcodeStep: false, showGitStep: false, gitRequired: false });
  });
});

describe('decideStartWait', () => {
  const base = { healthy: false, spawnError: null, exited: false, elapsedMs: 0, capMs: 90_000 };

  it('keeps polling while the child is alive, silent, and inside the cap', () => {
    expect(decideStartWait({ ...base, elapsedMs: 40_000 })).toEqual({ action: 'poll' });
  });

  it('is ready as soon as /health answers, however long it took', () => {
    expect(decideStartWait({ ...base, healthy: true, elapsedMs: 89_000 })).toEqual({ action: 'ready' });
  });

  it('is ready when /health answers even though the process we spawned has exited', () => {
    // The Windows launcher hands off to a python child and can exit itself;
    // the server it started is up, so this is a success, not a death.
    expect(decideStartWait({ ...base, healthy: true, exited: true })).toEqual({ action: 'ready' });
  });

  it('fails immediately when a healthy backend lacks the required capability', () => {
    expect(decideStartWait({ ...base, incompatible: true, elapsedMs: 250 }))
      .toEqual({ action: 'fail', kind: 'incompatible' });
  });

  it('fails immediately on a spawn error, without waiting out the cap', () => {
    expect(decideStartWait({ ...base, spawnError: 'spawn EPERM', elapsedMs: 10 }))
      .toEqual({ action: 'fail', kind: 'spawn-error' });
  });

  it('reports a spawn error ahead of the exit it also produced', () => {
    expect(decideStartWait({ ...base, spawnError: 'spawn ENOENT', exited: true }))
      .toEqual({ action: 'fail', kind: 'spawn-error' });
  });

  it('fails the moment an unhealthy child exits, long before the cap', () => {
    expect(decideStartWait({ ...base, exited: true, elapsedMs: 900 }))
      .toEqual({ action: 'fail', kind: 'exited' });
  });

  it('fails on the cap only while the child is still alive', () => {
    expect(decideStartWait({ ...base, elapsedMs: 90_000 })).toEqual({ action: 'fail', kind: 'timeout' });
    expect(decideStartWait({ ...base, elapsedMs: 90_001 })).toEqual({ action: 'fail', kind: 'timeout' });
  });
});

/* Lines cowork-server prints when it refuses a launch hand-off, word for word:
   cowork/cli.py prints the refusal prefix before the message of the
   LaunchHandoffError that read_handoff_from_stdin in cowork/app_secret.py
   raises. Literals, since this repository cannot import the server's code. */
const SERVER_REFUSALS = {
  late: 'cowork-server: no launch hand-off arrived on stdin within 10 s',
  missing: 'cowork-server: the launch hand-off on stdin has no auth_token',
  malformed: 'cowork-server: the launch hand-off on stdin is not valid JSON',
} as const;

describe('startFailureMessage', () => {
  it('names a failed credential clear as the reason the start stopped', () => {
    expect(startFailureMessage({ kind: 'credential-clear', exitCode: 3, spawnError: null, elapsedMs: 2_000 }))
      .toBe('The backend stopped before serving because it could not remove the API keys a sign-out left behind.');
  });

  it('names the spawn error rather than blaming the health check', () => {
    expect(startFailureMessage({ kind: 'spawn-error', exitCode: null, spawnError: 'spawn EPERM', elapsedMs: 12 }))
      .toBe('The backend could not be launched: spawn EPERM.');
  });

  it('falls back to a generic reason when the spawn error is missing', () => {
    expect(startFailureMessage({ kind: 'spawn-error', exitCode: null, spawnError: null, elapsedMs: 12 }))
      .toBe('The backend could not be launched: unknown spawn error.');
  });

  it('reports the exit code and keeps a decimal on a fast death', () => {
    expect(startFailureMessage({ kind: 'exited', exitCode: 1, spawnError: null, elapsedMs: 3400 }))
      .toBe('The backend exited while starting up (code 1) after 3.4s.');
  });

  it("adds the server's own refusal line to an exit", () => {
    const refusal = SERVER_REFUSALS.late;
    expect(startFailureMessage({ kind: 'exited', exitCode: 1, spawnError: null, elapsedMs: 10_400, refusal }))
      .toBe(`The backend exited while starting up (code 1) after 10s. ${refusal}`);
  });

  it('reports a data-store refusal as the exit it is, with the line that carries its code', () => {
    const refusal = 'cowork-server: [data_store_newer] the local data store was written by a newer version';
    expect(startFailureMessage({ kind: 'data-store', exitCode: 3, spawnError: null, elapsedMs: 1_200, refusal }))
      .toBe(`The backend exited while starting up (code 3) after 1.2s. ${refusal}`);
  });

  it('says so when the process died without an exit code', () => {
    expect(startFailureMessage({ kind: 'exited', exitCode: null, spawnError: null, elapsedMs: 15_000 }))
      .toBe('The backend exited while starting up (no exit code) after 15s.');
  });

  it('distinguishes "still starting" from "never started"', () => {
    expect(startFailureMessage({ kind: 'timeout', exitCode: null, spawnError: null, elapsedMs: 90_000 }))
      .toBe('The backend was still starting after 90s and never answered /health.');
  });

  it('names an incompatible backend without blaming startup time', () => {
    expect(startFailureMessage({ kind: 'incompatible', exitCode: null, spawnError: null, elapsedMs: 250 }))
      .toBe('The backend is running, but it is too old for this version of MindsHub Cowork.');
  });
});

describe('serverStartRefusal', () => {
  it("finds cowork-server's refusal as the last line of the attempt's output", () => {
    const output = `INFO: loading settings\r\n  ${SERVER_REFUSALS.missing}  \n`;
    expect(serverStartRefusal(output)).toBe(SERVER_REFUSALS.missing);
  });

  it('takes the last refusal when there are several, even with output after it', () => {
    const output = `${SERVER_REFUSALS.malformed}\n${SERVER_REFUSALS.late}\nuv: process exited with 1\n`;
    expect(serverStartRefusal(output)).toBe(SERVER_REFUSALS.late);
  });

  it('is null when the attempt printed no refusal', () => {
    expect(serverStartRefusal('Traceback (most recent call last):\nImportError: no module named x\n')).toBeNull();
    expect(serverStartRefusal('')).toBeNull();
  });
});

describe('parseUiManifest — shellVersion (ENG-849)', () => {
  const base = { version: '2.26.7.20.1', url: 'https://x/y.tar.gz', sha256: 'a'.repeat(64) };

  it('captures a valid shellVersion (camelCase)', () => {
    const m = parseUiManifest(JSON.stringify({ ...base, shellVersion: '2.26.7.20.1' }));
    expect(m?.shellVersion).toBe('2.26.7.20.1');
  });

  it('accepts snake_case and nested shell.version forms', () => {
    expect(parseUiManifest(JSON.stringify({ ...base, shell_version: '2.26.7.20.2' }))?.shellVersion).toBe('2.26.7.20.2');
    expect(parseUiManifest(JSON.stringify({ ...base, shell: { version: '2.26.7.20.3' } }))?.shellVersion).toBe('2.26.7.20.3');
  });

  it('leaves shellVersion absent when not published (no false reinstall notice)', () => {
    const m = parseUiManifest(JSON.stringify(base));
    expect(m).not.toBeNull();
    expect(m?.shellVersion).toBeUndefined();
  });

  it('ignores a malformed shellVersion rather than rejecting the manifest (OTA must survive)', () => {
    const m = parseUiManifest(JSON.stringify({ ...base, shellVersion: 123 }));
    expect(m).not.toBeNull();
    expect(m?.version).toBe('2.26.7.20.1');
    expect(m?.shellVersion).toBeUndefined();
  });
});

describe('shellUpdateIsNewer (ENG-849)', () => {
  it.each([
    ['newer', '2.26.7.20.1', '2.26.7.13.1', true],
    ['equal', '2.26.7.20.1', '2.26.7.20.1', false],
    ['older', '2.26.7.13.1', '2.26.7.20.1', false],
    ['newer date with a lower major', '0.26.7.21.1', '2.26.7.20.1', true],
    ['non-CalVer latest', '2.0.7', '2.26.7.20.1', false],
    ['non-CalVer installed', '2.26.7.20.1', '2.0.7', false],
    ['missing latest', null, '2.26.7.20.1', false],
    ['missing installed', '2.26.7.20.1', undefined, false],
  ])('%s', (_name, latest, installed, expected) => {
    expect(shellUpdateIsNewer(latest, installed)).toBe(expected);
  });
});

describe('shellDownloadUrl (ENG-849)', () => {
  const base = 'https://downloads.mindshub.ai/mindshub-cowork';
  it.each([
    ['darwin', 'prod', 'arm64', `${base}/mac/mindshub-cowork-latest.pkg`],
    ['win32', 'prod', 'x64', `${base}/windows/mindshub-cowork-latest.exe`],
    ['darwin', 'stable', 'arm64', `${base}/mac/mindshub-cowork-staging.pkg`],
    ['win32', 'stable', 'x64', `${base}/windows/mindshub-cowork-staging.exe`],
    ['darwin', 'preview', 'arm64', null],
    ['darwin', 'dev', 'arm64', null],
    ['darwin', null, 'arm64', null],
    ['', 'prod', 'x64', null],
    ['linux', 'prod', 'x64', `${base}/linux-amd64/mindshub-cowork-latest.deb`],
    ['linux', 'prod', 'arm64', `${base}/linux-arm64/mindshub-cowork-latest.deb`],
    ['linux', 'stable', 'x64', `${base}/linux-amd64/mindshub-cowork-staging.deb`],
    ['linux', 'stable', 'arm64', `${base}/linux-arm64/mindshub-cowork-staging.deb`],
    // 32-bit arches have no build; a 64-bit .deb would fail at dpkg install.
    ['linux', 'prod', 'arm', null],
    ['linux', 'prod', 'ia32', null],
    ['linux', 'prod', '', null],
    ['linux', 'preview', 'x64', null],
  ])('%s / %s / %s', (platform, kind, arch, expected) => {
    expect(shellDownloadUrl(platform, kind, arch)).toBe(expected);
  });
});

describe('shellAutoUpdateIsActive', () => {
  it.each([
    ['available', true],
    ['downloading', true],
    ['ready-to-install', true],
    ['disabled', false],
    ['idle', false],
    ['checking', false],
    ['installing', false],
    ['complete', false],
    ['failed', false],
  ])('%s → %s', (phase, expected) => {
    expect(shellAutoUpdateIsActive(phase)).toBe(expected);
  });
});

describe('shellManualNoticeIsFallback (ENG-1739: dedupe redundant shell polling)', () => {
  it.each([
    ['disabled', undefined, true],   // auto-update off → manual notice is the path
    ['failed', false, true],         // terminal failure → fall back to manual installer
    ['failed', true, false],         // recoverable failure still retries via auto-updater
    ['idle', undefined, false],      // healthy: electron-updater owns it, skip manifest poll
    ['checking', undefined, false],
    ['available', undefined, false],
    ['downloading', undefined, false],
    ['ready-to-install', undefined, false],
    ['installing', undefined, false],
    ['complete', undefined, false],
  ])('%s (recoverable=%s) → %s', (phase, recoverable, expected) => {
    expect(shellManualNoticeIsFallback(phase, recoverable)).toBe(expected);
  });
});

describe('shellUpdaterNeverStarted', () => {
  it.each([
    [true, 'stable', 'not-initialized', true],
    [true, 'prod', 'not-initialized', true],
    [true, 'stable', 'rollout-disabled', false], // kill switch: off on purpose
    [true, 'stable', undefined, false],          // started
    [true, 'preview', 'not-initialized', false], // no shell feed to ask
    [true, null, 'not-initialized', false],
    [false, 'stable', 'not-initialized', false], // unpackaged runs never start it
  ])('packaged=%s %s %s → %s', (packaged, kind, reason, expected) => {
    expect(shellUpdaterNeverStarted(packaged, kind, reason)).toBe(expected);
  });
});

describe('summarizeUpdateCheck (ENG-671 "Check for updates")', () => {
  const clean = { updateAvailable: false };
  const empty = {
    updateAvailable: false,
    uiUpdateAvailable: false,
    serverUpdateAvailable: false,
    shellUpdateAvailable: false,
  };

  it.each([
    ['all current', { ui: clean, server: clean }, { ok: true, offline: false, ...empty }],
    ['UI failure', { ui: { ...clean, error: true }, server: clean }, { ok: false, offline: false, ...empty }],
    ['server failure', { ui: clean, server: { ...clean, error: true } }, { ok: false, offline: false, ...empty }],
    ['shell unanswered', { ui: clean, server: clean, shell: { ...clean, error: true } }, { ok: false, offline: false, ...empty }],
    ['both failures', { ui: { ...clean, error: true }, server: { ...clean, error: true } }, { ok: false, offline: true, ...empty }],
    [
      'UI update',
      { ui: { updateAvailable: true, newVersion: '1.26.7.20.3' }, server: clean },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: true, serverUpdateAvailable: false, shellUpdateAvailable: false, uiVersion: '1.26.7.20.3' },
    ],
    [
      'server update',
      { ui: clean, server: { updateAvailable: true, latestVersion: '0.26.8.1.2' } },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: false, serverUpdateAvailable: true, shellUpdateAvailable: false, serverVersion: '0.26.8.1.2' },
    ],
    [
      'anton-only server update carries its component label (ENG-1094)',
      { ui: clean, server: { updateAvailable: true, latestVersion: '2.26.8.1.2', component: 'anton-agent' as const } },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: false, serverUpdateAvailable: true, shellUpdateAvailable: false, serverVersion: '2.26.8.1.2', serverComponent: 'anton-agent' },
    ],
    [
      'both updates',
      { ui: { updateAvailable: true, newVersion: '1.26.7.20.3' }, server: { updateAvailable: true, latestVersion: '0.26.8.1.2' } },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: true, serverUpdateAvailable: true, shellUpdateAvailable: false, uiVersion: '1.26.7.20.3', serverVersion: '0.26.8.1.2' },
    ],
    [
      'shell update',
      { ui: clean, server: clean, shell: { updateAvailable: true, version: '2.26.7.20.1', downloadUrl: 'https://x/y.pkg' } },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: false, serverUpdateAvailable: false, shellUpdateAvailable: true, shellVersion: '2.26.7.20.1', shellDownloadUrl: 'https://x/y.pkg' },
    ],
    [
      'confirmed server update despite UI failure',
      { ui: { ...clean, error: true }, server: { updateAvailable: true, latestVersion: '0.26.8.1.2' } },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: false, serverUpdateAvailable: true, shellUpdateAvailable: false, serverVersion: '0.26.8.1.2' },
    ],
    [
      'confirmed UI update despite server failure',
      { ui: { updateAvailable: true, newVersion: '1.26.7.20.3' }, server: { ...clean, error: true } },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: true, serverUpdateAvailable: false, shellUpdateAvailable: false, uiVersion: '1.26.7.20.3' },
    ],
    [
      'confirmed aggregate update despite a partial error',
      { ui: clean, server: { updateAvailable: true, latestVersion: '0.26.8.1.2', error: true } },
      { ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: false, serverUpdateAvailable: true, shellUpdateAvailable: false, serverVersion: '0.26.8.1.2' },
    ],
  ])('%s', (_name, input, expected) => {
    expect(summarizeUpdateCheck(input)).toEqual(expected);
  });

  it('omits absent versions and download URLs', () => {
    expect(summarizeUpdateCheck({
      ui: { updateAvailable: true },
      server: clean,
      shell: { updateAvailable: true, version: '2.26.7.20.1' },
    })).toEqual({
      ok: true,
      offline: false,
      updateAvailable: true,
      uiUpdateAvailable: true,
      serverUpdateAvailable: false,
      shellUpdateAvailable: true,
      shellVersion: '2.26.7.20.1',
    });
  });
});

describe('decideBootShellInstall (ENG-2764)', () => {
  const stranded = {
    phase: 'ready-to-install',
    mode: 'auto',
    targetVersion: '25.9.2',
    bytesTransferred: false,
    priorAttemptTarget: null,
  };

  it('installs a stranded update: ready, auto, and no bytes moved this launch', () => {
    expect(decideBootShellInstall(stranded)).toBe(true);
    expect(decideBootShellInstall({ phase: 'ready-to-install', mode: 'auto' })).toBe(true);
  });

  it('never fires before the download is ready', () => {
    for (const phase of ['idle', 'checking', 'available', 'downloading', 'installing', 'complete', 'failed', 'disabled']) {
      expect(decideBootShellInstall({ ...stranded, phase })).toBe(false);
    }
  });

  it('leaves an update downloaded during this launch to the banner', () => {
    expect(decideBootShellInstall({ ...stranded, bytesTransferred: true })).toBe(false);
  });

  it('installs one the launch screen was held for', () => {
    expect(decideBootShellInstall({ ...stranded, bytesTransferred: true, launchHeld: true })).toBe(true);
  });

  it('respects manual mode as an explicit "never act on your own"', () => {
    expect(decideBootShellInstall({ ...stranded, mode: 'manual' })).toBe(false);
  });

  it('does not relaunch into the same failed install twice', () => {
    expect(decideBootShellInstall({ ...stranded, priorAttemptTarget: '25.9.2' })).toBe(false);
  });

  it('does retry once a newer target supersedes the failed one', () => {
    expect(decideBootShellInstall({ ...stranded, priorAttemptTarget: '25.9.1' })).toBe(true);
    expect(decideBootShellInstall({ ...stranded, priorAttemptTarget: '' })).toBe(true);
    expect(decideBootShellInstall({ ...stranded, targetVersion: undefined, priorAttemptTarget: '25.9.2' })).toBe(true);
  });
});

describe('decideMigrationRestore', () => {
  const AT_SPAWN: FileIdentity = { ino: 41n, size: 8_192n, mtimeNs: 1_700_000_000_123_456_789n };
  /* The server writes a new copy through a temp file and a rename, so it has a
     new inode. */
  const WRITTEN: FileIdentity = { ino: 77n, size: 8_192n, mtimeNs: 1_700_000_090_000_000_000n };
  const owned = (identity: FileIdentity): MigrationBackupFile => ({ kind: 'regular-file', ownedByUser: true, identity });
  const failed = (serverStopped = true, copyAtSpawn: FileIdentity | null = AT_SPAWN): MigrationRestoreMoment =>
    ({ kind: 'start-failed', copyAtSpawn, serverStopped });
  const rejected = (serverStopped = true, copyAtSpawn: FileIdentity | null = AT_SPAWN): MigrationRestoreMoment =>
    ({ kind: 'update-rejected', copyAtSpawn, serverStopped });
  const beforeSpawn = (serverStopped = true): MigrationRestoreMoment => ({ kind: 'before-spawn', serverStopped });
  const NO_INTENT: MigrationRestoreIntent = { kind: 'missing' };
  const owes = (copy: FileIdentity): MigrationRestoreIntent => ({ kind: 'recorded', copy });
  const decide = (
    moment: MigrationRestoreMoment,
    backup: MigrationBackupFile,
    intent: MigrationRestoreIntent = NO_INTENT,
    database: FileIdentity | null = null,
  ) => decideMigrationRestore({ moment, backup, intent, database });

  it('restores a copy this start wrote, after a failed start or a rejected build', () => {
    expect(decide(failed(), owned(WRITTEN))).toEqual({ action: 'restore', copy: WRITTEN });
    expect(decide(rejected(), owned(WRITTEN))).toEqual({ action: 'restore', copy: WRITTEN });
    // No copy at the spawn: any copy now is this start's.
    expect(decide(failed(true, null), owned(AT_SPAWN))).toEqual({ action: 'restore', copy: AT_SPAWN });
  });

  it('never restores the copy that was there at the spawn, whatever its time says', () => {
    expect(decide(failed(), owned(AT_SPAWN))).toEqual({ action: 'keep', reason: 'stale' });
    expect(decide(rejected(), owned(AT_SPAWN))).toEqual({ action: 'keep', reason: 'stale' });
    // A leftover is not wanted, so an unconfirmed stop owes nothing.
    expect(decide(failed(false), owned(AT_SPAWN))).toEqual({ action: 'keep', reason: 'stale' });
  });

  it('counts any change to the inode, the size or the time in nanoseconds as a new copy', () => {
    for (const changed of [{ ino: 42n }, { size: 8_193n }, { mtimeNs: AT_SPAWN.mtimeNs + 1n }]) {
      const copy = { ...AT_SPAWN, ...changed };
      expect(decide(failed(), owned(copy))).toEqual({ action: 'restore', copy });
    }
  });

  it('restores nothing that is missing, a link, or another account\'s file', () => {
    expect(decide(failed(), { kind: 'missing' })).toEqual({ action: 'keep', reason: 'no-backup' });
    expect(decide(failed(), { kind: 'not-regular-file' })).toEqual({ action: 'keep', reason: 'not-regular-file' });
    expect(decide(failed(), { kind: 'regular-file', ownedByUser: false, identity: WRITTEN }))
      .toEqual({ action: 'keep', reason: 'foreign-owner' });
  });

  it('owes a wanted restore while the server may still hold the database', () => {
    expect(decide(failed(false), owned(WRITTEN))).toEqual({ action: 'owe-restore', copy: WRITTEN });
    expect(decide(rejected(false), owned(WRITTEN))).toEqual({ action: 'owe-restore', copy: WRITTEN });
  });

  it('leaves a spawn alone when no restore is owed', () => {
    expect(decide(beforeSpawn(), owned(WRITTEN))).toEqual({ action: 'keep', reason: 'no-restore-intent' });
    expect(decide(beforeSpawn(false), owned(WRITTEN))).toEqual({ action: 'keep', reason: 'no-restore-intent' });
  });

  it('finishes an owed restore from the copy its intent recorded, whatever that copy\'s age', () => {
    expect(decide(beforeSpawn(), owned(AT_SPAWN), owes(AT_SPAWN))).toEqual({ action: 'finish-restore' });
    expect(decide(failed(), owned(AT_SPAWN), owes(AT_SPAWN))).toEqual({ action: 'finish-restore' });
    expect(decide(rejected(), owned(WRITTEN), owes(WRITTEN))).toEqual({ action: 'finish-restore' });
  });

  it('only drops the intent once the database carries the recorded copy\'s identity', () => {
    expect(decide(beforeSpawn(), { kind: 'missing' }, owes(WRITTEN), WRITTEN)).toEqual({ action: 'drop-intent' });
    // Dropping the intent writes nothing a server reads, so it needs no proof that one is gone.
    expect(decide(beforeSpawn(false), { kind: 'missing' }, owes(WRITTEN), WRITTEN)).toEqual({ action: 'drop-intent' });
  });

  it('refuses to finish an owed restore while the server may still hold the database', () => {
    expect(decide(beforeSpawn(false), owned(WRITTEN), owes(WRITTEN))).toEqual({ action: 'refuse', reason: 'server-not-stopped' });
    expect(decide(failed(false), owned(WRITTEN), owes(WRITTEN))).toEqual({ action: 'refuse', reason: 'server-not-stopped' });
  });

  it('refuses to finish an owed restore when the files no longer match its intent', () => {
    expect(decide(beforeSpawn(), owned(WRITTEN), { kind: 'unreadable' })).toEqual({ action: 'refuse', reason: 'intent-unreadable' });
    expect(decide(beforeSpawn(), { kind: 'missing' }, owes(WRITTEN), null)).toEqual({ action: 'refuse', reason: 'backup-missing' });
    expect(decide(beforeSpawn(), { kind: 'missing' }, owes(WRITTEN), { ...WRITTEN, mtimeNs: WRITTEN.mtimeNs + 1n }))
      .toEqual({ action: 'refuse', reason: 'backup-missing' });
    expect(decide(beforeSpawn(), { kind: 'not-regular-file' }, owes(WRITTEN)))
      .toEqual({ action: 'refuse', reason: 'backup-not-regular-file' });
    expect(decide(beforeSpawn(), { kind: 'regular-file', ownedByUser: false, identity: WRITTEN }, owes(WRITTEN)))
      .toEqual({ action: 'refuse', reason: 'backup-foreign-owner' });
    expect(decide(beforeSpawn(), owned(AT_SPAWN), owes(WRITTEN))).toEqual({ action: 'refuse', reason: 'backup-changed' });
  });
});

describe('restoreRewritesCredentialClear', () => {
  it('writes the marker again when the store had one at spawn', () => {
    expect(restoreRewritesCredentialClear({ markedAtSpawn: true, markSequenceAtSpawn: 3, markSequenceNow: 3 })).toBe(true);
  });

  it('writes the marker again when a sign-out marked the store during the start', () => {
    expect(restoreRewritesCredentialClear({ markedAtSpawn: false, markSequenceAtSpawn: 0, markSequenceNow: 1 })).toBe(true);
  });

  it('writes no marker for a store nobody marked', () => {
    expect(restoreRewritesCredentialClear({ markedAtSpawn: false, markSequenceAtSpawn: 2, markSequenceNow: 2 })).toBe(false);
  });
});

describe('decideMigrationCleanup', () => {
  it('deletes the backup after a start nothing holds, an accepted update, a sign-out, and a records delete', () => {
    for (const moment of [
      { kind: 'start-succeeded', held: false },
      { kind: 'update-accepted' },
      { kind: 'signed-out' },
      { kind: 'records-deleted' },
    ] as const) {
      expect(decideMigrationCleanup({ moment, restoreIntentExists: false })).toEqual({ action: 'discard' });
    }
  });

  it('keeps the backup the updater holds across its start of a new build', () => {
    expect(decideMigrationCleanup({ moment: { kind: 'start-succeeded', held: true }, restoreIntentExists: false }))
      .toEqual({ action: 'keep', reason: 'held' });
  });

  it('never deletes a backup an owed restore still needs', () => {
    for (const moment of [
      { kind: 'start-succeeded', held: false },
      { kind: 'start-succeeded', held: true },
      { kind: 'update-accepted' },
      { kind: 'signed-out' },
      { kind: 'records-deleted' },
    ] as const) {
      expect(decideMigrationCleanup({ moment, restoreIntentExists: true })).toEqual({ action: 'keep', reason: 'restore-intent' });
    }
  });
});
