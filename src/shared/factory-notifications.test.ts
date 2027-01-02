import { describe, expect, it } from 'vitest';
import {
  countOpenFactoryAsks, isCodexTabQuestion, isCoordinatorRequest, isFactoryNotificationEvent, isFactoryNotificationSnapshot, isRemindedLater,
  remindedWorkItemIds, type NotificationAsk,
} from './factory-notifications';
import type { QueuedStart } from './factory-queued-start';

/* A Start the user clicked while Build still worked in its folder. */
const QUEUED: QueuedStart = {
  queued_at: '2026-12-14T09:00:00Z', click: { pick: { model: null, effort: null, ultracode: false }, start_line: null, warnings: [] },
  waits_on: 'turn', holder: { session_id: 'build', flow_agent: 'build', name: 'build-12' },
  task: null, hold: null, needs_you: false,
};

describe('the Factory open-ask count', () => {
  it('counts each open card once across work items and coordinators', () => {
    const kinds = ['permission', 'question', 'plan_review', 'next_agent', 'sign_off', 'reaches_people', 'repository_add', 'work_item_change',
      'coordinator_replace', 'coordinator_restart'];
    const asks = kinds.map(kind => ({ ask_id: kind, kind, state: 'open' }));
    /* No agent waits on a cut-off request any more. */
    const other = ['rule_proposal', 'memory_change', 'coordinator_start', 'kept_ask', 'unknown']
      .map(kind => ({ ask_id: kind, kind, state: 'open' }));
    expect(countOpenFactoryAsks([...asks, ...asks, ...other, { ask_id: 'done', kind: 'question', state: 'answered' }], [])).toBe(10);
    expect(countOpenFactoryAsks([], [])).toBe(0);
  });

  it('leaves out the asks of a work item reminded later', () => {
    const now = Date.parse('2026-12-14T09:00:00Z');
    const reminded = remindedWorkItemIds([
      { id: 'w1', snoozed_until: '2026-12-15T09:00:00Z' }, { id: 'w2', snoozed_until: null }, { id: 'w3' },
    ], now);
    expect([...reminded]).toEqual(['w1']);
    const asks = [
      { ask_id: 'a1', kind: 'permission', state: 'open', work_item_id: 'w1' },
      { ask_id: 'a2', kind: 'question', state: 'open', work_item_id: 'w2' },
      { ask_id: 'a3', kind: 'work_item_change', state: 'open', work_item_id: null },
    ];
    expect(countOpenFactoryAsks(asks, [], reminded)).toBe(2);
    expect(countOpenFactoryAsks(asks, [])).toBe(3);
  });

  it('leaves out a next agent whose Start waits by itself for its folder, and counts it again once it needs the user', () => {
    const next = { ask_id: 'next', kind: 'next_agent', state: 'open', work_item_id: 'w1' };
    expect(countOpenFactoryAsks([{ ...next, queued_start: QUEUED }], [])).toBe(0);
    expect(countOpenFactoryAsks([{ ...next, queued_start: { ...QUEUED, waits_on: 'cut', needs_you: true } }], [])).toBe(1);
    expect(countOpenFactoryAsks([{ ...next, queued_start: null }], [])).toBe(1);
  });

  /* The snapshot keeps a reminder that came due until the sidecar releases
     it, and the count takes its asks back at the due time, as the rows do. */
  it('counts the asks of a work item whose reminder came due before the sidecar released it', () => {
    const items = [{ id: 'w1', snoozed_until: '2026-12-15T09:00:00Z' }];
    expect(isRemindedLater(items[0], Date.parse('2026-12-15T08:59:59Z'))).toBe(true);
    expect(isRemindedLater(items[0], Date.parse('2026-12-15T09:00:00Z'))).toBe(false);
    const reminded = remindedWorkItemIds(items, Date.parse('2026-12-15T09:00:01Z'));
    expect(reminded.size).toBe(0);
    expect(countOpenFactoryAsks([{ ask_id: 'a1', kind: 'permission', state: 'open', work_item_id: 'w1' }], [], reminded)).toBe(1);
  });
});

