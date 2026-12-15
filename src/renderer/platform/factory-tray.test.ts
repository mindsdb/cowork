import { describe, expect, it, vi } from 'vitest';
import type { FactoryTrayBridge } from '../../shared/factory-tray';
import { factoryTrayHost } from './factory-tray';

describe('a tray renderer on an older desktop shell', () => {
  const request = { pageId: 'page', notes: [], sendAnyway: false };
  const retryRequest = { pageId: 'page', notes: [], sendId: 'send', sessionId: 'writer', noteCount: 1 };

  it.each(['anton', 'codex_engine', undefined] as const)('refuses %s before Send or Retry reaches main', async harness => {
    const bridge = { send: vi.fn<FactoryTrayBridge['send']>(), retry: vi.fn<FactoryTrayBridge['retry']>() };
    const host = factoryTrayHost(bridge);
    const failed = { kind: 'failed', failure: 'unavailable' };
    expect(await host.send({ ...request, harness })).toEqual(failed);
    expect(await host.retry({ ...retryRequest, harness })).toEqual(failed);
    expect(bridge.send).not.toHaveBeenCalled();
    expect(bridge.retry).not.toHaveBeenCalled();
  });

  it('guards an Anton send and transfer on shells from before native admission', async () => {
    const bridge = { send: vi.fn<FactoryTrayBridge['send']>(), retry: vi.fn<FactoryTrayBridge['retry']>(),
      antonReceipt: vi.fn(), transfer: vi.fn() };
    const host = factoryTrayHost(bridge);
    await host.send({ ...request, harness: 'anton' });
    await host.transfer({ ...retryRequest, harness: 'anton' });
    expect(bridge.send).not.toHaveBeenCalled();
    expect(bridge.transfer).not.toHaveBeenCalled();
  });

  it.each(['claude_code', 'codex_tab'] as const)('still sends to a confirmed hosted %s writer', async harness => {
    const result = { kind: 'typed', sendId: 'send', agentName: 'Build', state: 'typed' } as const;
    const bridge = { send: vi.fn<FactoryTrayBridge['send']>().mockResolvedValue(result),
      retry: vi.fn<FactoryTrayBridge['retry']>().mockResolvedValue(result) };
    const host = factoryTrayHost(bridge);
    expect(await host.send({ ...request, harness })).toEqual(result);
    expect(await host.retry({ ...retryRequest, harness })).toEqual(result);
    expect(bridge.send).toHaveBeenCalledOnce();
    expect(bridge.retry).toHaveBeenCalledOnce();
  });
});
