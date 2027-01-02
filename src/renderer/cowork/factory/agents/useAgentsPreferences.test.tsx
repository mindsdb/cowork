import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultAgentsPreferences, type AgentsPreferences } from './agentsModel';
import { readAgentsPreferences, saveAgentsPreferences } from './agentsRequests';
import { useAgentsPreferences } from './useAgentsPreferences';

vi.mock('./agentsRequests', () => ({ readAgentsPreferences: vi.fn(), saveAgentsPreferences: vi.fn() }));

afterEach(() => { vi.resetAllMocks(); });

const ACCOUNT_A: AgentsPreferences = { work_item_id: '00000001-0000-4000-8000-000000000001', harness: null, show_cost: true };
const ACCOUNT_B: AgentsPreferences = { work_item_id: null, harness: 'codex_engine', show_cost: false };

/* Lets every promise the hook chained settle. */
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

it("reads the saved view again when the store changes, and never shows one store's view under another", async () => {
  const answers: ((prefs: AgentsPreferences) => void)[] = [];
  vi.mocked(readAgentsPreferences).mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
  const view = renderHook(({ storeKey }) => useAgentsPreferences(storeKey, true), { initialProps: { storeKey: 'account-a' } });
  expect(view.result.current.loading).toBe(true);
  await act(async () => { answers[0](ACCOUNT_A); });
  expect(view.result.current.picks).toEqual(ACCOUNT_A);
  expect(view.result.current.loading).toBe(false);

  view.rerender({ storeKey: 'account-b' });
  expect(readAgentsPreferences).toHaveBeenCalledTimes(2);
  /* B's view hasn't answered: the list waits with the defaults, never A's. */
  expect(view.result.current.picks).toEqual(defaultAgentsPreferences);
  expect(view.result.current.loading).toBe(true);
  expect(view.result.current.ready).toBe(false);
  await act(async () => { answers[1](ACCOUNT_B); });
  expect(view.result.current.picks).toEqual(ACCOUNT_B);

  /* Back on A, A's own view shows while it is read again. */
  view.rerender({ storeKey: 'account-a' });
  expect(readAgentsPreferences).toHaveBeenCalledTimes(3);
  expect(view.result.current.picks).toEqual(ACCOUNT_A);
});

it('waits for the saved view only while it is read, never while offline, and not after the read fails', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(readAgentsPreferences).mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const view = renderHook(({ online }) => useAgentsPreferences('account-a', online), { initialProps: { online: false } });
  expect(view.result.current.loading).toBe(false);
  expect(readAgentsPreferences).not.toHaveBeenCalled();
  view.rerender({ online: true });
  expect(view.result.current.loading).toBe(true);
  await act(async () => { fail(new Error('HTTP 500')); });
  expect(view.result.current.loading).toBe(false);
  expect(view.result.current.error).toBe(true);
});

it('sends one save at a time, in order, so the last answer holds every change', async () => {
  vi.mocked(readAgentsPreferences).mockResolvedValue(ACCOUNT_A);
  let finish!: (prefs: AgentsPreferences) => void;
  vi.mocked(saveAgentsPreferences)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ...ACCOUNT_A, show_cost: false, harness: 'claude_code' });
  const view = renderHook(() => useAgentsPreferences('account-a', true));
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  act(() => { view.result.current.change({ show_cost: false }); });
  act(() => { view.result.current.change({ harness: 'claude_code' }); });
  await settle();
  expect(saveAgentsPreferences).toHaveBeenCalledExactlyOnceWith({ show_cost: false });
  expect(view.result.current.picks).toEqual({ ...ACCOUNT_A, show_cost: false, harness: 'claude_code' });

  await act(async () => { finish({ ...ACCOUNT_A, show_cost: false }); });
  await settle();
  expect(vi.mocked(saveAgentsPreferences).mock.calls).toEqual([[{ show_cost: false }], [{ harness: 'claude_code' }]]);
  expect(view.result.current.picks).toEqual({ ...ACCOUNT_A, show_cost: false, harness: 'claude_code' });
  expect(view.result.current.error).toBe(false);
});

it('never sends a save that waited behind another while the store changed, and keeps it for Retry', async () => {
  vi.mocked(readAgentsPreferences).mockResolvedValue(ACCOUNT_A);
  let finish!: (prefs: AgentsPreferences) => void;
  vi.mocked(saveAgentsPreferences).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = renderHook(({ storeKey }) => useAgentsPreferences(storeKey, true), { initialProps: { storeKey: 'account-a' } });
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  act(() => { view.result.current.change({ show_cost: false }); });
  act(() => { view.result.current.change({ harness: 'codex_engine' }); });
  await settle();

  view.rerender({ storeKey: 'account-b' });
  await act(async () => { finish({ ...ACCOUNT_A, show_cost: false }); });
  await settle();
  /* Sent now, A's queued change would land in B's saved view. */
  expect(saveAgentsPreferences).toHaveBeenCalledExactlyOnceWith({ show_cost: false });

  view.rerender({ storeKey: 'account-a' });
  await waitFor(() => expect(view.result.current.error).toBe(true));
  vi.mocked(saveAgentsPreferences).mockResolvedValueOnce({ ...ACCOUNT_A, show_cost: false, harness: 'codex_engine' });
  act(() => { view.result.current.retry(); });
  await waitFor(() => expect(saveAgentsPreferences).toHaveBeenLastCalledWith({ harness: 'codex_engine' }));
  await waitFor(() => expect(view.result.current.error).toBe(false));
});
