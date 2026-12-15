import { FACTORY_TRAY_ANTON_RESPONSE_PATH, FACTORY_TRAY_ATTEMPT_HEADER } from '../../../../shared/factory-contract';
import { authFetch, fetchSessionResult, streamMessage } from '../../api';
import { factoryRouteUrl, FACTORY_READ_TIMEOUT_MS } from '../factoryRead';
import { acceptedAntonTrayTurns } from '../agent/antonTrayTurns';

/** The private Factory chat can be receiving a turn with its pane closed.
 * Each conversation drains its own queue. Only a successful Send IPC reply
 * can add the user's notes; an event or a page refresh cannot submit input. */
export function createAntonTrayQueue({ ready, readTask, submit, wait }) {
  const queues = new Map();
  const current = new Map();

  async function deliver(item, receipt, report) {
    const id = item.conversationId;
    while (true) {
      if (current.get(item.sendId)?.item !== item) throw new Error('Tray send changed');
      if (!await ready(item)) {
        report('next_step');
        await wait();
        continue;
      }
      if (current.get(item.sendId)?.item !== item) throw new Error('Tray send changed');
      // Picks belong to the chat when it takes the message. They may have changed
      // while the previous turn was running or a question waited for its answer.
      const result = await readTask(id);
      if (result.status !== 'ok' || result.task.id !== id || result.task.projectId !== item.projectId
        || result.task.harness !== 'anton' || current.get(item.sendId)?.item !== item) {
        throw new Error('Factory chat changed');
      }
      let accepted = false;
      try {
        await new Promise((resolve, reject) => {
          function started() {
            if (accepted) return;
            accepted = true;
            report('typed');
            void receipt('written');
            acceptedAntonTrayTurns.dispatchEvent(new Event(id));
          }
          submit(id, item.text, {
            trayAttemptId: item.attemptId, projectId: item.projectId, projectName: result.task.projectName, harness: 'anton',
            model: result.task.model, reasoningEffort: result.task.reasoningEffort,
            onEvent(event) {
              if (event.type === 'response.created' && event.conversation_id === id) started();
            },
            onDone(completedId) {
              if (completedId !== id) { reject(new Error('Factory chat changed')); return; }
              started();
              resolve();
            },
            onError(message, detail) { reject(Object.assign(new Error(message), { code: detail?.code })); },
          });
        });
        return;
      } catch (error) {
        if (accepted) return;
        // The user's own message may have won the idle check.
        if (error.code !== 'turn_in_progress') throw error;
        report('next_step');
        await wait();
      }
    }
  }

  return function enqueue(item, writeReceipt) {
    const existing = current.get(item.sendId);
    if (existing?.item.attemptId === item.attemptId) return existing.outcome;
    let setOutcome;
    const outcome = new Promise(resolve => { setOutcome = resolve; });
    current.set(item.sendId, { item, outcome });
    const report = state => setOutcome({ kind: 'typed', state, sendId: item.sendId, agentName: item.agentName });
    const receipt = result => writeReceipt({ result, sendId: item.sendId, sessionId: item.conversationId, attemptId: item.attemptId }).catch(() => {});
    const prior = queues.get(item.conversationId);
    if (prior) report('next_step');
    const run = (prior ?? Promise.resolve()).then(() => deliver(item, receipt, report)).catch(async () => {
      await receipt('not_delivered');
      setOutcome({ kind: 'failed', failure: 'unavailable' });
    }).finally(() => {
      if (current.get(item.sendId)?.item === item) current.delete(item.sendId);
      if (queues.get(item.conversationId) === run) queues.delete(item.conversationId);
    });
    queues.set(item.conversationId, run);
    return outcome;
  };
}

export const deliverAntonTray = createAntonTrayQueue({
  async ready(item) {
    const url = factoryRouteUrl(FACTORY_TRAY_ANTON_RESPONSE_PATH);
    url.searchParams.set('send_id', item.sendId);
    const response = await authFetch(url.toString(), {
      cache: 'no-store', headers: { [FACTORY_TRAY_ATTEMPT_HEADER]: item.attemptId },
      signal: AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error('Tray send changed');
    const { ready } = await response.json();
    if (typeof ready !== 'boolean') throw new Error('Factory chat unavailable');
    return ready;
  },
  readTask: fetchSessionResult,
  submit: streamMessage,
  wait: () => new Promise(resolve => setTimeout(resolve, 1000)),
});
