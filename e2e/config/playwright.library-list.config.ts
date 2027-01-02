import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: ['library-list.spec.ts'],
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5370', viewport: { width: 1280, height: 720 }, trace: 'retain-on-failure' },
  webServer: {
    cwd: '../..',
    command: 'npx vite build --config e2e/library-list/vite.config.ts && npx vite preview --config e2e/library-list/vite.config.ts',
    url: 'http://127.0.0.1:5370', reuseExistingServer: false, timeout: 180_000,
  },
});
