import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_ARGS, helperStale } from './dev-computer-helper.mjs';

test('builds the helper when it is missing or older than a source', () => {
  assert.equal(helperStale(null, [1]), true);
  assert.equal(helperStale(10, [5, 11]), true);
  assert.equal(helperStale(10, [5, 10]), false);
});

test('builds the release product the app looks for', () => {
  assert.deepEqual(BUILD_ARGS, ['build', '-c', 'release', '--product', 'CoworkComputerHelper']);
});
