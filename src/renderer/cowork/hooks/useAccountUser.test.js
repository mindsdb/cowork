import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const hostMock = vi.hoisted(() => ({ getAccessToken: vi.fn(), onMindsHubAuthChanged: vi.fn() }));
vi.mock('../../platform/host', () => hostMock);
const tokenMock = vi.hoisted(() => ({ accountUserFromToken: (token) => (token ? { orgId: token, sub: 'u1' } : null) }));
vi.mock('../lib/accountUser', () => tokenMock);
const changes = vi.hoisted(() => ({ subscribed: 0, unsubscribed: 0 }));
vi.mock('../lib/organizationChanges', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    subscribeOrganizationChanges: (listener) => {
      changes.subscribed += 1;
      const off = actual.subscribeOrganizationChanges(listener);
      return () => { changes.unsubscribed += 1; off(); };
    },
  };
});

import { useAccountUser } from './useAccountUser';
import { notifyOrganizationChanged } from '../lib/organizationChanges';

describe('useAccountUser', () => {
  it('re-reads the token after an in-place organization switch (ENG-4333)', async () => {
    hostMock.getAccessToken.mockResolvedValue('org-personal');
    const { result } = renderHook(() => useAccountUser());
    await waitFor(() => expect(result.current?.orgId).toBe('org-personal'));

    hostMock.getAccessToken.mockResolvedValue('org-f');
    act(() => { notifyOrganizationChanged('u1'); });
    await waitFor(() => expect(result.current?.orgId).toBe('org-f'));
  });

  it('neither reads nor listens while inactive', () => {
    hostMock.getAccessToken.mockClear();
    const before = changes.subscribed;
    const { result } = renderHook(() => useAccountUser(false, { active: false }));
    act(() => { notifyOrganizationChanged('u1'); });
    expect(result.current).toBeNull();
    expect(hostMock.getAccessToken).not.toHaveBeenCalled();
    expect(changes.subscribed).toBe(before);
  });

  it('keeps the newer read when the first one resolves late', async () => {
    let resolveFirst;
    hostMock.getAccessToken.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }));
    hostMock.getAccessToken.mockResolvedValueOnce('org-f');
    const { result } = renderHook(() => useAccountUser());
    act(() => { notifyOrganizationChanged('u1'); });
    await waitFor(() => expect(result.current?.orgId).toBe('org-f'));

    await act(async () => { resolveFirst('org-personal'); });
    expect(result.current?.orgId).toBe('org-f');
  });

  it('reports only session state and expiry, and discards an earlier read after an auth push', async () => {
    let notify;
    let finishOldRead;
    const stop = vi.fn();
    hostMock.onMindsHubAuthChanged.mockImplementation(cb => { notify = cb; return stop; });
    const exp = 1975000000;
    const token = 'header.' + btoa(JSON.stringify({ exp })) + '.signature';
    hostMock.getAccessToken.mockImplementationOnce(() => new Promise(resolve => { finishOldRead = resolve; }));
    hostMock.getAccessToken.mockResolvedValueOnce(token);
    const onSessionRead = vi.fn();
    const { unmount } = renderHook(() => useAccountUser(false, { onSessionRead }));
    expect(onSessionRead).toHaveBeenLastCalledWith({ state: 'unknown' });
    await act(async () => notify({ authenticated: true }));
    expect(onSessionRead).toHaveBeenLastCalledWith({ state: 'signed_in', expiresAt: exp * 1000 });
    await act(async () => finishOldRead(null));
    expect(onSessionRead).toHaveBeenLastCalledWith({ state: 'signed_in', expiresAt: exp * 1000 });
    const beforeLogout = hostMock.getAccessToken.mock.calls.length;
    await act(async () => notify({ authenticated: false }));
    expect(hostMock.getAccessToken).toHaveBeenCalledTimes(beforeLogout);
    expect(onSessionRead).toHaveBeenLastCalledWith({ state: 'signed_out' });
    unmount();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('stops listening once unmounted', () => {
    hostMock.getAccessToken.mockResolvedValue('org-personal');
    const { unmount } = renderHook(() => useAccountUser());
    const before = changes.unsubscribed;
    unmount();
    expect(changes.unsubscribed).toBe(before + 1);
  });
});
