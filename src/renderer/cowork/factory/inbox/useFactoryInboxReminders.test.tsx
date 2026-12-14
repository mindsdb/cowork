import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import type { InboxSnapshot } from './inboxModel';
import { fourGroups, workItemUuid } from './inboxFixtures';
import { useFactoryInbox, type FactoryInbox } from './useFactoryInbox';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

const B = workItemUuid(2);
const DUE_MS = 2 * 60_000;
let snapshot: InboxSnapshot;
let snapshotReads = 0;
let writes: { url: string; method: string; body: unknown }[] = [];
let inbox: FactoryInbox | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T15:00:00Z'));
  Stream.instances = [];
  snapshot = fourGroups();
  snapshotReads = 0;
  writes = [];
  inbox = undefined;
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    if (init?.method) {
      writes.push({ url: String(url), method: init.method, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    }
    snapshotReads += 1;
    return new Response(JSON.stringify(snapshot), { status: 200 });
  });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Probe() {
  const next = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
  useEffect(() => { inbox = next; });
  return null;
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const entryOf = (id: string) => inbox!.entries.find(entry => entry.item.id === id)!;

it('lifts a reminder when its time comes, on the window’s own clock, and reads again', async () => {
  snapshot.work_items = snapshot.work_items.map(item =>
    (item.id === B ? { ...item, snoozed_until: new Date(Date.now() + DUE_MS).toISOString() } : item));
  render(<Probe />);
  await wait(0);
  const until = entryOf(B).item.snoozed_until;
  expect(entryOf(B).remindedUntil).toBe(until);
  const readsBefore = snapshotReads;

  await wait(DUE_MS - 1_000);
  expect(entryOf(B).remindedUntil).toBe(until);
  expect(snapshotReads).toBe(readsBefore);

  /* The snapshot read again still names the past time, as one read before the
     sidecar's own release would: the window's clock alone brings B back. */
  await wait(1_001);
  expect(entryOf(B).remindedUntil).toBeNull();
  expect(snapshotReads).toBe(readsBefore + 1);
});

it('posts an open that came before the first snapshot once the snapshot names the mark', async () => {
  snapshot.unread = [{ entry_key: B, last_read_seq: 12, marked_seq: 38, unread_reason: 'report.findings', unread_params: { summary: 'parser handles empty input' } }];
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const answer = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementationOnce(async (url, init) => { await first; return answer(url, init); });
  render(<Probe />);
  await wait(0);
  act(() => inbox!.markRead(B));
  expect(writes).toEqual([]);

  release();
  await wait(0);
  expect(writes).toEqual([{ url: expect.stringContaining(`/work-items/${encodeURIComponent(B)}/read`), method: 'POST', body: { through_seq: snapshot.as_of_seq } }]);
  expect(entryOf(B).newLine).toBeNull();
});
