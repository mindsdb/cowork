// useDoc against a fake transport: the write queue, rebasing other writers'
// changes under queued edits, and what happens when answers come back late.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AGENT_ACTIVE_MS, ASK_AGAIN_MS, useDoc } from './useDoc';
import { createBackend } from './coedit/fakeDocServer';
import { asEdits } from './coedit/editorOps';

const doc = (id, rev, blocks = [{ id: 'b_1', type: 'paragraph', text: 'One' }]) => ({
  schema: 'cowork.doc/1', id, title: id, rev, tabs: [{ id: 't_1', title: id, blocks }],
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Each fetch/post waits until the test answers it; the stream is driven by hand. */
function fakeTransport() {
  const t = {
    fetches: [],
    posts: [],
    streams: [],
    fetchDoc: vi.fn((_p, artifactId) => {
      const d = deferred();
      t.fetches.push({ artifactId, ...d });
      return d.promise;
    }),
    postDocOps: vi.fn((_p, artifactId, body) => {
      const d = deferred();
      t.posts.push({ artifactId, body, ...d });
      return d.promise;
    }),
    followDoc: vi.fn((_p, artifactId, handlers) => {
      t.streams.push({ artifactId, ...handlers });
      return () => {};
    }),
  };
  return t;
}

const texts = (d) => d?.tabs[0].blocks.map((b) => b.text);
const edit = (id, text) => [{ op: 'update', id, set: { text } }];

async function opened(t, id = 'a', rev = 1, card) {
  const hook = renderHook(({ artifactId }) => useDoc({ projectRef: 'p', artifactId, transport: t }), {
    initialProps: { artifactId: id },
  });
  await act(async () => { t.fetches.at(-1).resolve({ doc: doc(id, rev), capabilities: { canEdit: true }, ...(card && { card }) }); });
  return hook;
}

afterEach(() => { vi.useRealTimers(); });

describe('useDoc writes', () => {
  it('shows an edit at once and sends queued edits one at a time, in order', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    act(() => { result.current.apply(edit('b_1', 'Three'), { tab: 't_1' }); });
    expect(texts(result.current.doc)).toEqual(['Three']);
    expect(result.current.saving).toBe(true);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0].body).toMatchObject({ ops: edit('b_1', 'Two'), tab: 't_1' });

    await act(async () => { t.posts[0].resolve({ doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'Two' }]) }); });
    expect(t.posts).toHaveLength(2);
    expect(texts(result.current.doc)).toEqual(['Three']);
    await act(async () => { t.posts[1].resolve({ doc: doc('a', 3, [{ id: 'b_1', type: 'paragraph', text: 'Three' }]) }); });
    expect(result.current.doc.rev).toBe(3);
    expect(result.current.saving).toBe(false);
  });

  it('makes an edit given as a function on the edits before it, and drops it when it makes nothing', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    const more = (word) => [{ op: 'update', id: 'b_1', set: (b) => (word ? { text: `${b.text} ${word}` } : null) }];
    let dropped;
    act(() => {
      result.current.apply(more('two'), { tab: 't_1' });
      result.current.apply(more('three'), { tab: 't_1' });
      dropped = result.current.apply(more(''), { tab: 't_1' });
    });
    expect(texts(result.current.doc)).toEqual(['One two three']);
    await expect(dropped).resolves.toBeNull();
    expect(t.posts[0].body.ops).toEqual(edit('b_1', 'One two'));
  });

  it('keeps an edit still waiting on top of a change from someone else', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Mine'), { tab: 't_1' }); });
    act(() => {
      t.streams[0].onEvent({
        type: 'doc.updated', by: 'agent', touched: { t_1: ['b_2'] },
        doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'One' }, { id: 'b_2', type: 'paragraph', text: 'Agent' }]),
      });
    });
    expect(texts(result.current.doc)).toEqual(['Mine', 'Agent']);
    expect(result.current.flash).toHaveProperty('b_2');
  });

  it('ignores the stream echo of its own write, not anyone else\'s', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Mine'), { tab: 't_1' }); });
    const { clientId } = t.posts[0].body;
    expect(clientId).toMatch(/^client_/);
    act(() => {
      t.streams[0].onEvent({ type: 'doc.updated', by: 'user', clientId, doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'Echo' }]) });
    });
    expect(texts(result.current.doc)).toEqual(['Mine']);
    act(() => {
      t.streams[0].onEvent({ type: 'doc.updated', by: 'user', clientId: 'client_other', doc: doc('a', 2, [{ id: 'b_9', type: 'paragraph', text: 'Theirs' }]) });
    });
    expect(texts(result.current.doc)).toEqual(['Theirs']);
  });

  it('shows a block once when a copy from the stream already holds the insert still waiting', async () => {
    // Found in review: on the shared page the copy carrying a person's own
    // edit comes back with no client id, before the edit's answer, so the
    // insert was replayed onto a copy that held it (every Enter showed twice).
    const t = fakeTransport();
    const { result } = await opened(t);
    const block = { id: 'b_new', type: 'paragraph', text: '' };
    act(() => { result.current.apply([{ op: 'insert', position: { after: 'b_1' }, blocks: [block] }], { tab: 't_1' }); });
    const ids = () => result.current.doc.tabs[0].blocks.map((b) => b.id);
    expect(ids()).toEqual(['b_1', 'b_new']);
    const holding = doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'One' }, block]);
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'user', doc: holding }); });
    expect(ids()).toEqual(['b_1', 'b_new']);
    await act(async () => { t.posts[0].resolve({ doc: holding }); });
    expect(ids()).toEqual(['b_1', 'b_new']);
  });

  it('keeps a newer copy from the stream over a read that answers late', async () => {
    // Found in review: the read and the stream start together, and an agent
    // section that arrived first vanished under the older read.
    const t = fakeTransport();
    const { result } = renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport: t }));
    const agent = [{ id: 'b_1', type: 'paragraph', text: 'One' }, { id: 'b_2', type: 'paragraph', text: 'Agent' }];
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', touched: { t_1: ['b_2'] }, doc: doc('a', 2, agent) }); });
    await act(async () => { t.fetches[0].resolve({ doc: doc('a', 1), capabilities: { canEdit: true } }); });
    expect(result.current.doc.rev).toBe(2);
    expect(texts(result.current.doc)).toEqual(['One', 'Agent']);
    expect(result.current.status).toBe('ready');
    expect(result.current.capabilities).toEqual({ canEdit: true });
  });

  it('rereads the doc when the stream skipped revisions', async () => {
    const t = fakeTransport();
    await opened(t);
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', gap: true, doc: doc('a', 5) }); });
    expect(t.fetchDoc).toHaveBeenCalledTimes(2);
  });

  it('rereads the doc when it is ready at a newer revision, and only then', async () => {
    const t = fakeTransport();
    renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport: t }));
    // Nothing to compare with yet: the first read is still out.
    act(() => { t.streams[0].onEvent({ type: 'doc.ready', rev: 4 }); });
    expect(t.fetchDoc).toHaveBeenCalledTimes(1);
    await act(async () => { t.fetches[0].resolve({ doc: doc('a', 2) }); });
    act(() => { t.streams[0].onEvent({ type: 'doc.ready', rev: 2 }); });
    expect(t.fetchDoc).toHaveBeenCalledTimes(1);
    act(() => { t.streams[0].onEvent({ type: 'doc.ready', rev: 3 }); });
    expect(t.fetchDoc).toHaveBeenCalledTimes(2);
  });

  it('ignores a stream event that carries no doc', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', rev: 9 }); });
    act(() => { t.streams[0].onEvent({ type: 'doc.deleted', rev: 9 }); });
    expect(result.current.doc.rev).toBe(1);
  });

  it('keeps a newer copy from the stream over a write answer that is older', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Mine'), { tab: 't_1' }); });
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', touched: {}, doc: doc('a', 3, [{ id: 'b_1', type: 'paragraph', text: 'Agent' }]) }); });
    await act(async () => { t.posts[0].resolve({ doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'Mine' }]) }); });
    expect(result.current.doc.rev).toBe(3);
  });

  it('sends nothing for no ops, or before the doc has loaded', async () => {
    const t = fakeTransport();
    const { result } = renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport: t }));
    await expect(result.current.apply(edit('b_1', 'Early'))).resolves.toBeNull();
    await act(async () => { t.fetches[0].resolve({ doc: doc('a', 1) }); });
    await expect(result.current.apply([])).resolves.toBeNull();
    expect(t.posts).toHaveLength(0);
  });

  it('opens nothing without a doc', () => {
    const t = fakeTransport();
    const { result } = renderHook(() => useDoc({ projectRef: 'p', artifactId: null, transport: t }));
    expect(result.current.doc).toBeNull();
    expect(t.fetchDoc).not.toHaveBeenCalled();
    expect(t.followDoc).not.toHaveBeenCalled();
  });

  it('drops only a refused write, and sends what was queued behind it on the doc as it now stands', async () => {
    // Found in review: one refusal dropped every edit queued behind it, so
    // whatever was typed while the refused edit was out was lost too.
    const t = fakeTransport();
    const lead = { id: 'b_1', type: 'paragraph', text: 'One' };
    const { result } = renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport: t }));
    await act(async () => { t.fetches[0].resolve({ doc: doc('a', 1, [lead, { id: 'b_2', type: 'paragraph', text: 'Two' }]) }); });
    let refused;
    let kept;
    let orphaned;
    act(() => { refused = result.current.apply(edit('b_1', 'Refused'), { tab: 't_1' }); });
    act(() => { kept = result.current.apply(edit('b_1', 'Kept'), { tab: 't_1' }); });
    act(() => { orphaned = result.current.apply(edit('b_2', 'Orphaned'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(Object.assign(new Error('no such block'), { status: 422 })); });
    expect(result.current.writeError.message).toBe('no such block');
    await expect(refused).resolves.toBeNull();
    // The rest waits for the reread, and is checked against it.
    expect(t.fetches).toHaveLength(2);
    expect(t.posts).toHaveLength(1);

    // Someone deleted b_2 meanwhile: the edit to it no longer applies.
    await act(async () => { t.fetches[1].resolve({ doc: doc('a', 2, [lead]) }); });
    await expect(orphaned).resolves.toBeNull();
    expect(texts(result.current.doc)).toEqual(['Kept']);
    expect(t.posts).toHaveLength(2);
    expect(t.posts[1].body.ops).toEqual(edit('b_1', 'Kept'));
    await act(async () => { t.posts[1].resolve({ doc: doc('a', 3, [{ ...lead, text: 'Kept' }]) }); });
    await expect(kept).resolves.toMatchObject({ doc: { rev: 3 } });
    expect(t.posts).toHaveLength(2);
    expect(result.current.saving).toBe(false);
    act(() => { result.current.clearWriteError(); });
    expect(result.current.writeError).toBeNull();
  });

  it('keeps an edit only the server can work out behind a refused one', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Refused'), { tab: 't_1' }); });
    act(() => { result.current.apply([{ op: 'insert', position: { after: 'b_1' }, markdown: '- a\n- b' }], { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(Object.assign(new Error('stale'), { status: 409 })); });
    await act(async () => { t.fetches[1].resolve({ doc: doc('a', 2) }); });
    expect(t.posts).toHaveLength(2);
    expect(t.posts[1].body.ops[0]).toMatchObject({ op: 'insert', markdown: '- a\n- b' });
  });
});

