// A model server and several editors for docQueue's tests: messages, batches
// and answers arrive late, get lost or come in any order, and whatever is typed
// is unique, so lost and doubled text show.
import { createDocQueue } from './docQueue';
import { applyOps, carry, runOps } from './lateOps';
import { invertSteps, runSteps, toOp } from './steps';
import { diffText } from './textEdit';

const blockIn = (doc, id) => doc.tabs.flatMap((t) => t.blocks).find((b) => b.id === id);

/** The properties of a block that aren't text it is typed in, and change with its type. */
const PROPS = ['type', 'done', 'indent', 'tone', 'title'];

/** What became of the properties of `blocks` in `after`, as the log has it. */
function propsSet(blocks, after) {
  const was = new Map(blocks.map((b) => [b.id, b]));
  return after.flatMap((b) => {
    const changed = PROPS.filter((name) => (was.get(b.id)[name] ?? null) !== (b[name] ?? null));
    const set = Object.fromEntries(changed.filter((name) => name in b).map((name) => [name, b[name]]));
    return changed.length ? [{ id: b.id, set, drop: changed.filter((name) => !(name in b)) }] : [];
  });
}

/** The ops that take `steps` back, as the server answers them. */
function undoOps(tab, steps) {
  return invertSteps(tab, steps).map((s) => {
    if ('rm' in s) return { op: 'delete', tab: tab.id, target: [s.rm] };
    if ('add' in s) return { op: 'insert', tab: tab.id, position: s.after === null ? 'start' : { after: s.after }, blocks: [s.block] };
    return { ...toOp(s), tab: tab.id };
  });
}

/** The server: `docs[rev]` is each state, `log[rev]` the batch that led to it. */
export function createServer(doc) {
  const server = {
    docs: [doc],
    log: [null],
    applied: new Map(),
    /** Letters of titles typed while someone else took away their callout, joined it to the block above, or made it something else. */
    dropped: new Set(),
    now: () => server.docs.at(-1),
    rev: () => server.docs.length - 1,
    hash: (rev) => `h${rev}`,
    /** An edit of `client`'s: null when it is in the doc now, else the code it is refused with. */
    take(client, { seq, baseRev, tab = 't', ops }) {
      if ((server.applied.get(client) ?? 0) >= seq) return null;
      let item = { ops, tab };
      let code = null;
      for (let rev = baseRev + 1; rev < server.docs.length && !code; rev++) {
        const [{ steps }] = Object.values(server.log[rev].edits[0].tabs);
        [item] = carry(server.docs[rev - 1], [item], { t: steps }, (_item, why) => { code = why; });
      }
      if (code) return code;
      const before = server.now();
      const after = applyOps(before, item.ops, { tab });
      if (!after) return 'gone';
      const { steps: { t: steps = [] } } = runOps(before, item.ops, tab);
      const stepped = runSteps(before.tabs[0], steps);
      const set = propsSet(stepped.blocks, after.tabs[0].blocks);
      const old = (id) => stepped.blocks.find((b) => b.id === id);
      const titles = [
        ...set.filter(({ drop }) => drop.includes('title')).map(({ id }) => old(id).title),
        ...steps.flatMap((s, i) => {
          const went = s.merge ?? s.rm;
          return went ? [runSteps(before.tabs[0], steps.slice(0, i)).blocks.find((b) => b.id === went).title || ''] : [];
        }),
      ];
      titles.forEach((title) => [...title].forEach((c) => server.dropped.add(c)));
      server.applied.set(client, seq);
      server.docs.push(after);
      server.log.push({
        rev: server.rev(), prevHash: server.hash(server.rev() - 1), hash: server.hash(server.rev()),
        edits: [{
          rev: server.rev(), by: 'user', doc: null, client, seq,
          undo: [
            ...set.filter(({ id }) => blockIn(before, id))
              .map(({ id, set: put, drop }) => ({
                op: 'update', tab, id,
                set: Object.fromEntries([...Object.keys(put), ...drop].map((name) => [name, old(id)[name] ?? null])),
              })),
            ...undoOps(before.tabs[0], steps),
          ],
          tabs: { t: { steps, cells: [], set, order: after.tabs[0].blocks.map((b) => b.id), touched: [] } },
        }],
      });
      return null;
    },
    /** Batch `rev` as `client` hears it; `undo: false`: from the log alone, as after a reconnect. */
    told(rev, client, { undo = true } = {}) {
      const { edits: [{ client: by, seq, undo: back, ...edit }], ...batch } = server.log[rev];
      return { ...batch, edits: [by === client ? { ...edit, own: true, seq, ...(undo ? { undo: back } : {}) } : edit] };
    },
  };
  return server;
}

