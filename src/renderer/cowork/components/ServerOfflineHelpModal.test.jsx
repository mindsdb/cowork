import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const hostMock = vi.hoisted(() => ({
  host: { isWeb: false, serverDiagnostics: vi.fn() },
}));
vi.mock('../../platform/host', () => ({ host: hostMock.host }));

import ServerOfflineHelpModal from './ServerOfflineHelpModal';

const DIAG = {
  running: false,
  starting: false,
  port: 26866,
  lastError: null,
  lastErrorKind: null,
  portHolderPid: null,
  lastExitCode: null,
  lastStartAt: null,
  recentLog: '',
  lastStopIntentional: null,
  lastCrash: null,
};

beforeEach(() => {
  hostMock.host.serverDiagnostics.mockReset().mockResolvedValue({ ...DIAG });
});

const actions = { onStart: vi.fn(async () => {}), onStop: vi.fn(async () => {}) };

describe('ServerOfflineHelpModal', () => {
  it('reads the diagnostics again while open whenever the backend state changes', async () => {
    hostMock.host.serverDiagnostics.mockResolvedValueOnce({ ...DIAG, running: true, recentLog: 'first tail' });
    const { rerender } = render(<ServerOfflineHelpModal open onClose={vi.fn()} serverOnline {...actions} />);
    expect(await screen.findByText('first tail')).toBeInTheDocument();
    expect(hostMock.host.serverDiagnostics).toHaveBeenCalledTimes(1);

    // The backend crashed and main is restarting it.
    hostMock.host.serverDiagnostics.mockResolvedValueOnce({ ...DIAG, recentLog: 'crash tail' });
    rerender(<ServerOfflineHelpModal open onClose={vi.fn()} serverOnline={false} serverBusy serverRestarting {...actions} />);
    expect(await screen.findByText('crash tail')).toBeInTheDocument();
    expect(hostMock.host.serverDiagnostics).toHaveBeenCalledTimes(2);
  });

  it('reads nothing while closed, whatever the backend does', async () => {
    const { rerender } = render(<ServerOfflineHelpModal open={false} onClose={vi.fn()} serverOnline {...actions} />);
    rerender(<ServerOfflineHelpModal open={false} onClose={vi.fn()} serverOnline={false} serverBusy {...actions} />);
    expect(hostMock.host.serverDiagnostics).not.toHaveBeenCalled();
  });

  it('keeps Stop usable while main restarts the backend', async () => {
    render(<ServerOfflineHelpModal open onClose={vi.fn()} serverOnline={false} serverBusy serverRestarting {...actions} />);
    expect(await screen.findByRole('button', { name: 'Stop backend' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Restart backend' })).toBeEnabled();
  });

  it('blocks Stop during a start that is not a restart', async () => {
    render(<ServerOfflineHelpModal open onClose={vi.fn()} serverOnline={false} serverBusy {...actions} />);
    expect(await screen.findByRole('button', { name: 'Stop backend' })).toBeDisabled();
  });

  it('shows the crashed backend log, scrubbed, when a restart emptied the tail', async () => {
    hostMock.host.serverDiagnostics.mockResolvedValue({
      ...DIAG,
      lastCrash: { at: 1, exitCode: 1, exitSignal: null, log: 'Traceback: boom\napi_key=sk-proj-1234567890abcdef' },
    });
    render(<ServerOfflineHelpModal open onClose={vi.fn()} serverOnline={false} {...actions} />);
    expect(await screen.findByText(/Traceback: boom/)).toBeInTheDocument();
    expect(screen.queryByText(/sk-proj-1234567890abcdef/)).not.toBeInTheDocument();
    expect(screen.getByText(`Output of the backend that stopped at ${new Date(1).toLocaleTimeString()}`)).toBeInTheDocument();
  });

  it("tells a failed start with no output that it has no log, and keeps the earlier crash's output apart", async () => {
    hostMock.host.serverDiagnostics.mockResolvedValue({
      ...DIAG,
      lastError: 'The backend is not installed.',
      lastErrorKind: 'not-installed',
      lastStopIntentional: false,
      lastCrash: { at: 1, exitCode: 1, exitSignal: null, log: 'Traceback: boom' },
    });
    render(<ServerOfflineHelpModal open onClose={vi.fn()} serverOnline={false} {...actions} />);
    expect(await screen.findByText('Nothing has run yet, so there is no log to send.')).toBeInTheDocument();
    expect(screen.queryByText('If it keeps failing, copy the log below and send it to support.')).not.toBeInTheDocument();
    expect(screen.getByText(`Output of the backend that stopped at ${new Date(1).toLocaleTimeString()}`)).toBeInTheDocument();
  });

  it('shows the live tail rather than the crash log when the tail has output', async () => {
    hostMock.host.serverDiagnostics.mockResolvedValue({
      ...DIAG,
      recentLog: 'restarted fine',
      lastCrash: { at: 1, exitCode: 1, exitSignal: null, log: 'Traceback: boom' },
    });
    render(<ServerOfflineHelpModal open onClose={vi.fn()} serverOnline={false} {...actions} />);
    expect(await screen.findByText('restarted fine')).toBeInTheDocument();
    expect(screen.queryByText(/Traceback: boom/)).not.toBeInTheDocument();
  });
});
