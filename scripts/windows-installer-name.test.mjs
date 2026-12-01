import assert from 'node:assert/strict';
import test from 'node:test';
import { windowsInstallerName } from './windows-installer-name.mjs';

const sourceSha = '6d3f3f1b8d9a8cced1175fa938f54714926f4d24';
const release = { buildKind: 'prod', displayVersion: '2.26.11.30.1', updaterVersion: '2.261130.1', sourceSha };

test('production uses the exact release version with either spelling of the tag', () => {
  for (const expectedVersion of [undefined, '2.26.11.30.1', 'v2.26.11.30.1']) {
    assert.equal(windowsInstallerName({ ...release, expectedVersion }), 'mindshub-cowork-2.26.11.30.1.exe');
  }
  assert.throws(() => windowsInstallerName({ ...release, expectedVersion: 'v2.26.11.30.2' }), /differs from the release tag/);
});

test('preview and stable use their channel and source SHA for tagged and untagged builds', () => {
  for (const buildKind of ['preview', 'stable']) {
    const expected = `mindshub-cowork-2.26.11.30.1-${buildKind}-6d3f3f1.exe`;
    assert.equal(windowsInstallerName({ ...release, buildKind }), expected);
    assert.equal(windowsInstallerName({
      ...release, buildKind, displayVersion: '2.26.11.30.1-8-g6d3f3f1b8', updaterVersion: '2.261130.1-8.g6d3f3f1b8',
    }), expected);
  }
});

test('invalid fields and inconsistent build identities cannot produce a filename', () => {
  for (const override of [
    { buildKind: 'unknown' },
    { displayVersion: '../2.26.11.30.1' },
    { displayVersion: '2.26.11.30.1\n' },
    { displayVersion: '2.26.13.30.1' },
    { expectedVersion: 'v2.26.11.30.1\r\n' },
    { sourceSha: '6d3f3f1' },
    { sourceSha: `${sourceSha.slice(0, -1)}\n` },
    { updaterVersion: '2.261130.2' },
    { updaterVersion: '2.261130.1\n' },
    { displayVersion: '2.26.11.30.1-8-gdef1234', updaterVersion: '2.261130.1-8.gdef1234' },
  ]) {
    assert.throws(() => windowsInstallerName({ ...release, ...override }));
  }
});
