// The editor's operations as they apply to its own copy, and how waiting ones
// are carried over what others did meanwhile: the server does the same to an
// edit that arrives late (cowork-server docs/rebase.py). What isn't text the
// server decides alone; here it only has to keep naming the right blocks.
import { applyLocal } from '../docModel';
import { Refused } from './textEdit';
import { fromOp, invertSteps, isStepOp, runSteps, shift, toOp } from './steps';

/** @typedef {import('../docModel').Doc} Doc */
/** @typedef {import('../docModel').DocOp} DocOp */
/** Steps by tab id.
 * @typedef {Record<string, import('./steps').Step[]>} TabSteps */

/** An op of these names no tab's blocks. */
const OF_THE_DOC = new Set(['add_tab', 'rename_tab', 'move_tab', 'delete_tab', 'rename_doc', 'set_theme']);

function tabOf(doc, op, tabId) {
  const id = op.tab || tabId;
  const tab = id ? doc.tabs.find((t) => t.id === id) : doc.tabs[0];
  if (!tab) throw new Refused('gone');
  return tab;
}

const withTab = (doc, tab) => ({ ...doc, tabs: doc.tabs.map((t) => (t.id === tab.id ? tab : t)) });

/** `doc` with a person's `ops` applied (applyLocal, and text, split and merge); null when they don't apply. */
export function applyOps(doc, ops, { tab: tabId } = {}) {
  let out = doc;
  for (const op of ops) {
    if (!isStepOp(op)) {
      out = applyLocal(out, [op], { tab: tabId });
      if (!out) return null;
      continue;
    }
    try {
      const tab = tabOf(out, op, tabId);
      const next = runSteps(tab, [fromOp(op)]);
      const was = new Set(tab.blocks);
      out = withTab(out, { ...next, blocks: next.blocks.map((b) => (was.has(b) ? b : { ...b, by: 'user' })) });
    } catch (e) {
      if (e instanceof Refused) return null;
      throw e;
    }
  }
  return out;
}

const blockBefore = (blocks, id) => blocks[blocks.findIndex((b) => b.id === id) - 1]?.id ?? null;

/** The steps one op takes on `tab`: those of its text, and the blocks it adds and deletes. */
function stepsOf(tab, op) {
  if (isStepOp(op)) return [fromOp(op)];
  if (op.op === 'delete') {
    let { blocks } = tab;
    return op.target.map((id) => {
      if (!blocks.some((b) => b.id === id)) throw new Refused('gone');
      const step = { rm: id, after: blockBefore(blocks, id) };
      blocks = blocks.filter((b) => b.id !== id);
      return step;
    });
  }
  if (op.op === 'insert' && op.blocks) {
    const { position } = op;
    let after = position === 'end' ? tab.blocks.at(-1)?.id ?? null
      : position === 'start' ? null
        : position.after ?? blockBefore(tab.blocks, position.before);
    const have = new Set(tab.blocks.map((b) => b.id));
    return op.blocks.filter((b) => !have.has(b.id)).map((block) => {
      const step = { add: block.id, block, after };
      after = block.id;
      return step;
    });
  }
  return [];
}

/** `tab` once `op`, whose steps are `made`, is applied: its text, its blocks and their order, and what kind of block each is. */
function advance(tab, op, made) {
  if (op.op === 'update') {
    return { ...tab, blocks: tab.blocks.map((b) => {
      if (b.id !== op.id) return b;
      const next = { ...b, ...op.set };
      if (b.type === 'callout' && next.type !== 'callout') delete next.title;
      return next;
    }) };
  }
  if (op.op !== 'move') return runSteps(tab, made);
  const rest = tab.blocks.filter((b) => !op.ids.includes(b.id));
  const { position } = op;
  const beside = rest.findIndex((b) => b.id === (position?.after ?? position?.before));
  const at = position === 'end' ? rest.length : position?.after ? beside + 1 : Math.max(0, beside);
  return { ...tab, blocks: [...rest.slice(0, at), ...tab.blocks.filter((b) => op.ids.includes(b.id)), ...rest.slice(at)] };
}

/**
 * What `ops` do to the text and the blocks of `doc`: the steps by tab, and the
 * doc after them. Of what isn't text it only has what an `update` sets: which
 * fields a block has text in depends on its type.
 * @returns {{ steps: TabSteps, after: Doc }}
 */
export function runOps(doc, ops, tabId) {
  const steps = {};
  let after = doc;
  for (const op of ops) {
    if (OF_THE_DOC.has(op.op)) continue;
    const tab = tabOf(after, op, tabId);
    const made = stepsOf(tab, op);
    if (made.length) (steps[tab.id] ??= []).push(...made);
    after = withTab(after, advance(tab, op, made));
  }
  return { steps, after };
}

/**
 * The steps that take `ops` back, by tab, on `doc` as it is after them. An op whose
 * text or block is gone does nothing there, so there is nothing of it to take back.
 */
