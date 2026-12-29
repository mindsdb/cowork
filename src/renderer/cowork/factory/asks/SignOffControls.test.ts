import { describe, expect, it } from 'vitest';
import { agent, snapshot } from '../inbox/inboxFixtures';
import { stopHereConfirmed } from './SignOffControls';

describe('stopHereConfirmed', () => {
  const item = 'item-12';

  it("covers the signed-off agent and its stage's earlier attempts on the work item, and no other agent", () => {
    const sessions = [
      agent('plan-1', item, { flow_agent: 'start_work', name: 'Scope', state: 'idle' }),
      agent('plan-2', item, { flow_agent: 'start_work', name: 'Scope 2' }),
      agent('build-1', item, { flow_agent: 'build' }),
      agent('plan-other', 'item-14', { flow_agent: 'start_work', name: 'Scope' }),
    ];
    expect(stopHereConfirmed(snapshot({ sessions }), 'sign-off-12', item, 'start_work', 'plan-2'))
      .toEqual({ ask_id: 'sign-off-12', session_ids: ['plan-2', 'plan-1'] });
  });

  it('keeps the signed-off agent before the snapshot lists it', () => {
    expect(stopHereConfirmed(null, 'sign-off-12', item, 'start_work', 'plan-2')).toEqual({ ask_id: 'sign-off-12', session_ids: ['plan-2'] });
  });
});
