import { fetchInFlightStatus, fetchSessionResult, streamMessage } from '../../api';
import { factoryLaunch } from '../../../platform/host';
import { getAskSnapshot } from '../asks/useFactoryAsks';
import { writerOpenAsk } from './trayModel';
import { listTraySends } from './trayRequests';

/** The private Factory chat can be receiving a turn with its pane closed.
 * Each conversation drains its own queue. Only a successful Send IPC reply
 * can add the user's notes; an event or a page refresh cannot submit input. */
export function createAntonTrayQueue({ inFlight, readTask, mayDeliver, waitsForAnswer, submit, wait }) {
  const queues = new Map();
  const current = new Map();

  async function deliver(item, receipt, report) {
    const id = item.conversationId;
    const result = await readTask(id);
    if (result.status !== 'ok' || result.task.id !== id || result.task.projectId !== item.projectId
      || result.task.harness !== 'anton') throw new Error('Factory chat changed');
    while (true) {
      if (current.get(item.sendId) !== item || !await mayDeliver(item)) throw new Error('Tray send changed');
      if ((await inFlight(id, { strict: true })).in_flight || await waitsForAnswer(id)) {
        report('next_step');
        await wait();
        continue;
      }
      if (current.get(item.sendId) !== item) throw new Error('Tray send changed');
      let accepted = false;
      try {
        await new Promise((resolve, reject) => {
          function started() {
            if (accepted) return;
            accepted = true;
            report('typed');
            void receipt('written');
          }
          submit(id, item.text, {
            projectId: item.projectId, projectName: result.task.projectName, harness: 'anton',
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
    current.set(item.sendId, item);
    let setOutcome;
    const outcome = new Promise(resolve => { setOutcome = resolve; });
    const report = state => setOutcome({ kind: 'typed', state, sendId: item.sendId, agentName: item.agentName });
    const receipt = result => writeReceipt({ result, sendId: item.sendId, sessionId: item.conversationId, attemptId: item.attemptId }).catch(() => {});
    const prior = queues.get(item.conversationId);
    if (prior) report('next_step');
    const run = (prior ?? Promise.resolve()).then(() => deliver(item, receipt, report)).catch(async () => {
      await receipt('not_delivered');
      setOutcome({ kind: 'failed', failure: 'unavailable' });
    }).finally(() => {
      if (current.get(item.sendId) === item) current.delete(item.sendId);
      if (queues.get(item.conversationId) === run) queues.delete(item.conversationId);
    });
    queues.set(item.conversationId, run);
    return outcome;
  };
}

export const deliverAntonTray = createAntonTrayQueue({
  inFlight: fetchInFlightStatus,
  readTask: fetchSessionResult,
  waitsForAnswer: async id => writerOpenAsk(await getAskSnapshot(new AbortController().signal), id),
  submit: streamMessage,
  wait: () => new Promise(resolve => setTimeout(resolve, 1000)),
  async mayDeliver(item) {
    const [sends, authority] = await Promise.all([
      listTraySends(item.pageId, new AbortController().signal),
      factoryLaunch.worktreeAuthority(item.conversationId),
    ]);
    return authority.kind === 'ok' && authority.value.authorized && sends.some(send =>
      send.send_id === item.sendId && send.session_id === item.conversationId && send.project_id === item.projectId
      && send.state === 'next_step' && !send.closed);
  },
});
