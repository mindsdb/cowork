import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node-pty', () => ({ spawn: spawnMock }));

function fakePty() {
  // Real node-pty's onData supports multiple independent listeners, each
  // call adding one and returning its own disposable.
  const dataListeners: Array<(d: string) => void> = [];
  let exitListener: ((e: { exitCode: number }) => void) | undefined;
  return {
    onData: (cb: (d: string) => void) => {
      dataListeners.push(cb);
      return { dispose: () => {
        const i = dataListeners.indexOf(cb);
        if (i >= 0) dataListeners.splice(i, 1);
      } };
    },
    onExit: (cb: (e: { exitCode: number }) => void) => { exitListener = cb; },
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    emitData: (d: string) => dataListeners.forEach((l) => l(d)),
    emitExit: (e: { exitCode: number }) => exitListener?.(e),
  };
}

class FakeParentPort extends EventEmitter {
  postMessage = vi.fn();
  on(event: 'message', listener: (e: { data: any }) => void) {
    return super.on(event, listener);
  }
  send(data: any) {
    this.emit('message', { data });
  }
}

describe('coding-pty-host', () => {
  let parentPort: FakeParentPort;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('node-pty', () => ({ spawn: spawnMock }));
    spawnMock.mockReset();
    parentPort = new FakeParentPort();
    (process as any).parentPort = parentPort;
    await import('./coding-pty-host');
  });

  it('spawns via node-pty and acks started, forwarding data/exit', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);

    parentPort.send({ type: 'start', claudePath: '/bin/claude', args: ['--model', 'kimi'], cwd: '/proj', cols: 80, rows: 24, env: { FOO: 'bar' } });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started' }));

    expect(spawnMock).toHaveBeenCalledWith('/bin/claude', ['--model', 'kimi'], expect.objectContaining({
      cwd: '/proj', cols: 80, rows: 24, env: { FOO: 'bar' },
    }));
    expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started' });

    proc.emitData('hello');
    expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'data', data: 'hello' });

    proc.emitExit({ exitCode: 0 });
    expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'exit', exitCode: 0 });
  });

  it('posts an error message instead of crashing when node-pty fails to load', async () => {
    vi.doMock('node-pty', () => { throw new Error('native module missing'); });
    vi.resetModules();
    parentPort = new FakeParentPort();
    (process as any).parentPort = parentPort;
    await import('./coding-pty-host');

    parentPort.send({ type: 'start', claudePath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalled());

    expect(parentPort.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('routes write/resize/kill to the spawned pty', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);
    parentPort.send({ type: 'start', claudePath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());

    parentPort.send({ type: 'write', data: 'ls\n' });
    parentPort.send({ type: 'resize', cols: 100, rows: 40 });
    parentPort.send({ type: 'kill' });

    expect(proc.write).toHaveBeenCalledWith('ls\n');
    expect(proc.resize).toHaveBeenCalledWith(100, 40);
    expect(proc.kill).toHaveBeenCalled();
  });

  it("on a kill, stops claude and posts 'exit' only once claude has exited", async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);
    parentPort.send({ type: 'start', claudePath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started' }));

    parentPort.send({ type: 'kill' });

    expect(proc.kill).toHaveBeenCalled();
    expect(parentPort.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'exit' }));
    proc.emitExit({ exitCode: 129 });
    expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'exit', exitCode: 129 });
  });

  it('starts no claude when the kill arrives while node-pty is still loading', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);

    parentPort.send({ type: 'start', claudePath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    parentPort.send({ type: 'kill' });
    // Long enough for the mocked import to resolve, as the first test shows.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(spawnMock).not.toHaveBeenCalled();
    expect(parentPort.postMessage).not.toHaveBeenCalledWith({ type: 'started' });
  });

  it('never types into the CLI on its own, so a relaunch never sends a message the user did not type', async () => {
    vi.useFakeTimers();
    try {
      const proc = fakePty();
      spawnMock.mockReturnValue(proc);

      parentPort.send({ type: 'start', claudePath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {}, initialInput: 'hi\r' });
      await vi.advanceTimersByTimeAsync(0);
      proc.emitData('output');
      await vi.advanceTimersByTimeAsync(5000);

      expect(proc.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
