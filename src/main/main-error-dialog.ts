import { diagnostic } from '../shared/diagnostics';

export function isChromiumNetError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('net::ERR_');
}

export function installMainExceptionHandler(): void {
  process.on('uncaughtException', (err) => {
    if (isChromiumNetError(err)) {
      // The request retries on its own. The diagnostic keeps the error's type
      // and stack position, not its message.
      diagnostic('main.error-dialog', 'WARNING', 'uncaught_network_error', err);
      return;
    }
    // The listener takes ownership of Electron's default modal. Keep the
    // exception visible in diagnostics while the window remains usable.
    diagnostic('main.error-dialog', 'ERROR', 'uncaught_exception', err);
  });
}
