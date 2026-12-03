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

// Git's NUL delimiter preserves non-ASCII paths and embedded whitespace.
const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src/renderer'], { cwd: ROOT, encoding: 'utf8' });
const files = paths.split('\0').filter(f => /\.jsx?$/.test(f) && !/\.test\./.test(f)
  && !f.startsWith('src/renderer/public/') && existsSync(path.join(ROOT, f)));
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const base = process.env.CHECKJS_BASE;
if (base) {
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  // The rollout PR introduces the snapshot. A missing base commit is an error.
  if (git('ls-tree', base, '--', 'checkjs-baseline.json')) {
    const previous = JSON.parse(git('show', `${base}:checkjs-baseline.json`));
    for (const [file, allowance] of Object.entries(baseline)) {
      if (!Object.hasOwn(previous, file) || (allowance === null && previous[file] !== null)
          || allowance > (previous[file] ?? 0)) {
        throw new Error(`${file}: allowance exceeds the PR base`);
      }
    }
  }
}

const counts = currentErrors();
const next = {};
const problems = [];
let shadowed = 0;
for (const file of files.sort()) {
  const allowance = baseline[file];
  const errors = counts[file] || 0;
  const declaration = existsSync(path.join(ROOT, file.replace(/\.jsx?$/, '.d.ts')));
  if (allowance === undefined) {
    problems.push(`${file}: write new renderer code in TypeScript`);
  } else if (allowance !== null && (!Number.isSafeInteger(allowance) || allowance < 0)) {
    problems.push(`${file}: invalid allowance`);
  } else if (declaration) {
    shadowed++;
    if (allowance !== null) problems.push(`${file}: new declaration-backed exception`);
    next[file] = null;
  } else {
    // Removing a declaration exposes the implementation to checking immediately.
    if (errors > (allowance ?? 0)) problems.push(`${file}: ${errors} type errors, baseline ${allowance ?? 0}`);
    next[file] = errors;
  }
}
for (const [file, errors] of Object.entries(counts)) {
  if (!/\.jsx?$/.test(file)) problems.push(`${file}: ${errors} TypeScript errors`);
}
if (problems.length) throw new Error(problems.join('\n'));
if (update) {
  writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n');
} else {
  for (const file of Object.keys(baseline)) {
    if (baseline[file] !== next[file]) throw new Error(`${file}: stale allowance. Run npm run typecheck:js -- --update-baseline`);
  }
}
console.log(`checkjs: ${files.length - shadowed} checked JS files, ${shadowed} declaration-backed exceptions`);
