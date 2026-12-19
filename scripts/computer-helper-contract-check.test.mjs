import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HELPER_EXTRAS, fixture, kind, shapeDiff } from './computer-helper-contract-check.mjs';

test('kind treats every number as one kind and null as matching nothing else', () => {
  assert.equal(kind(1), 'number');
  assert.equal(kind(1.5), 'number');
  assert.equal(kind(null), 'null');
  assert.equal(kind([]), 'array');
  assert.equal(kind(false), 'bool');
  assert.equal(kind({}), 'object');
});

test('a fixture matches itself, and the helper may add capture and geometry', () => {
  const observe = fixture('observe.json');
  assert.deepEqual(shapeDiff(observe, observe), []);
  const helper = structuredClone(observe);
  helper.frame.capture = 3;
  helper.frame.geometry = { x: 0, y: 0, width_pt: 1, height_pt: 1, scale: 1 };
  assert.deepEqual(shapeDiff(observe, helper, '$', HELPER_EXTRAS), []);
  assert.deepEqual(shapeDiff(observe, helper), ['$.frame.capture is not in the contract', '$.frame.geometry is not in the contract']);
});

test('missing keys, wrong kinds and bad array items are reported', () => {
  const observe = fixture('observe-elements-only.json');
  const helper = structuredClone(observe);
  delete helper.pointer;
  helper.frame.width = '1512';
  helper.elements.items[1].enabled = 'yes';
  assert.deepEqual(shapeDiff(observe, helper).sort(), [
    '$.elements.items[1].enabled: contract has bool, helper sent string',
    '$.frame.width: contract has number, helper sent string',
    '$.pointer is missing',
  ]);
});

test('null on either side matches anything nullable', () => {
  assert.deepEqual(shapeDiff({ a: null }, { a: 5 }), []);
  assert.deepEqual(shapeDiff({ a: { b: 1 } }, { a: null }), []);
});
