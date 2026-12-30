import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BUILD_KINDS,
  CHANNELS,
  normalizeBuildKind,
  envSlugForApiHost,
  checkChannelConsistency,
  devRunFrom,
  channelAppName,
  keychainServiceName,
  type DevRun,
} from './channels';
import { EXPECTED_API_ORIGIN } from '../../scripts/channel-origins.mjs';
import { channelIdentity, linuxBuilderArgs } from '../../scripts/channel-identity.mjs';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

describe('channels — canonical table', () => {
  it('every build kind has a spec whose envSlug matches its apiHost', () => {
    for (const kind of BUILD_KINDS) {
      const spec = CHANNELS[kind];
      expect(spec.kind).toBe(kind);
      expect(envSlugForApiHost(spec.apiHost)).toBe(spec.envSlug);
    }
  });

  it('only prod uses the historical ~/.cowork home; others are ~/.cowork-<kind>', () => {
    expect(CHANNELS.prod.homeDirName).toBe('.cowork');
    expect(CHANNELS.dev.homeDirName).toBe('.cowork-dev');
    expect(CHANNELS.preview.homeDirName).toBe('.cowork-preview');
    expect(CHANNELS.stable.homeDirName).toBe('.cowork-stable');
  });

  it('preview points at staging, not prod (regression: the old cross-env bug)', () => {
    expect(CHANNELS.preview.apiHost).toBe('https://api.staging.mindshub.ai');
    expect(CHANNELS.preview.serverRef).toBe('staging');
  });

  it('prod app name is frozen to "anton"; non-prod kinds are distinct', () => {
    expect(CHANNELS.prod.appName).toBe('anton'); // real users' userData lives here — never change
    const names = [CHANNELS.dev, CHANNELS.preview, CHANNELS.stable].map((c) => c.appName);
    expect(new Set(names).size).toBe(3); // all distinct
    expect(names).not.toContain('anton'); // no non-prod kind collides with prod's userData
  });

  it('non-prod kinds ship a badged runtime icon; prod/dev use the base icon', () => {
    // The runtime window/dock icon (resolveChannelIconPath) reads these.
    expect(CHANNELS.prod.iconName).toBe('icon.png'); // unchanged from historical prod icon
    expect(CHANNELS.dev.iconName).toBe('icon.png'); // never packaged
    expect(CHANNELS.preview.iconName).toBe('icon-preview.png');
    expect(CHANNELS.stable.iconName).toBe('icon-staging.png');
  });
});

describe('normalizeBuildKind', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('passes through canonical kinds (case/space-insensitive)', () => {
    expect(normalizeBuildKind('dev', 't')).toBe('dev');
    expect(normalizeBuildKind('  PREVIEW ', 't')).toBe('preview');
    expect(normalizeBuildKind('Stable', 't')).toBe('stable');
    expect(normalizeBuildKind('prod', 't')).toBe('prod');
    expect(warn).not.toHaveBeenCalled();
  });

  it('treats an absent/empty value as prod (legacy builds carry no signal)', () => {
    expect(normalizeBuildKind('', 't')).toBe('prod');
    expect(normalizeBuildKind('   ', 't')).toBe('prod');
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails closed on an explicitly present but unrecognized value', () => {
    // A typo must NOT silently resolve to prod (which would point non-prod code
    // at the production data home / API). It aborts instead.
    expect(() => normalizeBuildKind('typo', 't')).toThrow(/invalid build kind/i);
    expect(() => normalizeBuildKind('prd', 'COWORK_BUILD_KIND')).toThrow(/invalid build kind/i);
  });
});

describe('envSlugForApiHost', () => {
  it('extracts the slug for non-prod hosts and empty for prod', () => {
    expect(envSlugForApiHost('https://api.mindshub.ai')).toBe('');
    expect(envSlugForApiHost('https://api.staging.mindshub.ai')).toBe('staging');
    expect(envSlugForApiHost('https://api.dev.mindshub.ai')).toBe('dev');
  });

  it('returns empty for a non-matching host', () => {
    expect(envSlugForApiHost('https://example.com')).toBe('');
    expect(envSlugForApiHost('')).toBe('');
  });
});

