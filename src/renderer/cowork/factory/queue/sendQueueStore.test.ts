import { describe, expect, it, vi } from 'vitest';
import type { FactorySendQueueBridge, QueuedText, SendQueueActionOutcome, SendQueueSnapshot } from '../../../../shared/factory-send-queue';
import { createSendQueueStore, queueOf, returnedTo } from './sendQueueStore';

const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const REC = 'rec_' + 'a'.repeat(32);

const text: QueuedText = {
  kind: 'text', id: REC, sessionId: SESSION, agentName: 'Coordinator', box: 'dock', text: 'also log the wait', reason: 'needs_you',
  queuedAt: '2026-12-09T10:00:00Z',
};
const queued: SendQueueSnapshot = { queues: [{ sessionId: SESSION, agentName: 'Coordinator', items: [text] }], returned: [] };

/* A bridge whose pushes the test makes, and whose snapshot read answers
   when the test settles it. */
function fakeBridge() {
  let push: ((snapshot: SendQueueSnapshot) => void) | null = null;
  let answer: (snapshot: SendQueueSnapshot) => void = () => {};
  const bridge = {
    type: vi.fn(),
    act: vi.fn<FactorySendQueueBridge['act']>(),
    snapshot: vi.fn(() => new Promise<SendQueueSnapshot>(resolve => { answer = resolve; })),
    onChanged: vi.fn((listener: (snapshot: SendQueueSnapshot) => void) => {
      push = listener;
      return () => { push = null; };
    }),
  };
  return {
    bridge,
    push: (snapshot: SendQueueSnapshot) => push?.(snapshot),
    answer: (snapshot: SendQueueSnapshot) => answer(snapshot),
    following: () => push !== null,
  };
}

const flush = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

