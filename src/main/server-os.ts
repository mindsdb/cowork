// What desktop main asks the operating system about the server it spawns: who
// listens on a port, which command a process runs, whether a listener belongs
// to the process tree main started, and how to stop that tree. Desktop main
// stops only a process it started (server-record.ts names it); nothing here
// ends a process by the port it holds.

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';

/** stdout of one command, or null when it failed or timed out. No shell. */
function run(cmd: string, args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      resolve(err ? null : String(stdout));
    });
  });
}

const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-Command'];

/* Linux: the inodes of the sockets listening on `port`, from /proc/net/tcp and
   tcp6. State 0A is LISTEN; the local address ends in the port in hex. */
function linuxListenerInodes(port: number): Set<string> | null {
  const inodes = new Set<string>();
  const portHex = `:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  let readAny = false;
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text: string;
    try {
      text = fs.readFileSync(table, 'utf-8');
      readAny = true;
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 10) continue;
      if (cols[3] !== '0A' || !cols[1].endsWith(portHex)) continue;
      inodes.add(cols[9]);
    }
  }
  return readAny ? inodes : null;
}

/* Linux: the processes this user can see that hold one of `inodes`. */
function linuxPidsHolding(inodes: Set<string>): { pids: number[]; found: Set<string> } {
  const wanted = new Set([...inodes].map((inode) => `socket:[${inode}]`));
  const pids = new Set<number>();
  const found = new Set<string>();
  let entries: string[] = [];
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return { pids: [], found };
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let fds: string[];
    try {
      fds = fs.readdirSync(`/proc/${entry}/fd`);
    } catch {
      continue; // another user's process, or gone
    }
    for (const fd of fds) {
      let target: string;
      try {
        target = fs.readlinkSync(`/proc/${entry}/fd/${fd}`);
      } catch {
        continue;
      }
      if (wanted.has(target)) {
        pids.add(Number(entry));
        found.add(target);
      }
    }
  }
  return { pids: [...pids], found };
}

/* Windows: `netstat -ano` rows listening on `port`. Nothing about the state
   column can be trusted: the word is localized (ABHÖREN, ESCUCHANDO), and some
   locales render it as two words (IN ASCOLTO), which shifts every later
   column. Two things that are not localized carry the match instead: the
   foreign-address column, where a listening socket is the only TCP row with an
   all-zero peer, and the PID, which is always the last column. */
export function parseNetstatListeners(stdout: string, port: number): number[] {
  const pids = new Set<number>();
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue; // UDP rows have no state column
    if (!/^TCP/i.test(cols[0])) continue;
    if (!cols[1].endsWith(`:${port}`)) continue;
    if (cols[2] !== '0.0.0.0:0' && cols[2] !== '[::]:0') continue;
    const pid = Number(cols[cols.length - 1]);
    if (pid > 0) pids.add(pid);
  }
  return [...pids];
}

/**
 * The processes listening on `port`. An empty array means nothing listens
 * there. Null means the lookup could not answer: the tool failed, or (on Linux)
 * a listener exists that belongs to a process this user cannot see.
 */
export async function listenerPids(port: number): Promise<number[] | null> {
  if (process.platform === 'win32') {
    const stdout = await run('netstat', ['-ano'], 4000);
    return stdout === null ? null : parseNetstatListeners(stdout, port);
  }
  if (process.platform === 'linux') {
    const inodes = linuxListenerInodes(port);
    if (inodes === null) return null;
    if (inodes.size === 0) return [];
    const { pids, found } = linuxPidsHolding(inodes);
    return found.size === inodes.size ? pids : null;
  }
  // lsof exits 1 when nothing matches, which reads here as "nothing listens".
  return new Promise((resolve) => {
    execFile('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { timeout: 3000 }, (err, stdout) => {
      const out = String(stdout ?? '').trim();
      if (err && out === '' && Number((err as { code?: unknown }).code) === 1) { resolve([]); return; }
      if (err && out === '') { resolve(null); return; }
      resolve([...new Set(out.split('\n').map(Number).filter((pid) => pid > 0))]);
    });
  });
}

/* POSIX: each pid's process group, from one `ps` call. */
async function processGroups(pids: number[]): Promise<Map<number, number> | null> {
  const stdout = await run('ps', ['-o', 'pid=,pgid=', '-p', pids.join(',')], 3000);
  if (stdout === null) return null;
  const groups = new Map<number, number>();
  for (const line of stdout.split('\n')) {
    const [pid, pgid] = line.trim().split(/\s+/).map(Number);
    if (pid > 0 && pgid > 0) groups.set(pid, pgid);
  }
  return groups;
}

/* Windows: `rootPid` and every process descended from it. */
async function windowsTree(rootPid: number): Promise<Set<number> | null> {
  const stdout = await run('powershell.exe', [
    ...POWERSHELL_ARGS,
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
  ], 8000);
  if (stdout === null) return null;
  const children = new Map<number, number[]>();
  for (const line of stdout.split(/\r?\n/)) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (!(pid > 0) || !(parent >= 0)) continue;
    const list = children.get(parent) ?? [];
    list.push(pid);
    children.set(parent, list);
  }
  const tree = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    for (const child of children.get(queue.shift() as number) ?? []) {
      if (!tree.has(child)) { tree.add(child); queue.push(child); }
    }
  }
  return tree;
}

/**
 * Whether every process listening on `port` belongs to the process tree that
 * `rootPid` leads: its process group on macOS and Linux (desktop main spawns
 * the server detached, so it leads its own group), its descendants on Windows.
 * Such a listener runs as this OS user. False when nothing listens, when a
 * listener is someone else's, and when the lookup cannot answer.
 */
export async function listenersBelongTo(port: number, rootPid: number): Promise<boolean> {
  const pids = await listenerPids(port);
  if (!pids || pids.length === 0) return false;
  if (process.platform === 'win32') {
    const tree = await windowsTree(rootPid);
    return tree !== null && pids.every((pid) => tree.has(pid));
  }
  const groups = await processGroups(pids);
  return groups !== null && pids.every((pid) => groups.get(pid) === rootPid);
}

/** The command line `pid` runs, or null when it is gone or cannot be read. */
export async function commandLineOf(pid: number): Promise<string | null> {
  if (process.platform === 'win32') {
    const stdout = await run('powershell.exe', [
      ...POWERSHELL_ARGS,
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}").CommandLine`,
    ], 8000);
    const line = stdout?.trim() ?? '';
    return line === '' ? null : line;
  }
  if (process.platform === 'linux') {
    try {
      const raw = fs.readFileSync(`/proc/${Math.trunc(pid)}/cmdline`, 'utf-8');
      const line = raw.split('\0').filter(Boolean).join(' ');
      return line === '' ? null : line;
    } catch {
      return null;
    }
  }
  const stdout = await run('ps', ['-o', 'command=', '-p', String(Math.trunc(pid))], 3000);
  const line = stdout?.trim() ?? '';
  return line === '' ? null : line;
}

