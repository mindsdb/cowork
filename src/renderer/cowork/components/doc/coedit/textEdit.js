// Edits of one text, in the server's form (cowork-server docs/text_ot.py): a
// list read left to right, where a number skips that many characters, a string
// is typed in and `{ d: n }` deletes n. Characters are code points, as Python
// counts them, so an emoji is one. `__fixtures__/docs-coedit` holds the cases both
// must answer alike.

/** An edit that can't go ahead, with the server's code for why (`gone`, `changed`, `reload`). */
export class Refused extends Error {
  constructor(code) {
    super(`refused: ${code}`);
    this.code = code;
  }
}

/** @typedef {(number | string | { d: number })[]} TextEdit */

const PAIRED = /[\ud800-\udfff]/;

/** `text` as something indexed by code point: itself, unless it holds a surrogate. */
const points = (text) => (PAIRED.test(text) ? [...text] : text);
const join = (piece) => (typeof piece === 'string' ? piece : piece.join(''));

/** How many characters `text` holds, as the server counts them. */
export const lengthOf = (text) => points(text).length;

/** `text` from character `from` up to `to`, by code points. */
export const sliceOf = (text, from, to) => join(points(text).slice(from, to));

const sizeOf = (part) => (typeof part === 'number' ? part : typeof part === 'string' ? lengthOf(part) : part.d);

function cutPart(part, start, count) {
  if (typeof part === 'number') return count;
  return typeof part === 'string' ? sliceOf(part, start, start + count) : { d: count };
}

/** Adds `part`, joined to one of its kind before it. */
function put(out, part) {
  if (!sizeOf(part)) return;
  const last = out.at(-1);
  if (typeof last !== typeof part) out.push(part);
  else if (typeof part === 'object') out[out.length - 1] = { d: last.d + part.d };
  else out[out.length - 1] = last + part;
}

const done = (out) => (typeof out.at(-1) === 'number' ? out.slice(0, -1) : out);

/** `parts` in their shortest form: no two alike in a row, no number at the end. */
export function tidy(parts) {
  const out = [];
  for (const part of parts) put(out, part);
  return done(out);
}

/** `text` with `edit` applied; Refused("reload") when the edit is longer than the text. */
export function applyEdit(text, edit) {
  const from = points(text);
  let at = 0;
  let out = '';
  for (const part of edit) {
    if (typeof part === 'string') out += part;
    else {
      if (typeof part === 'number') out += join(from.slice(at, at + part));
      at += sizeOf(part);
    }
  }
  if (at > from.length) throw new Refused('reload');
  return out + join(from.slice(at));
}

/** What puts `text` back after `edit` was applied to it. */
export function invertEdit(text, edit) {
  const from = points(text);
  const out = [];
  let at = 0;
  for (const part of edit) {
    if (typeof part === 'string') put(out, { d: lengthOf(part) });
    else {
      put(out, typeof part === 'number' ? part : join(from.slice(at, at + part.d)));
      at += sizeOf(part);
    }
  }
  return done(out);
}

/** Reads an edit in pieces; past its end, everything is skipped over. */
function reader(edit) {
  let n = 0;
  let used = 0;
  const peek = () => edit[n];
  return {
    peek,
    take(most = Infinity) {
      const part = peek();
      if (part === undefined) return most;
      const left = sizeOf(part) - used;
      const count = Math.min(left, most);
      const piece = cutPart(part, used, count);
      used += count;
      if (count === left) {
        n += 1;
        used = 0;
      }
      return piece;
    },
  };
}

/**
 * `edit`, once `other` is applied. `first`: of two insertions at one place,
 * whether this one's text goes before the other's.
 */
export function transformEdit(edit, other, first) {
  const out = [];
  const mine = reader(edit);
  for (const part of other) {
    if (typeof part === 'string') {
      if (first && typeof mine.peek() === 'string') put(out, mine.take());
      put(out, lengthOf(part));
      continue;
    }
    let left = sizeOf(part);
    while (left) {
      if (typeof mine.peek() === 'string') {
        put(out, mine.take());
        continue;
      }
      const piece = mine.take(left);
      left -= sizeOf(piece);
      if (typeof part === 'number') put(out, piece);
    }
  }
  while (mine.peek() !== undefined) put(out, mine.take());
  return done(out);
}

/** How much longer the text is after `edit`; negative when it is shorter. */
export const grownBy = (edit) => edit.reduce(
  (n, part) => n + (typeof part === 'string' ? lengthOf(part) : typeof part === 'number' ? 0 : -part.d), 0);

/** Where position `at` is once `edit` is applied. `after`: whether text typed exactly there goes before it. */
export function movedBy(edit, at, after) {
  let seen = 0;
  let out = 0;
  for (const part of edit) {
    if (typeof part === 'string') {
      if (seen < at || after) out += lengthOf(part);
      continue;
    }
    const step = Math.min(sizeOf(part), at - seen);
    seen += sizeOf(part);
    if (typeof part === 'number') out += step;
    if (seen > at) return out;
  }
  return out + Math.max(0, at - seen);
}

