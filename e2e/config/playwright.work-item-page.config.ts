import { defineConfig } from '@playwright/test';

/* The work item page's layout, and the start of its next agent, in a real
   browser on the visual fixtures' scenes, with the page's time zone fixed;
   the specs fix its clock. */
export default defineConfig({
  testDir: '..', testMatch: ['work-item-page.spec.ts', 'work-item-page-scrollbar.spec.ts', 'work-item-start.spec.ts'],
  workers: 1, timeout: 30_000, reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5381', viewport: { width: 1440, height: 1610 }, timezoneId: 'America/New_York', locale: 'en-US',
    trace: 'retain-on-failure',
  },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/work-item-page/vite.config.ts', url: 'http://127.0.0.1:5381' },
});
