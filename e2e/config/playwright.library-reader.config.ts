import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '..', testMatch: ['library-reader.spec.ts', 'library-follow.spec.ts', 'library-versions.spec.ts', 'library-images.spec.ts', 'library-needs-word.spec.ts', 'library-editor.spec.ts', 'library-selection.spec.ts', 'library-live-preview.spec.ts', 'library-caret-board.spec.ts'],
  workers: 1, timeout: 30_000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5369', viewport: { width: 1280, height: 720 }, trace: 'retain-on-failure' },
  webServer: {
    cwd: '../..',
    command: 'npx vite build --config e2e/library-reader/vite.config.ts && npx vite preview --config e2e/library-reader/vite.config.ts',
    url: 'http://127.0.0.1:5369',
    timeout: 300_000,
  },
});
