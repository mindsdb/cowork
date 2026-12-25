/* What desktop main asks the operating system about the server it spawns: who
   listens on a port, which command a process runs and when it started, whether
   a listener is the server main spawned, and how to stop that server's
   processes. Desktop main stops only a process it started (server-record.ts
   names it); nothing here ends a process by the port it holds. */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import { join } from 'node:path';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** stdout of one command, or null when it failed or timed out. No shell. */
function run(cmd: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, ...(env ? { env } : {}) }, (err, stdout) => {
      resolve(err ? null : String(stdout));
    });
  });
}

/* Windows PowerShell 5.1 loads its modules from PSModulePath. Cowork started
   from a PowerShell 7 terminal inherits PowerShell 7's value, and 5.1 then
   cannot load Get-CimInstance. Without the variable, 5.1 builds its own. Its
   redirected output defaults to the OEM code page; UTF-8 keeps a command line
   with non-ASCII characters (a user folder's name) readable here. */
function powershell(command: string, timeoutMs: number): Promise<string | null> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'),
  );
  const utf8 = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ';
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', utf8 + command], timeoutMs, env);
}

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
  let entries: string[];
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

/** The tool each platform's listener lookup runs, for a message that names it. */
export function listenerLookupTool(): string {
  if (process.platform === 'win32') return 'netstat';
  if (process.platform === 'linux') return '/proc';
  return 'lsof';
}

/* The listeners on `port`: the pids this user can see, and whether a listener
   belongs to a process this user cannot see (Linux, another user's). Null when
   the lookup could not answer. On macOS, lsof run as this user lists no other
   user's socket, so `hidden` is always false there. */
async function lookUpListeners(port: number): Promise<{ pids: number[]; hidden: boolean } | null> {
  if (process.platform === 'win32') {
    const stdout = await run('netstat', ['-ano'], 4000);
    return stdout === null ? null : { pids: parseNetstatListeners(stdout, port), hidden: false };
  }
  if (process.platform === 'linux') {
    const inodes = linuxListenerInodes(port);
    if (inodes === null) return null;
    if (inodes.size === 0) return { pids: [], hidden: false };
    const { pids, found } = linuxPidsHolding(inodes);
    return { pids, hidden: found.size < inodes.size };
  }
  /* lsof exits 1 both when nothing matches and on an error; only an error
     writes to stderr (-t turns warnings off). So exit 1 with nothing on stdout
     or stderr reads as "nothing listens", and any other failure as a lookup
     that could not answer. */
  return new Promise((resolve) => {
    execFile('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { timeout: 3000 }, (err, stdout, stderr) => {
      const out = String(stdout ?? '').trim();
      const nothingListens = Number((err as { code?: unknown } | null)?.code) === 1 && String(stderr ?? '').trim() === '';
      if (err && out === '' && nothingListens) { resolve({ pids: [], hidden: false }); return; }
      if (err && out === '') { resolve(null); return; }
      resolve({ pids: [...new Set(out.split('\n').map(Number).filter((pid) => pid > 0))], hidden: false });
    });
  });
}

/**
 * The processes listening on `port`. An empty array means nothing listens
 * there. Null means the lookup could not answer: the tool failed, or (on Linux)
 * a listener exists that belongs to a process this user cannot see.
 */
