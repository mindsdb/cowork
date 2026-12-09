import { describe, expect, it, vi } from 'vitest';
import type { FactoryStartBridge } from '../../shared/factory-start';
import { factoryStartHost } from './factory-start';

describe('factoryStartHost', () => {
  it('uses the preload bridge when the shell has one', () => {
    const bridge: FactoryStartBridge = {
      getState: vi.fn(),
      onStateChange: vi.fn(),
      showServerLog: vi.fn(),
      quit: vi.fn(),
    };
    expect(factoryStartHost(bridge)).toBe(bridge);
  });

  it('never publishes a failure on a shell without the guard', async () => {
    const host = factoryStartHost(undefined);
    const callback = vi.fn();
    const unsubscribe = host.onStateChange(callback);

    await expect(host.getState()).resolves.toBeNull();
    await expect(host.showServerLog()).resolves.toBeUndefined();
    await expect(host.quit()).resolves.toBeUndefined();
    unsubscribe();
    expect(callback).not.toHaveBeenCalled();
  });
});
