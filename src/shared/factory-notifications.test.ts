import { describe, expect, it } from 'vitest';
import { countOpenFactoryAsks, isCodexTabQuestion, isFactoryNotificationEvent, isFactoryNotificationSnapshot } from './factory-notifications';

describe('the Factory open-ask count', () => {
  it('counts each open card once across work items and coordinators', () => {
    const kinds = ['permission', 'question', 'plan_review', 'next_agent', 'sign_off', 'reaches_people', 'work_item_change'];
    const asks = kinds.map(kind => ({ ask_id: kind, kind, state: 'open' }));
    const other = ['rule_proposal', 'memory_change', 'coordinator_start', 'unknown']
      .map(kind => ({ ask_id: kind, kind, state: 'open' }));
    expect(countOpenFactoryAsks([...asks, ...asks, ...other, { ask_id: 'done', kind: 'question', state: 'answered' }])).toBe(7);
    expect(countOpenFactoryAsks([])).toBe(0);
  });
});

describe("a Codex tab's Plan mode question", () => {
  it("is a question from a Codex tab's hook, and no other harness, source or kind", () => {
    const question = { source: 'hook', harness: 'codex_tab', kind: 'question' };
    expect(isCodexTabQuestion(question)).toBe(true);
    for (const changes of [{ source: 'mcp' }, { harness: 'claude_code' }, { kind: 'permission' }, { source: null }, { harness: undefined }]) {
      expect(isCodexTabQuestion({ ...question, ...changes })).toBe(false);
    }
  });
});

describe('the desktop Factory wire contract', () => {
  const snapshot = {
    epoch: 1, as_of_seq: 0, open_asks: [{ ask_id: 'q', kind: 'question', summary: 'Choose one', project_id: 'p' }],
    sessions: [{ session_id: 's', name: 'Build' }], work_items: [{ id: 'w', title: 'Repair' }],
  };
  it('reads additive producer fields and requires the data the notifier consumes', () => {
    expect(isFactoryNotificationSnapshot({ ...snapshot, future: 3 })).toBe(true);
    const antonAsk = { ...snapshot.open_asks[0], source: 'anton_stream', harness: 'anton' };
    expect(isFactoryNotificationSnapshot({ ...snapshot, open_asks: [antonAsk] })).toBe(true);
    for (const changes of [{ epoch: -1 }, { open_asks: [{}] }, { work_items: [{ id: 'w' }] }, { sessions: null },
      { open_asks: [{ ...antonAsk, source: 1 }] }, { open_asks: [{ ...antonAsk, harness: ['anton'] }] }]) {
      expect(isFactoryNotificationSnapshot({ ...snapshot, ...changes })).toBe(false);
    }
    const event = { seq: 2, kind: 'future.event', project_id: 'p', session_id: null, data: {} };
    expect(isFactoryNotificationEvent(event)).toBe(true);
    /* Optional fields a newer sidecar adds to a known kind's data, such as
       an Anton approval's approved and a cut turn's cut. */
    expect(isFactoryNotificationEvent({ ...event, kind: 'ask.answered', data: { ask_id: 'q', answered_in: 'tab', approved: true } }))
      .toBe(true);
    expect(isFactoryNotificationEvent({ ...event, kind: 'turn.ended', data: { reason: 'interrupted', cut: true } })).toBe(true);
    expect(isFactoryNotificationEvent({ ...event, session_id: [] })).toBe(false);
    expect(isFactoryNotificationEvent({ ...event, seq: 0 })).toBe(false);
    expect(isFactoryNotificationEvent({ ...event, data: null })).toBe(false);
  });
});
