import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { fourGroups } from './inboxFixtures';
import { INBOX_FRAME_READ_MS, INBOX_USAGE_READ_MS } from '../asks/useFactoryAsks';
import { useFactoryInbox, type InboxLoad } from './useFactoryInbox';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
  frame(kind: string, seq: number) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind, seq, data: {} }) }));
  }
}

const snapshot = fourGroups();
let reads = 0;
let seq = 0;
let load: InboxLoad | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  Stream.instances = [];
  reads = 0;
  seq = snapshot.as_of_seq;
  load = undefined;
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async () => {
    reads += 1;
    /* The store's seq moves with each frame, as the sidecar's does. */
    return new Response(JSON.stringify({ ...snapshot, as_of_seq: seq }), { status: 200 });
  });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Probe({ onLoad }: { onLoad: (next: InboxLoad) => void }) {
  const { load: next } = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
  useEffect(() => { onLoad(next); });
  return null;
}

/* Moves the clock on by `ms`, running the reads that come due. */
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/* Loads the snapshot and opens the stream from its cursor. */
async function mount() {
  render(<Probe onLoad={next => { load = next; }} />);
  await wait(0);
  expect(Stream.instances).toHaveLength(1);
  await act(async () => { Stream.instances[0].onopen?.(); });
  await wait(0);
  expect(load?.stale).toBe(false);
}

async function send(kind: string) {
  await act(async () => { seq += 1; Stream.instances[0].frame(kind, seq); });
}

/* Sends one usage.request frame past the cursor, waits out its read window,
   and says how many reads followed. */
async function usageFrameReads(): Promise<number> {
  const before = reads;
  await send('usage.request');
  await wait(INBOX_USAGE_READ_MS);
  return reads - before;
}

it('reads again on a usage.request frame only while a view follows them', async () => {
  await mount();
  expect(await usageFrameReads()).toBe(0);
  const release = load!.followUsage!();
  await wait(INBOX_USAGE_READ_MS);
  expect(await usageFrameReads()).toBe(1);
  const second = load!.followUsage!();
  release();
  release();
  expect(await usageFrameReads()).toBe(1);
  second();
  expect(await usageFrameReads()).toBe(0);
});

it('reads once when the first view starts following, since the frames before it read nothing', async () => {
  await mount();
  expect(await usageFrameReads()).toBe(0);
  const before = reads;
  const release = load!.followUsage!();
  await wait(INBOX_USAGE_READ_MS);
  expect(reads - before).toBe(1);
  /* A second follower finds the costs already read. */
  const second = load!.followUsage!();
  await wait(INBOX_USAGE_READ_MS);
  expect(reads - before).toBe(1);
  second();
  release();
});

it('lets a burst of usage frames share one read, a second after the first frame', async () => {
  await mount();
  const release = load!.followUsage!();
  await wait(INBOX_USAGE_READ_MS);
  const before = reads;
  for (let frame = 0; frame < 5; frame++) {
    await send('usage.request');
    await wait(100);
  }
  /* 500 ms in: a frame the lists show would have read by now. */
  expect(reads).toBe(before);
  await wait(INBOX_USAGE_READ_MS - 500);
  expect(reads - before).toBe(1);
  await wait(INBOX_USAGE_READ_MS);
  expect(reads - before).toBe(1);
  release();
});

it('brings a waiting usage read forward for a frame the lists show, and reads once for both', async () => {
  await mount();
  const release = load!.followUsage!();
  await wait(INBOX_USAGE_READ_MS);
  const before = reads;
  await send('usage.request');
  await wait(100);
  await send('session.state_changed');
  await wait(INBOX_FRAME_READ_MS);
  expect(reads - before).toBe(1);
  await wait(INBOX_USAGE_READ_MS);
  expect(reads - before).toBe(1);
  release();
});

it('keeps the snapshot a read brings when a usage frame arrives during it', async () => {
  await mount();
  const release = load!.followUsage!();
  await wait(INBOX_USAGE_READ_MS);
  const held = seq + 1;
  let finish!: () => void;
  vi.mocked(authFetch).mockImplementationOnce(() => new Promise(resolve => {
    reads += 1;
    finish = () => resolve(new Response(JSON.stringify({ ...snapshot, as_of_seq: held }), { status: 200 }));
  }));
  await send('session.state_changed');
  await wait(INBOX_FRAME_READ_MS);
  /* A settled request lands while the session frame's read is out. */
  await send('usage.request');
  await act(async () => { finish(); });
  await wait(0);
  expect(load!.snapshot?.as_of_seq).toBe(held);
  release();
});

it('reads no snapshot again for a tray send, a send record change or a to-do’s comment, which their own views follow', async () => {
  await mount();
  const before = reads;
  await send('tray_send.changed');
  await send('send_record.changed');
  await send('work_item.comment_added');
  await wait(INBOX_FRAME_READ_MS + INBOX_USAGE_READ_MS);
  expect(reads).toBe(before);
});
