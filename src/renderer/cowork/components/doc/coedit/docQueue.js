// The person's edits on their way to the server, and the doc they see meanwhile.
//
// `base` is the server's doc as of `rev` and `hash`. One edit is out (`sent`)
// and the rest wait; the doc shown is `base` with them all applied. Each batch
// from the server moves `base` on and carries the waiting edits over what others
// did (lateOps). An edit that can't go ahead is taken out from under the later
// ones, and the person is told what of their text it held.
//
// Nothing here talks to a server or a clock: `next()` gives what to send, and
// the caller feeds back what it hears.
import { holdsEdit, undoStillApplies } from '../docModel';
import { applyLogged, diffDocs } from './applyBatch';
import { applyOps, carry, runOps, takeOut } from './lateOps';
import { isStepOp } from './steps';
import { Refused } from './textEdit';

/** @typedef {import('../docModel').Doc} Doc */
/** @typedef {import('../docModel').DocOp} DocOp */
/** Which state of the server's file a doc is.
 * @typedef {{ rev: number, hash: string }} DocState */
/** What goes to the server; one sent again keeps its number.
 * @typedef {{ seq: number, baseRev: number, baseHash: string, tab?: string, ops: DocOp[] }} NumberedEdit */
/**
 * @typedef {{
 *   ops: DocOp[], tab?: string, kind?: 'undo' | 'redo', step?: number,
 *   resolve?: (res: { doc: Doc, undo?: DocOp[] } | null) => void,
 * }} QueuedEdit
 * @typedef {{ ops: DocOp[], after: Doc, id: number }} UndoStep
 */
/** What a refused edit's caller does: go on with the next one, send it again after a pause, or read the doc again.
 * @typedef {'next' | 'again' | 'reread' | 'ignore'} AfterRefusal */

const UNDO_STEPS = 100;
// The server couldn't take the edit now; the edit itself is fine.
const TRY_AGAIN = new Set(['busy', 'access_unavailable', 'rate_limited', 'failed']);
// How often in a row one edit may be answered "read the doc again" while the doc stays the same.
const MOST_RELOADS = 3;

// The properties of a block that hold what a person writes.
const TYPED_IN = ['text', 'title', 'code', 'caption', 'alt', 'unit', 'x_label', 'y_label'];

/** The words `ops` would have added, for the person to copy when an edit is refused. */
export function typedText(ops) {
  return ops.flatMap((op) => {
    switch (op.op) {
      case 'text': return [op.edit.filter((part) => typeof part === 'string').join('')];
      case 'insert':
      case 'replace': return op.markdown ? [op.markdown] : (op.blocks || []).map((b) => b.text || b.code || '');
      case 'update_cell': return [String(op.value ?? '')];
      case 'update': return [...TYPED_IN.map((name) => op.set[name]), ...(op.set.items || []).flatMap((i) => [i.label, i.value])];
      case 'update_column': return [op.name];
      case 'rename_tab':
      case 'rename_doc': return [op.title];
      default: return [];
    }
  }).filter((text) => typeof text === 'string' && text.trim()).join('\n');
}

const overAll = (steps) => Object.keys(steps).length > 0;
const stepsIn = (edit) => Object.fromEntries(Object.entries(edit.tabs).map(([id, made]) => [id, made.steps]));

/**
 * `onDrop({ item, code, text })`: an edit was given up; `text` is what the person
 * typed in it ('' for none). `onMismatch()`: the server made of an edit something
 * else than the copy here did, or a batch didn't fit it, which the shared rules never
 * let happen; the server's doc holds.
 */
