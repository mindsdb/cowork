import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const filename = process.argv[3] ?? 'eslint-suppressions.json';
const current = JSON.parse(readFileSync(filename, 'utf8'));
const base = process.argv[2];
let previous;

// The PR that introduces the baseline has no file to compare against.
// ls-tree also verifies that the base commit is available.
if (base && execFileSync('git', ['ls-tree', '--name-only', base, '--', filename], { encoding: 'utf8' }).trim()) {
  previous = JSON.parse(execFileSync('git', ['show', `${base}:${filename}`], { encoding: 'utf8' }));
}

// A JavaScript file converted to TypeScript keeps its allowance: the old path
// must be gone, so the two can't both use it.
function allowance(file) {
  if (previous?.[file] || !/\.tsx?$/.test(file)) return previous?.[file];
  const stem = file.replace(/\.tsx?$/, '');
  return [`${stem}.jsx`, `${stem}.js`].filter((source) => !existsSync(source)).map((source) => previous?.[source]).find(Boolean);
}

const totals = new Map();
let total = 0;
for (const [file, rules] of Object.entries(current)) {
  if (!existsSync(file)) {
    console.error(`${file} was deleted. Run npm run lint:prune.`);
    process.exitCode = 1;
  }
  const allowed = allowance(file);
  for (const [rule, { count }] of Object.entries(rules)) {
    const limit = allowed?.[rule]?.count ?? 0;
    if (previous && count > limit) {
      console.error(`${file}: ${rule} suppressions increased from ${limit} to ${count}.`);
      process.exitCode = 1;
    }
    totals.set(rule, (totals.get(rule) ?? 0) + count);
    total += count;
  }
}

if (!process.exitCode) {
  console.log(`## ${filename}: ${total} in ${Object.keys(current).length} files`);
  console.log('| Rule | Count |');
  console.log('|---|---|');
  for (const [rule, count] of [...totals].sort((a, b) => b[1] - a[1])) {
    console.log(`| ${rule} | ${count} |`);
  }
}
