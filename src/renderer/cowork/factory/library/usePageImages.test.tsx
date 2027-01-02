import { render, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ authFetch, BASE: 'http://127.0.0.1:26866/api/v1' }));

import type { PageImagesValue } from './pageImages';
import { usePageImages } from './usePageImages';

const BASE = 'http://127.0.0.1:26866/api/v1';
const PAGE_ID = 'pg_0123456789abcdef0123456789abcdef';
const PATH = `findings/2026-12-03-trace-${PAGE_ID}.md`;
const OTHER_ID = 'pg_' + 'a'.repeat(32);
const OTHER_PATH = `plan/2026-12-03-other-${OTHER_ID}.md`;
const MMDC_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 1200 600" style="max-width: 1200px;">'
  + '<rect width="1200" height="600" fill="#3a6ea5"/></svg>';

let made = 0;
const createUrl = vi.fn<(blob: Blob) => string>(() => `blob:image-${++made}`);
const revokeUrl = vi.fn<(url: string) => void>();

type Reply = { status: number; ok: boolean; blob: () => Promise<Blob>; json: () => Promise<unknown> };
/* The route's answer: an image's bytes, or its own refusal body for a 404. */
function reply(status: number, type = 'image/png', body: BlobPart = new Uint8Array([1, 2, 3]),
  json: unknown = status === 404 ? { detail: 'not_found' } : {}): Reply {
  return { status, ok: status >= 200 && status < 300, blob: async () => new Blob([body], { type }), json: async () => json };
}

