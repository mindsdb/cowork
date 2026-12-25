import path from 'node:path';
import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from 'vite';
import strictLibraryWindow from '../library-reader/vite.mermaid.config';

/* The Library's strict-window build (the desktop template without
   'unsafe-inline' and the pinned frame hash), with this folder's entry. */
const strict = strictLibraryWindow as (env: ConfigEnv) => UserConfig;

export default defineConfig(env => mergeConfig(strict(env), {
  root: __dirname,
  build: { outDir: path.resolve(__dirname, 'dist'), emptyOutDir: true },
}));
