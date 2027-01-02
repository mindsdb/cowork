import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: ['model-router-pill.spec.ts'],
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5213', viewport: { width: 1280, height: 900 }, trace: 'retain-on-failure' },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/model-router-pill/vite.config.ts', url: 'http://127.0.0.1:5213', reuseExistingServer: !process.env.CI },
});
