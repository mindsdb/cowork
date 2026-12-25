import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e', testMatch: ['factory-parts.spec.ts'],
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5378', viewport: { width: 1440, height: 1700 }, trace: 'retain-on-failure' },
  webServer: {
    command: 'npx vite build --config e2e/factory-parts/vite.config.ts && npx vite preview --config e2e/factory-parts/vite.config.ts',
    url: 'http://127.0.0.1:5378',
    timeout: 300_000,
  },
});
