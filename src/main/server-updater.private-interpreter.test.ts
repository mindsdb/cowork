/* The boot start's rebuild of an existing sidecar environment onto its private
 * interpreter (`rebuildServerOnPrivateInterpreter`), through the updater's own
 * reinstall, on a real filesystem. Every environment an older build made runs
 * on an interpreter in uv's shared folder. The fake uv answers `uv tool list`
 * and, for `uv tool install`, either fails as uv does offline, where it can't
 * download the private interpreter, or builds the environment on the
 * interpreter in UV_PYTHON_INSTALL_DIR, as uv does online. The fake home
 * stands for ~. */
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
/* No sidecar runs here, and the maintenance window is recorded as held while
 * the rebuild runs, so a start can't spawn from an environment moved aside. */
const lifecycle = vi.hoisted(() => ({ held: false, running: false }));
vi.mock('./server-process', () => ({
  isServerRunning: vi.fn(() => lifecycle.running),
  startServer: vi.fn(async () => ({ ok: true, port: 26866 })),
  stopServer: vi.fn(async () => {}),
  forgetServerCapability: vi.fn(),
  withServerMaintenance: vi.fn(async (fn: () => Promise<unknown>) => {
    lifecycle.held = true;
    try {
      return await fn();
    } finally {
      lifecycle.held = false;
    }
  }),
}));
// The release installer's wrapper is the installer's own concern; uv runs the install as given.
vi.mock('./server-release-install', () => ({ lockedServerInstallArgs: vi.fn((_uv: string, args: string[]) => args) }));
vi.mock('./server-auth', () => ({ authHeader: vi.fn(() => ({})) }));

import { rebuildServerOnPrivateInterpreter } from './server-updater';

const KEY = 'cpython-3.12.8-macos-aarch64-none';
const KEPT = 'tool_environment_kept_the_sidecar_environment_on_its_interpreter_as_its_rebuild_failed';
const REBUILT = 'tool_environment_rebuilt_the_sidecar_environment_on_its_private_interpreter';
const events = (level: string, event: string) => diagnostics.diagnostic.mock.calls.filter(([, seenLevel, seen]) => seenLevel === level && seen === event);

function write(file: string, mode: number, content: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  fs.chmodSync(file, mode);
  return file;
}

