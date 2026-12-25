// The doc event follower: reconnects a stream that dropped, but gives up on
// one that never opened, so no retry loop outlives an unreachable route.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const api = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ BASE: '/api/v1', authFetch: (...a) => api.authFetch(...a) }));

const {
  createDocTheme, deleteDocTheme, fetchDoc, fetchDocHistory, fetchDocThemes, fetchDocVersion, followConversationDocs, updateDocTheme,
  fetchDocChanges, fetchDocState, joinDoc, postDocOps, restoreDocVersion, uploadDocImage,
} = await import('./docApi');

beforeEach(() => { vi.useFakeTimers(); api.authFetch.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe('follow', () => {
  it('stops trying a stream that never opened', async () => {
    api.authFetch.mockRejectedValue(new TypeError('network down'));
    const stop = followConversationDocs('conv-1', { onEvent: () => {} });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.authFetch).toHaveBeenCalledTimes(3);
    expect(api.authFetch.mock.calls[0][0]).toBe('/api/v1/docs/events?conversation_id=conv-1');
    stop();
  });

  it('keeps reconnecting a stream that opened and dropped', async () => {
    const opened = { ok: true, status: 200, body: new ReadableStream({ start: (c) => c.close() }) };
    api.authFetch.mockResolvedValueOnce(opened).mockRejectedValue(new TypeError('network down'));
    const onReconnect = vi.fn();
    const stop = followConversationDocs('conv-1', { onEvent: () => {}, onReconnect });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.authFetch.mock.calls.length).toBeGreaterThan(3);
    stop();
  });

  it.each([400, 404, 422])('does not retry a request the server refuses (%i)', async (status) => {
    api.authFetch.mockResolvedValue({ ok: false, status });
    followConversationDocs('conv-1', {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.authFetch).toHaveBeenCalledTimes(1);
  });

  it('asks again after a rate limit', async () => {
    api.authFetch.mockResolvedValue({ ok: false, status: 429 });
    const stop = followConversationDocs('conv-1', {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.authFetch).toHaveBeenCalledTimes(3);
    stop();
  });
});

describe('a request\'s answer', () => {
  const refusal = (status, body) => ({ ok: false, status, json: async () => body });

  it('is the doc it read, asked for as JSON', async () => {
    api.authFetch.mockResolvedValue({ ok: true, json: async () => ({ doc: { rev: 5 } }) });
    await expect(fetchDoc(null, 'a 1')).resolves.toEqual({ doc: { rev: 5 } });
    const [url, init] = api.authFetch.mock.calls[0];
    expect(url).toBe('/api/v1/docs/local/a%201');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('carries a refusal\'s message, status and code', async () => {
    const detail = { message: 'no such block', code: 'no_block' };
    api.authFetch.mockResolvedValue(refusal(422, { detail }));
    await expect(fetchDoc('p1', 'a1')).rejects.toMatchObject({ message: 'no such block', status: 422, code: 'no_block', detail });
  });

  it('reads a refusal given as plain words', async () => {
    api.authFetch.mockResolvedValue(refusal(404, { detail: 'Doc not found' }));
    await expect(fetchDoc('p1', 'a1')).rejects.toMatchObject({ message: 'Doc not found', status: 404, code: undefined });
  });

  it('names the status when the server says nothing readable', async () => {
    api.authFetch.mockResolvedValue(refusal(409, { detail: { code: 'stale' } }));
    await expect(fetchDoc('p1', 'a1')).rejects.toMatchObject({ message: 'Doc request failed (409)', status: 409, code: 'stale' });
    api.authFetch.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('not JSON'); } });
    await expect(fetchDoc('p1', 'a1')).rejects.toMatchObject({ message: 'Doc request failed (502)', status: 502, detail: null });
  });

  it('is a network error as fetch gives it', async () => {
    api.authFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchDoc('p1', 'a1')).rejects.toBeInstanceOf(TypeError);
  });
});

