import { app } from 'electron';
import { execFile, spawn } from 'child_process';
import { existsSync } from 'fs';
import { access, mkdtemp, rm, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { delimiter, join } from 'path';
import { setTimeout as delay } from 'timers/promises';
import { promisify } from 'util';
import type { PersonalHarness } from '../../shared/factory-cli';
import { repositoryRoot } from '../repository-root';
import { runSignInTab, showSignInTab } from './user-terminal-wiring';

const run = promisify(execFile);
const OPEN_TIMEOUT_MS = 15_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;

/* macOS Terminal opens this document in its own window. It attaches to a
   private screen socket so the vendor runs with Factory's launch environment
   and gets a real terminal. Neither its input nor its output passes through
   Cowork. The document carries no command arguments, paths from the user, or
   environment values. Screen ends the session when the terminal closes. */
const ATTACH = `#!/bin/sh
cd -P "$(/usr/bin/dirname "$0")" || exit 1
export SCREENDIR="$PWD"
: > opened || exit 1
i=0
while [ "$i" -lt 150 ]; do
  i=$((i + 1))
  [ -f screenrc ] || exit 1
  for socket in ./*.login; do
    if [ -p "$socket" ] || [ -S "$socket" ]; then exec /usr/bin/screen -c "$PWD/screenrc" -r login; fi
  done
  /bin/sleep 0.1
done
exit 1
`;

/* The vendor's exit status is the only answer the desktop needs. An empty
   file marks success because screen itself exits 0 on a canceled login. */
const LOGIN = 'donefile=$1; shift; "$@" && : > "$donefile"';

/* `ti@:te@` keeps screen off the terminal's alternate screen, which Terminal
   clears as screen ends. An error the vendor prints as it exits then stays in
   the window for the person to read. */
const SCREENRC = `autodetach off
deflog off
defscrollback 0
startup_message off
termcapinfo * 'ti@:te@'
`;

/* With a document, Terminal opens it in a new window. With none, it only
   comes to the front. */
function openTerminal(...documents: string[]): Promise<unknown> {
  return run('/usr/bin/open', ['-b', 'com.apple.Terminal', ...documents], { cwd: homedir(), env: { PATH: '/usr/bin:/bin' }, timeout: OPEN_TIMEOUT_MS });
}

/* The logins whose Terminal window is up. */
let openLogins = 0;

/** Brings Terminal to the front while a login's window is up. Before that,
 * Terminal is still on its way, and opening it here would add a window. Off a
 * Mac, shows the harness's login tab in the Terminal panel. */
export async function showHarnessLoginTerminal(harness: PersonalHarness): Promise<void> {
  if (process.platform !== 'darwin') return showSignInTab(harness);
  if (openLogins > 0) await openTerminal();
}

async function present(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

/* The login leads its tab's session, so on Linux the browser it opens would
   end with it, where a Mac's browser stays. build/linux-bin's opener starts
   the browser in a session of its own. BROWSER names the opener with no path,
   since Codex splits BROWSER at spaces and the app's folder can hold one. Both
   Claude Code and Codex try BROWSER before any opener they know, and the
   opener runs the user's own BROWSER, when there is one, else the desktop's
   browser. */
function withLastingBrowser(env: Readonly<Record<string, string>>): Record<string, string> {
  const folder = app.isPackaged ? join(process.resourcesPath, 'linux-bin') : join(repositoryRoot(app.getAppPath(), existsSync), 'build', 'linux-bin');
  return {
    ...env,
    PATH: env.PATH ? folder + delimiter + env.PATH : folder,
    BROWSER: 'cowork-open-browser',
    ...(env.BROWSER && { COWORK_LOGIN_BROWSER: env.BROWSER }),
  };
}

/** Runs a vendor's login where the person can use it, and answers whether the
 * vendor's program exited 0: in macOS's Terminal on a Mac, and in a tab of
 * Cowork's own Terminal panel anywhere else. */
export async function runHarnessLoginInTerminal(
  harness: PersonalHarness, file: string, args: readonly string[], env: Readonly<Record<string, string>>,
): Promise<boolean> {
  if (process.platform !== 'darwin') {
    const tabEnv = process.platform === 'linux' ? withLastingBrowser(env) : env;
    return runSignInTab({ harness, file, args, env: tabEnv, timeoutMs: LOGIN_TIMEOUT_MS });
  }
  // A short socket path fits macOS's Unix socket address limit even when the
  // account's TMPDIR is long. mkdtemp creates this directory with mode 0700.
  const dir = await mkdtemp('/private/tmp/cowork-login-');
  try {
    const terminal = join(dir, 'Sign in.command');
    const config = join(dir, 'screenrc');
    await writeFile(terminal, ATTACH, { mode: 0o700 });
    await writeFile(config, SCREENRC, { mode: 0o600 });
    await openTerminal(terminal);
    const deadline = Date.now() + OPEN_TIMEOUT_MS;
    while (!await present(join(dir, 'opened'))) {
      if (Date.now() >= deadline) return false;
      await delay(100);
    }
    const done = join(dir, 'done');
    openLogins++;
    const completed = await new Promise<boolean>((resolve) => {
      const host = spawn('/usr/bin/screen', ['-D', '-m', '-c', config, '-S', 'login', '/bin/sh', '-c', LOGIN, 'login', done, file, ...args], {
        cwd: homedir(), env: { ...env, SCREENDIR: dir, SYSSCREENRC: '/dev/null' }, stdio: 'ignore',
        timeout: LOGIN_TIMEOUT_MS, killSignal: 'SIGTERM',
      });
      host.once('error', () => resolve(false));
      host.once('exit', code => resolve(code === 0));
    }).finally(() => { openLogins--; });
    return completed && await present(done);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
