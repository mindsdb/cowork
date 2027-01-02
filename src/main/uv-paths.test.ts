import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Control the channel/home without pulling in electron (cowork-home imports the
// electron `app`). Only the isolation tests below rely on this; writeUvOverrides
// doesn't touch cowork-home.
const h = vi.hoisted(() => ({ kind: 'stable', home: '/home/u/.cowork-stable' }));
vi.mock('./cowork-home', () => ({
  coworkHome: () => h.home,
  buildKind: () => h.kind,
}));

/* The uv override tests get their own temp folder in place of os.tmpdir(), so
 * they can plant a file at the old fixed name without touching the real one. */
const tmpState = vi.hoisted(() => ({ dir: '' }));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const tmpdir = () => tmpState.dir || actual.tmpdir();
  return { ...actual, tmpdir, default: { ...actual, tmpdir } };
});

import {
  writeUvOverrides,
  getCoworkServerBinary,
  coworkServerBinCandidates,
  coworkUvToolDir,
  coworkUvBinDir,
  applyChannelUvIsolation,
  getEnvPath,
  findOnPath,
  lookUpOnPath,
  pathLookupFromRun,
} from './uv-paths';
import { UV_LOCKS_IN_A_HOME } from './private-files';

describe('writeUvOverrides', () => {
  const overrides = [
    'anton-agent @ git+https://github.com/mindsdb/anton.git@feat/x',
    'other-pkg @ /local/other',
  ];

  beforeEach(() => {
    tmpState.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uv-overrides-test-'));
  });
  afterEach(() => {
    fs.rmSync(tmpState.dir, { recursive: true, force: true });
    tmpState.dir = '';
  });

  it('returns an empty env for no overrides (nothing to force)', () => {
    const result = writeUvOverrides([]);
    expect(result.env).toEqual({});
    expect(() => result.remove()).not.toThrow();
  });

  it('writes the requirement lines to a file and points UV_OVERRIDE at it', () => {
    const { env } = writeUvOverrides(overrides);

    expect(env.UV_OVERRIDE).toBeTruthy();
    const contents = fs.readFileSync(env.UV_OVERRIDE as string, 'utf8');
    expect(contents).toBe(overrides.join('\n') + '\n');
  });

  it('puts the file at 0600 in a fresh 0700 folder, never at the old fixed name', () => {
    // On Linux the shared /tmp lets another account create this name first.
    const oldFixedName = path.join(tmpState.dir, `cowork-uv-override-${process.pid}.txt`);
    fs.writeFileSync(oldFixedName, 'planted by another account\n');

    const result = writeUvOverrides(overrides);

    expect(fs.readFileSync(oldFixedName, 'utf8')).toBe('planted by another account\n');
    const file = result.env.UV_OVERRIDE as string;
    expect(file).not.toBe(oldFixedName);
    expect(path.dirname(path.dirname(file))).toBe(tmpState.dir);
    expect(path.basename(path.dirname(file))).toMatch(/^cowork-uv-/);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('removes its folder once the caller is done with uv', () => {
    const { env, remove } = writeUvOverrides(overrides);
    remove();
    expect(fs.existsSync(path.dirname(env.UV_OVERRIDE as string))).toBe(false);
  });
});

describe('uv-paths — per-channel isolation', () => {
  const EXT = process.platform === 'win32' ? '.exe' : '';

  beforeEach(() => {
    delete process.env.UV_TOOL_DIR;
    delete process.env.UV_TOOL_BIN_DIR;
    h.kind = 'stable';
    h.home = '/home/u/.cowork-stable';
  });
  afterEach(() => {
    delete process.env.UV_TOOL_DIR;
    delete process.env.UV_TOOL_BIN_DIR;
  });

  it('getCoworkServerBinary falls back to ~/.local/bin when no bin dir is set', () => {
    expect(getCoworkServerBinary()).toBe(
      path.join(os.homedir(), '.local', 'bin', `cowork-server${EXT}`),
    );
  });

  it('getCoworkServerBinary honors UV_TOOL_BIN_DIR when set', () => {
    process.env.UV_TOOL_BIN_DIR = '/home/u/.cowork-stable/uv/bin';
    expect(getCoworkServerBinary()).toBe(
      path.join('/home/u/.cowork-stable/uv/bin', `cowork-server${EXT}`),
    );
  });

  it('derives the channel tool/bin dirs under the data home', () => {
    expect(coworkUvToolDir()).toBe(path.join('/home/u/.cowork-stable', 'uv', 'tools'));
    expect(coworkUvBinDir()).toBe(path.join('/home/u/.cowork-stable', 'uv', 'bin'));
  });

  /* The home pass passes over uv's own lock file in this folder of a home's
   * `uv` (`UV_LOCKS_IN_A_HOME` in private-files.ts). */
  it('puts uv’s tool folder where the home pass passes over uv’s lock file', () => {
    expect({ folders: [path.relative(path.join('/home/u/.cowork-stable', 'uv'), coworkUvToolDir())] }).toEqual(UV_LOCKS_IN_A_HOME);
  });

  it('applyChannelUvIsolation is a no-op for prod', () => {
    h.kind = 'prod';
    h.home = '/home/u/.cowork';
    applyChannelUvIsolation();
    expect(process.env.UV_TOOL_DIR).toBeUndefined();
    expect(process.env.UV_TOOL_BIN_DIR).toBeUndefined();
  });

  it('applyChannelUvIsolation sets the env for a non-prod channel', () => {
    applyChannelUvIsolation();
    expect(process.env.UV_TOOL_DIR).toBe(path.join('/home/u/.cowork-stable', 'uv', 'tools'));
    expect(process.env.UV_TOOL_BIN_DIR).toBe(path.join('/home/u/.cowork-stable', 'uv', 'bin'));
  });

  it('applyChannelUvIsolation does not override an explicitly pinned env', () => {
    process.env.UV_TOOL_DIR = '/custom/tools';
    process.env.UV_TOOL_BIN_DIR = '/custom/bin';
    applyChannelUvIsolation();
    expect(process.env.UV_TOOL_DIR).toBe('/custom/tools');
    expect(process.env.UV_TOOL_BIN_DIR).toBe('/custom/bin');
  });

  it('getEnvPath puts the per-channel bin dir first when set', () => {
    process.env.UV_TOOL_BIN_DIR = '/home/u/.cowork-stable/uv/bin';
    expect(getEnvPath().split(path.delimiter)[0]).toBe('/home/u/.cowork-stable/uv/bin');
  });

  it('getEnvPath includes Homebrew/MacPorts/Linuxbrew dirs on non-Windows', () => {
    // The actual mechanism of the bug: findUv() already knew about Homebrew,
    // but getEnvPath() — the PATH handed to the spawned cowork-server child,
    // and everything IT spawns — didn't, so a subprocess's own PATH search
    // (e.g. anton's shutil.which("uv")) missed it even when findUv() wouldn't.
    if (process.platform === 'win32') return;
    const parts = getEnvPath().split(path.delimiter);
    expect(parts).toContain('/opt/homebrew/bin');
    expect(parts).toContain('/usr/local/bin');
    expect(parts).toContain('/opt/local/bin');
    expect(parts).toContain('/home/linuxbrew/.linuxbrew/bin');
  });

  it('getEnvPath puts the inherited PATH ahead of the hardcoded package-manager dirs', () => {
    // A user who orders their own tools (pyenv shims, a system python3) ahead
    // of Homebrew in their real PATH must see that SAME ordering inside
    // cowork-server and everything it spawns — the hardcoded dirs are a
    // fallback for when nothing else provides the binary, not an override.
    if (process.platform === 'win32') return;
    const original = process.env.PATH;
    process.env.PATH = '/custom/pyenv/shims';
    try {
      const parts = getEnvPath().split(path.delimiter);
      const userIdx = parts.indexOf('/custom/pyenv/shims');
      const homebrewIdx = parts.indexOf('/opt/homebrew/bin');
      expect(userIdx).toBeGreaterThanOrEqual(0);
      expect(homebrewIdx).toBeGreaterThan(userIdx);
    } finally {
      process.env.PATH = original;
    }
  });
});

describe('coworkServerBinCandidates — global Windows fallback is prod-only', () => {
  const LOCALAPPDATA = 'C:\\Users\\u\\AppData\\Local';

  beforeEach(() => {
    delete process.env.UV_TOOL_BIN_DIR;
    h.kind = 'stable';
    h.home = '/home/u/.cowork-stable';
  });
  afterEach(() => {
    delete process.env.UV_TOOL_BIN_DIR;
  });

  it('prod on win32 keeps the legacy %LOCALAPPDATA%\\bin fallback', () => {
    h.kind = 'prod';
    expect(coworkServerBinCandidates('win32', LOCALAPPDATA)).toEqual([
      getCoworkServerBinary(),
      path.join(LOCALAPPDATA, 'bin', 'cowork-server.exe'),
    ]);
  });

  it('a non-prod channel on win32 gets NO global fallback (would adopt another channel\'s binary)', () => {
    expect(coworkServerBinCandidates('win32', LOCALAPPDATA)).toEqual([getCoworkServerBinary()]);
  });

  it('prod off win32 / without LOCALAPPDATA → only the primary binary path', () => {
    h.kind = 'prod';
    expect(coworkServerBinCandidates('darwin', LOCALAPPDATA)).toEqual([getCoworkServerBinary()]);
    expect(coworkServerBinCandidates('win32', undefined)).toEqual([getCoworkServerBinary()]);
  });

  it('the primary candidate honors the per-channel UV_TOOL_BIN_DIR', () => {
    process.env.UV_TOOL_BIN_DIR = '/home/u/.cowork-stable/uv/bin';
    expect(coworkServerBinCandidates('win32', LOCALAPPDATA)[0]).toBe(
      path.join('/home/u/.cowork-stable/uv/bin', process.platform === 'win32' ? 'cowork-server.exe' : 'cowork-server'),
    );
  });
});

// Regression coverage for switching the POSIX lookup off the separate
// `which` binary (not guaranteed present on a minimal Debian install) onto
// the `command -v` shell builtin. Runs against the real shell rather than a
// mocked execFile so it actually exercises the fix; skipped on win32, which
// takes the unchanged `where`-based branch and has no /bin/sh.
describe.skipIf(process.platform === 'win32')('findOnPath — POSIX lookup', () => {
  it('resolves a command that exists on PATH', async () => {
    const resolved = await findOnPath('ls');
    expect(resolved).toBeTruthy();
  });

  it('resolves to null for a command that does not exist anywhere on PATH', async () => {
    const resolved = await findOnPath('this-command-does-not-exist-anywhere-xyz');
    expect(resolved).toBeNull();
  });

  it('looks up the command literally rather than interpolating it into the shell script', async () => {
    // If the argument were ever string-interpolated into the `-c` script,
    // this would execute `echo pwned` as a side effect instead of failing
    // a lookup for a nonsense command name.
    const resolved = await findOnPath('ls; echo pwned');
    expect(resolved).toBeNull();
  });

  it('tells a command that is found from one that is not on PATH', async () => {
    expect(await lookUpOnPath('ls')).toMatchObject({ kind: 'found' });
    expect(await lookUpOnPath('this-command-does-not-exist-anywhere-xyz')).toEqual({ kind: 'not_found' });
  });
});

describe('pathLookupFromRun', () => {
  it('reads the first line of a finished lookup as the location', () => {
    expect(pathLookupFromRun(null, '/usr/bin/ls\n/bin/ls\n')).toEqual({ kind: 'found', path: '/usr/bin/ls' });
  });

  it('reads a lookup that exited non-zero, or printed nothing, as not on PATH', () => {
    expect(pathLookupFromRun(Object.assign(new Error('Command failed'), { code: 1 }), '')).toEqual({ kind: 'not_found' });
    expect(pathLookupFromRun(null, '\n')).toEqual({ kind: 'not_found' });
  });

  it.each([
    ['EAGAIN', Object.assign(new Error('spawn /bin/sh EAGAIN'), { code: 'EAGAIN', errno: -35, syscall: 'spawn /bin/sh' })],
    ['EMFILE', Object.assign(new Error('spawn /bin/sh EMFILE'), { code: 'EMFILE', errno: -24, syscall: 'spawn /bin/sh' })],
    ['a signal', Object.assign(new Error('Command failed'), { code: null, killed: true, signal: 'SIGKILL' })],
  ])('reads a lookup that never ran to its end (%s) as failed, not as not on PATH', (_label, err) => {
    expect(pathLookupFromRun(err, '')).toEqual({ kind: 'failed' });
  });
});
