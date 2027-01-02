import { defineConfig, devices } from '@playwright/test';
import { libraryMermaidServer, libraryMermaidURL } from './playwright.library-mermaid.config';

/*
 * Document preview suite, run by .github/workflows/document-preview.yml.
 *
 * - web: Chromium against the preview harness page, one spec per type under
 *   e2e/document-preview. The harness's Vite config serves that page on
 *   HARNESS_URL.
 * - electron: the desktop isolation spec against the built app (needs
 *   `npm run build` first, like playwright.config.ts), and the Library
 *   diagram frame's credential check, which loads the Mermaid fixture page
 *   from playwright.library-mermaid.config.ts's server.
 *
 * The top-level testMatch names every spec, so playwright.config.ts leaves
 * them out of the Electron launch smoke.
 */
const HARNESS_VITE_CONFIG = 'e2e/document-preview/vite.config.ts';
const HARNESS_URL = 'http://127.0.0.1:5210';

export default defineConfig({
  testDir: '..',
  testMatch: ['document-preview/**/*.spec.ts', 'document-preview-electron.spec.ts', 'library-mermaid-electron.spec.ts'],
  timeout: 60_000,
  // The Electron app is a singleton (one instance, one userData dir).
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  // These specs check isolation, so a test that fails its first attempt fails the run.
  failOnFlakyTests: !!process.env.CI,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  use: {
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'web',
      testDir: '../document-preview',
      testMatch: '*.spec.ts',
      use: { ...devices['Desktop Chrome'], baseURL: HARNESS_URL },
    },
    {
      name: 'electron',
      testMatch: ['document-preview-electron.spec.ts', 'library-mermaid-electron.spec.ts'],
      use: { baseURL: libraryMermaidURL },
    },
  ],
  webServer: [
    { cwd: '../..', command: `npx vite --config ${HARNESS_VITE_CONFIG}`, url: HARNESS_URL, reuseExistingServer: !process.env.CI },
    libraryMermaidServer,
  ],
});
