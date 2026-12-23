import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// buildKindStrict() is the safety gate OTA enablement rides on (ENG-670): a
// packaged build is treated as prod ONLY when it carries an explicit, recognized
// build kind, and anything missing/malformed/unrecognized resolves to null
// (never prod) so a mispackaged build can't opt into production-only OTA. These
// tests pin exactly that, standing in for the "confirm buildKindStrict resolves
// prod in a real prod build" QA item at the logic level.
//
// The mock exposes a mutable `isPackaged` getter for buildKindStrict's
// packaging checks; the seeding suite below takes explicit paths and never
// touches `app`, so the same stub serves both.
const appState = { isPackaged: true };
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return appState.isPackaged;
    },
    getPath: () => '',
  },
}));

/* Real fs, with these switches: a hard link that fails with an errno, the way
 * exFAT on macOS (ENOTSUP) and vfat on Linux (EPERM) refuse one; entries
 * whose descriptor, opened by their path, and whose stat, read as another
 * account's, as a file another account wrote into a 0775 ~/.anton reads; and
 * entries whose descriptor and lstat read as root's, as running anton with
 * sudo leaves them. */
const fsControl = vi.hoisted(() => ({ linkFailCode: null as string | null, beforeLink: null as ((target: string) => void) | null, interruptStage: false, anotherAccountOwns: new Set<string>(), rootOwns: new Set<string>() }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const linkSync = ((...args: Parameters<typeof actual.linkSync>) => {
    fsControl.beforeLink?.(String(args[1]));
    if (fsControl.linkFailCode !== null) {
      throw Object.assign(new Error(`${fsControl.linkFailCode}: forced by test, link`), { code: fsControl.linkFailCode });
    }
    return actual.linkSync(...args);
  }) as typeof actual.linkSync;
  const opened = new Map<number, string>();
  const openSync = ((...args: Parameters<typeof actual.openSync>) => {
    const fd = actual.openSync(...args);
    opened.set(fd, String(args[0]));
    return fd;
  }) as typeof actual.openSync;
  const closeSync = (fd: number) => {
    opened.delete(fd);
    return actual.closeSync(fd);
  };
  /* `seen` as `entry`'s owner reads: another account's or root's, as set. */
  const ownedAs = <S extends import('fs').Stats | import('fs').BigIntStats>(seen: S, entry: string): S => {
    const big = typeof seen.uid === 'bigint';
    if (fsControl.rootOwns.has(entry)) (seen as { uid: number | bigint }).uid = big ? 0n : 0;
    else if (fsControl.anotherAccountOwns.has(entry)) (seen as { uid: number | bigint }).uid = big ? (seen.uid as bigint) + 1n : (seen.uid as number) + 1;
    return seen;
  };
  const fstatSync = ((fd: number, options?: import('fs').StatOptions) =>
    ownedAs(actual.fstatSync(fd, options as import('fs').StatOptions & { bigint?: false }), opened.get(fd) ?? '')) as typeof actual.fstatSync;
  const lstatSync = ((entry: import('fs').PathLike, options?: import('fs').StatSyncOptions) => {
    const seen = actual.lstatSync(entry, options);
    return seen && (fsControl.rootOwns.has(String(entry)) ? ownedAs(seen, String(entry)) : seen);
  }) as typeof actual.lstatSync;
  const statSync = ((entry: import('fs').PathLike, options?: import('fs').StatSyncOptions) => {
    const seen = actual.statSync(entry, options);
    return seen && ownedAs(seen, String(entry));
  }) as typeof actual.statSync;
  const writeFileSync: typeof actual.writeFileSync = (file, data, options) => {
    if (fsControl.interruptStage && typeof file === 'string' && path.basename(path.dirname(file)).startsWith('.legacy-copy-')) {
      actual.writeFileSync(file, 'abc', options);
      throw Object.assign(new Error('full test volume'), { code: 'ENOSPC' });
    }
    actual.writeFileSync(file, data, options);
  };
  const mocked = { ...actual, linkSync, openSync, closeSync, fstatSync, lstatSync, statSync, writeFileSync };
  return { ...mocked, default: mocked };
});

/* Each diagnostic's event name, and each whole call, in order. */
const diagnostics = vi.hoisted(() => ({ events: [] as string[], calls: [] as unknown[][] }));
vi.mock('../shared/diagnostics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/diagnostics')>();
  return {
    ...actual,
    diagnostic: (...args: Parameters<typeof actual.diagnostic>) => {
      diagnostics.events.push(args[2]);
      diagnostics.calls.push(args);
    },
  };
});

