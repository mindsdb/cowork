import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactorySendQueueBridge, ReturnedText, SendQueueSnapshot } from '../../../../shared/factory-send-queue';
import { createSendQueueStore, returnedTo } from '../queue/sendQueueStore';
import type { UntypedNote } from './types';
import {
  claimReturnedNotes, followQueuedNote, keepUntypedNote, planNoteTarget, readUntypedNote, resetUntypedNotes, resetUntypedNotesForTests,
  unfollowQueuedNote, type PlanNoteTarget,
} from './untypedNotes';

const REC = 'rec_' + 'a'.repeat(32);
const target: PlanNoteTarget = { storeKey: 'one', epoch: 7, generation: 0, askKey: 'plan-1@12' };
const note: UntypedNote = { note: 'Run the migration first.', outcome: { kind: 'refused', refusal: 'no_agent' } };
const back: ReturnedText = {
  id: REC, sessionId: 's1', agentName: 'Build', box: 'chat_view', text: 'Run the migration first.', cause: 'agent_ended',
  returnedAt: '2026-12-02T11:05:00Z',
};

/* A send queue store that desktop main's push fills with `snapshot`. */
function queueHolding(snapshot: SendQueueSnapshot) {
  let push: (next: SendQueueSnapshot) => void = () => {};
  const bridge = {
    type: vi.fn<FactorySendQueueBridge['type']>(), act: vi.fn<FactorySendQueueBridge['act']>(async () => ({ kind: 'taken' as const })),
    snapshot: vi.fn(async () => ({ queues: [], returned: [] })),
    onChanged: (listener: (next: SendQueueSnapshot) => void) => {
      push = listener;
      return () => {};
    },
  };
  const store = createSendQueueStore(bridge);
  store.subscribe(() => {});
  push(snapshot);
  return { bridge, store };
}

beforeEach(() => { resetUntypedNotesForTests(); });

describe('untyped notes', () => {
  it('keeps a store’s notes for a view that reads the same epoch later, and drops them at another epoch or a rewind', () => {
    resetUntypedNotes('one', 7, false);
    keepUntypedNote(target, note);
    resetUntypedNotes('one', 7, false);
    expect(readUntypedNote('one', 7, target.askKey)).toEqual(note);
    expect(readUntypedNote('two', 7, target.askKey)).toBeUndefined();
    resetUntypedNotes('one', 7, true);
    expect(readUntypedNote('one', 7, target.askKey)).toBeUndefined();
    /* An answer from before the rewind keeps no note at the same epoch, and
       one given after it does. */
    expect(keepUntypedNote(target, note)).toBe(false);
    const rewound = planNoteTarget('one', 7, target.askKey);
    expect(keepUntypedNote(rewound, note)).toBe(true);
    expect(readUntypedNote('one', 7, target.askKey)).toEqual(note);
    resetUntypedNotes('one', 8, false);
    expect(readUntypedNote('one', 8, target.askKey)).toBeUndefined();
    expect(keepUntypedNote(rewound, note)).toBe(false);
  });

  it('leaves for its box the input a queue gives back for a plan whose epoch the store no longer keeps', () => {
    const { bridge, store } = queueHolding({ queues: [], returned: [back] });
    resetUntypedNotes('one', 8, false);
    /* A view that hasn't read the restore yet followed the input. */
    followQueuedNote(REC, target);
    claimReturnedNotes(store);
    expect(readUntypedNote('one', 7, target.askKey)).toBeUndefined();
    expect(bridge.act).not.toHaveBeenCalled();
    expect(returnedTo(store.getState(), 'chat_view')).toEqual([back]);
  });

  it('keeps as its plan’s note the input a queue gives back, and leaves for its box the input a Retry sent again', () => {
    resetUntypedNotes('one', 7, false);
    followQueuedNote(REC, target);
    const first = queueHolding({ queues: [], returned: [back] });
    claimReturnedNotes(first.store);
    expect(readUntypedNote('one', 7, target.askKey)).toEqual({ note: back.text, outcome: { kind: 'returned', cause: 'agent_ended' } });
    expect(first.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });

    /* The input typed, and the Retry that typed it again was removed. */
    const other = planNoteTarget('one', 7, 'plan-2@14');
    followQueuedNote(REC, other);
    unfollowQueuedNote(REC);
    const retried = { ...back, cause: 'removed_by_user' as const };
    const second = queueHolding({ queues: [], returned: [retried] });
    claimReturnedNotes(second.store);
    expect(readUntypedNote('one', 7, other.askKey)).toBeUndefined();
    expect(second.bridge.act).not.toHaveBeenCalled();
    expect(returnedTo(second.store.getState(), 'chat_view')).toEqual([retried]);
  });
});