describe('useDoc while the server is unreachable', () => {
  it('waits out each retry, however much is typed meanwhile', async () => {
    // Found in review: each commit while offline (one every 450 ms of typing)
    // was sent at once, skipping the wait, and each failure left the previous
    // retry timer running where a reconnect could not cancel it.
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(new TypeError('Failed to fetch')); });
    act(() => { result.current.apply(edit('b_1', 'Three'), { tab: 't_1' }); });
    act(() => { result.current.apply(edit('b_1', 'Four'), { tab: 't_1' }); });
    expect(t.posts).toHaveLength(1);
    expect(texts(result.current.doc)).toEqual(['Four']);
    expect(result.current.writeError).toMatchObject({ code: 'offline' });

    // The stream coming back sends at once, the oldest edit first, and one
    // failure more waits the next, longer, step. An edit whose send got no
    // answer is checked against a fresh read before it goes again.
    act(() => { t.streams[0].onReconnect(); });
    expect(t.posts).toHaveLength(1);
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('a', 1) }); });
    expect(t.posts).toHaveLength(2);
    expect(t.posts[1].body.ops).toEqual(edit('b_1', 'Two'));
    await act(async () => { t.posts[1].reject(new TypeError('Failed to fetch')); });
    const reads = t.fetches.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
    expect(t.fetches).toHaveLength(reads);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('a', 1) }); });
    expect(t.posts).toHaveLength(3);
    await act(async () => { t.posts[2].resolve({ doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'Two' }]) }); });
    expect(t.posts.map((p) => p.body.ops)).toEqual([edit('b_1', 'Two'), edit('b_1', 'Two'), edit('b_1', 'Two'), edit('b_1', 'Three')]);
    expect(result.current.writeError).toBeNull();
  });

  it('does not send again an edit whose answer was lost but which landed', async () => {
    // A connection that drops after the server applied the edit looks the
    // same as one that never reached it: sent blind, an insert lands twice.
    const t = fakeTransport();
    const { result } = await opened(t);
    const insert = [{ op: 'insert', position: 'end', blocks: [{ id: 'b_new00001', type: 'paragraph', text: 'Two' }] }];
    act(() => { result.current.apply(insert, { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(new TypeError('Failed to fetch')); });
    act(() => { t.streams[0].onReconnect(); });
    const landed = doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'One' }, { id: 'b_new00001', type: 'paragraph', text: 'Two' }]);
    await act(async () => { t.fetches.at(-1).resolve({ doc: landed }); });
    expect(t.posts).toHaveLength(1);
    expect(texts(result.current.doc)).toEqual(['One', 'Two']);
    expect(result.current.writeError).toBeNull();
    expect(result.current.saving).toBe(false);
  });

  it('waits again when the read that checks an unanswered edit fails too', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(new TypeError('Failed to fetch')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { t.fetches.at(-1).reject(new TypeError('Failed to fetch')); });
    expect(t.posts).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('a', 1) }); });
    expect(t.posts).toHaveLength(2);
    expect(texts(result.current.doc)).toEqual(['Two']);
  });

  it('lets a closed doc\'s unanswered edit go when a read shows it landed', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result, unmount } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(new TypeError('Failed to fetch')); });
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'Two', by: 'user' }]) }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(t.posts).toHaveLength(1);
  });

  it('keeps a newer copy from the stream over the read that checks an unanswered edit', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(new TypeError('Failed to fetch')); });
    act(() => { t.streams[0].onReconnect(); });
    act(() => {
      t.streams[0].onEvent({ type: 'doc.updated', rev: 3, by: 'agent',
        doc: doc('a', 3, [{ id: 'b_1', type: 'paragraph', text: 'Two', by: 'user' }, { id: 'b_2', type: 'paragraph', text: 'Agent' }]) });
    });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'Two', by: 'user' }]) }); });
    expect(t.posts).toHaveLength(1);
    expect(result.current.doc.rev).toBe(3);
  });

  it('sends nothing more when the stream comes back with no retry waiting', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    act(() => { t.streams[0].onReconnect(); });
    expect(t.posts).toHaveLength(1);
    expect(t.fetchDoc).toHaveBeenCalledTimes(2);
  });
});

