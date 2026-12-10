import { describe, expect, it } from 'vitest';
import { outsideServerLifecycle, withServerLifecycle } from './server-lifecycle';

describe('withServerLifecycle', () => {
  it('serializes a queued maintenance transition behind an in-flight start', async () => {
    const order: string[] = [];
    let releaseStart!: () => void;
    let startEntered!: () => void;
    const startEnteredPromise = new Promise<void>((resolve) => { startEntered = resolve; });
    const startBlocked = new Promise<void>((resolve) => { releaseStart = resolve; });

    const start = withServerLifecycle(async () => {
      order.push('start');
      startEntered();
      await startBlocked;
      order.push('start-complete');
    });
    await startEnteredPromise;

    const maintenance = withServerLifecycle(async () => {
      order.push('maintenance');
    });
    await Promise.resolve();
    expect(order).toEqual(['start']);

    releaseStart();
    await Promise.all([start, maintenance]);
    expect(order).toEqual(['start', 'start-complete', 'maintenance']);
  });

  it('allows a compound lifecycle operation to call the helper again', async () => {
    await expect(withServerLifecycle(async () => {
      await Promise.resolve();
      return withServerLifecycle(async () => 'complete');
    })).resolves.toBe('complete');
  });

  it('queues a call from a timer armed outside the scope that armed it behind the scope holding the lock when it fires', async () => {
    // The restart supervisor arms its timer from a sidecar's exit handler,
    // which runs inside the scope of the start that spawned it. A timer keeps
    // the scope it was armed in, so without outsideServerLifecycle its start
    // would run inline, beside whatever holds the lock when it fires.
    const order: string[] = [];
    let callback!: Promise<void>;
    let timerFired!: () => void;
    const fired = new Promise<void>((resolve) => { timerFired = resolve; });
    await withServerLifecycle(async () => {
      outsideServerLifecycle(() => setTimeout(() => {
        callback = withServerLifecycle(async () => { order.push('callback'); });
        timerFired();
      }, 5));
    });

    let releaseHolder!: () => void;
    let holderEntered!: () => void;
    const entered = new Promise<void>((resolve) => { holderEntered = resolve; });
    const holder = withServerLifecycle(async () => {
      order.push('holder');
      holderEntered();
      await new Promise<void>((resolve) => { releaseHolder = resolve; });
      order.push('holder-complete');
    });
    await entered;
    await fired;
    await Promise.resolve();
    expect(order).toEqual(['holder']);

    releaseHolder();
    await Promise.all([holder, callback]);
    expect(order).toEqual(['holder', 'holder-complete', 'callback']);
  });
});
