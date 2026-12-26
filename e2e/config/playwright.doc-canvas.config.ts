import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: 'doc-canvas.spec.ts',
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5366', viewport: { width: 1000, height: 800 }, trace: 'retain-on-failure' },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/doc-canvas/vite.config.ts', url: 'http://127.0.0.1:5366', reuseExistingServer: !process.env.CI },
});
