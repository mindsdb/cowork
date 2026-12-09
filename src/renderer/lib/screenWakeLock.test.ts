// ENG-5274: keep the screen on during a voice call, through the mobile app's
// plugin when it has one, else the browser's Screen Wake Lock.
import { describe, expect, it, vi } from 'vitest';
import { getKeepAwakePlugin, keepScreenAwake } from './screenWakeLock';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeDoc(visibilityState = 'visible') {
  const listeners = new Set<() => void>();
  return {
    visibilityState,
    addEventListener: (_: string, fn: () => void) => { listeners.add(fn); },
    removeEventListener: (_: string, fn: () => void) => { listeners.delete(fn); },
    show() { this.visibilityState = 'visible'; listeners.forEach((fn) => fn()); },
    hide() { this.visibilityState = 'hidden'; listeners.forEach((fn) => fn()); },
    listeners,
  };
}

function fakeWakeLock() {
  const sentinels: { released: boolean; release: ReturnType<typeof vi.fn> }[] = [];
  const request = vi.fn(async () => {
    const sentinel = { released: false, release: vi.fn(async () => { sentinel.released = true; }) };
    sentinels.push(sentinel);
    return sentinel;
  });
  return { wakeLock: { request }, request, sentinels };
}

describe('keepScreenAwake', () => {
  it('uses the mobile app plugin when there is one, and lets go once', async () => {
    const plugin = { keepAwake: vi.fn(async () => {}), allowSleep: vi.fn(async () => {}) };
    const lock = fakeWakeLock();
    const release = keepScreenAwake({ win: { Capacitor: { Plugins: { MindsHubKeepAwake: plugin } } }, nav: lock, doc: fakeDoc() });

    expect(plugin.keepAwake).toHaveBeenCalledTimes(1);
    expect(lock.request).not.toHaveBeenCalled();
    release();
    release();
    expect(plugin.allowSleep).toHaveBeenCalledTimes(1);
  });

  it('otherwise takes a screen wake lock, and takes it again when the page comes back', async () => {
    const lock = fakeWakeLock();
    const doc = fakeDoc();
    const release = keepScreenAwake({ win: {}, nav: lock, doc });
    await flush();
    expect(lock.request).toHaveBeenCalledWith('screen');

    // The browser lets the lock go while the page is hidden.
    lock.sentinels[0].released = true;
    doc.hide();
    expect(lock.request).toHaveBeenCalledTimes(1);
    doc.show();
    await flush();
    expect(lock.request).toHaveBeenCalledTimes(2);

    release();
    expect(lock.sentinels[1].release).toHaveBeenCalled();
    expect(doc.listeners.size).toBe(0);
  });

  it('lets go of a lock granted after it was no longer wanted', async () => {
    const lock = fakeWakeLock();
    const release = keepScreenAwake({ win: {}, nav: lock, doc: fakeDoc() });
    release();
    await flush();
    expect(lock.sentinels[0].release).toHaveBeenCalled();
  });

  it('waits for a hidden page to show before asking', async () => {
    const lock = fakeWakeLock();
    const doc = fakeDoc('hidden');
    keepScreenAwake({ win: {}, nav: lock, doc });
    expect(lock.request).not.toHaveBeenCalled();
    doc.show();
    await flush();
    expect(lock.request).toHaveBeenCalledTimes(1);
  });

  it('never throws when refused, and does nothing where neither exists', async () => {
    const refused = { wakeLock: { request: vi.fn(async () => { throw new Error('NotAllowedError'); }) } };
    const release = keepScreenAwake({ win: {}, nav: refused, doc: fakeDoc() });
    await flush();
    expect(() => release()).not.toThrow();
    expect(() => keepScreenAwake({ win: {}, nav: {}, doc: fakeDoc() })()).not.toThrow();
  });

  it('ignores a plugin missing either method', () => {
    expect(getKeepAwakePlugin({ Capacitor: { Plugins: { MindsHubKeepAwake: { keepAwake() {} } } } })).toBeNull();
    expect(getKeepAwakePlugin(undefined)).toBeNull();
  });
});
