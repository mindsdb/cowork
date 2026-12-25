import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { codingApi } from './api';
import { useUnifiedProjectsAvailable } from './useUnifiedProjectsAvailable';

vi.mock('./api', () => ({ codingApi: { projects: vi.fn() } }));

const list = vi.mocked(codingApi.projects);
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  list.mockReset();
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

it('enables the shared controls when a healthy desktop recovers from a 503', async () => {
  list.mockRejectedValueOnce({ status: 503 }).mockResolvedValue({ items: [], unified_projects: true });
  const { result } = renderHook(() => useUnifiedProjectsAvailable(true));
  await advance(0);
  expect(result.current).toBe(false);
  await advance(2_000);
  expect(result.current).toBe(true);
  await advance(60_000);
  expect(list).toHaveBeenCalledTimes(2);
});

it.each(['old response', 'missing route', 'restricted route'])('leaves a %s alone', async (sidecar) => {
  if (sidecar === 'old response') list.mockResolvedValue({ items: [] });
  else list.mockRejectedValue({ status: sidecar === 'missing route' ? 404 : 403 });
  const { result } = renderHook(() => useUnifiedProjectsAvailable(true));
  await advance(60_000);
  expect(result.current).toBe(false);
  expect(list).toHaveBeenCalledOnce();
});

it('cancels an outstanding retry when leaving the desktop sidecar', async () => {
  list.mockRejectedValue(new TypeError('Failed to fetch'));
  const { result, rerender } = renderHook((ready) => useUnifiedProjectsAvailable(ready), { initialProps: true });
  await advance(0);
  rerender(false);
  await advance(60_000);
  expect(result.current).toBe(false);
  expect(list).toHaveBeenCalledOnce();
});