describe('useDoc when the server fails, or answers too late', () => {
  // Found in review: a 5xx was taken for "nothing reached the doc" and the
  // edit sent again, but the server gives an id it already holds a new one,
  // so an insert it had applied before failing landed twice, and again every
  // 8 s for as long as the failure lasted.
  const failed = (status) => Object.assign(new Error(`Doc request failed (${status})`), { status });
  const lead = { id: 'b_1', type: 'paragraph', text: 'One' };
  const added = { id: 'b_new', type: 'paragraph', text: '' };
  const insert = [{ op: 'insert', position: { after: 'b_1' }, blocks: [added] }];

  it.each([
    ['a 5xx', failed(500)],
    ['a timeout', Object.assign(new Error('took too long'), { code: 'timeout' })],
  ])('does not send an insert again after %s, and shows it once when the reread holds it', async (_, error) => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(insert, { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(error); });
    expect(t.fetches).toHaveLength(2);
    await act(async () => { t.fetches[1].resolve({ doc: doc('a', 2, [lead, added]) }); });
    expect(result.current.doc.tabs[0].blocks.map((b) => b.id)).toEqual(['b_1', 'b_new']);
    expect(result.current.writeError).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(t.posts).toHaveLength(1);
    expect(result.current.saving).toBe(false);
  });

  it('says an edit the server failed on was not saved when the reread does not hold it', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result } = await opened(t);
    let sent;
    act(() => { sent = result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    const error = failed(502);
    await act(async () => { t.posts[0].reject(error); });
    // Not "offline": something answered, and nothing will be retried.
    expect(result.current.writeError).toBeNull();
    await act(async () => { t.fetches[1].resolve({ doc: doc('a', 1) }); });
    expect(result.current.writeError).toBe(error);
    expect(texts(result.current.doc)).toEqual(['One']);
    await expect(sent).resolves.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(t.posts).toHaveLength(1);
  });

  it('counts an edit that inserts nothing as landed when the reread already reads as it', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(failed(500)); });
    await act(async () => { t.fetches[1].resolve({ doc: doc('a', 2, [{ ...lead, text: 'Two', by: 'user' }]) }); });
    expect(result.current.writeError).toBeNull();
    expect(texts(result.current.doc)).toEqual(['Two']);
  });

  it('says it was not saved when the reread fails too, and carries on with the rest', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(insert, { tab: 't_1' }); });
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    const error = failed(503);
    await act(async () => { t.posts[0].reject(error); });
    await act(async () => { t.fetches[1].reject(failed(503)); });
    expect(result.current.writeError).toBe(error);
    expect(t.posts).toHaveLength(2);
    expect(t.posts[1].body.ops).toEqual(edit('b_1', 'Two'));
  });
});

describe('useDoc flashing what the agent wrote', () => {
  const withBlocks = (rev, ...ids) => doc('a', rev, ids.map((id) => ({ id, type: 'paragraph', text: id })));

  it('lights each block for a while from when the agent wrote it', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', touched: { t_1: ['b_2'] }, doc: withBlocks(2, 'b_1', 'b_2') }); });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', touched: { t_1: ['b_3'] }, doc: withBlocks(3, 'b_1', 'b_2', 'b_3') }); });
    expect(Object.keys(result.current.flash).sort()).toEqual(['b_2', 'b_3']);
    act(() => { vi.advanceTimersByTime(800); });
    expect(Object.keys(result.current.flash)).toEqual(['b_3']);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.flash).toEqual({});
  });

  it('leaves the next doc alone when the light on the previous one goes out', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result, rerender } = await opened(t);
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', touched: { t_1: ['b_2'] }, doc: withBlocks(2, 'b_1', 'b_2') }); });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('b', 1) }); });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { t.streams.at(-1).onEvent({ type: 'doc.updated', by: 'agent', touched: { t_1: ['b_9'] }, doc: doc('b', 2, [{ id: 'b_9', type: 'paragraph', text: 'x' }]) }); });
    act(() => { vi.advanceTimersByTime(900); }); // the previous doc's light goes out
    expect(Object.keys(result.current.flash)).toEqual(['b_9']);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.flash).toEqual({});
  });

  it('lights nothing for a write that touched nothing, or that was not the agent\'s', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', doc: withBlocks(2, 'b_1') }); });
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'user', touched: { t_1: ['b_1'] }, doc: withBlocks(3, 'b_1') }); });
    expect(result.current.flash).toEqual({});
  });
});

describe('useDoc "Agent is writing"', () => {
  it('turns itself off once the agent stops', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', touched: {}, doc: doc('a', 2) }); });
    expect(result.current.agentActive).toBe(true);
    act(() => { vi.advanceTimersByTime(AGENT_ACTIVE_MS - 100); });
    expect(result.current.agentActive).toBe(true);
    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current.agentActive).toBe(false);
  });
});