import {
  accountDataRoot,
  buildKindStrict,
  termsConsentToCarry,
  coworkEnvPath,
  coworkHome,
  coworkStatePath,
  migrateLegacyHomeInto,
  readBuildConfigKind,
} from './cowork-home';

let resourcesDir: string;
let originalResourcesPath: string | undefined;

beforeEach(() => {
  delete process.env.COWORK_BUILD_KIND; // deterministic: ignore the dev's shell
  delete process.env.COWORK_DEV_HOME;
  appState.isPackaged = true;
  fsControl.linkFailCode = null;
  fsControl.beforeLink = null;
  fsControl.interruptStage = false;
  fsControl.anotherAccountOwns = new Set();
  fsControl.rootOwns = new Set();
  diagnostics.events.length = 0;
  diagnostics.calls.length = 0;
  resourcesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-res-'));
  originalResourcesPath = process.resourcesPath;
  // process.resourcesPath is where a packaged build's build-config.json lives.
  Object.defineProperty(process, 'resourcesPath', { value: resourcesDir, configurable: true });
});

afterEach(() => {
  Object.defineProperty(process, 'resourcesPath', { value: originalResourcesPath, configurable: true });
  fs.rmSync(resourcesDir, { recursive: true, force: true });
  delete process.env.COWORK_BUILD_KIND;
  delete process.env.COWORK_DEV_HOME;
});

function writeBuildConfig(contents: string) {
  fs.writeFileSync(path.join(resourcesDir, 'build-config.json'), contents);
}

describe('buildKindStrict', () => {
  it('resolves prod from a packaged build-config.json (the real prod-build path)', () => {
    writeBuildConfig(JSON.stringify({ buildKind: 'prod' }));
    expect(buildKindStrict()).toBe('prod');
  });

  it('resolves other recognized kinds from build-config.json', () => {
    writeBuildConfig(JSON.stringify({ buildKind: 'preview' }));
    expect(buildKindStrict()).toBe('preview');
    writeBuildConfig(JSON.stringify({ buildKind: 'STABLE' })); // case-insensitive
    expect(buildKindStrict()).toBe('stable');
  });

  it('fails safe to null (never prod) when packaged with no build-config.json', () => {
    expect(buildKindStrict()).toBeNull();
  });

  it('fails safe to null for a malformed build-config.json', () => {
    writeBuildConfig('{ not json');
    expect(buildKindStrict()).toBeNull();
  });

  it('fails safe to null for an unrecognized build kind', () => {
    writeBuildConfig(JSON.stringify({ buildKind: 'production' })); // not in BUILD_KINDS
    expect(buildKindStrict()).toBeNull();
    writeBuildConfig(JSON.stringify({ buildKind: '' }));
    expect(buildKindStrict()).toBeNull();
  });

  it('treats an unpackaged build as dev, not prod', () => {
    appState.isPackaged = false;
    expect(buildKindStrict()).toBe('dev');
  });

  it('honours the COWORK_BUILD_KIND override ahead of packaging/config', () => {
    process.env.COWORK_BUILD_KIND = 'prod';
    appState.isPackaged = false; // override wins even unpackaged
    expect(buildKindStrict()).toBe('prod');

    process.env.COWORK_BUILD_KIND = 'nonsense';
    appState.isPackaged = true;
    writeBuildConfig(JSON.stringify({ buildKind: 'prod' })); // ignored — env wins
    expect(buildKindStrict()).toBeNull();
  });
});

