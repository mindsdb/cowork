/* The sharded unit run's bookkeeping, read from Vitest's JUnit reports.

   node scripts/unit-shards.mjs durations <vitest-results.xml>...
     Rewrites tests/unit-durations.json, the seconds tests/shard-sequencer.mjs
     splits by: each test file's JUnit test time, summed over the projects
     that run it, and the median over the reports given. Only files that still
     exist are kept.

     (`npm run test:durations -- <reports>` runs it.)

   node scripts/unit-shards.mjs check <vitest list --filesOnly --json output> <shard JUnit>...
     Fails unless every test file Vitest lists ran in exactly one shard, once
     for each project that lists it, and prints the shards' test count.

   node scripts/unit-shards.mjs compare-junit <expected.xml> <actual.xml>
     Fails unless both reports hold the same test cases (file and full name),
     as many times each. Use it to hold a merged sharded report against a
     serial one from the same commit. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';

const DURATIONS_FILE = new URL('../tests/unit-durations.json', import.meta.url);

/* JUnit records only a file's test time. Importing the file, its environment
   and its setup cost about this much more per project that runs it: CI's
   worker time beyond test time, divided by the files it ran (staging and
   factory-m0 runs, December 2026). */
export const FILE_START_SECONDS = 1.2;

export function readRecordedDurations() {
  return JSON.parse(readFileSync(DURATIONS_FILE, 'utf8'));
}

/**
 * The shard (0-based) each test file goes to: longest first, each to the
 * shard with the least time so far. `files` is [{ path, runs }], where `runs`
 * counts the projects that run the file. A file weighs its recorded seconds
 * plus FILE_START_SECONDS per run; one with no record weighs the median
 * recorded file. The same files and records always give the same split.
 */
export function assignShards(files, recorded, count) {
  const known = Object.values(recorded).sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 0;
  const weighed = files.map(({ path, runs }) => ({ path, seconds: (recorded[path] ?? fallback) + FILE_START_SECONDS * runs }));
  weighed.sort((a, b) => b.seconds - a.seconds || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const load = new Array(count).fill(0);
  const shardOf = new Map();
  for (const { path, seconds } of weighed) {
    const shard = load.indexOf(Math.min(...load));
    load[shard] += seconds;
    shardOf.set(path, shard);
  }
  return shardOf;
}

function unescapeXml(text) {
  return text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, unescapeXml(value)]));
}

/** Each <testsuite> of a Vitest JUnit report: its file, test count and seconds. */
export function readSuites(xml) {
  return [...xml.matchAll(/<testsuite\s([^>]*)>/g)].map(([, tag]) => {
    const { name, tests, time } = attributes(tag);
    return { file: name, tests: Number(tests), seconds: Number(time) };
  });
}

/** Each <testcase> as "file > full name". */
export function readCases(xml) {
  return [...xml.matchAll(/<testcase\s([^>]*?)\/?>/g)].map(([, tag]) => {
    const { classname, name } = attributes(tag);
    return `${classname} > ${name}`;
  });
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** File → seconds: each report's time per file summed over its suites, then the median over reports. */
export function recordDurations(reports) {
  const perFile = new Map();
  for (const xml of reports) {
    const seconds = new Map();
    for (const suite of readSuites(xml)) seconds.set(suite.file, (seconds.get(suite.file) ?? 0) + suite.seconds);
    for (const [file, value] of seconds) perFile.set(file, [...(perFile.get(file) ?? []), value]);
  }
  return Object.fromEntries([...perFile].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, values]) => [file, Math.round(median(values) * 10) / 10]));
}

/**
 * The problems with a sharded run: a listed file that ran in no shard, ran in
 * two, ran more or fewer times than its projects, or ran without being listed.
 */
export function checkShards(listed, shards) {
  const expected = new Map();
  for (const { file } of listed) expected.set(file, (expected.get(file) ?? 0) + 1);
  const ran = new Map();
  shards.forEach((suites, shard) => {
    for (const { file } of suites) {
      const entry = ran.get(file) ?? { runs: 0, shards: new Set() };
      entry.runs += 1;
      entry.shards.add(shard + 1);
      ran.set(file, entry);
    }
  });
  const problems = [];
  for (const [file, runs] of expected) {
    const entry = ran.get(file);
    if (!entry) problems.push(`${file} ran in no shard.`);
    else if (entry.shards.size > 1) problems.push(`${file} ran in shards ${[...entry.shards].join(' and ')}.`);
    else if (entry.runs !== runs) problems.push(`${file} ran ${entry.runs} times, for ${runs} projects.`);
  }
  for (const file of ran.keys()) {
    if (!expected.has(file)) problems.push(`${file} ran but Vitest does not list it.`);
  }
  return problems;
}

/** Cases one report holds more often than the other. */
export function compareCases(expected, actual) {
  const counts = new Map();
  for (const id of expected) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of actual) counts.set(id, (counts.get(id) ?? 0) - 1);
  return [...counts].filter(([, difference]) => difference !== 0).map(([id, difference]) => ({ id, difference }));
}

function main([command, ...paths]) {
  const read = (path) => readFileSync(path, 'utf8');
  if (command === 'durations' && paths.length) {
    const durations = Object.fromEntries(Object.entries(recordDurations(paths.map(read))).filter(([file]) => existsSync(file)));
    writeFileSync(DURATIONS_FILE, `${JSON.stringify(durations, null, 2)}\n`);
    console.log(`Recorded ${Object.keys(durations).length} files from ${paths.length} reports.`);
    return 0;
  }
  if (command === 'check' && paths.length >= 2) {
    const [listPath, ...junitPaths] = paths;
    const listed = JSON.parse(read(listPath)).map(({ file }) => ({ file: relative(process.cwd(), file).split('\\').join('/') }));
    const shards = junitPaths.map((path) => readSuites(read(path)));
    const problems = checkShards(listed, shards);
    for (const problem of problems) console.error(problem);
    const tests = shards.flat().reduce((sum, suite) => sum + suite.tests, 0);
    console.log(`${listed.length} listed test files; ${shards.length} shards ran ${shards.flat().length} files and ${tests} tests.`);
    return problems.length ? 1 : 0;
  }
  if (command === 'compare-junit' && paths.length === 2) {
    const [expected, actual] = paths.map((path) => readCases(read(path)));
    const differences = compareCases(expected, actual);
    for (const { id, difference } of differences) {
      console.error(`${difference > 0 ? 'missing' : 'extra'} ${Math.abs(difference)}x: ${id}`);
    }
    console.log(`${expected.length} expected cases, ${actual.length} actual, ${differences.length} differ.`);
    return differences.length ? 1 : 0;
  }
  console.error('usage: node scripts/unit-shards.mjs durations <junit.xml>... | check <list.json> <junit.xml>... | compare-junit <expected.xml> <actual.xml>');
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv.slice(2));
}
