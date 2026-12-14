// Runs from the trusted checkout. The candidate supplies the unpacked app as
// data. Its package scripts, build configuration and NSIS plugins never run here.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import asar from '@electron/asar';
import yaml from 'js-yaml';
import semver from 'semver';
import { channelIdentity } from './channel-identity.mjs';
import { createWindowsSigner, windowsPayloadExecutables } from './windows-esigner.mjs';

function contains(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

export async function packageWindowsApp({ input, version, output, kind, publisher, serverCredentialsFile, sign }) {
  if (semver.valid(version) !== version) throw new Error('Expected the resolved updater SemVer.');
  if (!['preview', 'stable', 'prod'].includes(kind)) throw new Error('Expected preview, stable, or prod.');
  const projectDir = realpathSync.native(fileURLToPath(new URL('../', import.meta.url)));
  const inputPath = resolve(input);
  const payload = realpathSync.native(input);
  const outputDir = resolve(output);
  if (contains(projectDir, payload) || contains(payload, projectDir)) {
    throw new Error('Keep the unpacked app outside the trusted project.');
  }
  mkdirSync(outputDir, { recursive: true });
  const destination = realpathSync.native(outputDir);
  if (contains(payload, destination) || contains(destination, payload) || readdirSync(destination).length) {
    throw new Error('Provide an empty output directory separate from the unpacked app.');
  }

  process.chdir(projectDir);
  const { build, Platform, Arch } = await import('electron-builder');
  const lock = JSON.parse(readFileSync(join(projectDir, 'package-lock.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8'));
  const identity = channelIdentity(kind);
  const app = join(payload, `${identity?.productName ?? pkg.productName}.exe`);
  const executables = windowsPayloadExecutables(inputPath);
  if (!executables.some(file => relative(app, file) === '')) throw new Error(`The prepared ${kind} app is missing: ${app}`);
  const manifest = JSON.parse(asar.extractFile(join(payload, 'resources', 'app.asar'), 'package.json', false).toString('utf8'));
  if (manifest.name !== pkg.name || manifest.version !== version) {
    throw new Error('The prepared app package name or version differs from the installer.');
  }
  const { resolveShellUpdateFeed, resolveWindowsPublisherNames, shellUpdaterCacheDirName, SHELL_UPDATE_CHANNEL } =
    await import('../dist/main/shared/shell-update-feed.js');
  const feed = resolveShellUpdateFeed(kind, 'win32');
  const updatePath = join(payload, 'resources', 'app-update.yml');
  if (feed) {
    const expected = {
      provider: 'generic', url: feed.url, channel: SHELL_UPDATE_CHANNEL,
      updaterCacheDirName: shellUpdaterCacheDirName(feed.channel),
      publisherName: resolveWindowsPublisherNames(publisher),
    };
    if (!isDeepStrictEqual(yaml.load(readFileSync(updatePath, 'utf8'), { schema: yaml.JSON_SCHEMA }), expected)) {
      throw new Error('The embedded Windows update manifest differs from the trusted channel or publisher policy.');
    }
  } else if (existsSync(updatePath)) {
    throw new Error('A preview app must have its Windows update feed disabled.');
  }
  if (!serverCredentialsFile) throw new Error('Missing the staged Windows server credentials file.');
  const stagedCredentials = realpathSync.native(serverCredentialsFile);
  if (contains(payload, stagedCredentials)) throw new Error('The staged Windows server credentials must come from outside the payload.');
  copyFileSync(stagedCredentials, join(payload, 'resources', 'server-credentials.json'), constants.COPYFILE_EXCL);
  for (const path of executables) await sign({ path, hash: 'sha256' });

  // prepackaged skips candidate build hooks and resource editing. The stock NSIS
  // target signs its own elevation helper, generated uninstaller, and final installer.
  await build({
    projectDir,
    prepackaged: payload,
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    publish: 'never',
    config: {
      extends: join(projectDir, 'electron-builder.yml'),
      directories: { output: destination },
      electronVersion: lock.packages['node_modules/electron'].version,
      extraMetadata: { version },
      ...(identity && { appId: identity.appId, productName: identity.productName }),
      win: {
        ...(identity && { icon: identity.winIcon }),
        signtoolOptions: { signingHashAlgorithms: ['sha256'], sign },
      },
      // Keep the payload entirely inside the archive. NSIS also supports input
      // filenames as script fragments for separately compressed media files.
      nsis: { preCompressedFileExtensions: [] },
      forceCodeSigning: true,
    },
  });
}

if (process.argv[1] && relative(fileURLToPath(import.meta.url), realpathSync(process.argv[1])) === '') {
  const [input, version, output] = process.argv.slice(2);
  if (!input || !version || !output || process.argv.length !== 5) {
    throw new Error('Usage: package-signed-windows.mjs <unpacked-app> <updater-version> <output-dir>');
  }
  await packageWindowsApp({
    input, version, output, kind: process.env.COWORK_BUILD_KIND,
    publisher: process.env.COWORK_WIN_PUBLISHER_CN,
    serverCredentialsFile: process.env.WINDOWS_SERVER_CREDENTIALS_FILE,
    sign: createWindowsSigner(process.env.CODE_SIGN_TOOL_PATH),
  });
}
