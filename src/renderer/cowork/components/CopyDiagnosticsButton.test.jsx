import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const serverDiagnostics = vi.fn();
const getVersionInfo = vi.fn();
vi.mock('../../platform/host', () => ({
  host: { serverDiagnostics: (...a) => serverDiagnostics(...a) },
  getVersionInfo: (...a) => getVersionInfo(...a),
}));
const copyText = vi.fn();
vi.mock('../lib/clipboard', () => ({ copyText: (...a) => copyText(...a) }));
const fetchFactoryVersion = vi.fn();
vi.mock('../factory/factoryVersion', () => ({ fetchFactoryVersion: (...a) => fetchFactoryVersion(...a) }));

import CopyDiagnosticsButton from './CopyDiagnosticsButton';

beforeEach(() => {
  vi.clearAllMocks();
  getVersionInfo.mockResolvedValue({ app: '1.2.3', ui: null, source: 'bundled', buildKind: null });
  serverDiagnostics.mockResolvedValue({ recentLog: 'boom happened' });
  copyText.mockResolvedValue(true);
  fetchFactoryVersion.mockResolvedValue({ kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null });
});

const health = { server_version: '4.5.6', anton_version: '7.8.9' };

describe('CopyDiagnosticsButton', () => {
  it('copies the versions, the reference, the code and the log', async () => {
    render(<CopyDiagnosticsButton requestId="direct-abc" code="anton_error" health={health} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    const text = copyText.mock.calls[0][0];
    expect(text).toContain('App shell: 1.2.3');
    expect(text).toContain('Server: 4.5.6');
    expect(text).toContain('Agent: 7.8.9');
    expect(text).toContain('Factory: 0123456789ab');
    expect(text).toContain('Reference: direct-abc');
    expect(text).toContain('Error code: anton_error');
    expect(text).toContain('boom happened');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('keeps the Factory row on a dash when the server has no factory route', async () => {
    fetchFactoryVersion.mockResolvedValue({ kind: 'missing' });
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    const text = copyText.mock.calls[0][0];
    expect(text).toContain('Server: 4.5.6');
    expect(text).toContain('Factory: —');
    expect(fetchFactoryVersion).toHaveBeenCalledWith({ timeoutMs: expect.any(Number) });
  });

  it('prints a failed Factory read as unavailable, never as the dash for a cowork-server without Factory routes', async () => {
    fetchFactoryVersion.mockResolvedValue({ kind: 'failed' });
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    const text = copyText.mock.calls[0][0];
    expect(text).toContain('Server: —');
    expect(text).toContain('Factory: unavailable');
  });

  it('scrubs a secret out of the log before it reaches the clipboard', async () => {
    serverDiagnostics.mockResolvedValue({ recentLog: 'api_key=sk-proj-1234567890abcdef' });
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    expect(copyText.mock.calls[0][0]).not.toMatch(/sk-proj-1234567890abcdef/);
  });

  /* Main's automatic restarts empty the tail, so the crash they recover from
     travels in its own field, and its log is scrubbed like the tail. */
  it('copies the last crash with its log scrubbed beside the tail', async () => {
    serverDiagnostics.mockResolvedValue({
      recentLog: 'restarted fine',
      lastCrash: { at: Date.UTC(2026, 11, 8, 15, 0, 0), exitCode: 1, exitSignal: null, log: 'Traceback\napi_key=sk-proj-1234567890abcdef' },
    });
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    const text = copyText.mock.calls[0][0];
    expect(text).toContain('restarted fine');
    expect(text).toContain('Last crash: 2026-12-08T15:00:00.000Z, exit code 1');
    expect(text).toContain('Last crash log:\nTraceback');
    expect(text).not.toMatch(/sk-proj-1234567890abcdef/);
  });

  it('names the signal of a crash that left no exit code', async () => {
    serverDiagnostics.mockResolvedValue({
      recentLog: '',
      lastCrash: { at: Date.UTC(2026, 11, 8, 15, 0, 0), exitCode: null, exitSignal: 'SIGKILL', log: '' },
    });
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    const text = copyText.mock.calls[0][0];
    expect(text).toContain('Last crash: 2026-12-08T15:00:00.000Z, signal SIGKILL');
    expect(text).not.toContain('Last crash log:');
  });

  it('still copies what it has when the diagnostics call rejects', async () => {
    serverDiagnostics.mockRejectedValue(new Error('bridge gone'));
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    const text = copyText.mock.calls[0][0];
    expect(text).toContain('Reference: r');
    expect(text).toContain('the server did not report that version');
  });

  it('omits the log section in web mode, where the stub answers with none', async () => {
    // platform/host.ts resolves a web shape rather than rejecting, so this is
    // the path a browser user actually takes.
    serverDiagnostics.mockResolvedValue({ running: true, recentLog: '' });
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    const text = copyText.mock.calls[0][0];
    expect(text).toContain('Reference: r');
    expect(text).toContain('Server: 4.5.6');
    expect(text).not.toContain('Recent server log:');
  });

  it('gathers once for a double click', async () => {
    let release;
    serverDiagnostics.mockReturnValue(new Promise((r) => { release = () => r({ recentLog: 'x' }); }));
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
    const button = screen.getByRole('button', { name: 'Copy diagnostics' });

    await userEvent.click(button);
    await userEvent.click(button);
    release();

    await screen.findByRole('button', { name: 'Copied' });
    expect(copyText).toHaveBeenCalledTimes(1);
  });

  it('settles back to the idle label rather than sitting on Copied', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
      await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
      await screen.findByRole('button', { name: 'Copied' });

      await act(async () => { vi.advanceTimersByTime(1600); });
      expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when the clipboard write fails rather than looking inert', async () => {
    copyText.mockResolvedValue(false);
    render(<CopyDiagnosticsButton requestId="r" code="anton_error" health={health} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    expect(await screen.findByRole('button', { name: "Couldn't copy" })).toBeTruthy();
  });
});
