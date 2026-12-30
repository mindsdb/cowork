// Where the others in a doc have their carets, and where they are told this
// editor's is.
//
// A caret travels as an offset in the text a field had in the server's doc of
// some `rev`. Every editor carries it from there over what is saved since, all of
// them the same way, its owner too (`seen`): so a caret that only moves along
// with the text around it, as one's own does while typing, is not sent again,
// but for a refresh now and then for those who came since.
import { inlineToHtml } from '../docModel';
import { linesOf } from '../caret';
import { diffText, lengthOf, movedBy, sliceOf } from './textEdit';

/** A place in a doc: `anchor` and `head` are offsets in the block's `field`; without a field, the block as a whole.
 * @typedef {{ block: string, field: 'text' | 'title' | null, anchor: number, head: number }} Place */
/** @typedef {Place & { rev: number }} Cursor */
/** @typedef {{ id: string, userId: string | null, name?: string, cursor: Cursor | null, locked: string[] }} Person */

// The least time between two sendings of the caret.
export const CARET_MS = 100;
// How soon a caret sent before the doc's last change is sent again: whoever opened the doc since can't follow it.
export const REFRESH_MS = 5000;
// How many of the last states of the doc are kept, for carets sent from a little behind: many more than
// the server saves in REFRESH_MS. What didn't change between them is the same object.
const STATES_KEPT = 200;

const blockIn = (doc, id) => {
  for (const tab of doc.tabs) for (const b of tab.blocks) if (b.id === id) return b;
  return null;
};

/** The text a field of `block` shows, as linesOf reads it off the page. */
function textOf(block, field) {
  const text = block[field] || '';
  if (field === 'title') return text;
  // In an element of its own: spaces a body begins with are dropped.
  return linesOf(new DOMParser().parseFromString(`<p>${inlineToHtml(text)}</p>`, 'text/html').body);
}

/** The offset `at` of `before` in `after`. What was put in exactly there goes before it: most often its owner typed it. */
export function moveOffset(before, after, at) {
  if (before === after) return Math.min(at, after.length);
  return sliceOf(after, 0, movedBy(diffText(before, after), lengthOf(before.slice(0, at)), true)).length;
}

const samePlace = (a, b) => a === b || (!!a && !!b
  && a.block === b.block && a.field === b.field && a.anchor === b.anchor && a.head === b.head);

/** `cursor`, a place in `from`, in `to`. Where its block is gone it stays as it was, to be shown nowhere. */
function across(cursor, from, to) {
  const [before, after] = [blockIn(from, cursor.block), blockIn(to, cursor.block)];
  if (!cursor.field || !before || !after || before === after) return cursor;
  const [was, now] = [textOf(before, cursor.field), textOf(after, cursor.field)];
  return { ...cursor, anchor: moveOffset(was, now, cursor.anchor), head: moveOffset(was, now, cursor.head) };
}

/**
 * `doc()` is the server's doc as this editor has it, `rev()` its rev; `send(type, fields)`
 * goes out over the realtime connection, false when there is none.
 */
export function createPresence({ doc, rev, send }) {
  const listeners = new Set();
  let here = { rev: rev(), doc: doc() };
  let states = [here];
  let people = /** @type {Person[]} */ ([]);
  let mine = /** @type {(Place & { text: string }) | null} */ (null); // offsets in `text`, what the page shows
  let seen = /** @type {Cursor | null} */ (null); // this editor's caret as the others have it
  let sentAt = here.rev;
  let timer = null;
  let refresh = null;
  let moved = false;
  const tell = () => listeners.forEach((l) => l());

  /** `cursor` as of now: from state to state, as everybody does it. In one leap it could end up
   *  elsewhere. Null when it is from before what is known here. */
  function follow(cursor) {
    if (!cursor || cursor.rev >= here.rev) return cursor;
    if (!states.some((s) => s.rev === cursor.rev)) return null;
    let at = cursor;
    states.forEach((state, i) => {
      if (state.rev === at.rev && states[i + 1]) at = { ...across(at, state.doc, states[i + 1].doc), rev: states[i + 1].rev };
    });
    return { ...at, rev: here.rev };
  }

  /** This editor's caret in the server's doc; undefined while that has no such block yet. */
  function place() {
    if (!mine) return null;
    const block = blockIn(here.doc, mine.block);
    if (!block) return undefined;
    const { text, ...at } = mine;
    if (!at.field) return at;
    const now = textOf(block, at.field);
    return { ...at, anchor: moveOffset(text, now, at.anchor), head: moveOffset(text, now, at.head) };
  }

  function tellMine() {
    if (timer) return;
    const at = place();
    if (at === undefined || samePlace(at, seen)) return;
    const cursor = at && { rev: here.rev, ...at };
    if (!send('doc.cursor', { cursor })) return;
    seen = cursor;
    sentAt = here.rev;
    timer = setTimeout(() => { timer = null; tellMine(); }, CARET_MS);
  }

  return {
    /** The others, their carets in the server's doc as this editor has it. The same array until something changes. */
    people: () => people,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** The offset in `text`, which the page shows for the field, of the offset `at` in the server's. */
    onPage(cursor, text, at) {
      const block = blockIn(here.doc, cursor.block);
      return block ? moveOffset(textOf(block, cursor.field), text, at) : Math.min(at, text.length);
    },
    /** The page's caret now: offsets in `text`, what the field shows. */
    show(place) {
      mine = place;
      tellMine();
    },
    hear(told) {
      people = told.map((p) => ({ ...p, cursor: follow(p.cursor) }));
      tell();
    },
    /** The server's doc moved on: called for each of its batches. */
    step() {
      if (here.doc === doc()) return;
      const back = rev() <= here.rev;
      here = { rev: rev(), doc: doc() };
      // A doc that went back to an earlier rev tells nothing of where carets are in it.
      states = back ? [here] : [...states, here].slice(-STATES_KEPT);
      seen = back ? null : follow(seen);
      people = people.map((p) => ({ ...p, cursor: follow(p.cursor) }));
      moved = true;
    },
    /** The page shows it all. */
    settled() {
      this.step(); // read anew, not by batches
      if (!moved) return;
      moved = false;
      if (people.length) tell();
      tellMine();
      refresh ??= setTimeout(() => {
        refresh = null;
        if (sentAt === here.rev) return;
        seen = null;
        tellMine();
      }, REFRESH_MS);
    },
    /** The server may know nothing of this editor: a subscription began. */
    entered() {
      seen = null;
      tellMine();
    },
    /** Nobody is heard of any more. */
    left() {
      clearTimeout(timer);
      clearTimeout(refresh);
      timer = null;
      refresh = null;
      if (!people.length) return;
      people = [];
      tell();
    },
  };
}