/* A request that settles when the test says, and rejects when its signal aborts. */
function pending() {
  let answer!: (value: Reply) => void;
  let signal!: AbortSignal;
  authFetch.mockImplementationOnce((_url: string, init: RequestInit) => {
    signal = init.signal!;
    return new Promise((resolve, reject) => {
      answer = resolve;
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  });
  return { answer: (value: Reply) => answer(value), signal: () => signal };
}

/* A request that settles only when the test says, as a server that ignores the abort. */
function deaf() {
  let answer!: (value: Reply) => void;
  authFetch.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  return (value: Reply) => answer(value);
}

const asked = () => authFetch.mock.calls.map(([url]) => String(url).split('/files/')[1]);

beforeEach(() => {
  made = 0;
  authFetch.mockReset().mockResolvedValue(reply(200));
  createUrl.mockClear();
  revokeUrl.mockClear();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createUrl;
    static revokeObjectURL = revokeUrl;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type Props = { pageId: string; path: string | undefined; text: string };
const mount = (props: Props, wrapper?: typeof StrictMode) =>
  renderHook(({ pageId, path, text }: Props) => usePageImages(pageId, path, text), { initialProps: props, wrapper });

/* One kept path settled: loads it and waits for its answer. */
async function settled(value: PageImagesValue, path: string) {
  value.images.load(path, value.generation);
  await waitFor(() => expect(value.images.current(path)).toBeDefined());
  return value.images.current(path);
}

/* The reader's images: each asks for its path in its own effect, as LibraryImage does. */
function Asks({ value: { images, generation }, path }: { value: PageImagesValue; path: string }) {
  useEffect(() => {
    images.load(path, generation);
  }, [images, generation, path]);
  return null;
}
function readerOf(value: { current: PageImagesValue | null }) {
  return function Reader({ text, paths, version }: { text: string; paths: string[]; version?: number }) {
    value.current = usePageImages(PAGE_ID, PATH, text, version);
    return value.current && paths.map(path => <Asks key={path} value={value.current!} path={path} />);
  };
}

describe('usePageImages', () => {
  it('answers null for a page with no stored path, so its images stay alt text', () => {
    const { result } = mount({ pageId: PAGE_ID, path: undefined, text: '![a](x.png)' });
    expect(result.current).toBeNull();
  });

  it('classifies sources against the page\'s own path', () => {
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    expect(result.current!.images.source('../images/x.png')).toEqual({ kind: 'file', path: 'images/x.png' });
    expect(result.current!.images.source('http://127.0.0.1:26866/api/v1/health')).toEqual({ kind: 'refused' });
  });

  it('asks for a kept path once per generation and shares its URL with every reader', async () => {
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    const { images } = result.current!;
    expect(images.current('images/x.png')).toBeUndefined();
    images.load('images/x.png', 0);
    const shown = await settled(result.current!, 'images/x.png');
    expect(shown).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false });
    images.load('images/x.png', 0);
    expect(images.current('images/x.png')).toBe(shown);
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe(`${BASE}/factory/library/pages/${PAGE_ID}/files/images/x.png`);
  });

  it.each([
    ['a 404 with the route\'s own refusal', reply(404), 'notFound'],
    ['a 404 from a sidecar without the route', reply(404, 'application/json', '', { detail: 'Not Found' }), 'failed'],
    ['a 404 with no JSON body', { ...reply(404), json: async () => { throw new SyntaxError('Unexpected token'); } }, 'failed'],
    ['a 413', reply(413, 'application/json'), 'tooLarge'],
    ['a 401', reply(401, 'application/json'), 'failed'],
    ['a 500', reply(500, 'application/json'), 'failed'],
    ['a 200 with text/html', reply(200, 'text/html'), 'failed'],
  ])('answers %s as %s, with no URL', async (_label, answer, kind) => {
    authFetch.mockResolvedValue(answer);
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    expect(await settled(result.current!, 'images/x.png')).toEqual({ kind });
    expect(createUrl).not.toHaveBeenCalled();
  });

  it('answers a request that throws as failed', async () => {
    authFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    expect(await settled(result.current!, 'images/x.png')).toEqual({ kind: 'failed' });
  });

  it('answers a path whose URL can\'t be built as failed, and sends nothing', async () => {
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    expect(await settled(result.current!, 'findings/\ud800.png')).toEqual({ kind: 'failed' });
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('gives an SVG sized only by its viewBox that size before it makes the URL', async () => {
    authFetch.mockResolvedValue(reply(200, 'image/svg+xml', MMDC_SVG));
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    expect(await settled(result.current!, 'images/flow.svg')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: true });
    const blob = createUrl.mock.calls[0][0];
    expect(blob.type).toBe('image/svg+xml');
    const root = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml').documentElement;
    expect([root.getAttribute('width'), root.getAttribute('height')]).toEqual(['1200', '600']);
    expect(root.querySelector('rect')).not.toBeNull();
  });

  it('keeps an SVG\'s bytes as they are when they aren\'t UTF-8', async () => {
    const latin1 = new Uint8Array([...new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 6"><text>caf'), 0xe9,
      ...new TextEncoder().encode('</text></svg>')]);
    authFetch.mockResolvedValue(reply(200, 'image/svg+xml', latin1));
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    await settled(result.current!, 'images/flow.svg');
    expect(new Uint8Array(await createUrl.mock.calls[0][0].arrayBuffer())).toEqual(latin1);
  });

  it('bounds each request with a timeout as well as the page\'s signal', async () => {
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await settled(result.current!, 'images/x.png');
    expect(timeout).toHaveBeenCalledWith(10_000);
    timeout.mockRestore();
  });

  it('runs at most four reads at once, in the order asked, and starts each timeout as its read leaves the queue', async () => {
    const reads = Array.from({ length: 6 }, () => pending());
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    const { images } = result.current!;
    for (let index = 1; index <= 6; index += 1) images.load(`images/${index}.png`, 0);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(4));
    expect(timeout).toHaveBeenCalledTimes(4);
    reads[0].answer(reply(200));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(5));
    expect(timeout).toHaveBeenCalledTimes(5);
    reads[1].answer(reply(404));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(6));
    expect(asked()).toEqual(['images/1.png', 'images/2.png', 'images/3.png', 'images/4.png', 'images/5.png', 'images/6.png']);
    timeout.mockRestore();
  });

  it('keeps the generation and the value when the page renders again unchanged', () => {
    const { result, rerender } = mount({ pageId: PAGE_ID, path: PATH, text: 'one' });
    const before = result.current;
    rerender({ pageId: PAGE_ID, path: PATH, text: 'one' });
    expect(result.current).toBe(before);
    expect(result.current!.generation).toBe(0);
  });

  it('tells its listeners when an answer settles, until they stop listening', async () => {
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    const listener = vi.fn();
    const stop = result.current!.images.subscribe(listener);
    await settled(result.current!, 'images/x.png');
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    await settled(result.current!, 'images/y.png');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('remembers an image\'s natural size for the page', () => {
    const { result } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    const { images } = result.current!;
    expect(images.size('images/x.png')).toBeUndefined();
    images.remember('images/x.png', { width: 640, height: 480 });
    expect(images.size('images/x.png')).toEqual({ width: 640, height: 480 });
  });
});

describe('usePageImages across versions', () => {
  it('asks again for every image a new version names, keeping each earlier answer until the new one settles', async () => {
    authFetch.mockImplementation(async (url: string) => (url.endsWith('missing.png') ? reply(404)
      : url.endsWith('broken.png') ? reply(500) : url.endsWith('large.png') ? reply(413, 'application/json') : reply(200)));
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const paths = ['images/x.png', 'images/missing.png', 'images/broken.png', 'images/large.png'];
    const view = render(<Reader text="one" paths={paths} />);
    const { images } = value.current!;
    await waitFor(() => expect(paths.map(path => images.current(path)?.kind)).toEqual(['shown', 'notFound', 'failed', 'tooLarge']));
    expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false });
    images.remember('images/x.png', { width: 640, height: 480 });

    const answers = paths.map(() => pending());
    view.rerender(<Reader text="two" paths={paths} />);
    expect(value.current!.images).toBe(images);
    expect(value.current!.generation).toBe(1);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(8));
    expect(asked().slice(4)).toEqual(paths);
    expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false });
    expect(images.current('images/missing.png')).toEqual({ kind: 'notFound' });
    expect(images.current('images/large.png')).toEqual({ kind: 'tooLarge' });

    for (const answer of answers) answer.answer(reply(200));
    await waitFor(() => expect(images.current('images/large.png')).toEqual({ kind: 'shown', url: 'blob:image-5', vector: false }));
    expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-2', vector: false });
    expect(images.current('images/missing.png')).toEqual({ kind: 'shown', url: 'blob:image-3', vector: false });
    expect(images.current('images/broken.png')).toEqual({ kind: 'shown', url: 'blob:image-4', vector: false });
    expect(revokeUrl.mock.calls).toEqual([['blob:image-1']]);
    expect(images.size('images/x.png')).toBeUndefined();
  });

  it('asks again when a new version keeps the same text, since a save can rewrite an image in place', async () => {
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const paths = ['images/x.png'];
    const view = render(<Reader text="same" paths={paths} version={1} />);
    const { images } = value.current!;
    await waitFor(() => expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false }));

    view.rerender(<Reader text="same" paths={paths} version={1} />);
    expect(value.current!.generation).toBe(0);
    view.rerender(<Reader text="same" paths={paths} version={2} />);
    expect(value.current!.generation).toBe(1);
    await waitFor(() => expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-2', vector: false }));
    expect(asked()).toEqual(['images/x.png', 'images/x.png']);
    expect(revokeUrl.mock.calls).toEqual([['blob:image-1']]);
  });

  it('shows a file deleted since the last version as missing, and revokes its URL', async () => {
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const view = render(<Reader text="one" paths={['images/x.png']} />);
    await waitFor(() => expect(value.current!.images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false }));
    authFetch.mockResolvedValue(reply(404));
    view.rerender(<Reader text="two" paths={['images/x.png']} />);
    await waitFor(() => expect(value.current!.images.current('images/x.png')).toEqual({ kind: 'notFound' }));
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
  });

  it('starts a new read when a new version needs a path an older read still waits on, and drops the older answer', async () => {
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const older = pending();
    const view = render(<Reader text="one" paths={['images/x.png']} />);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    const newer = deaf();
    view.rerender(<Reader text="two" paths={['images/x.png']} />);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    expect(older.signal().aborted).toBe(true);
    newer(reply(200));
    await waitFor(() => expect(value.current!.images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false }));
    expect(createUrl).toHaveBeenCalledTimes(1);
  });

  it('makes no URL from an older read\'s answer that arrives after a newer read started', async () => {
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const older = deaf();
    const view = render(<Reader text="one" paths={['images/x.png']} />);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    const newer = deaf();
    view.rerender(<Reader text="two" paths={['images/x.png']} />);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    older(reply(200));
    newer(reply(200));
    await waitFor(() => expect(value.current!.images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false }));
    expect(createUrl).toHaveBeenCalledTimes(1);
  });

  it('drops the images a new version no longer names once it renders: their reads stop and their URLs are revoked', async () => {
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const reads: AbortSignal[] = [];
    authFetch.mockImplementation((url: string, init: RequestInit) => {
      reads.push(init.signal!);
      return url.endsWith('waiting.png') ? new Promise(() => {}) : Promise.resolve(reply(200));
    });
    const view = render(<Reader text="one" paths={['images/kept.png', 'images/gone.png', 'images/waiting.png']} />);
    const { images } = value.current!;
    await waitFor(() => expect(images.current('images/gone.png')).toEqual({ kind: 'shown', url: 'blob:image-2', vector: false }));
    images.remember('images/gone.png', { width: 10, height: 10 });

    view.rerender(<Reader text="two" paths={['images/kept.png']} />);
    expect(images.current('images/gone.png')).toBeUndefined();
    expect(images.current('images/waiting.png')).toBeUndefined();
    expect(images.size('images/gone.png')).toBeUndefined();
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-2');
    expect(reads[2].aborted).toBe(true);
    await waitFor(() => expect(images.current('images/kept.png')).toEqual({ kind: 'shown', url: 'blob:image-3', vector: false }));
  });

  it('sends nothing for a queued read that a new version drops before it starts', async () => {
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const reads = Array.from({ length: 4 }, () => pending());
    const paths = ['images/1.png', 'images/2.png', 'images/3.png', 'images/4.png', 'images/5.png'];
    const view = render(<Reader text="one" paths={paths} />);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(4));
    view.rerender(<Reader text="two" paths={[]} />);
    for (const read of reads) expect(read.signal().aborted).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(asked()).not.toContain('images/5.png');
  });

  it('counts a URL the browser could not draw as unsupported, and asks again at the next version', async () => {
    const value: { current: PageImagesValue | null } = { current: null };
    const Reader = readerOf(value);
    const view = render(<Reader text="one" paths={['images/x.png']} />);
    const { images } = value.current!;
    await waitFor(() => expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false }));
    const listener = vi.fn();
    images.subscribe(listener);
    images.broken('images/x.png', 'blob:other');
    expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false });
    images.broken('images/x.png', 'blob:image-1');
    expect(images.current('images/x.png')).toEqual({ kind: 'unsupported' });
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
    expect(listener).toHaveBeenCalledTimes(1);
    images.load('images/x.png', 0);
    expect(authFetch).toHaveBeenCalledTimes(1);

    view.rerender(<Reader text="two" paths={['images/x.png']} />);
    await waitFor(() => expect(images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-2', vector: false }));
    expect(authFetch).toHaveBeenCalledTimes(2);
  });
});