/**
 * `edit` for the text before `at` and for the text from `at` on. What is typed
 * exactly there stays in the first part, unless that part is empty.
 */
export function cutEdit(edit, at) {
  const left = [];
  const right = [];
  let seen = 0;
  for (const part of edit) {
    if (typeof part === 'string') {
      put(seen < at || (seen === at && at) ? left : right, part);
      continue;
    }
    const size = sizeOf(part);
    const before = Math.max(0, Math.min(size, at - seen));
    put(left, cutPart(part, 0, before));
    put(right, cutPart(part, before, size - before));
    seen += size;
  }
  return [done(left), done(right)];
}

// ─── Building an edit ───────────────────────────────────────────────────

// Past this many single changes a text counts as rewritten: one replacement.
const MOST_CHANGES = 400;

/**
 * The edit that turns `a` into `b`: Myers' shortest one, over what is left
 * between their common start and end. `whole`: a stretch that keeps less than
 * half of its characters is replaced as one, so a word typed over another
 * never keeps the odd letter the two share. Marks put around a word take nothing
 * of it away: it stays, and two people who do so at once don't double it.
 */
export function diffText(a, b, { whole = false } = {}) {
  if (a === b) return [];
  const [x, y] = [[...a], [...b]];
  let start = 0;
  let [endX, endY] = [x.length, y.length];
  while (start < endX && start < endY && x[start] === y[start]) start += 1;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) { endX -= 1; endY -= 1; }
  const [mx, my] = [x.slice(start, endX), y.slice(start, endY)];
  const found = mx.length && my.length ? shortest(mx, my) : null;
  const kept = found?.reduce((n, part) => n + (typeof part === 'number' ? part : 0), 0) ?? 0;
  const retyped = whole && kept < Math.min(mx.length, my.length) && kept * 2 < Math.max(mx.length, my.length);
  const middle = found && !retyped ? found : [my.join(''), { d: mx.length }];
  return typedFirst([start, ...middle]);
}

/** `parts` with what is typed at a place before what is deleted there, each in one piece. */
function typedFirst(parts) {
  const out = [];
  let gone = 0;
  let typed = '';
  for (const part of [...parts, 0]) {
    if (typeof part === 'string') typed += part;
    else if (typeof part === 'object') gone += part.d;
    else {
      out.push(typed, { d: gone }, part);
      typed = '';
      gone = 0;
    }
  }
  return tidy(out);
}

/** The shortest edit from `x` to `y`, one character at a time; null past MOST_CHANGES. */
function shortest(x, y) {
  const [n, m] = [x.length, y.length];
  const most = Math.min(n + m, MOST_CHANGES);
  const zero = most + 1;
  const reach = new Int32Array(2 * zero + 1); // the furthest x on each diagonal
  const trace = [];
  for (let d = 0; d <= most; d++) {
    trace.push(reach.slice(zero - d - 1, zero + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && reach[zero + k - 1] < reach[zero + k + 1]);
      let p = down ? reach[zero + k + 1] : reach[zero + k - 1] + 1;
      while (p < n && p - k < m && x[p] === y[p - k]) p += 1;
      reach[zero + k] = p;
      if (p >= n && p - k >= m) return walkBack(trace, d, x, y);
    }
  }
  return null;
}

function walkBack(trace, changes, x, y) {
  const back = [];
  let [p, q] = [x.length, y.length];
  for (let d = changes; d > 0; d--) {
    const at = (k) => trace[d][k + d + 1];
    const k = p - q;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const from = down ? k + 1 : k - 1;
    const reached = down ? at(from) : at(from) + 1;
    if (p > reached) back.push(p - reached);
    back.push(down ? y[at(from) - from] : { d: 1 });
    p = at(from);
    q = p - from;
  }
  return p ? [p, ...back.reverse()] : back.reverse();
}

/**
 * The edit of `base` that a person made by leaving `shown` in the page.
 * `normalize` is what the page makes of a text (`_a_` comes back as `*a*`): its
 * own changes to `base` are not the person's and are left out, unless the
 * person changed the formatting itself; then the text is taken as it reads.
 */
export function buildEdit(base, shown, normalize = (text) => text) {
  if (shown === base) return [];
  const plain = normalize(base);
  if (shown === plain) return [];
  if (plain === base) return diffText(base, shown, { whole: true });
  const typed = diffText(plain, shown, { whole: true });
  const edit = transformEdit(typed, diffText(plain, base), true);
  return normalize(applyEdit(base, edit)) === normalize(shown) ? edit : diffText(base, shown, { whole: true });
}
