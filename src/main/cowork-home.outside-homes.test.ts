/* No mode outside the Cowork homes changes: the boot step pins the homes and
 * runs the home's one-time pass, and a repair reinstalls the sidecar with uv,
 * on a real filesystem. The fake home stands for ~ and is 0700, as a home
 * normally is. What uv keeps for prod's sidecar outside the home is laid out
 * as an older build under a umask of 002 left it: group-writable folders from
 * ~/.local down, and the sidecar's environment and its command among them.
 * The fake uv at ~/.local/bin/uv, where the installer and the updater find
 * it, logs the umask each call runs under and the interpreter folder it was
 * given. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
// No sidecar runs here.
vi.mock('./server-process', () => ({
  isServerRunning: vi.fn(() => false),
  startServer: vi.fn(async () => ({ ok: true, port: 26866 })),
  stopServer: vi.fn(async () => {}),
  forgetServerCapability: vi.fn(),
  withServerMaintenance: vi.fn(async (fn: () => Promise<unknown>) => fn()),
}));
// The release installer's wrapper is the installer's own concern; uv runs the install as given.
vi.mock('./server-release-install', () => ({ lockedServerInstallArgs: vi.fn((_uv: string, args: string[]) => args) }));
vi.mock('./server-auth', () => ({ authHeader: vi.fn(() => ({})) }));

import { makeHomesPrivateAtBoot } from './cowork-home';
import { untilHomePassFinishes } from './home-pass-gate';
import { repairServerInstall } from './server-updater';

const BROKEN = "ModuleNotFoundError: No module named 'fastapi'";
const KEY = 'cpython-3.12.8-macos-aarch64-none';

function folder(dir: string, mode: number): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, mode);
  return dir;
}

function file(name: string, mode: number, content: string): string {
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, content);
  fs.chmodSync(name, mode);
  return name;
}

describe.skipIf(process.platform === 'win32')('what boot and a repair change outside the Cowork homes', () => {
  const VARIABLES = ['XDG_DATA_HOME', 'XDG_BIN_HOME', 'UV_TOOL_DIR', 'UV_TOOL_BIN_DIR', 'UV_PYTHON_INSTALL_DIR', 'UV_PYTHON_INSTALL_BIN', 'VIRTUAL_ENV', 'CONDA_PREFIX', 'COWORK_BUILD_KIND', 'COWORK_DEV_HOME', 'COWORK_HOME', 'COWORK_SERVER_PACKAGE'] as const;
  let saved: Record<string, string | undefined>;
  let umask: number;
  let logDir: string;

  beforeEach(() => {
    diagnostics.diagnostic.mockClear();
    umask = process.umask(0o002);
    fakeHome.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-outside-homes-')));
    fs.chmodSync(fakeHome.dir, 0o700);
    logDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-outside-homes-log-')));
    saved = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]));
    for (const name of VARIABLES) delete process.env[name];
    process.env.COWORK_BUILD_KIND = 'prod';
  });
  afterEach(() => {
    process.umask(umask);
    fs.rmSync(fakeHome.dir, { recursive: true, force: true });
    fs.rmSync(logDir, { recursive: true, force: true });
    for (const name of VARIABLES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  const callLog = () => path.join(logDir, 'uv-calls.log');
  const calls = () => (fs.existsSync(callLog()) ? fs.readFileSync(callLog(), 'utf8').split('\n').filter(Boolean) : []);

  /* Prod's sidecar environment where uv keeps tools by default, on uv's shared
   * interpreter, its command in ~/.local/bin, and the fake uv beside it. */
  function olderProdLayout(): void {
    const local = folder(path.join(fakeHome.dir, '.local'), 0o775);
    const bin = folder(path.join(local, 'bin'), 0o775);
    const share = folder(path.join(local, 'share'), 0o775);
    const uvData = folder(path.join(share, 'uv'), 0o775);
    const tools = folder(path.join(uvData, 'tools'), 0o775);
    const tool = folder(path.join(tools, 'cowork-server'), 0o775);
    const shared = folder(path.join(uvData, 'python', KEY, 'bin'), 0o775);
    file(path.join(shared, 'python3.12'), 0o775, '');
    const command = file(path.join(tool, 'bin', 'cowork-server'), 0o775, '#!/bin/sh\necho cowork-server\n');
    file(path.join(tool, 'pyvenv.cfg'), 0o664, `home = ${shared}\nversion_info = 3.12.8\n`);
    file(path.join(tool, 'uv-receipt.toml'), 0o664, '[tool]\n');
    fs.symlinkSync(command, path.join(bin, 'cowork-server'));
    file(path.join(bin, 'uv'), 0o775, `#!/bin/sh
printf '%s|%s|%s\\n' "$*" "$(umask)" "\${UV_PYTHON_INSTALL_DIR-}" >> '${callLog()}'
case "$1 $2" in
  "tool dir") printf '%s\\n' '${tools}'; exit 0;;
  "tool list") printf 'cowork-server v1.2.3\\n- cowork-server\\n'; exit 0;;
  "tool install") exit 0;;
esac
exit 1
`);
  }

  /* Every entry under the fake home, the home itself included, with its mode,
   * except what the Cowork homes hold. */
  function modesOutsideHomes(): Record<string, string> {
    const modes: Record<string, string> = { '.': (fs.lstatSync(fakeHome.dir).mode & 0o7777).toString(8) };
    const walk = (dir: string) => {
      for (const name of fs.readdirSync(dir)) {
        if (dir === fakeHome.dir && name.startsWith('.cowork')) continue;
        const entry = path.join(dir, name);
        const seen = fs.lstatSync(entry);
        modes[path.relative(fakeHome.dir, entry)] = (seen.mode & 0o7777).toString(8);
        if (seen.isDirectory()) walk(entry);
      }
    };
    walk(fakeHome.dir);
    return modes;
  }

  it('leaves every mode outside the homes as it was, adds nothing there, and runs uv under the app’s own umask', async () => {
    olderProdLayout();
    const home = folder(path.join(fakeHome.dir, '.cowork'), 0o755);
    file(path.join(home, '.env'), 0o644, 'ANTON_TERMS_CONSENT=true\n');
    const before = modesOutsideHomes();

    await makeHomesPrivateAtBoot(null);
    await untilHomePassFinishes();
    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    // The boot step did run: it pinned the home and tightened what it holds.
    expect((fs.statSync(home).mode & 0o777).toString(8)).toBe('700');
    expect((fs.statSync(path.join(home, '.env')).mode & 0o777).toString(8)).toBe('600');
    // And the repair reinstalled the release the environment held, once.
    const installs = calls().filter((call) => call.startsWith('tool install '));
    expect(installs).toHaveLength(1);
    expect(installs[0].split('|')[0]).toContain('cowork-server==1.2.3');

    expect(modesOutsideHomes()).toEqual(before);
    const [, ranUnder, interpreterFolder] = installs[0].split('|');
    expect({ umask: parseInt(ranUnder, 8).toString(8), interpreterFolder }).toEqual({ umask: '2', interpreterFolder: '' });
    expect(process.umask(0o002)).toBe(0o002);
  });
});