function takeBack(doc, ops, tabId) {
  const back = {};
  let after = doc;
  for (const op of ops) {
    let made;
    try {
      made = runOps(after, [op], tabId);
    } catch (e) {
      if (!(e instanceof Refused) || e.code !== 'gone') throw e;
      continue;
    }
    for (const [id, steps] of Object.entries(made.steps)) {
      back[id] = [...invertSteps(after.tabs.find((t) => t.id === id), steps), ...(back[id] || [])];
    }
    ({ after } = made);
  }
  return { after, back };
}

const left = (steps, id) => steps.some((s) => s.rm === id || s.merge === id);

function placeAfter(id, theirs) {
  const [[{ after }]] = shift([{ add: '', block: {}, after: id }], theirs, false);
  return after === null ? 'start' : { after };
}

function positionOver(position, theirs) {
  if (position?.after) return placeAfter(position.after, theirs);
  return position?.before && left(theirs, position.before) ? placeAfter(position.before, theirs) : position;
}

/** The blocks an op changes as a whole or names beside what it changes. */
const namedBy = (op) => [op.op === 'replace' ? op.target : op.table ?? op.id ?? op.ids ?? []].flat();

/**
 * `ops`, made on `doc`, once `theirs` is applied to it, and `theirs` once `ops`
 * are. Refused when they can't go ahead: whole, as the server refuses them.
 * @returns {{ ops: DocOp[], theirs: TabSteps, after: Doc }} `after`: `doc` with the ops as they were
 */
function carryOps(doc, ops, theirs, tabId) {
  const out = [];
  let after = doc;
  let others = theirs;
  for (const op of ops) {
    if (OF_THE_DOC.has(op.op)) {
      out.push(op);
      continue;
    }
    const tab = tabOf(after, op, tabId);
    const made = stepsOf(tab, op);
    const met = others[tab.id] || [];
    if (!met.length) out.push(op);
    else if (isStepOp(op) || op.op === 'delete') {
      const [late, rest] = shift(made, met, false);
      others = { ...others, [tab.id]: rest };
      if (isStepOp(op)) out.push(...late.map((s) => ({ ...toOp(s), tab: tab.id })));
      else if (late.length) out.push({ ...op, target: late.map((s) => s.rm) });
    } else if (op.op === 'insert') out.push({ ...op, position: positionOver(op.position, met) });
    else {
      if (namedBy(op).some((id) => left(met, id))) throw new Refused('gone');
      if (op.op !== 'move') out.push(op);
      else {
        const position = positionOver(op.position, met);
        // The block it went beside is gone, and what stands there is what moves.
        if (!op.ids.includes(position?.after)) out.push({ ...op, position });
      }
    }
    after = withTab(after, advance(tab, op, made));
  }
  return { ops: out, theirs: others, after };
}

/** A waiting edit: `ops`, in `tab` unless one says otherwise.
 * @typedef {{ ops: DocOp[], tab?: string, [field: string]: any }} Waiting */

/**
 * `items`, each made on `doc` with those before it applied, once `theirs` is
 * applied to it. One that can't go ahead is given to `dropped(item, code)` and
 * taken out from under the rest. One with nothing left to do keeps an empty `ops`.
 * @param {Doc} doc
 * @param {Waiting[]} items
 * @param {TabSteps} theirs
 * @param {(item: any, code: string) => void} dropped
 * @returns {any[]}
 */
export function carry(doc, items, theirs, dropped) {
  const out = [];
  let rest = items;
  while (rest.length) {
    const [item, ...others] = rest;
    try {
      const late = carryOps(doc, item.ops, theirs, item.tab);
      out.push({ ...item, ops: late.ops });
      ({ theirs, after: doc } = late);
      rest = others;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      dropped(item, e.code);
      rest = takeOut(doc, item, others, dropped);
    }
  }
  return out;
}

/** What is left of `rest`, made on `doc` with `item` applied, when `item` is not applied after all. */
export function takeOut(doc, item, rest, dropped) {
  if (!rest.length) return [];
  let taken;
  try {
    taken = takeBack(doc, item.ops, item.tab);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    rest.forEach((other) => dropped(other, e.code));
    return [];
  }
  return stillNeighbours(doc, carry(taken.after, rest, taken.back, dropped), dropped);
}

/** Without the joins whose two blocks have another between them again (the text would jump over it), and
 * the titles typed in a callout that isn't one after all. */
function stillNeighbours(doc, items, dropped) {
  const out = [];
  let rest = items;
  while (rest.length) {
    const [item, ...others] = rest;
    const after = joined(doc, item);
    if (after) {
      out.push(item);
      doc = after;
      rest = others;
    } else {
      dropped(item, 'changed');
      rest = takeOut(doc, item, others, dropped);
    }
  }
  return out;
}

/** `doc` after `item`; null when it joins two blocks that aren't neighbours, or its block isn't of a kind that has that text. */
function joined(doc, item) {
  let now = doc;
  for (const op of item.ops) {
    if (op.op === 'merge' && blockBefore(tabOf(now, op, item.tab).blocks, op.from) !== op.to) return null;
    try {
      now = runOps(now, [op], item.tab).after;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return null;
    }
  }
  return now;
}