describe('postDocOps', () => {
  it('sends the body the local server reads', async () => {
    api.authFetch.mockResolvedValue({ ok: true, json: async () => ({ doc: { rev: 5 } }) });
    const ops = [{ op: 'delete', target: ['b_1'] }];
    await postDocOps('p1', 'a1', { ops, tab: 't_1', clientId: 'client_1' });
    const [url, init] = api.authFetch.mock.calls[0];
    expect(url).toBe('/api/v1/docs/p1/a1/ops');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ ops, tab: 't_1', clientId: 'client_1' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up on an edit not answered in 30 s, as one whose outcome is unknown', async () => {
    // Found in review: an edit the server never answered held the queue, and
    // everything typed after it, for as long as the request hung.
    let signal;
    api.authFetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      signal = init.signal;
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const sent = postDocOps('p1', 'a1', { ops: [], clientId: 'client_1' });
    const settled = expect(sent).rejects.toMatchObject({ code: 'timeout', message: 'The server took too long to answer.' });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    await expect(sent).rejects.not.toHaveProperty('status');
  });

  it('keeps an answer that came in time as it was', async () => {
    api.authFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    await expect(postDocOps('p1', 'a1', { ops: [], clientId: 'client_1' })).rejects.toMatchObject({ status: 500, message: 'Doc request failed (500)' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('useConversationDocs', () => {
  it('waits for the real id before following a new chat', async () => {
    const { renderHook } = await import('@testing-library/react');
    const { useConversationDocs } = await import('./useConversationDocs');
    api.authFetch.mockResolvedValue({ ok: false, status: 404 });
    const { rerender, unmount } = renderHook(({ id }) => useConversationDocs(id, {}), { initialProps: { id: 'tmp-1729' } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.authFetch).not.toHaveBeenCalled();
    rerender({ id: '5b0c2f4e-1d7a-4c39-9a51-0e2f6f1d3b8a' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.authFetch).toHaveBeenCalledTimes(1);
    expect(api.authFetch.mock.calls[0][0]).toContain('conversation_id=5b0c2f4e-1d7a-4c39-9a51-0e2f6f1d3b8a');
    unmount();
  });
});


describe('uploadDocImage', () => {
  const file = new File(['png'], 'logo.png', { type: 'image/png' });
  it('posts the bytes beside the doc and resolves the src to show them', async () => {
    api.authFetch.mockResolvedValue({ ok: true, json: async () => ({ src: 'images/abc.png' }) });
    expect(await uploadDocImage('p 1', 'a1', file)).toBe('images/abc.png');
    const [url, init] = api.authFetch.mock.calls[0];
    expect(url).toBe('/api/v1/docs/p%201/a1/images');
    expect(init).toMatchObject({ method: 'POST', body: file, headers: { 'Content-Type': 'image/png' } });
  });
  it('says plainly why an image was refused', async () => {
    api.authFetch.mockResolvedValue({ ok: false, status: 413, json: async () => ({}) });
    await expect(uploadDocImage('p', 'a', file)).rejects.toThrow('That image is too large for a doc (10 MB at most).');
    api.authFetch.mockResolvedValue({ ok: false, status: 422, json: async () => ({ detail: { message: 'only PNG, JPEG, GIF and WebP images can go in a doc.' } }) });
    await expect(uploadDocImage('p', 'a', new File(['x'], 'x.bmp'))).rejects.toThrow('only PNG, JPEG, GIF and WebP');
    expect(api.authFetch.mock.calls.at(-1)[1].headers['Content-Type']).toBe('application/octet-stream');
    api.authFetch.mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error('not JSON'); } });
    await expect(uploadDocImage('p', 'a', file)).rejects.toThrow('Couldn’t add that image (500)');
  });
});

describe('version history', () => {
  const answer = (body) => ({ ok: true, status: 200, json: async () => body });

  it('lists the versions, reads one and restores one, at the doc\'s own address', async () => {
    api.authFetch.mockResolvedValueOnce(answer({ current: { rev: 3 }, versions: [] }));
    expect(await fetchDocHistory('p 1', 'a1')).toEqual({ current: { rev: 3 }, versions: [] });
    expect(api.authFetch.mock.calls[0][0]).toBe('/api/v1/docs/p%201/a1/history');

    api.authFetch.mockResolvedValueOnce(answer({ doc: { rev: 2 } }));
    expect(await fetchDocVersion('p1', 'a1', 2)).toEqual({ rev: 2 });
    expect(api.authFetch.mock.calls[1][0]).toBe('/api/v1/docs/p1/a1/history/2');

    api.authFetch.mockResolvedValueOnce(answer({ doc: { rev: 4 }, replacedRev: 3 }));
    expect(await restoreDocVersion('p1', 'a1', 2)).toEqual({ doc: { rev: 4 }, replacedRev: 3 });
    const [url, init] = api.authFetch.mock.calls[2];
    expect(url).toBe('/api/v1/docs/p1/a1/history/2/restore');
    expect(init.method).toBe('POST');
  });

  it('carries a refusal, as every doc request does', async () => {
    api.authFetch.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ detail: { code: 'no_version', message: 'not kept' } }) });
    await expect(fetchDocVersion('p1', 'a1', 99)).rejects.toMatchObject({ status: 404, code: 'no_version', message: 'not kept' });
  });
});

describe('saved doc themes', () => {
  const THEME = { name: 'Night', font: 'inter', text: '#e6e6e6', background: '#101010', pageWidth: 760, tabs: 'left' };

  it('lists, saves and deletes them at /doc-themes', async () => {
    api.authFetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] })
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ id: 'th_1', ...THEME, createdAt: '2026-12-14T10:00:00Z' }) })
      .mockResolvedValueOnce({ ok: true, status: 204, json: async () => { throw new SyntaxError('no body'); } });
    await expect(fetchDocThemes()).resolves.toEqual([]);
    await expect(createDocTheme(THEME)).resolves.toEqual({ id: 'th_1', ...THEME, createdAt: '2026-12-14T10:00:00Z' });
    await expect(deleteDocTheme('th 1')).resolves.toBeNull();
    const [[listUrl], [saveUrl, save], [deleteUrl, del]] = api.authFetch.mock.calls;
    expect(listUrl).toBe('/api/v1/doc-themes/');
    expect(saveUrl).toBe('/api/v1/doc-themes/');
    expect(save.method).toBe('POST');
    expect(JSON.parse(save.body)).toEqual(THEME);
    expect(deleteUrl).toBe('/api/v1/doc-themes/th%201');
    expect(del.method).toBe('DELETE');
  });

  it('overwrites one at its own address', async () => {
    api.authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'th 1', ...THEME }) });
    await expect(updateDocTheme('th 1', THEME)).resolves.toEqual({ id: 'th 1', ...THEME });
    const [[url, put]] = api.authFetch.mock.calls;
    expect(url).toBe('/api/v1/doc-themes/th%201');
    expect(put.method).toBe('PUT');
    expect(JSON.parse(put.body)).toEqual(THEME);
  });

  it('gives the server\'s reason for a refused save', async () => {
    api.authFetch.mockResolvedValue({
      ok: false, status: 409, json: async () => ({ detail: { code: 'name_taken', message: 'You already have a theme named Night.' } }),
    });
    await expect(createDocTheme(THEME)).rejects.toMatchObject({ status: 409, code: 'name_taken', message: 'You already have a theme named Night.' });
  });

  it.each([
    [409, 'name_reserved'], [409, 'limit_reached'], [403, 'no_person'], [404, 'not_found'], [422, 'invalid_theme'],
  ])('passes a %i refusal on with its code %s', async (status, code) => {
    api.authFetch.mockResolvedValue({ ok: false, status, json: async () => ({ detail: { code, message: `refused: ${code}` } }) });
    await expect(code === 'not_found' ? deleteDocTheme('th_9') : createDocTheme(THEME))
      .rejects.toMatchObject({ status, code, message: `refused: ${code}` });
  });
});

