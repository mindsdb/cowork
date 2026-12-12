import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const repo = path.resolve(__dirname, '../..');

export default defineConfig({
  root: __dirname,
  publicDir: path.join(repo, 'src/renderer/public'),
  plugins: [react()],
  define: { __PLATFORM_UI__: 'true', __WEB_BUILD__: 'false' },
  resolve: { alias: { '@shared': path.join(repo, 'src/shared') } },
  build: { outDir: path.join(repo, 'dist/e2e-library-headings'), emptyOutDir: true },
  preview: { host: '127.0.0.1', port: 5377, strictPort: true },
});
