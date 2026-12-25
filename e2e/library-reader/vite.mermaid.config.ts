import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, mergeConfig } from 'vite';
import desktopConfig from '../../src/renderer/vite.config';
import { readerFixture } from './vite.config';

const desktop = readFileSync(path.resolve(__dirname, '../../src/renderer/index.html'), 'utf8');
const desktopMeta = desktop.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]+"\s*\/?>/i)?.[0];
if (!desktopMeta) throw new Error('Missing desktop window CSP');
const strictMeta = desktopMeta.replace(/script-src [^;"]+/, directive =>
  directive.split(/\s+/).filter(source => source !== "'unsafe-inline'").join(' '));

/* Tighten the desktop template before the production HTML transforms run.
   The renderer config registers the transform that supplies the frame hash. */
export default defineConfig(env => mergeConfig(readerFixture, {
  plugins: [
    ...(desktopConfig(env).plugins ?? []),
    {
      name: 'strict-library-window',
      transformIndexHtml: {
        order: 'pre',
        handler: (html: string) => html.replace('<head>', '<head>' + strictMeta),
      },
    },
  ],
  build: { outDir: path.resolve(__dirname, 'dist'), emptyOutDir: true },
}));
