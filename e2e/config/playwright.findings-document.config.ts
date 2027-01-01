import { defineConfig } from '@playwright/test';
import workItemShots from './playwright.work-item-page-shots.config';

export default defineConfig(workItemShots, {
  testMatch: ['findings.ts'],
  outputDir: '../../test-results/findings-document-run',
  timeout: 90_000,
});
