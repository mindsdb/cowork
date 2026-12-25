import { describe, expect, it, vi } from 'vitest';
import { applyLogged } from './applyBatch';
import { createDocQueue, typedText } from './docQueue';
import { simulate } from './docQueue.sim';
import { runOps } from './lateOps';

const p = (id, text) => ({ id, type: 'paragraph', text });
const text = (id, edit) => ({ op: 'text', id, field: 'text', edit });
const start = (blocks) => ({ title: 'T', rev: 1, tabs: [{ id: 't', title: 'T', blocks }] });

/** A queue over `blocks`, and `hear(ops, extra)`: a batch with one edit someone made on the doc as the server has it. */
function setup(blocks) {
  const onDrop = vi.fn();
  const onMismatch = vi.fn();
  let server = start(blocks);
  const queue = createDocQueue({ doc: server, state: { rev: 1, hash: 'h1' }, onDrop, onMismatch });
  const logged = (ops, extra = {}) => {
    const { set = [], cells = [], ...rest } = extra;
    return {
      rev: server.rev + 1, by: 'user', doc: null, ...rest,
      tabs: { t: { steps: runOps(server, ops, 't').steps.t || [], set, cells, order: null, touched: [] } },
    };
  };
  const batch = (edit) => {
    const given = { rev: server.rev + 1, prevHash: `h${server.rev}`, hash: `h${server.rev + 1}`, edits: [edit] };
    server = applyLogged(server, edit);
    return given;
  };
  return {
    queue, onDrop, onMismatch, batch, logged,
    push: (ops, opts) => queue.push(ops, { tab: 't', ...opts }),
    hear: (ops, extra) => queue.batch(batch(logged(ops, extra))),
    /** The edit that is out comes back saved. */
    save: (undo) => {
      const { seq, ops } = queue.out();
      return queue.batch(batch(logged(ops, { own: true, seq, ...(undo ? { undo } : {}) })));
    },
    server: () => server,
    texts: () => queue.view().tabs[0].blocks.map((b) => b.text),
    readAgain: (doc, extra) => queue.reread(doc, { rev: doc.rev, hash: `h${doc.rev}` }, extra),
  };
}

describe('people editing one doc at once', () => {
  it.each([
    ['typing, splitting and joining', { deletes: false }, 500],
    ['with deleted blocks and refusals', {}, 500],
    ['with lost answers and docs read again', { breaks: true }, 500],
    ['taking their own steps back', { undos: true, breaks: true }, 500],
  ])('see one doc in the end and lose no text: %s', (_name, options, runs) => {
    let refusals = 0;
    for (let seed = 0; seed < runs; seed++) {
      const run = simulate(seed, options);
      refusals += run.refusals;
      expect(run.wrong, `seed ${seed}`).toEqual([]);
    }
    expect(refusals).toBeGreaterThan(5);
  }, 30_000);
});

