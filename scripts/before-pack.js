// electron-builder `beforePack` hook: on a macOS package, build the universal
// "Talk to your Mac" helper first (scripts/build-computer-helper.sh), so
// mac.extraResources ships it inside the app, where electron-builder signs it
// with the app's identity. A universal build calls this once per architecture;
// the script's stamp makes the second call a no-op. Windows and Linux packages
// skip it, and so does a macOS package built on another OS (it has no helper,
// and the app then reports the feature as unsupported).
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function beforePack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.platform !== 'darwin') {
    console.warn('[before-pack] macOS package built off macOS: the computer helper is left out');
    return;
  }
  execFileSync('bash', [path.join(__dirname, 'build-computer-helper.sh')], { stdio: 'inherit' });
};
