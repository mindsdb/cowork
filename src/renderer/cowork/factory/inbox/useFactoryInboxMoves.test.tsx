import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { sideBarGroups, stopKey, type InboxEntry, type InboxSnapshot } from './inboxModel';
import { fourGroups, workItemUuid } from './inboxFixtures';
import { useFactoryInbox, type FactoryInbox, type PendingMove } from './useFactoryInbox';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

/* fourGroups' A asks, C's only agent is Stopped, so it stands Idle, and D is a Draft. */
const A = workItemUuid(1);
const C = workItemUuid(3);
const D = workItemUuid(4);
const DONE: PendingMove = { state: 'done', closed_reason: 'done' };
const DROPPED: PendingMove = { state: 'dropped', closed_reason: 'dropped' };
let snapshot: InboxSnapshot;
let inbox: FactoryInbox | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T15:00:00Z'));
  Stream.instances = [];
  snapshot = fourGroups();
  inbox = undefined;
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    if (init?.method) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(snapshot), { status: 200 });
  });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Probe({ storeKey = 'account-1' }: { storeKey?: string }) {
  const next = useFactoryInbox({ enabled: true, storeKey, onOpen: () => {} });
  useEffect(() => { inbox = next; });
  return null;
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const entryIn = (entries: InboxEntry[], id: string) => entries.find(entry => entry.item.id === id)!;
/* Where the side bar and the lists (`entries`) and the work item's page (`latest`) stand the item. */
const standings = (id: string) => [entryIn(inbox!.entries, id).standing, entryIn(inbox!.latest, id).standing];

it('shows a move at once in the side bar, every list and the work item’s page, and its clear puts the item back', async () => {
  render(<Probe />);
  await wait(0);
  expect(standings(C)).toEqual(['idle', 'idle']);
  const moves = new Map([[C, DONE]]);
  act(() => inbox!.moveItems(moves));
  expect(standings(C)).toEqual(['done', 'done']);
  expect(entryIn(inbox!.latest, C).item.closed_reason).toBe('done');
  expect(sideBarGroups(inbox!.entries).idle.map(entry => entry.item.id)).not.toContain(C);
  act(() => inbox!.clearMoves(moves));
  expect(standings(C)).toEqual(['idle', 'idle']);
  expect(entryIn(inbox!.latest, C).item.closed_reason).toBeNull();
});

it('moves the item in a held list too, and counts no update for it', async () => {
  render(<Probe />);
  await wait(0);
  act(() => inbox!.holdHandlers('work-items').onPointerEnter());
  /* A rename the held list doesn't show yet, so `entries` is the held list's. */
  snapshot = { ...snapshot, work_items: snapshot.work_items.map(item => (item.id === A ? { ...item, title: 'A renamed', changed_seq: 90 } : item)) };
  act(() => inbox!.load.retry());
  await wait(0);
  expect(entryIn(inbox!.entries, A).item.title).toBe('A asks');
  expect(inbox!.pendingUpdates).toBe(1);
  act(() => inbox!.moveItems(new Map([[D, DROPPED]])));
  expect(standings(D)).toEqual(['dropped', 'dropped']);
  expect(entryIn(inbox!.entries, A).item.title).toBe('A asks');
  expect(inbox!.pendingUpdates).toBe(1);
});

it('keeps each earlier move when another work item moves', async () => {
  render(<Probe />);
  await wait(0);
  act(() => inbox!.moveItems(new Map([[C, DONE]])));
  act(() => inbox!.moveItems(new Map([[D, DROPPED]])));
  expect([...standings(C), ...standings(D)]).toEqual(['done', 'done', 'dropped', 'dropped']);
});

it('clears only the very move it names, so a later move of the same work item stays', async () => {
  render(<Probe />);
  await wait(0);
  const first = new Map([[D, DROPPED]]);
  const later = new Map([[D, DONE]]);
  act(() => inbox!.moveItems(first));
  act(() => inbox!.moveItems(later));
  act(() => inbox!.clearMoves(first));
  expect(standings(D)).toEqual(['done', 'done']);
  act(() => inbox!.clearMoves(later));
  expect(standings(D)).toEqual(['todos', 'todos']);
});

it('drops the moves when the store restores to a new epoch', async () => {
  render(<Probe />);
  await wait(0);
  act(() => inbox!.moveItems(new Map([[C, DONE]])));
  snapshot = { ...snapshot, epoch: snapshot.epoch + 1 };
  act(() => inbox!.load.retry());
  await wait(0);
  expect(inbox!.load.snapshot?.epoch).toBe(snapshot.epoch);
  expect(standings(C)).toEqual(['idle', 'idle']);
  /* A move in the new epoch brings back none from the one before. */
  act(() => inbox!.moveItems(new Map([[D, DROPPED]])));
  expect([...standings(C), ...standings(D)]).toEqual(['idle', 'idle', 'dropped', 'dropped']);
});

it('drops the moves when the window turns to another store', async () => {
  const view = render(<Probe />);
  await wait(0);
  act(() => inbox!.moveItems(new Map([[C, DONE]])));
  view.rerender(<Probe storeKey="account-2" />);
  await wait(0);
  expect(standings(C)).toEqual(['idle', 'idle']);
});

it('lets an agent launch being stopped keep no closed item under In progress, and counts a later launch again', async () => {
  const B = workItemUuid(2);
  snapshot = { ...snapshot, sessions: snapshot.sessions.map(row => (row.session_id === 'b1' ? { ...row, launch_seq: 7 } : row)) };
  render(<Probe />);
  await wait(0);
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
  act(() => inbox!.moveItems(new Map([[B, DONE]])));
  /* B's agent still runs, so the done item stays under In progress, as the snapshot would keep it. */
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
  act(() => inbox!.moveItems(new Map(), [stopKey('b1', 7)]));
  expect(standings(B)).toEqual(['done', 'done']);
  snapshot = { ...snapshot, sessions: snapshot.sessions.map(row => (row.session_id === 'b1' ? { ...row, launch_seq: 8 } : row)) };
  act(() => inbox!.load.retry());
  await wait(0);
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
});

it('drops an agent’s Stop by name', async () => {
  const B = workItemUuid(2);
  render(<Probe />);
  await wait(0);
  snapshot = { ...snapshot, sessions: snapshot.sessions.map(row => (row.session_id === 'b1' ? { ...row, launch_seq: 7 } : row)) };
  act(() => inbox!.load.retry());
  await wait(0);
  act(() => inbox!.moveItems(new Map([[B, DONE]]), [stopKey('b1', 7)]));
  expect(standings(B)).toEqual(['done', 'done']);
  act(() => inbox!.clearMoves(new Map(), [stopKey('b1', 7)]));
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
});
