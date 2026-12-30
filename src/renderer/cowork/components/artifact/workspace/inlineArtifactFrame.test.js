import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inlineHtmlFromApi } from '../../../lib/inlineHtmlAssets';
import {
  absoluteDraftUrl,
  comparisonSideRevisions,
  inlineArtifactFrameDocument,
  revisionFilesRootUrl,
  useInlinedFrameDocument,
} from './inlineArtifactFrame';

vi.mock('../../../../platform/host', () => ({
  host: { getApiOrigin: () => 'http://127.0.0.1:4000' },
}));
vi.mock('../../../lib/inlineHtmlAssets', () => ({ inlineHtmlFromApi: vi.fn() }));
// The image proxy is its own suite (onlineImageProxy.test.js): here it marks
// what it was given, so a test can see the online-image pass ran last.
vi.mock('../onlineImageProxy', () => ({
  withOnlineImages: vi.fn(async (html) => (html.includes('https://') ? `${html}<!-- images -->` : html)),
}));

const DOC_URL = 'http://127.0.0.1:4000/api/v1/artifacts/drafts/p/a/index.html';
const HTML = '<html><head></head><body><img src="local.png"></body></html>';

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

beforeEach(() => {
  inlineHtmlFromApi.mockReset();
});

describe('absoluteDraftUrl', () => {
  it('prefixes an origin-relative draft URL with the API origin', () => {
    expect(absoluteDraftUrl('/api/v1/artifacts/drafts/p/a/index.html')).toBe(DOC_URL);
  });

  it('keeps an absolute URL', () => {
    expect(absoluteDraftUrl('http://other.test/x/index.html')).toBe('http://other.test/x/index.html');
  });

  it('returns an empty string for no URL', () => {
    expect(absoluteDraftUrl('')).toBe('');
    expect(absoluteDraftUrl(undefined)).toBe('');
  });
});

describe('inlineArtifactFrameDocument', () => {
  it('inlines from the document folder with the parameters Preview uses', async () => {
    inlineHtmlFromApi.mockResolvedValue('inlined');
    const controller = new AbortController();

    await expect(
      inlineArtifactFrameDocument(HTML, DOC_URL, { signal: controller.signal }),
    ).resolves.toBe('inlined');
    expect(inlineHtmlFromApi).toHaveBeenCalledWith(HTML, {
      rootUrl: 'http://127.0.0.1:4000/api/v1/artifacts/drafts/p/a/',
      filePath: 'index.html',
      signal: controller.signal,
      chatWorkspaces: false,
    });
  });

  it.each([
    ['an empty URL', ''],
    ['a data: URL', 'data:text/html,<p>x</p>'],
    ['a blob: URL', 'blob:http://127.0.0.1:4000/0b7c'],
    ['another origin', 'http://evil.test/api/v1/artifacts/drafts/p/a/index.html'],
  ])('returns the document unchanged for %s', async (_name, url) => {
    await expect(inlineArtifactFrameDocument(HTML, url)).resolves.toBe(HTML);
    expect(inlineHtmlFromApi).not.toHaveBeenCalled();
  });

  it('swaps in online images after inlining, and without a folder to inline from', async () => {
    const page = '<img src="https://example.com/logo.png">';
    inlineHtmlFromApi.mockResolvedValue(`${page}<i>inlined</i>`);
    await expect(inlineArtifactFrameDocument(page, DOC_URL)).resolves.toBe(`${page}<i>inlined</i><!-- images -->`);
    await expect(inlineArtifactFrameDocument(page, '')).resolves.toBe(`${page}<!-- images -->`);
  });

  /* ENG-5509: an earlier version shows its own images, not today's. */
  it("reads a revision's files from that revision, falling back to the draft's", async () => {
    inlineHtmlFromApi.mockResolvedValue('inlined');

    await inlineArtifactFrameDocument(HTML, DOC_URL, { revisionId: 'r 3' });

    expect(inlineHtmlFromApi).toHaveBeenCalledWith(HTML, expect.objectContaining({
      rootUrl: 'http://127.0.0.1:4000/api/v1/artifacts/workspace/p/a/revisions/r%203/files/',
      fallbackRootUrl: 'http://127.0.0.1:4000/api/v1/artifacts/drafts/p/a/',
      filePath: 'index.html',
      chatWorkspaces: false,
    }));
  });

  it.each(['http://a1.localhost:41000/_t/c/', ''])('hands the inliner the base %j', async (base) => {
    inlineHtmlFromApi.mockResolvedValue('inlined');
    await inlineArtifactFrameDocument(HTML, DOC_URL, { base });
    expect(inlineHtmlFromApi).toHaveBeenCalledWith(HTML, expect.objectContaining({ baseUrl: base }));
  });

  it('fills the map of data: copies it is handed, and empties it when inlining fails', async () => {
    const originals = new Map();
    inlineHtmlFromApi.mockImplementation(async (html, options) => {
      options.originals.set('data:x', 'assets/x.png');
      return 'inlined';
    });
    await inlineArtifactFrameDocument(HTML, DOC_URL, { originals });
    expect([...originals]).toEqual([['data:x', 'assets/x.png']]);

    inlineHtmlFromApi.mockImplementation(async (html, options) => {
      options.originals.set('data:y', 'y.png');
      throw new Error('boom');
    });
    await inlineArtifactFrameDocument(HTML, DOC_URL, { originals });
    expect(originals.size).toBe(0);
  });

  it('returns the document unchanged when the inliner throws', async () => {
    inlineHtmlFromApi.mockRejectedValue(new Error('boom'));
    await expect(inlineArtifactFrameDocument(HTML, DOC_URL)).resolves.toBe(HTML);
  });
});

