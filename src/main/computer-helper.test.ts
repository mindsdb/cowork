import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComputerHelper, helperBinaryPath, restartDelay } from './computer-helper';
import { fakeHelperSpawner } from '../../tests/computer-fake-helper';

afterEach(() => {
  vi.useRealTimers();
});

describe('where the helper binary is', () => {
  it('is in Contents/Resources in a packaged app', () => {
    expect(helperBinaryPath({ platform: 'darwin', packaged: true, resourcesPath: '/App/Contents/Resources', appPath: '/x', exists: () => true }))
      .toBe('/App/Contents/Resources/computer-helper/CoworkComputerHelper');
  });

  it('is the build output in a run from the repository', () => {
    const exists = (f: string) => f.endsWith('.build/debug/CoworkComputerHelper');
    expect(helperBinaryPath({ platform: 'darwin', packaged: false, resourcesPath: '/r', appPath: '/repo', exists }))
      .toBe('/repo/native/computer-helper/.build/debug/CoworkComputerHelper');
  });

  it('is found from the compiled main folder, the app path of `npm run dev`', () => {
    const files = new Set([
      '/repo/package.json',
      '/repo/build/computer-helper/CoworkComputerHelper',
      '/repo/native/computer-helper/.build/release/CoworkComputerHelper',
    ]);
    expect(helperBinaryPath({ platform: 'darwin', packaged: false, resourcesPath: '/r', appPath: '/repo/dist/main/main', exists: (f) => files.has(f) }))
      .toBe('/repo/native/computer-helper/.build/release/CoworkComputerHelper');
  });

  it('falls back to the packaging copy when SwiftPM built nothing', () => {
    const files = new Set(['/repo/package.json', '/repo/build/computer-helper/CoworkComputerHelper']);
    expect(helperBinaryPath({ platform: 'darwin', packaged: false, resourcesPath: '/r', appPath: '/repo/dist/main/main', exists: (f) => files.has(f) }))
      .toBe('/repo/build/computer-helper/CoworkComputerHelper');
  });

  it('is nowhere off macOS, or when nothing was built', () => {
    expect(helperBinaryPath({ platform: 'linux', packaged: true, resourcesPath: '/r', appPath: '/a', exists: () => true })).toBeNull();
    expect(helperBinaryPath({ platform: 'darwin', packaged: true, resourcesPath: '/r', appPath: '/a', exists: () => false })).toBeNull();
  });
});

function helper(answer?: Parameters<typeof fakeHelperSpawner>[0], binary: string | null = '/bin/helper') {
  const { spawn, spawned } = fakeHelperSpawner(answer);
  const events: unknown[] = [];
  const statuses: string[] = [];
  const h = new ComputerHelper({
    binaryPath: () => binary,
    spawn,
    ownerPids: () => [4242],
    shortcut: () => 'ctrl+space',
    onEvent: (e) => events.push(e),
    onStatus: (s) => statuses.push(s),
  });
  return { h, spawned, events, statuses };
}

describe('the helper process', () => {
  it('reads as missing without a binary', () => {
    const { h, spawned } = helper(undefined, null);
    h.start();
    expect(h.state).toBe('missing');
    expect(spawned).toHaveLength(0);
  });

  it('passes the owner pids and the shortcut, and is ready once it says so', async () => {
    const { h, spawned, events } = helper(() => ({ version: 1 }));
    h.start();
    expect(spawned[0].args).toEqual(['--owner-pid', '4242', '--shortcut', 'ctrl+space']);
    expect(h.state).toBe('starting');
    await expect(h.request('status')).rejects.toMatchObject({ code: 'helper_unavailable' });
    spawned[0].emit({ event: 'ready', permissions: {} });
    await vi.waitFor(() => expect(h.state).toBe('ready'));
    await expect(h.request('status')).resolves.toEqual({ version: 1 });
    spawned[0].emit({ event: 'talk_down' });
    await vi.waitFor(() => expect(events).toContainEqual({ event: 'talk_down' }));
  });

  it('turns a helper refusal into a ComputerError', async () => {
    const { h, spawned } = helper(() => undefined);
    h.start();
    spawned[0].emit({ event: 'ready' });
    await vi.waitFor(() => expect(h.state).toBe('ready'));
    const pending = h.request('observe');
    await vi.waitFor(() => expect(spawned[0].requests).toHaveLength(1));
    (spawned[0].child.stdout as unknown as { write(s: string): void }).write(`${JSON.stringify({ id: spawned[0].requests[0].id, ok: false, error: 'permission_missing', message: 'Screen Recording is off.' })}\n`);
    await expect(pending).rejects.toMatchObject({ code: 'permission_missing', message: 'Screen Recording is off.' });
  });

  it('starts again after a crash with a growing backoff, and gives up after five', async () => {
    vi.useFakeTimers();
    const { h, spawned } = helper();
    h.start();
    for (let n = 1; n <= 4; n += 1) {
      spawned[n - 1].exit(1);
      expect(h.state).toBe('starting');
      vi.advanceTimersByTime(restartDelay(n));
      expect(spawned).toHaveLength(n + 1);
    }
    spawned[4].exit(1);
    expect(h.state).toBe('crashed');
    vi.advanceTimersByTime(60_000);
    expect(spawned).toHaveLength(5);
  });

  it('fails pending requests when it exits, and does not restart once stopped', async () => {
    const { h, spawned } = helper(() => undefined);
    h.start();
    spawned[0].emit({ event: 'ready' });
    await vi.waitFor(() => expect(h.state).toBe('ready'));
    const pending = h.request('act');
    h.stop();
    await expect(pending).rejects.toMatchObject({ code: 'helper_unavailable' });
    spawned[0].exit(0);
    expect(spawned).toHaveLength(1);
  });

  it('backs off 1 s, doubling to 30 s', () => {
    expect([1, 2, 3, 6, 10].map(restartDelay)).toEqual([1000, 2000, 4000, 30_000, 30_000]);
  });
});
