import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_MS, GRACE_MS, TOGETHER_MS, createDocSession, heldSession, joinSession } from './docSession';
import { createWorld } from './docQueue.sim';
import { createBackend } from './fakeDocServer';
import { POLL_MS } from './httpTransport';

const task = (id, text) => ({ id, type: 'task', done: false, indent: 0, text });
const text = (id, edit) => ({ op: 'text', id, field: 'text', edit });
const start = (...blocks) => ({ title: 'T', rev: 0, tabs: [{ id: 't', title: 'T', blocks }] });
const wait = (ms) => vi.advanceTimersByTimeAsync(ms);
const texts = (session) => session.snapshot().doc.tabs[0].blocks.map((b) => b.text);
const type = (session, id, edit) => session.apply([text(id, edit)], { tab: 't' });

function opened(doc = start(task('a', 'one'), task('b', 'two')), status = 'open') {
  const backend = createBackend(doc);
  const editor = backend.newEditor();
  editor.setStatus(status);
  const session = createDocSession(editor.options());
  const page = { changed: vi.fn(), agentWrote: vi.fn(), published: vi.fn(), over: vi.fn() };
  const leave = session.subscribe(page);
  const kinds = () => editor.connection.sent.map((m) => m.type);
  const server = () => backend.server.now().tabs[0].blocks.map((b) => b.text);
  return { backend, editor, session, page, leave, kinds, server };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('over the realtime connection', () => {
  it('opens the doc with its token, and edits go only after the answer', async () => {
    const { editor, session, kinds, server } = opened();
    const saved = type(session, 'a', [3, '!']);
    expect(texts(session)).toEqual(['one!', 'two']);
    expect(session.snapshot().saving).toBe(true);
    expect(kinds()).toEqual(['doc.open']);
    expect(editor.connection.sent[0]).toMatchObject({ doc: 'a', rev: 0, hash: 'h0', token: 'token' });
    await wait(200);
    expect(kinds()).toEqual(['doc.open', 'doc.ops']);
    expect(server()).toEqual(['one!', 'two']);
    expect(session.snapshot().saving).toBe(false);
    expect((await saved).undo).toEqual([{ ...text('a', [3, { d: 1 }]), tab: 't' }]);
    expect(editor.api.joinDoc).not.toHaveBeenCalled();
  });

  it('shows others\' edits, what is being typed sent first, at once', async () => {
    const { backend, session, page } = opened();
    const commit = vi.fn(() => { type(session, 'a', ['my ']); });
    session.fields.add({ commit });
    await wait(100);
    expect(session.fields.together()).toBe(false);
    backend.edit([text('a', [3, ' theirs'])]);
    await wait(30);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(texts(session)).toEqual(['my one theirs', 'two']);
    expect(page.changed).toHaveBeenCalledWith({ atOnce: true });
    expect(session.fields.together()).toBe(true);
    await wait(TOGETHER_MS + 100);
    expect(session.fields.together()).toBe(false);
    expect(commit).toHaveBeenCalledTimes(1); // its own edit coming back sends nothing
  });

  it('tells the pages which way a split block\'s words went', async () => {
    const { backend, session } = opened();
    const moved = vi.fn();
    session.fields.add({ moved });
    await wait(100);
    backend.edit([{ op: 'split', id: 'a', at: 1, block: { id: 'n', type: 'task', done: false, indent: 0 } }]);
    await wait(100);
    const { before, after, steps } = moved.mock.calls[0][0];
    expect([before, after].map((d) => d.tabs[0].blocks.length)).toEqual([2, 3]);
    expect(steps.t[0].split).toBe('a');
  });

  it('is subscribed again with a new token before the subscription ends', async () => {
    const { editor, kinds } = opened();
    await wait(230_000);
    expect(editor.api.joinDoc).not.toHaveBeenCalled();
    await wait(20_000);
    expect(editor.api.joinDoc).toHaveBeenCalledTimes(1);
    expect(kinds()).toEqual(['doc.open', 'doc.open']);
  });

  it('goes on editing while a renewal can\'t be had yet', async () => {
    const { editor, session, server } = opened();
    await wait(230_000);
    editor.offline = true;
    await wait(20_000);
    type(session, 'a', ['x']);
    await wait(200);
    expect(server()[0]).toBe('xone');
    editor.offline = false;
    await wait(20_000);
    expect(editor.connection.sent.at(-1)).toMatchObject({ type: 'doc.open', token: 'token' });
  });

  it('enters again when an edit gets no answer, then starts the connection over', async () => {
    const { editor, session, kinds, server } = opened();
    await wait(100);
    editor.deaf = true;
    type(session, 'a', ['x']);
    await wait(ANSWER_MS + 100);
    expect(kinds()).toEqual(['doc.open', 'doc.ops', 'doc.open']);
    expect(editor.connection.reconnect).not.toHaveBeenCalled();
    await wait(ANSWER_MS + 100);
    expect(editor.connection.reconnect).toHaveBeenCalledTimes(1);
    editor.deaf = false;
    editor.setStatus('reconnecting');
    editor.setStatus('open');
    await wait(300);
    expect(server()[0]).toBe('xone');
    expect(session.snapshot().saving).toBe(false);
  });

  it('sends a very long edit as a request and hears of it once', async () => {
    const { editor, session, server } = opened();
    await wait(100);
    const saved = type(session, 'a', ['é'.repeat(300_000)]);
    await wait(300);
    expect(editor.api.postDocOps).toHaveBeenCalledTimes(1);
    expect(editor.connection.sent.at(-1).type).toBe('doc.open');
    expect(server()[0]).toHaveLength(300_003);
    expect((await saved).doc.tabs[0].blocks[0].text).toHaveLength(300_003);
    type(session, 'a', ['x']);
    await wait(200);
    expect(editor.connection.sent.at(-1).type).toBe('doc.ops');
  });

  it('a second long edit goes too when the first was heard of before its request ended', async () => {
    const { editor, session, server } = opened();
    await wait(100);
    editor.lag = 500;
    type(session, 'a', ['1'.repeat(600_000)]);
    type(session, 'b', ['2'.repeat(600_000)]);
    await wait(5000);
    expect(server().map((t) => t.length)).toEqual([600_003, 600_003]);
    expect(session.snapshot().saving).toBe(false);
  });

  it('passes on what the page and the agent did', async () => {
    const { editor, page } = opened();
    await wait(100);
    editor.say({ type: 'doc.published' });
    editor.say({
      type: 'doc.changes',
      batches: [{ rev: 1, prevHash: 'h0', hash: 'h1', edits: [{ rev: 1, by: 'agent', doc: null, tabs: { t: { steps: [], cells: [], set: [], order: null, touched: ['b'] } } }] }],
    });
    await wait(100);
    expect(page.published).toHaveBeenCalledTimes(1);
    expect(page.agentWrote).toHaveBeenCalledWith(['b']);
  });

  it('sends no edit between reading the doc again and the server\'s answer', async () => {
    const { editor, session, kinds } = opened();
    await wait(100);
    editor.say({ type: 'doc.reload' });
    await wait(20 + 40 + 1); // told, and the doc read
    type(session, 'a', ['x']);
    expect(kinds()).toEqual(['doc.open', 'doc.open']);
    await wait(100);
    expect(kinds()).toEqual(['doc.open', 'doc.open', 'doc.ops']);
  });

  it('a renewal that fails while the subscription lasts is no reason to say the server is away', async () => {
    const { editor, session } = opened();
    await wait(100);
    editor.api.joinDoc.mockRejectedValue(Object.assign(new Error('busy'), { status: 503 }));
    editor.refuse = () => 'busy';
    type(session, 'a', ['x']);
    await wait(241_000);
    expect(editor.api.joinDoc).toHaveBeenCalled();
    expect(session.snapshot()).toMatchObject({ saving: true, offline: false });
  });

  it('ignores the answer to another client\'s doc.open', async () => {
    const { editor, session } = opened();
    await wait(100);
    editor.say({ type: 'doc.opened', clientId: 'other', canEdit: false, expiresIn: 300, lastSeq: null, batches: [] });
    await wait(100);
    expect(session.snapshot().canEdit).toBe(true);
  });

  it('ignores another feature\'s messages, and another doc\'s', async () => {
    const { editor, session } = opened();
    await wait(100);
    editor.say({ type: 'doc.reload', doc: 'other' });
    editor.say({ type: 'chat.token' });
    await wait(100);
    expect(editor.api.fetchDocState).not.toHaveBeenCalled();
    expect(texts(session)).toEqual(['one', 'two']);
  });
});

describe('when the server says no', () => {
  it('reads the doc again and goes on without a new token', async () => {
    const { backend, editor, session, server } = opened();
    await wait(100);
    type(session, 'a', ['x']);
    editor.refuse = () => { editor.refuse = null; return 'reload'; };
    await wait(20);
    backend.edit([text('b', ['y'])]);
    await wait(500);
    expect(editor.api.fetchDocState).toHaveBeenCalledTimes(1);
    expect(editor.api.joinDoc).not.toHaveBeenCalled();
    expect(server()).toEqual(['xone', 'ytwo']);
    expect(texts(session)).toEqual(['xone', 'ytwo']);
  });

  it('waits longer each time while the server is busy, and keeps the number', async () => {
    const { editor, session, server } = opened();
    await wait(100);
    const seqs = [];
    editor.refuse = (edit) => { seqs.push(edit.seq); return seqs.length < 4 ? 'busy' : null; };
    type(session, 'a', ['x']);
    await wait(500);
    expect(seqs).toHaveLength(1);
    await wait(7500);
    expect(seqs).toEqual([1, 1, 1, 1]);
    expect(server()[0]).toBe('xone');
  });

  it('gives back the words of an edit that is refused, until they are taken note of', async () => {
    const { editor, session } = opened();
    await wait(100);
    editor.refuse = () => 'changed';
    type(session, 'a', ['one ']);
    await wait(100);
    type(session, 'b', ['two ']);
    await wait(100);
    expect(session.snapshot().lost).toEqual({ code: 'changed', text: 'one \ntwo ' });
    session.clearLost();
    expect(session.snapshot().lost).toBe(null);
  });

  it('says nothing when a block to join was taken away by someone else', async () => {
    const { backend, session } = opened();
    await wait(100);
    session.apply([{ op: 'merge', from: 'b', to: 'a' }], { tab: 't' });
    backend.edit([{ op: 'delete', target: ['b'] }]);
    await wait(200);
    expect(texts(session)).toEqual(['one']);
    expect(session.snapshot()).toMatchObject({ lost: null, saving: false });
  });

  it('turns read-only when the person may not edit any more', async () => {
    const { editor, session } = opened();
    await wait(100);
    editor.refuse = () => 'forbidden';
    type(session, 'a', ['mine ']);
    await wait(100);
    expect(session.snapshot()).toMatchObject({ canEdit: false, lost: { code: 'forbidden', text: 'mine ' } });
    expect(texts(session)).toEqual(['one', 'two']);
  });

  it('turns read-only without a connection too, whatever right they lost', async () => {
    const { editor, session } = opened(undefined, 'disabled');
    await wait(100);
    editor.refuse = () => 'permission_denied';
    type(session, 'a', ['mine ']);
    await wait(200);
    expect(session.snapshot()).toMatchObject({ canEdit: false, lost: { code: 'forbidden', text: 'mine ' } });
  });

  it.each(['expired', 'token'])('%s: opens the doc again with a new token', async (reason) => {
    const { editor, session, server } = opened();
    await wait(100);
    editor.close(reason);
    await wait(200);
    expect(editor.api.joinDoc).toHaveBeenCalledTimes(1);
    type(session, 'a', ['x']);
    await wait(200);
    expect(server()[0]).toBe('xone');
  });

  it.each(['busy', 'failed', 'rate_limited'])('%s: opens the doc again after a pause', async (reason) => {
    const { editor } = opened();
    await wait(100);
    editor.close(reason);
    await wait(500);
    expect(editor.api.joinDoc).not.toHaveBeenCalled();
    await wait(700);
    expect(editor.api.joinDoc).toHaveBeenCalledTimes(1);
  });

  it.each(['too_many', 'bad_message', 'something new'])('%s: goes on with plain requests', async (reason) => {
    const { editor, session, server } = opened();
    await wait(100);
    editor.close(reason);
    await wait(100);
    type(session, 'a', ['x']);
    await wait(200);
    expect(editor.api.postDocOps).toHaveBeenCalledTimes(1);
    expect(server()[0]).toBe('xone');
  });

  it('is over where the server knows nothing of editing together any more', async () => {
    const old = opened();
    await wait(100);
    old.editor.api.joinDoc.mockRejectedValue(Object.assign(new Error('no such route'), { status: 404 }));
    old.editor.close('expired');
    await wait(100);
    expect(old.page.over).toHaveBeenCalledTimes(1);
    const older = opened();
    await wait(100);
    older.editor.api.fetchDocState.mockResolvedValue({ doc: { ...start(task('a', 'one')), rev: 1 } });
    older.editor.say({ type: 'doc.reload' });
    await wait(100);
    expect(older.page.over).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the server is an older one', (api) => api.mockResolvedValue({ doc: { ...start(task('a', 'one'), task('b', 'two')), rev: 1 } }), 'unknown'],
    ['the doc is no longer theirs', (api) => api.mockRejectedValue(Object.assign(new Error('no'), { status: 403 })), 'forbidden'],
    ['the doc is gone', (api) => api.mockRejectedValue(Object.assign(new Error('no'), { status: 404 })), 'no_doc'],
  ])('gives back what was typed and not saved when it ends since %s', async (_why, answer, code) => {
    const { editor, session, page } = opened();
    await wait(100);
    editor.refuse = () => 'busy';
    const edits = [type(session, 'a', ['some ']), type(session, 'b', ['more '])];
    answer(editor.api.fetchDocState);
    editor.say({ type: 'doc.reload' });
    await wait(100);
    expect(page.over).toHaveBeenCalledTimes(1);
    expect(await Promise.all(edits)).toEqual([null, null]);
    expect(session.snapshot()).toMatchObject({ saving: false, lost: { code, text: 'some \nmore ' } });
    expect(page.changed).toHaveBeenCalled();
  });

  it('an edit an older server turns out to hold is not given back', async () => {
    const { editor, session, page } = opened();
    await wait(100);
    editor.refuse = () => 'busy';
    type(session, 'a', ['some ']);
    editor.api.fetchDocState.mockResolvedValue({ doc: { ...start(task('a', 'some one'), task('b', 'two')), rev: 1 } });
    editor.say({ type: 'doc.reload' });
    await wait(100);
    expect(page.over).toHaveBeenCalledTimes(1);
    expect(session.snapshot().lost).toBe(null);
  });

  it.each(['reconnecting', 'open', 'closed'])('what waits when it is stopped goes out whatever becomes of the connection (%s)', async (status) => {
    const { editor, session, page, server } = opened();
    await wait(100);
    for (const c of ['1', '2', '3']) type(session, 'a', [c]);
    editor.close('off'); // one replica; the requests reach another, not stopped yet
    await wait(90);
    expect(page.over).not.toHaveBeenCalled();
    if (status === 'open') editor.setStatus('reconnecting');
    if (status === 'closed') editor.close('failed');
    else editor.setStatus(status);
    await wait(2000);
    expect(server()[0]).toBe('321one');
    expect(page.over).toHaveBeenCalledTimes(1);
  });

  it('a refusal with no words in it goes once a later edit is saved', async () => {
    const { editor, session } = opened();
    await wait(100);
    editor.refuse = () => { editor.refuse = null; return 'changed'; };
    type(session, 'a', [{ d: 1 }]);
    await wait(500);
    expect(session.snapshot().lost).toEqual({ code: 'changed', text: '' });
    type(session, 'a', ['x']);
    await wait(500);
    expect(session.snapshot().lost).toBe(null);
  });

  it('says the server is away only until it answers a read', async () => {
    const { editor, session } = opened();
    await wait(100);
    editor.refuse = () => 'busy';
    type(session, 'a', ['x']);
    editor.offline = true;
    editor.say({ type: 'doc.reload' });
    await wait(500);
    expect(session.snapshot().offline).toBe(true);
    editor.offline = false;
    editor.api.joinDoc.mockImplementation(() => new Promise(() => {}));
    editor.setStatus('connecting');
    await wait(1500);
    expect(session.snapshot()).toMatchObject({ saving: true, offline: false });
  });

  it('is over once the doc is gone', async () => {
    const { backend, editor, page } = opened();
    await wait(100);
    backend.gone = true;
    editor.close('gone');
    await wait(200);
    expect(page.over).toHaveBeenCalledTimes(1);
  });
});

describe('without the connection', () => {
  it('edits and hears of others over plain requests after a short wait', async () => {
    const { backend, editor, session, server } = opened(undefined, 'connecting');
    type(session, 'a', ['x']);
    await wait(GRACE_MS - 100);
    expect(editor.api.fetchDocChanges).not.toHaveBeenCalled();
    await wait(400);
    expect(server()[0]).toBe('xone');
    backend.edit([text('b', ['y'])]);
    await wait(300);
    expect(texts(session)).toEqual(['xone', 'ytwo']);
    expect(session.snapshot().saving).toBe(false);
  });

  it('stays with the connection when it opens within that wait', async () => {
    const { editor } = opened(undefined, 'connecting');
    await wait(1000);
    editor.setStatus('open');
    await wait(GRACE_MS + 1000);
    expect(editor.api.fetchDocChanges).not.toHaveBeenCalled();
  });

  it('a long wait to enter again over the connection holds nothing up here', async () => {
    const { editor, session, server } = opened();
    await wait(100);
    for (let i = 0; i < 6; i++) {
      editor.close('busy');
      await wait(100);
    }
    editor.api.joinDoc.mockRejectedValue(Object.assign(new Error('busy'), { status: 503 }));
    await wait(20_000);
    editor.setStatus('disabled');
    type(session, 'a', ['x']);
    await wait(500);
    expect(server()[0]).toBe('xone');
  });

  it('a refusal does not stop it hearing of others', async () => {
    const { backend, editor, session } = opened(undefined, 'disabled');
    await wait(100);
    editor.refuse = () => { editor.refuse = null; return 'changed'; };
    type(session, 'a', ['no ']);
    await wait(25); // told of while the edit is on its way
    backend.edit([text('b', ['y'])]);
    await wait(500);
    expect(texts(session)).toEqual(['one', 'ytwo']);
    editor.mute = true;
    editor.refuse = () => { editor.refuse = null; return 'changed'; };
    type(session, 'a', ['no ']);
    await wait(500);
    backend.edit([text('b', ['z'])]);
    await wait(POLL_MS + 500);
    expect(texts(session)).toEqual(['one', 'zytwo']);
  });

  it('finds a change nobody told of', async () => {
    const { backend, editor, session } = opened(undefined, 'disabled');
    await wait(100);
    editor.mute = true;
    backend.edit([text('b', ['y'])]);
    await wait(1000);
    expect(texts(session)[1]).toBe('two');
    await wait(POLL_MS);
    expect(texts(session)[1]).toBe('ytwo');
  });

  it('starts there at once where there is no such connection', async () => {
    const { editor } = opened(undefined, 'disabled');
    await wait(100);
    expect(editor.api.fetchDocChanges).toHaveBeenCalledTimes(1);
  });

  it('a short break changes nothing; a longer one doesn\'t send an edit twice', async () => {
    const { editor, session, server } = opened();
    await wait(100);
    type(session, 'a', ['x']);
    await wait(25); // saved, its answer on the way
    editor.setStatus('reconnecting');
    await wait(1000);
    editor.setStatus('open');
    await wait(300);
    expect(editor.api.postDocOps).not.toHaveBeenCalled();
    type(session, 'a', ['y']);
    await wait(25);
    editor.setStatus('reconnecting');
    await wait(GRACE_MS + 500);
    expect(server()[0]).toBe('yxone');
    expect(texts(session)[0]).toBe('yxone');
    expect(session.snapshot().saving).toBe(false);
    editor.setStatus('open');
    await wait(300);
    type(session, 'a', ['z']);
    await wait(200);
    expect(editor.connection.sent.at(-1).type).toBe('doc.ops');
    expect(server()[0]).toBe('zyxone');
  });

  it('keeps edits while nothing can be reached, says so, and sends them after', async () => {
    const { editor, session, server } = opened(undefined, 'disabled');
    await wait(100);
    editor.offline = true;
    type(session, 'a', ['x']);
    await wait(5000);
    expect(session.snapshot()).toMatchObject({ offline: true, saving: true });
    editor.offline = false;
    await wait(10_000);
    expect(session.snapshot()).toMatchObject({ offline: false, saving: false });
    expect(server()[0]).toBe('xone');
  });

  it('takes a refusal as over the connection, undo and all', async () => {
    const { editor, session, server } = opened(undefined, 'disabled');
    await wait(100);
    editor.refuse = () => { editor.refuse = null; return 'changed'; };
    type(session, 'a', ['no ']);
    await wait(200);
    expect(session.snapshot().lost).toEqual({ code: 'changed', text: 'no ' });
    type(session, 'a', ['yes ']);
    await wait(200);
    expect(server()[0]).toBe('yes one');
    const done = session.step('undo');
    await wait(200);
    expect(await done).toBe('done');
    expect(server()[0]).toBe('one');
  });
});

describe('its life', () => {
  it('sends what waits one by one when the server stops editing together, then is over', async () => {
    const { backend, editor, session, page, server } = opened();
    await wait(100);
    editor.refuse = () => 'busy';
    type(session, 'a', ['1']);
    type(session, 'b', ['2']);
    type(session, 'b', ['3']);
    await wait(100);
    editor.refuse = null;
    backend.coedit = false;
    editor.close('off');
    await wait(2000);
    expect(server()).toEqual(['1one', '32two']);
    expect(page.over).toHaveBeenCalledTimes(1);
    expect(session.snapshot()).toMatchObject({ saving: false, lost: null });
  });

  it('is over at once with nothing waiting', async () => {
    const { backend, page } = opened(undefined, 'disabled');
    backend.coedit = false;
    await wait(100);
    expect(page.over).toHaveBeenCalledTimes(1);
  });

  it('is one for all the pages of a doc, and ends when the last has left and all is sent', async () => {
    const backend = createBackend(start(task('a', 'one')));
    const editor = backend.newEditor();
    const session = joinSession(editor.options());
    expect(joinSession(editor.options())).toBe(session);
    const leave = [session.subscribe({}), session.subscribe({})];
    await wait(100);
    leave[0]();
    type(session, 'a', ['x']);
    leave[1]();
    expect(heldSession('a')).toBe(session);
    await wait(100);
    expect(backend.server.now().tabs[0].blocks[0].text).toBe('xone');
    expect(heldSession('a')).toBe(null);
    expect(editor.connection.sent.at(-1).type).toBe('doc.close');
    expect(await session.apply([text('a', ['late'])], { tab: 't' })).toBe(null);
  });

  it('Cmd+Z pressed again before the answer takes back the step before, not the same one twice', async () => {
    const { session, server } = opened(start(task('a', 'old text here')));
    await wait(100);
    type(session, 'a', ['first ']);
    await wait(200);
    type(session, 'a', ['second ']);
    const undone = [session.step('undo'), session.step('undo'), session.step('undo')];
    await wait(2000);
    expect(await Promise.all(undone)).toEqual(['done', 'done', 'none']);
    expect(server()).toEqual(['old text here']);
  });

  it('undoes one step at a time once all is sent, and leaves a refused one where it was', async () => {
    const { session, server } = opened();
    await wait(100);
    type(session, 'a', ['1']);
    type(session, 'a', ['2']);
    const undone = session.step('undo');
    await wait(500);
    expect(await undone).toBe('done');
    expect(server()[0]).toBe('1one');
    expect(await session.step('undo', () => true)).toBe('locked');
    const next = session.step('undo');
    await wait(200);
    expect([await next, server()[0]]).toEqual(['done', 'one']);
    expect(await session.step('undo')).toBe('none');
  });
});

it('several people, both ways, breaks and all, end with one doc and every word in it', async () => {
  for (let seed = 0; seed < 40; seed++) {
    const world = createWorld(seed);
    const backend = createBackend(start(task('a', ''), task('b', '')), { delay: () => 1 + world.rnd(150) });
    const people = [0, 1, 2].map(() => {
      const editor = backend.newEditor();
      const session = createDocSession(editor.options());
      session.subscribe({});
      return { editor, session };
    });
    let typed = '';
    for (let n = 0; n < 60; n++) {
      const { editor, session } = people[world.rnd(3)];
      const what = world.rnd(20);
      if (what === 0) editor.setStatus(['open', 'reconnecting', 'disabled'][world.rnd(3)]);
      else if (what === 1) editor.offline = !editor.offline;
      else {
        const { blocks } = session.snapshot().doc.tabs[0];
        const at = blocks[world.rnd(blocks.length)];
        const chars = [...at.text];
        const place = world.rnd(chars.length + 1);
        const words = world.typed(1, 2);
        typed += words;
        chars.splice(place, 0, words);
        const ops = [{ op: 'update', id: at.id, set: { text: chars.join('') } }];
        if (what < 6) {
          const [before, after] = [chars.slice(0, place).join(''), chars.slice(place).join('')];
          ops.push({ op: 'split', id: at.id, before, after, block: { id: `n${n}`, type: 'task', done: false, indent: 0 } });
        }
        session.apply(ops, { tab: 't' });
      }
      await wait(world.rnd(400));
    }
    people.forEach(({ editor }) => { editor.offline = false; editor.setStatus('open'); });
    await wait(60_000);
    const said = (doc) => doc.tabs[0].blocks.map((b) => [b.id, b.text]);
    const want = said(backend.server.now());
    for (const { session } of people) {
      expect(said(session.snapshot().doc), `seed ${seed}`).toEqual(want);
      expect(session.snapshot(), `seed ${seed}`).toMatchObject({ saving: false, lost: null });
    }
    expect([...want.map(([, t]) => t).join('')].sort().join('')).toBe([...typed].sort().join(''));
    vi.clearAllTimers();
  }
});

it('an input method composes only while the text it does so in is on the page', () => {
  const { session: { fields } } = opened();
  const settle = vi.fn();
  fields.add({ settle });
  const leaf = document.body.appendChild(document.createElement('p'));
  fields.setComposing(leaf);
  expect(fields.composing()).toBe(true);
  leaf.remove(); // someone deleted its block: no compositionend comes
  expect(fields.composing()).toBe(false);
  document.body.append(leaf);
  fields.setComposing(null);
  expect([fields.composing(), settle.mock.calls.length]).toEqual([false, 1]);
  leaf.remove();
});
