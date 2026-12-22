// electron-builder `beforePack` hook: build the computer-control helper the
// package ships.
// - macOS: the universal "Talk to your Mac" helper (scripts/build-computer-helper.sh),
//   so mac.extraResources ships it inside the app, where electron-builder signs it
//   with the app's identity. A universal build calls this once per architecture;
//   the script's stamp makes the second call a no-op. A macOS package built on
//   another OS has no helper, and the app then reports the feature as unsupported.
// - Windows: the "Talk to your PC" helper for the package's architecture
//   (scripts/build-computer-helper-windows.sh, .NET 8), for win.extraResources;
//   the signing job signs it with the other executables. Off CI, without the
//   .NET SDK, the package ships no helper and the feature reads as unsupported.
// Linux packages ship none.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

/* electron-builder's Arch enum: 1 x64, 3 arm64. */
const WINDOWS_ARCH = { 1: 'x64', 3: 'arm64' };

exports.default = async function beforePack(context) {
  if (context.electronPlatformName === 'win32') {
    const arch = WINDOWS_ARCH[context.arch];
    if (!arch) {
      console.warn(`[before-pack] no Windows computer helper for arch ${context.arch}`);
      return;
    }
    try {
      execFileSync('bash', [path.join(__dirname, 'build-computer-helper-windows.sh'), arch], { stdio: 'inherit' });
    } catch (error) {
      if (process.env.CI) throw error;
      console.warn('[before-pack] the Windows computer helper did not build (is the .NET 8 SDK installed?): it is left out');
    }
    return;
  }
  if (context.electronPlatformName !== 'darwin') return;
  if (process.platform !== 'darwin') {
    console.warn('[before-pack] macOS package built off macOS: the computer helper is left out');
    return;
  }
  execFileSync('bash', [path.join(__dirname, 'build-computer-helper.sh')], { stdio: 'inherit' });
};
