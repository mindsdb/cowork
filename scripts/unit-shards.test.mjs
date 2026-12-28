import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILE_START_SECONDS, assignShards, checkShards, compareCases, readCases, readSuites, recordDurations } from './unit-shards.mjs';

const report = (suites) => `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="0" failures="0" errors="0" time="0">
${suites.map(({ file, seconds, cases = [] }) => `    <testsuite name="${file}" timestamp="2026-12-09T18:58:08.569Z" hostname="runner" tests="${cases.length}" failures="0" errors="0" skipped="0" time="${seconds}">
${cases.map((name) => `        <testcase classname="${file}" name="${name}" time="0.1">
        </testcase>`).join('\n')}
    </testsuite>`).join('\n')}
</testsuites>
`;

test('assignShards puts each file in one shard, longest first onto the lightest shard', () => {
  const files = ['a', 'b', 'c', 'd', 'e'].map((path) => ({ path, runs: 1 }));
  const shardOf = assignShards(files, { a: 50, b: 40, c: 30, d: 20, e: 10 }, 2);
  assert.deepEqual([...shardOf].sort(), [['a', 0], ['b', 1], ['c', 1], ['d', 0], ['e', 0]]);
});

test('assignShards weighs a file with no record as the median recorded file, plus its runs', () => {
  const recorded = { a: 1, b: 9, c: 100 };
  const files = [{ path: 'a', runs: 1 }, { path: 'b', runs: 1 }, { path: 'c', runs: 1 }, { path: 'new', runs: 2 }];
  const shardOf = assignShards(files, recorded, 2);
  // c fills shard 0; new (9 + 2 starts) and b (9 + 1 start) then share shard 1.
  assert.equal(shardOf.get('c'), 0);
  assert.equal(shardOf.get('new'), 1);
  assert.equal(shardOf.get('b'), 1);
  assert.ok(FILE_START_SECONDS > 0);
});

test('assignShards gives the same split whatever order the files come in', () => {
  const files = Array.from({ length: 40 }, (_, i) => ({ path: `f${i}`, runs: 1 + (i % 2) }));
  const recorded = Object.fromEntries(files.map(({ path }, i) => [path, (i * 7) % 13]));
  const forward = assignShards(files, recorded, 5);
  const backward = assignShards([...files].reverse(), recorded, 5);
  assert.deepEqual([...backward].sort(), [...forward].sort());
});

test('recordDurations sums a file over its projects and takes the median over reports', () => {
  const runs = [
    report([{ file: 'src/a.test.ts', seconds: 2 }, { file: 'src/a.test.ts', seconds: 1 }, { file: 'src/b.test.ts', seconds: 4 }]),
    report([{ file: 'src/a.test.ts', seconds: 5 }, { file: 'src/b.test.ts', seconds: 6 }]),
    report([{ file: 'src/a.test.ts', seconds: 4 }]),
  ];
  assert.deepEqual(recordDurations(runs), { 'src/a.test.ts': 4, 'src/b.test.ts': 5 });
});

test('readSuites and readCases read escaped names', () => {
  const xml = report([{ file: 'src/a.test.ts', seconds: 1.5, cases: ['group &gt; keeps &quot;this&quot; &amp; that'] }]);
  assert.deepEqual(readSuites(xml), [{ file: 'src/a.test.ts', tests: 1, seconds: 1.5 }]);
  assert.deepEqual(readCases(xml), ['src/a.test.ts > group > keeps "this" & that']);
});

test('checkShards accepts each listed file once per project, in one shard', () => {
  const listed = [{ file: 'a' }, { file: 'b' }, { file: 'b' }];
  const shards = [[{ file: 'a' }], [{ file: 'b' }, { file: 'b' }]];
  assert.deepEqual(checkShards(listed, shards), []);
});

test('checkShards reports a file missing from every shard, in two shards, or unlisted', () => {
  const listed = [{ file: 'a' }, { file: 'b' }, { file: 'c' }, { file: 'c' }];
  const shards = [[{ file: 'b' }, { file: 'c' }, { file: 'x' }], [{ file: 'b' }]];
  assert.deepEqual(checkShards(listed, shards), [
    'a ran in no shard.',
    'b ran in shards 1 and 2.',
    'c ran 1 times, for 2 projects.',
    'x ran but Vitest does not list it.',
  ]);
});

test('compareCases reports cases one side holds more often', () => {
  assert.deepEqual(compareCases(['a', 'b', 'b'], ['b', 'a', 'b']), []);
  assert.deepEqual(compareCases(['a', 'b', 'b'], ['a', 'b', 'c']), [{ id: 'b', difference: 1 }, { id: 'c', difference: -1 }]);
});