describe("a coordinator's request", () => {
  const sessions = [{ session_id: 'coord', work_item_id: null }, { session_id: 'build', work_item_id: 'w1' }];
  const counted = ['permission', 'question', 'plan_review', 'next_agent', 'sign_off', 'reaches_people', 'repository_add', 'work_item_change',
    'coordinator_replace', 'coordinator_restart'];
  const request = (kind: string, fields: Partial<NotificationAsk> = {}) =>
    ({ ask_id: kind, kind, state: 'open', session_id: 'coord', work_item_id: null, ...fields });

  it.each([...counted, 'session_close'])('is an open %s that no work item owns, and the count holds it', kind => {
    expect(isCoordinatorRequest(request(kind), sessions)).toBe(true);
    expect(countOpenFactoryAsks([request(kind)], sessions)).toBe(1);
    /* A page question names no session, and the snapshot can leave a session out. */
    expect(isCoordinatorRequest(request(kind, { session_id: null }), sessions)).toBe(true);
    expect(isCoordinatorRequest(request(kind, { session_id: 'gone' }), sessions)).toBe(true);
  });

  it.each([
    ['names a work item itself', { work_item_id: 'w1' }],
    ["comes from a work item's agent", { session_id: 'build' }],
    ['is answered', { state: 'answered' }],
    ["waits on the coordinator's note", { coordinator_writing: true }],
  ])('is no ask that %s', (_, fields) => {
    for (const kind of [...counted, 'session_close']) expect(isCoordinatorRequest(request(kind, fields), sessions)).toBe(false);
  });

  it.each(['rule_proposal', 'memory_change', 'coordinator_start', 'unknown'])('is no %s, which the count leaves out too', kind => {
    expect(isCoordinatorRequest(request(kind), sessions)).toBe(false);
    expect(countOpenFactoryAsks([request(kind)], sessions)).toBe(0);
  });

  it("leaves a work item agent's request to end out of the count, and keeps its other asks in", () => {
    for (const owned of [{ work_item_id: 'w1' }, { session_id: 'build' }]) {
      expect(countOpenFactoryAsks([request('session_close', owned)], sessions)).toBe(0);
      expect(countOpenFactoryAsks([request('permission', owned)], sessions)).toBe(1);
    }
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
    /* The queue of a next agent's Start, from a sidecar that keeps one. */
    const queued = (queued_start: unknown) => isFactoryNotificationSnapshot({ ...snapshot, open_asks: [{ ...snapshot.open_asks[0], kind: 'next_agent', queued_start }] });
    expect([queued(QUEUED), queued(null), queued(undefined)]).toEqual([true, true, true]);
    expect([queued({ ...QUEUED, waits_on: 'a_later_wait' }), queued({ ...QUEUED, needs_you: undefined }), queued('queued')]).toEqual([false, false, false]);
    /* The steps a plan's banner reads, on the work item and on each part. */
    const stepped = { id: 'w', title: 'Repair', flow_step: 'review', agent_step: 'fix_plan',
      parts: [{ label: 'parser', state: 'running', session_id: 's', agent_step: 'fix_plan' }, { label: 'docs', state: 'proposed', session_id: null }] };
    expect(isFactoryNotificationSnapshot({ ...snapshot, work_items: [stepped] })).toBe(true);
    for (const changes of [{ epoch: -1 }, { open_asks: [{}] }, { work_items: [{ id: 'w' }] }, { sessions: null },
      { open_asks: [{ ...antonAsk, source: 1 }] }, { open_asks: [{ ...antonAsk, harness: ['anton'] }] },
      { work_items: [{ ...stepped, agent_step: 3 }] },
      { work_items: [{ ...stepped, parts: [{ label: 'parser', state: 'running', session_id: ['s'] }] }] }]) {
      expect(isFactoryNotificationSnapshot({ ...snapshot, ...changes })).toBe(false);
    }
    /* A New entry's line, including a code this build doesn't know. */
    const unread = { entry_key: 'w', last_read_seq: 3, unread_reason: 'ask.question', unread_params: { agent: 'build' }, marked_seq: 5 };
    expect(isFactoryNotificationSnapshot({ ...snapshot, unread: [unread, { ...unread, unread_reason: 'future.code' }] })).toBe(true);
    for (const row of [{ ...unread, marked_seq: -1 }, { ...unread, unread_params: null }, { ...unread, unread_reason: null }]) {
      expect(isFactoryNotificationSnapshot({ ...snapshot, unread: [row] })).toBe(false);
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
