import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { authFetch } from '../api';
import {
  readFactoryVersion,
  refreshFactoryVersion,
  rereadFactoryVersion,
  resetFactoryVersionStoreForTests,
  useFactoryAvailable,
  useFactoryVersion,
} from './useFactoryVersion';

/* authFetch stands in for the transport, so the real factoryVersion module
   (status check, body validation) runs under the store. */
vi.mock('../api', () => ({
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
  SHORT_REQUEST_TIMEOUT_MS: 10_000,
}));

const SHA = '0123456789abcdef0123456789abcdef01234567';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const MARKERS = ['api-markers', 'factory-api-110'];
const version = (digest = '0123456789ab', markers = MARKERS) => json({
  factory_api_version: digest, factory_api_markers: markers, branch: 'factory-m0', commit: SHA,
});
const notFound = () => json({ detail: 'Not Found' }, 404);
const serverError = () => json({ detail: 'starting' }, 503);

beforeEach(() => { resetFactoryVersionStoreForTests(); });
afterEach(() => { vi.resetAllMocks(); });

function Available({ testId }: { testId: string }) {
  return <span data-testid={testId}>{String(useFactoryAvailable())}</span>;
}

describe('useFactoryAvailable', () => {
  it('reads false while the first read runs, then true on a 200', async () => {
    let answer: (res: Response) => void = () => {};
    vi.mocked(authFetch).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const view = renderHook(() => useFactoryAvailable());
    expect(view.result.current).toBe(false);

    act(() => { answer(version()); });
    await waitFor(() => expect(view.result.current).toBe(true));
  });

  it('reads false on the 404 a cowork-server without Factory routes answers', async () => {
    vi.mocked(authFetch).mockImplementation(async () => notFound());
    const view = renderHook(() => ({ available: useFactoryAvailable(), version: useFactoryVersion() }));
    await waitFor(() => expect(view.result.current.version.result).toEqual({ kind: 'missing' }));
    expect(view.result.current.available).toBe(false);
  });

  it('reads false on a failed read', async () => {
    vi.mocked(authFetch).mockImplementation(async () => serverError());
    const view = renderHook(() => ({ available: useFactoryAvailable(), version: useFactoryVersion() }));
    await waitFor(() => expect(view.result.current.version.result).toEqual({ kind: 'failed' }));
    expect(view.result.current.available).toBe(false);
  });

  it('reads nothing and answers false while not enabled, even over a kept version', async () => {
    vi.mocked(authFetch).mockImplementation(async () => version());
    const disabled = renderHook(() => ({
      available: useFactoryAvailable({ enabled: false }),
      version: useFactoryVersion({ enabled: false }),
    }));
    await act(async () => {});
    expect(authFetch).not.toHaveBeenCalled();
    expect(disabled.result.current).toEqual({ available: false, version: { result: null, refresh: refreshFactoryVersion } });

    const enabled = renderHook(() => useFactoryAvailable());
    await waitFor(() => expect(enabled.result.current).toBe(true));
    expect(disabled.result.current.available).toBe(false);
    expect(authFetch).toHaveBeenCalledTimes(1);
  });
});

