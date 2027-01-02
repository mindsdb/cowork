import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const renderer = path.resolve(__dirname, '../../src/renderer');

export default defineConfig({
  root: renderer,
  plugins: [react()],
  cacheDir: path.resolve(__dirname, '../../node_modules/.vite/factory-start'),
  publicDir: false,
  define: { __PLATFORM_UI__: 'true', __WEB_BUILD__: 'false' },
  resolve: { alias: {
    '@shared': path.resolve(renderer, '../shared'),
    '/fonts': path.join(renderer, 'public/fonts'),
  } },
  build: {
    outDir: path.resolve(__dirname, '../../node_modules/.cache/factory-start'),
    emptyOutDir: true,
    rollupOptions: {
      input: [path.join(renderer, 'factory-workspace-fixture.html'), path.join(renderer, 'coordinator-panel-fixture.html'),
        path.join(renderer, 'visual-fixtures/factory-work-items.html')],
      // Each fixture's desktop-bridge stand-in must run before platform/host reads it,
      // and without this a shared chunk can run first.
      output: { strictExecutionOrder: true },
    },
  },
});
