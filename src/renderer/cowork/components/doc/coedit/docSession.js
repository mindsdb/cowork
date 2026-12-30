// One doc edited together with others, from this tab: its queue of edits
// (docQueue) and the way they travel, the realtime connection (liveTransport)
// or plain requests while that can't be had (httpTransport). An edit keeps its
// number from one to the other.
//
// A doc open twice in the tab (beside the chat and in the preview over it) is
// one session: a connection has one subscription a doc, for one client.
import { newId } from '../docModel';
import { lockedBlocks, ownLocked, setLockedElsewhere, subscribeLocks } from '../agentLocks';
import { createDocQueue } from './docQueue';
import { asEdits } from './editorOps';
import { createHttpTransport } from './httpTransport';
import { createLiveTransport } from './liveTransport';
import { createPresence } from './presence';

/** @typedef {import('../docModel').Doc} Doc */
/** @typedef {import('../docModel').DocOp} DocOp */
/** What an edit that was given up held: `text` is what the person typed ('' for none).
 * @typedef {{ code: string, text: string }} LostEdit */

// How long the connection may be away before plain requests take over: it is renewed every hour.
export const GRACE_MS = 3000;
// An edit or a doc.open not answered in this long: enter again, then reconnect.
export const ANSWER_MS = 10_000;
// A subscription is renewed this long before it ends.
const RENEW_BEFORE_MS = 60_000;
const RETRY_MS = [1000, 2000, 4000, 8000, 16_000, 30_000];
// A longer edit goes as a request: a frame of the connection holds no more.
const MAX_FRAME_BYTES = 512 * 1024;
// Others count as here for this long after they changed something.
export const TOGETHER_MS = 60_000;
// The server takes no more in one doc.lock.
const MAX_LOCKED = 500;

const TRY_LATER = new Set(['busy', 'failed', 'rate_limited']);
const NEW_TOKEN = new Set(['expired', 'token']);

/** What others did to the doc shown: its two states, the steps between them by tab, and what this editor's own edits on
 * their way split or join.
 * @typedef {{ before: Doc, after: Doc, steps: Record<string, import('./steps').Step[]>, own: [string, string][] }} Change */

/**
 * The fields of a page someone may be typing in. `commit` of each makes an edit
 * of what is typed and not sent yet: it is called before anyone else's change is
 * applied, which would otherwise be written over the typing.
 */
function createFields({ together, waiting, presence, composed }) {
  const fields = new Set();
  let composing = /** @type {Element | null} */ (null);
  return {
    /** @param {{ commit?: () => void, settle?: () => void, moved?: (change: Change) => void, closing?: (blockIds: string[]) => void }} field */
    add(field) {
      fields.add(field);
      return () => { fields.delete(field); };
    },
    commit: () => fields.forEach((f) => f.commit?.()),
    /** Others split or joined blocks: whoever holds the caret takes it where its words went. */
    moved: (change) => fields.forEach((f) => f.moved?.(change)),
    /** These blocks are about to close for typing: whoever has the caret in one lets go of it. */
    closing: (blockIds) => fields.forEach((f) => f.closing?.(blockIds)),
    /** Whether an input method is composing: its field may not be written then. Once the field is gone nothing says it ended. */
    composing: () => !!composing?.isConnected,
    /** @param {Element | null} field where one composes now, null once it is done */
    setComposing(field) {
      composing = field;
      if (field) return;
      fields.forEach((f) => f.settle?.());
      composed();
    },
    /** Whether someone else has changed the doc lately: typing is sent sooner then. */
    together,
    /** Whether an edit is on its way: the next one would only wait. */
    waiting,
    /** Where the others' carets are, and this page's for them. */
    presence,
  };
}

/**
 * `read`: the doc as it was read, `{ doc, hash }`. `api`: docApi's calls;
 * `connection`: the tab's realtime connection.
 */
