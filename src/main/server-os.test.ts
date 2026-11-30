// The operating-system lookups behind the server start, against real
// processes and real ports on macOS and Linux, and the Windows netstat parse.
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import * as net from 'net';
import {
  commandLineOf,
  listenerPids,
  listenersBelongTo,
  parseNetstatListeners,
  portIsHeld,
  stopProcessTree,
} from './server-os';

const LISTEN = `
const net = require('net');
net.createServer().listen(0, '127.0.0.1', function () { process.stdout.write(String(this.address().port) + '\\n'); });
`;

const started: ChildProcess[] = [];

/** A process listening on a free port, spawned detached (its own process
 *  group) unless `detached` is false. */
function listener(detached = true): Promise<{ proc: ChildProcess; port: number }> {
  const proc = spawn(process.execPath, ['-e', LISTEN], { detached, stdio: ['ignore', 'pipe', 'inherit'] });
  started.push(proc);
  return new Promise((resolve) => proc.stdout?.once('data', (d) => resolve({ proc, port: Number(String(d).trim()) })));
}

afterEach(() => {
  for (const proc of started.splice(0)) {
    try { process.kill(-(proc.pid as number), 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
  }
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

describe.skipIf(process.platform === 'win32')('the lookups on macOS and Linux', () => {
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

  it("says a listener belongs to the tree it leads, and not to another process's", async () => {
    const { proc, port } = await listener();

    expect(await listenersBelongTo(port, proc.pid as number)).toBe(true);
    expect(await listenersBelongTo(port, process.pid)).toBe(false);
  });

  it('says a free port has no listener of ours', async () => {
    const { proc, port } = await listener();
    proc.kill('SIGKILL');
    await new Promise((r) => proc.once('exit', r));

    expect(await listenersBelongTo(port, proc.pid as number)).toBe(false);
  });

  it('reads the command line a process runs', async () => {
    const { proc } = await listener();

    expect(await commandLineOf(proc.pid as number)).toContain(process.execPath);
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
});
