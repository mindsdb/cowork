// Where a web <video> plays from (ENG-6072): a signed link to the file, asked
// for again before it expires and after a playback error, else a blob.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('../../../../platform/host', () => ({
  host: { isElectron: false, isWeb: true, isLocalApiOrigin: () => false, getApiOrigin: () => 'https://app.example' },
}));
vi.mock('../../../hooks/useBlobImage', () => ({
  useBlobImage: (url) => ({ src: url ? `blob:${url}` : '', failed: false }),
}));

import { useVideoSrc } from './useVideoReview';

const FILE = 'https://app.example/api/v1/artifacts/drafts/p1/abc/promo.mp4';
const now = () => Math.floor(Date.now() / 1000);

afterEach(() => vi.useRealTimers());

describe('useVideoSrc on the web', () => {
  let mint;
  beforeEach(() => {
    let n = 0;
    mint = vi.fn(async () => { n += 1; return { url: `https://draft.example/_t/tok${n}/promo.mp4`, expiresAt: now() + 1800 }; });
  });

  it('plays the signed link, not a blob, and renews it before it expires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { result } = renderHook(() => useVideoSrc(FILE, mint));
    await act(async () => {});
    expect(result.current.src).toBe('https://draft.example/_t/tok1/promo.mp4');
    expect(mint).toHaveBeenCalledWith(FILE);
    await act(async () => { await vi.advanceTimersByTimeAsync(29 * 60 * 1000); });
    expect(result.current.src).toBe('https://draft.example/_t/tok2/promo.mp4');
  });

  it('asks for a new link once after a playback error, then gives up', async () => {
    const { result } = renderHook(() => useVideoSrc(FILE, mint));
    await waitFor(() => expect(result.current.src).toContain('tok1'));
    let retried;
    act(() => { retried = result.current.refresh(); });
    expect(retried).toBe(true);
    await waitFor(() => expect(result.current.src).toContain('tok2'));
    // A fresh link that fails too isn't expired: no loop of new links.
    act(() => { retried = result.current.refresh(); });
    expect(retried).toBe(false);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('falls back to a blob where the server has no links', async () => {
    mint.mockRejectedValue(Object.assign(new Error('no'), { status: 404, code: 'media_links_unavailable' }));
    const { result } = renderHook(() => useVideoSrc(FILE, mint));
    await waitFor(() => expect(result.current.src).toBe(`blob:${FILE}`));
    expect(result.current.failed).toBe(false);
    expect(result.current.refresh()).toBe(false);
  });

  it('fails on a refusal (zero data retention, the switch off)', async () => {
    mint.mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));
    const { result } = renderHook(() => useVideoSrc(FILE, mint));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.src).toBe('');
  });

  it('reads a blob when no links are on', () => {
    const { result } = renderHook(() => useVideoSrc(FILE));
    expect(result.current.src).toBe(`blob:${FILE}`);
  });
});
