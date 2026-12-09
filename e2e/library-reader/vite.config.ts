import { defineConfig, mergeConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { generatePreviewBundles } from '../../scripts/preview-bundles.mjs';

export const readerFixture = defineConfig({
  root: __dirname,
  publicDir: path.resolve(__dirname, '../../src/renderer/public'),
  plugins: [{
    name: 'library-reader-preview-bundles',
    async config(_config, { isPreview }) {
      if (!isPreview) await generatePreviewBundles();
    },
  }],
  // Standalone fixture: supply the renderer's compile-time switches.
  define: { __PLATFORM_UI__: 'true', __WEB_BUILD__: 'false' },
  cacheDir: path.resolve(__dirname, '../../node_modules/.vite', path.basename(__dirname)),
  server: { host: '127.0.0.1', port: 5367, strictPort: true, fs: { allow: [path.resolve(__dirname, '../..')] } },
  resolve: { alias: { '@shared': path.resolve(__dirname, '../../src/shared') } },
});

/* host.ts takes the tray's bridge from tray-bridge.ts here, so `&screen=`
   can answer a Send as desktop main does. */
const trayBridge: Plugin = {
  name: 'library-reader-tray-bridge',
  enforce: 'pre',
  resolveId(source, importer) {
    return source === './factory-tray' && importer?.endsWith('/src/renderer/platform/host.ts')
      ? path.resolve(__dirname, 'tray-bridge.ts') : null;
  },
};

export default mergeConfig(readerFixture, { plugins: [react(), trayBridge] });
