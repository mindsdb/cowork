import { describe, expect, it } from 'vitest';
import { countOpenFactoryAsks, isFactoryNotificationEvent, isFactoryNotificationSnapshot } from './factory-notifications';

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

describe('the desktop Factory wire contract', () => {
  const snapshot = {
    epoch: 1, as_of_seq: 0, open_asks: [{ ask_id: 'q', kind: 'question', summary: 'Choose one', project_id: 'p' }],
    sessions: [{ session_id: 's', name: 'Build' }], work_items: [{ id: 'w', title: 'Repair' }],
  };
  it('reads additive producer fields and requires the data the notifier consumes', () => {
    expect(isFactoryNotificationSnapshot({ ...snapshot, future: 3 })).toBe(true);
    for (const changes of [{ epoch: -1 }, { open_asks: [{}] }, { work_items: [{ id: 'w' }] }, { sessions: null }]) {
      expect(isFactoryNotificationSnapshot({ ...snapshot, ...changes })).toBe(false);
    }
    const event = { seq: 2, kind: 'future.event', project_id: 'p', session_id: null, data: {} };
    expect(isFactoryNotificationEvent(event)).toBe(true);
    expect(isFactoryNotificationEvent({ ...event, session_id: [] })).toBe(false);
    expect(isFactoryNotificationEvent({ ...event, seq: 0 })).toBe(false);
    expect(isFactoryNotificationEvent({ ...event, data: null })).toBe(false);
  });
});