describe('useDoc switching docs', () => {
  it('does not let a slow read of the previous doc replace the next one', async () => {
    const t = fakeTransport();
    const { result, rerender } = renderHook(({ artifactId }) => useDoc({ projectRef: 'p', artifactId, transport: t }), {
      initialProps: { artifactId: 'a' },
    });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches[1].resolve({ doc: doc('b', 7) }); });
    await act(async () => { t.fetches[0].resolve({ doc: doc('a', 9) }); });
    expect(result.current.doc.id).toBe('b');
  });

  it('shows a read that failed, but not one that failed for the doc open before', async () => {
    const t = fakeTransport();
    const { result, rerender } = renderHook(({ artifactId }) => useDoc({ projectRef: 'p', artifactId, transport: t }), {
      initialProps: { artifactId: 'a' },
    });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches[0].reject(new Error('gone')); });
    expect(result.current.status).toBe('loading');
    await act(async () => { t.fetches[1].reject(new Error('Not found')); });
    expect(result.current.status).toBe('error');
    expect(result.current.error.message).toBe('Not found');
  });

  it('drops a refused write to the doc open before without touching the one open now', async () => {
    const t = fakeTransport();
    const { result, rerender } = await opened(t, 'a', 1);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('b', 4) }); });
    await act(async () => { t.posts[0].reject(Object.assign(new Error('stale'), { status: 409 })); });
    expect(result.current.writeError).toBeNull();
    expect(result.current.doc.id).toBe('b');
    expect(t.fetches).toHaveLength(2); // no resync of a doc that is closed
  });

  it('says nothing on the next doc when the previous one\'s server could not be reached', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result, rerender } = await opened(t, 'a', 1);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('b', 4) }); });
    await act(async () => { t.posts[0].reject(new TypeError('Failed to fetch')); });
    expect(result.current.writeError).toBeNull();
    expect(result.current.doc.id).toBe('b');
  });

  it('rereads only the doc open now when the previous one\'s write ended unknown', async () => {
    const t = fakeTransport();
    const { result, rerender } = await opened(t, 'a', 1);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('b', 4) }); });
    await act(async () => { t.posts[0].reject(Object.assign(new Error('Doc request failed (502)'), { status: 502 })); });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('b', 4) }); });
    expect(result.current.writeError).toBeNull();
    expect(result.current.doc).toMatchObject({ id: 'b', rev: 4 });
  });

  it('ignores an event the previous doc\'s stream delivers after the next one opened', async () => {
    const t = fakeTransport();
    const { result, rerender } = await opened(t, 'a', 1);
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('b', 4) }); });
    act(() => {
      t.streams[0].onEvent({ type: 'doc.updated', rev: 9, by: 'agent', touched: { t_1: ['b_1'] },
        doc: doc('a', 9, [{ id: 'b_1', type: 'paragraph', text: 'Late' }]) });
    });
    expect(result.current.doc).toMatchObject({ id: 'b', rev: 4 });
    expect(result.current.agentActive).toBe(false);
    expect(result.current.flash).toEqual({});
  });

  it('reads nothing when the stream reconnects after the doc closed', async () => {
    const t = fakeTransport();
    const { unmount } = await opened(t, 'a', 1);
    const stream = t.streams[0];
    unmount();
    act(() => { stream.onReconnect?.(); });
    expect(t.fetches).toHaveLength(1);
  });

  it('does not let a slow write to the previous doc land on the next one', async () => {
    const t = fakeTransport();
    const { result, rerender } = await opened(t, 'a', 1);
    act(() => { result.current.apply(edit('b_1', 'For a'), { tab: 't_1' }); });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches[1].resolve({ doc: doc('b', 4) }); });
    act(() => { result.current.apply(edit('b_1', 'For b'), { tab: 't_1' }); });
    await waitFor(() => expect(t.posts).toHaveLength(2));
    expect(t.posts[1]).toMatchObject({ artifactId: 'b', body: { ops: edit('b_1', 'For b') } });

    await act(async () => { t.posts[0].resolve({ doc: doc('a', 50, [{ id: 'b_1', type: 'paragraph', text: 'For a' }]) }); });
    expect(result.current.doc.id).toBe('b');
    expect(texts(result.current.doc)).toEqual(['For b']);
    expect(result.current.saving).toBe(true);

    await act(async () => { t.posts[1].resolve({ doc: doc('b', 5, [{ id: 'b_1', type: 'paragraph', text: 'For b' }]) }); });
    expect(result.current.doc).toMatchObject({ id: 'b', rev: 5 });
    expect(result.current.saving).toBe(false);
  });

  it('still sends what was queued for the previous doc, to that doc', async () => {
    // Found by the editor engineer: edits queued behind one in flight were
    // dropped when another doc opened.
    const t = fakeTransport();
    const { result, rerender } = await opened(t, 'a', 1);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    act(() => { result.current.apply(edit('b_1', 'Three'), { tab: 't_1' }); });
    rerender({ artifactId: 'b' });
    await act(async () => { t.fetches[1].resolve({ doc: doc('b', 4) }); });

    await act(async () => { t.posts[0].resolve({ doc: doc('a', 2, [{ id: 'b_1', type: 'paragraph', text: 'Two' }]) }); });
    expect(t.posts).toHaveLength(2);
    expect(t.posts[1]).toMatchObject({ artifactId: 'a', body: { ops: edit('b_1', 'Three') } });
    await act(async () => { t.posts[1].resolve({ doc: doc('a', 3, [{ id: 'b_1', type: 'paragraph', text: 'Three' }]) }); });
    // None of it reaches the doc now open.
    expect(result.current.doc).toMatchObject({ id: 'b', rev: 4 });
    expect(texts(result.current.doc)).toEqual(['One']);
    expect(result.current.saving).toBe(false);
  });

  it('keeps retrying a closed doc\'s edit until its server answers', async () => {
    vi.useFakeTimers();
    const t = fakeTransport();
    const { result, unmount } = await opened(t, 'a', 1);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].reject(new TypeError('Failed to fetch')); });
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { t.fetches.at(-1).resolve({ doc: doc('a', 1) }); });
    expect(t.posts).toHaveLength(2);
    expect(t.posts[1]).toMatchObject({ artifactId: 'a', body: { ops: edit('b_1', 'Two') } });
    await act(async () => { t.posts[1].resolve({ doc: doc('a', 2) }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(t.posts).toHaveLength(2);
  });
});

