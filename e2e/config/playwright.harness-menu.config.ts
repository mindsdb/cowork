import { defineConfig } from '@playwright/test';

const port = Number(process.env.HARNESS_MENU_TEST_PORT ?? 5480);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid harness menu test port');
const baseURL = `http://127.0.0.1:${port}`;
const viteConfig = 'e2e/harness-menu/vite.config.ts';

export default defineConfig({
  testDir: '..',
  testMatch: 'harness-menu.spec.ts',
  workers: 1,
  use: { baseURL, viewport: { width: 840, height: 720 }, trace: 'retain-on-failure' },
  webServer: {
    cwd: '../..',
    command: `npx vite build --config ${viteConfig} && npx vite preview --config ${viteConfig} --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL + '/composer-harness-picker-fixture.html',
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