describe('buildKind (composed env → packaging → config resolver)', () => {
  // buildKindStrict/readBuildConfigKind above cover the pieces; this pins the
  // real function every consumer (coworkHome, minds-urls, server-source, …)
  // calls, end-to-end. buildKind() caches in a module-level `_buildKind`, so
  // each case re-imports a fresh module instance via vi.resetModules().
  async function freshBuildKind() {
    vi.resetModules();
    const mod = await import('./cowork-home');
    return mod.buildKind;
  }

  it('honours a valid COWORK_BUILD_KIND override', async () => {
    process.env.COWORK_BUILD_KIND = 'preview';
    const buildKind = await freshBuildKind();
    expect(buildKind()).toBe('preview');
  });

  it('THROWS on an unrecognized COWORK_BUILD_KIND (never silently prod)', async () => {
    process.env.COWORK_BUILD_KIND = 'prod-ish';
    const buildKind = await freshBuildKind();
    expect(() => buildKind()).toThrow(/invalid build kind/i);
  });

  it('treats a present-but-whitespace COWORK_BUILD_KIND as absent, resolving via config (not prod)', async () => {
    // A whitespace-only override (a CI templating slip) must NOT short-circuit to
    // prod: it falls through to the packaged config, which resolves the true kind.
    process.env.COWORK_BUILD_KIND = '   ';
    writeBuildConfig(JSON.stringify({ buildKind: 'stable' }));
    const buildKind = await freshBuildKind();
    expect(buildKind()).toBe('stable');
  });

  it('resolves prod from a packaged build with NO config (a legacy release)', async () => {
    // no COWORK_BUILD_KIND (cleared in beforeEach), packaged, empty resourcesDir
    const buildKind = await freshBuildKind();
    expect(buildKind()).toBe('prod');
  });

  it('THROWS on a packaged build with a broken config (fail closed, never prod)', async () => {
    writeBuildConfig('{ not json');
    const buildKind = await freshBuildKind();
    expect(() => buildKind()).toThrow(/not valid JSON/i);
  });

  it('resolves the configured kind from a well-formed packaged config', async () => {
    writeBuildConfig(JSON.stringify({ buildKind: 'preview' }));
    const buildKind = await freshBuildKind();
    expect(buildKind()).toBe('preview');
  });

  it('treats an unpackaged build as dev', async () => {
    appState.isPackaged = false;
    const buildKind = await freshBuildKind();
    expect(buildKind()).toBe('dev');
  });
});

describe('coworkHome development override', () => {
  async function freshCoworkHome() {
    vi.resetModules();
    const mod = await import('./cowork-home');
    return mod.coworkHome;
  }

  it('uses an absolute disposable home for an unpackaged app', async () => {
    appState.isPackaged = false;
    process.env.COWORK_DEV_HOME = path.join(resourcesDir, 'isolated-home');
    const coworkHome = await freshCoworkHome();

    expect(coworkHome()).toBe(path.normalize(process.env.COWORK_DEV_HOME));
  });

  it('keeps the Electron data folder (and with it the single-instance lock) in the dev home', async () => {
    appState.isPackaged = false;
    process.env.COWORK_DEV_HOME = path.join(resourcesDir, 'isolated-home');
    vi.resetModules();
    const { devUserDataDir } = await import('./cowork-home');
    expect(devUserDataDir(false)).toBe(path.join(path.normalize(process.env.COWORK_DEV_HOME), 'electron'));
    // --user-data-dir wins; no dev home, or a packaged build, changes nothing.
    expect(devUserDataDir(true)).toBeNull();
    delete process.env.COWORK_DEV_HOME;
    expect(devUserDataDir(false)).toBeNull();
    appState.isPackaged = true;
    process.env.COWORK_DEV_HOME = path.join(resourcesDir, 'isolated-home');
    expect(devUserDataDir(false)).toBeNull();
  });

  it('rejects a relative override', async () => {
    appState.isPackaged = false;
    process.env.COWORK_DEV_HOME = 'relative-home';
    const coworkHome = await freshCoworkHome();

    expect(() => coworkHome()).toThrow(/must be an absolute path/i);
  });

  it('ignores the override in packaged applications', async () => {
    appState.isPackaged = true;
    process.env.COWORK_DEV_HOME = path.join(resourcesDir, 'must-not-be-used');
    writeBuildConfig(JSON.stringify({ buildKind: 'preview' }));
    const coworkHome = await freshCoworkHome();

    expect(coworkHome()).not.toBe(path.normalize(process.env.COWORK_DEV_HOME));
    expect(coworkHome()).toBe(path.join(os.homedir(), '.cowork-preview'));
  });
});

describe('readBuildConfigKind (present-but-broken config must fail closed)', () => {
  // Re-review boundary: distinguish an ABSENT config (legacy release → prod)
  // from a PRESENT but broken one (mispackaged build → fail closed, never prod).
  it('returns undefined when there is no build-config.json (legacy → prod)', () => {
    // beforeEach points resourcesPath at a fresh empty dir, so no file exists.
    expect(readBuildConfigKind()).toBeUndefined();
  });

  it('returns the raw kind when present and well-formed (validation is the caller’s job)', () => {
    writeBuildConfig(JSON.stringify({ buildKind: 'stable' }));
    expect(readBuildConfigKind()).toBe('stable');
  });

  it('THROWS on a present but malformed (non-JSON) config', () => {
    writeBuildConfig('{ not json');
    expect(() => readBuildConfigKind()).toThrow(/not valid JSON/i);
  });

  it('THROWS on a present config with no buildKind key', () => {
    writeBuildConfig(JSON.stringify({ somethingElse: true }));
    expect(() => readBuildConfigKind()).toThrow(/no buildKind/i);
  });

  it('THROWS on a present config with an empty/whitespace buildKind', () => {
    writeBuildConfig(JSON.stringify({ buildKind: '   ' }));
    expect(() => readBuildConfigKind()).toThrow(/no buildKind/i);
  });
});

