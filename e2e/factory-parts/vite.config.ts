import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: __dirname,
  // The renderer's public folder serves Inter (/fonts), so the parts measure the app's own font on every platform.
  publicDir: path.resolve(__dirname, '../../src/renderer/public'),
  plugins: [react()],
  // Standalone fixture: supply the renderer's compile-time switches.
  define: { __PLATFORM_UI__: 'true', __WEB_BUILD__: 'false' },
  cacheDir: path.resolve(__dirname, '../../node_modules/.vite', path.basename(__dirname)),
  server: { host: '127.0.0.1', port: 5378, strictPort: true, fs: { allow: [path.resolve(__dirname, '../..')] } },
  resolve: { alias: { '@shared': path.resolve(__dirname, '../../src/shared') } },
  /* The suite runs against a built preview: the dev server's per-module page
     loads cost seconds each on a CI runner. */
  build: {
    outDir: path.resolve(__dirname, '../../dist/e2e-factory-parts'), emptyOutDir: true,
    rollupOptions: {
      input: ['index.html', 'agent.html'].map(page => path.resolve(__dirname, page)),
      // The agent page's desktop-bridge stand-in must run before platform/host reads it,
      // and without this a shared chunk can run first.
      output: { strictExecutionOrder: true },
    },
  },
  preview: { host: '127.0.0.1', port: 5378, strictPort: true },
});