describe('checkChannelConsistency', () => {
  it('accepts each kind pointed at its canonical host', () => {
    for (const kind of BUILD_KINDS) {
      expect(checkChannelConsistency(kind, CHANNELS[kind].apiHost).ok).toBe(true);
    }
  });

  it('flags a preview build pointed at the prod API (the shipped bug)', () => {
    const c = checkChannelConsistency('preview', 'https://api.mindshub.ai');
    expect(c.ok).toBe(false);
    expect(c.expectedSlug).toBe('staging');
    expect(c.actualSlug).toBe('');
  });

  it('flags a prod build pointed at staging', () => {
    const c = checkChannelConsistency('prod', 'https://api.staging.mindshub.ai');
    expect(c.ok).toBe(false);
    expect(c.expectedSlug).toBe('');
    expect(c.actualSlug).toBe('staging');
  });

  it('rejects an unknown host instead of treating it as prod (regression)', () => {
    // The old slug-based check returned ok:true here because example.com's slug
    // was '' — the same slug prod has. An unknown host must NOT pass as prod.
    expect(checkChannelConsistency('prod', 'https://example.com').ok).toBe(false);
    expect(checkChannelConsistency('stable', 'https://example.com').ok).toBe(false);
  });

  it('treats an empty host as the intentional prod default (unset CI input)', () => {
    expect(checkChannelConsistency('prod', '').ok).toBe(true);
    // …but a non-prod build with no explicit host is a misconfiguration.
    expect(checkChannelConsistency('stable', '').ok).toBe(false);
  });

  it('ignores a path / trailing slash when comparing origins', () => {
    expect(checkChannelConsistency('stable', 'https://api.staging.mindshub.ai/v1/').ok).toBe(true);
  });
});

// Build scripts can't import the TS channel table, so they carry .mjs mirrors.
// These tests are the sync mechanism: edit CHANNELS without the mirror (or
// vice versa) and the suite fails, instead of CI quietly validating builds
// against a stale copy.
describe('build-script mirrors of the channel table', () => {
  it('scripts/channel-origins.mjs (build-time guard) matches CHANNELS exactly', () => {
    expect(Object.keys(EXPECTED_API_ORIGIN).sort()).toEqual([...BUILD_KINDS].sort());
    for (const kind of BUILD_KINDS) {
      expect(EXPECTED_API_ORIGIN[kind]).toBe(CHANNELS[kind].apiHost);
    }
  });

  it('scripts/channel-identity.mjs (bundle identity) matches CHANNELS exactly', () => {
    for (const kind of ['stable', 'preview'] as const) {
      const id = channelIdentity(kind);
      expect(id).not.toBeNull();
      // The packaged productName must equal the runtime appName: the userData
      // dir (app.setName → appName) and the on-disk app the user sees
      // (productName) have to agree, and reset-onboarding.sh derives the
      // Electron dir from this same name.
      expect(id!.productName).toBe(CHANNELS[kind].appName);
      expect(id!.appId).toBe(`com.mindshub.cowork.${kind}`);
      // Build-time bundle icon must match the runtime icon (CHANNELS[kind].iconName)
      // so the packaged icon and the running window/dock icon can't drift apart.
      // Bare basename (resolved under directories.buildResources = assets/), the
      // same convention electron-builder.yml uses for `icon: icon.png`.
      // macOS and Linux get the .icns generated from that same PNG (generate-mac-icons.sh).
      expect(id!.macIcon).toBe(CHANNELS[kind].iconName.replace(/\.png$/, '.icns'));
      expect(id!.winIcon).toBe(CHANNELS[kind].iconName);
      expect(id!.linuxIcon).toBe(id!.macIcon);
    }
    // prod/dev (and unset) get NO overrides — prod must keep the
    // electron-builder.yml identity byte-for-byte; dev is never packaged.
    // Debian keys on the package name and refuses to unpack two packages over
    // the same paths, so a channel that shares any of them cannot be installed
    // beside prod. Lowercase per Debian policy, and labelled the way the S3
    // alias already labels the channel (mindshub-cowork-staging.deb).
    expect(channelIdentity('preview')!.linuxName).toBe('mindshub-cowork-preview');
    expect(channelIdentity('stable')!.linuxName).toBe('mindshub-cowork-staging');
    for (const kind of ['stable', 'preview'] as const) {
      expect(channelIdentity(kind)!.linuxName).toMatch(/^[a-z0-9][a-z0-9+.-]+$/);
    }

    expect(channelIdentity('prod')).toBeNull();
    expect(channelIdentity('dev')).toBeNull();
    expect(channelIdentity('')).toBeNull();
    expect(channelIdentity(undefined)).toBeNull();
  });
});

