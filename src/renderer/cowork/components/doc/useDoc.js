// useDoc — one open doc: load, follow live changes, and write.
//
// The person's edits are applied locally first (`applyLocal`) and queued; the
// queue drains one request at a time, and each answer from the server becomes
// the new base with whatever is still queued replayed on top. Changes made by
// anyone else — the agent writing a section, another window — arrive on the
// doc's event stream and are rebased the same way, so a person typing while
// the agent writes never loses keystrokes and never sees the agent's text
// jump under the caret.
//
// `transport` is where the doc lives, the caller's to choose, behind three
// calls: fetchDoc(projectRef, artifactId) → { doc, capabilities, card },
// followDoc(projectRef, artifactId, { onEvent, onReconnect }) → stop, and
// postDocOps(projectRef, artifactId, body) → { doc }.
//
// Undo and redo are the doc's, not the browser's: the browser's Cmd+Z knows
// only typing and runs across every block on the page. The server answers
// each of the person's writes with `undo`, the ops that put back what it
// changed (cowork-server docs/undo.py); an undo is a write of those, and its
// answer's `undo` is the redo. One is sent only while what it would put back
// still reads as that write left it (`undoStillApplies`), so it never takes
// the agent's later change with it. `refuseStep(ops)`, when it answers true,
// keeps a step from being sent (a block it would change is locked) and leaves
// it on the stack.
//
// Where the server lets people edit a doc together (`transport.joinDoc` says
// so), the open doc is handed to a session (coedit/docSession) once it is read
// and nothing is on its way, and the session keeps it from then on. When it is
// over, or was never to be had, the doc goes on as above.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { heldSession, joinSession } from './coedit/docSession';
import { withShown } from './coedit/editorOps';
import { applyLocal, holdsEdit, newId, settleOps, undoStillApplies } from './docModel';

/** @typedef {import('./docModel').Doc} Doc */
/** @typedef {import('./docModel').DocOp} DocOp */
/**
 * `canEdit`: the doc is the person's own, its sharing and history with it. `canEditDoc`: whether
 * they may edit its page, once it is edited together; until then that is `canEdit` too.
 * @typedef {{ canEdit?: boolean, canEditDoc?: boolean, canAddressWithAgent?: boolean, exportFormats?: string[] }} DocCapabilities
 */
/** @typedef {import('../artifact').ArtifactViewerArtifact & { htmlPath?: string }} DocCard */
/** What docApi throws: the answer's status and the server's code beside the message.
 * `lostText`: what the person typed in an edit given up in a doc edited together.
 * @typedef {Error & { status?: number, code?: string, lostText?: string }} DocError */
/** An edit waiting for its answer; `resolve` takes the server's, or null when it was dropped.
 * @typedef {{
 *   ops: DocOp[], tab?: string, kind?: string, unsure?: boolean,
 *   resolve?: (res: { doc: Doc, undo?: DocOp[] } | null) => void,
 * }} QueuedEdit */
/** @typedef {{ ops: DocOp[], after: Doc }} UndoStep */
/**
 * @typedef {{
 *   projectRef: string, artifactId: string, base: Doc | null, queue: QueuedEdit[], sending: boolean,
 *   retry: { n: number, timer: ReturnType<typeof setTimeout> | null },
 *   undo: UndoStep[], redo: UndoStep[], idle: ((value?: unknown) => void)[], hasCard?: boolean,
 *   session: ReturnType<typeof joinSession> | null, leave?: () => void, hold: (() => void) | null,
 *   kept: { code: string, text: string } | null,
 * }} DocRun
 */

const FLASH_MS = 1800;
export const AGENT_ACTIVE_MS = 4000;
// Retry waits while the doc's server can't be reached (it restarting, say).
const RETRY_MS = [1000, 2000, 4000, 8000];

/** No answer of any kind (fetch's TypeError): the server was not reached, or the
 * connection dropped before its answer, so the edit may or may not have landed. */
