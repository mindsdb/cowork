import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({
  host: { isWeb: false, serverDiagnostics: vi.fn() },
}));
vi.mock('../../../platform/host', () => ({ host: hostMock.host }));

import BackendSection from './BackendSection';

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

const CRASH = { at: 1, exitCode: 1, exitSignal: null, log: 'Traceback: boom\napi_key=sk-proj-1234567890abcdef' };

beforeEach(() => {
  hostMock.host.serverDiagnostics.mockReset().mockResolvedValue({ ...DIAG });
});

const controls = { onStartServer: vi.fn(async () => {}), onStopServer: vi.fn(async () => {}) };

describe('BackendSection', () => {
  /* Main restarts a backend that exited unasked. The restart shows the
     starting copy, and Stop stays usable so a person can end the loop. */
  it('keeps Stop and Restart usable while main restarts the backend', async () => {
    render(<BackendSection serverOnline={false} serverBusy serverBusyKind="starting" serverRestarting {...controls} />);
    expect(await screen.findByText('MindsHub backend is starting…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop backend' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Restart backend' })).toBeEnabled();
  });

  it('blocks Stop and Restart during a start that is not a restart', async () => {
    render(<BackendSection serverOnline={false} serverBusy serverBusyKind="starting" {...controls} />);
    expect(await screen.findByText('MindsHub backend is starting…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop backend' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restart backend' })).toBeDisabled();
  });

  it('a Stop during a restart reaches main', async () => {
    const onStopServer = vi.fn(async () => {});
    render(<BackendSection serverOnline={false} serverBusy serverBusyKind="starting" serverRestarting onStartServer={vi.fn()} onStopServer={onStopServer} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Stop backend' }));
    expect(onStopServer).toHaveBeenCalledOnce();
  });

  it('reads the diagnostics again whenever the backend state changes', async () => {
    hostMock.host.serverDiagnostics.mockResolvedValueOnce({ ...DIAG, running: true, recentLog: 'first tail' });
    const { rerender } = render(<BackendSection serverOnline serverBusy={false} {...controls} />);
    expect(await screen.findByText('first tail')).toBeInTheDocument();
    expect(hostMock.host.serverDiagnostics).toHaveBeenCalledTimes(1);

    // The backend crashed and main is restarting it.
    hostMock.host.serverDiagnostics.mockResolvedValueOnce({ ...DIAG, recentLog: 'crash tail' });
    rerender(<BackendSection serverOnline={false} serverBusy serverRestarting {...controls} />);
    expect(await screen.findByText('crash tail')).toBeInTheDocument();
    expect(hostMock.host.serverDiagnostics).toHaveBeenCalledTimes(2);

    // The restart worked.
    hostMock.host.serverDiagnostics.mockResolvedValueOnce({ ...DIAG, running: true, recentLog: 'second tail' });
    rerender(<BackendSection serverOnline serverBusy={false} {...controls} />);
    expect(await screen.findByText('second tail')).toBeInTheDocument();
    expect(hostMock.host.serverDiagnostics).toHaveBeenCalledTimes(3);
  });

  it('keeps the last diagnostics on screen when a re-read fails', async () => {
    hostMock.host.serverDiagnostics.mockResolvedValueOnce({ ...DIAG, running: true, recentLog: 'first tail' });
    const { rerender } = render(<BackendSection serverOnline serverBusy={false} {...controls} />);
    expect(await screen.findByText('first tail')).toBeInTheDocument();

    hostMock.host.serverDiagnostics.mockRejectedValueOnce(new Error('bridge gone'));
    rerender(<BackendSection serverOnline={false} serverBusy {...controls} />);
    await waitFor(() => expect(hostMock.host.serverDiagnostics).toHaveBeenCalledTimes(2));
    expect(screen.getByText('first tail')).toBeInTheDocument();
  });

  /* Each restart empties the tail, so the crash's own output is what explains
     it. It is scrubbed like the tail, and labeled as the crash's. */
  it('shows the crashed backend log, scrubbed and under its own time, when a restart emptied the tail', async () => {
    hostMock.host.serverDiagnostics.mockResolvedValue({ ...DIAG, recentLog: '', lastCrash: CRASH });
    render(<BackendSection serverOnline={false} {...controls} />);
    expect(await screen.findByText(/Traceback: boom/)).toBeInTheDocument();
    expect(screen.queryByText(/sk-proj-1234567890abcdef/)).not.toBeInTheDocument();
    expect(screen.getByText(`Output of the backend that stopped at ${new Date(CRASH.at).toLocaleTimeString()}`)).toBeInTheDocument();
  });

  /* A failed start that printed nothing, after a crash that recovered earlier:
     the crash's output is not this failure's log. */
  it("tells a failed start with no output that it has no log, and keeps the earlier crash's output apart", async () => {
    hostMock.host.serverDiagnostics.mockResolvedValue({
      ...DIAG,
      lastError: 'The backend is not installed.',
      lastErrorKind: 'not-installed',
      lastStopIntentional: false,
      recentLog: '',
      lastCrash: CRASH,
    });
    render(<BackendSection serverOnline={false} {...controls} />);
    expect(await screen.findByText('Nothing has run yet, so there is no log to send.')).toBeInTheDocument();
    expect(screen.queryByText('If it keeps failing, copy the log below and send it to support.')).not.toBeInTheDocument();
    expect(screen.getByText('(no log captured yet)')).toBeInTheDocument();
    expect(screen.getByText(`Output of the backend that stopped at ${new Date(CRASH.at).toLocaleTimeString()}`)).toBeInTheDocument();
  });

  it('shows the live tail rather than the crash log when the tail has output', async () => {
    hostMock.host.serverDiagnostics.mockResolvedValue({ ...DIAG, running: true, recentLog: 'restarted fine', lastCrash: CRASH });
    render(<BackendSection serverOnline {...controls} />);
    expect(await screen.findByText('restarted fine')).toBeInTheDocument();
    expect(screen.queryByText(/Traceback: boom/)).not.toBeInTheDocument();
  });
});

describe('BackendSection live log', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('shows new log lines without a manual refresh and stops polling on close', async () => {
    hostMock.host.serverDiagnostics.mockReset()
      .mockResolvedValueOnce(({ ...DIAG, recentLog: 'line one' }))
      .mockResolvedValue(({ ...DIAG, recentLog: 'line one\nline two' }));
    const { unmount } = render(<BackendSection onStartServer={() => {}} onStopServer={() => {}} />);

    expect(await screen.findByText('line one')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(await screen.findByText(/line two/)).toBeInTheDocument();

    unmount();
    const calls = hostMock.host.serverDiagnostics.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(hostMock.host.serverDiagnostics).toHaveBeenCalledTimes(calls);
  });

  it('keeps the last log when a poll fails', async () => {
    hostMock.host.serverDiagnostics.mockReset()
      .mockResolvedValueOnce(({ ...DIAG, recentLog: 'still here' }))
      .mockRejectedValue(new Error('ipc down'));
    render(<BackendSection onStartServer={() => {}} onStopServer={() => {}} />);

    expect(await screen.findByText('still here')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(hostMock.host.serverDiagnostics.mock.calls.length).toBeGreaterThan(1);
    expect(screen.getByText('still here')).toBeInTheDocument();
  });

  it('follows the tail at the bottom and stays put once the reader scrolls up', async () => {
    const geometry = (el, scrollTop) => {
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1000 });
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 200 });
      el.scrollTop = scrollTop;
    };
    hostMock.host.serverDiagnostics.mockReset()
      .mockResolvedValueOnce(({ ...DIAG, recentLog: 'first' }))
      .mockResolvedValue(({ ...DIAG, recentLog: 'first\nsecond' }));
    render(<BackendSection onStartServer={() => {}} onStopServer={() => {}} />);
    const pre = (await screen.findByText('first')).closest('pre');

    geometry(pre, 800);
    fireEvent.scroll(pre);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(pre.scrollTop).toBe(1000);

    geometry(pre, 100);
    fireEvent.scroll(pre);
    hostMock.host.serverDiagnostics.mockResolvedValue(({ ...DIAG, recentLog: 'first\nsecond\nthird' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(await screen.findByText(/third/)).toBeInTheDocument();
    expect(pre.scrollTop).toBe(100);
  });
});