// The Linux deb is the only target whose per-channel identity has to change
// filesystem PATHS as well as labels: dpkg refuses to unpack two packages over
// the same files, so preview/staging must differ from prod in package name,
// /opt directory (productName) and executable name, or they cannot coexist.
describe('channel-identity — linux builder args', () => {
  it('overrides every name dpkg would otherwise collide on', () => {
    const args = linuxBuilderArgs('preview');
    expect(args).toEqual([
      '-c.appId=com.mindshub.cowork.preview',
      '-c.productName=MindsHub Cowork (Preview)',
      '-c.linux.icon=icon-preview.icns',
      '-c.extraMetadata.desktopName=mindshub-cowork-preview.desktop',
      '-c.linux.executableName=mindshub-cowork-preview',
      '-c.deb.packageName=mindshub-cowork-preview',
    ]);
  });

  it('leaves prod on the electron-builder.yml identity, byte for byte', () => {
    expect(linuxBuilderArgs('prod')).toEqual([]);
    expect(linuxBuilderArgs('dev')).toEqual([]);
    expect(linuxBuilderArgs('')).toEqual([]);
  });

  // From a PNG, electron-builder installs the 1024px size alone, which the
  // hicolor theme has no folder for. From an .icns it writes the theme's sizes.
  it('builds every packaged kind from an .icns in assets/', () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const yml = readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
    const icons = [/^linux:$[^]*?^ {2}icon: (\S+)$/m.exec(yml)?.[1], ...(['preview', 'stable'] as const).map((kind) => channelIdentity(kind)!.linuxIcon)];
    expect(icons).toEqual(['icon.icns', 'icon-preview.icns', 'icon-staging.icns']);
    for (const icon of icons) {
      expect(readFileSync(path.join(root, 'assets', icon!)).toString('latin1', 0, 4)).toBe('icns');
    }
  });

  // electron-builder names the .desktop file after linux.executableName, and
  // Electron takes the app's desktop name from the packaged package.json. A
  // dock ties the window and its badge to the file only when the two agree.
  it("gives every packaged kind the desktop name of the .desktop file it installs", () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const yml = readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
    const { desktopName } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { desktopName: string };
    const prodExecutable = /^linux:$[^]*?^ {2}executableName: (\S+)$/m.exec(yml)?.[1];
    expect(desktopName).toBe(`${prodExecutable}.desktop`);
    for (const kind of ['preview', 'stable'] as const) {
      const args = linuxBuilderArgs(kind);
      const executable = args.find((arg) => arg.startsWith('-c.linux.executableName='))!.split('=')[1];
      expect(args).toContain(`-c.extraMetadata.desktopName=${executable}.desktop`);
    }
  });
});

// The deb's FILE name should name the package inside it. It was pinned to the
// literal `mindshub-cowork_`, so a preview build produced a file called
// mindshub-cowork_… containing package mindshub-cowork-preview. CI renames the
// artifact before upload, so nothing broke — it just misled anyone reading
// release/. ${productFilename} resolves to linux.executableName (AppInfo is
// constructed with the platform options), so it follows the channel for free.
describe('deb artifact name follows the package name', () => {
  it('derives the file name from the executable rather than a fixed literal', () => {
    const yml = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '../../electron-builder.yml'),
      'utf8',
    );
    const deb = yml.slice(yml.indexOf('\ndeb:'));
    const artifactName = /^\s*artifactName:\s*"(.+)"\s*$/m.exec(deb)?.[1];
    expect(artifactName).toBe('${productFilename}_${version}_${arch}.${ext}');
  });
});

