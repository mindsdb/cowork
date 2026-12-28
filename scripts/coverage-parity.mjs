/* Compares two Istanbul coverage maps (coverage-final.json) point by point:
   every statement, branch arm and function that one covers and the other does
   not, per source file. Percentages hide a swap, where one place loses a hit
   while another gains one, so this compares the covered places themselves.

   node scripts/coverage-parity.mjs <expected coverage-final.json> <actual coverage-final.json>

   Exits 1 and lists the differences when the covered places differ. */
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';

const KINDS = ['statements', 'branches', 'functions'];

function where(loc) {
  return `${loc.start.line}:${loc.start.column}-${loc.end.line}:${loc.end.column}`;
}

/** The places a file's coverage holds, and which of them ran, by kind. */
export function coveredPlaces(fileCoverage) {
  const places = Object.fromEntries(KINDS.map((kind) => [kind, { all: new Set(), covered: new Set() }]));
  const add = (kind, key, hits) => {
    places[kind].all.add(key);
    if (hits > 0) places[kind].covered.add(key);
  };
  for (const [id, loc] of Object.entries(fileCoverage.statementMap)) {
    add('statements', where(loc), fileCoverage.s[id]);
  }
  for (const [id, fn] of Object.entries(fileCoverage.fnMap)) {
    add('functions', `${fn.name}@${where(fn.loc)}`, fileCoverage.f[id]);
  }
  for (const [id, branch] of Object.entries(fileCoverage.branchMap)) {
    const arms = branch.locations.map(where);
    const name = `${branch.type}@${where(branch.loc)}[${arms.join(' ')}]`;
    arms.forEach((arm, index) => add('branches', `${name} arm ${index} ${arm}`, fileCoverage.b[id][index]));
  }
  return places;
}

function minus(a, b) {
  return [...a].filter((key) => !b.has(key)).sort();
}

/** Every difference between two coverage maps, keyed by file then kind. */
export function compareCoverage(expected, actual, root = process.cwd()) {
  const byPath = (map) => new Map(Object.entries(map).map(([file, data]) => [relative(root, file), data]));
  const left = byPath(expected);
  const right = byPath(actual);
  const differences = [];
  for (const file of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    if (!left.has(file) || !right.has(file)) {
      differences.push({ file, kind: 'file', detail: left.has(file) ? 'missing from actual' : 'missing from expected' });
      continue;
    }
    const a = coveredPlaces(left.get(file));
    const b = coveredPlaces(right.get(file));
    for (const kind of KINDS) {
      const lost = minus(a[kind].covered, b[kind].covered);
      const gained = minus(b[kind].covered, a[kind].covered);
      const unmapped = [...minus(a[kind].all, b[kind].all), ...minus(b[kind].all, a[kind].all)];
      if (lost.length || gained.length || unmapped.length) {
        differences.push({ file, kind, lost, gained, unmapped });
      }
    }
  }
  return differences;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [expectedPath, actualPath] = process.argv.slice(2);
  if (!expectedPath || !actualPath) {
    console.error('usage: node scripts/coverage-parity.mjs <expected coverage-final.json> <actual coverage-final.json>');
    process.exit(2);
  }
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const differences = compareCoverage(read(expectedPath), read(actualPath));
  for (const { file, kind, detail, lost = [], gained = [], unmapped = [] } of differences) {
    if (detail) {
      console.log(`${file}: ${detail}`);
      continue;
    }
    console.log(`${file} ${kind}: ${lost.length} lost, ${gained.length} gained, ${unmapped.length} in one map only`);
    for (const key of lost) console.log(`  lost   ${key}`);
    for (const key of gained) console.log(`  gained ${key}`);
    for (const key of unmapped) console.log(`  only in one map ${key}`);
  }
  const files = new Set(differences.map((d) => d.file)).size;
  console.log(differences.length ? `Coverage differs in ${files} files.` : 'Coverage covers the same places in every file.');
  process.exitCode = differences.length ? 1 : 0;
}
