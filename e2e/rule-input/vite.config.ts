import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const repo = path.resolve(__dirname, '../..');
export default defineConfig({
  root: __dirname, publicDir: false, plugins: [react()],
  cacheDir: path.join(repo, 'node_modules/.vite/rule-input'),
  define: { __PLATFORM_UI__: 'true', __WEB_BUILD__: 'false' },
  resolve: { alias: { '@shared': path.join(repo, 'src/shared') } },
  build: { outDir: path.join(repo, 'node_modules/.cache/rule-input'), emptyOutDir: true },
  preview: { host: '127.0.0.1', port: 5491, strictPort: true },
});