const notSent = (e) => e instanceof TypeError;

// How often a doc that can't be edited together asks whether it can now.
export const ASK_AGAIN_MS = 5 * 60_000;
// How soon it asks again when the answer was a failure: until then it writes over what others type in the same block.
const JOIN_RETRY_MS = [...RETRY_MS, 30_000];

// Steps kept to undo; a longer history is the version history's.
const UNDO_STEPS = 100;

/** A failure that says nothing of whether the doc can be edited together. */
const passing = (e) => !(e?.status >= 400 && e.status < 500) || e.status === 408 || e.status === 429;

/** The words given up in a doc edited together: those still on show from before, and `lost`, its session's. */
const allLost = (kept, lost) => (!kept || !lost ? lost || kept
  : { code: lost.code, text: [kept.text, lost.text].filter(Boolean).join('\n') });

/** The server failed, or took too long to answer: the edit may have landed or not. */
const outcomeUnknown = (e) => e?.code === 'timeout' || (typeof e?.status === 'number' && e.status >= 500);

/** What the person may do in a doc edited together. A server from before editors says nothing of
 * the agent: the doc's own answer stands. */
const rightsIn = ({ canEdit, canAskAgent }) => ({
  canEditDoc: canEdit, ...(canAskAgent !== undefined && { canAddressWithAgent: canAskAgent }),
});

/** The server's copy with the edits still waiting replayed on it. */
const withQueue = (r) => r.queue.reduce((d, item) => applyLocal(d, item.ops, { tab: item.tab }) || d, r.base);

