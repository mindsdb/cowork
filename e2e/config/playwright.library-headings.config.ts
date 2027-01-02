import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:5377';

export default defineConfig({
  testDir: '..',
  testMatch: 'library-headings.spec.ts',
  workers: 1,
  use: {
    baseURL: url,
    viewport: { width: 1360, height: 790 },
    locale: 'en-US',
    permissions: ['clipboard-read', 'clipboard-write'],
    trace: 'retain-on-failure',
  },
  webServer: {
    cwd: '../..',
    command: 'npx vite build --config e2e/library-headings/vite.config.ts && npx vite preview --config e2e/library-headings/vite.config.ts',
    url,
    timeout: 300_000,
  },
});
