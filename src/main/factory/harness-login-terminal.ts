import { execFile, spawn } from 'child_process';
import { access, mkdtemp, rm, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';
import { setTimeout as delay } from 'timers/promises';
import { promisify } from 'util';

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

async function present(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

export async function runHarnessLoginInTerminal(file: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  // A short socket path fits macOS's Unix socket address limit even when the
  // account's TMPDIR is long. mkdtemp creates this directory with mode 0700.
  const dir = await mkdtemp('/private/tmp/cowork-login-');
  try {
    const terminal = join(dir, 'Sign in.command');
    const config = join(dir, 'screenrc');
    await writeFile(terminal, ATTACH, { mode: 0o700 });
    await writeFile(config, 'autodetach off\ndeflog off\ndefscrollback 0\nstartup_message off\n', { mode: 0o600 });
    await run('/usr/bin/open', ['-b', 'com.apple.Terminal', terminal], { cwd: homedir(), env: { PATH: '/usr/bin:/bin' }, timeout: OPEN_TIMEOUT_MS });
    const deadline = Date.now() + OPEN_TIMEOUT_MS;
    while (!await present(join(dir, 'opened'))) {
      if (Date.now() >= deadline) return false;
      await delay(100);
    }
    const done = join(dir, 'done');
    const completed = await new Promise<boolean>((resolve) => {
      const host = spawn('/usr/bin/screen', ['-D', '-m', '-c', config, '-S', 'login', '/bin/sh', '-c', LOGIN, 'login', done, file, ...args], {
        cwd: homedir(), env: { ...env, SCREENDIR: dir, SYSSCREENRC: '/dev/null' }, stdio: 'ignore',
        timeout: LOGIN_TIMEOUT_MS, killSignal: 'SIGTERM',
      });
      host.once('error', () => resolve(false));
      host.once('exit', code => resolve(code === 0));
    });
    return completed && await present(done);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
