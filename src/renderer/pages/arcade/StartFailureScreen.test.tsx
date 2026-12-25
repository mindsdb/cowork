import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ServerDiagnostics } from '../../platform/host';
import { backendFailureCopy, type ServerStartErrorKind } from '../../../shared/server-status';

/* The sign-in page for a backend that did not start: every kind of failed
   start shows its own reason and main's error, a data store the backend would
   not open gets its actions, and every other failure gets a Start button. */
const hostMock = vi.hoisted(() => ({
  serverDiagnostics: vi.fn(),
  serverStart: vi.fn(),
  canRecoverDataStore: vi.fn(() => true),
  dataStoreStartFresh: vi.fn(),
  dataStoreUpgrade: vi.fn(),
  quitApp: vi.fn(async () => {}),
}));
vi.mock('../../platform/host', () => ({ host: hostMock }));
const clipboardMock = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));
vi.mock('../../cowork/lib/clipboard', () => clipboardMock);

import StartFailureScreen from './StartFailureScreen';

const STORE = '/Users/someone/.cowork/cowork.db';
const REFUSAL_LINE = 'cowork-server: [data_store_unstamped] This data store holds tables from later versions.';

const failed = (kind: ServerStartErrorKind, lastError: string, more: Partial<ServerDiagnostics> = {}): ServerDiagnostics => ({
  running: false,
  starting: false,
  port: 26866,
  lastError,
  lastErrorKind: kind,
  portHolderPid: null,
  lastExitCode: null,
  lastStartAt: 1_797_490_000_000,
  recentLog: '',
  lastStopIntentional: null,
  dataStoreRefusal: null,
  dataStorePath: null,
  lastCrash: null,
  ...more,
});

const headlineOf = (kind: ServerStartErrorKind): string =>
  backendFailureCopy({ kind, hasLog: false, port: 26866, portHolderPid: null }).headline;

const startButton = () => screen.getByRole('button', { name: 'Start backend' });

beforeEach(() => {
  hostMock.serverDiagnostics.mockReset();
  hostMock.serverStart.mockReset();
  hostMock.canRecoverDataStore.mockReset().mockReturnValue(true);
});

describe('StartFailureScreen', () => {
  it.each([
    ['timeout', 'The backend did not answer within 90 seconds.'],
    ['exited', 'The backend exited while starting up (code 1).'],
    ['spawn-error', 'spawn uv ENOENT'],
    ['not-installed', 'The backend is not installed.'],
    ['incompatible', 'The backend on this port is a different version.'],
  ] as const)('shows the reason for a %s start, and a Start button in place of the settings error', (kind, lastError) => {
    render(<StartFailureScreen diagnostics={failed(kind, lastError)} onStarted={vi.fn()} onBack={vi.fn()} />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(headlineOf(kind));
    expect(alert.textContent).toContain(lastError);
    expect(startButton()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back up and start fresh' })).toBeNull();
    expect(screen.queryByText(/Could not save your settings/)).toBeNull();
  });

  it('gives each kind of failed start a different headline', () => {
    const kinds: ServerStartErrorKind[] = ['timeout', 'exited', 'spawn-error', 'not-installed', 'data-store'];

    expect(new Set(kinds.map(headlineOf)).size).toBe(kinds.length);
  });

  it("offers the data store's three ways forward, and no Start button, after a refused store", () => {
    render(
      <StartFailureScreen
        diagnostics={failed('data-store', REFUSAL_LINE, { lastExitCode: 3, dataStoreRefusal: 'data_store_unstamped', dataStorePath: STORE })}
        onStarted={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain(REFUSAL_LINE);
    expect(screen.getByRole('button', { name: 'Back up and start fresh' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Upgrade this data' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quit' })).toBeTruthy();
    expect(screen.getByText(STORE, { exact: false })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start backend' })).toBeNull();
  });

  it('carries on once Start brings a server up', async () => {
    hostMock.serverStart.mockResolvedValue({ running: true, port: 26866 });
    const onStarted = vi.fn();
    render(<StartFailureScreen diagnostics={failed('timeout', 'first failure')} onStarted={onStarted} onBack={vi.fn()} />);

    fireEvent.click(startButton());

    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(hostMock.serverDiagnostics).not.toHaveBeenCalled();
  });

  it('shows the new failure when Start fails again, and stays on the page', async () => {
    hostMock.serverStart.mockResolvedValue({ running: false, port: null });
    hostMock.serverDiagnostics.mockResolvedValue(failed('exited', 'second failure'));
    const onStarted = vi.fn();
    render(<StartFailureScreen diagnostics={failed('timeout', 'first failure')} onStarted={onStarted} onBack={vi.fn()} />);

    fireEvent.click(startButton());

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('second failure'));
    expect(screen.getByRole('alert').textContent).toContain(headlineOf('exited'));
    expect(onStarted).not.toHaveBeenCalled();
    expect(startButton()).toBeTruthy();
  });

  it('keeps the failure on screen when the read after a failed Start fails too', async () => {
    hostMock.serverStart.mockRejectedValue(new Error('bridge gone'));
    hostMock.serverDiagnostics.mockRejectedValue(new Error('bridge gone'));
    render(<StartFailureScreen diagnostics={failed('timeout', 'first failure')} onStarted={vi.fn()} onBack={vi.fn()} />);

    fireEvent.click(startButton());

    await waitFor(() => expect(hostMock.serverDiagnostics).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(startButton()).toHaveProperty('disabled', false));
    expect(screen.getByRole('alert').textContent).toContain('first failure');
  });

  it('heads the panel with the exit code, and copies the log', async () => {
    render(<StartFailureScreen diagnostics={failed('exited', 'it exited', { lastExitCode: 1, lastExitAt: 1_797_490_002_000, recentLog: 'boom\n' })} onStarted={vi.fn()} onBack={vi.fn()} />);

    expect(screen.getByText('Exited during startup')).toBeTruthy();
    expect(screen.getByText('Code 1 · after 2.0s')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy log' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
    expect(clipboardMock.copyText).toHaveBeenCalledWith('boom');
  });

  it('prints the recent log, and goes back to sign in on request', () => {
    const onBack = vi.fn();
    render(<StartFailureScreen diagnostics={failed('exited', 'it exited', { recentLog: 'Application startup failed. Exiting.\n' })} onStarted={vi.fn()} onBack={onBack} />);

    expect(screen.getByText('Application startup failed. Exiting.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
