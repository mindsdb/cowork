import { once } from 'node:events';
import type { ElectronApplication } from '@playwright/test';

// Electron can close its window and leave its main process alive. Playwright
// can also keep waiting for a context after that process has already exited.
export async function closeFixtureApp(app: ElectronApplication | undefined): Promise<void> {
  if (!app) return;
  const child = app.process();
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    try {
      void app.close().catch(() => { /* The process exit below completes fixture cleanup. */ });
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
  // Chromium helpers can inherit the fixture's output descriptors. Release
  // our ends after exit so Node emits 'close' and Playwright unregisters it.
  for (const stream of child.stdio) stream?.destroy();
}
