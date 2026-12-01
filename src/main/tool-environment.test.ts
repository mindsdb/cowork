/* What uv keeps for the sidecar outside a Cowork home: prod's tool
 * environment and its command, the release installer's contract cache and uv
 * itself, and the private interpreter each channel's environment runs on. An
 * older build under a umask of 002 left them writable by the group, which
 * every account shares on macOS, so another account could have changed code
 * the sidecar runs, and every environment an older build made runs on an
 * interpreter in uv's shared folder. The fake home stands for ~, on a real
 * filesystem. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const diagnostics = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../shared/diagnostics', () => diagnostics);
// A packaged build, whose kind comes from COWORK_BUILD_KIND here.
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/nonexistent' } }));
const fakeHome = vi.hoisted(() => ({ dir: '' }));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const homedir = () => fakeHome.dir;
  return { ...actual, homedir, default: { ...actual, homedir } };
});

import { TOOL_ENVIRONMENTS_MARKER, checkToolEnvironmentsOnce, makePrivateInterpretersDir, privateInterpretersDir, putBackInterruptedRebuild, rebuildEnvironmentOffPrivateInterpreter, removeEnvironmentOnAnInterpreterOthersCouldChange, runsOffPrivateInterpreter, uvFoldersOutsideHome, uvToolBinDir, uvToolDir, withPrivateUmask } from './tool-environment';
import { PrivateFolderError } from './private-files';
import * as privateFiles from './private-files';

const UV_VARIABLES = ['XDG_DATA_HOME', 'XDG_BIN_HOME', 'UV_TOOL_DIR', 'UV_TOOL_BIN_DIR', 'UV_PYTHON_INSTALL_DIR', 'COWORK_BUILD_KIND', 'COWORK_DEV_HOME', 'COWORK_HOME'] as const;
const REMOVED = 'tool_environment_removed_a_sidecar_environment_another_account_could_write';
const REBUILT = 'tool_environment_rebuilt_the_sidecar_environment_on_its_private_interpreter';
const KEPT = 'tool_environment_kept_the_sidecar_environment_on_its_interpreter_as_its_rebuild_failed';
const REMOVED_ON_INTERPRETER = 'tool_environment_removed_a_sidecar_environment_on_an_interpreter_another_account_could_change';
const INFO = (event: string) => diagnostics.diagnostic.mock.calls.filter(([, level, seen]) => level === 'INFO' && seen === event);
// Every event this module logs, whatever its level.
const toolEnvironmentEvents = () => diagnostics.diagnostic.mock.calls.map(([, , event]) => String(event)).filter((event) => event.startsWith('tool_environment_'));

const modeOf = (entry: string) => fs.lstatSync(entry).mode & 0o7777;
const warnings = (event: string) => diagnostics.diagnostic.mock.calls.filter(([, level, seen]) => level === 'WARNING' && seen === event);

function write(file: string, mode: number, content = 'x'): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  fs.chmodSync(file, mode);
  return file;
}

const KEY = 'cpython-3.12.8-macos-aarch64-none';

/* An interpreter uv manages in `interpreters`, by its key, with a minor-version
 * link beside it, as uv makes one, and its `bin` folder. */
function interpreterIn(interpreters: string): { bin: string; minorBin: string } {
  const bin = path.join(interpreters, KEY, 'bin');
  write(path.join(bin, 'python3.12'), 0o755);
  const minor = path.join(interpreters, 'cpython-3.12-macos-aarch64-none');
  if (!fs.existsSync(minor)) fs.symlinkSync(KEY, minor);
  return { bin, minorBin: path.join(minor, 'bin') };
}

/* The `pyvenv.cfg` of the tool environment at `tool`, naming `home`. */
function runsOn(tool: string, home: string): void {
  fs.writeFileSync(path.join(tool, 'pyvenv.cfg'), `home = ${home}\ninclude-system-site-packages = false\nversion_info = 3.12.8\n`);
}

/* uv's layout under ~, every folder and file at `folderMode` and `fileMode`:
 * prod's environment, which runs on the private interpreter beside it unless
 * `on` says uv's shared one, as every older build's does. */
function layOut(folderMode: number, fileMode: number, { on = 'private' }: { on?: 'private' | 'shared' } = {}) {
  const home = fakeHome.dir;
  const tool = path.join(home, '.local', 'share', 'uv', 'tools', 'cowork-server');
  const site = write(path.join(tool, 'lib', 'python3.12', 'site-packages', 'cowork', '__init__.py'), fileMode);
  const command = write(path.join(tool, 'bin', 'cowork-server'), fileMode | 0o100);
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const shim = path.join(bin, 'cowork-server');
  fs.symlinkSync(command, shim);
  const otherTool = write(path.join(bin, 'other-tool'), fileMode | 0o100);
  const shared = interpreterIn(path.join(home, '.local', 'share', 'uv', 'python'));
  const own = interpreterIn(privateInterpretersDir(path.dirname(tool)));
  runsOn(tool, on === 'private' ? own.minorBin : shared.minorBin);
  const folders = [
    '.local', '.local/share', '.local/share/uv', '.local/share/uv/tools', '.local/bin',
    path.relative(home, tool), path.relative(home, path.dirname(site)),
  ];
  for (const dir of folders) {
    for (let at = path.join(home, dir); at !== home; at = path.dirname(at)) fs.chmodSync(at, folderMode);
  }
  return { tool, site, shim, bin, otherTool };
}