describe('an edit on its way', () => {
  it('shows at once, goes out one at a time and keeps its number when sent again', () => {
    const { queue, push, save, texts } = setup([p('a', 'one')]);
    push([text('a', [3, '!'])]);
    push([text('a', [4, '?'])]);
    expect(texts()).toEqual(['one!?']);
    expect(queue.next()).toEqual({ seq: 1, baseRev: 1, baseHash: 'h1', tab: 't', ops: [text('a', [3, '!'])] });
    expect(queue.next()).toBe(null);
    expect(queue.heldUpTo(null)).toBe('again');
    expect(queue.heldUpTo(1)).toBe('reread'); // it was saved, and its batch never came
    expect(queue.out().seq).toBe(1);
    save();
    expect(texts()).toEqual(['one!?']);
    expect(queue.next()).toMatchObject({ seq: 2, baseRev: 2, baseHash: 'h2' });
  });

  it('answers whoever made it once it is saved, or with null when it is given up', async () => {
    const { queue, push, save } = setup([p('a', 'one')]);
    const saved = new Promise((resolve) => { push([text('a', ['x'])], { resolve }); });
    queue.next();
    save();
    expect((await saved).doc.tabs[0].blocks[0].text).toBe('xone');
    const refused = new Promise((resolve) => { push([text('a', ['y'])], { resolve }); });
    queue.next();
    queue.refused(2, 'too_long');
    expect(await refused).toBe(null);
  });

  it('one that changes a block no longer here is given up at once', () => {
    const { push, onDrop, texts } = setup([p('a', 'one')]);
    expect(push([text('b', ['lost words'])])).toBe(false);
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ code: 'gone', text: 'lost words' }));
    expect(texts()).toEqual(['one']);
  });

  it('a batch already here is passed over, and one that does not follow asks for the doc', () => {
    const { queue, hear, batch, logged } = setup([p('a', 'one')]);
    const given = batch(logged([text('a', ['x'])]));
    expect(queue.batch(given)).toBe('applied');
    expect(queue.batch(given)).toBe('old');
    batch(logged([text('a', ['missed'])]));
    expect(hear([text('a', ['y'])])).toBe('reread');
    expect(queue.batch({ rev: 3, prevHash: 'h2', hash: 'h3', edits: [{ rev: 3, reload: true }] })).toBe('reread');
  });

  it('what the server alone works out reaches the edits waiting behind it', () => {
    const { queue, push, batch, logged, onMismatch, texts } = setup([p('a', ''), p('b', 'two')]);
    push([{ op: 'insert', position: { after: 'a' }, markdown: 'x\n\ny' }]);
    push([{ op: 'merge', from: 'b', to: 'a', at: 0, len: 3 }]);
    queue.next();
    const edit = logged([{ op: 'insert', position: { after: 'a' }, blocks: [p('x', 'x'), p('y', 'y')] }], { own: true, seq: 1 });
    queue.batch(batch(edit));
    expect(texts()).toEqual(['two', 'x', 'y']);
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it('a batch that names what is not here asks for the doc, and is reported', () => {
    const { queue, onMismatch } = setup([p('a', 'one')]);
    const steps = [{ edit: 'nowhere', field: 'text', ops: ['x'] }];
    const edit = { rev: 2, by: 'user', doc: null, tabs: { t: { steps, set: [], cells: [], order: null, touched: [] } } };
    expect(queue.batch({ rev: 2, prevHash: 'h1', hash: 'h2', edits: [edit] })).toBe('reread');
    expect(onMismatch).toHaveBeenCalledTimes(1);
    expect(queue.state()).toEqual({ rev: 1, hash: 'h1' });
  });

  it('nor has it moved anything by then', () => {
    const { queue, push, readAgain, texts } = setup([p('a', 'one two')]);
    push([text('a', [3, '!'])]);
    const wrong = { rev: 2, by: 'user', doc: null, tabs: { t: { steps: [{ edit: 'a', field: 'text', ops: ['XX '] }], set: [], cells: [], order: null, touched: ['none'] } } };
    expect(queue.batch({ rev: 2, prevHash: 'h1', hash: 'h2', edits: [wrong] })).toBe('reread');
    readAgain({ ...start([p('a', 'XX one two')]), rev: 2 });
    expect(texts()).toEqual(['XX one! two']);
  });

  it('text the server made otherwise is put right and reported', () => {
    const { queue, push, batch, logged, onMismatch, texts } = setup([p('a', 'one')]);
    push([text('a', [3, '!'])]);
    push([text('a', [4, '?'])]);
    queue.next();
    queue.batch(batch(logged([text('a', ['...', 3, '!'])], { own: true, seq: 1 })));
    expect(onMismatch).toHaveBeenCalledTimes(1);
    expect(texts()).toEqual(['...one!?']);
  });
});