describe('useDoc undo and redo', () => {
  const one = (text, rev) => doc('a', rev, [{ id: 'b_1', type: 'paragraph', text }]);
  const back = (text) => [{ op: 'replace', tab: 't_1', target: 'b_1', blocks: [{ id: 'b_1', type: 'paragraph', text }] }];

  it('sends the undo the server answered with, then its own undo as the redo', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].resolve({ doc: one('Two', 2), undo: back('One') }); });
    let done;
    await act(async () => { done = result.current.undo(); await Promise.resolve(); });
    expect(t.posts[1].body.ops).toEqual(back('One'));
    await act(async () => { t.posts[1].resolve({ doc: one('One', 3), undo: back('Two') }); });
    expect(await done).toBe('done');
    expect(texts(result.current.doc)).toEqual(['One']);
    await act(async () => { result.current.redo(); await Promise.resolve(); });
    expect(t.posts[2].body.ops).toEqual(back('Two'));
    await act(async () => { t.posts[2].resolve({ doc: one('Two', 4), undo: back('One') }); });
    // The redo is undoable again; nothing is left to redo.
    expect(await act(async () => result.current.redo())).toBe('none');
    await act(async () => { result.current.undo(); await Promise.resolve(); });
    expect(t.posts[3].body.ops).toEqual(back('One'));
  });

  it('waits for an edit still on its way, so the step undone is the newest', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].resolve({ doc: one('Two', 2), undo: back('One') }); });
    act(() => { result.current.apply(edit('b_1', 'Three'), { tab: 't_1' }); });
    let undone;
    act(() => { undone = result.current.undo(); });
    expect(t.posts).toHaveLength(2); // still waiting on "Three"
    await act(async () => { t.posts[1].resolve({ doc: one('Three', 3), undo: back('Two') }); });
    expect(t.posts[2].body.ops).toEqual(back('Two'));
    await act(async () => { t.posts[2].resolve({ doc: one('Two', 4), undo: back('Three') }); });
    expect(await undone).toBe('done');
  });

  it('refuses an undo the agent has written over since, and a new edit forgets what was undone', async () => {
    const t = fakeTransport();
    const { result } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].resolve({ doc: one('Two', 2), undo: back('One') }); });
    act(() => { t.streams[0].onEvent({ type: 'doc.updated', by: 'agent', doc: one('Agent text', 3), touched: { t_1: ['b_1'] } }); });
    expect(await act(async () => result.current.undo())).toBe('changed');
    expect(t.posts).toHaveLength(1);

    act(() => { result.current.apply(edit('b_1', 'Mine'), { tab: 't_1' }); });
    await act(async () => { t.posts[1].resolve({ doc: one('Mine', 4), undo: back('Agent text') }); });
    await act(async () => { result.current.undo(); await Promise.resolve(); });
    await act(async () => { t.posts[2].resolve({ doc: one('Agent text', 5), undo: back('Mine') }); });
    act(() => { result.current.apply(edit('b_1', 'Fresh'), { tab: 't_1' }); });
    await act(async () => { t.posts[3].resolve({ doc: one('Fresh', 6), undo: back('Agent text') }); });
    expect(await act(async () => result.current.redo())).toBe('none');
  });

  it('keeps a step refuseStep refuses (a block it changes is locked) and sends it once allowed', async () => {
    const t = fakeTransport();
    let locked = true;
    const refuseStep = vi.fn(() => locked);
    const { result } = renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport: t, refuseStep }));
    await act(async () => { t.fetches.at(-1).resolve({ doc: one('One', 1) }); });
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    await act(async () => { t.posts[0].resolve({ doc: one('Two', 2), undo: back('One') }); });
    expect(await act(async () => result.current.undo())).toBe('locked');
    expect(refuseStep).toHaveBeenCalledWith(back('One'));
    expect(t.posts).toHaveLength(1);
    locked = false;
    await act(async () => { result.current.undo(); await Promise.resolve(); });
    expect(t.posts[1].body.ops).toEqual(back('One'));
  });
});

describe('useDoc undo with no doc to undo in', () => {
  it('has nothing to undo with no doc open, or once another doc is open', async () => {
    const t = fakeTransport();
    const closed = renderHook(() => useDoc({ projectRef: 'p', artifactId: null, transport: t }));
    expect(await act(async () => closed.result.current.undo())).toBe('none');

    const { result, rerender } = await opened(t);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't_1' }); });
    let undone;
    act(() => { undone = result.current.undo(); });
    rerender({ artifactId: 'b' }); // the person opens another doc while the undo waits
    await act(async () => { t.posts[0].resolve({ doc: doc('a', 2), undo: edit('b_1', 'One') }); });
    expect(await undone).toBe('none');
    expect(t.posts).toHaveLength(1);
  });
});

describe('useDoc publish events', () => {
  const noLink = { id: 'a', publishedUrl: '' };

  it('rereads only the card when the page was published', async () => {
    const t = fakeTransport();
    const { result } = await opened(t, 'a', 1, noLink);
    act(() => { t.streams[0].onEvent({ type: 'doc.published', rev: 0 }); });
    expect(t.fetches).toHaveLength(2);
    await act(async () => {
      t.fetches[1].resolve({ doc: doc('a', 9), capabilities: { canEdit: true }, card: { id: 'a', publishedUrl: 'https://view.test/a' } });
    });
    expect(result.current.card.publishedUrl).toBe('https://view.test/a');
    expect(result.current.doc.rev).toBe(1);
  });

  it('keeps the card object when the link did not change', async () => {
    const t = fakeTransport();
    const card = { id: 'a', publishedUrl: 'https://view.test/a', modified: false };
    const { result } = await opened(t, 'a', 1, card);
    const before = result.current.card;
    act(() => { t.streams[0].onEvent({ type: 'doc.published', rev: 0 }); });
    await act(async () => { t.fetches[1].resolve({ doc: doc('a', 1), capabilities: { canEdit: true }, card: { ...card } }); });
    expect(result.current.card).toBe(before);
  });

  it('does not reread for a reader who has no card', async () => {
    const t = fakeTransport();
    await opened(t);
    act(() => { t.streams[0].onEvent({ type: 'doc.published', rev: 0 }); });
    expect(t.fetches).toHaveLength(1);
  });

  it('rereads the doc when any event says events were lost', async () => {
    const t = fakeTransport();
    const { result } = await opened(t, 'a', 1, noLink);
    act(() => { t.streams[0].onEvent({ type: 'doc.published', rev: 0, gap: true }); });
    await act(async () => { t.fetches[1].resolve({ doc: doc('a', 4), capabilities: { canEdit: true }, card: { id: 'a' } }); });
    expect(result.current.doc.rev).toBe(4);
  });
});

