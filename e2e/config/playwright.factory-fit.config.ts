import { defineConfig } from '@playwright/test';

/* Factory's cards, rows and pages in the widths a pane takes, with the
   longest words they hold, so the spec can measure that each part stays
   inside its box. The zone and the language are fixed, so dates read alike.
   Reduced motion makes popovers open at their full size at once: a menu
   measured during its 80ms scale-in reads up to 3% narrower. */
export default defineConfig({
  testDir: '..', testMatch: ['factory-fit.spec.ts'],
  workers: 1, timeout: 30_000, reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5382', viewport: { width: 1440, height: 900 }, timezoneId: 'America/New_York', locale: 'en-US',
    contextOptions: { reducedMotion: 'reduce' }, trace: 'retain-on-failure',
  },
  webServer: {
    cwd: '../..',
    command: 'npx vite build --config e2e/factory-fit/vite.config.ts && npx vite preview --config e2e/factory-fit/vite.config.ts',
    url: 'http://127.0.0.1:5382',
    timeout: 300_000,
  },
});