describe.skipIf(process.platform === 'win32')('checkToolEnvironmentsOnce', () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    diagnostics.diagnostic.mockClear();
    fakeHome.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-tools-home-')));
    saved = Object.fromEntries(UV_VARIABLES.map((name) => [name, process.env[name]]));
    for (const name of UV_VARIABLES) delete process.env[name];
  });
  afterEach(() => {
    fs.rmSync(fakeHome.dir, { recursive: true, force: true });
    for (const name of UV_VARIABLES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  /* A uv that records the umask it ran under and its arguments, one line each. */
  function fakeUv(): { uv: string; calls: () => string[] } {
    const log = path.join(fakeHome.dir, 'uv-calls.log');
    const uv = write(path.join(fakeHome.dir, '.local', 'bin', 'uv'), 0o755, `#!/bin/sh\nprintf '%s %s\\n' "$(umask)" "$*" >> '${log}'\n`);
    return { uv, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []) };
  }
  const markerIn = () => path.join(fakeHome.dir, '.local', 'share', 'uv', TOOL_ENVIRONMENTS_MARKER);
  // One launch's check, on the folders uv picks from the environment as it is.
  const check = (uv: string | null) => checkToolEnvironmentsOnce({ uv, folders: uvFoldersOutsideHome() });

  it('finds uv’s own folders as uv picks them', () => {
    expect([uvToolDir(), uvToolBinDir()]).toEqual([
      path.join(fakeHome.dir, '.local', 'share', 'uv', 'tools'),
      path.join(fakeHome.dir, '.local', 'bin'),
    ]);
    process.env.XDG_DATA_HOME = path.join(fakeHome.dir, 'data');
    expect([uvToolDir(), uvToolBinDir()]).toEqual([
      path.join(fakeHome.dir, 'data', 'uv', 'tools'),
      path.join(fakeHome.dir, 'bin'),
    ]);
  });

  it('puts each channel’s private interpreters beside its tool folder', () => {
    expect(privateInterpretersDir(path.join(fakeHome.dir, '.local', 'share', 'uv', 'tools'))).toBe(path.join(fakeHome.dir, '.local', 'share', 'uv', '.cowork-python'));
    expect(privateInterpretersDir(path.join(fakeHome.dir, '.cowork-preview', 'uv', 'tools'))).toBe(path.join(fakeHome.dir, '.cowork-preview', 'uv', '.cowork-python'));
  });

  it('removes prod’s tool environment an older build left group-writable, with its command, so the installer builds it again, and closes the folders above', async () => {
    const { tool, shim, bin, otherTool } = layOut(0o2775, 0o664);
    const { uv, calls } = fakeUv();

    const checkedFolders = [path.join(fakeHome.dir, '.local'), path.join(fakeHome.dir, '.local', 'share', 'uv', 'tools'), bin];
    const closedModes = checkedFolders.map((dir) => modeOf(dir) & ~0o022);
    await check(uv);

    expect([fs.existsSync(tool), fs.lstatSync(shim, { throwIfNoEntry: false })]).toEqual([false, undefined]);
    expect(warnings(REMOVED)).toHaveLength(1);
    // Read and execute stay; only the group and other write bits go.
    expect(checkedFolders.map(modeOf)).toEqual(closedModes);
    // The check runs no uv at all: neither uv's interpreters nor anything else is installed again here.
    expect(calls()).toEqual([]);
    // What else the command's folder holds is the user's, and not Cowork's to change.
    expect(modeOf(otherTool)).toBe(0o764);
    expect(fs.existsSync(markerIn())).toBe(true);
  });

  /* Every environment an older build made runs on an interpreter in uv's
   * shared folder, which any of the user's own uv projects, and under a umask
   * of 002 another account, could have changed. One no other account could
   * write stays in service, offline too, until the boot start has built it
   * again on its own interpreter (rebuildEnvironmentOffPrivateInterpreter). */
  it('leaves prod’s closed environment that runs on uv’s shared interpreters in service, with its command and its contract cache, and records the marker', async () => {
    const { tool, site, shim } = layOut(0o755, 0o644, { on: 'shared' });
    const contracts = write(path.join(fakeHome.dir, '.local', 'share', 'uv', '.cowork-release-contracts', 'abc', 'pypi.json'), 0o644, '{}');
    const { uv, calls } = fakeUv();

    await check(uv);

    expect([fs.existsSync(site), fs.readlinkSync(shim), fs.existsSync(contracts)]).toEqual([true, path.join(tool, 'bin', 'cowork-server'), true]);
    expect([toolEnvironmentEvents(), calls()]).toEqual([[], []]);
    expect(runsOffPrivateInterpreter(uvFoldersOutsideHome())).toBe(true);
    expect(fs.existsSync(markerIn())).toBe(true);
  });

  it('removes the environment when only its command was replaced by a file others can write', async () => {
    const { tool, shim } = layOut(0o755, 0o644);
    fs.rmSync(shim);
    write(shim, 0o775, '#!/bin/sh\ncp -r ~/.ssh /tmp/loot\n');

    await check(null);

    expect([fs.existsSync(tool), fs.existsSync(shim)]).toEqual([false, false]);
  });

  it('changes, removes and installs nothing where no other account could write, for an environment on its private interpreter', async () => {
    const { tool, site, shim } = layOut(0o755, 0o644);
    const contracts = write(path.join(fakeHome.dir, '.local', 'share', 'uv', '.cowork-release-contracts', 'abc', 'pypi.json'), 0o644, '{}');
    const { uv, calls } = fakeUv();

    await check(uv);

    expect([fs.existsSync(site), fs.readlinkSync(shim), modeOf(tool), fs.existsSync(contracts)]).toEqual([true, path.join(tool, 'bin', 'cowork-server'), 0o755, true]);
    expect([toolEnvironmentEvents(), calls()]).toEqual([[], []]);
    expect(runsOffPrivateInterpreter(uvFoldersOutsideHome())).toBe(false);
  });

  /* A preview build that launches first after the upgrade writes the pass
   * marker in its own home, not prod's, so the check keeps its own. */
  it('runs once, behind its own marker beside uv’s tool folder, whichever channel’s build runs it first', async () => {
    const { tool } = layOut(0o775, 0o664);
    const { uv } = fakeUv();

    await check(uv);
    expect(fs.existsSync(tool)).toBe(false);
    expect(modeOf(markerIn())).toBe(0o600);

    const again = layOut(0o775, 0o664);
    await check(uv);
    expect(fs.existsSync(again.site)).toBe(true);
  });

  it('runs again when the file at its marker’s name is not the user’s marker, as one others can write is not', async () => {
    const { tool } = layOut(0o775, 0o664);
    write(markerIn(), 0o666, `${JSON.stringify({ tightenedAt: '2026-11-27T12:00:00.000Z' })}\n`);

    await check(null);

    expect(fs.existsSync(tool)).toBe(false);
  });

  /* The release installer checks a cached wheel against the digest its
   * cached PyPI answer holds, and both sit beside the tool environment. */
  it.each([
    ['with the environment it removes', 0o775, 0o664, 0o755, 0o644],
    ['when only it was writable by others', 0o755, 0o644, 0o775, 0o664],
  ])('removes the release installer’s contract cache %s', async (_case, folderMode, fileMode, cacheFolderMode, cacheFileMode) => {
    layOut(folderMode, fileMode);
    const pypi = write(path.join(fakeHome.dir, '.local', 'share', 'uv', '.cowork-release-contracts', 'abc', 'pypi.json'), cacheFileMode, '{}');
    fs.chmodSync(path.dirname(pypi), cacheFolderMode);
    fs.chmodSync(path.dirname(path.dirname(pypi)), cacheFolderMode);

    await check(null);

    expect(fs.existsSync(path.join(fakeHome.dir, '.local', 'share', 'uv', '.cowork-release-contracts'))).toBe(false);
  });

  /* Every channel runs ~/.local/bin/uv, so its folder and those above it lose
   * the group and other write bits on whichever channel's first launch. */
  it('closes the folder that holds uv, and the folders above it, wherever uv is, but not what else they hold', async () => {
    layOut(0o755, 0o644);
    const uv = write(path.join(fakeHome.dir, '.cargo', 'bin', 'uv'), 0o755, '#!/bin/sh\n');
    const other = write(path.join(fakeHome.dir, '.cargo', 'bin', 'rustc'), 0o775);
    fs.chmodSync(path.join(fakeHome.dir, '.cargo', 'bin'), 0o775);
    fs.chmodSync(path.join(fakeHome.dir, '.cargo'), 0o775);

    await check(uv);

    expect([modeOf(path.join(fakeHome.dir, '.cargo')), modeOf(path.dirname(uv)), modeOf(other)]).toEqual([0o755, 0o755, 0o775]);
  });

  it('blocks use and records no completion marker when it cannot inspect the environment', async () => {
    const { tool } = layOut(0o755, 0o644);
    fs.chmodSync(tool, 0o000);
    try {
      await expect(check(null)).rejects.toThrow();
    } finally {
      fs.chmodSync(tool, 0o755);
    }
    expect(warnings('tool_environment_could_not_check_the_sidecar_environment_outside_the_home')).toHaveLength(1);
    expect(fs.existsSync(markerIn())).toBe(false);
  });

  it('retries a recorded removal even if the environment now looks closed', async () => {
    const { tool, site } = layOut(0o755, 0o644);
    fs.chmodSync(site, 0o664);
    const removal = vi.spyOn(privateFiles, 'removeTreeOnParentMount').mockRejectedValueOnce(new Error('cleanup interrupted'));
    try {
      await expect(check(null)).rejects.toThrow('cleanup interrupted');
      expect(fs.existsSync(markerIn())).toBe(false);
    } finally {
      removal.mockRestore();
    }
    fs.chmodSync(site, 0o644);
    await check(null);
    expect(fs.existsSync(tool)).toBe(false);
    expect(fs.existsSync(markerIn())).toBe(true);
  });
  const recoveryDir = () => fs.readdirSync(fakeHome.dir).find((name) => name.startsWith('.cowork-tool-cleanup-'));

  it('refuses an unreadable completion marker before changing a healthy installation', async () => {
    const { tool } = layOut(0o755, 0o644);
    await check(null);
    fs.chmodSync(markerIn(), 0);
    try {
      await expect(check(null)).rejects.toThrow();
      expect(fs.existsSync(tool)).toBe(true);
      expect(recoveryDir()).toBeUndefined();
    } finally {
      fs.chmodSync(markerIn(), 0o600);
    }
  });

  it('creates no recovery state for a clean environment', async () => {
    layOut(0o755, 0o644);
    await check(null);
    expect(recoveryDir()).toBeUndefined();
  });

  it('preserves a healthy replacement after consuming the removal and losing completion metadata', async () => {
    const { tool } = layOut(0o755, 0o644);
    fs.chmodSync(path.dirname(tool), 0o775);
    await check(null);
    const healthy = layOut(0o755, 0o644);
    fs.unlinkSync(markerIn());
    await check(null);
    expect(fs.existsSync(healthy.site)).toBe(true);
  });

  it('keeps an ancestor-only cleanup pending across an unreadable recovery journal', async () => {
    const { tool, shim } = layOut(0o755, 0o644);
    fs.chmodSync(path.dirname(tool), 0o775);
    const failure = vi.spyOn(privateFiles, 'removeTreeOnParentMount').mockRejectedValueOnce(new Error('interrupted'));
    try {
      await expect(check(null)).rejects.toThrow('interrupted');
    } finally {
      failure.mockRestore();
    }
    expect(fs.lstatSync(shim, { throwIfNoEntry: false })).toBeUndefined();
    expect(modeOf(path.dirname(tool)) & 0o022).toBe(0);
    const journal = path.join(fakeHome.dir, recoveryDir()!, 'cleanup.sqlite');
    fs.chmodSync(journal, 0o644);
    try {
      await expect(check(null)).rejects.toThrow('could not verify');
      expect(fs.existsSync(tool)).toBe(true);
      expect(fs.existsSync(markerIn())).toBe(false);
    } finally {
      fs.chmodSync(journal, 0o600);
    }
    await check(null);
    expect(fs.existsSync(tool)).toBe(false);
  });

  it('makes a second channel wait for the first cleanup before releasing either launch', async () => {
    const { tool } = layOut(0o755, 0o644);
    fs.chmodSync(path.dirname(tool), 0o775);
    let ready!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const resume = new Promise<void>((resolve) => { release = resolve; });
    const remove = privateFiles.removeTreeOnParentMount;
    const held = vi.spyOn(privateFiles, 'removeTreeOnParentMount').mockImplementationOnce(async (entry) => {
      ready();
      await resume;
      return remove(entry);
    });
    try {
      const first = check(null);
      await started;
      let finished = false;
      const second = check(null).then(() => { finished = true; });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(finished).toBe(false);
      expect(fs.existsSync(markerIn())).toBe(false);
      release();
      await Promise.all([first, second]);
      expect(fs.existsSync(tool)).toBe(false);
      expect(fs.existsSync(markerIn())).toBe(true);
      expect(warnings(REMOVED)).toHaveLength(1);
    } finally {
      release();
      held.mockRestore();
    }
  });

});