/** Whether `pid` still exists, this user's or not. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!isAlive(pid)) return true;
    await sleep(100);
  }
  return !isAlive(pid);
}

/**
 * Stop `pid` and its children: its process group on macOS and Linux, its
 * process tree on Windows. A paused process gets SIGCONT beside SIGTERM, so
 * it can act on it. Returns whether `pid` is gone.
 */
export async function stopProcessTree(pid: number, graceMs = 2000): Promise<boolean> {
  if (process.platform === 'win32') {
    await run('taskkill', ['/F', '/T', '/PID', String(Math.trunc(pid))], 4000);
    return waitGone(pid, graceMs);
  }
  const signal = (sig: NodeJS.Signals) => {
    try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch {} }
  };
  signal('SIGTERM');
  signal('SIGCONT');
  if (await waitGone(pid, graceMs)) return true;
  signal('SIGKILL');
  return waitGone(pid, 1000);
}

/**
 * Whether something already holds `port` on `host`: a connection gets through,
 * or a bind is refused. A process paused with SIGSTOP still accepts
 * connections into its backlog, so it reads as holding the port.
 */
export function portIsHeld(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    let settled = false;
    const done = (held: boolean | 'bind') => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (held !== 'bind') { resolve(held); return; }
      const srv = net.createServer();
      srv.once('error', () => resolve(true));
      srv.listen(port, host, () => srv.close(() => resolve(false)));
    };
    socket.setTimeout(500, () => done(true));
    socket.once('connect', () => done(true));
    socket.once('error', (err: NodeJS.ErrnoException) => done(err.code === 'ECONNREFUSED' ? 'bind' : true));
  });
}
