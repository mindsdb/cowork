// The canvas speaks of whole texts: a field holds this now, a line is split into
// these two, a block joins the one before. When a doc is edited together each of
// them becomes what the person did to the text (`text`, `split`, `merge`), so
// what others typed in the same block meanwhile stays.
import { htmlToInline, inlineToHtml, isTextBlock, settleOps } from '../docModel';
import { applyOps } from './lateOps';
import { hasField, shift, toOp } from './steps';
import { applyEdit, buildEdit, diffText, lengthOf, movedBy, sliceOf } from './textEdit';

/** @typedef {import('../docModel').DocOp} DocOp */

/** Inline Markdown as the page gives it back: its marks written the editor's way. */
export function asShown(text) {
  const el = new DOMParser().parseFromString('<div></div>', 'text/html').body.firstElementChild;
  el.innerHTML = inlineToHtml(text);
  return htmlToInline(el);
}

const same = (text) => text;
const TEXT_FIELDS = ['text', 'title', 'code'];
const normalizer = (field) => (field === 'text' ? asShown : same);

/** `steps` made on a field holding `was`, for the field as it is now. */
function onto(block, field, was, steps) {
  const now = block[field] || '';
  return was === now ? steps : shift(steps, [{ edit: block.id, field, ops: diffText(was, now) }], false)[0];
}

/** An update that names a field's new text: an edit of it, and an update of the rest. */
function fromUpdate(op, block) {
  const set = { ...op.set };
  const out = [];
  for (const field of TEXT_FIELDS) {
    // A block that is gone still says what was typed in it, for the person to copy.
    if (!(field in set) || !(block ? hasField(block, field) : op.was?.[field] !== undefined)) continue;
    const was = op.was?.[field] ?? block[field] ?? '';
    const ops = buildEdit(was, set[field], normalizer(field));
    delete set[field];
    if (!ops.length) continue;
    const steps = [{ edit: op.id, field, ops }];
    out.push(...(block ? onto(block, field, was, steps) : steps).map(toOp));
  }
  const { was: _was, ...rest } = op;
  return Object.keys(set).length ? [...out, { ...rest, set }] : out;
}

/** A line split at the caret into `before` and `after`: its marks closed and opened again around the cut, then the split. */
function fromSplit({ id, before, after, block, was: shown }, on) {
  const was = shown?.text ?? on.text ?? '';
  const whole = before + after;
  let ops = buildEdit(was, whole, asShown);
  const place = lengthOf(before);
  const reads = (at) => {
    const text = applyEdit(was, ops);
    return asShown(sliceOf(text, 0, at)) === asShown(before) && asShown(sliceOf(text, at)) === asShown(after);
  };
  // The marks may be written another way in the doc than on the page.
  const back = diffText(whole, applyEdit(was, ops));
  let at = [false, true].map((past) => movedBy(back, place, past)).find(reads);
  if (at === undefined) {
    ops = diffText(was, whole);
    at = place;
  }
  return onto(on, 'text', was, [...(ops.length ? [{ edit: id, field: 'text', ops }] : []), { split: id, at, block }]).map(toOp);
}

/** `ops` made on `doc` by whole texts, each with the texts it changes (`was`): so they can go to a doc that has moved on. */
export function withShown(doc, ops, { tab: tabId } = {}) {
  let now = doc;
  return ops.map((op) => {
    const block = op.op === 'update' && now.tabs.find((t) => t.id === (op.tab || tabId))?.blocks.find((b) => b.id === op.id);
    now = applyOps(now, [op], { tab: tabId }) || now;
    return block ? { ...op, was: Object.fromEntries(TEXT_FIELDS.filter((f) => f in op.set).map((f) => [f, block[f] || ''])) } : op;
  });
}

/**
 * The canvas's `ops` as they go to a server that edits together. `was` in an op
 * holds the texts its fields showed when the person changed them (`{ text }`),
 * where the doc may have moved on.
 * @returns {DocOp[]}
 */
export function asEdits(doc, asked, { tab: tabId } = {}) {
  const out = [];
  let now = doc;
  for (const given of asked) {
    for (const op of settleOps(now, [given], { tab: tabId })) {
      const { blocks } = now.tabs.find((t) => t.id === (op.tab || tabId)) || now.tabs[0];
      const find = (id) => blocks.find((b) => b.id === id);
      let made = [op];
      if (op.op === 'update') made = fromUpdate(op, find(op.id));
      else if (op.op === 'split' && find(op.id)) made = fromSplit(op, find(op.id));
      else if (op.op === 'merge' && [op.from, op.to].every((id) => isTextBlock(find(id)))) {
        made = [{ ...op, at: lengthOf(find(op.to).text || ''), len: lengthOf(find(op.from).text || '') }];
      }
      out.push(...made);
      now = applyOps(now, made, { tab: tabId }) || now;
    }
  }
  return out;
}