describe('useFactoryVersion', () => {
  it('carries the branch and commit of a version answer', async () => {
    vi.mocked(authFetch).mockImplementation(async () => version());
    const view = renderHook(() => useFactoryVersion());
    expect(view.result.current.result).toBeNull();
    await waitFor(() => expect(view.result.current.result)
      .toEqual({ kind: 'version', version: '0123456789ab', markers: MARKERS, branch: 'factory-m0', commit: SHA }));
  });

  it('shares one read between two readers mounted together', async () => {
    vi.mocked(authFetch).mockImplementation(async () => version());
    render(<><Available testId="a" /><Available testId="b" /></>);

    await waitFor(() => expect(screen.getByTestId('a')).toHaveTextContent('true'));
    expect(screen.getByTestId('b')).toHaveTextContent('true');
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a version answer: neither refresh nor a later mount reads again', async () => {
    vi.mocked(authFetch).mockImplementation(async () => version());
    const first = renderHook(() => useFactoryVersion());
    await waitFor(() => expect(first.result.current.result?.kind).toBe('version'));

    act(() => { first.result.current.refresh(); });
    const second = renderHook(() => useFactoryVersion());
    expect(second.result.current.result?.kind).toBe('version');
    await act(async () => {});
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a missing answer too', async () => {
    vi.mocked(authFetch).mockImplementation(async () => notFound());
    const view = renderHook(() => useFactoryVersion());
    await waitFor(() => expect(view.result.current.result?.kind).toBe('missing'));

    act(() => { view.result.current.refresh(); });
    await act(async () => {});
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('reads a failed answer again on refresh, keeping it on screen until the new one lands', async () => {
    vi.mocked(authFetch).mockImplementation(async () => serverError());
    const view = renderHook(() => ({ available: useFactoryAvailable(), version: useFactoryVersion() }));
    await waitFor(() => expect(view.result.current.version.result?.kind).toBe('failed'));
    expect(authFetch).toHaveBeenCalledTimes(1);

    let answer: (res: Response) => void = () => {};
    vi.mocked(authFetch).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    act(() => { view.result.current.version.refresh(); });
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(view.result.current.version.result?.kind).toBe('failed');

    act(() => { answer(version()); });
    await waitFor(() => expect(view.result.current.version.result?.kind).toBe('version'));
    expect(view.result.current.available).toBe(true);
  });

  it('reads a failed answer again when another reader mounts', async () => {
    vi.mocked(authFetch).mockImplementation(async () => serverError());
    const first = renderHook(() => useFactoryVersion());
    await waitFor(() => expect(first.result.current.result?.kind).toBe('failed'));

    vi.mocked(authFetch).mockImplementation(async () => version());
    renderHook(() => useFactoryVersion());
    await waitFor(() => expect(first.result.current.result?.kind).toBe('version'));
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('shares a retry between refresh calls made while it runs', async () => {
    vi.mocked(authFetch).mockImplementation(async () => serverError());
    const view = renderHook(() => useFactoryVersion());
    await waitFor(() => expect(view.result.current.result?.kind).toBe('failed'));

    vi.mocked(authFetch).mockImplementation(() => new Promise(() => {}));
    act(() => {
      refreshFactoryVersion();
      refreshFactoryVersion();
    });
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('reads a kept version again on reread, and every reader shows the new answer', async () => {
    vi.mocked(authFetch).mockImplementation(async () => version());
    const view = renderHook(() => useFactoryVersion());
    await waitFor(() => expect(view.result.current.result?.kind).toBe('version'));

    vi.mocked(authFetch).mockImplementation(async () => version('ba9876543210', [...MARKERS, 'newer-marker']));
    act(() => { rereadFactoryVersion(); });
    await waitFor(() => expect(view.result.current.result).toMatchObject({ kind: 'version', version: 'ba9876543210' }));
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps a kept version when a reread fails, since a failure says nothing about the code', async () => {
    vi.mocked(authFetch).mockImplementation(async () => version());
    const view = renderHook(() => useFactoryVersion());
    await waitFor(() => expect(view.result.current.result?.kind).toBe('version'));

    vi.mocked(authFetch).mockImplementation(async () => serverError());
    act(() => { rereadFactoryVersion(); });
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(view.result.current.result).toMatchObject({ kind: 'version', version: '0123456789ab' });
  });

  it('reads a rejected transport as failed and can read again after it', async () => {
    vi.mocked(authFetch).mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    const view = renderHook(() => useFactoryVersion());
    await waitFor(() => expect(view.result.current.result?.kind).toBe('failed'));

    vi.mocked(authFetch).mockImplementation(async () => version());
    act(() => { view.result.current.refresh(); });
    await waitFor(() => expect(view.result.current.result?.kind).toBe('version'));
  });
});

describe('readFactoryVersion', () => {
  it('reads the route for code outside React, then answers the kept version without reading again', async () => {
    vi.mocked(authFetch).mockImplementation(async () => version());
    await expect(readFactoryVersion()).resolves.toMatchObject({ kind: 'version', version: '0123456789ab' });
    await expect(readFactoryVersion()).resolves.toMatchObject({ kind: 'version', version: '0123456789ab' });
    expect(authFetch).toHaveBeenCalledOnce();
  });

  it('reads again after a failed answer', async () => {
    vi.mocked(authFetch).mockImplementation(async () => serverError());
    await expect(readFactoryVersion()).resolves.toEqual({ kind: 'failed' });
    vi.mocked(authFetch).mockImplementation(async () => version());
    await expect(readFactoryVersion()).resolves.toMatchObject({ kind: 'version' });
    expect(authFetch).toHaveBeenCalledTimes(2);
  });
});
