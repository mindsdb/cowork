/* The operating-system lookups behind the server start, against real
   processes and real ports on macOS and Linux, and the Windows netstat parse. */
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import {
  descendantsStopped,
  descendedFrom,
  endProcesses,
  judgeListeners,
  listenerPids,
  parseNetstatListeners,
  portIsHeld,
  processIdentity,
  processStartedAt,
  processTree,
  signalWriterTree,
  sleep,
  stopProcessTree,
  writerGroupStopped,
} from './server-os';

/** A script that listens on a free port at `host` and prints the port. */
function listenScript(host: string): string {
  return `
const net = require('net');
net.createServer().listen(0, '${host}', function () { process.stdout.write(String(this.address().port) + '\\n'); });
`;
}

const started: ChildProcess[] = [];

/** A process listening on a free port, spawned detached (its own process
 *  group) unless `detached` is false. */
function listener(detached = true, host = '127.0.0.1'): Promise<{ proc: ChildProcess; port: number }> {
  const proc = spawn(process.execPath, ['-e', listenScript(host)], { detached, stdio: ['ignore', 'pipe', 'inherit'] });
  started.push(proc);
  return new Promise((resolve) => proc.stdout?.once('data', (d) => resolve({ proc, port: Number(String(d).trim()) })));
}

afterEach(() => {
  for (const proc of started.splice(0)) {
    try { process.kill(-(proc.pid as number), 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
  }
});

describe('descendedFrom', () => {
  const row = (pid: number, ppid: number) => ({ pid, ppid, pgid: pid, stat: 'S', startedAt: 'start' });
  it('takes the root and its descendants by parent, root first, and nothing for a pid that is gone', () => {
    const rows = [row(1, 0), row(10, 1), row(11, 10), row(12, 11), row(20, 1), row(13, 10)];
    expect(descendedFrom(rows, 10).map(entry => entry.pid)).toEqual([10, 11, 13, 12]);
    expect(descendedFrom(rows, 99)).toEqual([]);
  });
});

describe('parseNetstatListeners', () => {
  it('takes only listening TCP rows on the port, in any state word', () => {
    const out = [
      '  TCP    127.0.0.1:27903      0.0.0.0:0              IN ASCOLTO       9911',
      '  TCP    [::]:27903           [::]:0                 ABHÖREN          9912',
      '  TCP    127.0.0.1:27903      127.0.0.1:443          ESTABLISHED      777',
      '  TCP    127.0.0.1:279030     0.0.0.0:0              LISTENING        555',
      '  UDP    127.0.0.1:27903      *:*                                     123',
    ].join('\r\n');

    expect(parseNetstatListeners(out, 27903).sort()).toEqual([9911, 9912]);
  });
});

it('leaves a Windows or unsupported writer registered when a group stop cannot be observed', async () => {
  expect(await writerGroupStopped(process.pid, 'win32')).toBeNull();
  expect(await writerGroupStopped(process.pid, 'freebsd')).toBeNull();
});

describe.skipIf(process.platform === 'win32')('the lookups on macOS and Linux', () => {
  let tools: string | undefined;
  let observer: string | undefined;
  beforeAll(() => {
    if (process.platform !== 'darwin') return;
    tools = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-writer-session-'));
    observer = path.join(tools, 'writer-session');
    execFileSync('xcrun', ['clang', '-Wall', '-Werror', path.join(__dirname, '../../scripts/factory-writer-session.c'), '-o', observer]);
  });
  afterAll(() => { if (tools) fs.rmSync(tools, { recursive: true, force: true }); });
  const parked = (pid: number) => writerGroupStopped(pid, process.platform, observer);
  it('finds the process listening on a port, and nothing on a free one', async () => {
    const { proc, port } = await listener();

    expect(await listenerPids(port)).toEqual([proc.pid]);
    const free = await new Promise<number>((resolve) => {
      const srv = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (srv.address() as net.AddressInfo).port;
        srv.close(() => resolve(p));
      });
    });
    expect(await listenerPids(free)).toEqual([]);
  });

  it("judges a listener ours when it is in the tree the server leads, and foreign otherwise", async () => {
    const { proc, port } = await listener();
    const pid = proc.pid as number;

    expect(await judgeListeners(port, { rootPid: pid, provenPid: null })).toEqual({ verdict: 'ours' });
    expect(await judgeListeners(port, { rootPid: process.pid, provenPid: null })).toEqual({ verdict: 'foreign', pid });
  });

  it('judges a listener against the pid the server proved, with no process tree', async () => {
    const { proc, port } = await listener();
    const pid = proc.pid as number;

    expect(await judgeListeners(port, { rootPid: process.pid, provenPid: pid })).toEqual({ verdict: 'ours' });
    expect(await judgeListeners(port, { rootPid: pid, provenPid: pid + 1 })).toEqual({ verdict: 'foreign', pid });
  });

  it('judges a port nobody listens on as not ours', async () => {
    const { proc, port } = await listener();
    proc.kill('SIGKILL');
    await new Promise((r) => proc.once('exit', r));

    expect(await judgeListeners(port, { rootPid: proc.pid as number, provenPid: null })).toEqual({ verdict: 'foreign', pid: null });
  });

  it('finds a listener on [::1], which a bind on 127.0.0.1 does not see', async () => {
    const { proc, port } = await listener(true, '::1');

    expect(await listenerPids(port)).toEqual([proc.pid]);
    expect(await portIsHeld(port, '127.0.0.1')).toBe(false);
  });

  it('reads the command line a process runs and when it started', async () => {
    const { proc } = await listener();
    const pid = proc.pid as number;

    const identity = await processIdentity(pid);

    expect(identity?.commandLine).toContain(process.execPath);
    expect(identity?.startedAt).toBeTruthy();
    expect(await processStartedAt(pid)).toBe(identity?.startedAt);
    // Process 1 started long before this test; this worker may have started within the same second as the listener.
    const initStartedAt = await processStartedAt(1);
    expect(initStartedAt).toBeTruthy();
    expect(initStartedAt).not.toBe(identity?.startedAt);
  });

  it('observes the whole disposable writer group before cleanup, including its child', async () => {
    const script = `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
      child.on('spawn', () => process.stdout.write('ready')); setInterval(() => {}, 1000);`;
    const writer = spawn(process.execPath, ['-e', script], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => { writer.stdout.once('data', () => resolve()); writer.once('error', reject); });
    const pid = writer.pid!;
    try {
      process.kill(pid, 'SIGSTOP');
      expect(await parked(pid)).toBe(false);
      process.kill(-pid, 'SIGSTOP');
      expect(await parked(pid)).toBe(true);
      process.kill(-pid, 'SIGCONT');
      expect(await parked(pid)).toBe(false);
    } finally {
      const exited = new Promise(resolve => writer.once('exit', resolve));
      process.kill(-pid, 'SIGKILL');
      await exited;
    }
  });

  /* A writer as the pty hosts claude, its own group's leader, that runs a
     command as Claude Code's Bash tool does: the leader of a session of its
     own, which marks each SIGTERM it gets. */
  async function writerWithCommand(): Promise<{ leader: ChildProcess; command: number; marks: string }> {
    const marks = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-tree-')), 'marks');
    const script = [
      'import os, signal, sys',
      'if os.fork() == 0:',
      '    os.setsid()',
      `    signal.signal(signal.SIGTERM, lambda *_: open(${JSON.stringify(marks)}, "a").write("command-term\\n"))`,
      '    print(os.getpid(), flush=True)',
      '    while True: signal.pause()',
      'else:',
      '    while True: signal.pause()',
    ].join('\n');
    const leader = spawn('python3', ['-c', script], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    started.push(leader);
    const command = await new Promise<number>((resolve, reject) => {
      leader.stdout!.once('data', data => resolve(Number(data.toString().trim())));
      leader.once('error', reject);
    });
    return { leader, command, marks };
  }

  /* Whether `pid` runs: a zombie its parent hasn't reaped yet has ended. */
  const running = async (pid: number) => !/^Z/.test((await processTree(pid))?.[0].stat ?? 'Z');

  it("reads a writer's command in a session of its own as part of its tree, which the group signal misses", async () => {
    const { leader, command } = await writerWithCommand();
    try {
      const tree = await processTree(leader.pid!);
      expect(tree?.map(row => row.pid)).toEqual([leader.pid, command]);
      expect(tree?.[1]).toMatchObject({ ppid: leader.pid, pgid: command });
      process.kill(-leader.pid!, 'SIGSTOP');
      expect(await descendantsStopped(leader.pid!)).toBe(false);
      expect(await signalWriterTree(leader.pid!, 'SIGSTOP')).toBe(true);
      expect(await descendantsStopped(leader.pid!)).toBe(true);
      expect((await processTree(leader.pid!))?.map(row => row.stat[0])).toEqual(['T', 'T']);
      expect(await signalWriterTree(leader.pid!, 'SIGCONT')).toBe(true);
      expect((await processTree(leader.pid!))?.some(row => row.stat.startsWith('T'))).toBe(false);
    } finally {
      process.kill(command, 'SIGKILL');
    }
  });

  it("ends a stopped CLI's command after the CLI's group is gone, from the tree read before", async () => {
    const { leader, command, marks } = await writerWithCommand();
    try {
      await signalWriterTree(leader.pid!, 'SIGSTOP');
      const tree = (await processTree(leader.pid!))!;
      const exited = new Promise(resolve => leader.once('exit', resolve));
      process.kill(-leader.pid!, 'SIGKILL');
      await exited;
      expect(await running(command)).toBe(true);
      expect(await processTree(leader.pid!)).toBeNull();
      await endProcesses(tree);
      await sleep(100);
      expect(await running(command)).toBe(false);
      expect(fs.existsSync(marks)).toBe(false);
    } finally {
      try { process.kill(command, 'SIGKILL'); } catch { /* gone */ }
    }
  });

  it('sends SIGTERM first with a grace, and signals no process whose start differs from the read', async () => {
    const { leader, command, marks } = await writerWithCommand();
    try {
      const tree = (await processTree(leader.pid!))!;
      await endProcesses(tree.map(row => ({ ...row, startedAt: 'Thu Jan  1 00:00:00 1970' })), 200);
      expect(await running(leader.pid!) && await running(command)).toBe(true);
      await endProcesses(tree.slice(1), 300);
      await sleep(100);
      expect(fs.readFileSync(marks, 'utf-8')).toBe('command-term\n');
      expect(await running(command)).toBe(false);
      expect(await running(leader.pid!)).toBe(true);
    } finally {
      try { process.kill(command, 'SIGKILL'); } catch { /* gone */ }
    }
  });

  it('keeps the checkout when a child runs in a separate job-control group of the hosted session', async () => {
    const script = [
      'import os, signal',
      'if os.fork() == 0:',
      '    os.setpgid(0, 0)',
      '    print(os.getpid(), flush=True)',
      '    signal.pause()',
      'else:',
      '    os.wait()',
    ].join('\n');
    const leader = spawn('python3', ['-c', script], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    const child = await new Promise<number>((resolve, reject) => {
      leader.stdout.once('data', data => resolve(Number(data.toString().trim())));
      leader.once('error', reject);
      leader.once('exit', () => reject(new Error('writer exited before establishing its job group')));
    });
    try {
      process.kill(-leader.pid!, 'SIGSTOP');
      expect(await parked(leader.pid!)).toBe(false);
    } finally {
      const exited = new Promise(resolve => leader.once('exit', resolve));
      process.kill(-leader.pid!, 'SIGCONT');
      process.kill(child, 'SIGTERM');
      await exited;
    }
  });

  it('reads a port as held while a process listens on it, even a paused one', async () => {
    const { proc, port } = await listener();
    process.kill(proc.pid as number, 'SIGSTOP');

    expect(await portIsHeld(port, '127.0.0.1')).toBe(true);

    proc.kill('SIGKILL');
    await new Promise((r) => proc.once('exit', r));
    expect(await portIsHeld(port, '127.0.0.1')).toBe(false);
  });

  it('stops a paused process tree', async () => {
    const { proc } = await listener();
    process.kill(proc.pid as number, 'SIGSTOP');

    expect(await stopProcessTree(proc.pid as number)).toBe(true);
  });

  it('signals the leader before its group, and ends a member that outlives it', async () => {
    // The leader marks its SIGTERM, starts a child in its group that marks
    // its own and then ignores it, and exits on SIGTERM after a moment.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-stop-order-'));
    const marks = path.join(dir, 'marks');
    const child = `
      const fs = require('fs');
      process.on('SIGTERM', () => fs.appendFileSync(${JSON.stringify(marks)}, 'child-term\\n'));
      process.stdout.write(String(process.pid) + '\\n');
      setInterval(() => {}, 1000);
    `;
    const leader = `
      const fs = require('fs');
      const { spawn } = require('child_process');
      const kid = spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: ['ignore', 'pipe', 'inherit'] });
      kid.stdout.once('data', (d) => process.stdout.write(String(d)));
      process.on('SIGTERM', () => {
        fs.appendFileSync(${JSON.stringify(marks)}, 'leader-term\\n');
        setTimeout(() => process.exit(0), 200);
      });
      setInterval(() => {}, 1000);
    `;
    const proc = spawn(process.execPath, ['-e', leader], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    started.push(proc);
    const childPid = await new Promise<number>((resolve) => proc.stdout?.once('data', (d) => resolve(Number(String(d).trim()))));
    await sleep(200);

    try {
      expect(await stopProcessTree(proc.pid as number)).toBe(true);

      expect(fs.readFileSync(marks, 'utf-8').trim().split('\n')).toEqual(['leader-term', 'child-term']);
      expect(() => process.kill(childPid, 0)).toThrow();
    } finally {
      try { process.kill(childPid, 'SIGKILL'); } catch { /* gone */ }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
