/*
 * Checks the generated document preview notices and the pinned Library Mermaid
 * script in a renderer build.
 * The package.json postbuild:renderer and postbuild:web hooks run it on
 * dist/renderer and dist/renderer-web.
 *
 *   node scripts/verify-preview-build.mjs <build output folder>
 */
import path from 'node:path';

import { NOTICES_FILE, scriptSha256, verifyBuildNotices } from './preview-bundles.mjs';

const [buildDir] = process.argv.slice(2);
if (!buildDir) throw new Error('usage: node scripts/verify-preview-build.mjs <build output folder>');
const output = path.resolve(buildDir);
verifyBuildNotices(output);
const { verifyShippedMermaid } = await import('../src/renderer/cowork/factory/library/mermaid/build.mjs');
verifyShippedMermaid(output, scriptSha256);
console.log(`${buildDir} verified ${NOTICES_FILE} and the Library Mermaid script hash`);