export function createDocSession({ projectRef, artifactId, read, token = null, canEdit = true, canAskAgent, api, connection }) {
  const clientId = newId('client_');
  const listeners = new Set();
  let live = null;
  let http = null;
  let via = /** @type {'live' | 'http' | null} */ (null);
  // Whether the server said where this copy is: edits go out only then.
  let ready = false;
  let subscribed = false;
  let reading = false;
  let unreachable = false;
  let ending = false; // the server stopped editing together: what waits goes out, then it is over
  let over = false;
  let left = false; // the last page that showed it went: it ends once all is sent
  let failures = 0;
  let silent = 0; // answers in a row that never came
  let othersAt = -Infinity;
  /** @type {LostEdit | null} */
  let lost = null;
  let entering = 0;
  const idle = [];
  const timers = { grace: null, answer: null, renew: null, retry: null, rejoin: null };

  const cancel = (name) => {
    clearTimeout(timers[name]);
    timers[name] = null;
  };
  const after = (name, ms, fn) => {
    cancel(name);
    timers[name] = setTimeout(() => { timers[name] = null; fn(); }, ms);
  };
  const tell = (event, ...args) => listeners.forEach((l) => l[event]?.(...args));

  const queue = createDocQueue({
    doc: read.doc,
    state: { rev: read.doc.rev, hash: read.hash },
    onDrop({ item, code, text }) {
      // An undo that was refused says so itself (step). And a join or a deletion of what
      // someone else took away already leaves nothing to tell.
      if (item.kind || (code === 'gone' && !text)) return;
      lost = { code, text: [lost?.text, text].filter(Boolean).join('\n') };
    },
    onMismatch: () => console.warn('doc_client_mismatch', { artifactId, ...queue.state() }),
  });

  const presence = createPresence({
    doc: () => queue.base(),
    rev: () => queue.state().rev,
    send: (type, what) => subscribed && live.show(type, what),
  });
  const fields = createFields({
    together: () => Date.now() - othersAt < TOGETHER_MS || presence.people().some((p) => p.cursor),
    waiting: () => queue.busy(),
    presence,
    composed: () => closeTheirs(),
  });

  let locked = '';
  /** Tell the others which blocks this tab's agent has in hand. */
  function tellLocks() {
    const blocks = ownLocked(artifactId).slice(0, MAX_LOCKED);
    if (String(blocks) !== locked && subscribed && live.show('doc.lock', { blocks })) locked = String(blocks);
    if (finished()) shut();
  }
  const stopLocks = subscribeLocks(tellLocks);

  let theirs = /** @type {string[]} */ ([]); // the blocks others' agents have in hand, as last told
  /** Close them here. What is typed in them goes out first: once they are closed it would be refused. */
  function closeTheirs() {
    if (fields.composing()) return; // the input method's field may not be closed under it: once it is done
    const closing = theirs.filter((id) => !lockedBlocks(artifactId).has(id));
    if (closing.length) {
      fields.commit();
      fields.closing(closing);
    }
    setLockedElsewhere(artifactId, theirs);
  }
  function hearPeople(people) {
    presence.hear(people);
    theirs = people.flatMap((p) => p.locked);
    closeTheirs();
  }
  /** Off the connection, nobody is heard of. */
  function alone() {
    subscribed = false;
    locked = '';
    presence.left();
    theirs = [];
    setLockedElsewhere(artifactId, []);
  }

  const look = () => ({
    doc: queue.view(), saving: queue.busy(), canEdit, lost, offline: unreachable && queue.busy(),
    canAskAgent: canAskAgent && canEdit,
  });

  let snapshot = look();
  /**
   * Something changed: a new snapshot for the pages, and whoever waits for quiet goes
   * on. `atOnce`: it came from others, and has to be on the page before the next key
   * is pressed, which would go into text, or a block, that isn't there any more.
   */
  function changed({ atOnce = false } = {}) {
    snapshot = look();
    tell('changed', { atOnce });
    presence.settled();
    if (queue.busy()) return;
    idle.splice(0).forEach((done) => done());
    if (ending) finish();
    else if (finished()) shut();
  }

  // ── Sending ──

  function send(edit) {
    const long = via === 'live' && new TextEncoder().encode(JSON.stringify(edit)).length > MAX_FRAME_BYTES;
    if (long || via === 'http' || ending) requests().send(edit);
    else if (live.send(edit)) after('answer', ANSWER_MS, unanswered);
  }

  function pump() {
    if (!ready || reading || over || timers.retry) return;
    const edit = queue.next();
    if (edit) send(edit);
  }

  function sendAgain() {
    const edit = queue.out();
    if (edit) send(edit);
    else pump();
  }

  /** Plain requests, made when first needed. They follow the doc only when it is opened over them. */
  function requests() {
    http ??= createHttpTransport({
      projectRef, artifactId, clientId, api, state: queue.state,
      on: {
        ...hears,
        answered,
        unreachable: () => { unreachable = true; changed(); },
        off: () => { if (ending) readAgain(); else stopTogether(); },
      },
    });
    return http;
  }

  // ── Hearing ──

  function apply(batches) {
    if (reading || over || !batches.length) return;
    // This editor's own edits don't touch what is being typed.
    if (batches.some((b) => b.edits.some((e) => !e.own))) fields.commit();
    const before = queue.view();
    const own = queue.joins();
    const steps = {};
    for (const batch of batches) {
      const done = queue.batch(batch);
      if (done === 'reread') {
        changed();
        readAgain();
        return;
      }
      if (done === 'applied') {
        noteOthers(batch.edits, steps);
        presence.step();
      }
    }
    if (!queue.out()) cancel('answer');
    if (Object.keys(steps).length) fields.moved({ before, after: queue.view(), steps, own });
    changed({ atOnce: true });
  }

  /** Take note of others' `edits`, adding what they did to `steps`. */
  function noteOthers(edits, steps) {
    const others = edits.filter((e) => !e.own);
    if (others.length) othersAt = Date.now();
    for (const e of others) for (const [id, made] of Object.entries(e.tabs)) (steps[id] ??= []).push(...made.steps);
    const wrote = edits.filter((e) => e.by === 'agent').flatMap((e) => Object.values(e.tabs).flatMap((t) => t.touched));
    if (wrote.length) tell('agentWrote', wrote);
  }

  /** The server's answer on either way: what is new, and which of this editor's edits it holds. */
  function answered(answer) {
    if (reading || over) return;
    failures = 0;
    unreachable = false;
    if (via === 'http') ready = true;
    if (answer.canEdit !== undefined) canEdit = answer.canEdit;
    if (!answer.reload) apply(answer.batches || []);
    if (reading) return;
    const held = answer.reload ? 'reread' : queue.heldUpTo(answer.lastSeq);
    if (held === 'reread') readAgain();
    else if (held === 'again') sendAgain();
    else pump();
    changed();
  }

  const hears = {
    opened(answer) {
      if (reading || over || via !== 'live') return;
      cancel('answer');
      silent = 0;
      subscribed = true;
      ready = true;
      after('renew', Math.max(1000, (answer.expiresIn ?? 300) * 1000 - RENEW_BEFORE_MS), join);
      answered(answer);
      presence.entered();
      locked = ''; // it may be another subscription, which knows of none
      tellLocks();
    },
    people: hearPeople,
    batches(batches) {
      failures = 0;
      apply(batches);
      pump();
    },
    refused(seq, code) {
      if (reading || over) return;
      const next = queue.refused(seq, code);
      if (next === 'ignore') return;
      cancel('answer');
      if (code === 'forbidden') canEdit = false;
      if (next === 'reread') readAgain();
      else if (next === 'again') retry(sendAgain);
      else pump();
      changed();
    },
    reload: () => { readAgain(); },
    published: () => tell('published'),
    closed(reason) {
      alone();
      if (ending) return; // the rest goes by requests, whatever becomes of the connection
      ready = false;
      cancel('answer');
      cancel('renew');
      if (reason === 'off') stopTogether();
      else if (reason === 'gone') readAgain();
      else if (NEW_TOKEN.has(reason) && failures === 0) {
        failures += 1; // a second time in a row waits
        join();
      } else if (NEW_TOKEN.has(reason) || TRY_LATER.has(reason)) retry(join, 'rejoin');
      else enter('http');
    },
  };

  /** `fn` after a pause that grows with every failure in a row. No edit goes out before a 'retry'. */
  function retry(fn, timer = 'retry') {
    after(timer, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)], fn);
    failures += 1;
  }

  /** The connection is open and yet nothing answers: enter again, then start it over. */
  function unanswered() {
    silent += 1;
    if (silent < 2) join();
    else {
      silent = 0;
      connection.reconnect();
    }
  }

  // ── Entering ──

  /** Open the doc the way the connection allows now. */
  function reach() {
    const status = connection.status();
    if (status === 'open') enter('live');
    else if (status === 'disabled' || status === 'stopped') enter('http');
    else if (via !== 'http') after('grace', GRACE_MS, () => enter('http'));
  }

  function enter(next) {
    cancel('grace');
    if (over || ending) return;
    if (via !== next) {
      via = next;
      ready = false;
      alone();
      cancel('answer');
      cancel('renew');
      http?.close();
      http = null;
    }
    if (next === 'http') requests().open();
    else join();
  }

  /** Open the doc over the connection, or renew the right to it, with a new token. */
  async function join() {
    if (over || ending || via !== 'live') return;
    const turn = ++entering;
    let given = token;
    token = null;
    if (!given) {
      let answer;
      try {
        answer = await api.joinDoc(projectRef, artifactId);
      } catch (e) {
        if (turn !== entering || over) return;
        // Not found: the doc went, or the server is one that knows nothing of this.
        if (e?.status === 404) stopTogether();
        else if (subscribed) after('renew', RETRY_MS[2], join); // there is time yet
        else {
          unreachable = true;
          retry(join, 'rejoin');
          changed();
        }
        return;
      }
      if (turn !== entering || over || via !== 'live') return;
      if (!answer?.coedit) {
        stopTogether();
        return;
      }
      given = answer.token;
      canAskAgent = answer.canAskAgent;
    }
    if (live.open(queue.state(), given)) after('answer', ANSWER_MS, unanswered);
  }

  /** Read the doc and go on from it: the batches don't say how it got where it is. */
  async function readAgain() {
    if (reading || over) return;
    reading = true;
    ready = false;
    cancel('answer');
    cancel('retry');
    let now;
    try {
      now = await api.fetchDocState(projectRef, artifactId, clientId);
    } catch (e) {
      reading = false;
      if (over) return;
      if (e?.status === 404 || e?.status === 403) {
        finish(e.status === 403 ? 'forbidden' : 'no_doc');
        return;
      }
      unreachable = true;
      retry(readAgain);
      changed();
      return;
    }
    reading = false;
    unreachable = false;
    if (over) return;
    if (!now.hash) { // an older server, after a rollback: it can't take what waits
      queue.reread(now.doc, { rev: now.doc.rev, hash: '' }, { evictedRev: Infinity });
      finish('unknown');
      return;
    }
    fields.commit();
    const before = queue.base().rev;
    queue.reread(now.doc, { rev: now.doc.rev, hash: now.hash }, now);
    const wrote = now.doc.tabs.flatMap((t) => t.blocks).filter((b) => b.by === 'agent' && b.v > before).map((b) => b.id);
    if (wrote.length) tell('agentWrote', wrote);
    changed({ atOnce: true });
    if (over) return;
    if (ending) {
      ready = true;
      sendAgain();
    } else if (via === 'http') requests().open();
    else if (subscribed && !token) {
      if (live.open(queue.state())) after('answer', ANSWER_MS, unanswered);
    } else join();
  }

  // ── Leaving ──

  /** The server doesn't edit together any more: it takes what waits from the newest doc only, one edit at a time. */
  function stopTogether() {
    if (over || ending) return;
    ending = true;
    ready = true;
    for (const name of Object.keys(timers)) cancel(name);
    if (reading) return; // it goes on from there
    if (queue.busy()) readAgain();
    else finish();
  }

  /** No page shows the doc and nothing is left to do for it. An agent at work still keeps its blocks closed for the others. */
  const finished = () => left && !queue.busy() && !ownLocked(artifactId).length;

  function shut() {
    if (over) return;
    over = true;
    for (const name of Object.keys(timers)) cancel(name);
    stopStatus();
    stopLocks();
    alone();
    live.close();
    http?.close();
    sessions.delete(artifactId);
  }
  /** Over while pages still show the doc: they go on by themselves. What waits is given back, `code` says why. */
  function finish(code = 'unknown') {
    if (over) return;
    shut();
    queue.giveUpAll(code);
    snapshot = look();
    tell('changed', {});
    idle.splice(0).forEach((done) => done());
    tell('over');
  }

  live = createLiveTransport({ artifactId, clientId, connection, on: hears });
  const stopStatus = connection.onStatus((status) => {
    if (ending) return;
    if (status === 'open') enter('live');
    else {
      alone();
      if (via === 'live') ready = false;
      cancel('answer');
      cancel('renew');
      reach();
    }
  });

  const session = {
    fields,
    snapshot: () => snapshot,
    /**
     * Show the doc on a page: `{ changed({ atOnce }), agentWrote(blockIds), published, over }`.
     * What its last page left unsent still goes out after it is gone.
     */
    subscribe(listener) {
      listeners.add(listener);
      left = false;
      return () => {
        listeners.delete(listener);
        left = !listeners.size;
        if (finished()) shut();
      };
    },
    /** Resolves the server's `{ doc, undo }`, or null when the edit was nothing or was given up. */
    apply: (ops, { tab, kind, step } = {}) => new Promise((resolve) => {
      const edits = step ? ops : asEdits(queue.view(), ops, { tab });
      if (over || !edits.length) {
        resolve(null);
        return;
      }
      queue.push(edits, {
        tab, kind, step,
        resolve: (saved) => {
          if (saved && lost && !lost.text) lost = null; // no words to keep, and the person has gone on
          resolve(saved);
        },
      });
      changed();
      pump();
    }),
    /** Undo or redo the person's last step: 'done', 'none', 'changed' or 'locked', as useDoc's. */
    async step(kind, refuse) {
      // Again after each wait: another step may have gone first.
      while (queue.busy() && !over) await new Promise((done) => { idle.push(done); });
      if (over) return 'none';
      const { step, changed: late } = queue.step(kind);
      if (!step) return late ? 'changed' : 'none';
      if (refuse?.(step.ops)) return 'locked';
      return (await session.apply(step.ops, { kind, step: step.id })) ? 'done' : 'changed';
    },
    clearLost() {
      lost = null;
      changed();
    },
  };
  reach();
  return session;
}

/** @type {Map<string, ReturnType<typeof createDocSession>>} */
const sessions = new Map();

/** The tab's session of a doc: the one another page has open, or one made of `options`. */
export function joinSession(options) {
  const held = sessions.get(options.artifactId);
  if (held) return held;
  const session = createDocSession(options);
  sessions.set(options.artifactId, session);
  return session;
}

/** Whether the doc is edited together in this tab already. */
export const heldSession = (artifactId) => sessions.get(artifactId) || null;
