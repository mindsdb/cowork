/* A per-account root holds that account's database, files, connector vault and
 * dotenv. Another OS user on the machine should not be able to read it, and
 * which OS user can must not depend on whichever code happened to create the
 * home first.
 *
 * Its own file because it needs coworkHome() and the root resolution both under
 * control: calling ensureAccountDataRoot() against an uncontrolled home would
 * mkdir into the developer's real ~/.cowork-*. For the same reason os.homedir()
 * is a temp folder here, so the boot pin's "real homes" are fakes. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const appState = vi.hoisted(() => ({ isPackaged: false }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return appState.isPackaged;
    },
    getPath: () => '',
  },
}));

const diagnostics = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../shared/diagnostics', () => diagnostics);

/* whoami, icacls and PowerShell for the win32 boot cases; nothing else runs a tool. */
const execFile = vi.hoisted(() => vi.fn());
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile,
}));

const fakeHome = vi.hoisted(() => ({ dir: '' }));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const homedir = () => fakeHome.dir || actual.homedir();
  return { ...actual, homedir, default: { ...actual, homedir } };
});

/**
 * Which root the session resolves to; null means the default root.
 *
 * `accountDataHome` is mocked rather than `resolveAccountRoot`, because
 * account-data calls its own resolver internally and an export-level mock never
 * reaches that call.
 */
const accountState = vi.hoisted(() => ({ subdir: null as string | null }));
vi.mock('./account-data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./account-data')>()),
  accountDataHome: (home: string) =>
    (accountState.subdir ? `${home}/accounts/${accountState.subdir}` : home),
}));

/* The home pass, held until a test lets it run, or answered by a test; and
 * each home the Windows list and walk were asked for, in order. */
const pass = vi.hoisted(() => ({
  pinFailure: null as Error | null,
  hold: null as Promise<void> | null,
  answer: null as import('./private-files').OncePassResult | null,
  restricted: [] as string[],
  /* The folders and the platform each ask of the start gate named. */
  gated: [] as { folders: import('./private-files').StartGateFolders; platform: string | undefined }[],
}));
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  return {
    ...actual,
    pinPrivateDir: (...args: Parameters<typeof actual.pinPrivateDir>) => {
      if (pass.pinFailure) throw pass.pinFailure;
      return actual.pinPrivateDir(...args);
    },
    tightenHomeOnce: async (...args: Parameters<typeof actual.tightenHomeOnce>) => {
      if (pass.hold !== null) await pass.hold;
      return pass.answer ?? actual.tightenHomeOnce(...args);
    },
    restrictHomeOutsideProfile: (...args: Parameters<typeof actual.restrictHomeOutsideProfile>) => {
      pass.restricted.push(args[0]);
      return actual.restrictHomeOutsideProfile(...args);
    },
    othersFuseStartRefusal: (...args: Parameters<typeof actual.othersFuseStartRefusal>) => {
      pass.gated.push({ folders: args[0], platform: args[1]?.platform });
      return actual.othersFuseStartRefusal(...args);
    },
  };
});

import { accountDataRoot, coworkHome, ensureAccountDataRoot, makeHomesPrivateAtBoot, migrateLegacyHomeInto, pinPrivateHomes, startGateRefusal, tightenPrivateHomes } from './cowork-home';
import { BUILD_KINDS, CHANNELS } from './channels';
import { HOME_PASS_WAIT_LIMIT_MS, homePassIsHeld, untilHomePassFinishes } from './home-pass-gate';
import { HARD_LINKS_CUT_MARKER, PRIVATE_MODES_MARKER, PrivateFolderError, pinPrivateDir, refusalOfHome, startRefusalOfHome, uiCacheIsHeld } from './private-files';
import { updateEnvFile } from './dotenv-update';
import { ICACLS, POWERSHELL, WHOAMI, ownerReadAnswer, ownerReadPaths, whoamiAnswer, writeSavedList } from '../../tests/helpers/windowsTools';

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-perm-'));
  process.env.COWORK_DEV_HOME = home;
  accountState.subdir = null;
  appState.isPackaged = false;
  pass.hold = null;
  pass.answer = null;
  pass.restricted = [];
  pass.gated = [];
});

