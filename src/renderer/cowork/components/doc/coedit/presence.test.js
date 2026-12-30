import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lockBlocks, lockedBlocks } from '../agentLocks';
import { createWorld } from './docQueue.sim';
import { createDocSession } from './docSession';
import { createBackend } from './fakeDocServer';
import { CARET_MS, REFRESH_MS, createPresence, moveOffset } from './presence';
import { diffText, lengthOf, movedBy, sliceOf } from './textEdit';

const para = (id, text) => ({ id, type: 'paragraph', text });
const docOf = (...blocks) => ({ tabs: [{ id: 't', title: 'T', blocks }] });
const wait = (ms) => vi.advanceTimersByTimeAsync(ms);
const at = (block, anchor, text, head = anchor) => ({ block, field: 'text', anchor, head, text });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

/** Presence over a doc the test moves on by hand. */
function alone(...blocks) {
  const now = { rev: 1, doc: docOf(...blocks) };
  const sent = [];
  const world = { open: true };
  const presence = createPresence({
    doc: () => now.doc, rev: () => now.rev, send: (type, fields) => { if (world.open) sent.push(fields.cursor); return world.open; },
  });
  const save = (...next) => { now.rev += 1; now.doc = docOf(...next); presence.settled(); };
  const hear = (cursor, more = {}) => presence.hear([{ id: 'x', userId: 'bob', cursor, locked: [], ...more }]);
  const theirs = () => presence.people()[0]?.cursor;
  return { now, sent, world, presence, save, hear, theirs };
}

