import { describe, expect, it, vi } from 'vitest';
import type { FactorySendQueueBridge } from '../../shared/factory-send-queue';
import { factorySendQueueHost } from './factory-send-queue';

describe('factorySendQueueHost', () => {
  it('uses the preload bridge when the shell has one', () => {
    const bridge: FactorySendQueueBridge = { type: vi.fn(), act: vi.fn(), snapshot: vi.fn(), onChanged: vi.fn() };
    expect(factorySendQueueHost(bridge)).toBe(bridge);
  });

  it('types nothing, acts on nothing and shows no queue on a shell without it', async () => {
    const host = factorySendQueueHost(undefined);
    const listener = vi.fn();
    const unsubscribe = host.onChanged(listener);

    await expect(host.type({ sessionId: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', box: 'dock', text: 'hi' }))
      .resolves.toEqual({ kind: 'failed', failure: 'unavailable' });
    await expect(host.act({ action: 'remove', id: 'ts_1' })).resolves.toEqual({ kind: 'failed', failure: 'unavailable' });
    await expect(host.snapshot()).resolves.toEqual({ queues: [], returned: [] });
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });

  it('falls back when a member the shell exposes lacks one of its calls', async () => {
    const partial = { type: vi.fn(), act: vi.fn(), snapshot: vi.fn() } as unknown as FactorySendQueueBridge;
    const host = factorySendQueueHost(partial);
    expect(host).not.toBe(partial);
    await expect(host.snapshot()).resolves.toEqual({ queues: [], returned: [] });
  });
});