describe('revisionFilesRootUrl', () => {
  it('encodes an odd revision id into one segment', () => {
    expect(revisionFilesRootUrl(DOC_URL, '../../x?y#z'))
      .toBe('http://127.0.0.1:4000/api/v1/artifacts/workspace/p/a/revisions/..%2F..%2Fx%3Fy%23z/files/');
  });

  it("names the revision's copy of the page's folder", () => {
    expect(revisionFilesRootUrl(DOC_URL, 'r3'))
      .toBe('http://127.0.0.1:4000/api/v1/artifacts/workspace/p/a/revisions/r3/files/');
    expect(revisionFilesRootUrl('http://127.0.0.1:4000/api/v1/artifacts/drafts/p/a/site/q%203.html', 'r3'))
      .toBe('http://127.0.0.1:4000/api/v1/artifacts/workspace/p/a/revisions/r3/files/site/');
  });

  it.each([
    ['no revision', DOC_URL, ''],
    ['another origin', 'http://evil.test/api/v1/artifacts/drafts/p/a/index.html', 'r3'],
    ['another route', 'http://127.0.0.1:4000/api/v1/projects/p/files-raw/index.html', 'r3'],
    ['a .. revision', DOC_URL, '..'],
    ['a . revision', DOC_URL, '.'],
    ['an encoded .. revision', DOC_URL, '%2E%2E'],
    ['a .. project in the draft URL', 'http://127.0.0.1:4000/api/v1/artifacts/drafts/%2e%2e/a/index.html', 'r3'],
  ])('is empty for %s', (_name, url, revisionId) => {
    expect(revisionFilesRootUrl(url, revisionId)).toBe('');
  });
});

describe('comparisonSideRevisions', () => {
  it('reads saved revisions by id and the draft for anything not saved', () => {
    expect(comparisonSideRevisions({ kind: 'revision', before: { id: 'r1' }, after: { id: 'r9' } }))
      .toEqual({ before: 'r1', after: '' });
    expect(comparisonSideRevisions({ kind: 'publish', before: { id: 'r1' }, after: { id: 'r2' } }))
      .toEqual({ before: 'r1', after: 'r2' });
    expect(comparisonSideRevisions({ kind: 'agent', before: { id: 'r1' } })).toEqual({ before: '', after: '' });
    expect(comparisonSideRevisions(null)).toEqual({ before: '', after: '' });
  });
});