describe('another person\'s caret', () => {
  const cursor = (rev, anchor, head = anchor) => ({ rev, block: 'a', field: 'text', anchor, head });

  it('moves along with the words around it', () => {
    const { hear, theirs, save } = alone(para('a', 'one two'));
    hear(cursor(1, 4, 7));
    save(para('a', 'zero one two'));
    expect(theirs()).toEqual({ ...cursor(2, 9, 12) });
    save(para('a', 'two'));
    expect(theirs()).toMatchObject({ anchor: 0, head: 3 });
  });

  it('that was sent a little behind is brought up to now', () => {
    const { hear, theirs, save } = alone(para('a', 'one two'));
    save(para('a', 'zero one two'));
    save(para('a', 'zero one two!'));
    hear(cursor(1, 4));
    expect(theirs()).toEqual(cursor(3, 9));
  });

  it('that nobody has moved is still known after a hundred changes elsewhere', () => {
    const { hear, theirs, save } = alone(para('a', 'one two'), para('b', ''));
    hear(cursor(1, 4));
    for (let n = 1; n <= 100; n++) save(para('a', 'one two'), para('b', 'x'.repeat(n)));
    hear(cursor(1, 4));
    expect(theirs()).toEqual(cursor(101, 4));
  });

  it('goes from change to change, as its owner takes it, even when they come at once', () => {
    const { hear, theirs, save } = alone(para('a', 'ab'));
    save(para('a', ''));
    save(para('a', 'ab'));
    hear(cursor(1, 1));
    expect(theirs()).toEqual(cursor(3, 2));
  });

  it('from before the doc was opened here is nowhere until it is sent again', () => {
    const { hear, theirs } = alone(para('a', 'one'));
    hear(cursor(0, 2));
    expect(theirs()).toBeNull();
  });

  it('that is ahead of the doc here waits for it', () => {
    const { hear, theirs, save } = alone(para('a', 'one'));
    hear(cursor(2, 6));
    expect(theirs()).toEqual(cursor(2, 6));
    save(para('a', 'one two'));
    expect(theirs()).toEqual(cursor(2, 6));
    save(para('a', '1 one two'));
    expect(theirs()).toEqual(cursor(3, 8));
  });

  it('is counted in the text as it reads, marks and links aside, and on the page in what is typed there', () => {
    const { hear, theirs, save, presence } = alone(para('a', '**one** two'));
    hear(cursor(1, 5));
    save(para('a', 'see [**one**](https://x.test) two'));
    expect(theirs().head).toBe(9);
    expect(presence.onPage(theirs(), 'now see one two', 9)).toBe(13);
    expect(presence.onPage({ ...theirs(), block: 'gone' }, 'ab', 9)).toBe(2);
  });

  it('counts the spaces a text begins with', () => {
    const { presence, sent } = alone(para('a', ' one'));
    presence.show(at('a', 2, ' one'));
    expect(sent.at(-1).head).toBe(2);
  });

  it('goes when nobody can be heard of any more', () => {
    const { hear, presence } = alone(para('a', 'one'));
    const told = vi.fn();
    hear(cursor(1, 2));
    presence.subscribe(told);
    presence.left();
    expect(presence.people()).toEqual([]);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('stays in a block that is gone, or not text', () => {
    const { hear, theirs, save } = alone(para('a', 'one'), para('b', 'two'));
    hear(cursor(1, 2));
    save(para('b', 'two'));
    expect(theirs()).toEqual(cursor(2, 2));
    hear({ rev: 2, block: 'b', field: null, anchor: 0, head: 0 });
    save(para('b', 'three'));
    expect(theirs()).toMatchObject({ block: 'b', field: null });
  });
});

describe('this editor\'s caret', () => {
  it('is sent again after a while, once the doc has changed, for those who came since', async () => {
    const { presence, sent, save } = alone(para('a', 'one'));
    presence.show(at('a', 2, 'one'));
    await wait(REFRESH_MS);
    expect(sent).toHaveLength(1);
    save(para('a', 'one two'));
    presence.show(at('a', 2, 'one two'));
    await wait(REFRESH_MS - 1);
    expect(sent).toHaveLength(1);
    await wait(1);
    expect(sent.map((c) => c.rev)).toEqual([1, 2]);
    await wait(3 * REFRESH_MS);
    expect(sent).toHaveLength(2);
  });

  it('goes out ten times a second at most, the last place always', async () => {
    const { presence, sent } = alone(para('a', 'one two three'));
    for (let n = 0; n < 10; n++) {
      presence.show(at('a', n, 'one two three'));
      await wait(CARET_MS / 5);
    }
    await wait(CARET_MS);
    expect(sent.length).toBeLessThanOrEqual(4);
    expect(sent.at(-1).head).toBe(9);
  });

  it('is told in the server\'s text, not in what is typed and not saved', () => {
    const { presence, sent } = alone(para('a', 'one two'));
    presence.show(at('a', 7, 'one and two'));
    expect(sent.at(-1).head).toBe(4);
  });

  it('is not sent again when the others move it along themselves', async () => {
    const { presence, sent, save } = alone(para('a', 'one'));
    presence.show(at('a', 3, 'one'));
    await wait(CARET_MS);
    presence.show(at('a', 7, 'one two')); // typed, not saved: still after "one"
    save(para('a', 'one two'));
    await wait(CARET_MS);
    expect(sent).toHaveLength(1);
  });

  it('is sent again when the others would have it elsewhere', async () => {
    const { presence, sent, save } = alone(para('a', 'one'));
    presence.show(at('a', 3, 'one'));
    await wait(CARET_MS);
    save(para('a', 'one two')); // somebody else typed there: this caret stays before it
    presence.show(at('a', 3, 'one two'));
    await wait(CARET_MS);
    expect(sent.map((c) => [c.rev, c.head])).toEqual([[1, 3], [2, 3]]);
  });

  it('waits for a block the server has not got yet', () => {
    const { presence, sent, save } = alone(para('a', 'one'));
    presence.show(at('n', 0, ''));
    expect(sent).toEqual([]);
    save(para('a', 'one'), para('n', ''));
    expect(sent.at(-1)).toMatchObject({ rev: 2, block: 'n', head: 0 });
  });

  it('is sent anew to a new subscription, after a doc that went back, and once there is a connection', async () => {
    const { presence, sent, now, world } = alone(para('a', 'one'));
    world.open = false;
    presence.show(at('a', 1, 'one'));
    expect(sent).toEqual([]);
    world.open = true;
    presence.entered();
    expect(sent).toHaveLength(1);
    await wait(CARET_MS);
    now.rev = 1;
    now.doc = docOf(para('a', 'one'));
    presence.settled();
    expect(sent).toHaveLength(2);
    presence.show(null);
    await wait(CARET_MS);
    expect(sent.at(-1)).toBeNull();
  });
});

it('counts an emoji as the page does', () => {
  expect(moveOffset('a😀b', 'xa😀b', 3)).toBe(4);
  expect(moveOffset('abc', 'abc', 9)).toBe(3);
});

describe('several editors of one doc', () => {
  const newEditor = (backend) => {
    const editor = backend.newEditor();
    const session = createDocSession(editor.options());
    session.subscribe({});
    return { editor, session };
  };

  it('see each other\'s locked blocks, and one that leaves lets go', async () => {
    const backend = createBackend({ rev: 0, ...docOf(para('a', 'one')) });
    const { session } = newEditor(backend);
    const other = backend.newEditor();
    await wait(100);
    other.connection.send(JSON.stringify({ type: 'doc.open', clientId: 'x', rev: 0, token: 't' }));
    other.connection.send(JSON.stringify({ type: 'doc.lock', blocks: ['a'] }));
    await wait(100);
    expect([...lockedBlocks('a')]).toEqual(['a']);
    expect(session.fields.together()).toBe(false);
    other.connection.send(JSON.stringify({ type: 'doc.close' }));
    await wait(100);
    expect(lockedBlocks('a').size).toBe(0);
  });

  it('are told of this tab\'s locks, again after the connection was away', async () => {
    const backend = createBackend({ rev: 0, ...docOf(para('a', 'one')) });
    const { editor } = newEditor(backend);
    const locks = () => editor.connection.sent.filter((m) => m.type === 'doc.lock').map((m) => m.blocks);
    await wait(100);
    const release = lockBlocks('a', ['a']);
    editor.setStatus('waiting');
    editor.setStatus('open');
    await wait(100);
    release();
    expect(locks()).toEqual([['a'], ['a'], []]);
  });

  it('have a block closed only after what is typed in it has gone out and its caret has gone', async () => {
    const backend = createBackend({ rev: 0, ...docOf(para('a', 'one'), para('b', 'two')) });
    const { session } = newEditor(backend);
    const other = backend.newEditor();
    const heard = [];
    const note = (what) => heard.push([what, [...lockedBlocks('a')]]);
    session.fields.add({ commit: () => note('commit'), closing: (ids) => note(ids) });
    await wait(100);
    other.connection.send(JSON.stringify({ type: 'doc.open', clientId: 'x', rev: 0, token: 't' }));
    other.connection.send(JSON.stringify({ type: 'doc.lock', blocks: ['a'] }));
    await wait(100);
    other.connection.send(JSON.stringify({ type: 'doc.lock', blocks: ['a', 'b'] }));
    await wait(100);
    expect(heard).toEqual([['commit', []], [['a'], []], ['commit', ['a']], [['b'], ['a']]]);
    expect([...lockedBlocks('a')]).toEqual(['a', 'b']);
  });

  it('have no block closed under an input method: it is once that is done', async () => {
    const backend = createBackend({ rev: 0, ...docOf(para('a', 'one')) });
    const { session } = newEditor(backend);
    const other = backend.newEditor();
    await wait(100);
    other.connection.send(JSON.stringify({ type: 'doc.open', clientId: 'x', rev: 0, token: 't' }));
    const field = document.body.appendChild(document.createElement('p'));
    session.fields.setComposing(field);
    other.connection.send(JSON.stringify({ type: 'doc.lock', blocks: ['a'] }));
    await wait(100);
    expect(lockedBlocks('a').size).toBe(0);
    session.fields.setComposing(null);
    expect([...lockedBlocks('a')]).toEqual(['a']);
    field.remove();
  });

  it('have the blocks closed while the agent works, though the page that asked it is gone', async () => {
    const backend = createBackend({ rev: 0, ...docOf(para('a', 'one')) });
    const editor = backend.newEditor();
    const leave = createDocSession(editor.options()).subscribe({});
    const sent = () => editor.connection.sent.filter((m) => m.type === 'doc.lock' || m.type === 'doc.close').map((m) => m.blocks ?? 'close');
    await wait(100);
    const release = lockBlocks('a', ['a']);
    leave();
    await wait(200_000);
    expect(sent()).toEqual([['a']]);
    release();
    expect(sent()).toEqual([['a'], [], 'close']);
  });

  it('are told of this tab\'s locks again at each renewal: the subscription may be a new one', async () => {
    const { editor } = newEditor(createBackend({ rev: 0, ...docOf(para('a', 'one')) }));
    const sent = (type) => editor.connection.sent.filter((m) => m.type === type).length;
    await wait(100);
    const release = lockBlocks('a', ['a']);
    const [opened, told] = [sent('doc.open'), sent('doc.lock')];
    await wait(600_000);
    const renewed = sent('doc.open') - opened;
    expect(renewed).toBeGreaterThan(0);
    expect(sent('doc.lock') - told).toBe(renewed);
    release();
  });

  it('are told of 500 blocks at most: the server takes no more', async () => {
    const { editor } = newEditor(createBackend({ rev: 0, ...docOf(para('a', 'one')) }));
    await wait(100);
    const release = lockBlocks('a', Array.from({ length: 501 }, (_, i) => `b${i}`));
    expect(editor.connection.sent.at(-1).blocks).toHaveLength(500);
    release();
  });

  it('have everybody\'s caret where it is once all is quiet', async () => {
    for (let seed = 0; seed < 20; seed++) {
      const world = createWorld(seed);
      const backend = createBackend({ rev: 0, ...docOf(para('a', 'one two three'), para('b', 'four 😀 five')) }, { delay: () => 1 + world.rnd(120) });
      const people = ['ann', 'bob', 'cat'].map(() => {
        const me = { ...newEditor(backend), block: 'a', at: 0, typing: false, shown: '' };
        me.text = () => me.session.snapshot().doc.tabs[0].blocks.find((b) => b.id === me.block).text;
        me.show = () => {
          me.shown = me.text();
          me.session.fields.presence.show(at(me.block, me.at, me.shown));
        };
        // As a field does with others' words: the caret stays before what is put in at it.
        me.session.subscribe({
          changed() {
            if (me.typing || me.text() === me.shown) return;
            const [was, now] = [me.shown, me.text()];
            me.at = sliceOf(now, 0, movedBy(diffText(was, now), lengthOf(was.slice(0, me.at)), false)).length;
            me.show();
          },
        });
        me.show();
        return me;
      });
      await wait(300);
      for (let n = 0; n < 40; n++) {
        const me = people[world.rnd(3)];
        const what = world.rnd(5);
        if (what === 0) { me.block = me.block === 'a' ? 'b' : 'a'; me.at = 0; } else if (what === 1) me.at = sliceOf(me.text(), 0, world.rnd(lengthOf(me.text()) + 1)).length;
        else {
          const before = lengthOf(me.text().slice(0, me.at));
          const gone = what === 2 ? Math.min(before, 1 + world.rnd(3)) : 0;
          const put = what === 2 ? '' : 'xyz'.slice(0, 1 + world.rnd(3));
          const edit = [before - gone, gone && { d: gone }, put].filter(Boolean);
          if (gone || put) {
            me.typing = true;
            me.session.apply([{ op: 'text', id: me.block, field: 'text', edit }], { tab: 't' });
            me.at = sliceOf(me.text(), 0, before - gone).length + put.length;
            me.typing = false;
          }
        }
        me.show();
        await wait(world.rnd(150));
      }
      await wait(5000);
      for (const me of people) {
        const seen = me.session.fields.presence.people().map((p) => `${p.cursor.block} ${p.cursor.head}`).sort();
        const are = people.filter((p) => p !== me).map((p) => `${p.block} ${p.at}`).sort();
        expect(seen, `seed ${seed}`).toEqual(are);
      }
      people.forEach((p) => p.editor.setStatus('stopped'));
      vi.clearAllTimers();
    }
  });
});
