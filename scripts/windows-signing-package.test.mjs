import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import asar from '@electron/asar';
import { packageWindowsApp } from './package-signed-windows.mjs';

const hostedWindows = process.platform === 'win32' &&
  process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

test('NSIS installs the app and uninstaller bytes seen by the signing callback', { skip: !hostedWindows }, async t => {
  const product = 'MindsHub Cowork (Staging)';
  const appName = `${product}.exe`;
  const version = '2.261130.1';
  const temp = mkdtempSync(join(process.env.RUNNER_TEMP, 'cowork-nsis-contract-'));
  const input = join(temp, 'payload');
  const output = join(temp, 'output');
  const installed = join(temp, 'installed');
  const uninstaller = join(installed, `Uninstall ${product}.exe`);
  t.after(() => {
    try {
      if (existsSync(uninstaller)) execFileSync(uninstaller, ['/S', `_?=${installed}`], { windowsVerbatimArguments: true, timeout: 120_000 });
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    $rows = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue
    if ($rows | Where-Object { $_.DisplayName -like 'MindsHub Cowork*' }) { throw 'Expected a fresh runner.' }`]);

  const resources = join(input, 'resources');
  const source = join(temp, 'app-source');
  mkdirSync(resources, { recursive: true });
  mkdirSync(source);
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'anton', version }));
  await asar.createPackage(source, join(resources, 'app.asar'));
  const publisher = 'Test Publisher';
  writeFileSync(join(resources, 'app-update.yml'), JSON.stringify({
    provider: 'generic', url: 'https://downloads.mindshub.ai/mindshub-cowork/updates/stable/windows',
    updaterCacheDirName: 'anton-updater-stable', channel: 'latest', publisherName: [publisher],
  }));
  const serverCredentialsFile = join(temp, 'placeholder.json');
  writeFileSync(serverCredentialsFile, '{}');
  const app = join(input, appName);
  copyFileSync(join(process.env.SystemRoot, 'System32', 'where.exe'), app);
  const originalDigest = digest(app);

  const signed = new Map();
  await packageWindowsApp({
    input, output, version, kind: 'stable', publisher, serverCredentialsFile,
    sign: async ({ path, hash }) => {
      assert.equal(hash, 'sha256');
      // Change the dummy app so taking the archive before this callback fails the test.
      if (basename(path) === appName) appendFileSync(path, 'fixture signing marker');
      signed.set(basename(path), digest(path));
    },
  });
  const installers = readdirSync(output).filter(name => name.endsWith('.exe'));
  assert.equal(installers.length, 1);
  const installer = join(output, installers[0]);
  assert.equal([...signed.keys()].at(-1), installers[0]);
  assert.equal(digest(installer), signed.get(installers[0]));
  assert.ok(signed.has(appName) && signed.has('elevate.exe'));
  assert.notEqual(signed.get(appName), originalDigest);
  const generatedUninstallers = [...signed.keys()].filter(name => name.endsWith('__uninstaller.exe'));
  assert.equal(generatedUninstallers.length, 1);

  execFileSync(installer, ['/S', `/D=${installed}`], { windowsVerbatimArguments: true, timeout: 120_000 });
  assert.equal(digest(join(installed, appName)), signed.get(appName));
  assert.equal(digest(join(installed, 'resources', 'elevate.exe')), signed.get('elevate.exe'));
  assert.equal(digest(uninstaller), signed.get(generatedUninstallers[0]));
});
