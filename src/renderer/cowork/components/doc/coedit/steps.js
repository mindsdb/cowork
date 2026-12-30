// The steps a doc's text changes by, and how one is carried over another: the
// server's rules (cowork-server docs/steps.py). `__fixtures__/docs-coedit` holds
// the cases both must answer alike.
//
// A step is one of (ids are of blocks in one tab):
//   { add: id, block, after: id | null }        a new block, after another one or first
//   { edit: id, field, ops: TextEdit }          field: text, title (a callout's) or code
//   { split: id, at, block }                    the text from `at` on moves to a new block after it
//   { merge: from, to, at, len, tail }          the text of `from` (`len` long) goes into `to` at `at`,
//                                               and `from` goes; `tail`: how much text `to` holds after `at`
//   { rm: id, after: id | null }                `after`: the block that stood before it
// A step's positions are of the doc as the steps before it leave it.
import { TEXT_TYPES, newId } from '../docModel';
import { Refused, applyEdit, cutEdit, grownBy, invertEdit, lengthOf, movedBy, sliceOf, tidy, transformEdit } from './textEdit';

/** @typedef {{ [field: string]: any }} Step */
/** @typedef {import('../docModel').DocBlock} DocBlock */

const KINDS = ['add', 'edit', 'split', 'merge', 'rm'];
const kindOf = (step) => KINDS.find((k) => k in step);

/** The blocks a step writes. */
function touched(step) {
  if ('split' in step) return [step.split, step.block.id];
  if ('merge' in step) return [step.merge, step.to];
  return [step[kindOf(step)]];
}

/** Whether `block` holds text in `field`. */
export function hasField(block, field) {
  if (field === 'text') return TEXT_TYPES.includes(block.type);
  return (field === 'title' && block.type === 'callout') || (field === 'code' && block.type === 'code');
}

// ─── Applying ───────────────────────────────────────────────────────────

function indexOf(blocks, id) {
  const i = blocks.findIndex((b) => b.id === id);
  if (i < 0) throw new Refused('gone');
  return i;
}

function textOf(block) {
  if (!hasField(block, 'text')) throw new Refused('gone');
  return block.text || '';
}

function fits(ok) {
  if (!ok) throw new Refused('reload');
}

/** Two blocks never share an id: a block someone else brought back already is not brought back again. */
function isNew(blocks, { id }) {
  if (blocks.some((b) => b.id === id)) throw new Refused('changed');
}

const without = ({ v: _v, by: _by, ...rest }) => rest;

/**
 * `tab` with `steps` applied; what they leave alone is shared with it. Refused:
 * "gone" without the block, "reload" for a position the text doesn't have.
 */
export function runSteps(tab, steps) {
  if (!steps.length) return tab;
  const blocks = [...tab.blocks];
  for (const step of steps) {
    if ('add' in step) {
      isNew(blocks, step.block);
      blocks.splice(step.after === null ? 0 : indexOf(blocks, step.after) + 1, 0, step.block);
      continue;
    }
    const i = indexOf(blocks, step[kindOf(step)]);
    const block = blocks[i];
    if ('rm' in step) blocks.splice(i, 1);
    else if ('edit' in step) {
      const { field } = step;
      if (!hasField(block, field)) throw new Refused('gone');
      const next = { ...block, [field]: applyEdit(block[field] || '', step.ops) };
      // A callout without a title has no such field.
      if (field === 'title' && !next.title) delete next.title;
      blocks[i] = next;
    } else if ('split' in step) {
      const text = textOf(block);
      isNew(blocks, step.block);
      fits(step.at <= lengthOf(text));
      blocks.splice(i, 1, { ...block, text: sliceOf(text, 0, step.at) }, { ...step.block, text: sliceOf(text, step.at) });
    } else {
      const j = indexOf(blocks, step.to);
      const [into, moved] = [textOf(blocks[j]), textOf(block)];
      fits(i !== j && step.len === lengthOf(moved) && step.at + step.tail === lengthOf(into));
      blocks[j] = { ...blocks[j], text: sliceOf(into, 0, step.at) + moved + sliceOf(into, step.at) };
      blocks.splice(i, 1);
    }
  }
  return { ...tab, blocks };
}