export async function listenerPids(port: number): Promise<number[] | null> {
  const found = await lookUpListeners(port);
  return found === null || found.hidden ? null : found.pids;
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
  const stdout = await powershell(
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
    8000,
  );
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

/** Who listens on the port of a server main spawned:
 *  - ours: only that server;
 *  - foreign: another process too, named when this user can see it (`pid`);
 *  - unknown: the lookup could not answer, and `tool` names what failed. */
export type ListenerVerdict =
  | { readonly verdict: 'ours' }
  | { readonly verdict: 'foreign'; readonly pid: number | null }
  | { readonly verdict: 'unknown'; readonly tool: string };

/**
 * Judges the listeners on `port` against the server main spawned.
 *
 * `provenPid` is the pid the server bound into its /health proof
 * (`server_pid`). A server that sends one must be the only listener, so the
 * start needs no process tree. An older server sends none, and every listener
 * must then belong to the tree `rootPid` leads: its process group on macOS and
 * Linux (main spawns the server detached, so it leads its own group), its
 * descendants on Windows.
 */
export async function judgeListeners(port: number, server: { rootPid: number; provenPid: number | null }): Promise<ListenerVerdict> {
  const found = await lookUpListeners(port);
  if (found === null) return { verdict: 'unknown', tool: listenerLookupTool() };
  const { pids, hidden } = found;
  if (hidden || pids.length === 0) return { verdict: 'foreign', pid: null };
  if (server.provenPid !== null) {
    const other = pids.find((pid) => pid !== server.provenPid);
    return other === undefined ? { verdict: 'ours' } : { verdict: 'foreign', pid: other };
  }
  if (process.platform === 'win32') {
    const tree = await windowsTree(server.rootPid);
    if (tree === null) return { verdict: 'unknown', tool: 'PowerShell' };
    const other = pids.find((pid) => !tree.has(pid));
    return other === undefined ? { verdict: 'ours' } : { verdict: 'foreign', pid: other };
  }
  const groups = await processGroups(pids);
  if (groups === null) return { verdict: 'unknown', tool: 'ps' };
  const other = pids.find((pid) => groups.get(pid) !== server.rootPid);
  return other === undefined ? { verdict: 'ours' } : { verdict: 'foreign', pid: other };
}

/** What identifies a running process: its command line, and its start time in
 *  the platform's own form (null when only the start time can't be read). */
export interface ProcessIdentity {
  readonly commandLine: string;
  readonly startedAt: string | null;
}

/* Linux: field 22 of /proc/<pid>/stat, the start time in clock ticks since
   boot. The command name before it can hold spaces and parentheses, so the
   fields are counted from the last ")". */
function linuxStartedAt(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf-8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[19] ?? null;
  } catch {
    return null;
  }
}

/** When `pid` started, or null when it is gone or the time cannot be read. */
export async function processStartedAt(pid: number): Promise<string | null> {
  const id = Math.trunc(pid);
  if (process.platform === 'win32') {
    const stdout = await powershell(`(Get-CimInstance Win32_Process -Filter "ProcessId=${id}").CreationDate.ToFileTimeUtc()`, 8000);
    const line = stdout?.trim() ?? '';
    return line === '' ? null : line;
  }
  if (process.platform === 'linux') return linuxStartedAt(id);
  const stdout = await run('ps', ['-o', 'lstart=', '-p', String(id)], 3000, { ...process.env, LC_ALL: 'C' });
  const line = stdout?.trim() ?? '';
  return line === '' ? null : line;
}

/** The command line `pid` runs and when it started, or null when it is gone or
 *  its command line cannot be read. */
