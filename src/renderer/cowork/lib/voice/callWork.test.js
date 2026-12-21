import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportTurnEnd } from './turnEnds';
import { OWN_TURN_WAIT_MS, askInTask, callTaskFor, createCallWork, createQueueWatch, sendForOwnTurn, sendUntilTurnEnd } from './callWork';

// Stands in for the app's queue: a send into a busy task queues an item, the
// drain later runs it (watch.ran) and a Stop or removal drops it (sweep).
function fakeQueue(watch) {
  let queues = {};
  let seq = 0;
  return {
    send: (taskId, busy) => async (onQueued) => {
      if (!busy) return true;
      seq += 1;
      const id = `q_${seq}`;
      queues = { ...queues, [taskId]: [...(queues[taskId] || []), { id }] };
      onQueued(id);
      return true;
    },
    run(taskId) {
      const [head, ...rest] = queues[taskId];
      watch.ran(head.id, taskId);
      queues = { ...queues, [taskId]: rest };
      watch.sweep(queues);
    },
    drop(taskId) {
      queues = { ...queues, [taskId]: [] };
      watch.sweep(queues);
    },
  };
}

const settled = async (promise) => {
  let out = 'pending';
  promise.then((v) => { out = v; });
  await new Promise((r) => { setTimeout(r, 0); });
  return out;
};

afterEach(() => { vi.useRealTimers(); });

describe("the call's work", () => {
  it('is busy until each entry settles, and each entry has its own done', async () => {
    const list = createCallWork();
    const a = list.add({ request: 'A', taskId: 't1' });
    const b = list.add({ request: 'B', taskId: 't2' });
    expect(list.first()).toBe(a);
    expect(list.last()).toBe(b);
    expect(list.inTask('t2')).toEqual([b]);
    expect(b.settle()).toBe(true);
    expect(await settled(b.done)).toBeUndefined();
    expect(await settled(a.done)).toBe('pending');
    expect(list.busy()).toBe(true);
    list.clear();
    expect(list.busy()).toBe(false);
    expect(await settled(a.done)).toBeUndefined();
    // Cleared: settling again says it was no longer there.
    expect(a.settle()).toBe(false);
  });
});

describe("the call's work in several tasks at once (ENG-4631)", () => {
  it('lists every entry, and tells one task\'s work from another\'s', () => {
    const works = createCallWork();
    const churn = works.add({ request: 'Look up churn', taskId: 't1' });
    const pricing = works.add({ request: 'Compare pricing', taskId: 't2' });
    expect(works.all()).toEqual([churn, pricing]);
    // ask_anton refuses only in a task the call is busy in: t3 starts at once.
    expect(works.inTask('t1')).toEqual([churn]);
    expect(works.inTask('t3')).toEqual([]);
    churn.settle();
    expect(works.all()).toEqual([pricing]);
  });
});

describe('a request sent for its own turn', () => {
  it('sent at once, ends with the next turn in its task', async () => {
    const watch = createQueueWatch();
    const queue = fakeQueue(watch);
    const { sent, turn } = await sendForOwnTurn({ taskId: 't1', queueWatch: watch, send: queue.send('t1', false) });
    expect(sent).toBe(true);
    reportTurnEnd(['t1'], { content: 'Done.' });
    await expect(turn).resolves.toEqual({ content: 'Done.', error: '' });
  });

  it('queued behind other work, waits for the turn its own item runs, not the one ahead', async () => {
    const watch = createQueueWatch();
    const queue = fakeQueue(watch);
    const x = await sendForOwnTurn({ taskId: 't1', queueWatch: watch, send: queue.send('t1', true) });
    const y = await sendForOwnTurn({ taskId: 't1', queueWatch: watch, send: queue.send('t1', true) });
    // The work ahead (Z) ends: neither queued request's turn yet.
    reportTurnEnd(['t1'], { content: 'Z' });
    expect(await settled(x.turn)).toBe('pending');
    queue.run('t1');
    reportTurnEnd(['t1'], { content: 'X' });
    await expect(x.turn).resolves.toEqual({ content: 'X', error: '' });
    expect(await settled(y.turn)).toBe('pending');
    queue.run('t1');
    reportTurnEnd(['t1'], { content: 'Y' });
    await expect(y.turn).resolves.toEqual({ content: 'Y', error: '' });
  });

  it('settles when its queue item is dropped before it runs (a Stop)', async () => {
    const watch = createQueueWatch();
    const queue = fakeQueue(watch);
    const { turn } = await sendForOwnTurn({ taskId: 't1', queueWatch: watch, send: queue.send('t1', true) });
    queue.drop('t1');
    await expect(turn).resolves.toMatchObject({ error: expect.stringMatching(/taken off the queue/) });
  });

  it('gives up after a long while', async () => {
    vi.useFakeTimers();
    const watch = createQueueWatch();
    const queue = fakeQueue(watch);
    const { turn } = await sendForOwnTurn({ taskId: 't1', queueWatch: watch, send: queue.send('t1', true) });
    await vi.advanceTimersByTimeAsync(OWN_TURN_WAIT_MS + 1);
    await expect(turn).resolves.toEqual({ timedOut: true });
  });

  it('sent at once behind a turn that ends while it is checked, waits for its own turn', async () => {
    const watch = createQueueWatch();
    // The turn still running ends while the send checks the provider; then the send reserves its own.
    const send = async (_onQueued, onStarting) => {
      reportTurnEnd(['t1'], { content: 'earlier' });
      await Promise.resolve();
      onStarting();
      return true;
    };
    const { turn } = await sendForOwnTurn({ taskId: 't1', queueWatch: watch, send });
    expect(await settled(turn)).toBe('pending');
    reportTurnEnd(['t1'], { content: 'own' });
    await expect(turn).resolves.toEqual({ content: 'own', error: '' });
  });

  it("says when the task couldn't take it", async () => {
    const watch = createQueueWatch();
    const { sent } = await sendForOwnTurn({ taskId: 't1', queueWatch: watch, send: async () => false });
    expect(sent).toBe(false);
  });
});

