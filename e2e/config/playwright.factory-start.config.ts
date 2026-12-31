import { defineConfig } from '@playwright/test';

const port = Number(process.env.FACTORY_START_TEST_PORT ?? 5493);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Factory start test port');
const baseURL = `http://127.0.0.1:${port}`;
const viteConfig = 'e2e/factory-start/vite.config.ts';

export default defineConfig({
  testDir: '..',
  testMatch: 'factory-start.spec.ts',
  workers: 1,
  reporter: 'list',
  use: { baseURL, viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure' },
  webServer: {
    cwd: '../..',
    command: `npx vite build --config ${viteConfig} && npx vite preview --config ${viteConfig} --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL + '/factory-workspace-fixture.html',
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