export async function processIdentity(pid: number): Promise<ProcessIdentity | null> {
  const id = Math.trunc(pid);
  if (process.platform === 'win32') {
    const stdout = await powershell(
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${id}"; if ($p) { $p.CreationDate.ToFileTimeUtc(); $p.CommandLine }`,
      8000,
    );
    const [startedAt = '', ...rest] = (stdout ?? '').split(/\r?\n/);
    const commandLine = rest.join(' ').trim();
    return commandLine === '' ? null : { commandLine, startedAt: startedAt.trim() || null };
  }
  let commandLine: string;
  if (process.platform === 'linux') {
    try {
      commandLine = fs.readFileSync(`/proc/${id}/cmdline`, 'utf-8').split('\0').filter(Boolean).join(' ');
    } catch {
      return null;
    }
  } else {
    commandLine = (await run('ps', ['-o', 'command=', '-p', String(id)], 3000))?.trim() ?? '';
  }
  if (commandLine === '') return null;
  return { commandLine, startedAt: await processStartedAt(id) };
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

/** Confirm every member of the hosted PTY session is parked by our group signal.
 * A separate job-control group retains the lease until it exits. */
export async function writerGroupStopped(pid: number, platform = process.platform,
  macObserver = join(__dirname, 'factory', 'writer-session')): Promise<boolean | null> {
  if (platform !== 'darwin' && platform !== 'linux') return null;
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  const id = String(pid);
  const args = platform === 'darwin' ? [id] : ['--sid', id, '-L', '-o', 'pid=,pgid=,stat='];
  const command = platform === 'darwin' ? macObserver : '/bin/ps';
  const deadline = Date.now() + 750;
  let previous: string | undefined;
  while (Date.now() < deadline) {
    const output = await run(command, args, Math.max(1, deadline - Date.now()));
    if (!output?.trim()) return false;
    const members: string[] = [];
    let leaderStopped = false;
    let allStopped = true;
    for (const line of output.trim().split('\n')) {
      const [member, group, state, extra] = line.trim().split(/\s+/);
      if (!/^\d+$/.test(member) || group !== id || !state || extra) return false;
      if (member === id && state.startsWith('T')) leaderStopped = true;
      if (!/^[TZ]/.test(state)) allStopped = false;
      members.push(member);
    }
    // Two stable snapshots include children forked while the group signal was in flight.
    const snapshot = leaderStopped && allStopped ? members.sort().join(',') : undefined;
    if (snapshot !== undefined && snapshot === previous) return true;
    previous = snapshot;
    await sleep(20);
  }
  return false;
}

/* POSIX: whether any process is left in the group `pgid` leads. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function waitUntil(done: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (done()) return true;
    await sleep(100);
  }
  return done();
}

/** POSIX: send `signal` to the group `pid` leads, or to `pid` alone when it
 *  leads none. */
export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(-pid, signal); } catch { try { process.kill(pid, signal); } catch { /* gone */ } }
}

/**
 * POSIX: end what is left of the group `pid` led, once the leader is gone,
 * within `graceMs`: SIGTERM, then SIGKILL for what outlives half of it.
 * Returns whether the group is gone.
 */
export async function endGroup(pid: number, graceMs: number): Promise<boolean> {
  if (!groupAlive(pid)) return true;
  signalGroup(pid, 'SIGTERM');
  if (await waitUntil(() => !groupAlive(pid), graceMs / 2)) return true;
  signalGroup(pid, 'SIGKILL');
  return waitUntil(() => !groupAlive(pid), graceMs / 2);
}

/**
 * Stop `pid` and its children: its process group on macOS and Linux, its
 * process tree on Windows. Returns whether `pid` and its group are gone.
 *
 * On macOS and Linux the leader gets SIGTERM alone first, beside a SIGCONT to
 * the group so a paused process can act on it. The server then stops its own
 * children (Code mode runtimes, artifact backends) and ends its tasks; a
 * signal to the whole group would reach those children before the server's
 * shutdown does. Whatever of the group outlives the leader is ended after it.
 */
export async function stopProcessTree(pid: number, graceMs = 2000): Promise<boolean> {
  if (process.platform === 'win32') {
    await run('taskkill', ['/F', '/T', '/PID', String(Math.trunc(pid))], 4000);
    return waitUntil(() => !isAlive(pid), graceMs);
  }
  signalGroup(pid, 'SIGCONT');
  try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  if (!(await waitUntil(() => !isAlive(pid), graceMs))) {
    signalGroup(pid, 'SIGKILL');
    if (!(await waitUntil(() => !isAlive(pid), 1000))) return false;
  }
  return endGroup(pid, 2000);
}

/** One process as `ps` lists it: its parent, its group, its state (`T` while
 *  stopped) and its start, which tells it from a later process with its pid. */
export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly stat: string;
  readonly startedAt: string;
}

/* macOS and Linux: every process, or null when `ps` can't list them. The
   start is ps's lstart, which holds spaces, so it comes last. */
async function listProcesses(): Promise<ProcessRow[] | null> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return null;
  const stdout = await run('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,lstart='], 3000, { ...process.env, LC_ALL: 'C' });
  if (stdout === null) return null;
  const rows: ProcessRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), stat: match[4], startedAt: match[5] });
  }
  return rows;
}

