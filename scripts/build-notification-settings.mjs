#!/usr/bin/env node
// Builds dist/main/main/factory/notification-settings.node, the addon that
// reads macOS's notification authorization for Cowork (scripts/notification-settings.mm).
// It is one universal (arm64 + x86_64) file, so electron-builder.yml's
// x64ArchFiles lets it into both halves of the universal app unchanged.
// Other platforms build nothing: the reader in main treats a missing addon as
// "unknown" and shows no notice.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

if (process.platform !== 'darwin') {
  console.log('notification-settings: not macOS, nothing to build');
  process.exit(0);
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`notification-settings: ${command} exited ${result.status ?? result.signal}`);
    process.exit(1);
  }
}

// The Node-API headers come from Electron's own header tarball, the same one
// @electron/rebuild fetches for the other native modules on install.
const electronVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const devDir = process.env.npm_config_devdir || join(homedir(), '.electron-gyp');
const headers = join(devDir, electronVersion, 'include', 'node');
if (!existsSync(join(headers, 'node_api.h'))) {
  run(process.execPath, [
    join(root, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'),
    'install',
    `--target=${electronVersion}`,
    '--dist-url=https://electronjs.org/headers',
    `--devdir=${devDir}`,
  ]);
}

const outDir = join(root, 'dist', 'main', 'main', 'factory');
mkdirSync(outDir, { recursive: true });
run('xcrun', [
  'clang++',
  '-O2', '-Wall', '-Wextra', '-Werror',
  '-std=c++17', '-fobjc-arc',
  '-arch', 'arm64', '-arch', 'x86_64',
  // Kept in step with the app's minimumSystemVersion by
  // src/main/macos-minimum.invariant.test.ts.
  '-mmacosx-version-min=13.0',
  '-bundle', '-undefined', 'dynamic_lookup',
  '-DNAPI_VERSION=8', '-DNODE_GYP_MODULE_NAME=notification_settings',
  '-I', headers,
  '-framework', 'Foundation', '-framework', 'UserNotifications',
  join(root, 'scripts', 'notification-settings.mm'),
  '-o', join(outDir, 'notification-settings.node'),
]);
console.log('notification-settings: built', join(outDir, 'notification-settings.node'));
