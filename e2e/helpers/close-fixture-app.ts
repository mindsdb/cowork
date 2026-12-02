import type { ElectronApplication } from '@playwright/test';

// Electron can close its window and leave the main process alive on shutdown.
// These fixture processes have their own temporary profiles.
export async function closeFixtureApp(app: ElectronApplication | undefined): Promise<void> {
  if (!app) return;
  const child = app.process();
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  try {
    await app.close();
  } finally {
    clearTimeout(timer);
  }
}
