import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  // The renderer's fonts, so the page measures in Inter as the app draws it.
  publicDir: path.resolve(__dirname, '../../src/renderer/public'),
  // Standalone fixture: supply the renderer's compile-time switches.
  define: {
    __PLATFORM_UI__: 'true', __WEB_BUILD__: 'false', __APP_VERSION__: '"0.0.0"', __GIT_HASH__: '""', __BUILD_TIME__: '""',
  },
  cacheDir: path.resolve(__dirname, '../../node_modules/.vite', path.basename(__dirname)),
  server: { host: '127.0.0.1', port: 5381, strictPort: true, fs: { allow: [path.resolve(__dirname, '../..')] } },
  resolve: { alias: { '@shared': path.resolve(__dirname, '../../src/shared') } },
});
