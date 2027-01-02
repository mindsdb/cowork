import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';

const port = Number(process.env.LIBRARY_MERMAID_TEST_PORT ?? 5478);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Library test port');
export const libraryMermaidURL = `http://127.0.0.1:${port}`;
const viteConfig = 'e2e/library-reader/vite.mermaid.config.ts';

/* The Library reader under the desktop window's strict policy. The Electron
   frame-credential spec, library-mermaid-electron.spec.ts, loads this page too.
   It needs the built app, so it runs in playwright.document-preview.config.ts's
   electron project, and that config starts this server as well. */
export const libraryMermaidServer = {
  cwd: '../..',
  command: `npx vite build --config ${viteConfig} && npx vite preview --config ${viteConfig} --host 127.0.0.1 --port ${port} --strictPort`,
  url: libraryMermaidURL,
  reuseExistingServer: false,
  timeout: 180_000,
} satisfies PlaywrightTestConfig['webServer'];

export default defineConfig({
  testDir: '..',
  testMatch: 'library-mermaid.spec.ts',
  workers: 1,
  reporter: 'list',
  use: { baseURL: libraryMermaidURL, viewport: { width: 1280, height: 720 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium' }],
  webServer: libraryMermaidServer,
});
