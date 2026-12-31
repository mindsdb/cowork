import { defineConfig } from '@playwright/test';

/* The build's shots of ENG-5776's work item page boards (e2e/work-item-page/
   shoot.ts), on the work item page fixture, with the page's time zone fixed;
   the file fixes its clock. It is no `.spec.ts` and its folder is not e2e/,
   so neither the Electron run (playwright.config.ts) nor the fixture suites'
   run (playwright.fixtures.config.ts) takes it: the shots run only here. Its
   output folder is its own, so a run never empties the shots' folder, and it
   reuses the fixture's server when the page's spec already runs one. */
export default defineConfig({
  testDir: '../work-item-page', testMatch: ['shoot.ts'],
  workers: 1, timeout: 30_000, reporter: 'list', outputDir: '../../test-results/work-item-page-shots-run',
  use: { baseURL: 'http://127.0.0.1:5381', timezoneId: 'America/New_York', locale: 'en-US' },
  webServer: { cwd: '../..', command: 'npx vite --config e2e/work-item-page/vite.config.ts', url: 'http://127.0.0.1:5381', reuseExistingServer: !process.env.CI },
});