describe.skipIf(process.platform === 'win32')('rebuildServerOnPrivateInterpreter', () => {
  const VARIABLES = ['XDG_DATA_HOME', 'XDG_BIN_HOME', 'UV_TOOL_DIR', 'UV_TOOL_BIN_DIR', 'UV_PYTHON_INSTALL_DIR', 'COWORK_BUILD_KIND', 'COWORK_DEV_HOME', 'COWORK_HOME', 'COWORK_SERVER_PACKAGE'] as const;
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    diagnostics.diagnostic.mockClear();
    Object.assign(lifecycle, { held: false, running: false });
    fakeHome.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-rebuild-home-')));
    saved = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]));
    for (const name of VARIABLES) delete process.env[name];
  });
  afterEach(() => {
    fs.rmSync(fakeHome.dir, { recursive: true, force: true });
    for (const name of VARIABLES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  const offlineFlag = () => path.join(fakeHome.dir, 'offline');
  const callLog = () => path.join(fakeHome.dir, 'uv-calls.log');
  const calls = () => (fs.existsSync(callLog()) ? fs.readFileSync(callLog(), 'utf8').split('\n').filter(Boolean) : []);

  /* uv at ~/.local/bin/uv, where the installer and the updater find it. Each
   * call logs its arguments, the interpreter folder it was given, and whether
   * the environment was at its name while it ran. */
  function fakeUv(tools: string, bin: string): void {
    const tool = path.join(tools, 'cowork-server');
    write(path.join(fakeHome.dir, '.local', 'bin', 'uv'), 0o755, `#!/bin/sh
tool='${tool}'
if [ -e "$tool" ]; then at=present; else at=aside; fi
printf '%s|%s|%s|%s\\n' "$*" "$UV_PYTHON_PREFERENCE" "$UV_PYTHON_INSTALL_DIR" "$at" >> '${callLog()}'
case "$1 $2" in
  "tool list") printf 'cowork-server v1.2.3\\n- cowork-server\\n'; exit 0;;
  "tool install")
    if [ -e '${offlineFlag()}' ]; then
      echo 'error: Request failed after 3 retries' >&2
      echo '  Caused by: Failed to download https://github.com/astral-sh/python-build-standalone/releases/download/20260718/cpython-3.12.8-install_only_stripped.tar.gz' >&2
      exit 2
    fi
    python="$UV_PYTHON_INSTALL_DIR/${KEY}/bin"
    mkdir -p "$python" "$tool/bin" '${bin}'
    : > "$python/python3.12"
    printf 'home = %s\\nversion_info = 3.12.8\\n' "$python" > "$tool/pyvenv.cfg"
    printf '#!/bin/sh\\necho rebuilt cowork-server\\n' > "$tool/bin/cowork-server"
    chmod 700 "$tool/bin/cowork-server"
    printf '[tool]\\n' > "$tool/uv-receipt.toml"
    ln -sf "$tool/bin/cowork-server" '${path.join(bin, 'cowork-server')}'
    exit 0;;
esac
exit 1
`);
  }

  /* The environment an older build made in `tools`, on uv's shared
   * interpreter, with its command in `bin`. */
  function olderEnvironment(tools: string, bin: string): { tool: string; shim: string; shared: string } {
    const shared = path.join(fakeHome.dir, '.local', 'share', 'uv', 'python', KEY, 'bin');
    write(path.join(shared, 'python3.12'), 0o755, '');
    const tool = path.join(tools, 'cowork-server');
    const command = write(path.join(tool, 'bin', 'cowork-server'), 0o755, '#!/bin/sh\necho old cowork-server\n');
    write(path.join(tool, 'pyvenv.cfg'), 0o644, `home = ${shared}\nversion_info = 3.12.8\n`);
    write(path.join(tool, 'uv-receipt.toml'), 0o644, '[tool]\n');
    const shim = path.join(bin, 'cowork-server');
    fs.mkdirSync(bin, { recursive: true });
    fs.symlinkSync(command, shim);
    return { tool, shim, shared };
  }

  // What the sidecar's start runs.
  const starts = (shim: string) => spawnSync(shim, { encoding: 'utf8' }).stdout.trim();

  it('keeps prod’s environment, and the sidecar starting on it, when its rebuild fails offline, and builds it again on the next launch that is online', async () => {
    process.env.COWORK_BUILD_KIND = 'prod';
    const tools = path.join(fakeHome.dir, '.local', 'share', 'uv', 'tools');
    const bin = path.join(fakeHome.dir, '.local', 'bin');
    const { tool, shim, shared } = olderEnvironment(tools, bin);
    fakeUv(tools, bin);
    const privateInterpreters = path.join(fakeHome.dir, '.local', 'share', 'uv', '.cowork-python');
    fs.writeFileSync(offlineFlag(), '');

    await rebuildServerOnPrivateInterpreter();

    // uv reinstalled the release the environment held, on the private interpreter, with the old one aside.
    expect(calls()).toEqual([
      'tool list|||present',
      `tool install --force --reinstall --python >=3.12,<3.14 cowork-server==1.2.3|only-managed|${privateInterpreters}|aside`,
    ]);
    expect(fs.readFileSync(path.join(tool, 'pyvenv.cfg'), 'utf8')).toContain(`home = ${shared}`);
    expect(starts(shim)).toBe('old cowork-server');
    expect(events('WARNING', KEPT)).toHaveLength(1);
    expect(String((events('WARNING', KEPT)[0][4] as { stderr: string }).stderr)).toContain('Failed to download https://github.com/astral-sh/python-build-standalone/');

    // The next launch, online, tries again: nothing recorded the failed attempt.
    fs.rmSync(offlineFlag());
    fs.rmSync(callLog());
    await rebuildServerOnPrivateInterpreter();

    expect(calls()).toHaveLength(2);
    expect(fs.readFileSync(path.join(tool, 'pyvenv.cfg'), 'utf8')).toContain(`home = ${path.join(privateInterpreters, KEY, 'bin')}`);
    expect(starts(shim)).toBe('rebuilt cowork-server');
    expect(events('INFO', REBUILT)).toHaveLength(1);
    expect(fs.readdirSync(path.join(fakeHome.dir, '.local', 'share', 'uv')).sort()).toEqual(['.cowork-python', 'python', 'tools']);

    // A later launch finds it on its private interpreter, and runs no uv.
    fs.rmSync(callLog());
    await rebuildServerOnPrivateInterpreter();
    expect(calls()).toEqual([]);
  });

  it('builds a preview channel’s own environment again in its home, not prod’s', async () => {
    process.env.COWORK_BUILD_KIND = 'preview';
    const uvHome = path.join(fakeHome.dir, '.cowork-preview', 'uv');
    process.env.UV_TOOL_DIR = path.join(uvHome, 'tools');
    process.env.UV_TOOL_BIN_DIR = path.join(uvHome, 'bin');
    const { shim } = olderEnvironment(process.env.UV_TOOL_DIR, process.env.UV_TOOL_BIN_DIR);
    const prod = olderEnvironment(path.join(fakeHome.dir, '.local', 'share', 'uv', 'tools'), path.join(fakeHome.dir, '.local', 'bin'));
    fakeUv(process.env.UV_TOOL_DIR, process.env.UV_TOOL_BIN_DIR);

    await rebuildServerOnPrivateInterpreter();

    expect(starts(shim)).toBe('rebuilt cowork-server');
    expect(calls()[1]).toContain(`|${path.join(uvHome, '.cowork-python')}|aside`);
    expect(starts(prod.shim)).toBe('old cowork-server');
  });

  it('leaves an environment a running sidecar uses to the next launch, and holds the maintenance window while it checks', async () => {
    process.env.COWORK_BUILD_KIND = 'prod';
    const tools = path.join(fakeHome.dir, '.local', 'share', 'uv', 'tools');
    const bin = path.join(fakeHome.dir, '.local', 'bin');
    const { shim } = olderEnvironment(tools, bin);
    fakeUv(tools, bin);
    const { isServerRunning } = await import('./server-process');
    const heldWhenAsked: boolean[] = [];
    vi.mocked(isServerRunning).mockImplementationOnce(() => {
      heldWhenAsked.push(lifecycle.held);
      return true;
    });

    await rebuildServerOnPrivateInterpreter();

    expect(heldWhenAsked).toEqual([true]);
    expect(calls()).toEqual([]);
    expect(starts(shim)).toBe('old cowork-server');
  });
});
