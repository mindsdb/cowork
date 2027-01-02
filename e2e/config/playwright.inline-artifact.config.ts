import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: 'inline-artifact.spec.ts',
  workers: 1, timeout: 120_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5212', viewport: { width: 1280, height: 900 }, trace: 'retain-on-failure' },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/inline-artifact/vite.config.ts', url: 'http://127.0.0.1:5212', reuseExistingServer: !process.env.CI },
});
