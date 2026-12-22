import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FactoryAsk } from '../asks/types';
import { ask, snapshot, workItemUuid } from './inboxFixtures';
import type { InboxSnapshot } from './inboxModel';
import { useStartingAgent } from './useStartingAgent';

const ID = workItemUuid(12);
const PLAN: NonNullable<FactoryAsk['proposal']> = { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null,
  ultracode: false, start_line: '', repositories: [], proposed_by_session_id: null, proposed_by_name: null };
const launching = ask('first-1', { kind: 'next_agent', work_item_id: ID, opened_seq: 3, state: 'answered', submitting: true, proposal: PLAN });

function follow(asks: readonly FactoryAsk[], state: InboxSnapshot) {
  return renderHook(props => useStartingAgent(ID, props.asks, props.state), { initialProps: { asks, state } });
}

describe('useStartingAgent', () => {
  it('names the agent from the answer until the read after its launch', () => {
    const before = snapshot({});
    const view = follow([{ ...launching, state: 'open', submitting: false }], before);
    expect(view.result.current).toBeNull();
    view.rerender({ asks: [launching], state: before });
    expect(view.result.current).toBe('start_work');
    /* The launch ended, and the store hasn't read what it left yet. */
    view.rerender({ asks: [{ ...launching, submitting: undefined }], state: before });
    expect(view.result.current).toBe('start_work');
    view.rerender({ asks: [], state: snapshot({}) });
    expect(view.result.current).toBeNull();
  });

  it('names none for an ask still open, another work item’s, or a Start this window isn’t launching', () => {
    for (const other of [{ ...launching, state: 'open' as const }, { ...launching, work_item_id: workItemUuid(13) }, { ...launching, submitting: undefined }]) {
      expect(follow([other], snapshot({})).result.current).toBeNull();
    }
  });
});
