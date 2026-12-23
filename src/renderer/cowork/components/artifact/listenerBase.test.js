import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  getApiOrigin: () => 'http://127.0.0.1:26866',
  forgetPreviewListener: vi.fn(),
}));
vi.mock('../../../platform/host', () => ({ host }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({ createDraftLink: vi.fn() }));
vi.mock('../../../lib/previewListener', () => ({
  previewListenerUsable: vi.fn(),
  previewListenerPossible: vi.fn(),
}));

import { previewListenerPossible, previewListenerUsable } from '../../../lib/previewListener';
import { createDraftLink } from '../../lib/artifactWorkspaceApi';
import { listenerBaseFor, useListenerBase } from './listenerBase';

const LINK = 'http://a1b2.localhost:41000/_t/v1.cap.sig/index.html';
const DRAFT = '/api/v1/artifacts/drafts/local/abcd/reports/q4.html';
const BASE = 'http://a1b2.localhost:41000/_t/v1.cap.sig/reports/';
const OFF = { ready: true, usable: false, baseUrl: '' };
const WAITING = { ready: false, usable: false, baseUrl: '' };

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  createDraftLink.mockReset();
  previewListenerPossible.mockReturnValue(true);
  previewListenerUsable.mockResolvedValue(true);
});

describe('listenerBaseFor', () => {
  it('is off when the listener is not usable', async () => {
    previewListenerUsable.mockResolvedValue(false);
    expect(await listenerBaseFor(DRAFT)).toEqual({ usable: false });
    expect(createDraftLink).not.toHaveBeenCalled();
  });

  it('is off for a draft on another origin, without asking', async () => {
    expect(await listenerBaseFor('https://evil.example/api/v1/artifacts/drafts/p/a/x.html')).toEqual({ usable: false });
    expect(await listenerBaseFor('data:text/html,x')).toEqual({ usable: false });
    expect(await listenerBaseFor('')).toEqual({ usable: false });
    expect(createDraftLink).not.toHaveBeenCalled();
  });

  it('bases a draft page on its folder under the link capability', async () => {
    createDraftLink.mockResolvedValue({ url: LINK });
    expect(await listenerBaseFor(DRAFT)).toEqual({ usable: true, baseUrl: BASE });
    expect(createDraftLink).toHaveBeenCalledWith('local', 'abcd');
  });

  it('takes an absolute draft URL on this API', async () => {
    createDraftLink.mockResolvedValue({ url: LINK });
    expect((await listenerBaseFor(`http://127.0.0.1:26866${DRAFT}`)).baseUrl).toBe(BASE);
  });

  it('asks for a revision link and bases on its page folder', async () => {
    createDraftLink.mockResolvedValue({ url: 'http://r9.localhost:41000/_t/v1.rev.sig/old/page.html' });
    expect(await listenerBaseFor(DRAFT, { revisionId: 'r1' }))
      .toEqual({ usable: true, baseUrl: 'http://r9.localhost:41000/_t/v1.rev.sig/old/' });
    expect(createDraftLink).toHaveBeenCalledWith('local', 'abcd', { revision: 'r1' });
  });

  it.each([
    ['a refused link', () => createDraftLink.mockResolvedValue({ url: 'http://127.0.0.1:26866/api/v1/x' })],
    ['a failed request', () => createDraftLink.mockRejectedValue(new Error('403'))],
    ['a failed listener check', () => previewListenerUsable.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('gives no base on %s and forgets the listener', async (_label, arrange) => {
    arrange();
    expect(await listenerBaseFor(DRAFT)).toEqual({ usable: true, baseUrl: '' });
    expect(host.forgetPreviewListener).toHaveBeenCalled();
  });
});

describe('useListenerBase', () => {
  it('answers off in the first render where the listener is not possible', () => {
    previewListenerPossible.mockReturnValue(false);
    const renders = [];
    renderHook(() => { renders.push(useListenerBase(DRAFT)); });
    expect(renders[0]).toEqual(OFF);
    expect(createDraftLink).not.toHaveBeenCalled();
  });

  it.each([
    ['when disabled', DRAFT, { enabled: false }],
    ['for a draft on another origin', 'https://evil.example/api/v1/artifacts/drafts/p/a/x.html', {}],
    ['without a draft', '', {}],
    ['for an API URL off the drafts route', '/api/v1/projects/local/files/index.html', {}],
  ])('answers off in the same render %s', (_label, url, options) => {
    const renders = [];
    renderHook(() => { renders.push(useListenerBase(url, options)); });
    expect(renders[0]).toEqual(OFF);
    expect(createDraftLink).not.toHaveBeenCalled();
    expect(previewListenerUsable).not.toHaveBeenCalled();
  });

  it('never hands one input the base of another, and drops a late answer', async () => {
    const first = deferred();
    const second = deferred();
    createDraftLink.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const renders = [];
    const { result, rerender } = renderHook(
      ({ url }) => {
        const answer = useListenerBase(url);
        renders.push({ url, answer });
        return answer;
      },
      { initialProps: { url: DRAFT } },
    );
    expect(result.current).toEqual(WAITING);
    await act(async () => {});

    const other = '/api/v1/artifacts/drafts/local/efgh/index.html';
    rerender({ url: other });
    expect(result.current).toEqual(WAITING);
    await act(async () => {});

    await act(async () => { second.resolve({ url: 'http://b.localhost:41000/_t/v1.b/index.html' }); });
    await act(async () => { first.resolve({ url: LINK }); });

    expect(result.current).toEqual({ ready: true, usable: true, baseUrl: 'http://b.localhost:41000/_t/v1.b/' });
    expect(renders.filter((r) => r.url === other).map((r) => r.answer.baseUrl)).not.toContain(BASE);
  });

  it('waits again when only the draft URL changes', async () => {
    createDraftLink.mockResolvedValueOnce({ url: LINK }).mockReturnValueOnce(new Promise(() => {}));
    const renders = [];
    const { result, rerender } = renderHook(
      ({ url }) => {
        const answer = useListenerBase(url);
        renders.push({ url, answer });
        return answer;
      },
      { initialProps: { url: DRAFT } },
    );
    await act(async () => {});
    expect(result.current).toEqual({ ready: true, usable: true, baseUrl: BASE });

    const other = '/api/v1/artifacts/drafts/local/efgh/index.html';
    rerender({ url: other });
    expect(renders.find((r) => r.url === other).answer).toEqual(WAITING);
    expect(result.current).toEqual(WAITING);
  });

  it('waits again when only the revision changes', async () => {
    createDraftLink.mockResolvedValueOnce({ url: LINK }).mockReturnValueOnce(new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ revisionId }) => useListenerBase(DRAFT, { revisionId }),
      { initialProps: { revisionId: '' } },
    );
    await act(async () => {});
    expect(result.current).toEqual({ ready: true, usable: true, baseUrl: BASE });

    rerender({ revisionId: 'r1' });
    expect(result.current).toEqual(WAITING);
  });

  it('answers with no base, not off, when the listener check fails', async () => {
    previewListenerUsable.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useListenerBase(DRAFT));
    await act(async () => {});
    expect(result.current).toEqual({ ready: true, usable: true, baseUrl: '' });
    expect(createDraftLink).not.toHaveBeenCalled();
  });

  it('asks for a new link when enabled again, never reusing the old one', async () => {
    createDraftLink.mockResolvedValueOnce({ url: LINK }).mockReturnValueOnce(new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ enabled }) => useListenerBase(DRAFT, { enabled }),
      { initialProps: { enabled: true } },
    );
    await act(async () => {});
    rerender({ enabled: false });
    expect(result.current).toEqual(OFF);

    rerender({ enabled: true });
    expect(result.current).toEqual(WAITING);
  });
});