describe('the send queue store', () => {
  it('follows the bridge once for every view, and stops when the last view leaves', async () => {
    const fake = fakeBridge();
    const store = createSendQueueStore(fake.bridge);
    const first = store.subscribe(() => {});
    const second = store.subscribe(() => {});
    expect(fake.bridge.onChanged).toHaveBeenCalledOnce();
    expect(fake.bridge.snapshot).toHaveBeenCalledOnce();
    fake.answer(queued);
    await flush();
    expect(queueOf(store.getState(), SESSION)?.items).toEqual([text]);
    first();
    expect(fake.following()).toBe(true);
    second();
    expect(fake.following()).toBe(false);
  });

  it('keeps a push over a snapshot read that answers after it', async () => {
    const fake = fakeBridge();
    const store = createSendQueueStore(fake.bridge);
    store.subscribe(() => {});
    fake.push(queued);
    fake.answer({ queues: [], returned: [] });
    await flush();
    expect(queueOf(store.getState(), SESSION)?.items).toEqual([text]);
  });

  it('keeps the queue it holds when the snapshot read fails', async () => {
    const fake = fakeBridge();
    fake.bridge.snapshot.mockRejectedValueOnce(new Error('no handler'));
    const store = createSendQueueStore(fake.bridge);
    store.subscribe(() => {});
    await flush();
    expect(store.getState().snapshot).toEqual({ queues: [], returned: [] });
    fake.push(queued);
    expect(queueOf(store.getState(), SESSION)?.items).toEqual([text]);
  });

  it('marks an item busy while its action runs, then keeps a refusal as its notice until the next action', async () => {
    const fake = fakeBridge();
    const store = createSendQueueStore(fake.bridge);
    store.subscribe(() => {});
    fake.push(queued);
    let answer: (outcome: SendQueueActionOutcome) => void = () => {};
    fake.bridge.act.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const acting = store.act({ action: 'send_now', id: REC });
    expect(store.getState().busy.has(REC)).toBe(true);
    answer({ kind: 'refused', refusal: 'dialog_open' });
    await acting;
    expect(store.getState().busy.has(REC)).toBe(false);
    expect(store.getState().notices.get(REC)).toEqual({ kind: 'refused', refusal: 'dialog_open' });

    fake.bridge.act.mockRejectedValueOnce(new Error('gone'));
    await expect(store.act({ action: 'send_now', id: REC })).resolves.toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(store.getState().notices.get(REC)).toEqual({ kind: 'failed', failure: 'unavailable' });

    fake.bridge.act.mockResolvedValueOnce({ kind: 'queued', reason: 'no_input_state' });
    await store.act({ action: 'send_now', id: REC });
    expect(store.getState().notices.has(REC)).toBe(false);
  });

  it('drops the notice of an item that left the queue', () => {
    const fake = fakeBridge();
    const store = createSendQueueStore(fake.bridge);
    store.subscribe(() => {});
    fake.push(queued);
    store.notice(REC, { kind: 'copied' });
    fake.push({ queues: [], returned: [] });
    expect(store.getState().notices.size).toBe(0);
  });

  /* Each view of a tray send reads its notes again after an edit desktop
     main took, whichever view made it. */
  it('counts the edits desktop main took for each waiting item, and drops the count with the item', async () => {
    const fake = fakeBridge();
    const store = createSendQueueStore(fake.bridge);
    store.subscribe(() => {});
    fake.push(queued);
    fake.bridge.act.mockResolvedValueOnce({ kind: 'edited' }).mockResolvedValueOnce({ kind: 'failed', failure: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'edited' });
    await store.act({ action: 'edit_text', id: REC, text: 'also log the wait on each retry' });
    expect(store.getState().edits.get(REC)).toBe(1);
    await store.act({ action: 'edit_text', id: REC, text: 'and the backoff' });
    expect(store.getState().edits.get(REC)).toBe(1);
    await store.act({ action: 'edit_text', id: REC, text: 'and the backoff' });
    expect(store.getState().edits.get(REC)).toBe(2);
    fake.push({ queues: [], returned: [] });
    expect(store.getState().edits.size).toBe(0);
  });

  it('brings a removed text back to its box once, whether or not main lists it, until the box takes it', async () => {
    const fake = fakeBridge();
    const store = createSendQueueStore(fake.bridge);
    store.subscribe(() => {});
    fake.push(queued);
    fake.bridge.act.mockResolvedValueOnce({ kind: 'removed', text: 'also log the wait' });
    await store.act({ action: 'remove', id: REC });
    fake.push({ queues: [], returned: [] });
    expect(returnedTo(store.getState(), 'dock')).toEqual([expect.objectContaining({
      id: REC, box: 'dock', text: 'also log the wait', cause: 'removed_by_user',
    })]);
    expect(returnedTo(store.getState(), 'chat_view')).toEqual([]);

    /* Main's own entry replaces the window's, and the text shows once. */
    const listed = { id: REC, sessionId: SESSION, agentName: 'Coordinator', box: 'dock' as const, text: 'also log the wait',
      cause: 'removed_by_user' as const, returnedAt: '2026-12-09T10:01:00Z' };
    fake.push({ queues: [], returned: [listed] });
    expect(returnedTo(store.getState(), 'dock')).toEqual([listed]);

    fake.bridge.act.mockResolvedValueOnce({ kind: 'taken' });
    await expect(store.take(REC)).resolves.toEqual({ kind: 'taken' });
    expect(fake.bridge.act).toHaveBeenLastCalledWith({ action: 'take_returned', id: REC });
    expect(returnedTo(store.getState(), 'dock')).toEqual([]);
    /* A push that still lists it, before main dropped it, shows nothing again. */
    fake.push({ queues: [], returned: [listed] });
    expect(returnedTo(store.getState(), 'dock')).toEqual([]);
  });

  it('answers a take that main never answers as unavailable, and still shows the text no more', async () => {
    const fake = fakeBridge();
    const store = createSendQueueStore(fake.bridge);
    store.subscribe(() => {});
    const listed = { id: REC, sessionId: SESSION, agentName: 'Coordinator', box: 'dock' as const, text: 'x', cause: 'restarted' as const,
      returnedAt: '2026-12-09T10:01:00Z' };
    fake.push({ queues: [], returned: [listed] });
    fake.bridge.act.mockRejectedValueOnce(new Error('gone'));
    await expect(store.take(REC)).resolves.toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(returnedTo(store.getState(), 'dock')).toEqual([]);
  });
});
