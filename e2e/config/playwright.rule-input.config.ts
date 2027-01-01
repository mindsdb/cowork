import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5491';
export default defineConfig({
  testDir: '..', testMatch: 'rule-input.spec.ts', workers: 1,
  use: { baseURL, permissions: ['clipboard-read', 'clipboard-write'], trace: 'retain-on-failure' },
  webServer: {
    cwd: '../..',
    command: 'npx vite build --config e2e/rule-input/vite.config.ts && npx vite preview --config e2e/rule-input/vite.config.ts',
    url: baseURL, timeout: 180_000,
  },
});