/** The steps that take `steps` back, for `tab` as it was before them. */
export function invertSteps(tab, steps) {
  const out = [];
  let now = tab;
  for (const step of steps) {
    out.unshift(...invertStep(now.blocks, step));
    now = runSteps(now, [step]);
  }
  return out;
}

function invertStep(blocks, step) {
  if ('add' in step) return [{ rm: step.add, after: step.after }];
  const block = blocks[indexOf(blocks, step[kindOf(step)])];
  if ('edit' in step) return [{ ...step, ops: invertEdit(block[step.field] || '', step.ops) }];
  if ('split' in step) {
    return [{ merge: step.block.id, to: step.split, at: step.at, len: lengthOf(block.text) - step.at, tail: 0 }];
  }
  if ('rm' in step) return [{ add: step.rm, block: without(block), after: step.after }];
  const { text: _text, ...again } = without(block);
  const back = [{ split: step.to, at: step.at, block: again }];
  if (step.tail) {
    // What stood after the joined text goes back to the block it was in.
    const between = newId('b_');
    back.push({ split: step.merge, at: step.len, block: { id: between, type: 'paragraph' } },
      { merge: between, to: step.to, at: step.at, len: step.tail, tail: 0 });
  }
  return back;
}

// ─── Carrying over ──────────────────────────────────────────────────────

/**
 * Two lists of steps made on one doc: `[mine, theirs]`, each once the other is
 * applied. `first`: whether `mine` goes first where both type in one place.
 * Refused "gone" or "changed" when `mine` can't go ahead.
 */
export function shift(mine, theirs, first) {
  if (mine.length === 1 && theirs.length === 1) {
    return [over(mine[0], theirs[0], first), over(theirs[0], mine[0], !first)];
  }
  const out = [];
  for (const step of mine) {
    let carried = [step];
    const passed = [];
    for (const other of theirs) {
      const [next, left] = shift(carried, [other], first);
      carried = next;
      passed.push(...left);
    }
    out.push(...carried);
    theirs = passed;
  }
  return [out, theirs];
}

/** `step` once `other` is applied. */
function over(step, other, first) {
  if ('add' in step || 'rm' in step) return overPlace(step, other, first);
  if ('rm' in other) {
    if (touched(step).includes(other.rm)) throw new Refused('gone');
    return [step];
  }
  if ('add' in other) return [step];
  if ('edit' in step) return overEdit(step, other, first);
  return 'split' in step ? overSplit(step, other, first) : overMerge(step, other, first);
}

/** An `add` or `rm`: both name the block before them, which they follow. */
function overPlace(step, other, first) {
  let { after } = step;
  if ('rm' in step) {
    if (other.rm === step.rm) return [];
    if (touched(other).includes(step.rm)) throw new Refused('changed');
  }
  if ('rm' in other && other.rm === after) after = other.after;
  else if ('merge' in other && other.merge === after) after = other.to;
  else if ('split' in other && other.split === after) after = other.block.id;
  // Of two blocks put after the same one the later goes first, so the earlier follows it.
  else if ('add' in other && other.after === after && ('rm' in step || first)) after = other.add;
  return [{ ...step, after }];
}

const skip = (n, rest) => tidy([n, ...rest]);

