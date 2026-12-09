import { defineConfig } from '@playwright/test';

const port = Number(process.env.LIBRARY_MERMAID_TEST_PORT ?? 5478);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Library test port');
const baseURL = `http://127.0.0.1:${port}`;
const viteConfig = 'e2e/library-reader/vite.mermaid.config.ts';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['library-mermaid.spec.ts', 'library-mermaid-electron.spec.ts'],
  workers: 1,
  reporter: 'list',
  use: { baseURL, viewport: { width: 1280, height: 720 }, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', testMatch: 'library-mermaid.spec.ts' },
    { name: 'electron', testMatch: 'library-mermaid-electron.spec.ts' },
  ],
  webServer: {
    command: `npx vite build --config ${viteConfig} && npx vite preview --config ${viteConfig} --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
