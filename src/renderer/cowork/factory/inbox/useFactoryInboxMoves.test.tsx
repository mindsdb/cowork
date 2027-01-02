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
/* The click's time, which a move gives its work item as updated_at. */
const CLICK = '2026-12-14T15:00:00.000Z';
const DONE: PendingMove = { state: 'done', closed_reason: 'done', dropped_from: null, updated_at: CLICK };
const DROPPED: PendingMove = { state: 'dropped', closed_reason: 'dropped', dropped_from: 'in_progress', updated_at: CLICK };
const REOPENED: PendingMove = { state: 'in_progress', closed_reason: null, dropped_from: null, updated_at: CLICK };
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
  /* The Done row shows the click's day, not the day of the item's last edit. */
  expect(snapshot.work_items.find(item => item.id === C)!.updated_at).not.toBe(CLICK);
  expect(entryIn(inbox!.latest, C).item.updated_at).toBe(CLICK);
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

/* B's agent with launch 7 and `fields`, as the snapshot reads it. */
const withB1 = (fields: Partial<InboxSnapshot['sessions'][number]>) =>
  ({ ...snapshot, sessions: snapshot.sessions.map(row => (row.session_id === 'b1' ? { ...row, ...fields } : row)) });

it('lays a Stop over a held list too, and drops for good a Stop whose wrap-up left the launch running', async () => {
  const B = workItemUuid(2);
  snapshot = withB1({ launch_seq: 7 });
  render(<Probe />);
  await wait(0);
  act(() => inbox!.holdHandlers('work-items').onPointerEnter());
  act(() => inbox!.moveItems(new Map([[B, DONE]]), [stopKey('b1', 7)]));
  expect(standings(B)).toEqual(['done', 'done']);
  /* The wrap-up waits for the user's unsent text in the agent's terminal, so the launch still runs. */
  snapshot = withB1({ line_code: 'stop_wrap_up_waits_draft' });
  act(() => inbox!.load.retry());
  await wait(0);
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
  expect(inbox!.pendingMoves.stopping.size).toBe(0);
  /* A later line doesn't bring the Stop back. */
  snapshot = withB1({ line_code: 'stopping_wrap_up' });
  act(() => inbox!.load.retry());
  await wait(0);
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
});

it.each(['stop_wrap_up_unfinished', 'stop_wrap_up_waits_ask', 'stop_wrap_up_waits_limit', 'stop_wrap_up_waits_outside',
  'stop_wrap_up_typed_not_sent'] as const)('keeps a closed item under In progress when its Stop’s line reads %s', async line_code => {
  const B = workItemUuid(2);
  snapshot = withB1({ launch_seq: 7 });
  render(<Probe />);
  await wait(0);
  act(() => inbox!.moveItems(new Map([[B, DONE]]), [stopKey('b1', 7)]));
  expect(standings(B)).toEqual(['done', 'done']);
  snapshot = withB1({ line_code });
  act(() => inbox!.load.retry());
  await wait(0);
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
});

it('drops a Stop once its work item opens again, so a later Close that keeps the agent running leaves the item under In progress', async () => {
  const B = workItemUuid(2);
  snapshot = withB1({ launch_seq: 7 });
  render(<Probe />);
  await wait(0);
  const close = new Map([[B, DONE]]);
  act(() => inbox!.moveItems(close, [stopKey('b1', 7)]));
  expect(standings(B)).toEqual(['done', 'done']);
  /* A Reopen's move takes the Close's place, and the Stop holds while the move shows. */
  const reopen = new Map([[B, REOPENED]]);
  act(() => {
    inbox!.clearMoves(close);
    inbox!.moveItems(reopen);
  });
  expect(inbox!.pendingMoves.stopping.size).toBe(1);
  /* The snapshot shows the item open, and the Reopen's move ends there. */
  act(() => inbox!.clearMoves(reopen));
  expect(inbox!.pendingMoves.stopping.size).toBe(0);
  act(() => inbox!.moveItems(new Map([[B, DONE]])));
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
});

it('keeps a Stop through a Reopen that fails, so the closed item stays out of In progress while its agent wraps up', async () => {
  const B = workItemUuid(2);
  snapshot = withB1({ launch_seq: 7 });
  snapshot = { ...snapshot, work_items: snapshot.work_items.map(item => (item.id === B ? { ...item, state: 'done', closed_reason: 'done' } : item)) };
  render(<Probe />);
  await wait(0);
  act(() => inbox!.moveItems(new Map(), [stopKey('b1', 7)]));
  expect(standings(B)).toEqual(['done', 'done']);
  const reopen = new Map([[B, REOPENED]]);
  act(() => inbox!.moveItems(reopen));
  expect(standings(B)).toEqual(['in_progress', 'in_progress']);
  /* The Reopen fails, and its move ends. */
  act(() => inbox!.clearMoves(reopen));
  expect(inbox!.pendingMoves.stopping.size).toBe(1);
  expect(standings(B)).toEqual(['done', 'done']);
});