afterEach(() => {
  delete process.env.COWORK_DEV_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

const modeOf = (dir: string) => fs.statSync(dir).mode & 0o777;

describe('per-account root permissions', () => {
  it('creates a per-account root readable only by this OS user', () => {
    accountState.subdir = 'second-account';

    const root = ensureAccountDataRoot();

    expect(root).not.toBe(coworkHome());
    expect(root).toBe(accountDataRoot());
    expect(modeOf(root)).toBe(0o700);
  });

  it('pins the mode past a permissive umask on a root that already exists', () => {
    // mkdir's mode argument is masked by the umask and ignored entirely for a
    // directory that is already there, which is why this chmods rather than
    // trusting creation.
    accountState.subdir = 'second-account';
    const root = ensureAccountDataRoot();
    fs.chmodSync(root, 0o755);

    ensureAccountDataRoot();

    expect(modeOf(root)).toBe(0o700);
  });

  it('pins the shared home too, which the account that owns it uses as its root', () => {
    accountState.subdir = null;
    fs.chmodSync(home, 0o755);

    expect(ensureAccountDataRoot()).toBe(coworkHome());
    expect(modeOf(home)).toBe(0o700);
  });
});

/* The boot step: every Cowork home on the computer is owner-only before any
 * sidecar starts. The channel homes below live under a fake os.homedir(). */
describe('the boot pin of every home', () => {
  let userHome: string;
  const channelHomes = BUILD_KINDS.map((kind) => CHANNELS[kind].homeDirName);

  beforeEach(() => {
    userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-user-home-'));
    fakeHome.dir = userHome;
    for (const name of [...channelHomes, '.cowork-poc-x']) {
      fs.mkdirSync(path.join(userHome, name), { mode: 0o755 });
      fs.chmodSync(path.join(userHome, name), 0o755);
    }
  });

  afterEach(() => {
    fakeHome.dir = '';
    fs.rmSync(userHome, { recursive: true, force: true });
  });

  /* The start gate guards every channel's home by its name, there or not,
   * so it looks none up to ask, with the account roots and organization roots
   * in each, and `~/.anton`; with the development override set, only that
   * home, as the boot pin, and `~/.anton`. */
  it('asks the start gate about every channel home and ~/.anton, or the override alone and ~/.anton', () => {
    delete process.env.COWORK_DEV_HOME;
    expect(startGateRefusal({ platform: 'darwin' })).toBeNull();
    process.env.COWORK_DEV_HOME = home;
    // What it answers on Linux depends on this host's mount table; the folders it guards do not.
    startGateRefusal({ platform: 'linux' });

    const anton = path.join(userHome, '.anton');
    expect(pass.gated).toEqual([
      { folders: { homes: channelHomes.map((name) => path.join(userHome, name)), others: [anton] }, platform: 'darwin' },
      { folders: { homes: [path.normalize(home)], others: [anton] }, platform: 'linux' },
    ]);
  });

  it('pins only the override when it is set, leaving the sibling and the channel homes alone', async () => {
    fs.chmodSync(home, 0o755);
    const ownRoot = path.join(home, 'accounts', 'second-account');
    fs.mkdirSync(ownRoot, { recursive: true });
    fs.chmodSync(ownRoot, 0o755);
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x');
    fs.chmodSync(path.join(home, 'cowork.db'), 0o644);
    fs.writeFileSync(path.join(userHome, '.cowork', 'cowork.db'), 'x');
    fs.chmodSync(path.join(userHome, '.cowork', 'cowork.db'), 0o644);

    const pinned = pinPrivateHomes({ platform: 'linux' });
    await tightenPrivateHomes(pinned, { platform: 'linux' });

    expect(pinned).toEqual([path.normalize(home)]);
    expect(modeOf(home)).toBe(0o700);
    expect(modeOf(ownRoot)).toBe(0o700);
    expect(modeOf(path.join(home, 'cowork.db'))).toBe(0o600);
    for (const name of [...channelHomes, '.cowork-poc-x']) expect(modeOf(path.join(userHome, name))).toBe(0o755);
    expect(modeOf(path.join(userHome, '.cowork', 'cowork.db'))).toBe(0o644);
  });

  it('pins each channel home by name without the override, never a look-alike', () => {
    delete process.env.COWORK_DEV_HOME;
    fs.rmSync(path.join(userHome, '.cowork-preview'), { recursive: true });
    const ownRoot = path.join(userHome, '.cowork', 'accounts', 'second-account');
    fs.mkdirSync(ownRoot, { recursive: true });
    fs.chmodSync(ownRoot, 0o755);

    const pinned = pinPrivateHomes({ platform: 'linux' });

    expect(pinned.sort()).toEqual(['.cowork', '.cowork-dev', '.cowork-stable'].map((n) => path.join(userHome, n)).sort());
    for (const name of ['.cowork', '.cowork-dev', '.cowork-stable']) expect(modeOf(path.join(userHome, name))).toBe(0o700);
    expect(modeOf(ownRoot)).toBe(0o700);
    expect(modeOf(path.join(userHome, '.cowork-poc-x'))).toBe(0o755);
    expect(fs.existsSync(path.join(userHome, '.cowork-preview'))).toBe(false);
  });

  it('records a failed pin of a writable active home before any later read or sidecar start', async () => {
    fs.chmodSync(home, 0o777);
    pass.pinFailure = new PrivateFolderError('another-owner', home);
    try {
      expect(pinPrivateHomes({ platform: 'darwin' })).toEqual([]);
    } finally {
      pass.pinFailure = null;
    }
    const refusal = refusalOfHome(home);
    expect(refusal).toMatchObject({ refusal: 'another-owner' });
    expect(startRefusalOfHome(home)).toBe(refusal);
    expect(() => ensureAccountDataRoot()).toThrow(PrivateFolderError);
    expect(modeOf(home)).toBe(0o777);
  });

  it('ignores the override in a packaged app', () => {
    appState.isPackaged = true;

    const pinned = pinPrivateHomes({ platform: 'linux' });

    expect(pinned).not.toContain(path.normalize(home));
    expect(modeOf(path.join(userHome, '.cowork-stable'))).toBe(0o700);
  });

  // Root can open a folder without its read bit, so the pin would not fail.
  it.skipIf(process.getuid?.() === 0)('still returns, and so tightens, a home with an account root that cannot be pinned', async () => {
    fs.chmodSync(home, 0o755);
    const db = path.join(home, 'cowork.db');
    fs.writeFileSync(db, 'x');
    fs.chmodSync(db, 0o644);
    // Without its owner's read bit, the pin's open fails with EACCES.
    const unreadable = path.join(home, 'accounts', 'unreadable');
    fs.mkdirSync(unreadable, { recursive: true });
    fs.chmodSync(unreadable, 0o000);
    try {
      const pinned = pinPrivateHomes({ platform: 'linux' });
      await tightenPrivateHomes(pinned, { platform: 'linux' });

      expect(pinned).toEqual([path.normalize(home)]);
      expect(modeOf(home)).toBe(0o700);
      expect(modeOf(db)).toBe(0o600);
    } finally {
      fs.chmodSync(unreadable, 0o700);
    }
  });

  it('never rejects, so the boot step can start the pass without awaiting it', async () => {
    const getuid = vi.spyOn(process, 'getuid').mockImplementation(() => {
      throw new Error('no user id');
    });
    try {
      await expect(tightenPrivateHomes([home], { platform: 'linux' })).resolves.toBeUndefined();
      expect(getuid).toHaveBeenCalled();
    } finally {
      getuid.mockRestore();
    }
  });

  it('makes no chmod on win32', async () => {
    fs.chmodSync(home, 0o755);
    const pinned = pinPrivateHomes({ platform: 'win32' });
    await tightenPrivateHomes(pinned, { platform: 'win32' });
    expect(modeOf(home)).toBe(0o755);
  });

  /* The sidecar's start waits for the walk's verdict on its home's uv only
   * once the boot step has started on that home, so a home that waits behind
   * another channel's slow first list would let the start run ahead of it. */
  it('gives the current home its Windows list and walk first, whatever its channel’s place among the channels', async () => {
    delete process.env.COWORK_DEV_HOME;
    const kind = process.env.COWORK_BUILD_KIND;
    process.env.COWORK_BUILD_KIND = 'prod';
    vi.resetModules();
    try {
      // A fresh module, so the build kind resolves as prod, the last channel.
      const fresh = await import('./cowork-home');

      await fresh.makeHomesPrivateAtBoot(null, { platform: 'win32', profile: userHome });

      expect(pass.restricted[0]).toBe(path.join(userHome, '.cowork'));
      expect([...pass.restricted].sort()).toEqual(channelHomes.map((name) => path.join(userHome, name)).sort());
    } finally {
      if (kind === undefined) delete process.env.COWORK_BUILD_KIND;
      else process.env.COWORK_BUILD_KIND = kind;
    }
  });
});

/* The boot step app.ts awaits before anything can start a sidecar. */
describe('makeHomesPrivateAtBoot', () => {
  let legacy: string;

  beforeEach(() => {
    legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-legacy-anton-'));
  });

  afterEach(() => {
    fs.rmSync(legacy, { recursive: true, force: true });
  });

  it('resolves with every home pinned, then runs each home’s pass and the legacy hard-link cut in the background', async () => {
    fs.chmodSync(home, 0o755);
    const db = path.join(home, 'cowork.db');
    fs.writeFileSync(db, 'x');
    fs.chmodSync(db, 0o644);
    const memory = path.join(legacy, 'memory.md');
    fs.writeFileSync(memory, 'notes');
    // Group-writable, so even Linux's protected hard links let another account link it.
    fs.chmodSync(memory, 0o664);
    const planted = path.join(home, '..', `${path.basename(legacy)}-planted.md`);
    fs.linkSync(memory, planted);

    try {
      await makeHomesPrivateAtBoot(legacy, { platform: 'linux' });

      expect(modeOf(home)).toBe(0o700);
      await vi.waitFor(() => {
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
        expect(fs.existsSync(path.join(legacy, HARD_LINKS_CUT_MARKER))).toBe(true);
      });
      expect(modeOf(db)).toBe(0o600);
      // The legacy file now has its own 0600 inode; the planted name keeps the old one.
      expect([modeOf(memory), fs.statSync(memory).nlink, fs.readFileSync(memory, 'utf8')]).toEqual([0o600, 1, 'notes']);
      fs.appendFileSync(memory, ', and more');
      expect(fs.readFileSync(planted, 'utf8')).toBe('notes');
    } finally {
      fs.rmSync(planted, { force: true });
    }
  });

  it('cuts no legacy folder when the migration tightened none', async () => {
    await makeHomesPrivateAtBoot(null, { platform: 'linux' });

    await vi.waitFor(() => expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true));
    expect(fs.readdirSync(legacy)).toEqual([]);
  });

  /* The order: on the launch whose home holds no marker, the sidecar starts
   * only once the pass has judged what is there, and a pass that finds
   * entries another account owns refuses the home and names them. */
  describe('the wait it sets for the sidecar’s start', () => {
    let letPassRun: () => void;
    const held = () => {
      pass.hold = new Promise<void>((resolve) => {
        letPassRun = resolve;
      });
    };
    const settled = async (gate: Promise<void>) => {
      let done = false;
      void gate.then(() => {
        done = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      return done;
    };

    it('holds the start until the home’s pass finishes, on a launch whose home holds no marker', async () => {
      held();

      await makeHomesPrivateAtBoot(null, { platform: 'linux' });

      expect(await settled(untilHomePassFinishes())).toBe(false);
      letPassRun();
      await untilHomePassFinishes();
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    });

    it('holds nothing on a later launch, even while a pass runs', async () => {
      await makeHomesPrivateAtBoot(null, { platform: 'linux' });
      await untilHomePassFinishes();
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
      held();

      await makeHomesPrivateAtBoot(null, { platform: 'linux' });

      expect(await settled(untilHomePassFinishes())).toBe(true);
      letPassRun();
    });

    it('lets the start go on after a pass that could not finish, which runs again next launch', async () => {
      pass.answer = { kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: home, code: 'EIO' } };

      await makeHomesPrivateAtBoot(null, { platform: 'linux' });

      expect(await settled(untilHomePassFinishes())).toBe(true);
      expect([refusalOfHome(home), startRefusalOfHome(home)]).toEqual([null, null]);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    it('resolves the wait after a failed pass while keeping the unchecked UI cache unavailable', async () => {
      diagnostics.diagnostic.mockClear();
      let failPass: (err: Error) => void = () => {};
      pass.hold = new Promise<void>((_resolve, reject) => {
        failPass = reject;
      });

      await makeHomesPrivateAtBoot(null, { platform: 'linux' });
      expect(homePassIsHeld()).toBe(true);
      failPass(Object.assign(new Error('read failed'), { code: 'EIO' }));

      await expect(untilHomePassFinishes()).resolves.toBeUndefined();
      expect(uiCacheIsHeld(home)).toBe(true);
      expect(homePassIsHeld()).toBe(false);
      expect([refusalOfHome(home), startRefusalOfHome(home)]).toEqual([null, null]);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      const logged = diagnostics.diagnostic.mock.calls.filter(([, level, event]) => level === 'WARNING' && event === 'cowork_home_could_not_tighten_the_modes_in_a_home');
      expect(logged).toHaveLength(1);
    });

    /* The refusal path a home has at boot: the sidecar's start refuses it
     * from then on (startRefusalOfHome, read by recordedHomeRefusal in
     * server-process.ts). Nothing reads the entries another account owns, so
     * sign-in and settings writes, which pin the home, go on. */
    it('records a home whose pass found entries another account owns, naming them, for the sidecar’s start alone, and its pins and a settings write go on', async () => {
      const entries = [path.join(home, 'theirs'), path.join(home, 'projects', 'theirs.db')];
      const named = { entries, count: 4 };
      pass.answer = { kind: 'refused', refusal: 'another-owner-in-home', entry: entries[0], named };

      await makeHomesPrivateAtBoot(null, { platform: 'linux' });
      await untilHomePassFinishes();

      expect(() => pinPrivateDir(home, { platform: 'linux' })).not.toThrow();
      expect(ensureAccountDataRoot()).toBe(home);
      await updateEnvFile(path.join(ensureAccountDataRoot(), '.env'), () => 'ANTON_TERMS_CONSENT=true\n');
      expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_TERMS_CONSENT=true\n');
      const refusal = new PrivateFolderError('another-owner-in-home', entries[0], { named });
      expect(refusal.message).toContain(`${entries[0]}, ${entries[1]} and 2 more in your Cowork folder`);
      expect(startRefusalOfHome(home)).toEqual(refusal);
      expect(startRefusalOfHome(home)?.message).toBe(refusal.message);
      expect(refusalOfHome(home)).toBeNull();
    });

    /* A pass that met another account's FUSE mount beside the home's name
     * while the home was not there, as one removed after its pin and made
     * again before the record, refuses it with the folder to make. The
     * record keeps those words for the sidecar's start, as each pin's
     * refusal keeps them, rather than saying only to unmount another
     * account's mount that a made folder would let the start pass by. */
    it('records the pass’s refusal of a home beside another account’s FUSE mount with the folder to make, for the sidecar’s start', async () => {
      const top = path.join(path.dirname(home), 'theirs');
      const named = { entries: [top], count: 1, mounts: { entries: [top], count: 1 } };
      pass.answer = { kind: 'refused', refusal: 'others-fuse-mount', entry: top, named, missing: home };

      await tightenPrivateHomes([home], { platform: 'linux' });

      const refusal = new PrivateFolderError('others-fuse-mount', top, { named, missing: home });
      expect(refusal.message).toContain(`make it (mkdir -m 700 ${home})`);
      expect(startRefusalOfHome(home)).toEqual(refusal);
      expect(startRefusalOfHome(home)?.message).toBe(refusal.message);
    });

    /* Base checks a cached bundle before each load, but the window reads it
     * after that check, from a folder an older build left as the umask made it.
     * The window serves its bundled renderer while the hold lasts
     * (homePassIsHeld, read by ui-updater's checkServableSlot). */
    it('holds the OTA UI cache until the home’s pass has removed it, on the launch whose home holds no marker, and keeps it on a later launch', async () => {
      const cache = path.join(home, 'ui-cache', 'current');
      fs.mkdirSync(cache, { recursive: true });
      fs.writeFileSync(path.join(cache, 'index.html'), '<html></html>');
      held();

      await makeHomesPrivateAtBoot(null, { platform: 'linux' });
      expect(homePassIsHeld()).toBe(true);
      expect(uiCacheIsHeld(home)).toBe(true);
      letPassRun();
      await untilHomePassFinishes();
      expect(uiCacheIsHeld(home)).toBe(false);
      expect([homePassIsHeld(), fs.existsSync(path.join(home, 'ui-cache'))]).toEqual([false, false]);

      fs.mkdirSync(cache, { recursive: true });
      fs.writeFileSync(path.join(cache, 'index.html'), '<html></html>');
      await makeHomesPrivateAtBoot(null, { platform: 'linux' });
      await untilHomePassFinishes();
      expect([homePassIsHeld(), fs.existsSync(path.join(cache, 'index.html'))]).toEqual([false, true]);
    });
  });

  /* A home a link moves out of the profile, as onto another drive. Its fake
   * tools: whoami reports the user, PowerShell reports the owners, and the
   * icacls apply answers when the test lets it. */
  describe('on win32, with a home outside the profile', () => {
    const USER = 'S-1-5-21-1-2-3-1001';
    let profile: string;
    let real: string;
    let owners: Record<string, string>;
    let finishApply: (() => void) | null;
    let applyAnswers: 'at-once' | 'when-let';

    beforeEach(() => {
      diagnostics.diagnostic.mockClear();
      profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-profile-')));
      real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-drive-')));
      const linked = path.join(profile, '.cowork-dev');
      fs.symlinkSync(real, linked);
      process.env.COWORK_DEV_HOME = linked;
      owners = {};
      finishApply = null;
      applyAnswers = 'at-once';
      execFile.mockReset().mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        if (cmd === ICACLS && args.includes('/save')) {
          writeSavedList(args, `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`);
          return cb(null);
        }
        if (cmd === ICACLS) {
          if (applyAnswers === 'at-once') return cb(null);
          finishApply = () => cb(null);
          return undefined;
        }
        if (cmd === WHOAMI) return cb(null, whoamiAnswer(USER));
        if (cmd !== POWERSHELL) return cb(new Error(`not a System32 tool: ${cmd}`));
        const paths = ownerReadPaths(opts.env);
        if (paths !== undefined) return cb(null, ownerReadAnswer(paths, (entry) => owners[entry] ?? USER));
        return cb(null, 'True\r\n');
      });
    });

    afterEach(() => {
      vi.useRealTimers();
      fs.rmSync(profile, { recursive: true, force: true });
      fs.rmSync(real, { recursive: true, force: true });
    });

    const applies = () => execFile.mock.calls.filter(([cmd, args]) => cmd === ICACLS && (args as string[]).includes('/restore'));
    const logged = (level: string, event: string) =>
      diagnostics.diagnostic.mock.calls.filter(([logger, seenLevel, seenEvent]) => logger === 'main.cowork-home' && seenLevel === level && seenEvent === event);

    it('gives the home’s real path the owner-only list before it resolves', async () => {
      await makeHomesPrivateAtBoot(null, { platform: 'win32', profile });

      expect(applies()).toEqual([[ICACLS, [path.dirname(real), '/restore', expect.any(String), '/L', '/Q'], expect.anything(), expect.any(Function)]]);
      expect(logged('INFO', 'cowork_home_checked_the_access_lists_of_the_homes_outside_the_profile')).toEqual([
        [expect.anything(), 'INFO', expect.anything(), expect.anything(), { ms: expect.any(Number) }],
      ]);
    });

    it('leaves a home inside the profile to the profile’s own list', async () => {
      process.env.COWORK_DEV_HOME = fs.mkdtempSync(path.join(profile, '.cowork-dev-'));

      await makeHomesPrivateAtBoot(null, { platform: 'win32', profile });

      expect(execFile).not.toHaveBeenCalled();
    });

    it('logs a home another account owns, applies no list, and still resolves', async () => {
      owners[real] = 'S-1-5-21-9-9-9-1002';

      await expect(makeHomesPrivateAtBoot(null, { platform: 'win32', profile })).resolves.toBeUndefined();

      expect(applies()).toEqual([]);
      expect(logged('WARNING', 'cowork_home_could_not_restrict_a_home_outside_the_profile')).toHaveLength(1);
    });

    /* The start, the install check and the OTA UI cache await the wait for
     * the lists and the walk without a catch, so a home whose list can't be
     * applied must resolve that wait too, not only the boot step. */
    it('resolves the wait after a failed list check and retains the refusal', async () => {
      owners[real] = 'S-1-5-21-9-9-9-1002';

      await makeHomesPrivateAtBoot(null, { platform: 'win32', profile });

      await expect(untilHomePassFinishes()).resolves.toBeUndefined();
      expect(homePassIsHeld()).toBe(false);
      expect(startRefusalOfHome(real, { platform: 'win32' })).toMatchObject({ refusal: 'another-owner' });
      expect(applies()).toEqual([]);
      expect(logged('WARNING', 'cowork_home_could_not_restrict_a_home_outside_the_profile')).toHaveLength(1);
    });

    /* POSIX's pin refuses a home another account owns at every write after
     * boot (ensureAccountDataRoot), so Windows' pin refuses one by the boot
     * step's verdict. */
    it('then refuses every pin of that home, as POSIX’s pin refuses a home another account owns', async () => {
      const linked = process.env.COWORK_DEV_HOME!;
      expect(pinPrivateDir(linked, { platform: 'win32' })).toEqual({ ownershipRecorded: true, closedThisRun: false });
      owners[real] = 'S-1-5-21-9-9-9-1002';

      await makeHomesPrivateAtBoot(null, { platform: 'win32', profile });

      expect(() => pinPrivateDir(linked, { platform: 'win32' })).toThrow(new PrivateFolderError('another-owner', real));
    });

    /* The migration runs before the boot step, so it checks the owner of a
     * home outside the profile itself before it imports anything there. */
    describe('the legacy import', () => {
      let legacyHome: string;
      beforeEach(() => {
        legacyHome = path.join(legacy, '.anton');
        fs.mkdirSync(path.join(legacyHome, 'cowork'), { recursive: true });
        fs.writeFileSync(path.join(legacyHome, '.env'), 'ANTON_MINDS_API_KEY=legacy-placeholder');
        fs.writeFileSync(path.join(legacyHome, 'cowork', 'state.json'), '{}');
      });

      it('imports nothing into a home outside the profile another account owns, and refuses it', async () => {
        owners[real] = 'S-1-5-21-9-9-9-1002';

        await expect(migrateLegacyHomeInto('prod', process.env.COWORK_DEV_HOME!, legacyHome, { platform: 'win32', profile })).rejects.toThrow(
          new PrivateFolderError('another-owner', real),
        );

        expect(fs.readdirSync(real)).toEqual([]);
        expect(applies()).toEqual([]);
      });

      it('protects and verifies the destination before staging any credentials', async () => {
        applyAnswers = 'when-let';
        const result = migrateLegacyHomeInto('prod', process.env.COWORK_DEV_HOME!, legacyHome, { platform: 'win32', profile });
        await vi.waitFor(() => expect(finishApply).not.toBeNull());
        expect(fs.readdirSync(real)).toEqual([]);
        finishApply!();
        await result;

        expect(fs.readFileSync(path.join(real, 'state.json'), 'utf8')).toBe('{}');
        expect(applies()).toHaveLength(1);
      });

      it('defers the import if Windows does not confirm the private ACL', async () => {
        const answer = execFile.getMockImplementation()!;
        // The apply saves the list it replaces; the read back after it fails.
        let restored = false;
        execFile.mockImplementation((cmd: string, args: string[], opts: unknown, cb: (err: Error | null) => void) => {
          if (cmd === ICACLS && args.includes('/restore')) restored = true;
          return cmd === ICACLS && args.includes('/save') && restored ? cb(new Error('ACL unavailable')) : answer(cmd, args, opts, cb);
        });
        await expect(migrateLegacyHomeInto('prod', process.env.COWORK_DEV_HOME!, legacyHome, { platform: 'win32', profile })).rejects.toMatchObject({ refusal: 'access-list' });
        expect(fs.readdirSync(real)).toEqual([]);
      });

      /* Where AppLocker blocks PowerShell outright, an owner read rejects. */
      it('leaves out a legacy file whose owner read fails, says so, and still imports the next file', async () => {
        const answer = execFile.getMockImplementation()!;
        execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null) => void) =>
          cmd === POWERSHELL && ownerReadPaths(opts.env)?.includes(path.join(legacyHome, '.env')) ? cb(new Error('powershell.exe was blocked')) : answer(cmd, args, opts, cb));

        await migrateLegacyHomeInto('prod', process.env.COWORK_DEV_HOME!, legacyHome, { platform: 'win32', profile });

        expect(fs.existsSync(path.join(real, '.env'))).toBe(false);
        expect(fs.readFileSync(path.join(real, 'state.json'), 'utf8')).toBe('{}');
        expect(logged('WARNING', 'cowork_home_did_not_import_a_legacy_file_whose_owner_it_could_not_check')).toHaveLength(1);
      });

      /* The profile's list admits only the user, SYSTEM and Administrators. */
      it('reads a legacy file inside the profile with no owner read of its own', async () => {
        const insideProfile = path.join(profile, '.anton');
        fs.mkdirSync(path.join(insideProfile, 'cowork'), { recursive: true });
        fs.writeFileSync(path.join(insideProfile, '.env'), 'ANTON_MINDS_API_KEY=legacy-placeholder');
        fs.writeFileSync(path.join(insideProfile, 'cowork', 'state.json'), '{}');
        const ownerReads: string[][] = [];
        const answer = execFile.getMockImplementation()!;
        execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null) => void) => {
          const paths = cmd === POWERSHELL ? ownerReadPaths(opts.env) : undefined;
          if (paths !== undefined) ownerReads.push(paths);
          return answer(cmd, args, opts, cb);
        });

        await migrateLegacyHomeInto('prod', process.env.COWORK_DEV_HOME!, insideProfile, { platform: 'win32', profile });

        expect(fs.readFileSync(path.join(real, '.env'), 'utf8')).toBe('ANTON_MINDS_API_KEY=legacy-placeholder');
        expect(fs.readFileSync(path.join(real, 'state.json'), 'utf8')).toBe('{}');
        // The home's own owner read, and none for the legacy files.
        expect(ownerReads).toEqual([[real]]);
      });
    });

    it('keeps active-home consumers waiting past ten seconds until the list and owner checks complete', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      applyAnswers = 'when-let';
      let resolved = false;
      const boot = makeHomesPrivateAtBoot(null, { platform: 'win32', profile }).then(() => {
        resolved = true;
      });

      await vi.advanceTimersByTimeAsync(9_999);
      expect(applies()).toHaveLength(1);
      expect(resolved).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(resolved).toBe(false);
      expect(logged('WARNING', 'cowork_home_still_checking_access_lists')).toHaveLength(1);
      expect(fs.readdirSync(real)).toEqual([]);
      // The sidecar's start, the install check and the UI cache wait for the list and the walk.
      expect(homePassIsHeld()).toBe(true);

      finishApply!();
      await boot;
      expect(resolved).toBe(true);
      // The apply records its marker, and the walk of the home its own.
      // The marker shows before its write resolves, so the INFO that follows may still be pending.
      await vi.waitFor(() => {
        expect(fs.readdirSync(real).sort()).toEqual(['.owner-only-list', PRIVATE_MODES_MARKER]);
        expect(logged('INFO', 'cowork_home_checked_the_access_lists_of_the_homes_outside_the_profile')).toHaveLength(1);
      });
      await vi.waitFor(() => expect(homePassIsHeld()).toBe(false));
    });

    it('stops boot and keeps the active home refused after a Windows check times out', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      applyAnswers = 'when-let';
      const boot = makeHomesPrivateAtBoot(null, { platform: 'win32', profile });
      const stopped = expect(boot).rejects.toThrow(/Windows took more than three minutes/);
      await vi.advanceTimersByTimeAsync(HOME_PASS_WAIT_LIMIT_MS);
      await stopped;
      expect(refusalOfHome(real)).toMatchObject({ refusal: 'access-list' });
      expect(fs.readdirSync(real)).toEqual([]);
      finishApply!();
      await vi.waitFor(() => expect(logged('INFO', 'cowork_home_checked_the_access_lists_of_the_homes_outside_the_profile')).toHaveLength(1));
      expect(() => pinPrivateDir(real, { platform: 'win32' })).toThrow(PrivateFolderError);
      expect(startRefusalOfHome(real)).toMatchObject({ refusal: 'access-list' });
    });

    it('holds nothing once the lists are on within the boot wait', async () => {
      await makeHomesPrivateAtBoot(null, { platform: 'win32', profile });
      await Promise.resolve();

      expect(homePassIsHeld()).toBe(false);
    });
  });

  /* The start gate's rule: nothing reads, writes, pins, walks or looks up a
   * Cowork home, an account root or ~/.anton before it, and a refused start
   * returns before any of them. This reads the source of `whenReady`'s body
   * only. What app.ts and the modules it imports do as they load, before
   * `whenReady`, is app.module-load.test.ts's. */
  it('runs after the start gate in app.ts, which is boot’s first step and returns on a refusal before anything touches a home', () => {
    const source = fs.readFileSync(path.join(__dirname, 'app.ts'), 'utf-8');
    const boot = source.slice(source.indexOf('app.whenReady().then(async () => {'));
    const gate = boot.indexOf('if (!passStartGate()) return;');

    expect(gate).toBeGreaterThan(-1);
    // Only log lines and the gate's own comment come before it.
    const before = boot.slice(boot.indexOf('{') + 1, gate).split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('/*') && !line.startsWith('*'));
    expect(before.every((line) => line.startsWith('diagnostic('))).toBe(true);
    for (const later of ['await initTokenStore();', 'await migrateLegacyHome();', 'await makeHomesPrivateAtBoot(', 'observePreExistingData(', 'claimForRecordedIncumbent(', 'sweepStaleQuarantineRoots(', 'applyChannelUvIsolation();', 'setupIPC();', 'createWindow();', 'startServer(']) {
      expect({ later, after: boot.indexOf(later) > gate }).toEqual({ later, after: true });
    }
  });

  it('is awaited in app.ts before the IPC that can start a sidecar is set up, a window opens, or the sidecar starts', () => {
    const source = fs.readFileSync(path.join(__dirname, 'app.ts'), 'utf-8');
    const boot = source.slice(source.indexOf('app.whenReady().then(async () => {'));
    const pin = boot.indexOf('await makeHomesPrivateAtBoot(');

    expect(pin).toBeGreaterThan(-1);
    for (const later of ['setupIPC();', 'createWindow();', 'startServer(']) {
      expect({ later, after: boot.indexOf(later) > pin }).toEqual({ later, after: true });
    }
  });
});
