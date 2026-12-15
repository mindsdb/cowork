import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BASE } from '../api';
import { followFactoryEvents, RECONNECT_MS } from './followFactoryEvents';
import { readCursor } from './library/pages';

vi.mock('./library/pages', () => ({ readCursor: vi.fn() }));

class Source extends EventTarget {
  static instances: Source[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Source.instances.push(this); }
  frame(seq: number, kind: string, more: Record<string, unknown> = {}) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind, seq, data: {}, ...more }) }));
  }
}

let stops: (() => void)[] = [];
function follow() {
  const read = vi.fn();
  const onFrame = vi.fn();
  const onLive = vi.fn();
  stops.push(followFactoryEvents({ kinds: new Set(['tray_send.changed']), read, onFrame, onLive }));
  return { read, onFrame, onLive };
}
const settle = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

beforeEach(() => {
  Source.instances = [];
  vi.stubGlobal('EventSource', Source);
  vi.mocked(readCursor).mockResolvedValue({ epoch: 3, as_of_seq: 40 });
});
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads at the start and at each open of the stream it joins at the store’s cursor', async () => {
  const { read, onLive } = follow();
  await settle();
  expect(read).toHaveBeenCalledTimes(1);
  expect(Source.instances.at(-1)!.url).toBe(BASE + '/factory/stream?after=3%3A40');
  Source.instances.at(-1)!.onopen?.();
  await settle();
  expect(read).toHaveBeenCalledTimes(2);
  expect(onLive).toHaveBeenLastCalledWith(true);
});

it('hands on only the frames of its kinds, with the session and work item their envelope names', async () => {
  const { onFrame } = follow();
  await settle();
  const source = Source.instances.at(-1)!;
  source.frame(41, 'ask.opened');
  source.frame(42, 'tray_send.changed', { session_id: 'build-1', data: { send_id: 's1', state: 'read' } });
  source.frame(43, 'tray_send.changed', { work_item_id: 'w1', data: { send_id: 's2', state: 'read' } });
  expect(onFrame.mock.calls).toEqual([
    [{ kind: 'tray_send.changed', sessionId: 'build-1', workItemId: null, data: { send_id: 's1', state: 'read' } }],
    [{ kind: 'tray_send.changed', sessionId: null, workItemId: 'w1', data: { send_id: 's2', state: 'read' } }],
  ]);
});

it('says the list may be behind when the stream fails, and joins again from a new cursor', async () => {
  vi.useFakeTimers();
  const { read, onLive } = follow();
  await vi.advanceTimersByTimeAsync(0);
  const first = Source.instances.at(-1)!;
  first.onerror?.();
  expect(onLive).toHaveBeenLastCalledWith(false);
  vi.mocked(readCursor).mockResolvedValue({ epoch: 3, as_of_seq: 55 });
  await vi.advanceTimersByTimeAsync(RECONNECT_MS);
  expect(Source.instances.at(-1)!.url).toBe(BASE + '/factory/stream?after=3%3A55');
  expect(read).toHaveBeenCalledTimes(2);
});

it('tries again after a cursor read that fails, and stops for good once stopped', async () => {
  vi.useFakeTimers();
  vi.mocked(readCursor).mockRejectedValueOnce(new Error('offline'));
  const { read } = follow();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(RECONNECT_MS);
  expect(read).toHaveBeenCalledTimes(1);
  const source = Source.instances.at(-1)!;
  stops.pop()!();
  source.frame(41, 'tray_send.changed');
  source.onerror?.();
  await vi.advanceTimersByTimeAsync(RECONNECT_MS * 3);
  expect(read).toHaveBeenCalledTimes(1);
});