describe('usePageImages when the page goes', () => {
  it.each([
    ['another page', { pageId: OTHER_ID, path: OTHER_PATH }],
    ['the same page at another path', { pageId: PAGE_ID, path: OTHER_PATH }],
  ])('drops the old page\'s images when the reader shows %s', async (_label, next) => {
    const { result, rerender } = mount({ pageId: PAGE_ID, path: PATH, text: 'one' });
    const old = result.current!.images;
    await settled(result.current!, 'images/x.png');
    rerender({ pageId: PAGE_ID, path: PATH, text: 'two' });
    const waiting = pending();
    old.load('images/y.png', 1);

    rerender({ ...next, text: 'two' });
    expect(result.current!.images).not.toBe(old);
    expect(result.current!.generation).toBe(0);
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
    expect(waiting.signal().aborted).toBe(true);
    expect(old.current('images/y.png')).toBeUndefined();
    expect(result.current!.images.current('images/x.png')).toBeUndefined();
  });

  it('answers null once the page loses its stored path, and a store again when it gains one', async () => {
    const { result, rerender } = mount({ pageId: PAGE_ID, path: PATH, text: 'one' });
    await settled(result.current!, 'images/x.png');
    rerender({ pageId: PAGE_ID, path: undefined, text: 'one' });
    expect(result.current).toBeNull();
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
    rerender({ pageId: PAGE_ID, path: PATH, text: 'one' });
    expect(result.current).toEqual({ images: expect.anything(), generation: 0 });
  });

  it('aborts its requests and revokes its URLs on unmount', async () => {
    const { result, unmount } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    const { images } = result.current!;
    await settled(result.current!, 'images/x.png');
    const waiting = pending();
    images.load('images/y.png', 0);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    unmount();
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
    expect(waiting.signal().aborted).toBe(true);
  });

  it('makes no URL from an answer that arrives after the page was dropped', async () => {
    const answer = deaf();
    const { result, unmount } = mount({ pageId: PAGE_ID, path: PATH, text: '' });
    result.current!.images.load('images/x.png', 0);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    unmount();
    answer(reply(200));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(createUrl).not.toHaveBeenCalled();
  });

  it('stays usable after StrictMode runs its effects twice on mount', async () => {
    const { result, unmount } = mount({ pageId: PAGE_ID, path: PATH, text: '' }, StrictMode);
    const waiting = pending();
    result.current!.images.load('images/x.png', 0);
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    expect(waiting.signal().aborted).toBe(false);
    waiting.answer(reply(200));
    await waitFor(() => expect(result.current!.images.current('images/x.png')).toEqual({ kind: 'shown', url: 'blob:image-1', vector: false }));
    unmount();
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
  });
});
