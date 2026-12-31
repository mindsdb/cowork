import { defineConfig } from '@playwright/test';

const port = Number(process.env.SKILL_READER_TEST_PORT ?? 5479);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid skill reader test port');
const baseURL = `http://127.0.0.1:${port}`;
const viteConfig = 'e2e/skill-reader/vite.config.ts';

export default defineConfig({
  testDir: '..',
  testMatch: 'skill-reader.spec.ts',
  workers: 1,
  reporter: 'list',
  use: { baseURL, viewport: { width: 1280, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium' }],
  webServer: {
    cwd: '../..',
    command: `npx vite build --config ${viteConfig} && npx vite preview --config ${viteConfig} --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