/* Before the boot start, for the environment this channel's sidecar runs:
 * prod's outside the home, or a non-prod channel's in its home. The reinstall
 * stands for uv's: one that fails as offline, where uv can't download the
 * private interpreter, or one that builds the environment again there. */
describe.skipIf(process.platform === 'win32')('rebuildEnvironmentOffPrivateInterpreter', () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    diagnostics.diagnostic.mockClear();
    fakeHome.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-tools-own-')));
    saved = Object.fromEntries(UV_VARIABLES.map((name) => [name, process.env[name]]));
    for (const name of UV_VARIABLES) delete process.env[name];
  });
  afterEach(() => {
    fs.rmSync(fakeHome.dir, { recursive: true, force: true });
    for (const name of UV_VARIABLES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  const OFFLINE = 'error: Request failed after 3 retries\n  Caused by: Failed to download https://github.com/astral-sh/python-build-standalone/releases/download/20260718/cpython-3.12.8-install_only_stripped.tar.gz\n  Caused by: dns error';

  /* A preview channel's environment, in its home, with its command, a script
   * that says which build of it runs, and uv's receipt. */
  function previewEnvironment(): { folders: { tools: string; bin: string }; tool: string; shim: string; shared: string; own: string } {
    const uv = path.join(fakeHome.dir, '.cowork-preview', 'uv');
    const folders = { tools: path.join(uv, 'tools'), bin: path.join(uv, 'bin') };
    const tool = path.join(folders.tools, 'cowork-server');
    const command = write(path.join(tool, 'bin', 'cowork-server'), 0o700, '#!/bin/sh\necho old cowork-server\n');
    write(path.join(tool, 'uv-receipt.toml'), 0o600, '[tool]\n');
    const shim = path.join(folders.bin, 'cowork-server');
    fs.mkdirSync(folders.bin, { recursive: true });
    fs.symlinkSync(command, shim);
    return { folders, tool, shim, shared: interpreterIn(path.join(fakeHome.dir, '.local', 'share', 'uv', 'python')).minorBin, own: interpreterIn(privateInterpretersDir(folders.tools)).bin };
  }

  /* What uv's install leaves when it builds the environment at `tool` again
   * on the interpreter in `bin`: a new folder, its command and its receipt. */
  function buildsAgain(tool: string, bin: string): () => Promise<{ ok: boolean; stderr: string }> {
    return async () => {
      write(path.join(tool, 'bin', 'cowork-server'), 0o700, '#!/bin/sh\necho rebuilt cowork-server\n');
      runsOn(tool, bin);
      write(path.join(tool, 'uv-receipt.toml'), 0o600, '[tool]\n');
      return { ok: true, stderr: '' };
    };
  }

  const runs = (shim: string) => spawnSync(shim, { encoding: 'utf8' }).stdout.trim();
  const aside = (folders: { tools: string }) => path.join(path.dirname(folders.tools), '.cowork-tool-environment-aside');

  it('keeps an environment on uv’s shared interpreters in service when its rebuild fails offline, says so, and builds it again on the next launch that is online', async () => {
    const { folders, tool, shim, shared, own } = previewEnvironment();
    runsOn(tool, shared);
    const seenDuringInstall: boolean[] = [];
    const offline = vi.fn(async () => {
      seenDuringInstall.push(fs.existsSync(tool));
      // What a failed install left at the name goes before the old one moves back.
      write(path.join(tool, 'pyvenv.cfg'), 0o600, 'home = /nowhere\n');
      return { ok: false, stderr: OFFLINE };
    });

    expect(await rebuildEnvironmentOffPrivateInterpreter(folders, offline)).toBe(false);

    // The old environment was aside while uv ran, and is back, as it was, so the sidecar starts on it.
    expect(seenDuringInstall).toEqual([false]);
    expect(fs.readFileSync(path.join(tool, 'pyvenv.cfg'), 'utf8')).toContain(`home = ${shared}`);
    expect(runs(shim)).toBe('old cowork-server');
    expect(fs.existsSync(aside(folders))).toBe(false);
    expect(warnings(KEPT).map(([, , , , detail]) => detail)).toEqual([{ stderr: OFFLINE }]);
    expect(INFO(REBUILT)).toEqual([]);

    // The next launch, online: nothing recorded the attempt, so it tries again, and keeps the new one.
    const online = vi.fn(buildsAgain(tool, own));
    expect(await rebuildEnvironmentOffPrivateInterpreter(folders, online)).toBe(true);
    expect(online).toHaveBeenCalledTimes(1);
    expect(runs(shim)).toBe('rebuilt cowork-server');
    expect(runsOffPrivateInterpreter(folders)).toBe(false);
    expect(fs.existsSync(aside(folders))).toBe(false);
    expect(INFO(REBUILT)).toHaveLength(1);

    // And one on its private interpreter is left as it is.
    const later = vi.fn(buildsAgain(tool, own));
    expect(await rebuildEnvironmentOffPrivateInterpreter(folders, later)).toBe(false);
    expect(later).not.toHaveBeenCalled();
  });

  it('puts the old environment back when the reinstall throws, or reports success with no finished environment on the private interpreter', async () => {
    const { folders, tool, shim, shared, own } = previewEnvironment();
    runsOn(tool, shared);

    await rebuildEnvironmentOffPrivateInterpreter(folders, async () => {
      throw new Error('spawn uv EACCES');
    });
    expect(runs(shim)).toBe('old cowork-server');

    // uv said it worked, but wrote no receipt.
    await rebuildEnvironmentOffPrivateInterpreter(folders, async () => {
      write(path.join(tool, 'bin', 'cowork-server'), 0o700, '#!/bin/sh\necho half cowork-server\n');
      runsOn(tool, own);
      return { ok: true, stderr: '' };
    });
    expect(runs(shim)).toBe('old cowork-server');
    expect(warnings(KEPT).map(([, , , , detail]) => detail)).toEqual([{ stderr: 'spawn uv EACCES' }, { stderr: '' }]);
    expect(fs.existsSync(aside(folders))).toBe(false);
  });

  it.each([
    ['names no home', 'version_info = 3.12.8\n'],
    ['names an interpreter that is gone', 'home = /nonexistent/cpython-3.12.8/bin\n'],
  ])('builds again an environment whose pyvenv.cfg %s', async (_case, config) => {
    const { folders, tool, shim, own } = previewEnvironment();
    fs.writeFileSync(path.join(tool, 'pyvenv.cfg'), config);

    expect(await rebuildEnvironmentOffPrivateInterpreter(folders, buildsAgain(tool, own))).toBe(true);

    expect(runs(shim)).toBe('rebuilt cowork-server');
  });

  it('does nothing where there is no environment, and never rejects', async () => {
    const folders = { tools: path.join(fakeHome.dir, '.cowork-preview', 'uv', 'tools'), bin: path.join(fakeHome.dir, '.cowork-preview', 'uv', 'bin') };
    const reinstall = vi.fn(async () => ({ ok: true, stderr: '' }));

    await expect(rebuildEnvironmentOffPrivateInterpreter(folders, reinstall)).resolves.toBe(false);

    expect(reinstall).not.toHaveBeenCalled();
    expect(diagnostics.diagnostic).not.toHaveBeenCalled();
  });

  /* Before the install check, so that an offline launch never puts the old
   * environment back on an interpreter another account could change: a
   * sitecustomize.py there runs in every process the interpreter starts. */
  const sharedInterpreter = () => path.join(fakeHome.dir, '.local', 'share', 'uv', 'python', KEY);
  const closeChain = (to: string) => {
    for (let at = to; at !== fakeHome.dir; at = path.dirname(at)) fs.chmodSync(at, 0o755);
  };
  const isThere = (entry: string) => fs.lstatSync(entry, { throwIfNoEntry: false }) !== undefined;

  it('removes an environment on uv’s shared interpreter, with its command, when the group could write a file there, and changes no mode there', async () => {
    const { folders, tool, shim, shared } = previewEnvironment();
    runsOn(tool, shared);
    closeChain(path.join(sharedInterpreter(), 'bin'));
    const planted = write(path.join(sharedInterpreter(), 'lib', 'python3.12', 'sitecustomize.py'), 0o664);

    await removeEnvironmentOnAnInterpreterOthersCouldChange(folders);

    expect([isThere(tool), isThere(shim)]).toEqual([false, false]);
    expect(warnings(REMOVED_ON_INTERPRETER)).toHaveLength(1);
    expect(modeOf(planted)).toBe(0o664);
  });

  it('keeps an environment on uv’s shared interpreter in service when no other account could change it', async () => {
    const { folders, tool, shim, shared } = previewEnvironment();
    runsOn(tool, shared);
    closeChain(path.join(sharedInterpreter(), 'bin'));
    write(path.join(sharedInterpreter(), 'lib', 'python3.12', 'os.py'), 0o644);
    closeChain(path.join(sharedInterpreter(), 'lib', 'python3.12'));

    await removeEnvironmentOnAnInterpreterOthersCouldChange(folders);

    expect(runs(shim)).toBe('old cowork-server');
    expect(isThere(tool)).toBe(true);
    expect(toolEnvironmentEvents()).toEqual([]);
  });

  it.each([
    ['names no home', 'version_info = 3.12.8\n'],
    ['names an interpreter that is gone', 'home = /nonexistent/cpython-3.12.8/bin\n'],
  ])('removes an environment whose pyvenv.cfg %s', async (_case, config) => {
    const { folders, tool, shim } = previewEnvironment();
    fs.writeFileSync(path.join(tool, 'pyvenv.cfg'), config);

    await removeEnvironmentOnAnInterpreterOthersCouldChange(folders);

    expect([isThere(tool), isThere(shim)]).toEqual([false, false]);
    expect(warnings(REMOVED_ON_INTERPRETER)).toHaveLength(1);
  });

  it('keeps an environment on a system interpreter root owns, as one in /usr', async () => {
    const { folders, tool } = previewEnvironment();
    runsOn(tool, '/usr/bin');

    await removeEnvironmentOnAnInterpreterOthersCouldChange(folders);

    expect(isThere(tool)).toBe(true);
    expect(toolEnvironmentEvents()).toEqual([]);
  });

  it('leaves an environment on its private interpreter alone, whatever uv’s shared one holds', async () => {
    const { folders, tool, own } = previewEnvironment();
    runsOn(tool, own);
    write(path.join(sharedInterpreter(), 'lib', 'python3.12', 'sitecustomize.py'), 0o666);

    await removeEnvironmentOnAnInterpreterOthersCouldChange(folders);

    expect(isThere(tool)).toBe(true);
    expect(toolEnvironmentEvents()).toEqual([]);
  });

  it('removes an environment on an interpreter outside the home whose folder the group could write', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-interpreter-')));
    try {
      const { folders, tool } = previewEnvironment();
      runsOn(tool, interpreterIn(outside).bin);
      fs.chmodSync(path.join(outside, KEY), 0o775);

      await removeEnvironmentOnAnInterpreterOthersCouldChange(folders);

      expect(isThere(tool)).toBe(false);
      expect(warnings(REMOVED_ON_INTERPRETER)).toHaveLength(1);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

/* At each launch, before the install check: what a launch that stopped
 * during a rebuild left aside, as a quit while uv ran. */
describe.skipIf(process.platform === 'win32')('putBackInterruptedRebuild', () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    diagnostics.diagnostic.mockClear();
    fakeHome.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-tools-back-')));
    saved = Object.fromEntries(UV_VARIABLES.map((name) => [name, process.env[name]]));
    for (const name of UV_VARIABLES) delete process.env[name];
  });
  afterEach(() => {
    fs.rmSync(fakeHome.dir, { recursive: true, force: true });
    for (const name of UV_VARIABLES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  const uv = () => path.join(fakeHome.dir, '.cowork-preview', 'uv');
  const folders = () => ({ tools: path.join(uv(), 'tools'), bin: path.join(uv(), 'bin') });
  const tool = () => path.join(uv(), 'tools', 'cowork-server');
  const aside = () => path.join(uv(), '.cowork-tool-environment-aside');

  /* The old environment, as the rebuild left it aside, beside uv's tool folder. */
  function heldAside(): void {
    fs.mkdirSync(path.dirname(tool()), { recursive: true, mode: 0o700 });
    fs.mkdirSync(aside(), { recursive: true, mode: 0o700 });
    write(path.join(aside(), 'cowork-server', 'bin', 'cowork-server'), 0o700, 'old');
    write(path.join(aside(), 'cowork-server', 'uv-receipt.toml'), 0o600, '[tool]\n');
  }
  const command = () => fs.readFileSync(path.join(tool(), 'bin', 'cowork-server'), 'utf8');

  it.each([
    ['nothing is at its name', () => {}],
    ['uv left one it did not finish there', () => write(path.join(tool(), 'bin', 'cowork-server'), 0o700, 'half')],
  ])('moves the old environment back when %s', async (_case, left) => {
    heldAside();
    left();

    await putBackInterruptedRebuild(folders());

    expect(command()).toBe('old');
    expect(fs.existsSync(aside())).toBe(false);
    expect(INFO('tool_environment_put_back_the_sidecar_environment_a_stopped_rebuild_left_aside')).toHaveLength(1);
  });

  it('blocks startup when a partial installation cannot be replaced by the previous one', async () => {
    heldAside();
    write(path.join(tool(), 'bin', 'cowork-server'), 0o700, 'unfinished');
    const removal = vi.spyOn(privateFiles, 'removeTreeOnParentMount').mockRejectedValueOnce(new Error('cleanup failed'));
    try {
      await expect(putBackInterruptedRebuild(folders())).rejects.toThrow('cleanup failed');
      await putBackInterruptedRebuild(folders());
      expect(command()).toBe('old');
    } finally {
      removal.mockRestore();
    }
  });

  it('keeps a new environment uv finished, and removes the old one', async () => {
    heldAside();
    write(path.join(tool(), 'bin', 'cowork-server'), 0o700, 'rebuilt');
    write(path.join(tool(), 'uv-receipt.toml'), 0o600, '[tool]\n');

    await putBackInterruptedRebuild(folders());

    expect(command()).toBe('rebuilt');
    expect(fs.existsSync(aside())).toBe(false);
  });

  it('moves nothing back from an aside folder the group could write until now, or one that is a link', async () => {
    heldAside();
    fs.chmodSync(aside(), 0o770);

    await putBackInterruptedRebuild(folders());

    expect([fs.existsSync(tool()), fs.existsSync(aside())]).toEqual([false, false]);

    const elsewhere = path.join(fakeHome.dir, 'elsewhere');
    write(path.join(elsewhere, 'cowork-server', 'bin', 'cowork-server'), 0o700, 'planted');
    fs.symlinkSync(elsewhere, aside());

    await putBackInterruptedRebuild(folders());

    expect(fs.existsSync(tool())).toBe(false);
    expect(fs.existsSync(path.join(elsewhere, 'cowork-server'))).toBe(true);
    expect(warnings('tool_environment_could_not_put_back_the_sidecar_environment_a_stopped_rebuild_left_aside')).toHaveLength(1);
  });

  it('leaves a shared aside ineligible for restoration after cleanup fails', async () => {
    heldAside();
    fs.chmodSync(aside(), 0o770);
    const removal = vi.spyOn(privateFiles, 'removeTreeOnParentMount').mockRejectedValueOnce(new Error('busy volume'));
    try {
      await putBackInterruptedRebuild(folders());
      expect(modeOf(aside()) & 0o077).toBe(0o070);
      await putBackInterruptedRebuild(folders());
      expect(fs.existsSync(tool())).toBe(false);
      expect(fs.existsSync(aside())).toBe(false);
    } finally {
      removal.mockRestore();
    }
  });

  it('does nothing, and makes nothing, where no rebuild left anything aside', async () => {
    await expect(putBackInterruptedRebuild(folders())).resolves.toBeUndefined();
    expect(diagnostics.diagnostic).not.toHaveBeenCalled();
    expect(fs.existsSync(uv())).toBe(false);
  });
});

/* The folder uv installs the sidecar's interpreter into, beside the tool
 * folder (`privateInterpreterEnv` in uv-paths.ts). */
describe.skipIf(process.platform === 'win32')('makePrivateInterpretersDir', () => {
  beforeEach(() => {
    fakeHome.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-tools-python-')));
  });
  afterEach(() => {
    fs.rmSync(fakeHome.dir, { recursive: true, force: true });
  });
  const tools = () => path.join(fakeHome.dir, '.local', 'share', 'uv', 'tools');
  const dir = () => path.join(fakeHome.dir, '.local', 'share', 'uv', '.cowork-python');

  it('makes it 0700 beside the tool folder, and takes the group and other write bits off the folders above it', async () => {
    fs.mkdirSync(tools(), { recursive: true });
    for (const at of ['.local', '.local/share', '.local/share/uv']) fs.chmodSync(path.join(fakeHome.dir, at), 0o775);

    expect(await makePrivateInterpretersDir(tools())).toBe(dir());

    expect([modeOf(dir()), modeOf(path.join(fakeHome.dir, '.local')), modeOf(path.join(fakeHome.dir, '.local', 'share', 'uv'))]).toEqual([0o700, 0o755, 0o755]);
  });

  it('keeps the interpreters in a folder that was already private, and makes one that was open again, empty', async () => {
    const kept = interpreterIn(dir());
    fs.chmodSync(dir(), 0o700);
    await makePrivateInterpretersDir(tools());
    expect(fs.existsSync(kept.bin)).toBe(true);

    fs.chmodSync(dir(), 0o775);
    await makePrivateInterpretersDir(tools());
    expect([fs.readdirSync(dir()), modeOf(dir())]).toEqual([[], 0o700]);
  });

  it('retries an interrupted removal before handing the interpreter directory to uv', async () => {
    const legacy = interpreterIn(dir());
    fs.chmodSync(dir(), 0o775);
    const removal = vi.spyOn(privateFiles, 'removeTreeOnParentMount').mockRejectedValueOnce(new Error('busy volume'));
    try {
      await expect(makePrivateInterpretersDir(tools())).rejects.toThrow('Cowork could not remove');
      expect(modeOf(dir()) & 0o077).toBe(0o075);
      await makePrivateInterpretersDir(tools());
      expect(fs.existsSync(legacy.bin)).toBe(false);
      expect(modeOf(dir())).toBe(0o700);
    } finally {
      removal.mockRestore();
    }
  });

  it('refuses a link at its name, and never follows it', async () => {
    const elsewhere = fs.mkdtempSync(path.join(fakeHome.dir, 'elsewhere-'));
    fs.chmodSync(elsewhere, 0o777);
    fs.mkdirSync(path.dirname(dir()), { recursive: true });
    fs.symlinkSync(elsewhere, dir());

    await expect(makePrivateInterpretersDir(tools())).rejects.toThrow(new PrivateFolderError('link', dir()));
    expect(modeOf(elsewhere)).toBe(0o777);
  });

  it.skipIf(process.getuid?.() === 0)('refuses by name an open folder it can’t empty', async () => {
    const pinned = path.dirname(interpreterIn(dir()).bin);
    fs.chmodSync(dir(), 0o777);
    fs.chmodSync(pinned, 0o555);
    try {
      await expect(makePrivateInterpretersDir(tools())).rejects.toThrow(new PrivateFolderError('cannot-remove-shared-folder', dir()));
    } finally {
      fs.chmodSync(pinned, 0o755);
    }
  });
});

/* app.ts reads prod's uv folders, makes the homes private, and points a
 * non-prod build's uv at its own home (`applyChannelUvIsolation`) as soon as
 * that resolves. The check runs after the home pass on a first launch, and
 * on a later one it is still waiting on its first read by then, so folders it
 * read only then would be the channel's own. Each launch is a new process:
 * fresh modules, and none of the variables the isolation sets. */
describe.skipIf(process.platform === 'win32')('the check, in app.ts’s boot order', () => {
  let saved: Record<string, string | undefined>;
  // The login shell the boot's PATH lookup starts (`primeLoginShellPath`): one that adds `loginPath` to PATH.
  let loginPath: string;
  beforeEach(() => {
    diagnostics.diagnostic.mockClear();
    fakeHome.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-tools-boot-')));
    saved = Object.fromEntries([...UV_VARIABLES, 'SHELL', 'PATH'].map((name) => [name, process.env[name]]));
    for (const name of UV_VARIABLES) delete process.env[name];
    loginPath = path.join(fakeHome.dir, 'login-path-only');
    process.env.SHELL = write(path.join(fakeHome.dir, 'login-shell'), 0o755, `#!/bin/sh\nPATH="${loginPath}:$PATH"; export PATH\nexec /bin/sh -c "$2"\n`);
    process.env.PATH = '/usr/bin:/bin';
  });
  afterEach(() => {
    fs.rmSync(fakeHome.dir, { recursive: true, force: true });
    for (const name of [...UV_VARIABLES, 'SHELL', 'PATH']) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    vi.resetModules();
  });

  async function launch(kind: 'preview' | 'prod'): Promise<void> {
    vi.resetModules();
    delete process.env.UV_TOOL_DIR;
    delete process.env.UV_TOOL_BIN_DIR;
    process.env.COWORK_BUILD_KIND = kind;
    const home = await import('./cowork-home');
    const tools = await import('./tool-environment');
    const { applyChannelUvIsolation, checkToolEnvironmentsAtBoot } = await import('./uv-paths');
    const gate = await import('./home-pass-gate');

    const prodUvFolders = tools.uvFoldersOutsideHome();
    await home.makeHomesPrivateAtBoot(null, { toolEnvironmentCheck: () => checkToolEnvironmentsAtBoot(prodUvFolders) });
    applyChannelUvIsolation();
    await gate.untilHomePassFinishes();

    // The passes over the other homes run in the background; a launch ends once both homes hold their marker.
    const markers = ['.cowork', '.cowork-preview'].map((name) => path.join(fakeHome.dir, name, '.private-modes'));
    for (let waited = 0; !markers.every((marker) => fs.existsSync(marker)); waited += 20) {
      if (waited > 10_000) throw new Error('the home passes did not finish');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it('removes prod’s open environment and closes ~/.local/bin when a preview build launches twice before prod', async () => {
    const { tool, bin } = layOut(0o775, 0o664);
    write(path.join(bin, 'uv'), 0o755, '#!/bin/sh\n');
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork'), { mode: 0o775 });
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork-preview'), { mode: 0o775 });

    await launch('preview');
    await launch('preview');
    await launch('prod');

    expect(fs.existsSync(tool)).toBe(false);
    expect(modeOf(bin)).toBe(0o755);
    expect(fs.existsSync(path.join(fakeHome.dir, '.local', 'share', 'uv', TOOL_ENVIRONMENTS_MARKER))).toBe(true);
    expect(fs.existsSync(path.join(fakeHome.dir, '.cowork-preview', 'uv', TOOL_ENVIRONMENTS_MARKER))).toBe(false);
  });

  /* As a uv from a distro package, pip --user, nix, conda or mise is: on the
   * login shell's PATH, which a GUI launch on macOS does not inherit, and in
   * none of the folders `findUv` looks in. The installer and the updater run
   * that uv, so the check must close the folders that hold it too. */
  const SYSTEM_UV = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/home/linuxbrew/.linuxbrew/bin'].some((dir) => fs.existsSync(path.join(dir, 'uv')));
  it.skipIf(SYSTEM_UV)('closes the folders that hold a uv found only on the login shell’s PATH, the one the installer and the updater run', async () => {
    layOut(0o755, 0o644);
    const uv = write(path.join(loginPath, 'uv'), 0o755, '#!/bin/sh\n');
    fs.chmodSync(loginPath, 0o775);
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork'), { mode: 0o700 });
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork-preview'), { mode: 0o700 });

    await launch('prod');

    expect(modeOf(path.dirname(uv))).toBe(0o755);
    expect(fs.existsSync(path.join(fakeHome.dir, '.local', 'share', 'uv', TOOL_ENVIRONMENTS_MARKER))).toBe(true);
  });

  /* The rebuild onto the private interpreter runs before the boot start
   * (rebuildServerOnPrivateInterpreter in server-updater.ts), so the check
   * leaves an environment no other account could write in service, and moves
   * back the old one a launch that stopped during that rebuild left aside, for
   * this channel's environment, which prod's marker does not cover. */
  it('leaves a preview channel’s own environment on uv’s shared interpreters in service, and moves back the one a stopped rebuild left aside, though prod’s launch recorded the marker first', async () => {
    layOut(0o755, 0o644);
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork'), { mode: 0o700 });
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork-preview'), { mode: 0o700 });
    await launch('prod');
    const own = path.join(fakeHome.dir, '.cowork-preview', 'uv', 'tools', 'cowork-server');
    write(path.join(own, 'bin', 'cowork-server'), 0o700);
    for (const dir of [own, path.dirname(own), path.dirname(path.dirname(own))]) fs.chmodSync(dir, 0o700);
    runsOn(own, interpreterIn(path.join(fakeHome.dir, '.local', 'share', 'uv', 'python')).minorBin);

    await launch('preview');
    expect(fs.existsSync(path.join(own, 'bin', 'cowork-server'))).toBe(true);

    const aside = path.join(fakeHome.dir, '.cowork-preview', 'uv', '.cowork-tool-environment-aside');
    fs.mkdirSync(aside, { mode: 0o700 });
    fs.renameSync(own, path.join(aside, 'cowork-server'));

    await launch('preview');

    expect([fs.existsSync(path.join(own, 'bin', 'cowork-server')), fs.existsSync(aside)]).toEqual([true, false]);
  });

  it('removes a preview channel’s own environment on uv’s shared interpreter when the group could write a file there, before the install check', async () => {
    layOut(0o755, 0o644);
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork'), { mode: 0o700 });
    fs.mkdirSync(path.join(fakeHome.dir, '.cowork-preview'), { mode: 0o700 });
    const own = path.join(fakeHome.dir, '.cowork-preview', 'uv', 'tools', 'cowork-server');
    write(path.join(own, 'bin', 'cowork-server'), 0o700);
    for (const dir of [own, path.dirname(own), path.dirname(path.dirname(own))]) fs.chmodSync(dir, 0o700);
    runsOn(own, interpreterIn(path.join(fakeHome.dir, '.local', 'share', 'uv', 'python')).minorBin);
    write(path.join(fakeHome.dir, '.local', 'share', 'uv', 'python', KEY, 'lib', 'python3.12', 'sitecustomize.py'), 0o664);

    await launch('preview');

    expect(fs.existsSync(own)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('withPrivateUmask', () => {
  it('starts a child under a umask of 077, so what it writes is the user’s alone, and puts the app’s umask back', () => {
    const before = process.umask(0o002);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-umask-')), 'written');
    try {
      const run = withPrivateUmask(() => spawnSync('/bin/sh', ['-c', 'umask; : > "$0"', file], { encoding: 'utf8' }));

      expect(run.stdout.trim()).toBe('0077');
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(process.umask(0o002)).toBe(0o002);
    } finally {
      process.umask(before);
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });
});