/** What the runs by chance draw from: ids and characters no one uses twice. */
export function createWorld(seed) {
  let state = seed + 1;
  let code = 0x4e00;
  let id = 0;
  const rnd = (below) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 12), 0x297a2d39);
    return ((x ^ (x >>> 15)) >>> 0) % below;
  };
  const typed = (least, most) => Array.from({ length: least + rnd(most - least + 1) }, () => {
    code += 1;
    if (code === 0xd800) code = 0x10000; // past the surrogates, and so two units each from here
    return String.fromCodePoint(code);
  }).join('');
  const block = (text) => {
    id += 1;
    return { id: `b${id}`, type: 'task', done: false, indent: 0, text };
  };

  /** One to three ops of someone who sees `doc`; what they delete goes to `gone`. */
  function message(doc, gone, { deletes }) {
    const ops = [];
    let now = doc;
    for (let n = [1, 1, 1, 2, 3][rnd(5)]; n > 0; n--) {
      const { blocks } = now.tabs[0];
      if (!blocks.length) break;
      const i = rnd(blocks.length);
      const { id: at, type } = blocks[i];
      const field = type === 'callout' && rnd(3) === 0 ? 'title' : 'text';
      const text = blocks[i][field] || '';
      const chars = [...text];
      const what = rnd(100);
      let op = null;
      if (what < 40) {
        const place = rnd(chars.length + 1);
        op = { op: 'text', id: at, field, edit: diffText(text, [...chars.slice(0, place), typed(1, 3), ...chars.slice(place)].join('')) };
      } else if (what < 55 && chars.length) {
        const place = rnd(chars.length);
        const cut = chars.splice(place, 1 + rnd(3));
        cut.forEach((c) => gone.add(c));
        op = { op: 'text', id: at, field, edit: diffText(text, chars.join('')) };
      } else if (what < 70) {
        if (field === 'title') continue;
        const { text: _text, ...rest } = block('');
        op = { op: 'split', id: at, at: rnd(chars.length + 1), block: rest };
      } else if (what < 82 && i) {
        // The editor joins no callout that has a title.
        if (field === 'title' || blocks[i].title) continue;
        op = { op: 'merge', from: at, to: blocks[i - 1].id, at: [...blocks[i - 1].text].length, len: chars.length };
      } else if (what < 85) {
        if (type === 'task') op = { op: 'update', id: at, set: { done: !blocks[i].done } };
      } else if (what < 88) {
        // A person who changes what kind of block it is does nothing else in that edit.
        if (ops.length) continue;
        n = 1;
        op = { op: 'update', id: at, set: { type: type === 'task' ? 'callout' : 'task' } };
        [...(blocks[i].title || '')].forEach((c) => gone.add(c));
      } else if (what < 94) op = { op: 'insert', position: i ? { after: at } : 'start', blocks: [block(typed(0, 2))] };
      else if (deletes && blocks.length > 1) {
        [...blocks[i].text, ...(blocks[i].title || '')].forEach((c) => gone.add(c));
        op = { op: 'delete', target: [at] };
      }
      if (!op) continue;
      now = applyOps(now, [op], { tab: 't' });
      ops.push(op);
    }
    return ops;
  }
  return { rnd, typed, block, message };
}

const lettersOf = (doc) => doc.tabs[0].blocks.flatMap((b) => [...(b.title || ''), ...b.text]);
const seen = (doc) => JSON.stringify(doc.tabs[0].blocks.map((b) => [b.id, b.type, b.title || '', b.text, b.done]));

/**
 * One run: `people` editors over one server, `acts` messages. `deletes`: blocks
 * are deleted, so edits are refused; `breaks`: answers are lost and docs read
 * again; `undos`: people take their steps back. Answers what went wrong.
 */