describe('editing together', () => {
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  const asked = () => { const [url, options] = api.authFetch.mock.calls.at(-1); return [options.method || 'GET', url, options.body && JSON.parse(options.body)]; };

  it('numbers an edit only when it is told to', async () => {
    api.authFetch.mockResolvedValue(json({}));
    await postDocOps('p', 'a', { ops: [], tab: 't', clientId: 'c', seq: 3, baseRev: 2, baseHash: 'h' });
    expect(asked()).toEqual(['POST', '/api/v1/docs/p/a/ops', { ops: [], tab: 't', clientId: 'c', seq: 3, baseRev: 2, baseHash: 'h' }]);
    await postDocOps('p', 'a', { ops: [], tab: 't', clientId: 'c' });
    expect(asked()[2]).toEqual({ ops: [], tab: 't', clientId: 'c' });
  });

  it('asks for the doc\'s state, what changed since, and a token', async () => {
    api.authFetch.mockResolvedValue(json({}));
    await fetchDocState('p', 'a', 'c&1');
    expect(asked().slice(0, 2)).toEqual(['GET', '/api/v1/docs/p/a?clientId=c%261']);
    await fetchDocChanges('p', 'a', 'c', { rev: 4, hash: 'h' });
    expect(asked().slice(0, 2)).toEqual(['GET', '/api/v1/docs/p/a/changes?clientId=c&rev=4&hash=h']);
    await joinDoc('p', 'a');
    expect(asked().slice(0, 2)).toEqual(['POST', '/api/v1/docs/p/a/live']);
  });

  it('gives up on a request that gets no answer', async () => {
    api.authFetch.mockImplementation((_url, { signal }) => new Promise((_res, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const failed = expect(fetchDocChanges('p', 'a', 'c', { rev: 4, hash: 'h' })).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
  });
});