describe('migrateLegacyHomeInto (legacy ~/.anton seeding is PROD-ONLY)', () => {
  // ~/.anton predates the channel split, so its .env / state.json are prod-era
  // by definition (prod-minted MindsHub credentials, prod ANTON_MINDS_URL).
  // Seeding a non-prod channel's fresh home with it would leak prod
  // credentials/URLs into an isolated channel — the review-flagged gap.
  let root: string;
  let legacyHome: string;
  let home: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-legacy-test-'));
    legacyHome = path.join(root, '.anton');
    home = path.join(root, '.cowork-x');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function seedLegacy(): void {
    fs.mkdirSync(path.join(legacyHome, 'cowork'), { recursive: true });
    fs.writeFileSync(path.join(legacyHome, '.env'), 'ANTON_MINDS_URL=prod');
    fs.writeFileSync(path.join(legacyHome, 'cowork', 'state.json'), '{"from":"legacy"}');
  }

  it('prod: copies legacy .env and state.json into an empty home', async () => {
    seedLegacy();

    await migrateLegacyHomeInto('prod', home, legacyHome);

    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
    expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
  });

  it('prod: never overwrites files already present in the home', async () => {
    seedLegacy();
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, '.env'), 'ANTON_MINDS_URL=current');

    await migrateLegacyHomeInto('prod', home, legacyHome);

    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=current');
    // The absent file is still filled in.
    expect(fs.existsSync(path.join(home, 'state.json'))).toBe(true);
  });

  it.each(['dev', 'preview', 'stable'] as const)(
    '%s: creates the home dir but copies NOTHING from the legacy home',
    async (kind) => {
      seedLegacy();

      await migrateLegacyHomeInto(kind, home, legacyHome);

      expect(fs.existsSync(home)).toBe(true); // dir still ensured for every kind
      expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
      expect(fs.existsSync(path.join(home, 'state.json'))).toBe(false);
    },
  );

  it('prod with no legacy files: just ensures the home dir', async () => {
    await migrateLegacyHomeInto('prod', home, legacyHome);

    expect(fs.existsSync(home)).toBe(true);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  const modeOf = (entry: string) => fs.lstatSync(entry).mode & 0o777;

  it.each([0o022, 0o002])('creates a fresh home at 0700 under umask %o', async (mask) => {
    const previous = process.umask(mask);
    try {
      await migrateLegacyHomeInto('stable', home, legacyHome);
    } finally {
      process.umask(previous);
    }
    expect(modeOf(home)).toBe(0o700);
  });

  it('prod: a 0644 legacy .env reaches the home at 0600, and the legacy pair is tightened first', async () => {
    seedLegacy();
    fs.chmodSync(legacyHome, 0o755);
    fs.chmodSync(path.join(legacyHome, '.env'), 0o644);
    fs.chmodSync(path.join(legacyHome, 'cowork', 'state.json'), 0o644);

    fs.mkdirSync(home, { mode: 0o755 });
    fs.chmodSync(home, 0o755);
    await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

    expect(modeOf(home)).toBe(0o700);
    expect(modeOf(path.join(home, '.env'))).toBe(0o600);
    expect(modeOf(path.join(home, 'state.json'))).toBe(0o600);
    expect(modeOf(legacyHome)).toBe(0o700);
    expect(modeOf(path.join(legacyHome, '.env'))).toBe(0o600);
    // The legacy file stays where it is: the anton CLI still reads it.
    expect(fs.readFileSync(path.join(legacyHome, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
  });

  /* A link can lead to a file another account controls, so the import reads
   * only a regular file the user owns. */
  /* anton and cowork-server read the user's own link at ~/.anton/.env. */
  it('prod: imports a legacy .env that is the user’s own link to the user’s own file, and leaves the link target as it is', async () => {
    fs.mkdirSync(path.join(legacyHome, 'cowork'), { recursive: true });
    fs.writeFileSync(path.join(legacyHome, 'cowork', 'state.json'), '{"from":"legacy"}');
    const target = path.join(root, 'real.env');
    fs.writeFileSync(target, 'ANTON_MINDS_URL=prod');
    fs.chmodSync(target, 0o644);
    fs.symlinkSync(target, path.join(legacyHome, '.env'));

    await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
    expect(modeOf(path.join(home, '.env'))).toBe(0o600);
    expect(diagnostics.events).not.toContain('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts');
    expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
    expect(modeOf(target)).toBe(0o644);
  });

  /* Linux's link() makes a second name of a link itself; macOS's of what the link leads to. */
  it.runIf(process.platform === 'linux')('prod: imports no legacy .env that is a link with a second name, says so', async () => {
    fs.mkdirSync(path.join(legacyHome, 'cowork'), { recursive: true });
    fs.writeFileSync(path.join(legacyHome, 'cowork', 'state.json'), '{"from":"legacy"}');
    const target = path.join(root, 'real.env');
    fs.writeFileSync(target, 'ANTON_MINDS_URL=prod');
    const original = path.join(root, 'link');
    fs.symlinkSync(target, original);
    fs.linkSync(original, path.join(legacyHome, '.env'));

    await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(diagnostics.events).toContain('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts');
  });

  /* Another account could write a 0775 ~/.anton under an older build, and
   * the copy would make its .env the user's own private one. */
  it('prod: imports no legacy .env another account owns, and still imports the user’s state.json', async () => {
    seedLegacy();
    fs.chmodSync(legacyHome, 0o775);
    fs.writeFileSync(path.join(legacyHome, '.env'), 'PLANTED_BY=another-account');
    fsControl.anotherAccountOwns = new Set([path.join(legacyHome, '.env')]);

    expect(await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).toBe(legacyHome);

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
    // tightenLegacyHome found it, so the import never reads it.
    expect(diagnostics.events).toContain('private_files_left_a_legacy_env_another_account_owns');
    expect(diagnostics.events).not.toContain('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts');
  });

  it('prod: imports no legacy state.json another account owns, says so, and still imports the user’s .env', async () => {
    seedLegacy();
    fs.writeFileSync(path.join(legacyHome, 'cowork', 'state.json'), '{"provider":"another-account"}');
    fsControl.anotherAccountOwns = new Set([path.join(legacyHome, 'cowork', 'state.json')]);

    await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

    expect(fs.existsSync(path.join(home, 'state.json'))).toBe(false);
    expect(diagnostics.events).toContain('cowork_home_did_not_import_the_legacy_state_json_which_is_a_link_or_another_accounts');
    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
  });

  /* The import's own check judges the .env wherever tightenLegacyHome did
   * not: on Windows, after a failure, or in a folder another account owns,
   * which tightenLegacyHome leaves without looking inside. */
  it('prod: imports no legacy .env another account owns in a folder tightenLegacyHome left alone, and says so', async () => {
    seedLegacy();
    fs.writeFileSync(path.join(legacyHome, '.env'), 'PLANTED_BY=another-account');
    fsControl.anotherAccountOwns = new Set([legacyHome, path.join(legacyHome, '.env')]);

    expect(await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).toBeNull();

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(diagnostics.events).toContain('private_files_left_a_legacy_home_another_account_owns');
    expect(diagnostics.events).toContain('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts');
  });

  /* Running anton with sudo leaves a ~/.anton/.env root owns, and root can
   * already read every file, so in the user's own ~/.anton a .env only root
   * can have made is imported as the user's, as anton and cowork-server read
   * it. One the user can't read is left out, with a warning that gives the
   * command that makes it the user's, and the launch goes on. */
  it('prod: imports a legacy .env root made that the user can read, at 0600, and leaves root’s file as it is', async () => {
    seedLegacy();
    const env = path.join(legacyHome, '.env');
    fs.chmodSync(env, 0o644);
    fsControl.rootOwns = new Set([env]);

    expect(await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).toBe(legacyHome);

    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
    expect(modeOf(path.join(home, '.env'))).toBe(0o600);
    expect(modeOf(env)).toBe(0o644);
    expect(diagnostics.events).not.toContain('private_files_left_a_legacy_env_another_account_owns');
    expect(diagnostics.events).not.toContain('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts');
  });

  /* `sudo` makes files 0644 or 0600, so one its group or others can write is
   * passed over too, as another account may have written it. */
  it.each([
    ['the user can’t read', 0o000],
    ['others can write', 0o666],
    ['its group can write', 0o664],
  ])('prod: imports no legacy .env root made that %s, says how to make it the user’s, and still imports the user’s state.json', async (_case, mode) => {
    seedLegacy();
    const env = path.join(legacyHome, '.env');
    fs.chmodSync(env, mode);
    fsControl.rootOwns = new Set([env]);

    expect(await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).toBe(legacyHome);

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
    expect(modeOf(legacyHome)).toBe(0o700);
    // It names the file, and gives the command that makes ~/.anton the user's.
    expect(diagnostics.calls.filter(([, , event]) => event === 'cowork_home_did_not_import_a_legacy_file_root_owns_that_you_cannot_read')).toEqual([
      ['main.cowork-home', 'WARNING', 'cowork_home_did_not_import_a_legacy_file_root_owns_that_you_cannot_read', expect.stringContaining('sudo chown -R "$USER" ~/.anton/ makes it yours'), { entry: '.env' }],
    ]);
    expect(diagnostics.events).not.toContain('cowork_home_could_not_tighten_the_legacy_home');
  });

  /* Any account can give root's file a second name on macOS, and another
   * account can rename root's file into a folder it owns, so neither counts
   * as one root made in the user's ~/.anton. Nor does root's file anywhere
   * else, such as the legacy cowork/state.json. */
  it.each([
    ['with a second name', (env: string) => fs.linkSync(env, path.join(root, 'second-name'))],
    ['in a folder another account owns', () => fsControl.anotherAccountOwns.add(legacyHome)],
  ])('prod: imports no legacy .env root owns %s, and says so', async (_case, arrange) => {
    seedLegacy();
    const env = path.join(legacyHome, '.env');
    fs.chmodSync(env, 0o664);
    fsControl.rootOwns = new Set([env]);
    arrange(env);

    await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(diagnostics.events).toContain('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts');
  });

  it('prod: imports no legacy state.json root owns, and says so', async () => {
    seedLegacy();
    const state = path.join(legacyHome, 'cowork', 'state.json');
    fsControl.rootOwns = new Set([state]);

    await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

    expect(fs.existsSync(path.join(home, 'state.json'))).toBe(false);
    expect(diagnostics.events).toContain('cowork_home_did_not_import_the_legacy_state_json_which_is_a_link_or_another_accounts');
    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
  });

  /* The import wants a file. A legacy .env that is root's link to a folder,
   * or the user's own link to a file that has moved, leaves the .env out and
   * the rest of the import goes on. */
  it.each([
    ['root’s link to a folder', (env: string) => {
      fs.symlinkSync(fs.mkdtempSync(path.join(root, 'lib-')), env);
      fsControl.rootOwns = new Set([env]);
    }, true],
    ['the user’s own link to nothing', (env: string) => fs.symlinkSync(path.join(root, 'moved.env'), env), false],
  ])('prod: imports the user’s state.json, and no .env, when the legacy .env is %s', async (_case, arrange, warned) => {
    seedLegacy();
    const env = path.join(legacyHome, '.env');
    fs.rmSync(env);
    arrange(env);

    expect(await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).toBe(legacyHome);

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
    expect(diagnostics.events.includes('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts')).toBe(warned);
  });

  /* Root's link that leads nowhere, behind folders no other account can
   * write, is passed over: nothing is read, and the warning says why. */
  it('prod: imports no legacy .env that is root’s link to nothing, and says it leads to no file', async () => {
    seedLegacy();
    const env = path.join(legacyHome, '.env');
    fs.rmSync(env);
    fs.symlinkSync(path.join(root, 'gone.env'), env);
    fsControl.rootOwns = new Set([env]);

    expect(await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).toBe(legacyHome);

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
    expect(diagnostics.calls.filter(([, , event]) => event === 'cowork_home_did_not_import_a_legacy_file_root_owns_that_you_cannot_read').map(([, , , message]) => message)).toEqual([
      '[cowork-home] did not import a legacy file in ~/.anton that root or an administrator owns, as running anton with sudo can leave one, since you can’t read it or what it leads to, its group or others can write it, or it leads to no file; sudo chown -R "$USER" ~/.anton/ makes it yours',
    ]);
  });

  it('a migration that throws midway has still created the home at 0700', async () => {
    // A folder where the legacy .env should be makes the copy throw.
    fs.mkdirSync(path.join(legacyHome, '.env'), { recursive: true });

    await expect(migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).rejects.toThrow();
    expect(modeOf(home)).toBe(0o700);
  });

  it.each(['dev', 'stable', 'preview'] as const)('packaged %s repairs the source without importing it', async (kind) => {
    seedLegacy();
    fs.chmodSync(legacyHome, 0o755);
    fs.chmodSync(path.join(legacyHome, '.env'), 0o644);

    await migrateLegacyHomeInto(kind, home, legacyHome, { platform: 'linux', packaged: true });

    expect(modeOf(legacyHome)).toBe(0o700);
    expect(modeOf(path.join(legacyHome, '.env'))).toBe(0o600);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('unpackaged development leaves the legacy home alone', async () => {
    seedLegacy();
    fs.chmodSync(legacyHome, 0o755);

    expect(await migrateLegacyHomeInto('dev', home, legacyHome, { platform: 'linux' })).toBeNull();

    expect(modeOf(legacyHome)).toBe(0o755);
  });

  it('returns the legacy folder it tightened, for the one-time hard-link cut', async () => {
    seedLegacy();
    expect(await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).toBe(legacyHome);
  });

  it.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'])(
    'prod: imports the legacy .env as an exclusive 0600 copy where a hard link fails with %s',
    async (code) => {
      seedLegacy();
      fs.chmodSync(path.join(legacyHome, '.env'), 0o644);
      fsControl.linkFailCode = code;

      await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

      expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
      expect(modeOf(path.join(home, '.env'))).toBe(0o600);
      expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
      expect(fs.readdirSync(home).sort()).toEqual(['.env', 'state.json']);
    },
  );

  it('retries a full-disk staging write without exposing its partial destination', async () => {
    seedLegacy();
    fsControl.linkFailCode = 'ENOTSUP';
    fsControl.interruptStage = true;
    await expect(migrateLegacyHomeInto('prod', home, legacyHome)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);

    fsControl.interruptStage = false;
    await migrateLegacyHomeInto('prod', home, legacyHome);
    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
  });

  it('publishes the full file on restart with an interrupted staging copy left behind', async () => {
    seedLegacy();
    fsControl.linkFailCode = 'ENOTSUP';
    fs.mkdirSync(home);
    const abandoned = fs.mkdtempSync(path.join(home, '.legacy-copy-'));
    fs.writeFileSync(path.join(abandoned, '.env'), 'abc');

    await migrateLegacyHomeInto('prod', home, legacyHome);

    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_MINDS_URL=prod');
    expect(fs.readFileSync(path.join(abandoned, '.env'), 'utf8')).toBe('abc');
  });

  it('preserves a user file created just before publishing without hard links', async () => {
    seedLegacy();
    fsControl.linkFailCode = 'ENOTSUP';
    fsControl.beforeLink = (target) => {
      if (path.basename(target) === '.env') fs.writeFileSync(target, 'my settings', { flag: 'wx' });
    };

    await migrateLegacyHomeInto('prod', home, legacyHome);

    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('my settings');
    expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{"from":"legacy"}');
  });

  it('prod: still fails on a link error that is no missing hard-link support', async () => {
    seedLegacy();
    fsControl.linkFailCode = 'EIO';

    await expect(migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' })).rejects.toThrow(/EIO/);
    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
  });

  it('prod: sweeps a stale copy folder a crash left holding the plaintext .env, and spares a fresh one', async () => {
    seedLegacy();
    fs.mkdirSync(home, { recursive: true });
    const stale = path.join(home, '.legacy-copy-stale1');
    fs.mkdirSync(stale);
    fs.writeFileSync(path.join(stale, 'copy'), 'ANTON_MINDS_API_KEY=leaked');
    fs.utimesSync(stale, new Date(0), new Date(0));
    const fresh = path.join(home, '.legacy-copy-fresh1');
    fs.mkdirSync(fresh);

    await migrateLegacyHomeInto('prod', home, legacyHome, { platform: 'linux' });

    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});

describe('migrateLegacyHome', () => {
  it('logs a failure rather than swallowing it, and never throws', async () => {
    process.env.COWORK_BUILD_KIND = 'prod-ish';
    vi.resetModules();
    const { migrateLegacyHome } = await import('./cowork-home');

    expect(await migrateLegacyHome()).toBeNull();

    expect(diagnostics.events).toContain('cowork_home_could_not_migrate_the_legacy_home');
  });
});

// The account's own dotenv and provider state live in its own data root, so a
// second account cannot write its provider key into the owning account's file —
// which is where the owner would then import it from on their next sign-in.
describe('the account data root', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-env-root-'));
    process.env.COWORK_DEV_HOME = home;
    appState.isPackaged = false;
  });

  afterEach(() => {
    delete process.env.COWORK_DEV_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  const record = (value: unknown) =>
    fs.writeFileSync(path.join(home, 'active-account.json'), JSON.stringify(value), 'utf-8');
  const claim = (accountId: string) =>
    fs.writeFileSync(path.join(home, '.account'), JSON.stringify({ accountId }), 'utf-8');
  const observeFresh = () =>
    fs.writeFileSync(path.join(home, '.pre-existing-data'), JSON.stringify({ hadData: false }), 'utf-8');

  const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
  const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

  it('is the shared home for the account that owns it', () => {
    observeFresh();
    claim(ACCOUNT_A);
    record({ accountId: ACCOUNT_A, lastAccountId: ACCOUNT_A });
    expect(accountDataRoot()).toBe(home);
    expect(coworkEnvPath()).toBe(path.join(home, '.env'));
    expect(coworkStatePath()).toBe(path.join(home, 'state.json'));
  });

  it('is the account subtree for anyone else', () => {
    observeFresh();
    claim(ACCOUNT_A);
    record({ accountId: ACCOUNT_B, lastAccountId: ACCOUNT_B });
    const own = path.join(home, 'accounts', ACCOUNT_B);
    expect(accountDataRoot()).toBe(own);
    expect(coworkEnvPath()).toBe(path.join(own, '.env'));
    expect(coworkStatePath()).toBe(path.join(own, 'state.json'));
  });

  it('leaves the shared home for a fresh install with nobody signed in', () => {
    observeFresh();
    expect(accountDataRoot()).toBe(home);
  });

  it('does NOT move the identity files, which answer who is signed in', () => {
    // Those cannot be per-account without a bootstrap cycle: the record is what
    // tells us which account root to use in the first place.
    observeFresh();
    claim(ACCOUNT_A);
    record({ accountId: ACCOUNT_B, lastAccountId: ACCOUNT_B });
    expect(coworkHome()).toBe(home);
    expect(accountDataRoot()).not.toBe(home);
  });
});

// Starting fresh puts the SAME account on its own root, and the dotenv that
// carries terms consent is per-account — so without this the answer the person
// just gave is followed by the terms screen, which reads as a sign-out rather
// than a fresh start.
describe('termsConsentToCarry', () => {
  it('carries an accepted answer onto a destination that has none', () => {
    expect(termsConsentToCarry({ ANTON_TERMS_CONSENT: 'true' }, {}))
      .toEqual({ ANTON_TERMS_CONSENT: 'true' });
  });

  it('carries nothing else, however much the disclaimed root held', () => {
    // A fresh root is fresh in every other respect: that is what was asked for.
    expect(termsConsentToCarry(
      {
        ANTON_TERMS_CONSENT: 'true',
        ANTON_MINDS_API_KEY: 'mdb_secret',
        ANTON_PLANNING_PROVIDER: 'minds_cloud',
        COWORK_AUTH_TOKEN: 'not-this-roots-token',
      },
      {},
    )).toEqual({ ANTON_TERMS_CONSENT: 'true' });
  });

  it('leaves a destination that already answered alone', () => {
    expect(termsConsentToCarry({ ANTON_TERMS_CONSENT: 'true' }, { ANTON_TERMS_CONSENT: 'false' }))
      .toEqual({});
  });

  it('carries nothing when the disclaimed root never accepted', () => {
    expect(termsConsentToCarry({}, {})).toEqual({});
    expect(termsConsentToCarry({ ANTON_TERMS_CONSENT: 'false' }, {})).toEqual({});
  });
});

describe('the start-fresh answer', () => {
  it('carries the terms answer before it settles ownership', () => {
    // Pinned mechanically, like the renderer's purge/reload wiring: the carry
    // has to happen while the decision is still being applied, and a handler
    // that dropped the call would look identical from the outside.
    const source = fs.readFileSync(path.join(__dirname, 'app.ts'), 'utf-8');
    const branch = source.slice(source.indexOf('if (!keepExisting) {'));
    expect(branch.indexOf('carryTermsConsentToFreshRoot(home)'))
      .toBeLessThan(branch.indexOf('settleOwnership(home)'));
  });
});
