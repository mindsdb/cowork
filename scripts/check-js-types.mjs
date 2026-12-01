#!/usr/bin/env node
// Type-checks the renderer's JavaScript against a per-file error baseline.
//
//   npm run typecheck:js                         fail on any file above its baseline
//   npm run typecheck:js -- --update-baseline    lower the baseline after fixing errors
//
// tsconfig.json covers only .ts/.tsx, so most of the renderer was never type
// checked. Turning checkJs on everywhere would mean fixing thousands of errors
// first; instead each file keeps its current count and can only go down. A file
// that drops to zero stays at zero, and a new .js/.jsx file must be TypeScript.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASELINE = path.join(ROOT, 'checkjs-baseline.json');
const update = process.argv.includes('--update-baseline');
const require = createRequire(import.meta.url);
const tsc = require.resolve('typescript/bin/tsc');

/** Runs tsc and returns { file: errorCount } for every file with errors. */
function currentErrors() {
  let out = '';
  try {
    out = execFileSync(process.execPath, [tsc, '-p', 'tsconfig.checkjs.json', '--pretty', 'false'], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    // tsc exits non-zero whenever it reports errors; only a run with no
    // diagnostics at all means it failed to start.
    out = String(err.stdout || '');
    if (!/error TS\d+/.test(out)) throw err;
  }
  const counts = {};
  for (const line of out.split('\n')) {
    const m = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
    if (m) counts[m[1]] = (counts[m[1]] || 0) + 1;
  }
  return counts;
}

/** Every non-test renderer .js/.jsx file, so a new one can be told apart from a
 *  clean one. A file with a hand-written .d.ts beside it is left out: tsc reads
 *  the .d.ts in its place, so the file itself is never checked. */
function jsFiles() {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src/renderer'], { cwd: ROOT, encoding: 'utf8' });
  const all = out.split('\n').filter((f) => /\.jsx?$/.test(f) && !/\.test\./.test(f) && !f.startsWith('src/renderer/public/'));
  const shadowed = all.filter((f) => existsSync(path.join(ROOT, f.replace(/\.jsx?$/, '.d.ts'))));
  return { checked: all.filter((f) => !shadowed.includes(f)), shadowed };
}

const counts = currentErrors();
const { checked: files, shadowed } = jsFiles();
const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;

if (!baseline || update) {
  const next = {};
  for (const f of [...files].sort()) {
    const now = counts[f] || 0;
    // Updating only lowers counts. It never admits a new JS file, so the
    // TypeScript-for-new-files rule can't be bypassed through it.
    if (baseline && !(f in baseline)) continue;
    next[f] = baseline ? Math.min(baseline[f], now) : now;
  }
  writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n');
  const total = Object.values(next).reduce((a, b) => a + b, 0);
  console.log(`✓ checkjs baseline written: ${total} errors in ${Object.values(next).filter(Boolean).length} of ${files.length} JS files`);
  process.exit(0);
}

const problems = [];
const stale = [];
for (const [f, n] of Object.entries(counts)) {
  if (!/\.jsx?$/.test(f)) problems.push(`${f}: ${n} type error(s) in a TypeScript file`);
  else if (!(f in baseline)) continue; // reported below as a new JS file
  else if (n > baseline[f]) problems.push(`${f}: ${n} type errors, baseline ${baseline[f]}`);
}
for (const f of files) {
  if (!(f in baseline)) problems.push(`${f}: new JavaScript file. Write new renderer code in TypeScript (.ts/.tsx).`);
  else if ((counts[f] || 0) < baseline[f]) stale.push(f);
}

const total = Object.values(counts).reduce((a, b) => a + b, 0);
const clean = files.filter((f) => !counts[f]).length;
console.log(`checkjs: ${total} errors; ${clean} of ${files.length} JS files clean; ${shadowed.length} not checked (hand-written .d.ts)`);
if (problems.length) {
  console.error(`\n✗ ${problems.length} file(s) over the JS type baseline:\n  ${problems.join('\n  ')}`);
  console.error('\nRun `npx tsc -p tsconfig.checkjs.json` to see the errors. Fix them rather than raising the baseline.');
  process.exit(1);
}
if (stale.length) {
  console.error(`\n✗ ${stale.length} file(s) now have fewer errors than the baseline records:\n  ${stale.join('\n  ')}`);
  console.error('\nRun `npm run typecheck:js -- --update-baseline` to lock in the improvement.');
  process.exit(1);
}
console.log('✓ no file above its baseline');
