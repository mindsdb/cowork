// The renderer's step code imports src/shared's TypeScript without an extension, as Vite resolves it. Plain Node
// (these runners) resolves such an import to its .ts file and strips the types (Node 22.18+/24). Imported first.
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);
