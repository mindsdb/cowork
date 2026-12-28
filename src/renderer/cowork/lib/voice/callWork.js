// The work a voice call handed Anton and still waits on (ENG-4138, prototype).
//
// - `createCallWork()` is the call's list, oldest first. Each entry gets its
//   own `done`, which resolves once it is settled (answered, dropped, given up
//   on or cleared), so whatever waits on it never waits forever.
// - `createQueueWatch()` follows queued messages by their queue item id: the
//   drain says when one runs, and a sweep of the queues finds one removed
//   before it ran (Stop drops what was queued, or the person removed it).
// - `sendForOwnTurn()` sends a request into a task and resolves with the end
//   of the turn that runs that request, not just the next turn there: a send
//   that queues behind other work waits for its own queue item's turn.
// - `askInTask()` is the same for ask_anton in a task that exists: its
//   `finished` resolves with the answer of the request's own turn.
// - `sendUntilTurnEnd()` calls back once the request's own turn is over, for
//   a doc's "Edit with agent", which unlocks the blocks it asked about then.

import { waitForTurnEnd } from './turnEnds';

// The longest a queued request is waited on: past this the call stops waiting
// (and stops counting it as running), though the message still runs.
export const OWN_TURN_WAIT_MS = 30 * 60_000;

export function createCallWork() {
  const works = new Map();
  const add = (work) => {
    const key = Symbol('call work');
    let resolveDone;
    const entry = Object.assign(work, {
      done: new Promise((resolve) => { resolveDone = resolve; }),
      // Takes it off the list; true when it was still on it (not cleared).
      settle: () => {
        if (!works.delete(key)) return false;
        resolveDone();
        return true;
      },
    });
    works.set(key, entry);
    return entry;
  };
  return {
    add,
    busy: () => works.size > 0,
    first: () => works.values().next().value || null,
    last: () => [...works.values()].at(-1) || null,
    // Everything still running for the call, oldest first.
    all: () => [...works.values()],
    inTask: (taskId) => [...works.values()].filter((w) => w.taskId === taskId),
    clear: () => { [...works.values()].forEach((w) => w.settle()); },
  };
}

export function createQueueWatch() {
  const watched = new Map();
  return {
    // `handlers`: {run(taskId), drop()}. Returns a function that stops watching.
    watch(itemId, handlers) {
      watched.set(itemId, handlers);
      return () => { if (watched.get(itemId) === handlers) watched.delete(itemId); };
    },
    // The drain took `itemId` off the queue of `taskId` to run it.
    ran(itemId, taskId) {
      const handlers = watched.get(itemId);
      if (!handlers) return;
      watched.delete(itemId);
      handlers.run(taskId);
    },
    // `queues` ({taskId: [item]}) as they are now: a watched item in none of
    // them left without running.
    sweep(queues) {
      if (!watched.size) return;
      const present = new Set(Object.values(queues || {}).flat().map((item) => item?.id));
      for (const [itemId, handlers] of [...watched]) {
        if (present.has(itemId)) continue;
        watched.delete(itemId);
        handlers.drop();
      }
    },
  };
}

/**
 * `send(onQueued, onStarting)` sends the request into `taskId`
 * (handleSendInTask), calling `onQueued(itemId)` if it queued it, or
 * `onStarting()` as it reserves the task for the request's own turn, and
 * resolves false when it couldn't take it. Resolves with `{sent, turn}`, where
 * `turn` resolves with `{content, error}` at the end of the request's own
 * turn, an error when its queue item was removed first, or `{timedOut: true}`
 * after `timeoutMs`.
 */
export async function sendForOwnTurn({ taskId, send, queueWatch, timeoutMs = OWN_TURN_WAIT_MS }) {
  let settle;
  const ended = new Promise((resolve) => { settle = resolve; });
  let waiting = null;
  const follow = (id) => {
    waiting?.cancel();
    waiting = waitForTurnEnd(id);
    waiting.promise.then(({ content, error }) => settle({ content, error: error ? String(error) : '' }));
  };
  // Followed from the moment its own turn is reserved, not from the send: a
  // turn still running there may end while the send checks the provider, and
  // that end is not this request's.
  const onStarting = () => follow(taskId);
  let unwatch = null;
  const onQueued = (itemId) => {
    waiting?.cancel();
    waiting = null;
    unwatch = queueWatch.watch(itemId, {
      run: (runTaskId) => follow(runTaskId || taskId),
      drop: () => settle({ content: '', error: 'it was taken off the queue before it ran' }),
    });
  };
  const timer = setTimeout(() => settle({ timedOut: true }), timeoutMs);
  const turn = ended.then((outcome) => {
    clearTimeout(timer);
    waiting?.cancel();
    unwatch?.();
    return outcome;
  });
  let sent;
  try {
    sent = await send(onQueued, onStarting);
  } catch (err) {
    settle({ content: '', error: 'not sent' });
    throw err;
  }
  if (sent === false) settle({ content: '', error: 'not sent' });
  // A sender that says neither (a new task's first send): its turn is the next one there.
  else if (!waiting && !unwatch) follow(taskId);
  return { sent: sent !== false, turn };
}

/**
 * ask_anton's send into an existing task (sendForOwnTurn's arguments): in a
 * task whose turn is running, the request queues and `finished` waits for the
 * turn that runs it, not the running one. Resolves with `{sent, finished}`,
 * where `finished` resolves with the answer, or rejects with the turn's error
 * (`timedOut: true` on the error when the wait gave up).
 */
export async function askInTask(args) {
  const { sent, turn } = await sendForOwnTurn(args);
  const finished = turn.then(({ content, error, timedOut }) => {
    if (timedOut) throw Object.assign(new Error('no answer in time'), { timedOut: true });
    if (error) throw new Error(String(error));
    return content;
  });
  return { sent, finished };
}

/**
 * Sends with `send(onQueued)` (as sendForOwnTurn) and resolves with whether it
 * was sent; `onTurnEnd()` is called once the request's own turn is over: done,
 * failed or stopped, taken off the queue before it ran, never sent, or waited
 * on past the timeout. Without `onTurnEnd` it only sends.
 */
export async function sendUntilTurnEnd({ onTurnEnd, send, ...args }) {
  if (!onTurnEnd) return send();
  try {
    const { sent, turn } = await sendForOwnTurn({ ...args, send });
    turn.then(() => onTurnEnd());
    return sent;
  } catch (err) {
    onTurnEnd();
    throw err;
  }
}

/**
 * The task a call's ask_anton goes to (ENG-5836: the owner's "voice work stops scattering into new
 * tasks"). One call, one task: a request with no task named, or "new", goes to the call's own task
 * when it has one, and waits its turn there when that task is busy (`queue`). A new task only for
 * the call's first request, when a project is named (the person asked for it there), or when the
 * call's task is gone, or when the operator marks it separate work (`separate`, sent by newer
 * servers; older ones never send it, so "new" alone stays in the call's task). A task named by id is
 * that task.
 * @returns {{taskId: string|null, queue: boolean}} taskId null: a new task.
 */
export function callTaskFor({ taskId = null, project = null, separate = false, callTaskId = null, tasks = [], busyIn = () => false }) {
  if (taskId && taskId !== 'new') return { taskId, queue: false };
  if (project || separate === true) return { taskId: null, queue: false };
  const own = callTaskId && tasks.find((t) => t.id === callTaskId);
  if (!own) return { taskId: null, queue: false };
  return { taskId: own.id, queue: Boolean(busyIn(own.id)) };
}
