import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { FactoryNotificationStatus } from '../../../../shared/factory-notification-bridge';
import { useNotificationClicks } from './useNotificationClicks';

const bridge = vi.hoisted(() => ({ status: vi.fn(), onChange: vi.fn() }));
vi.mock('../../../platform/host', () => ({ factoryNotifications: bridge }));

it('opens and acknowledges one pending click when the window is ready, and displays native failure', async () => {
  let wake = () => {};
  let state: FactoryNotificationStatus = { unavailable: false, click: { id: 1, target: { kind: 'work-item', workItemId: 'wi-1' } } };
  bridge.onChange.mockImplementation(callback => { wake = callback; return () => {}; });
  bridge.status.mockImplementation(async (_: string, handled?: number) => {
    if (state.click?.id === handled) state = { ...state, click: null };
    return state;
  });
  const open = vi.fn();
  const view = renderHook(({ enabled }) => useNotificationClicks(enabled, 'account', open),
    { initialProps: { enabled: false } });
  expect(open).not.toHaveBeenCalled();
  view.rerender({ enabled: true });
  await waitFor(() => expect(open).toHaveBeenCalledWith({ kind: 'work-item', workItemId: 'wi-1' }));
  await act(async () => { state = { unavailable: true, click: null }; wake(); });
  expect(view.result.current).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
});

it('ignores a previous account’s late read and waits for a signed-in scope', async () => {
  let previous!: (value: FactoryNotificationStatus) => void;
  const open = vi.fn();
  bridge.onChange.mockImplementation(() => () => {});
  bridge.status.mockClear();
  bridge.status.mockImplementationOnce(() => new Promise(resolve => { previous = resolve; }));
  bridge.status.mockResolvedValue({ unavailable: false, click: null });
  const view = renderHook(({ store }) => useNotificationClicks(true, store, open), { initialProps: { store: 'signed-out' } });
  expect(bridge.status).not.toHaveBeenCalled();
  view.rerender({ store: 'first' });
  await waitFor(() => expect(bridge.status).toHaveBeenCalledOnce());
  view.rerender({ store: 'second' });
  await act(async () => previous({ unavailable: true, click: { id: 7, target: { kind: 'work-item', workItemId: 'old-item' } } }));
  expect(open).not.toHaveBeenCalled();
  expect(view.result.current).toBe(false);
});