export function simulate(seed, { people = 3, acts = 24, deletes = true, breaks = false, undos = false } = {}) {
  const world = createWorld(seed);
  const { rnd } = world;
  const start = { title: 'T', rev: 0, tabs: [{ id: 't', title: 'T', blocks: Array.from({ length: 3 }, () => world.block(world.typed(0, 6))) }] };
  const server = createServer(start);
  const wrong = new Set();
  const typed = new Set(lettersOf(start));
  const gone = new Set();
  let refusals = 0;

  const editors = Array.from({ length: people }, (_, n) => {
    const name = `c${n}`;
    const inbox = [];
    const queue = createDocQueue({
      doc: start,
      state: { rev: 0, hash: 'h0' },
      onDrop: ({ item }) => {
        for (const op of item.ops) {
          if (op.op === 'text') op.edit.forEach((part) => typeof part === 'string' && [...part].forEach((c) => gone.add(c)));
          if (op.op === 'insert') op.blocks.forEach((b) => [...b.text].forEach((c) => gone.add(c)));
        }
      },
      onMismatch: () => wrong.add('the rules gave two different docs'),
    });
    return { name, queue, inbox, heard: 0 };
  });
  const wires = [];

  const send = (editor, wire) => wires.push({ editor, wire: structuredClone(wire) });
  const readAgain = ({ name, queue }) => {
    queue.reread(server.now(), { rev: server.rev(), hash: server.hash(server.rev()) }, { lastSeq: server.applied.get(name) ?? null });
  };
  /** The connection was lost: what was under way to the editor is gone, and it enters again. */
  const enterAgain = (editor) => {
    editor.inbox.length = 0;
    const { queue, name } = editor;
    if (rnd(2)) readAgain(editor);
    else for (let rev = queue.state().rev + 1; rev <= server.rev(); rev++) queue.batch(server.told(rev, name, { undo: false }));
    editor.heard = server.rev();
    const next = queue.heldUpTo(server.applied.get(name) ?? null);
    if (next === 'reread') wrong.add('its own edit never came');
    if (next === 'again') send(editor, queue.out());
  };
  const deliver = (editor) => {
    const got = editor.inbox.shift();
    const { queue } = editor;
    if (got.batch) {
      const before = seen(queue.view());
      const own = got.batch.edits[0].own && queue.out()?.seq === got.batch.edits[0].seq;
      const done = queue.batch(got.batch);
      if (done === 'reread') wrong.add('a batch out of line');
      // An edit made again from a doc read again may differ from the copy of it that is saved.
      if (own && !breaks && seen(queue.view()) !== before) wrong.add('its own edit moved the page');
      return;
    }
    if (queue.refused(got.seq, got.code) === 'reread') wrong.add('the model never asks for a reread');
  };
  const serve = () => {
    const [{ editor, wire }] = wires.splice(rnd(wires.length), 1);
    const code = server.take(editor.name, wire);
    if (code) {
      refusals += 1;
      editor.inbox.push({ seq: wire.seq, code });
    }
    for (const to of editors) {
      while (to.heard < server.rev()) {
        to.heard += 1;
        to.inbox.push({ batch: server.told(to.heard, to.name) });
      }
    }
  };
  const act = ({ queue }) => {
    if (undos && rnd(2) === 0) {
      const kind = rnd(3) ? 'undo' : 'redo';
      const { step } = queue.busy() ? { step: null } : queue.step(kind);
      if (!step) return;
      // What an undo takes away is not lost, nor is what a redo brings back doubled.
      lettersOf(queue.view()).forEach((c) => gone.add(c));
      queue.push(step.ops, { kind, step: step.id });
      return;
    }
    const ops = world.message(queue.view(), gone, { deletes });
    if (!ops.length) return;
    queue.push(ops, { tab: 't' });
    lettersOf(queue.view()).forEach((c) => typed.add(c));
  };

  let left = acts;
  for (let turn = 0; turn < 20_000; turn++) {
    if (!left && !wires.length && editors.every((e) => !e.inbox.length && !e.queue.busy())) break;
    const editor = editors[rnd(people)];
    const what = rnd(100);
    if (left && what < 35) {
      left -= 1;
      act(editor);
    } else if (what < 55) {
      const wire = editor.queue.next();
      if (wire) send(editor, wire);
    } else if (what < 75 && wires.length) serve();
    else if (breaks && what < 85) enterAgain(editor);
    else if (editor.inbox.length) deliver(editor);
  }

  if (editors.some((e) => e.queue.busy())) wrong.add('an edit is stuck');
  const letters = lettersOf(server.now());
  if (new Set(letters).size !== letters.length) wrong.add('text came twice');
  const here = new Set(letters);
  if ([...typed].some((c) => !here.has(c) && !gone.has(c) && !server.dropped.has(c))) wrong.add('text was lost');
  for (const { queue } of editors) if (seen(queue.view()) !== seen(server.now())) wrong.add('two people see different docs');
  return { wrong: [...wrong], refusals };
}
