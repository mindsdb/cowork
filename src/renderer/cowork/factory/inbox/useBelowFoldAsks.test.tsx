import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { askProjectionKey } from '../asks/types';
import { agent, ask, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxSnapshot } from './inboxModel';
import { useBelowFoldAsks } from './useBelowFoldAsks';

/* One work item whose agent waits on the given open asks. */
function asking(...askIds: string[]): InboxSnapshot {
  return snapshot({
    work_items: [workItem(1, { session_ids: ['a1'] })],
    sessions: [agent('a1', workItemUuid(1), { state: 'needs_you', group: 'needs_you' })],
    open_asks: askIds.map((askId, index) => ask(askId, { session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: index + 1 })),
  });
}

/* The production build compiles this hook (vitest.config.ts runs this file
   in renderer-compiled too), and the compiled hook builds a new set of
   openings on every render. These cases hold in both forms. */
describe('useBelowFoldAsks', () => {
  it('settles on a signed-in start', () => {
    const entries = buildEntries(asking('k1'));
    expect(entries[0]?.standing).toBe('needs_you');
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useBelowFoldAsks('store', 1, entries);
    });
    expect(result.current.newAskCount).toBe(0);
    expect(renders).toBeLessThan(5);
  });

  it('settles when its caller passes an equal list on every render', () => {
    const snap = asking('k1');
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useBelowFoldAsks('store', 1, buildEntries(snap));
    });
    expect(result.current.newAskCount).toBe(0);
    expect(renders).toBeLessThan(5);
  });

  it('counts an opening that is new in this store and epoch until it is seen', () => {
    const { result, rerender } = renderHook(
      ({ snap }) => useBelowFoldAsks('store', 1, buildEntries(snap)),
      { initialProps: { snap: asking('k1') } },
    );
    expect(result.current.newAskCount).toBe(0);

    const next = asking('k1', 'k2');
    rerender({ snap: next });
    expect(result.current.newAskCount).toBe(1);

    act(() => result.current.markAsksSeen([askProjectionKey(next.open_asks[1]!)]));
    expect(result.current.newAskCount).toBe(0);
  });

  it('starts a new epoch at zero', () => {
    const { result, rerender } = renderHook(
      ({ epoch, snap }) => useBelowFoldAsks('store', epoch, buildEntries(snap)),
      { initialProps: { epoch: 1, snap: asking('k1') } },
    );
    rerender({ epoch: 1, snap: asking('k1', 'k2') });
    expect(result.current.newAskCount).toBe(1);

    rerender({ epoch: 2, snap: asking('k1', 'k2', 'k3') });
    expect(result.current.newAskCount).toBe(0);
  });

  it('counts no opening on a reminded work item, which the side bar leaves out', () => {
    const reminded = (snap: InboxSnapshot) => ({ ...snap, work_items: snap.work_items.map(item => (
      { ...item, snoozed_until: new Date(Date.now() + 3_600_000).toISOString() })) });
    const { result, rerender } = renderHook(
      ({ snap }) => useBelowFoldAsks('store', 1, buildEntries(snap)),
      { initialProps: { snap: reminded(asking('k1')) } },
    );
    rerender({ snap: reminded(asking('k1', 'k2')) });
    expect(result.current.newAskCount).toBe(0);
  });

  it('counts nothing before the store has an epoch', () => {
    const { result } = renderHook(() => useBelowFoldAsks('store', undefined, buildEntries(asking('k1'))));
    expect(result.current.newAskCount).toBe(0);
  });
});
