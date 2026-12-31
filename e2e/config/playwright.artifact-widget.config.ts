import { defineConfig } from '@playwright/test';

/* Serves the renderer's own artifact-widget fixture page (the widget's window, its HUD while the widget is made), so
   whether the list of steps follows its newest entry is checked with a real layout. */
export default defineConfig({
  testDir: '..', testMatch: 'artifact-widget.spec.ts',
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5368', viewport: { width: 520, height: 400 }, trace: 'retain-on-failure' },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/artifact-widget/vite.config.ts', url: 'http://127.0.0.1:5368/artifact-widget-fixture.html', reuseExistingServer: !process.env.CI },
});