describe('useInlinedFrameDocument', () => {
  it('hands back the data: copies of the document it shows, and asks for a revision by id', async () => {
    inlineHtmlFromApi.mockImplementation(async (html, options) => {
      options.originals.set('data:x', 'assets/x.png');
      return 'inlined';
    });

    const { result } = renderHook(() => useInlinedFrameDocument(HTML, DOC_URL, { revisionId: 'r3' }));
    await act(async () => {});

    expect(result.current.content).toBe('inlined');
    expect(result.current.originals.get('data:x')).toBe('assets/x.png');
    expect(inlineHtmlFromApi.mock.calls[0][1].rootUrl).toContain('/revisions/r3/files/');
  });

  it('returns the document in the same render when nothing can be inlined', () => {
    const { result } = renderHook(() => useInlinedFrameDocument(HTML, ''));
    expect(result.current).toMatchObject({ content: HTML, pending: false });
    expect(inlineHtmlFromApi).not.toHaveBeenCalled();
  });

  it('runs for online images even with nothing to inline', async () => {
    const page = '<img src="https://example.com/logo.png">';
    const { result } = renderHook(() => useInlinedFrameDocument(page, ''));
    expect(result.current).toMatchObject({ content: null, pending: true });
    await act(async () => {});
    expect(result.current).toMatchObject({ content: `${page}<!-- images -->`, pending: false });
    expect(inlineHtmlFromApi).not.toHaveBeenCalled();
  });

  it('is pending until the inliner finishes', async () => {
    const read = deferred();
    inlineHtmlFromApi.mockReturnValue(read.promise);

    const { result } = renderHook(() => useInlinedFrameDocument(HTML, DOC_URL));
    expect(result.current).toMatchObject({ content: null, pending: true });

    await act(async () => { read.resolve('inlined'); });
    expect(result.current).toMatchObject({ content: 'inlined', pending: false });
  });

  it('never returns the previous document after the input changes', async () => {
    const first = deferred();
    const second = deferred();
    inlineHtmlFromApi
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { result, rerender } = renderHook(
      ({ html }) => useInlinedFrameDocument(html, DOC_URL),
      { initialProps: { html: 'one' } },
    );
    await act(async () => { first.resolve('one inlined'); });
    expect(result.current.content).toBe('one inlined');

    rerender({ html: 'two' });
    expect(result.current).toMatchObject({ content: null, pending: true });

    await act(async () => { second.resolve('two inlined'); });
    expect(result.current).toMatchObject({ content: 'two inlined', pending: false });
  });

  it('cancels a run when the input changes and ignores its result', async () => {
    const first = deferred();
    const second = deferred();
    inlineHtmlFromApi
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { result, rerender } = renderHook(
      ({ html }) => useInlinedFrameDocument(html, DOC_URL),
      { initialProps: { html: 'one' } },
    );
    const firstSignal = inlineHtmlFromApi.mock.calls[0][1].signal;

    rerender({ html: 'two' });
    expect(firstSignal.aborted).toBe(true);

    await act(async () => { first.resolve('one inlined'); });
    expect(result.current).toMatchObject({ content: null, pending: true });

    await act(async () => { second.resolve('two inlined'); });
    expect(result.current.content).toBe('two inlined');
  });

  it('runs again for a new base, never handing back the previous document', async () => {
    inlineHtmlFromApi.mockImplementation(async (html, options) => `based on ${options.baseUrl}`);
    const { result, rerender } = renderHook(
      ({ base }) => useInlinedFrameDocument(HTML, DOC_URL, { base }),
      { initialProps: { base: 'one/' } },
    );
    await act(async () => {});
    expect(result.current.content).toBe('based on one/');

    rerender({ base: 'two/' });
    expect(result.current).toMatchObject({ content: null, pending: true });
    await act(async () => {});
    expect(result.current.content).toBe('based on two/');
  });

  it.each([
    ['a document to inline', HTML, DOC_URL],
    ['a document with nothing to inline', HTML, ''],
  ])('is pending and runs nothing while disabled: %s', async (_name, html, url) => {
    const { result } = renderHook(() => useInlinedFrameDocument(html, url, { enabled: false }));
    await act(async () => {});
    expect(result.current).toMatchObject({ content: null, pending: true });
    expect(inlineHtmlFromApi).not.toHaveBeenCalled();
  });

  it('cancels the run on unmount', () => {
    inlineHtmlFromApi.mockReturnValue(new Promise(() => {}));
    const { unmount } = renderHook(() => useInlinedFrameDocument(HTML, DOC_URL));
    const { signal } = inlineHtmlFromApi.mock.calls[0][1];

    unmount();
    expect(signal.aborted).toBe(true);
  });
});