function overEdit(step, other, first) {
  const { edit: block, ops } = step;
  if ('edit' in other) {
    if (other.edit !== block || other.field !== step.field) return [step];
    const moved = transformEdit(ops, other.ops, first);
    return moved.length ? [{ ...step, ops: moved }] : [];
  }
  if (step.field !== 'text') {
    if (other.merge === block) throw new Refused('gone');
    return [step];
  }
  if ('split' in other) {
    if (other.split !== block) return [step];
    const [here, there] = cutEdit(ops, other.at);
    return [{ ...step, ops: here }, { ...step, edit: other.block.id, ops: there }].filter((s) => s.ops.length);
  }
  if (other.merge === block) return [{ ...step, edit: other.to, ops: skip(other.at, ops) }];
  if (other.to === block && other.len) {
    // What is typed exactly where the other block's text went goes before it.
    return [{ ...step, ops: transformEdit(ops, skip(other.at, [' '.repeat(other.len)]), true) }];
  }
  return [step];
}

function overSplit(step, other, first) {
  const { split: block, at } = step;
  if ('edit' in other) {
    if (other.edit === block && other.field === 'text') return [{ ...step, at: movedBy(other.ops, at, at > 0) }];
  } else if ('split' in other) {
    if (other.split === block && (at > other.at || (at === other.at && first))) {
      return [{ ...step, split: other.block.id, at: at - other.at }];
    }
  } else if (other.merge === block) return [{ ...step, split: other.to, at: other.at + at }];
  else if (other.to === block && at > other.at) return [{ ...step, at: at + other.len }];
  return [step];
}

function overMerge(step, other, first) {
  const { merge: gone, to: into, at, len, tail } = step;
  if ('edit' in other) {
    if (other.field !== 'text') return [step];
    const grown = grownBy(other.ops);
    if (other.edit === gone) return [{ ...step, len: len + grown }];
    if (other.edit === into) {
      const moved = movedBy(other.ops, at, true);
      return [{ ...step, at: moved, tail: at + tail + grown - moved }];
    }
    return [step];
  }
  if ('split' in other) {
    const { at: cut, block: { id: fresh } } = other;
    if (other.split === into) {
      if (fresh === gone) return [];
      return [at >= cut ? { ...step, to: fresh, at: at - cut } : { ...step, tail: cut - at }];
    }
    if (other.split === gone) {
      const here = { ...step, len: cut, tail: 0 };
      if (!tail) return [here];
      // The new block starts inside `gone`, so what `into` holds after it belongs to the
      // new block: it goes there through a block that lives only between these steps.
      const between = newId('b_');
      return [{ split: into, at, block: { id: between, type: 'paragraph' } },
        { merge: between, to: fresh, at: len - cut, len: tail, tail: 0 }, here];
    }
    return [step];
  }
  if (other.merge === gone) {
    if (other.to === into && other.at === at) return [];
    throw new Refused('changed');
  }
  if (other.merge === into) {
    // The two were joined the other way round.
    if (other.to === gone) throw new Refused('changed');
    return [{ ...step, to: other.to, at: other.at + at, tail: tail + other.tail }];
  }
  if (other.to === gone) return [{ ...step, len: len + other.len }];
  if (other.to === into) {
    return [at < other.at || (at === other.at && first) ? { ...step, tail: tail + other.len } : { ...step, at: at + other.len }];
  }
  return [step];
}

// ─── As operations ──────────────────────────────────────────────────────

/** The operations that are one step each: `text`, `split` and `merge`. */
export const isStepOp = (op) => op.op === 'text' || op.op === 'split' || op.op === 'merge';

/** The step a `text`, `split` or `merge` operation asks for. */
export function fromOp(op) {
  if (op.op === 'text') return { edit: op.id, field: op.field, ops: op.edit };
  if (op.op === 'split') return { split: op.id, at: op.at, block: op.block };
  return { merge: op.from, to: op.to, at: op.at, len: op.len, tail: op.tail || 0 };
}

/** The operation that asks for `step`: an edit, a split or a merge. */
export function toOp(step) {
  if ('edit' in step) return { op: 'text', id: step.edit, field: step.field, edit: step.ops };
  if ('split' in step) return { op: 'split', id: step.split, at: step.at, block: step.block };
  return { op: 'merge', from: step.merge, to: step.to, at: step.at, len: step.len, tail: step.tail };
}
