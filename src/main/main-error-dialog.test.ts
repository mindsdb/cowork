import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('electron', () => ({ dialog: { showErrorBox: vi.fn() } }));

import { dialog } from 'electron';
import { installMainExceptionHandler, isChromiumNetError } from './main-error-dialog';

const runnerListeners = process.listeners('uncaughtException');

afterEach(() => {
  for (const listener of process.listeners('uncaughtException')) {
    if (!runnerListeners.includes(listener)) process.off('uncaughtException', listener);
  }
  vi.restoreAllMocks();
});

// Call only the listener under test; emitting would also reach the runner's own.
function fireUncaught(err: Error): void {
  const added = process.listeners('uncaughtException').filter((l) => !runnerListeners.includes(l));
  for (const listener of added) listener(err, 'uncaughtException');
}

describe('isChromiumNetError', () => {
  it('matches Chromium net errors only', () => {
    expect(isChromiumNetError(new Error('net::ERR_NETWORK_CHANGED'))).toBe(true);
    expect(isChromiumNetError(new Error('ECONNRESET'))).toBe(false);
    expect(isChromiumNetError('net::ERR_NETWORK_CHANGED')).toBe(false);
  });
});

describe('installMainExceptionHandler', () => {
  it('logs a net error from a listener-less request instead of showing the dialog', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installMainExceptionHandler();
    fireUncaught(new Error('net::ERR_NETWORK_CHANGED'));
    expect(dialog.showErrorBox).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    const entry = JSON.parse(String(log.mock.calls[0][0]));
    expect(entry).toMatchObject({
      logger: 'main.error-dialog',
      event: 'uncaught_network_error',
      error_type: 'Error',
    });
    expect(JSON.stringify(entry)).not.toContain('ERR_NETWORK_CHANGED');
  });

  it.each([
    new Error('setTypeOfService EINVAL'),
    new TypeError('private detail'),
  ])('logs an uncaught $name and returns without a dialog', (err) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    installMainExceptionHandler();
    fireUncaught(err);
    expect(dialog.showErrorBox).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    const entry = JSON.parse(String(log.mock.calls[0][0]));
    expect(entry).toMatchObject({
      event: 'uncaught_exception',
      error_type: err.name,
      log_level: 'ERROR',
    });
    expect(JSON.stringify(entry)).not.toContain(err.message);
  });
});
