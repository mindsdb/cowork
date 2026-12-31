import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: 'modal.spec.ts',
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5209', viewport: { width: 1024, height: 640 }, trace: 'retain-on-failure' },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/modal/vite.config.ts', url: 'http://127.0.0.1:5209', reuseExistingServer: !process.env.CI },
});
