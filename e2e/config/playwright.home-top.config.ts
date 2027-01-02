import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: 'home-top.spec.ts',
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5367', viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure' },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/home-top/vite.config.ts', url: 'http://127.0.0.1:5367', reuseExistingServer: !process.env.CI },
});
