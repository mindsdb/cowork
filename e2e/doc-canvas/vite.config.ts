import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The app's own policy, so a test that nothing leaves the page tests what the app does.
const policy = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(
  readFileSync(path.resolve(__dirname, '../../src/renderer/index.html'), 'utf8'),
)![0];

export default defineConfig({
  root: __dirname,
  // Its own dependency cache: npm run test:fixtures starts every fixture's server
  // at once, and servers sharing node_modules/.vite delete each other's files.
  cacheDir: path.resolve(__dirname, '../../node_modules/.vite', path.basename(__dirname)),
  // host.ts reads the build target (src/renderer/lib/buildTarget.ts).
  define: { __WEB_BUILD__: 'false', __PLATFORM_UI__: 'true', __APP_VERSION__: '"0.0.0"', __GIT_HASH__: '""', __BUILD_TIME__: '""' },
  publicDir: path.resolve(__dirname, '../../src/renderer/public'),
  plugins: [react(), { name: 'app-policy', transformIndexHtml: (html) => html.replace('<head>', `<head>${policy}`) }],
  server: { host: '127.0.0.1', port: 5366, strictPort: true, fs: { allow: [path.resolve(__dirname, '../..')] } },
  resolve: { alias: { '@shared': path.resolve(__dirname, '../../src/shared') } },
});
