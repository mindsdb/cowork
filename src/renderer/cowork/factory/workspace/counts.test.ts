import { describe, expect, it } from 'vitest';

import { agent, snapshot } from '../inbox/inboxFixtures';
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

  it('has no agents count before the first snapshot', () => {
    expect(factoryCountsOf(inbox(0, null))).toEqual({ openAsks: 0, agents: null });
  });

  it('shows a count above 0 only', () => {
    expect([1, 0, -1, null, undefined].map(hasCount)).toEqual([true, false, false, false, false]);
  });
});
