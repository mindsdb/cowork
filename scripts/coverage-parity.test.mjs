import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareCoverage } from './coverage-parity.mjs';

const loc = (line, start, end) => ({ start: { line, column: start }, end: { line, column: end } });

function fileCoverage({ s = [1, 0], f = [1], b = [[1, 0]] } = {}) {
  return {
    path: '/repo/src/a.ts',
    statementMap: { 0: loc(1, 0, 10), 1: loc(2, 0, null) },
    fnMap: { 0: { name: 'run', decl: loc(1, 9, 12), loc: loc(1, 0, 20) } },
    branchMap: { 0: { type: 'if', loc: loc(3, 0, 30), locations: [loc(3, 0, 30), loc(3, 0, 30)] } },
    s: Object.fromEntries(s.entries()),
    f: Object.fromEntries(f.entries()),
    b: Object.fromEntries(b.entries()),
  };
}

const map = (data) => ({ '/repo/src/a.ts': fileCoverage(data) });

test('equal coverage has no differences', () => {
  assert.deepEqual(compareCoverage(map(), map({ s: [3, 0] }), '/repo'), []);
});

test('a hit lost in one place and gained in another counts as two differences', () => {
  const [difference] = compareCoverage(map({ s: [1, 0] }), map({ s: [0, 1] }), '/repo');
  assert.equal(difference.file, 'src/a.ts');
  assert.equal(difference.kind, 'statements');
  assert.deepEqual(difference.lost, ['1:0-1:10']);
  assert.deepEqual(difference.gained, ['2:0-2:null']);
});

test('lost branch arms and functions are named', () => {
  const differences = compareCoverage(map(), map({ f: [0], b: [[0, 0]] }), '/repo');
  assert.deepEqual(differences.map(({ kind, lost }) => [kind, lost.length]), [['branches', 1], ['functions', 1]]);
});

test('a file in only one map is a difference', () => {
  assert.deepEqual(compareCoverage(map(), {}, '/repo'), [{ file: 'src/a.ts', kind: 'file', detail: 'missing from actual' }]);
});