describe("ask_anton in a task whose turn is running", () => {
  it("hears the answer of the request's own turn, not the running one's", async () => {
    const watch = createQueueWatch();
    const queue = fakeQueue(watch);
    const { sent, finished } = await askInTask({ taskId: 't1', queueWatch: watch, send: queue.send('t1', true) });
    expect(sent).toBe(true);
    // The person's typed turn ends first.
    reportTurnEnd(['t1'], { content: 'the older answer' });
    expect(await settled(finished)).toBe('pending');
    queue.run('t1');
    reportTurnEnd(['t1'], { content: 'the new answer' });
    await expect(finished).resolves.toBe('the new answer');
  });

  it('fails with the turn, and marks a wait that gave up', async () => {
    const watch = createQueueWatch();
    const queue = fakeQueue(watch);
    const stopped = await askInTask({ taskId: 't1', queueWatch: watch, send: queue.send('t1', false) });
    reportTurnEnd(['t1'], { error: 'The task was stopped.' });
    await expect(stopped.finished).rejects.toThrow('The task was stopped.');
    vi.useFakeTimers();
    const late = await askInTask({ taskId: 't2', queueWatch: watch, send: queue.send('t2', true) });
    const caught = late.finished.catch((err) => err);
    await vi.advanceTimersByTimeAsync(OWN_TURN_WAIT_MS + 1);
    expect(await caught).toMatchObject({ timedOut: true });
  });
});

describe('a request followed to the end of its own turn', () => {
  it('calls back when its own turn ends, not the one ahead of it', async () => {
    const watch = createQueueWatch();
    const queue = fakeQueue(watch);
    const onTurnEnd = vi.fn();
    const sent = await sendUntilTurnEnd({ taskId: 't1', queueWatch: watch, onTurnEnd, send: queue.send('t1', true) });
    expect(sent).toBe(true);
    reportTurnEnd(['t1'], { content: 'ahead' });
    await Promise.resolve();
    expect(onTurnEnd).not.toHaveBeenCalled();
    queue.run('t1');
    reportTurnEnd(['t1'], { error: 'The task was stopped.' });
    await vi.waitFor(() => expect(onTurnEnd).toHaveBeenCalledTimes(1));
  });

  it('calls back when it was not sent, or the send threw', async () => {
    const watch = createQueueWatch();
    const notSent = vi.fn();
    await expect(sendUntilTurnEnd({ taskId: 't1', queueWatch: watch, onTurnEnd: notSent, send: async () => false }))
      .resolves.toBe(false);
    await vi.waitFor(() => expect(notSent).toHaveBeenCalledTimes(1));
    const threw = vi.fn();
    await expect(sendUntilTurnEnd({
      taskId: 't1', queueWatch: watch, onTurnEnd: threw, send: async () => { throw new Error('no'); },
    })).rejects.toThrow('no');
    expect(threw).toHaveBeenCalled();
  });

  it('only sends without a callback', async () => {
    const send = vi.fn(async () => true);
    await expect(sendUntilTurnEnd({ taskId: 't1', queueWatch: createQueueWatch(), send })).resolves.toBe(true);
    expect(send).toHaveBeenCalledWith();
  });
});

describe('callTaskFor: one call, one task (ENG-5836)', () => {
  const tasks = [{ id: 't1' }, { id: 't2' }];
  it('keeps "new" and no task in the call\'s own task, queued when busy there', () => {
    expect(callTaskFor({ taskId: 'new', callTaskId: 't1', tasks })).toEqual({ taskId: 't1', queue: false });
    expect(callTaskFor({ callTaskId: 't1', tasks, busyIn: (id) => id === 't1' })).toEqual({ taskId: 't1', queue: true });
  });
  it('opens a new task for the first request, a named project, or when the call\'s task is gone', () => {
    expect(callTaskFor({ taskId: 'new', tasks })).toEqual({ taskId: null, queue: false });
    expect(callTaskFor({ taskId: 'new', project: { id: 'p' }, callTaskId: 't1', tasks })).toEqual({ taskId: null, queue: false });
    expect(callTaskFor({ taskId: 'new', callTaskId: 'gone', tasks })).toEqual({ taskId: null, queue: false });
    expect(callTaskFor({ taskId: 'new', separate: true, callTaskId: 't1', tasks })).toEqual({ taskId: null, queue: false });
  });
  it('goes to a task named by id', () => {
    expect(callTaskFor({ taskId: 't2', callTaskId: 't1', tasks })).toEqual({ taskId: 't2', queue: false });
  });
});
