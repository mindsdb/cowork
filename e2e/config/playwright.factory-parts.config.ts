import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: ['factory-parts.spec.ts'],
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5378', viewport: { width: 1440, height: 1700 }, trace: 'retain-on-failure' },
  webServer: [{
    cwd: '../..',
    command: 'npx vite build --config e2e/factory-parts/vite.config.ts && npx vite preview --config e2e/factory-parts/vite.config.ts',
    url: 'http://127.0.0.1:5378',
    timeout: 300_000,
  }, {
    /* The dev server, for the tests a build can't serve (DEV_URL in the spec). */
    cwd: '../..',
    command: 'npx vite --config e2e/factory-parts/vite.config.ts --port 5379',
    url: 'http://127.0.0.1:5379',
    timeout: 120_000,
  }],
});
