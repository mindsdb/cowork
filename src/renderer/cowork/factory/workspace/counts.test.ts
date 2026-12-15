import { describe, expect, it } from 'vitest';

import { agent, ask, snapshot } from '../inbox/inboxFixtures';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { factoryCountsOf, hasCount } from './counts';

const inbox = (openAskCount: number, loaded: InboxSnapshot | null) => ({
  openAskCount,
  load: {
    snapshot: loaded, loading: false, failed: false, stale: false, live: true, syncedAt: null, fileRead: 0, retry: () => {}, followUsage: () => () => {},
  },
});

describe('Factory counts', () => {
  it('reads the open-ask count and the running agents from the Inbox', () => {
    const loaded = snapshot({
      sessions: [
        agent('a1', '00000001-0000-4000-8000-000000000001', { state: 'needs_you', group: 'needs_you' }),
        agent('b1', '00000002-0000-4000-8000-000000000002'),
        agent('c1', '00000003-0000-4000-8000-000000000003', { state: 'stopped', group: 'stopped' }),
        agent('k1', null, { name: 'Coordinator', flow_agent: 'coordinator' }),
      ],
    });
    expect(factoryCountsOf(inbox(2, loaded))).toEqual({ openAsks: 2, agents: 2 });
  });

  it('shows no dot and no Inbox count with no open ask', () => {
    const counts = factoryCountsOf(inbox(0, snapshot({ sessions: [agent('b1', '00000002-0000-4000-8000-000000000002')] })));
    expect(hasCount(counts.openAsks)).toBe(false);
    expect(counts.agents).toBe(1);
  });

  it.each(['coordinator_replace', 'coordinator_restart'] as const)('scopes the %s dot to the active Cowork project', kind => {
    const card = ask('coordinator-ask', { kind, project_id: 'auth', session_id: 'old', work_item_id: null });
    const loaded = inbox(1, snapshot({ open_asks: [card] }));
    expect(factoryCountsOf(loaded, 'auth').coordinatorWaiting).toBe(true);
    expect(factoryCountsOf(loaded, 'other').coordinatorWaiting).toBeUndefined();
  });

  it("lights the project's coordinator while its change card waits, and not once it is answered", () => {
    const card = ask('change', { kind: 'work_item_change', project_id: 'auth', session_id: 'coord', work_item_id: null });
    expect(factoryCountsOf(inbox(1, snapshot({ open_asks: [card] })), 'auth').coordinatorWaiting).toBe(true);
    expect(factoryCountsOf(inbox(1, snapshot({ open_asks: [card] })), 'other').coordinatorWaiting).toBeUndefined();
    const answered = { ...card, state: 'answered' as const };
    expect(factoryCountsOf(inbox(0, snapshot({ open_asks: [answered] })), 'auth').coordinatorWaiting).toBeUndefined();
  });

  it('clears the project dot while its note is being written', () => {
    const writing = ask('replace', { kind: 'coordinator_replace', project_id: 'auth', coordinator_writing: true });
    expect(factoryCountsOf(inbox(0, snapshot({ open_asks: [writing] })), 'auth').coordinatorWaiting).toBeUndefined();
  });

  it('has no agents count before the first snapshot', () => {
    expect(factoryCountsOf(inbox(0, null))).toEqual({ openAsks: 0, agents: null });
  });

  it('shows a count above 0 only', () => {
    expect([1, 0, -1, null, undefined].map(hasCount)).toEqual([true, false, false, false, false]);
  });
});
