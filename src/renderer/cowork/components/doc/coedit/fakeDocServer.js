// The docs API and the realtime connection over docQueue.sim's model server, for
// the session's tests: every message and answer takes a moment, and a test can
// break either way of reaching it.
import { vi } from 'vitest';
import { createServer } from './docQueue.sim';

const refusal = (code, status = 409) => Object.assign(new Error(code), { status, code });

/** `delay()`: how long the next message takes, in ms. */
export function createBackend(doc, { delay = () => 20 } = {}) {
  const server = createServer(doc);
  const editors = new Set();
  const people = new Map(); // by the editor who shows them
  const tellPeople = () => editors.forEach((e) => e.hearPeople());
  const backend = {
    server,
    coedit: true,
    gone: false,
    /** Someone else's edit, saved now. */
    edit(ops, who = 'someone') {
      const seq = (server.applied.get(who) ?? 0) + 1;
      const code = server.take(who, { seq, baseRev: server.rev(), ops });
      if (code) throw new Error(code);
      editors.forEach((e) => e.news());
    },
    newEditor,
  };
  const state = () => ({ rev: server.rev(), hash: server.hash(server.rev()) });
  const readDoc = () => ({ ...server.now(), rev: server.rev() });

  /**
   * One tab's way to the server. A test sets on it: `offline` (requests fail), `deaf` (no
   * message arrives), `mute` (the event stream says nothing), `lag` (ms every answer to a
   * request is late), `refuse(edit)` (a code, or null to take the edit).
   */
  function newEditor() {
    let status = 'open';
    let subscription = null; // { clientId, rev }
    const listeners = new Set();
    const statuses = new Set();
    let onEvent = null;
    let last = 0;
    let sentAt = 0;
    const deliver = (message) => {
      // In order, as one socket does.
      const at = Math.max(last, Date.now() + delay());
      last = at;
      const { current } = editor;
      setTimeout(() => { if (status === 'open' && current === editor.current && !editor.deaf) listeners.forEach((l) => l(JSON.stringify(message))); }, at - Date.now());
    };
    const since = (rev, clientId) => Array.from({ length: server.rev() - rev }, (_, i) => server.told(rev + 1 + i, clientId));
    const tell = () => {
      if (!subscription || subscription.rev === server.rev()) return;
      deliver({ type: 'doc.changes', doc: 'a', batches: since(subscription.rev, subscription.clientId) });
      subscription.rev = server.rev();
    };
    const heard = {
      'doc.open': ({ clientId, rev, token }) => {
        if (!token && !subscription) return deliver({ type: 'doc.closed', doc: 'a', reason: 'token' });
        subscription = { clientId, rev: server.rev() };
        if (!people.has(editor)) people.set(editor, { id: clientId, userId: clientId, cursor: null, locked: [] });
        setTimeout(tellPeople);
        return deliver({
          type: 'doc.opened', doc: 'a', clientId, canEdit: true, expiresIn: 300,
          lastSeq: server.applied.get(clientId) ?? null, batches: since(rev, clientId),
        });
      },
      'doc.ops': (edit) => {
        if (!subscription) return;
        const code = editor.refuse?.(edit) ?? server.take(subscription.clientId, edit);
        if (code) deliver({ type: 'doc.refused', doc: 'a', seq: edit.seq, code });
        else editors.forEach((e) => e.news());
      },
      'doc.cursor': ({ cursor }) => { if (people.has(editor)) { people.get(editor).cursor = cursor; tellPeople(); } },
      'doc.lock': ({ blocks }) => { if (people.has(editor)) { people.get(editor).locked = blocks; tellPeople(); } },
      'doc.close': () => { subscription = null; people.delete(editor); tellPeople(); },
    };
    const connection = {
      sent: [],
      status: () => status,
      onMessage: (l) => { listeners.add(l); return () => listeners.delete(l); },
      onStatus: (l) => { statuses.add(l); return () => statuses.delete(l); },
      reconnect: vi.fn(),
      send(data) {
        if (status !== 'open') return false;
        const message = JSON.parse(data);
        connection.sent.push(message);
        const { current } = editor;
        sentAt = Math.max(sentAt, Date.now() + delay());
        setTimeout(() => { if (current === editor.current) heard[message.type](message); }, sentAt - Date.now());
        return true;
      },
    };
    const request = async (answer) => {
      await new Promise((done) => { setTimeout(done, delay()); });
      if (editor.offline) throw new TypeError('network down');
      if (backend.gone) throw refusal('not_found', 404);
      const made = answer();
      await new Promise((done) => { setTimeout(done, delay()); });
      if (editor.lag) await new Promise((done) => { setTimeout(done, editor.lag); });
      if (editor.offline) throw new TypeError('network down');
      return made;
    };
    const api = {
      joinDoc: vi.fn(() => request(() => (backend.coedit ? { coedit: true, canEdit: true, token: 'token' } : { coedit: false }))),
      fetchDocState: vi.fn((_p, _a, clientId) => request(() => ({
        doc: readDoc(), hash: state().hash, lastSeq: server.applied.get(clientId) ?? null, evictedRev: 0,
      }))),
      fetchDocChanges: vi.fn((_p, _a, clientId, { rev }) => request(() => (backend.coedit
        ? { coedit: true, canEdit: true, lastSeq: server.applied.get(clientId) ?? null, batches: since(rev, clientId) }
        : { coedit: false, reload: true }))),
      postDocOps: vi.fn((_p, _a, { clientId, ...edit }) => request(() => {
        if (!backend.coedit && edit.baseRev !== server.rev()) throw refusal('reload');
        const code = editor.refuse?.(edit) ?? server.take(clientId, edit);
        if (code) throw refusal(code);
        editors.forEach((e) => e.news());
        return backend.coedit
          ? { coedit: true, lastSeq: edit.seq, batches: since(edit.baseRev, clientId).map((b) => ({ ...b, edits: b.edits.map(({ undo: _u, ...e }) => e) })),
            undo: server.log[server.rev()].edits[0].undo }
          : { coedit: false, reload: true };
      })),
      followDoc: vi.fn((_p, _a, handlers) => { onEvent = handlers.onEvent; return vi.fn(() => { onEvent = null; }); }),
    };
    const editor = {
      api, connection, current: 0, offline: false, deaf: false, mute: false, lag: 0, refuse: null,
      news: () => {
        tell();
        if (onEvent && !editor.mute) setTimeout(() => onEvent?.({ type: 'doc.updated' }), delay());
      },
      hearPeople: () => {
        if (!subscription) return;
        const others = [...people].filter(([e]) => e !== editor).map(([, p]) => ({ ...p }));
        if (others.length || editor.knew) deliver({ type: 'doc.presence', doc: 'a', people: others });
        editor.knew = others.length > 0;
      },
      close: (reason) => { subscription = null; deliver({ type: 'doc.closed', doc: 'a', reason }); },
      say: (message) => deliver({ doc: 'a', ...message }),
      /** The connection comes and goes: what was on its way is lost. */
      setStatus(next) {
        if (status === next) return;
        status = next;
        subscription = null;
        people.delete(editor);
        tellPeople();
        editor.current += 1;
        statuses.forEach((l) => l(next));
      },
      /** What a session is made of. */
      options: () => ({
        projectRef: 'p', artifactId: 'a', read: { doc: readDoc(), hash: state().hash }, token: 'token', api, connection,
      }),
    };
    editors.add(editor);
    return editor;
  }
  return backend;
}
