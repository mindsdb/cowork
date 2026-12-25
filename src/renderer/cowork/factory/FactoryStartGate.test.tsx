import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FactoryStartFailure } from '../../../shared/factory-start';

const bridge = vi.hoisted(() => ({
  listeners: [] as Array<(state: unknown) => void>,
  getState: vi.fn(),
  showServerLog: vi.fn(),
  quit: vi.fn(),
  restartServer: vi.fn(),
  serverInfo: vi.fn(),
}));

vi.mock('../../platform/host', () => ({
  host: {
    restartServer: bridge.restartServer,
    serverInfo: bridge.serverInfo,
    factoryStart: {
      getState: bridge.getState,
      onStateChange: (callback: (state: unknown) => void) => {
        bridge.listeners.push(callback);
        return () => { bridge.listeners = bridge.listeners.filter((listener) => listener !== callback); };
      },
      showServerLog: bridge.showServerLog,
      quit: bridge.quit,
    },
  },
}));

import FactoryStartGate from './FactoryStartGate';

const RESTORED: FactoryStartFailure = { kind: 'restored', exitMessage: 'The backend exited while starting up (code 1) after 2.1s.' };
const STOPPED = { running: false, starting: false, port: null, origin: 'http://127.0.0.1:8000' };
const reload = vi.fn();

function push(state: FactoryStartFailure | null): void {
  act(() => { for (const listener of bridge.listeners) listener(state); });
}

beforeEach(() => {
  bridge.listeners = [];
  bridge.getState.mockReset().mockResolvedValue(null);
  bridge.showServerLog.mockReset().mockResolvedValue(undefined);
  bridge.quit.mockReset().mockResolvedValue(undefined);
  bridge.restartServer.mockReset().mockResolvedValue(undefined);
  bridge.serverInfo.mockReset().mockResolvedValue(STOPPED);
  reload.mockReset();
  Object.defineProperty(window.location, 'reload', { configurable: true, value: reload });
});

describe('FactoryStartGate', () => {
  it('draws nothing while no failure is published', async () => {
    const { container } = render(<FactoryStartGate />);
    await waitFor(() => expect(bridge.getState).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('reads a failure published before it mounted', async () => {
    bridge.getState.mockResolvedValue(RESTORED);
    render(<FactoryStartGate />);
    expect(await screen.findByRole('dialog', { name: "Cowork couldn't start this build" })).toBeInTheDocument();
  });

  it('follows every change main pushes, and goes away when the failure clears', async () => {
    render(<FactoryStartGate />);
    await waitFor(() => expect(bridge.listeners).toHaveLength(1));

    push({ kind: 'newer-commit' });
    expect(await screen.findByRole('dialog', { name: 'This data is from a newer factory-m0 commit' })).toBeInTheDocument();

    push(null);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps a change pushed while the first read is in flight', async () => {
    let answer!: (state: FactoryStartFailure | null) => void;
    bridge.getState.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<FactoryStartGate />);
    await waitFor(() => expect(bridge.listeners).toHaveLength(1));

    push({ kind: 'newer-commit' });
    await act(async () => { answer(null); });

    expect(screen.getByRole('dialog', { name: 'This data is from a newer factory-m0 commit' })).toBeInTheDocument();
  });

  it('restarts the service on Try again and holds the button until it answers', async () => {
    let finish!: () => void;
    bridge.restartServer.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    bridge.getState.mockResolvedValue(RESTORED);
    render(<FactoryStartGate />);

    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(bridge.restartServer).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();

    await act(async () => { finish(); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
  });

  it('reloads the window when Try again leaves the service running', async () => {
    bridge.getState.mockResolvedValue(RESTORED);
    bridge.serverInfo.mockResolvedValue({ ...STOPPED, running: true });
    render(<FactoryStartGate />);

    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(bridge.restartServer.mock.invocationCallOrder[0]).toBeLessThan(bridge.serverInfo.mock.invocationCallOrder[0]);
  });

  it('keeps the window when Try again fails again', async () => {
    bridge.getState.mockResolvedValue(RESTORED);
    render(<FactoryStartGate />);

    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
    expect(bridge.serverInfo).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it('shows the log and quits through main', async () => {
    bridge.getState.mockResolvedValue(RESTORED);
    render(<FactoryStartGate />);

    await userEvent.click(await screen.findByRole('button', { name: 'Show the log' }));
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }));

    expect(bridge.showServerLog).toHaveBeenCalledOnce();
    expect(bridge.quit).toHaveBeenCalledOnce();
  });

  it('stops listening when it unmounts', async () => {
    const { unmount } = render(<FactoryStartGate />);
    await waitFor(() => expect(bridge.listeners).toHaveLength(1));
    unmount();
    expect(bridge.listeners).toHaveLength(0);
  });
});
