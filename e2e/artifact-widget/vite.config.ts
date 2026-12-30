import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from 'vite';
import path from 'node:path';
import renderer from '../../src/renderer/vite.config';

/* The renderer's own config (its fixture pages, the widget window's CSS as the app builds it), on its own port and
   with its own dependency cache: npm run test:fixtures starts every fixture's server at once, and servers sharing
   node_modules/.vite delete each other's files. */
export default defineConfig((env: ConfigEnv) => mergeConfig(
  (typeof renderer === 'function' ? renderer(env) : renderer) as UserConfig,
  {
    root: path.resolve(__dirname, '../../src/renderer'),
    cacheDir: path.resolve(__dirname, '../../node_modules/.vite', path.basename(__dirname)),
    server: { host: '127.0.0.1', port: 5368, strictPort: true },
  },
));