describe('a refused edit', () => {
  /** One edit out that puts in a block, one waiting that types in it, one that types elsewhere. */
  const three = () => {
    const all = setup([p('a', 'one'), p('b', 'two')]);
    all.push([text('a', [3, ' more']), { op: 'split', id: 'a', at: 4, block: { id: 'n', type: 'paragraph' } }]);
    all.push([text('n', [4, ' words'])]);
    all.push([text('b', [3, '!'])]);
    all.queue.next();
    return all;
  };

  it.each(['gone', 'changed', 'too_big', 'too_long', 'no_tab', 'whatever comes next'])('%s: it goes, with what was typed in it', (code) => {
    const { queue, onDrop, texts } = three();
    expect(queue.refused(1, code)).toBe('next');
    // What was typed in the part split off is back where it was split.
    expect(texts()).toEqual(['one words', 'two!']);
    expect(onDrop.mock.calls.map(([d]) => [d.code, d.text])).toEqual([[code, ' more']]);
    expect(queue.next()).toMatchObject({ seq: 2, ops: [{ ...text('a', [3, ' words']), tab: 't' }] });
    queue.refused(2, code);
    expect(queue.next()).toMatchObject({ seq: 3, ops: [text('b', [3, '!'])] });
  });

  it('takes along what was typed in a block it had put in', () => {
    const { queue, push, onDrop, texts } = setup([p('a', 'one')]);
    push([{ op: 'insert', position: { after: 'a' }, blocks: [p('n', 'new')] }]);
    push([text('n', [3, ' words'])]);
    queue.next();
    queue.refused(1, 'too_big');
    expect(texts()).toEqual(['one']);
    expect(onDrop.mock.calls.map(([d]) => [d.code, d.text])).toEqual([['too_big', 'new'], ['gone', ' words']]);
  });

  it.each(['busy', 'access_unavailable', 'rate_limited', 'failed'])('%s: it is sent again as it was', (code) => {
    const { queue, onDrop, texts } = three();
    const wire = queue.out();
    expect(queue.refused(1, code)).toBe('again');
    expect(queue.out()).toBe(wire);
    expect(texts()).toEqual(['one ', 'more words', 'two!']);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('forbidden: everything on its way is given back', () => {
    const { queue, onDrop, texts } = three();
    expect(queue.refused(1, 'forbidden')).toBe('next');
    expect(texts()).toEqual(['one', 'two']);
    expect(onDrop.mock.calls.map(([d]) => d.text)).toEqual([' more', ' words', '!']);
  });

  it('reload: made again on the doc read, and given up the third time the doc is the same', () => {
    const { queue, readAgain, server, texts } = three();
    for (let n = 0; n < 2; n++) {
      expect(queue.refused(1, 'reload')).toBe('reread');
      readAgain(server(), { lastSeq: null });
      expect(texts()).toEqual(['one ', 'more words', 'two!']);
    }
    expect(queue.refused(1, 'reload')).toBe('next');
    expect(texts()).toEqual(['one words', 'two!']);
  });

  it('reload: a doc that keeps changing is no reason to give up', () => {
    const { queue, readAgain, server } = three();
    for (let n = 0; n < 5; n++) {
      expect(queue.refused(1, 'reload')).toBe('reread');
      readAgain({ ...server(), rev: 10 + n }, { lastSeq: null });
      expect(queue.out()).toMatchObject({ seq: 1, baseRev: 10 + n, baseHash: `h${10 + n}` });
    }
  });

  it('bad_op: made again once', () => {
    const { queue, readAgain, server } = three();
    expect(queue.refused(1, 'bad_op')).toBe('reread');
    readAgain(server(), {});
    expect(queue.refused(1, 'bad_op')).toBe('next');
  });

  it('unknown: saved after all when the doc read shows it, else given back', () => {
    const saved = three();
    expect(saved.queue.refused(1, 'unknown')).toBe('reread');
    const done = { ...start([p('a', 'one '), p('n', 'more'), p('b', 'two')]), rev: 9 };
    saved.readAgain(done, { lastSeq: null });
    expect(saved.texts()).toEqual(['one ', 'more words', 'two!']);
    expect(saved.onDrop).not.toHaveBeenCalled();
    const lost = three();
    expect(lost.queue.refused(1, 'unknown')).toBe('reread');
    lost.readAgain({ ...start([p('a', 'one'), p('b', 'two')]), rev: 9 }, { lastSeq: null });
    expect(lost.texts()).toEqual(['one words', 'two!']);
    expect(lost.onDrop.mock.calls.map(([d]) => [d.code, d.text])).toEqual([['unknown', ' more']]);
  });

  it('a change someone else made first is no loss to tell of', async () => {
    const { queue, push, batch, logged, onDrop } = setup([{ id: 'a', type: 'task', done: false, indent: 0, text: 'Tea', by: 'user' }]);
    const answered = new Promise((resolve) => { push([{ op: 'update', id: 'a', set: { done: true } }], { resolve }); });
    queue.next();
    queue.batch(batch(logged([], { set: [{ id: 'a', set: { done: true }, drop: [] }] })));
    expect(queue.refused(1, 'changed')).toBe('next');
    expect(await answered).toBe(null);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('bad_op: a change someone else made first needs no doc read', async () => {
    const { queue, push, batch, logged, onDrop } = setup([{ id: 'a', type: 'task', done: false, indent: 0, text: 'Tea', by: 'user' }]);
    const answered = new Promise((resolve) => { push([{ op: 'update', id: 'a', set: { done: true } }], { resolve }); });
    queue.next();
    queue.batch(batch(logged([], { set: [{ id: 'a', set: { done: true }, drop: [] }] })));
    expect(queue.refused(1, 'bad_op')).toBe('next');
    expect(await answered).toBe(null);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('bad_op: nor is one sent again that the doc read turns out to hold', async () => {
    const box = { id: 'a', type: 'task', done: false, indent: 0, text: 'Tea', by: 'user' };
    const { queue, push, onDrop } = setup([box]);
    const answered = new Promise((resolve) => { push([{ op: 'update', id: 'a', set: { done: true } }], { resolve }); });
    queue.next();
    expect(queue.refused(1, 'bad_op')).toBe('reread');
    queue.reread({ ...start([{ ...box, done: true }]), rev: 9 }, { rev: 9, hash: 'x' }, { lastSeq: null });
    expect(await answered).toBe(null);
    expect([queue.busy(), onDrop.mock.calls.length]).toEqual([false, 0]);
  });

  it('a change of a deleted block is not sent again when its answer is lost', () => {
    const { queue, push, hear } = setup([{ id: 'a', type: 'task', done: false, indent: 0, text: 'Tea' }, p('b', 'two')]);
    push([{ op: 'update', id: 'a', set: { done: true } }]);
    queue.next();
    hear([{ op: 'delete', target: ['a'] }]);
    expect(queue.heldUpTo(null)).toBe('');
  });

  it('a block moved beside one that went stays where it is when that is where it would go', () => {
    const { queue, push, hear, texts, onDrop } = setup([p('a', 'one'), p('b', 'two'), p('c', 'three')]);
    push([{ op: 'move', ids: ['b'], position: { after: 'c' } }]);
    hear([{ op: 'delete', target: ['c'] }]);
    expect(texts()).toEqual(['one', 'two']);
    expect(onDrop).not.toHaveBeenCalled();
    expect(queue.next()).toBe(null);
  });

  it('others deleted its block: nothing of it shows, and nothing more is sent until the answer', () => {
    const { queue, push, hear, onDrop, texts } = setup([p('a', 'one'), p('b', 'two')]);
    push([text('a', ['mine '])]);
    push([text('b', ['!'])]);
    queue.next();
    hear([{ op: 'delete', target: ['a'] }]);
    expect(texts()).toEqual(['!two']);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(queue.next()).toBe(null);
    expect(queue.refused(1, 'busy')).toBe('next');
    expect(queue.next()).toMatchObject({ seq: 2, baseRev: 2 });
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it('whose answer was lost does not hold up the rest', () => {
    const { queue, push, hear } = setup([p('a', 'one'), p('b', 'two')]);
    push([text('a', ['mine '])]);
    push([text('b', ['!'])]);
    queue.next();
    hear([{ op: 'delete', target: ['a'] }]);
    expect(queue.heldUpTo(null)).toBe('');
    expect(queue.next()).toMatchObject({ seq: 2 });
  });

  it('that was saved after all comes as anyone\'s edit does', () => {
    const { queue, push, hear, batch, logged, texts } = setup([p('a', 'one'), p('b', 'two')]);
    push([text('a', ['mine '])]);
    queue.next();
    hear([{ op: 'delete', target: ['a'] }]);
    queue.batch(batch(logged([text('b', ['late '])], { own: true, seq: 1 })));
    expect(texts()).toEqual(['late two']);
    expect(queue.busy()).toBe(false);
  });

  it('a join over a block that came back goes too', () => {
    const { queue, push, onDrop, texts } = setup([p('a', 'one'), p('m', 'middle'), p('b', 'two')]);
    push([{ op: 'delete', target: ['m'] }]);
    push([{ op: 'merge', from: 'b', to: 'a', at: 3, len: 3 }]);
    expect(texts()).toEqual(['onetwo']);
    queue.next();
    queue.refused(1, 'changed');
    expect(texts()).toEqual(['one', 'middle', 'two']);
    expect(onDrop).toHaveBeenCalledTimes(2);
  });

  it('a block put in after one that went goes where that one was', () => {
    const { queue, push, hear, texts } = setup([p('a', 'x'), p('b', 'y'), p('c', 'z')]);
    push([{ op: 'insert', position: { after: 'b' }, blocks: [p('d', 'new')] }]);
    hear([{ op: 'delete', target: ['b'] }]);
    expect(texts()).toEqual(['x', 'new', 'z']);
    expect(queue.next().ops[0].position).toEqual({ after: 'a' });
  });

  it('one part of which has no place any more takes the other parts out from under the rest', () => {
    const { queue, push, hear, onDrop, texts } = setup([p('a', 'one'), { id: 'b', type: 'callout', tone: 'info', text: 'x' }]);
    push([text('a', ['X'])]);
    queue.next();
    push([text('a', [1, 'Y']), { op: 'text', id: 'b', field: 'title', edit: ['Title'] }, text('a', [2, 'Z'])]);
    push([text('a', [1, { d: 2 }]), text('a', [4, '!'])]);
    expect(texts()[0]).toBe('Xone!');
    hear([], { set: [{ id: 'b', set: { type: 'paragraph' }, drop: ['tone'] }] });
    expect(texts()[0]).toBe('Xone!');
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it('with nothing left to do is no loss', () => {
    const { queue, push, hear, onDrop, texts } = setup([p('a', 'x'), p('b', 'y')]);
    push([{ op: 'delete', target: ['b'] }]);
    queue.next();
    hear([{ op: 'delete', target: ['b'] }]);
    hear([{ op: 'insert', position: { after: 'a' }, blocks: [p('b', 'y')] }]);
    expect(queue.refused(1, 'changed')).toBe('next');
    expect([texts(), queue.busy()]).toEqual([['x', 'y'], false]);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('a title goes with its callout, and does not come back with another one', () => {
    const { push, queue, onDrop } = setup([{ id: 'a', type: 'callout', tone: 'info', title: 'Old', text: 'x' }]);
    push([{ op: 'update', id: 'a', set: { type: 'paragraph' } }]);
    expect('title' in queue.view().tabs[0].blocks[0]).toBe(false);
    push([{ op: 'update', id: 'a', set: { type: 'callout' } }]);
    push([{ op: 'text', id: 'a', field: 'title', edit: ['New'] }]);
    expect(queue.view().tabs[0].blocks[0].title).toBe('New');
    queue.next();
    queue.refused(1, 'invalid');
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ item: expect.objectContaining({ ops: [{ op: 'update', id: 'a', set: { type: 'paragraph' } }] }) }));
  });

  it('that made a block a callout takes along the title typed in it, and gives it back', () => {
    const { queue, push, onDrop } = setup([p('a', 'x')]);
    push([{ op: 'update', id: 'a', set: { type: 'callout' } }]);
    queue.next();
    push([{ op: 'text', id: 'a', field: 'title', edit: ['Title'] }]);
    queue.refused(1, 'invalid');
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ text: 'Title' }));
    expect(queue.busy()).toBe(false);
    expect(queue.view().tabs[0].blocks[0]).toEqual(p('a', 'x'));
  });

  it('lines pasted into a line someone typed in go in after it', () => {
    const { queue, push, onDrop } = setup([p('a', '')]);
    push([{ op: 'replace', target: 'a', markdown: 'x\n\ny' }]);
    queue.next();
    expect(queue.refused(1, 'changed')).toBe('next');
    expect(queue.next()).toMatchObject({ seq: 2, ops: [{ op: 'insert', position: { after: 'a' }, markdown: 'x\n\ny' }] });
    expect(onDrop).not.toHaveBeenCalled();
    queue.refused(2, 'changed');
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ text: 'x\n\ny' }));
  });

  it('a tab that went takes the edits in it along, and no others', () => {
    const { queue, push, batch, onDrop } = setup([p('a', 'one')]);
    push([text('a', ['x'])]);
    push([{ op: 'rename_doc', title: 'New' }]);
    queue.batch(batch({ rev: 2, by: 'user', tabs: {}, doc: { title: 'T', theme: null, tabs: [{ id: 'u', title: 'U' }] } }));
    expect(onDrop.mock.calls.map(([d]) => d.code)).toEqual(['gone']);
    expect(queue.view().title).toBe('New');
  });
});

describe('a block made a callout', () => {
  const callout = { op: 'update', id: 'a', set: { type: 'callout' } };
  const title = { op: 'text', id: 'a', field: 'title', edit: ['Title'] };
  const titleOf = (queue) => queue.view().tabs[0].blocks[0].title;

  it('made something else, it has no title for the edits behind it', () => {
    const { after } = runOps(start([{ id: 'a', type: 'callout', title: 'Old', text: 'x' }]), [{ op: 'update', id: 'a', set: { type: 'paragraph' } }], 't');
    expect(after.tabs[0].blocks[0]).toEqual(p('a', 'x'));
  });

  it('keeps the title typed in it while others type elsewhere', () => {
    const { queue, push, hear, onDrop } = setup([p('a', 'x'), p('b', 'y')]);
    push([callout]);
    queue.next();
    push([title]);
    hear([text('b', ['z'])]);
    expect(titleOf(queue)).toBe('Title');
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('and given a title in one edit is saved as such', () => {
    const { queue, push, batch, logged, onMismatch } = setup([p('a', 'x')]);
    push([callout, title]);
    queue.next();
    const done = logged([], { own: true, seq: 1, undo: [], set: [{ id: 'a', set: { type: 'callout', tone: 'info', title: 'Title' }, drop: [] }] });
    expect(queue.batch(batch(done))).toBe('applied');
    expect([titleOf(queue), queue.busy()]).toEqual(['Title', false]);
    expect(onMismatch).not.toHaveBeenCalled();
  });
});

describe('the doc read again', () => {
  const after = (blocks, rev = 5) => ({ ...start(blocks), rev });

  it('carries what is waiting over the difference and sends it again under its number', () => {
    const { queue, push, readAgain, texts } = setup([p('a', 'one two')]);
    push([text('a', [7, '!'])]);
    push([text('a', [8, '?'])]);
    queue.next();
    readAgain(after([p('z', 'new'), p('a', 'one, and two')]), { lastSeq: null });
    expect(texts()).toEqual(['new', 'one, and two!?']);
    expect(queue.out()).toEqual({ seq: 1, baseRev: 5, baseHash: 'h5', tab: 't', ops: [{ ...text('a', [12, '!']), tab: 't' }] });
  });

  it('that already holds the edit takes only the rest over', async () => {
    const { queue, push, readAgain, texts } = setup([p('a', 'one')]);
    const saved = new Promise((resolve) => { push([text('a', [3, '!'])], { resolve }); });
    push([text('a', [4, '?'])]);
    queue.next();
    readAgain(after([p('a', 'so one!')]), { lastSeq: 1 });
    expect(texts()).toEqual(['so one!?']);
    expect((await saved).doc.rev).toBe(5);
    expect(queue.next()).toMatchObject({ seq: 2, baseRev: 5 });
  });

  it('from an older state is taken all the same', () => {
    const { queue, readAgain, texts } = setup([p('a', 'one')]);
    readAgain({ ...start([p('a', 'old')]), rev: 0 });
    expect(texts()).toEqual(['old']);
    expect(queue.state()).toEqual({ rev: 0, hash: 'h0' });
  });

  it('by a server that forgot this editor: found in the text, the edit counts as saved', () => {
    const { queue, push, readAgain, onDrop, texts } = setup([p('a', 'one')]);
    push([text('a', [3, '!'])]);
    queue.next();
    readAgain(after([p('a', 'one!')]), { lastSeq: null, evictedRev: 4 });
    expect(texts()).toEqual(['one!']);
    expect([queue.busy(), onDrop.mock.calls.length]).toEqual([false, 0]);
  });

  it('by a server that forgot this editor: not found, the edit is given back and never sent blind', () => {
    const { queue, push, readAgain, onDrop, texts } = setup([p('a', 'one')]);
    push([text('a', [3, ' more'])]);
    queue.next();
    readAgain(after([p('a', 'other')]), { lastSeq: null, evictedRev: 4 });
    expect(texts()).toEqual(['other']);
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ code: 'unknown', text: ' more' }));
    expect(queue.next()).toBe(null);
  });

  it('that made another kind of the edited block gives the edit back, whatever became of it', () => {
    for (const lastSeq of [1, null]) {
      const { queue, push, readAgain, onDrop } = setup([{ id: 'a', type: 'callout', tone: 'info', text: 'x' }]);
      push([{ op: 'text', id: 'a', field: 'title', edit: ['Title'] }]);
      queue.next();
      readAgain(after([p('a', 'x')], 4), { lastSeq: null });
      readAgain(after([p('a', 'x')]), { lastSeq, evictedRev: 9 });
      expect(onDrop.mock.calls.length + (lastSeq || 0)).toBe(1);
      expect(queue.busy()).toBe(false);
    }
  });

  it('without the edited block gives the edit back at once', () => {
    const { queue, push, readAgain, onDrop } = setup([p('a', 'one'), p('b', 'two')]);
    push([text('a', ['x'])]);
    queue.next();
    readAgain(after([p('b', 'two')]), { lastSeq: null });
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(queue.busy()).toBe(false);
  });
});

describe('undo', () => {
  /** Each of `edits` typed and saved, with its undo. */
  const typeIn = (all, id, edits, undos) => edits.forEach((edit, i) => {
    all.push([text(id, edit)]);
    all.queue.next();
    all.save([{ ...text(id, undos[i]), tab: 't' }]);
  });
  const undo = (all, kind = 'undo', back = []) => {
    const { step } = all.queue.step(kind);
    if (!step) return false;
    all.push(step.ops, { kind, step: step.id });
    all.queue.next();
    all.save(back);
    return true;
  };

  it('takes back three steps in turn around what someone wrote meanwhile', () => {
    const all = setup([p('a', 'x')]);
    typeIn(all, 'a', [[1, '1'], [2, '2'], [3, '3']], [[1, { d: 1 }], [2, { d: 1 }], [3, { d: 1 }]]);
    all.hear([text('a', [2, 'other '])]);
    expect(all.texts()).toEqual(['x1other 23']);
    const seen = [];
    while (undo(all)) seen.push(all.texts()[0]);
    expect(seen).toEqual(['x1other 2', 'x1other ', 'xother ']);
  });

  it('has a redo, until something new is typed', () => {
    const all = setup([p('a', 'x')]);
    typeIn(all, 'a', [[1, '1']], [[1, { d: 1 }]]);
    undo(all, 'undo', [{ ...text('a', [1, '1']), tab: 't' }]);
    expect(undo(all, 'redo', [{ ...text('a', [1, { d: 1 }]), tab: 't' }])).toBe(true);
    expect(all.texts()).toEqual(['x1']);
    undo(all, 'undo', [{ ...text('a', [1, '1']), tab: 't' }]);
    typeIn(all, 'a', [['y']], [[{ d: 1 }]]);
    expect(all.queue.step('redo')).toEqual({ step: null, changed: false });
  });

  it('goes past a step whose text others deleted', () => {
    const all = setup([p('a', 'x')]);
    typeIn(all, 'a', [[1, '1'], [2, '2']], [[1, { d: 1 }], [2, { d: 1 }]]);
    all.hear([text('a', [2, { d: 1 }])]);
    undo(all);
    expect(all.texts()).toEqual(['x']);
  });

  it('a step whose undo the server lost does not shift those before it', () => {
    const all = setup([p('a', 'x')]);
    typeIn(all, 'a', [[1, '1']], [[1, { d: 1 }]]);
    all.push([text('a', ['long '])]);
    all.queue.next();
    all.save();
    undo(all);
    expect(all.texts()).toEqual(['long x']);
  });

  it.each(['the doc is read again', 'the log has it without its undo'])('one saved whose answer was lost is not taken twice: %s', (how) => {
    const all = setup([p('a', 'word rest')]);
    typeIn(all, 'a', [[9, '!'], [{ d: 5 }]], [[9, { d: 1 }], ['word ']]);
    const { step } = all.queue.step('undo');
    all.push(step.ops, { kind: 'undo', step: step.id });
    all.queue.next();
    if (how.startsWith('the log')) all.save();
    else all.readAgain({ ...start([p('a', 'so word rest!')]), rev: 9 }, { lastSeq: 3 });
    const { step: before } = all.queue.step('undo');
    all.push(before.ops, { kind: 'undo', step: before.id });
    expect(all.texts()).toEqual([how.startsWith('the log') ? 'word rest' : 'so word rest']);
  });

  it('of what was typed in a title comes after that of the callout it was in, whatever others type', () => {
    const all = setup([{ id: 'a', type: 'callout', tone: 'info', title: 'Note', text: 'x' }, p('b', 'y')]);
    const say = (ops, undos, extra) => {
      all.push(ops);
      all.queue.next();
      all.queue.batch(all.batch(all.logged(extra ? [] : ops, { own: true, seq: all.queue.out().seq, undo: undos, ...extra })));
    };
    const title = (edit) => ({ op: 'text', tab: 't', id: 'a', field: 'title', edit });
    say([title([4, '!'])], [title([4, { d: 1 }])]);
    say([{ op: 'update', id: 'a', set: { type: 'paragraph' } }],
      [{ op: 'update', tab: 't', id: 'a', set: { type: 'callout', tone: 'info', title: 'Note!' } }],
      { set: [{ id: 'a', set: { type: 'paragraph' }, drop: ['tone', 'title'] }] });
    all.hear([text('b', ['z'])]);
    const { step: back } = all.queue.step('undo');
    all.push(back.ops, { kind: 'undo', step: back.id });
    all.queue.next();
    all.queue.batch(all.batch(all.logged([], { own: true, seq: all.queue.out().seq, undo: [], set: [{ id: 'a', set: back.ops[0].set, drop: [] }] })));
    expect(all.queue.step('undo').step.ops).toEqual([title([4, { d: 1 }])]);
  });

  it('of a deleted block someone brought back already does nothing', () => {
    const all = setup([p('a', 'x'), p('b', 'y')]);
    all.push([{ op: 'merge', from: 'b', to: 'a', at: 1, len: 1 }]);
    all.queue.next();
    all.save([{ op: 'split', tab: 't', id: 'a', at: 1, block: { id: 'b', type: 'paragraph' } }]);
    all.hear([{ op: 'insert', position: { after: 'a' }, blocks: [p('b', 'y')] }]);
    expect(all.queue.step('undo')).toEqual({ step: null, changed: true });
  });

  it('a refused undo is let go, and the one before it still works', () => {
    const all = setup([p('a', 'x')]);
    typeIn(all, 'a', [[1, '1'], [2, '2']], [[1, { d: 1 }], [2, { d: 1 }]]);
    const { step } = all.queue.step('undo');
    all.push(step.ops, { kind: 'undo', step: step.id });
    all.queue.next();
    all.queue.refused(3, 'changed');
    expect(all.onDrop).toHaveBeenCalledWith(expect.objectContaining({ code: 'changed', text: '' }));
    undo(all);
    expect(all.texts()).toEqual(['x2']);
  });

  it('of a box someone else has ticked since does nothing; of one whose text changed it works', () => {
    const task = { id: 'a', type: 'task', done: false, indent: 0, text: 'Tea' };
    const back = [{ op: 'update', tab: 't', id: 'a', set: { done: false } }];
    const ticked = () => {
      const all = setup([task]);
      all.push([{ op: 'update', id: 'a', set: { done: true } }]);
      all.queue.next();
      all.queue.batch(all.batch(all.logged([], { own: true, seq: 1, undo: back, set: [{ id: 'a', set: { done: true }, drop: [] }] })));
      return all;
    };
    const other = ticked();
    other.hear([], { set: [{ id: 'a', set: { done: false }, drop: [] }] });
    expect(other.queue.step('undo')).toEqual({ step: null, changed: true });
    const same = ticked();
    same.hear([text('a', [3, '!'])]);
    expect(same.queue.step('undo').step.ops).toEqual(back);
  });
});

it('the words an edit held are those typed, not the marks around them', () => {
  expect(typedText([
    text('a', [1, 'one', 2, ' two', { d: 3 }]),
    { op: 'split', id: 'a', at: 1, block: { id: 'b', type: 'paragraph' } },
    { op: 'insert', position: 'end', blocks: [p('c', 'three'), { id: 'd', type: 'divider' }] },
    { op: 'update_cell', table: 't', row: 'r', col: 'c', value: 'four' },
    { op: 'delete', target: ['a'] },
    { op: 'update', id: 'e', set: { type: 'callout', tone: 'info' } },
    { op: 'update', id: 'f', set: { caption: 'five', src: 'a.png' } },
    { op: 'update', id: 'g', set: { items: [{ id: 'i', label: 'six', value: '7' }] } },
    { op: 'rename_tab', tab: 't', title: 'eight' },
    { op: 'rename_doc', title: 'nine' },
  ])).toBe('one two\nthree\nfour\nfive\nsix\n7\neight\nnine');
});
