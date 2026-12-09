import { readFileSync } from 'fs';
import { EventEmitter } from 'events';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { receiptWhenDrained } from './pty-write-drain';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node-pty', () => ({ spawn: spawnMock }));

const NOW = Date.parse('2026-12-06T10:00:00.000Z');

/* A pty with node-pty's write queue, which the test empties as the kernel
   would take the bytes. */
function queuedPty(queued: number) {
  return { _writeStream: { _writeQueue: Array.from({ length: queued }, () => ({ buffer: Buffer.from('x'), offset: 0 })) } };
}

describe("node-pty's private write queue", () => {
  /* Read as text: the native module behind it loads only in Electron. */
  const source = readFileSync(join(__dirname, '..', '..', '..', 'node_modules', 'node-pty', 'lib', 'unixTerminal.js'), 'utf8');

  it.each([
    ['UnixTerminal keeps its write stream as _writeStream', '_this._writeStream = new CustomWriteStream('],
    ['UnixTerminal writes only into that stream', 'UnixTerminal.prototype._write = function (data) {\n        this._writeStream.write(data);'],
    ['the stream starts an empty _writeQueue', 'this._writeQueue = [];'],
    ['write queues the bytes', 'this._writeQueue.push({ buffer: buffer, offset: 0 });'],
    ['the queue drops a write once the fd took all its bytes', '_this._writeQueue.shift();'],
  ])('%s', (_name, line) => {
    expect(source).toContain(line);
  });
});

describe('a receipted write', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('answers at once, in the same tick, for a pty with no write queue', () => {
    const answer = vi.fn();
    receiptWhenDrained({ write: vi.fn() }, '2026-12-06T09:59:59.000Z', NOW + 10_000, answer, () => NOW);
    expect(answer).toHaveBeenCalledExactlyOnceWith(new Date(NOW).toISOString());
  });

  it.each([false, null] as const)('answers %s at once, whatever the queue holds', (wrote) => {
    const answer = vi.fn();
    receiptWhenDrained(queuedPty(2), wrote, NOW + 10_000, answer, () => NOW);
    expect(answer).toHaveBeenCalledExactlyOnceWith(wrote);
  });

  it('answers only once the queue drained, with the time it drained', async () => {
    vi.useFakeTimers({ now: NOW });
    const pty = queuedPty(2);
    const answer = vi.fn();
    receiptWhenDrained(pty, new Date(NOW).toISOString(), NOW + 10_000, answer);
    await vi.advanceTimersByTimeAsync(20);
    expect(answer).not.toHaveBeenCalled();
    pty._writeStream._writeQueue.shift();
    await vi.advanceTimersByTimeAsync(20);
    expect(answer).not.toHaveBeenCalled();
    pty._writeStream._writeQueue.shift();
    await vi.advanceTimersByTimeAsync(5);
    expect(answer).toHaveBeenCalledOnce();
    const [writtenAt] = answer.mock.calls[0] as [string];
    expect(Date.parse(writtenAt)).toBeGreaterThanOrEqual(NOW + 40);
  });

  it('answers null when the write expires before the queue drains', async () => {
    vi.useFakeTimers({ now: NOW });
    const answer = vi.fn();
    receiptWhenDrained(queuedPty(1), new Date(NOW).toISOString(), NOW + 100, answer);
    await vi.advanceTimersByTimeAsync(99);
    expect(answer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5);
    expect(answer).toHaveBeenCalledExactlyOnceWith(null);
  });
});

class FakeParentPort extends EventEmitter {
  postMessage = vi.fn();
  send(data: unknown) {
    this.emit('message', { data });
  }
}

describe("the pty host's receipt", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("waits for node-pty's write queue to drain", async () => {
    const pty = { pid: 4242, onData: () => ({ dispose() {} }), onExit: () => {}, resize: vi.fn(), kill: vi.fn(), ...queuedPty(0), write: vi.fn() };
    pty.write.mockImplementation(() => { pty._writeStream._writeQueue.push({ buffer: Buffer.from('x'), offset: 0 }); });
    spawnMock.mockReturnValue(pty);
    vi.resetModules();
    const parentPort = new FakeParentPort();
    (process as unknown as { parentPort: FakeParentPort }).parentPort = parentPort;
    await import('../coding-pty-host');
    parentPort.send({ type: 'start', claudePath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));

    vi.useFakeTimers({ now: NOW });
    parentPort.send({ type: 'write', data: '\r', receiptId: 'enter-1', expiresAt: NOW + 10_000 });
    expect(pty.write).toHaveBeenCalledWith('\r');
    await vi.advanceTimersByTimeAsync(50);
    expect(parentPort.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'write-receipt' }));
    pty._writeStream._writeQueue.shift();
    await vi.advanceTimersByTimeAsync(5);
    expect(parentPort.postMessage).toHaveBeenLastCalledWith({ type: 'write-receipt', receiptId: 'enter-1', writtenAt: expect.any(String) });
  });
});
