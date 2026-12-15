import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchAuthenticatedResponse = vi.fn();
vi.mock('../../lib/authenticatedResource', () => ({
  fetchAuthenticatedResponse: (...a) => fetchAuthenticatedResponse(...a),
}));
vi.mock('../../../platform/host', () => ({
  host: { getApiOrigin: () => 'http://127.0.0.1:26866' },
}));

import {
  clearOnlineImageCache,
  imageProxyUrl,
  proxiedImageDataUrl,
  restoreOnlineImageUrls,
  withOnlineImages,
} from './onlineImageProxy';

const LOGO = 'https://example.com/logo.png?a=1&b=2';
const PNG_BYTES = new Uint8Array([137, 80, 78, 71]);

function imageResponse(type = 'image/png') {
  return new Response(new Blob([PNG_BYTES], { type }), { headers: { 'Content-Type': type } });
}

beforeEach(() => {
  clearOnlineImageCache();
  fetchAuthenticatedResponse.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('proxiedImageDataUrl', () => {
  it('asks the proxy with the URL encoded and answers a data: URL', async () => {
    fetchAuthenticatedResponse.mockResolvedValue(imageResponse());
    const dataUrl = await proxiedImageDataUrl(LOGO);
    expect(fetchAuthenticatedResponse).toHaveBeenCalledWith(
      `http://127.0.0.1:26866/api/v1/assets/image?url=${encodeURIComponent(LOGO)}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(imageProxyUrl(LOGO)).toBe(fetchAuthenticatedResponse.mock.calls[0][0]);
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('asks once per session', async () => {
    fetchAuthenticatedResponse.mockResolvedValue(imageResponse());
    await proxiedImageDataUrl(LOGO);
    await proxiedImageDataUrl(LOGO);
    expect(fetchAuthenticatedResponse).toHaveBeenCalledTimes(1);
  });

  it('keeps a refusal but asks again after a failure that may pass', async () => {
    fetchAuthenticatedResponse.mockRejectedValue(Object.assign(new Error('refused'), { status: 403 }));
    expect(await proxiedImageDataUrl(LOGO)).toBeNull();
    expect(await proxiedImageDataUrl(LOGO)).toBeNull();
    expect(fetchAuthenticatedResponse).toHaveBeenCalledTimes(1);

    const other = 'https://example.com/flaky.png';
    fetchAuthenticatedResponse.mockRejectedValue(Object.assign(new Error('bad gateway'), { status: 502 }));
    expect(await proxiedImageDataUrl(other)).toBeNull();
    fetchAuthenticatedResponse.mockResolvedValue(imageResponse());
    expect(await proxiedImageDataUrl(other)).toMatch(/^data:image\/png/);
  });

  it('refuses an answer that is not an image', async () => {
    fetchAuthenticatedResponse.mockResolvedValue(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
    expect(await proxiedImageDataUrl(LOGO)).toBeNull();
  });
});

describe('withOnlineImages', () => {
  it('rewrites the images the proxy returns and leaves the failed ones as written', async () => {
    fetchAuthenticatedResponse.mockImplementation(async (url) => {
      if (url.includes('missing')) throw Object.assign(new Error('nope'), { status: 404 });
      return imageResponse();
    });
    const html = '<img src="https://example.com/logo.png"><img src="https://example.com/missing.png">';
    const out = await withOnlineImages(html);
    expect(out).toMatch(/^<img src="data:image\/png;base64,[^"]+"><img src="https:\/\/example.com\/missing.png">$/);
  });

  it('hands back the page itself when it names no online image', async () => {
    const html = '<img src="local.png">';
    expect(await withOnlineImages(html)).toBe(html);
    expect(fetchAuthenticatedResponse).not.toHaveBeenCalled();
  });

  it('waits a bounded time, then shows what arrived; the rest is cached for the next open', async () => {
    vi.useFakeTimers();
    let release;
    const load = vi.fn((url) => (url.includes('slow')
      ? new Promise((resolve) => { release = () => resolve('data:image/png;base64,SLOW'); })
      : Promise.resolve('data:image/png;base64,FAST')));
    const html = '<img src="https://e.com/fast.png"><img src="https://e.com/slow.png">';
    const pending = withOnlineImages(html, { waitMs: 1500, load });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await pending).toBe('<img src="data:image/png;base64,FAST"><img src="https://e.com/slow.png">');
    release();
  });

  it('stops waiting when the preview goes away', async () => {
    const controller = new AbortController();
    const load = () => new Promise(() => {});
    const html = '<img src="https://e.com/a.png">';
    const pending = withOnlineImages(html, { waitMs: 60_000, signal: controller.signal, load });
    controller.abort();
    expect(await pending).toBe(html);
  });
});

describe('restoreOnlineImageUrls', () => {
  it('turns an image this module put in back into the URL the page wrote', async () => {
    fetchAuthenticatedResponse.mockResolvedValue(imageResponse());
    const dataUrl = await proxiedImageDataUrl(LOGO);
    expect(restoreOnlineImageUrls(`<b>Hi</b><img src="${dataUrl}">`))
      .toBe('<b>Hi</b><img src="https://example.com/logo.png?a=1&amp;b=2">');
    expect(restoreOnlineImageUrls('<img src="data:image/gif;base64,OTHER">')).toBe('<img src="data:image/gif;base64,OTHER">');
    expect(restoreOnlineImageUrls(undefined)).toBeUndefined();
  });
});
