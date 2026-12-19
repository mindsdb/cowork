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

  it("answers unavailable for a Reopen on a shell that has no reopen calls, and passes one through on a shell that has them", async () => {
    const notes = [{ note_id: 'note', resolved_version: 3, line: 12 }];
    const reopenRequest = { harness: 'claude_code', sendId: 'send', sessionId: 'writer', pageId: 'page', noteCount: 1, notes, launchSeq: 41 } as const;
    const sendRequest = { harness: 'codex_engine', sendId: 'send', sessionId: 'writer', pageId: 'page', noteCount: 1, notes } as const;
    const failed = { kind: 'failed', failure: 'unavailable' };
    const older = factoryTrayHost({ send: vi.fn<FactoryTrayBridge['send']>(), retry: vi.fn<FactoryTrayBridge['retry']>() });
    expect(await older.reopen(reopenRequest)).toEqual(failed);
    expect(await older.reopenSend(sendRequest)).toEqual(failed);
    const bridge = { send: vi.fn<FactoryTrayBridge['send']>(), retry: vi.fn<FactoryTrayBridge['retry']>(), transfer: vi.fn<NonNullable<FactoryTrayBridge['transfer']>>(),
      reopen: vi.fn<NonNullable<FactoryTrayBridge['reopen']>>().mockResolvedValue({ kind: 'reopened' }),
      reopenSend: vi.fn<NonNullable<FactoryTrayBridge['reopenSend']>>().mockResolvedValue({ kind: 'reopen_refused', reason: 'go_used' }) };
    const host = factoryTrayHost(bridge);
    expect(await host.reopen(reopenRequest)).toEqual({ kind: 'reopened' });
    expect(await host.reopenSend(sendRequest)).toEqual({ kind: 'reopen_refused', reason: 'go_used' });
    expect(bridge.reopen).toHaveBeenCalledExactlyOnceWith(reopenRequest);
    expect(bridge.reopenSend).toHaveBeenCalledExactlyOnceWith(sendRequest);
  });

  it("answers a Reopen's check as unavailable on a shell that has no check, so the window records no go, and passes one through on a shell that has it", async () => {
    const checkRequest = { harness: 'codex_tab', sessionId: 'writer', launchSeq: 41 } as const;
    const unchecked = { kind: 'not_reopened', reason: 'unavailable' };
    expect(await factoryTrayHost(undefined).reopenCheck(checkRequest)).toEqual(unchecked);
    const reopen = vi.fn<NonNullable<FactoryTrayBridge['reopen']>>();
    const older = factoryTrayHost({ send: vi.fn<FactoryTrayBridge['send']>(), retry: vi.fn<FactoryTrayBridge['retry']>(), reopen });
    expect(await older.reopenCheck(checkRequest)).toEqual(unchecked);
    expect(reopen).not.toHaveBeenCalled();
    const bridge = { send: vi.fn<FactoryTrayBridge['send']>(), retry: vi.fn<FactoryTrayBridge['retry']>(),
      reopenCheck: vi.fn<NonNullable<FactoryTrayBridge['reopenCheck']>>().mockResolvedValue({ kind: 'transcript_missing' }) };
    expect(await factoryTrayHost(bridge).reopenCheck(checkRequest)).toEqual({ kind: 'transcript_missing' });
    expect(bridge.reopenCheck).toHaveBeenCalledExactlyOnceWith(checkRequest);
  });
});
