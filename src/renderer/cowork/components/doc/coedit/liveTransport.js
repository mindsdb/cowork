// A doc over the tab's realtime connection (cowork-server docs/live): `doc.*`
// messages in and out. What to do about them is docSession's.

/**
 * What a transport hears of the doc. `opened` and `changed` carry what the
 * server answered: `batches`, or `reload` when the doc has to be read again.
 * @typedef {{
 *   opened: (answer: { canEdit?: boolean, lastSeq?: number | null, expiresIn?: number, batches?: any[], reload?: boolean }) => void,
 *   batches: (batches: any[]) => void,
 *   refused: (seq: number, code: string) => void,
 *   reload: () => void,
 *   published: () => void,
 *   people: (people: import('./presence').Person[]) => void,
 *   closed: (reason: string) => void,
 * }} DocListener
 */

/**
 * @param {{ artifactId: string, clientId: string, on: DocListener,
 *   connection: Pick<import('../../../../lib/realtimeConnection').RealtimeConnection, 'onMessage' | 'send'> }} options
 */
export function createLiveTransport({ artifactId, clientId, connection, on }) {
  const send = (type, fields) => connection.send(JSON.stringify({ type, doc: artifactId, ...fields }));

  const hear = (frame) => {
    if (typeof frame !== 'string') return;
    let message;
    try {
      message = JSON.parse(frame);
    } catch {
      return; // another feature's
    }
    if (message?.doc !== artifactId) return;
    switch (message.type) {
      // One subscription a doc on a connection: it answers whoever opened it last.
      case 'doc.opened': if (message.clientId === clientId) on.opened(message); break;
      case 'doc.changes': on.batches(message.batches); break;
      case 'doc.refused': on.refused(message.seq, message.code); break;
      case 'doc.reload': on.reload(); break;
      case 'doc.published': on.published(); break;
      case 'doc.presence': on.people(message.people); break;
      case 'doc.closed': on.closed(message.reason); break;
      default:
    }
  };
  const stop = connection.onMessage(hear);

  return {
    /** Open the doc with a one-time `token`, or, without one, go on from `state` after reading the doc again. */
    open: (state, token) => send('doc.open', { clientId, ...state, ...(token ? { token } : {}) }),
    send: (edit) => send('doc.ops', edit),
    /** `doc.cursor` or `doc.lock`: neither has an answer. */
    show: send,
    close() {
      send('doc.close', {});
      stop();
    },
  };
}