export function createDocQueue({ doc, state, onDrop, onMismatch }) {
  /** @type {Doc} */
  let base = doc;
  /** @type {DocState} */
  let at = state;
  // `item` as its server has yet to answer it: `wire` is what was sent, `ops` the
  // same carried over what came since. `refused`: it can't go ahead by what others
  // did, its answer is still to come, and nothing of it is shown. `retold`: `wire`
  // was made again from a doc read again, so what is saved may be the older one.
  let sent = /** @type {null | { item: QueuedEdit, ops: DocOp[], wire: NumberedEdit, refused: boolean,
    reloads: { hash: string, n: number }, retold: boolean, rebuilt: boolean, unsure: boolean }} */ (null);
  /** @type {QueuedEdit[]} */
  let waiting = [];
  // Newest last. Each step is made on the doc as the steps after it leave it.
  /** @type {{ undo: UndoStep[], redo: UndoStep[] }} */
  let steps = { undo: [], redo: [] };
  let seq = 0;
  let stepId = 0;
  let shown = doc;

  const drop = (item, code) => {
    if (item.step) letGo(item.kind, item.step);
    item.resolve?.(null);
    onDrop?.({ item, code, text: item.kind ? '' : typedText(item.ops) });
  };
  /** The doc with the edit that is out applied; null when it can't be: others made its callout a paragraph, say. */
  function trySent() {
    try {
      return runOps(base, sent.ops, sent.item.tab).after;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return null;
    }
  }
  /** What the first waiting edit was made on. */
  const withSent = () => (sent && !sent.refused && trySent()) || base;

  /** `base` with the edits on their way. A waiting one that has nothing left to do, or no place, is let go. */
  function show() {
    // One the server has yet to refuse (a cell of a table that went) shows nothing.
    let now = (sent && !sent.refused && applyOps(base, sent.ops, { tab: sent.item.tab })) || base;
    const kept = [];
    let rest = waiting;
    while (rest.length) {
      const [item, ...others] = rest;
      rest = others;
      const next = applyOps(now, item.ops, { tab: item.tab });
      if (!item.ops.length) item.resolve?.(null);
      else if (next) {
        kept.push(item);
        now = next;
      } else {
        drop(item, 'gone');
        rest = takeOut(now, item, others, drop);
      }
    }
    waiting = kept;
    shown = now;
  }

  /** An undo or redo step that won't be taken: the older ones no longer count on it. */
  function letGo(kind, id) {
    const top = steps[kind].at(-1);
    if (top?.id !== id) return;
    const older = steps[kind].slice(0, -1).reverse();
    steps = { ...steps, [kind]: takeOut(base, top, older, () => {}).reverse() };
  }

  /** `list`, undo or redo steps made on `made`, over `theirs`. One that can't be taken back any more is let go without a word. */
  const stepsOver = (made, list, theirs) => (overAll(theirs) ? carry(made, [...list].reverse(), theirs, () => {}).reverse() : list);

  /** Carry the undo and redo steps over what others did to `base`. */
  function carrySteps(theirs) {
    steps = { undo: stepsOver(base, steps.undo, theirs), redo: stepsOver(base, steps.redo, theirs) };
  }

  /**
   * The edit that is out is in the doc. If it was an undo or a redo, that step is
   * taken, and those before it were made on the doc without it: `made`, which `news`
   * leads on from. All the others go over `whole`, everything that is new since `base`.
   */
  function settleSteps(made, news, whole) {
    const { kind, step } = sent.item;
    const settled = (name) => {
      const list = steps[name];
      if (name === kind && list.at(-1)?.id === step) return stepsOver(made, list.slice(0, -1), news);
      return stepsOver(base, list, whole);
    };
    steps = { undo: settled('undo'), redo: settled('redo') };
  }

  /** Someone else's change, `theirs` by tab, is about to be applied to `base`. */
  function makeRoom(theirs) {
    carrySteps(theirs);
    if (!overAll(theirs)) return;
    if (!sent || sent.refused) {
      waiting = carry(base, waiting, theirs, drop);
      return;
    }
    // The edit that is out goes first, so the rest are carried with it: what
    // refuses it takes it out from under them too.
    const out = { ops: sent.ops, tab: sent.item.tab, out: sent };
    const all = carry(base, [out, ...waiting], theirs, (item, code) => {
      if (item !== out) {
        drop(item, code);
        return;
      }
      drop({ ...sent.item, ops: sent.ops }, code);
      sent = { ...sent, refused: true, ops: [] };
    });
    if (!sent.refused) sent = { ...sent, ops: all.shift().ops };
    waiting = all;
  }

  /** The edit that is out is in the doc: `edit` is the log's record of it. */
  function confirm(edit) {
    const { item, ops } = sent;
    const expected = runOps(base, ops, item.tab).after;
    const next = applyLogged(base, edit);
    // What the server alone could work out (it read the Markdown, say) is new to the
    // edits waiting behind it. Of text there is nothing the server does otherwise.
    const news = diffDocs(expected, next);
    if (overAll(news)) {
      if (!sent.retold && ops.every(isStepOp)) onMismatch?.();
      waiting = carry(expected, waiting, news, drop);
    }
    const known = Array.isArray(edit.undo);
    // With its undo on top of them the other steps stay as they were made.
    settleSteps(expected, news, known ? {} : stepsIn(edit));
    base = next;
    if (known && edit.undo.length) {
      stepId += 1;
      const step = { ops: edit.undo, after: base, id: stepId };
      if (item.kind === 'undo') steps.redo = [...steps.redo, step];
      else {
        steps.undo = [...steps.undo, step].slice(-UNDO_STEPS);
        if (item.kind !== 'redo') steps.redo = [];
      }
    }
    sent = null;
    item.resolve?.({ doc: base, undo: edit.undo });
  }

  /** One edit of a batch: this editor's own, or someone else's. */
  function take(edit) {
    if (edit.own && sent && !sent.refused && edit.seq === sent.wire.seq) {
      confirm(edit);
      return;
    }
    // Refused here and applied there after all (an old copy of it got through): it
    // comes as anyone's edit does.
    if (edit.own && sent?.wire.seq === edit.seq) sent = null;
    // First, so that one that doesn't fit is refused before anything is carried over it.
    const next = applyLogged(base, edit);
    makeRoom(stepsIn(edit));
    base = next;
  }

  /**
   * A batch of the server's log: 'applied', 'old' (already here), or 'reread'
   * when it doesn't follow from this copy and the doc has to be read again.
   */
  function batch(given) {
    if (given.rev <= at.rev) return 'old';
    if (given.prevHash !== at.hash || given.edits.some((e) => e.reload)) return 'reread';
    try {
      given.edits.forEach(take);
    } catch (e) {
      // It names what this copy doesn't have: only the doc read again puts that right.
      if (!(e instanceof Refused)) throw e;
      onMismatch?.();
      return 'reread';
    }
    base = { ...base, rev: given.rev, ...(given.at ? { updated_at: given.at } : {}) };
    at = { rev: given.rev, hash: given.hash };
    show();
    return 'applied';
  }

  /** Lines pasted in place of a line someone has typed in since: they go in after it instead. */
  function pasteAfter(code, { ops, tab, resolve }) {
    const [op, ...more] = ops;
    if (code !== 'changed' || op?.op !== 'replace' || !op.markdown || more.length) return null;
    return { tab, resolve, ops: [{ op: 'insert', position: { after: op.target }, markdown: op.markdown }] };
  }

  /** Whether someone else did the same first (ticked the same box): there is nothing to tell then. */
  const doneAlready = ({ kind, ops, tab }, now = base) => !kind && !ops.some(isStepOp) && holdsEdit(now, ops, { tab });

  /** Give up the edit that is out, and with it those made on it. */
  function giveUp(code) {
    const gone = { ...sent.item, ops: sent.ops };
    sent = null;
    const instead = pasteAfter(code, gone);
    if (doneAlready(gone)) gone.resolve?.(null);
    else if (!instead) drop(gone, code);
    const rest = takeOut(base, gone, waiting, drop);
    waiting = instead ? [instead, ...rest] : rest;
    show();
  }

  /** Give up every edit on its way. */
  function giveUpAll(code) {
    const all = [...(sent && !sent.refused ? [{ ...sent.item, ops: sent.ops }] : []), ...waiting];
    sent = null;
    waiting = [];
    show();
    all.forEach((item) => drop(item, code));
  }

  /**
   * The server refused edit `number`.
   * @returns {AfterRefusal}
   */
  function refused(number, code) {
    if (!sent || sent.wire.seq !== number) return 'ignore';
    if (sent.refused) {
      sent = null;
      return 'next';
    }
    if (TRY_AGAIN.has(code)) return 'again';
    if (code === 'reload') {
      const { hash, n } = sent.reloads;
      const again = hash === at.hash ? n + 1 : 1;
      if (again < MOST_RELOADS) {
        sent.reloads = { hash: at.hash, n: again };
        return 'reread';
      }
    }
    if (code === 'bad_op' && !sent.rebuilt && !doneAlready({ ...sent.item, ops: sent.ops })) {
      sent.rebuilt = true;
      return 'reread';
    }
    if (code === 'unknown' && !sent.unsure) {
      sent.unsure = true;
      return 'reread';
    }
    if (code === 'forbidden') {
      giveUpAll(code);
      return 'next';
    }
    giveUp(code);
    return 'next';
  }

  /** Whether the doc read again already reads as the edit that is out would leave it. */
  function shows(now) {
    const { ops, item } = sent;
    const made = trySent();
    if (!made) return false;
    const text = ops.filter(isStepOp);
    const ids = new Set(text.flatMap((op) => [op.id, op.block?.id, op.from, op.to]));
    const read = (d) => JSON.stringify(d.tabs.flatMap((t) => t.blocks).filter((b) => ids.has(b.id))
      .map((b) => [b.id, b.text, b.title, b.code]));
    const rest = ops.filter((op) => !isStepOp(op));
    return (!text.length || read(made) === read(now))
      && (!rest.length || holdsEdit(now, rest, { tab: item.tab }));
  }

  /**
   * The doc as read again: the waiting edits are carried over whatever is
   * different in it. `lastSeq` is the newest of this editor's edits the doc holds,
   * null when the server knows of none; `evictedRev`, the newest edit of an author
   * it has forgotten.
   */
  function reread(now, next, { lastSeq = null, evictedRev = 0 } = {}) {
    const news = diffDocs(base, now);
    if (sent) {
      const { item, wire } = sent;
      const landed = (lastSeq ?? 0) >= wire.seq;
      const forgotten = lastSeq === null && (wire.baseRev < evictedRev || sent.unsure);
      if (landed || (!sent.refused && forgotten && shows(now))) {
        const made = withSent();
        const rest = diffDocs(made, now);
        waiting = carry(made, waiting, rest, drop);
        settleSteps(made, rest, news);
        sent = null;
        item.resolve?.({ doc: now });
      } else {
        if (sent.refused) sent = null;
        else if (forgotten) giveUp('unknown');
        makeRoom(news);
        if (sent?.refused || (sent && (!sent.ops.length || (sent.rebuilt && doneAlready({ ...item, ops: sent.ops }, now))))) {
          if (!sent.refused) sent.item.resolve?.(null);
          sent = null;
        }
      }
    } else makeRoom(news);
    base = now;
    at = next;
    // It isn't in the doc: it goes again, made on the doc as it is now.
    if (sent) sent = { ...sent, retold: true, wire: { ...sent.wire, baseRev: at.rev, baseHash: at.hash, ops: sent.ops } };
    show();
  }

  /**
   * The server has sent every batch up to now and says which of this editor's
   * edits it holds. What to do about the one that is out: 'again' to send it once
   * more, 'reread' when the doc has it and its batch never came, else ''.
   */
  function heldUpTo(lastSeq) {
    if (!sent) return '';
    if ((lastSeq ?? 0) >= sent.wire.seq) return 'reread';
    if (!sent.refused) return 'again';
    sent = null; // it was refused, and the answer was lost
    return '';
  }

  return {
    /** The doc the person sees. */
    view: () => shown,
    batch,
    refused,
    reread,
    heldUpTo,
    giveUpAll,
    base: () => base,
    state: () => at,
    /** The edit out now, to be sent again. */
    out: () => sent?.wire ?? null,
    busy: () => !!sent || waiting.length > 0,
    /** The pairs of blocks the edits on their way split or join: `[id, id]` each. */
    joins: () => [...(sent?.ops ?? []), ...waiting.flatMap((item) => item.ops)]
      .flatMap((op) => (op.op === 'split' ? [[op.id, op.block.id]] : op.op === 'merge' ? [[op.from, op.to]] : [])),

    /** Take an edit; false when it doesn't apply to the doc shown (it is dropped). */
    push(ops, { tab, kind, step, resolve } = {}) {
      const item = { ops, tab, kind, step, resolve };
      const next = applyOps(shown, ops, { tab });
      if (!next) {
        drop(item, 'gone');
        return false;
      }
      waiting = [...waiting, item];
      shown = next;
      return true;
    },

    /** The next edit to send, once the last one is answered. */
    next() {
      if (sent || !waiting.length) return null;
      const [item, ...rest] = waiting;
      waiting = rest;
      seq += 1;
      const wire = { seq, baseRev: at.rev, baseHash: at.hash, ...(item.tab ? { tab: item.tab } : {}), ops: item.ops };
      sent = { item, ops: item.ops, wire, refused: false, reloads: { hash: '', n: 0 }, retold: false, rebuilt: false, unsure: false };
      return wire;
    },

    /**
     * The step Cmd+Z (or its redo) would take, when nothing is on its way:
     * `{ step }`, or `{ step: null, changed }` when there is none or what it
     * would put back has changed since (it is let go).
     */
    step(kind) {
      for (;;) {
        const step = steps[kind].at(-1);
        if (!step) return { step: null, changed: false };
        // Others took away what it would have undone: on to the one before.
        if (step.ops.length && undoStillApplies(base, step) && applyOps(base, step.ops)) return { step, changed: false };
        letGo(kind, step.id);
        if (step.ops.length) return { step: null, changed: true };
      }
    },
  };
}