// A plain dev run and a named one (`make dev RUN=<name>`, scripts/factory-dev.sh)
// share none of their four values: app name (userData folder and single-instance
// lock), Keychain services, sidecar port and Cowork home.
describe('named dev runs', () => {
  const named = (name: string, port: number): Record<string, string> => ({
    COWORK_DEV_RUN: name,
    COWORK_SERVER_PORT: String(port),
    COWORK_DEV_HOME: `/Users/dev/.cowork-factory-${name}`,
  });
  const KEYCHAIN_BASES = ['cowork-oauth', 'cowork-mcp-access-mode', 'cowork-custom-mcp'];

  /** The four values a run owns, as main gives them. A plain run's port and
   *  home come from the defaults, as server-process.ts and cowork-home.ts take them. */
  function valuesOf(run: DevRun | null) {
    return {
      appName: channelAppName('dev', run),
      keychain: KEYCHAIN_BASES.map((base) => keychainServiceName(base, 'dev', run)),
      serverPort: run?.serverPort ?? 26866,
      home: run?.home ?? `~/${CHANNELS.dev.homeDirName}`,
    };
  }

  it('a plain dev run keeps its values', () => {
    expect(devRunFrom('dev', {})).toBeNull();
    expect(devRunFrom('dev', { COWORK_DEV_RUN: '' })).toBeNull();
    expect(valuesOf(null)).toEqual({
      appName: 'MindsHub Cowork (Dev)',
      keychain: ['cowork-oauth-dev', 'cowork-mcp-access-mode-dev', 'cowork-custom-mcp-dev'],
      serverPort: 26866,
      home: '~/.cowork-dev',
    });
  });

  it('a named run gets its own four values', () => {
    const run = devRunFrom('dev', named('devruns', 26867));
    expect(run).toEqual({ name: 'devruns', serverPort: 26867, home: '/Users/dev/.cowork-factory-devruns' });
    expect(valuesOf(run)).toEqual({
      appName: 'MindsHub Cowork (Dev devruns)',
      keychain: ['cowork-oauth-dev-devruns', 'cowork-mcp-access-mode-dev-devruns', 'cowork-custom-mcp-dev-devruns'],
      serverPort: 26867,
      home: '/Users/dev/.cowork-factory-devruns',
    });
  });

  it('two named runs and the plain run never share one of the four', () => {
    const runs = [null, devRunFrom('dev', named('devruns', 26867)), devRunFrom('dev', named('eng5500', 26868))];
    const all = runs.map(valuesOf);
    for (const key of ['appName', 'serverPort', 'home'] as const) {
      expect(new Set(all.map((v) => v[key])).size, key).toBe(all.length);
    }
    const services = all.flatMap((v) => v.keychain);
    expect(new Set(services).size).toBe(services.length);
  });

  it('only a dev build takes a run name; prod keeps its historical names', () => {
    for (const kind of ['preview', 'stable', 'prod'] as const) {
      expect(devRunFrom(kind, named('devruns', 26867))).toBeNull();
    }
    expect(keychainServiceName('cowork-oauth', 'prod', null)).toBe('cowork-oauth');
    expect(channelAppName('prod', null)).toBe('anton');
  });

  it.each(['Devruns', 'dev_runs', '-devruns', 'devruns-', 'a'.repeat(21), 'dev runs', ' devruns', '  ', '../x', 'devruns\n'])(
    'refuses the run name %j',
    (name) => {
      expect(() => devRunFrom('dev', named(name, 26867))).toThrow(/is not a run name/);
    },
  );

  it.each(['a', 'eng5500', 'eng-5500', 'a'.repeat(20)])('takes the run name %j', (name) => {
    expect(devRunFrom('dev', named(name, 26867))?.name).toBe(name);
  });

  it.each([undefined, '', '26866', 'abc', '0', '70000', '26867.5'])(
    'refuses a named run whose COWORK_SERVER_PORT is %j',
    (port) => {
      const env: Record<string, string | undefined> = { ...named('devruns', 26867), COWORK_SERVER_PORT: port };
      expect(() => devRunFrom('dev', env)).toThrow(/needs its own COWORK_SERVER_PORT/);
    },
  );

  it.each([undefined, '', '  '])('refuses a named run whose COWORK_DEV_HOME is %j', (home) => {
    const env: Record<string, string | undefined> = { ...named('devruns', 26867), COWORK_DEV_HOME: home };
    expect(() => devRunFrom('dev', env)).toThrow(/needs its own COWORK_DEV_HOME/);
  });
});