/* `pid`'s row in `rows` and every row descended from it, by parent. */
export function descendedFrom(rows: readonly ProcessRow[], pid: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) children.set(row.ppid, [...children.get(row.ppid) ?? [], row]);
  const tree = rows.filter(row => row.pid === pid);
  for (let i = 0; i < tree.length; i++) {
    for (const child of children.get(tree[i].pid) ?? []) if (child.pid !== pid) tree.push(child);
  }
  return tree;
}

/**
 * macOS and Linux: `pid` and every process descended from it, `pid` first, or
 * null when `ps` can't list them or `pid` is gone. Claude Code starts each
 * Bash command as the leader of a session of its own, so a signal to the
 * group `pid` leads misses them, and they lose `pid` as their parent once it
 * exits: a stop reads the tree before it signals.
 */
export async function processTree(pid: number): Promise<ProcessRow[] | null> {
  const rows = await listProcesses();
  const tree = rows && descendedFrom(rows, Math.trunc(pid));
  return tree?.length ? tree : null;
}

/* Sends `signal` to each process of `tree` that still runs as `ps` listed
   it, with the same start, and to the group each one of those leads, which
   holds what it started that has since lost it as its parent. */
async function signalProcesses(tree: readonly ProcessRow[], signal: NodeJS.Signals): Promise<boolean> {
  const now = await listProcesses();
  if (now === null) return false;
  const running = new Map(now.map(row => [row.pid, row]));
  let left = false;
  for (const row of tree) {
    const same = running.get(row.pid);
    if (!same || same.startedAt !== row.startedAt) continue;
    left = true;
    if (same.pgid === same.pid) signalGroup(same.pid, signal);
    else try { process.kill(same.pid, signal); } catch { /* gone */ }
  }
  return left;
}

/**
 * macOS and Linux: ends `tree`, as processTree read it. With a `graceMs`,
 * SIGTERM first, so a CLI runs its SessionEnd hooks, then SIGKILL to what
 * outlives the grace; with none, SIGKILL at once, as for a frozen writer,
 * which acts on no other signal and must not run again. Only processes that
 * still run with the start the read saw get a signal, so a pid the OS gave a
 * later process gets none.
 */
export async function endProcesses(tree: readonly ProcessRow[], graceMs = 0): Promise<void> {
  if (graceMs > 0 && await signalProcesses(tree, 'SIGTERM')) {
    const until = Date.now() + graceMs;
    while (Date.now() < until && tree.some(row => isAlive(row.pid))) await sleep(100);
  }
  await signalProcesses(tree, 'SIGKILL');
}

/**
 * macOS and Linux: SIGSTOP or SIGCONT to the writer's pty group, which `pid`
 * leads, and to each group its descendants lead, so its running commands
 * pause and go on with it. False when the pty group's signal fails or the
 * processes can't be listed: a freeze that reached claude but not what it
 * started would let a command keep writing in the folder after the transfer.
 */
export async function signalWriterTree(pid: number, signal: 'SIGSTOP' | 'SIGCONT'): Promise<boolean> {
  try { process.kill(-pid, signal); } catch { return false; }
  const tree = await processTree(pid);
  if (tree === null) return false;
  for (const row of tree) {
    if (row.pgid !== row.pid || row.pid === pid) continue;
    try { process.kill(-row.pid, signal); } catch { /* gone */ }
  }
  return true;
}

/** macOS and Linux: whether every process descended from `pid` is stopped,
 *  in two reads in a row, so a command started while the signals were in
 *  flight counts; null on Windows. */
export async function descendantsStopped(pid: number): Promise<boolean | null> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return null;
  let previous: string | undefined;
  const deadline = Date.now() + 750;
  while (Date.now() < deadline) {
    const tree = await processTree(pid);
    if (tree === null) return false;
    const snapshot = tree.every(row => /^[TZ]/.test(row.stat)) ? tree.map(row => row.pid).sort().join(',') : undefined;
    if (snapshot !== undefined && snapshot === previous) return true;
    previous = snapshot;
    await sleep(20);
  }
  return false;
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