describe('useDoc in a doc edited together', () => {
  const text = (id, edit) => ({ op: 'text', id, field: 'text', edit });

  /** The hook over the model server: `editor` is its way to it, `backend` everyone else's. */
  async function together(setup) {
    vi.useFakeTimers();
    const backend = createBackend({ ...doc('d', 0), rev: 0, tabs: [{ id: 't', title: 'T', blocks: [{ id: 'b_1', type: 'paragraph', text: 'One' }] }] });
    const editor = backend.newEditor();
    const { api } = editor;
    const transport = {
      ...api,
      fetchDoc: vi.fn(async () => ({ ...(await api.fetchDocState('p', 'a', 'x')), capabilities: { canEdit: true, exportFormats: ['md'] }, card: { id: 'a' } })),
      realtime: () => editor.connection,
    };
    setup?.({ backend, editor, transport });
    const hook = renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport, refuseStep: undefined }));
    const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await wait(500);
    return { ...hook, backend, editor, transport, wait };
  }
  afterEach(() => { vi.clearAllTimers(); });

  it('hands the doc to a session, which edits it from then on', async () => {
    const { result, backend, editor, wait } = await together();
    expect(result.current.together).not.toBe(null);
    let saved;
    act(() => { saved = result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One!' } }], { tab: 't' }); });
    expect(texts(result.current.doc)).toEqual(['One!']);
    expect(result.current.saving).toBe(true);
    await wait(100);
    expect(result.current.saving).toBe(false);
    expect((await saved).doc.rev).toBe(1);
    expect(editor.connection.sent.at(-1).ops).toEqual([text('b_1', [3, '!'])]);
    backend.edit([text('b_1', ['So '])]);
    await wait(100);
    expect(texts(result.current.doc)).toEqual(['So One!']);
    act(() => { result.current.undo(); });
    await wait(200);
    expect(texts(result.current.doc)).toEqual(['So One']);
    expect(result.current.capabilities).toEqual({ canEdit: true, canEditDoc: true, exportFormats: ['md'] });
  });

  it('leaves the doc\'s event stream, and a late read of it changes nothing', async () => {
    const { result, editor, transport, wait } = await together();
    const [[, , handlers]] = transport.followDoc.mock.calls;
    expect(transport.followDoc.mock.results[0].value).toHaveBeenCalledTimes(1);
    editor.refuse = () => 'busy';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'Mine' } }], { tab: 't' }); });
    handlers.onReconnect();
    await wait(200);
    expect(texts(result.current.doc)).toEqual(['Mine']);
    editor.refuse = null;
    await wait(5000); // the session ends with its page once the edit is saved
  });

  it('draws others\' changes before anything else can happen', async () => {
    const { result, backend } = await together();
    await act(async () => {
      backend.edit([text('b_1', ['So '])]);
      vi.advanceTimersByTime(100);
      expect(texts(result.current.doc)).toEqual(['So One']);
    });
  });

  it('shows the words of an edit that was refused until dismissed', async () => {
    const { result, editor, wait } = await together();
    editor.refuse = () => 'changed';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One more' } }], { tab: 't' }); });
    await wait(100);
    expect(result.current.writeError).toMatchObject({ code: 'changed', lostText: ' more' });
    act(() => { result.current.clearWriteError(); });
    expect(result.current.writeError).toBe(null);
  });

  it('goes on alone where the server doesn\'t allow it, and asks again now and then', async () => {
    const { result, backend, transport, wait } = await together(({ backend: b }) => { b.coedit = false; });
    expect(result.current.together).toBe(null);
    act(() => { result.current.apply(edit('b_1', 'Two'), { tab: 't' }); });
    expect(transport.postDocOps.mock.calls[0][2]).toEqual({ ops: edit('b_1', 'Two'), tab: 't', clientId: expect.any(String) });
    backend.coedit = true;
    await wait(ASK_AGAIN_MS + 500);
    expect(result.current.together).not.toBe(null);
  });

  /** The server for an edit without a number: it takes 200 ms. */
  const alone = ({ backend, transport }) => {
    const numbered = transport.postDocOps;
    transport.postDocOps = vi.fn(async (p, a, sent) => {
      if (sent.seq) return numbered(p, a, sent);
      await new Promise((done) => { setTimeout(done, 200); });
      backend.edit(asEdits(backend.server.now(), sent.ops, { tab: 't' }));
      return { doc: { ...backend.server.now(), rev: backend.server.rev() } };
    });
  };
  const savedTexts = (backend) => backend.server.now().tabs[0].blocks.map((b) => b.text);

  it.each([503, undefined])('asks again soon when the answer was a failure (%s), not a no', async (code) => {
    const { result, transport, wait } = await together(({ transport: t }) => {
      t.joinDoc.mockRejectedValueOnce(Object.assign(new TypeError('failed'), { status: code }));
      const read = t.fetchDocState;
      let reads = 0;
      t.fetchDocState = (...args) => {
        reads += 1;
        return reads === 1 ? Promise.reject(Object.assign(new Error('busy'), { status: 503 })) : read(...args);
      };
    });
    expect(result.current.together).toBe(null);
    await wait(4000);
    expect(result.current.together).not.toBe(null);
    expect(transport.joinDoc).toHaveBeenCalledTimes(3);
  });

  it('a server that knows nothing of it is asked only now and then', async () => {
    const { transport, wait } = await together(({ transport: t }) => {
      t.joinDoc.mockRejectedValue(Object.assign(new Error('no such route'), { status: 404 }));
    });
    await wait(ASK_AGAIN_MS - 1000);
    expect(transport.joinDoc).toHaveBeenCalledTimes(1);
  });

  it('someone who never stops typing is let in all the same, with every word', async () => {
    let letIn;
    const { result, backend, transport, wait } = await together((given) => {
      alone(given);
      given.transport.joinDoc.mockImplementation(() => new Promise((done) => { letIn = () => done({ coedit: true, canEdit: true, token: 'token' }); }));
      const read = given.transport.fetchDocState;
      given.transport.fetchDocState = (...args) => {
        given.backend.edit([text('b_1', ['So '])]); // someone else, as it is let in
        return read(...args);
      };
    });
    let typed = 'One';
    for (let i = 0; i < 12; i++) {
      typed += ` ${i}`;
      act(() => { result.current.apply(edit('b_1', typed), { tab: 't' }); });
      if (i === 3) letIn();
      expect(texts(result.current.doc)[0].endsWith(typed)).toBe(true);
      await wait(50);
      typed = texts(result.current.doc)[0];
    }
    await wait(1000);
    expect(result.current.together).not.toBe(null);
    expect(savedTexts(backend)).toEqual(['So One 0 1 2 3 4 5 6 7 8 9 10 11']);
    expect(texts(result.current.doc)).toEqual(savedTexts(backend));
    expect(transport.postDocOps.mock.calls.length).toBeLessThan(5);
  });

  it('Cmd+Z pressed as it is let in takes back the last thing typed', async () => {
    const { result, backend, wait } = await together((given) => {
      alone(given);
      const read = given.transport.fetchDocState;
      given.transport.fetchDocState = async (...args) => {
        await new Promise((done) => { setTimeout(done, 1000); });
        return read(...args);
      };
    });
    act(() => { result.current.apply(edit('b_1', 'One two'), { tab: 't' }); });
    let undone;
    act(() => { undone = result.current.undo(); });
    await wait(3000);
    expect(result.current.together).not.toBe(null);
    expect(await undone).toBe('done');
    expect(savedTexts(backend)).toEqual(['One']);
  });

  it('a page closed as it is let in still sends what was typed', async () => {
    const { result, unmount, backend, wait } = await together((given) => {
      alone(given);
      given.transport.fetchDocState = vi.fn(() => new Promise((done) => { setTimeout(() => done({}), 1000); }));
    });
    act(() => {
      result.current.apply(edit('b_1', 'One two'), { tab: 't' });
      result.current.apply(edit('b_1', 'One two three'), { tab: 't' });
    });
    unmount();
    await wait(3000);
    expect(savedTexts(backend)).toEqual(['One two three']);
  });

  it('keeps a word sent just as the session ends', async () => {
    const { result, backend, editor, wait } = await together(alone);
    backend.coedit = false;
    editor.close('off');
    for (let i = 0; i < 50 && result.current.together; i++) await wait(5);
    expect(result.current.together).toBe(null);
    act(() => { result.current.apply(edit('b_1', 'One two'), { tab: 't' }); });
    expect(texts(result.current.doc)).toEqual(['One two']);
    await wait(1000);
    expect(savedTexts(backend)).toEqual(['One two']);
    expect(texts(result.current.doc)).toEqual(['One two']);
  });

  it('shows what was typed and not saved when the session ends without it', async () => {
    const { result, editor, transport, wait } = await together();
    editor.refuse = () => 'busy';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One more' } }], { tab: 't' }); });
    editor.api.fetchDocState.mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));
    transport.fetchDoc.mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));
    editor.say({ type: 'doc.reload' });
    await wait(500);
    expect(result.current.together).toBe(null);
    expect(result.current.writeError).toMatchObject({ code: 'forbidden', lostText: ' more' });
    expect(result.current.saving).toBe(false);
  });

  it('keeps those words on show while editing goes on alone, until dismissed', async () => {
    const { result, backend, editor, transport, wait } = await together(alone);
    editor.refuse = () => 'changed';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One more' } }], { tab: 't' }); });
    await wait(100);
    editor.refuse = null;
    backend.coedit = false;
    editor.close('off');
    await wait(500);
    expect(result.current.together).toBe(null);
    act(() => { result.current.apply(edit('b_1', 'One!'), { tab: 't' }); });
    await wait(500);
    expect(savedTexts(backend)).toEqual(['One!']);
    expect(result.current.writeError).toMatchObject({ code: 'changed', lostText: ' more' });
    transport.postDocOps.mockRejectedValueOnce(new TypeError('network down'));
    act(() => { result.current.apply(edit('b_1', 'One?'), { tab: 't' }); });
    await wait(100);
    expect(result.current.writeError).toMatchObject({ code: 'offline', lostText: ' more' });
    await wait(3000);
    expect(result.current.writeError).toMatchObject({ code: 'changed', lostText: ' more' });
    backend.coedit = true;
    await wait(ASK_AGAIN_MS);
    expect(result.current.together).not.toBe(null);
    expect(result.current.writeError).toMatchObject({ lostText: ' more' });
    act(() => { result.current.clearWriteError(); });
    expect(result.current.writeError).toBe(null);
  });

  it('dismissed on one page of the doc, those words go from the other', async () => {
    const { result, editor, transport, wait } = await together();
    const other = renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport }));
    await wait(500);
    editor.refuse = () => 'changed';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One more' } }], { tab: 't' }); });
    await wait(100);
    expect(other.result.current.writeError).toMatchObject({ lostText: ' more' });
    act(() => { result.current.clearWriteError(); });
    expect(other.result.current.writeError).toBe(null);
  });

  it('a refusal with no words in it goes with the next edit saved alone', async () => {
    const { result, backend, editor, wait } = await together(alone);
    editor.refuse = () => 'changed';
    act(() => { result.current.apply([{ op: 'text', id: 'b_1', field: 'text', edit: [{ d: 1 }] }], { tab: 't' }); });
    await wait(100);
    editor.refuse = null;
    backend.coedit = false;
    editor.close('off');
    await wait(500);
    expect(result.current.writeError).toMatchObject({ code: 'changed' });
    act(() => { result.current.apply(edit('b_1', 'One!'), { tab: 't' }); });
    await wait(500);
    expect(result.current.writeError).toBe(null);
  });

  it('an edit refused as it is let in, for what someone else has just typed there, is merged', async () => {
    const { result, backend, wait } = await together((given) => {
      const numbered = given.transport.postDocOps;
      given.transport.postDocOps = vi.fn(async (p, a, sent) => {
        if (sent.seq) return numbered(p, a, sent);
        await new Promise((done) => { setTimeout(done, 200); });
        throw Object.assign(new Error('stale'), { status: 409, code: 'stale' });
      });
      given.transport.joinDoc.mockImplementation(async () => {
        await new Promise((done) => { setTimeout(done, 550); });
        return { coedit: true, canEdit: true, token: 'token' };
      });
    });
    backend.edit([text('b_1', [3, ' three'])]);
    act(() => { result.current.apply(edit('b_1', 'One two'), { tab: 't' }); });
    await wait(1500);
    expect(result.current.together).not.toBe(null);
    expect(savedTexts(backend)[0]).toMatch(/^One( two three| three two)$/);
    expect(result.current.writeError).toBe(null);
  });

  it('an undo made as it is let in is one there too', async () => {
    let letIn;
    const { result, backend, wait } = await together((given) => {
      alone(given);
      const post = given.transport.postDocOps;
      given.transport.postDocOps = vi.fn(async (p, a, sent) => {
        const was = given.backend.server.now().tabs[0].blocks[0].text;
        return { ...(await post(p, a, sent)), ...(sent.seq ? {} : { undo: edit('b_1', was) }) };
      });
      given.transport.joinDoc.mockImplementation(() => new Promise((done) => { letIn = () => done({ coedit: true, canEdit: true, token: 'token' }); }));
      const read = given.transport.fetchDocState;
      given.transport.fetchDocState = async (...args) => {
        await new Promise((done) => { setTimeout(done, 500); });
        return read(...args);
      };
    });
    act(() => { result.current.apply(edit('b_1', 'One A'), { tab: 't' }); });
    await wait(300);
    act(() => { result.current.apply(edit('b_1', 'One A B'), { tab: 't' }); });
    await wait(300);
    letIn();
    await wait(50);
    act(() => { result.current.undo(); });
    await wait(1500);
    expect(result.current.together).not.toBe(null);
    expect(savedTexts(backend)).toEqual(['One A']);
    act(() => { result.current.undo(); });
    await wait(500);
    expect(savedTexts(backend)).toEqual(['One A']); // not what was just undone
    act(() => { result.current.redo(); });
    await wait(500);
    expect(savedTexts(backend)).toEqual(['One A B']);
  });

  it('draws what the session starts with before anything else can happen', async () => {
    let letIn;
    let seen;
    const { result, backend, wait } = await together((given) => {
      given.transport.joinDoc.mockImplementation(() => new Promise((done) => { letIn = () => done({ coedit: true, canEdit: true, token: 'token' }); }));
      const { realtime } = given.transport;
      given.transport.realtime = () => {
        queueMicrotask(() => { seen = [!!result.current.together, ...texts(result.current.doc)]; });
        return realtime();
      };
    });
    backend.edit([text('b_1', ['So '])]);
    letIn();
    await wait(500);
    expect(seen).toEqual([true, 'So One']);
  });

  it('keeps the words lost before beside those lost now', async () => {
    const { result, backend, editor, wait } = await together(alone);
    const lose = async (words) => {
      editor.refuse = () => 'changed';
      act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: `One${words}` } }], { tab: 't' }); });
      await wait(100);
      editor.refuse = null;
    };
    await lose(' first');
    backend.coedit = false;
    editor.close('off');
    await wait(500);
    backend.coedit = true;
    await wait(ASK_AGAIN_MS);
    expect(result.current.together).not.toBe(null);
    await lose(' second');
    expect(result.current.writeError).toMatchObject({ lostText: ' first\n second' });
    backend.coedit = false;
    editor.close('off');
    await wait(500);
    expect(result.current.writeError).toMatchObject({ lostText: ' first\n second' });
    act(() => { result.current.clearWriteError(); });
    expect(result.current.writeError).toBe(null);
    backend.coedit = true;
    await wait(ASK_AGAIN_MS);
    expect(result.current.together).not.toBe(null);
    expect(result.current.writeError).toBe(null); // dismissed for good
  });

  it('says so while the server is away, and no longer than that', async () => {
    const { result, editor, wait } = await together();
    editor.refuse = () => 'busy';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One!' } }], { tab: 't' }); });
    editor.offline = true;
    act(() => { editor.say({ type: 'doc.reload' }); });
    await wait(500);
    const { writeError } = result.current;
    expect(writeError).toMatchObject({ code: 'offline' });
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One!!' } }], { tab: 't' }); });
    expect(result.current.writeError).toBe(writeError); // typing on says nothing new
    Object.assign(editor, { offline: false, refuse: null });
    await wait(10_000);
    expect(texts(result.current.doc)).toEqual(['One!!']);
    expect([result.current.writeError, result.current.saving]).toEqual([null, false]);
  });

  it('lets an editor edit a doc that is not theirs, and ask their agent, until the role goes', async () => {
    const { result, editor, wait } = await together(({ transport }) => {
      const read = transport.fetchDoc.getMockImplementation();
      transport.fetchDoc.mockImplementation(async () => ({ ...(await read()), capabilities: { canEdit: false, canAddressWithAgent: false } }));
      transport.joinDoc.mockResolvedValue({ coedit: true, canEdit: true, canAskAgent: true, token: 'token' });
    });
    expect(result.current.capabilities).toEqual({ canEdit: false, canEditDoc: true, canAddressWithAgent: true });
    editor.refuse = () => 'forbidden';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One more' } }], { tab: 't' }); });
    await wait(100);
    expect(result.current.capabilities).toEqual({ canEdit: false, canEditDoc: false, canAddressWithAgent: false });
  });

  it('keeps an editor\'s rights when a read begun before the doc was joined comes late', async () => {
    let late = 0;
    const { result, transport, wait } = await together(({ transport: t }) => {
      const read = t.fetchDoc.getMockImplementation();
      t.fetchDoc.mockImplementation(async () => {
        await new Promise((done) => { setTimeout(done, late); });
        return { ...(await read()), capabilities: { canEdit: false, canAddressWithAgent: false } };
      });
      t.joinDoc.mockImplementation(async () => {
        await new Promise((done) => { setTimeout(done, 600); });
        return { coedit: true, canEdit: true, canAskAgent: true, token: 'token' };
      });
    });
    expect(result.current.together).toBe(null);
    late = 1000;
    act(() => { transport.followDoc.mock.calls[0][2].onEvent({ type: 'doc.ready', rev: 1 }); });
    await wait(500);
    const rights = { canEdit: false, canEditDoc: true, canAddressWithAgent: true };
    expect(result.current.together).not.toBe(null);
    expect(result.current.capabilities).toEqual(rights);
    expect(transport.fetchDoc).toHaveBeenCalledTimes(2);
    await wait(1000);
    expect(result.current.capabilities).toEqual(rights);
  });

  it('asks the agent no more once a renewal says so', async () => {
    const { result, transport, wait } = await together(({ transport: t }) => {
      t.joinDoc.mockResolvedValue({ coedit: true, canEdit: true, canAskAgent: true, token: 'token' });
    });
    expect(result.current.capabilities).toMatchObject({ canEditDoc: true, canAddressWithAgent: true });
    transport.joinDoc.mockResolvedValue({ coedit: true, canEdit: true, canAskAgent: false, token: 'token' });
    await wait(241_000);
    expect(result.current.capabilities).toMatchObject({ canEditDoc: true, canAddressWithAgent: false });
  });

  it('can be edited no more once the server says so', async () => {
    const { result, editor, wait } = await together();
    editor.refuse = () => 'forbidden';
    act(() => { result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'One more' } }], { tab: 't' }); });
    await wait(100);
    expect(result.current.capabilities).toEqual({ canEdit: true, canEditDoc: false, exportFormats: ['md'] });
    expect(result.current.writeError).toMatchObject({ code: 'forbidden', lostText: ' more' });
  });

  it('goes on alone from the doc the session left, before it is read again', async () => {
    const { result, backend, editor, transport, wait } = await together(alone);
    act(() => { result.current.apply(edit('b_1', 'One two'), { tab: 't' }); });
    await wait(200);
    backend.coedit = false;
    transport.fetchDoc.mockImplementation(() => new Promise(() => {}));
    editor.close('off');
    await wait(200);
    expect(result.current.together).toBe(null);
    act(() => { result.current.apply([{ op: 'insert', position: { after: 'b_1' }, blocks: [{ id: 'b_2', type: 'paragraph', text: 'New' }] }], { tab: 't' }); });
    expect(texts(result.current.doc)).toEqual(['One two', 'New']);
  });

  it('goes back to editing alone when the server stops it, the doc still on the page', async () => {
    const { result, backend, editor, transport, wait } = await together();
    const streams = transport.followDoc.mock.calls.length;
    backend.coedit = false;
    editor.close('off');
    await wait(500);
    expect(result.current.together).toBe(null);
    expect(texts(result.current.doc)).toEqual(['One']);
    expect(transport.followDoc.mock.calls.length).toBe(streams + 1);
  });

  it('says the doc is gone when it is', async () => {
    const { result, backend, editor, wait } = await together();
    backend.gone = true;
    editor.close('gone');
    await wait(500);
    expect(result.current.status).toBe('error');
    expect(result.current.error.status).toBe(404);
  });

  it('two pages of one doc share a session, and it ends with the last', async () => {
    const { result, unmount, editor, transport, wait } = await together();
    const other = renderHook(() => useDoc({ projectRef: 'p', artifactId: 'a', transport }));
    await wait(500);
    expect(other.result.current.together).toBe(result.current.together);
    expect(transport.joinDoc).toHaveBeenCalledTimes(1);
    act(() => { other.result.current.apply([{ op: 'update', id: 'b_1', set: { text: 'Both' } }], { tab: 't' }); });
    expect(texts(result.current.doc)).toEqual(['Both']);
    unmount();
    await wait(100);
    expect(editor.connection.sent.at(-1).type).toBe('doc.ops');
    other.unmount();
    expect(editor.connection.sent.at(-1).type).toBe('doc.close');
  });
});