export function useDoc({ projectRef, artifactId, transport, refuseStep }) {
  const { fetchDoc, followDoc, postDocOps, joinDoc } = transport;
  const [doc, setDoc] = useState(/** @type {Doc | null} */ (null));
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(/** @type {DocError | null} */ (null));
  const [capabilities, setCapabilities] = useState(/** @type {DocCapabilities | null} */ (null));
  // The doc's artifact card: its rendered page (htmlPath) and publish state.
  const [card, setCard] = useState(/** @type {DocCard | null} */ (null));
  const [saving, setSaving] = useState(false);
  const [agentActive, setAgentActive] = useState(false);
  const [flash, setFlash] = useState({});
  const [writeError, setWriteError] = useState(/** @type {DocError | null} */ (null));
  // The words of an edit given up in a doc edited together: on show until dismissed, whatever comes of later edits.
  const [lostEdit, setLostEdit] = useState(/** @type {{ code: string, text: string } | null} */ (null));
  const [together, setTogether] = useState(/** @type {import('./coedit/TogetherContext').TogetherFields | null} */ (null));

  const clientId = useMemo(() => newId('client_'), []);
  // One run per open doc (per run of the effect below): its server copy
  // (`base`), the edits not yet answered (`queue`) and their retry, bound to
  // that doc. Only the open run reaches the screen: every await checks it
  // still is, so an answer for the doc open before never lands on the next
  // one. An ended run still sends what it queued, to its own doc.
  const run = useRef(/** @type {DocRun | null} */ (null));
  const agentTimer = useRef(/** @type {ReturnType<typeof setTimeout> | null} */ (null));
  const refuse = useRef(refuseStep);
  useEffect(() => { refuse.current = refuseStep; });

  const rebase = useCallback(() => {
    const r = run.current;
    if (r?.base && !r.session) setDoc(withQueue(r));
  }, []);

  /** Read the doc into the open run; true once it has. */
  const load = useCallback(async () => {
    const r = run.current;
    if (!r) return false;
    try {
      const res = await fetchDoc(r.projectRef, r.artifactId);
      if (r !== run.current) return false;
      // The read and the stream start together, so a newer copy from the
      // stream can land before this answer.
      if (!r.base || res.doc.rev >= r.base.rev) r.base = res.doc;
      // A read that comes after the doc was joined knows nothing of an editor's rights.
      setCapabilities(r.session ? { ...res.capabilities, ...rightsIn(r.session.snapshot()) } : res.capabilities || null);
      setCard(res.card || null);
      r.hasCard = !!res.card;
      setError(null);
      setStatus('ready');
      rebase();
      return true;
    } catch (e) {
      if (r !== run.current) return false;
      setError(e);
      setStatus('error');
      return false;
    }
  }, [rebase, fetchDoc]);

  /** The server published the page: only the card's link can have changed. */
  const reloadCard = useCallback(async (r) => {
    if (!r.hasCard) return;
    try {
      const res = await fetchDoc(r.projectRef, r.artifactId);
      if (r !== run.current || !res.card) return;
      // A new card object resets the Share dialog's state (usePublish), so
      // only a changed link or modified flag replaces it.
      setCard((cur) => (cur && cur.publishedUrl === res.card.publishedUrl && cur.modified === res.card.modified
        ? cur : res.card));
    } catch { /* the next open reads it */ }
  }, [fetchDoc]);

  // After an edit was dropped: reread the doc, and keep of what is still
  // queued only what applies to it (replayed in order, so an edit to a block
  // an earlier one inserts goes with it). An edit to a block the dropped one
  // made, or one someone has since deleted, would only be refused in turn.
  // Says whether the reread worked.
  const resync = useCallback(async (r) => {
    const read = await load();
    if (r !== run.current) return false;
    let d = r.base;
    r.queue = r.queue.filter((item) => {
      const next = applyLocal(d, item.ops, { tab: item.tab });
      if (next) d = next;
      else item.resolve?.(null);
      return !!next;
    });
    rebase();
    return read;
  }, [load, rebase]);

  const flashBlocks = useCallback((touched) => {
    const ids = Object.values(touched || {}).flat();
    if (!ids.length) return;
    const now = Date.now();
    const r = run.current;
    setFlash((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = now;
      return next;
    });
    setTimeout(() => {
      if (r !== run.current) return;
      setFlash((prev) => {
        const next = {};
        const cut = Date.now() - FLASH_MS + 50;
        for (const [id, at] of Object.entries(prev)) if (at > cut) next[id] = at;
        return next;
      });
    }, FLASH_MS);
  }, []);

  // Whether an edit whose last send got no answer already landed: true or
  // false from a fresh read, null when the doc can't be read yet either.
  const landedAlready = useCallback(async (r, item) => {
    try {
      const res = await fetchDoc(r.projectRef, r.artifactId);
      if (!r.base || res.doc.rev >= r.base.rev) r.base = res.doc;
      return holdsEdit(res.doc, item.ops, { tab: item.tab });
    } catch {
      return null;
    }
  }, [fetchDoc]);

  const pump = useCallback(async function sendNext(r) {
    // A retry waiting means the server could not be reached: an edit typed
    // meanwhile waits with the rest rather than skipping the wait (and
    // leaving a second timer that retryNow could not cancel).
    if (!r || r.sending || !r.queue.length || r.retry.timer) return;
    const shown = () => r === run.current;
    if (r.hold && !r.queue[0].unsure) { // a session takes it over
      if (shown()) setSaving(true);
      return;
    }
    r.sending = true;
    if (shown()) setSaving(true);
    const item = r.queue[0];
    const waitAndRetry = () => {
      const wait = RETRY_MS[Math.min(r.retry.n, RETRY_MS.length - 1)];
      r.retry.n += 1;
      r.retry.timer = setTimeout(() => { r.retry.timer = null; sendNext(r); }, wait);
    };
    try {
      if (item.unsure) {
        // Its last send got no answer: sent again blind, an insert that did
        // land would land twice. A fresh read says whether it is there.
        const landed = await landedAlready(r, item);
        if (landed === null) {
          waitAndRetry();
          return;
        }
        if (landed) {
          r.queue.shift();
          r.retry.n = 0;
          if (shown()) {
            setWriteError(null);
            rebase();
          }
          item.resolve?.(null);
          return;
        }
        item.unsure = false;
      }
      const res = await postDocOps(r.projectRef, r.artifactId, {
        ops: item.ops, tab: item.tab, clientId,
      });
      r.queue.shift();
      r.retry.n = 0;
      if (res.undo?.length) {
        const step = { ops: res.undo, after: res.doc };
        if (item.kind === 'undo') r.redo.push(step);
        else {
          r.undo = [...r.undo, step].slice(-UNDO_STEPS);
          if (item.kind !== 'redo') r.redo = [];
        }
      }
      if (!r.base || res.doc.rev >= r.base.rev) r.base = res.doc;
      if (shown()) {
        setWriteError(null);
        rebase();
      }
      item.resolve?.(shown() ? res : null);
    } catch (e) {
      if (notSent(e)) {
        // No answer: keep every queued edit (still shown) and send them when
        // the server answers again, after a wait or as soon as the doc's
        // stream reconnects. Dropping them here lost whatever was typed while
        // the app's server restarted. This one is checked before it goes again.
        item.unsure = true;
        if (shown()) setWriteError(Object.assign(new Error('not saved yet'), { code: 'offline' }));
        waitAndRetry();
        return;
      }
      // For what someone else has just typed there: the session merges the two.
      if (r.hold && e?.status === 409) return;
      // Refused, or failed with its outcome unknown: either way it is not
      // sent again, since the server gives an id it already holds a new one
      // and an insert that did land would land twice (every few seconds, for
      // as long as the failure lasted). Carry on with what was queued behind
      // it on the doc as the server holds it. A run no longer shown just
      // sends the rest; the server refuses any that no longer apply.
      r.queue.shift();
      item.resolve?.(null);
      if (shown()) {
        const unknown = outcomeUnknown(e);
        if (!unknown) setWriteError(e);
        const read = await resync(r);
        // The copy read now holds the edit if it landed; else it was not saved.
        if (unknown && shown()) setWriteError(read && holdsEdit(r.base, item.ops, { tab: item.tab }) ? null : e);
      }
    } finally {
      r.sending = false;
      if (r.hold && !r.queue[0]?.unsure) r.hold();
      if (shown()) setSaving(r.queue.length > 0);
      if (r.queue.length && !r.retry.timer) sendNext(r);
      else if (!r.queue.length) r.idle.splice(0).forEach((done) => done());
    }
  }, [clientId, rebase, resync, postDocOps, landedAlready]);

  // The doc's stream came back: a retry waiting goes now rather than after its wait.
  const retryNow = useCallback((r) => {
    if (!r.retry.timer) return;
    clearTimeout(r.retry.timer);
    r.retry.timer = null;
    pump(r);
  }, [pump]);

  /** The agent wrote `touched`: its blocks flash, and it counts as writing until it has been quiet for a while. */
  const agentWrote = useCallback((touched) => {
    setAgentActive(true);
    clearTimeout(agentTimer.current);
    agentTimer.current = setTimeout(() => setAgentActive(false), AGENT_ACTIVE_MS);
    flashBlocks(touched);
  }, [flashBlocks]);

  /** Hand the open doc to a session when the server lets people edit it together; true once it has. */
  const joinTogether = useCallback(async (r, hooks) => {
    const open = () => r === run.current && !r.session;
    const answer = heldSession(r.artifactId) ? null : await joinDoc(r.projectRef, r.artifactId);
    if (!open() || (answer && !answer.coedit)) return false;
    let session;
    try {
      // The edit on its way gets its answer first; what is typed from now on waits for the session.
      await new Promise((done) => {
        r.hold = () => done(null);
        if (!r.sending && !r.queue[0]?.unsure) r.hold();
      });
      if (!open()) return false;
      session = heldSession(r.artifactId);
      if (!session) {
        const read = await transport.fetchDocState(r.projectRef, r.artifactId, clientId);
        if (!open() || !read.hash) return false;
        session = heldSession(r.artifactId) || joinSession({
          projectRef: r.projectRef, artifactId: r.artifactId, read, token: answer?.token, canEdit: answer?.canEdit,
          canAskAgent: answer?.canAskAgent,
          api: transport, connection: transport.realtime(),
        });
      }
      r.session = session;
    } finally {
      r.hold = null;
      if (!r.session) pump(r);
    }
    const show = () => {
      const now = session.snapshot();
      setDoc(now.doc);
      setSaving(now.saving);
      const rights = rightsIn(now);
      setCapabilities((cur) => (Object.entries(rights).every(([k, v]) => cur?.[k] === v) ? cur : { ...cur, ...rights }));
      setWriteError((cur) => {
        if (!now.offline) return null;
        return cur?.code === 'offline' ? cur : Object.assign(new Error('not saved yet'), { code: 'offline' });
      });
      setLostEdit(allLost(r.kept, now.lost));
    };
    r.leave = session.subscribe({
      changed: ({ atOnce }) => { if (atOnce) flushSync(show); else show(); },
      agentWrote: (ids) => agentWrote({ ids }), published: () => reloadCard(r), over: hooks.over,
    });
    let made = r.base;
    for (const { ops, tab, kind, resolve } of r.queue.splice(0)) {
      session.apply(withShown(made, ops, { tab }), { tab, kind }).then(resolve);
      made = applyLocal(made, ops, { tab }) || made;
    }
    r.idle.splice(0).forEach((done) => done());
    // At once: a field that still shows the doc as it was would take what others typed since for deleted.
    flushSync(() => {
      setTogether(session.fields);
      show();
    });
    return true;
  }, [clientId, joinDoc, transport, agentWrote, reloadCard, pump]);

  useEffect(() => {
    const r = artifactId
      ? /** @type {DocRun} */ ({
        projectRef, artifactId, base: null, queue: [], sending: false, retry: { n: 0, timer: null },
        undo: [], redo: [], idle: [], session: null, hold: null, kept: null,
      })
      : null;
    run.current = r;
    setDoc(null);
    setStatus('loading');
    setAgentActive(false);
    // Whatever the doc open before still has waiting, failed or lit is its own.
    setSaving(false);
    setWriteError(null);
    setLostEdit(null);
    setFlash({});
    setTogether(null);
    if (!r) return undefined;
    let stop = () => {};
    let askTimer = null;
    let asking = false;
    let failures = 0;
    const askTogether = async () => {
      if (!joinDoc || asking || r.session || r !== run.current) return;
      asking = true;
      clearTimeout(askTimer);
      let joined = false;
      let wait = ASK_AGAIN_MS;
      try {
        joined = await joinTogether(r, { over });
        failures = 0;
      } catch (e) {
        if (passing(e)) {
          wait = JOIN_RETRY_MS[Math.min(failures, JOIN_RETRY_MS.length - 1)];
          failures += 1;
        }
      }
      asking = false;
      if (joined) stop();
      else if (r === run.current) askTimer = setTimeout(askTogether, wait);
    };
    const start = () => {
      load().then((read) => { if (read) askTogether(); });
      stop = follow();
    };
    /** The session ended while the doc is open: go on without it. */
    const over = () => {
      if (r !== run.current) return;
      // The doc as the session left it takes what is typed until it is read; any copy read is newer.
      const { doc: left, lost } = r.session.snapshot();
      if (lost?.text) r.kept = allLost(r.kept, lost);
      Object.assign(r, { session: null, base: { ...left, rev: 0 }, undo: [], redo: [] });
      setTogether(null);
      setSaving(false);
      setLostEdit(r.kept);
      if (lost && !lost.text) { // no words to keep: the next edit's answer takes it off
        setWriteError(Object.assign(new Error('not saved'), { code: lost.code }));
      }
      askTimer = setTimeout(askTogether, ASK_AGAIN_MS);
      load();
      stop = follow();
    };
    const follow = () => followDoc(projectRef, artifactId, {
      onEvent: (ev) => {
        // An event the stream delivers after this run ended is the doc open before's.
        if (r !== run.current) return;
        // A lost event may have been a doc.updated: read the doc again.
        if (ev.gap && ev.type !== 'doc.updated') { load(); return; }
        if (ev.type === 'doc.published') { reloadCard(r); return; }
        if (ev.type === 'doc.ready') {
          if (r.base && ev.rev > r.base.rev) load();
          return;
        }
        if (ev.type !== 'doc.updated' || !ev.doc) return;
        if (ev.clientId && ev.clientId === clientId) return; // our own write; its answer already landed
        if (r.base && ev.doc.rev <= r.base.rev) return;
        r.base = ev.doc;
        rebase();
        if (ev.by === 'agent') agentWrote(ev.touched);
        if (ev.gap) load();
      },
      onReconnect: () => {
        load().then((read) => { if (read) askTogether(); });
        retryNow(r);
      },
    });
    start();
    return () => {
      if (run.current === r) run.current = null;
      clearTimeout(agentTimer.current);
      clearTimeout(askTimer);
      stop();
      r.leave?.();
    };
  }, [projectRef, artifactId, clientId, load, rebase, agentWrote, followDoc, retryNow, reloadCard, joinDoc, joinTogether]);

  /** Apply ops: locally now when the op allows it, on the server always. A `set` may be a function (settleOps). */
  const apply = useCallback((asked, { tab, kind } = {}) => new Promise((resolve) => {
    const r = run.current;
    if (asked?.length && r?.session) { resolve(r.session.apply(asked, { tab })); return; }
    if (!asked?.length || !r?.base) { resolve(null); return; }
    const ops = asked.some((op) => typeof op.set === 'function') ? settleOps(withQueue(r), asked, { tab }) : asked;
    if (!ops.length) { resolve(null); return; }
    r.queue.push({ ops, tab, kind, resolve });
    rebase();
    pump(r);
  }), [pump, rebase]);

  /**
   * Undo (or redo) the person's last step: once every edit already typed has
   * its answer, so the step undone is the newest. Resolves 'done', 'none'
   * (nothing to undo), 'changed' (it has changed since; the step is dropped)
   * or 'locked' (refuseStep refused it; the step stays).
   */
  const step = useCallback(async (kind) => {
    const r = run.current;
    if (!r) return 'none';
    if (r.session) return r.session.step(kind, (ops) => refuse.current?.(ops));
    if (r.queue.length || r.sending) await new Promise((done) => r.idle.push(done));
    if (r !== run.current) return 'none';
    if (r.session) return r.session.step(kind, (ops) => refuse.current?.(ops)); // let in meanwhile
    const stack = kind === 'undo' ? r.undo : r.redo;
    const entry = stack.at(-1);
    if (!entry) return 'none';
    if (refuse.current?.(entry.ops)) return 'locked';
    stack.pop();
    if (!undoStillApplies(r.base, entry)) return 'changed';
    await apply(entry.ops, { kind });
    return 'done';
  }, [apply]);
  const undo = useCallback(() => step('undo'), [step]);
  const redo = useCallback(() => step('redo'), [step]);

  const clearWriteError = useCallback(() => {
    if (run.current) run.current.kept = null;
    run.current?.session?.clearLost();
    setWriteError(null);
    setLostEdit(null);
  }, []);
  const shownError = useMemo(() => (!lostEdit ? writeError
    : /** @type {DocError} */ (Object.assign(new Error('not saved'), {
      code: writeError ? writeError.code : lostEdit.code, status: writeError?.status, lostText: lostEdit.text,
    }))), [writeError, lostEdit]);

  return {
    doc,
    status,
    error,
    capabilities,
    card,
    saving,
    writeError: shownError,
    clearWriteError,
    agentActive,
    flash,
    apply,
    undo,
    redo,
    together,
  };
}
