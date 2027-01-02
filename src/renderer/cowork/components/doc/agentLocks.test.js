import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  LOCK_MAX_MS, lockBlocks, lockedBlocks, opsBlockIds, ownLocked, releaseMissing, releaseWritten, setLockedElsewhere, touchesLocked,
  useLockedBlocks,
} from './agentLocks';

const docOf = (...ids) => ({ tabs: [{ id: 't_1', blocks: ids.map((id) => ({ id, type: 'paragraph' })) }] });
let n = 0;
/** A doc id of its own per test: the store outlives each one. */
const newDoc = () => `doc_${(n += 1)}`;

describe('agentLocks', () => {
  it('locks blocks until released; a second release changes nothing', () => {
    const doc = newDoc();
    const release = lockBlocks(doc, ['b_1', 'b_2']);
    expect(lockedBlocks(doc)).toEqual(new Set(['b_1', 'b_2']));
    const other = lockBlocks(doc, ['b_2']);
    release();
    expect(lockedBlocks(doc)).toEqual(new Set(['b_2']));
    release();
    expect(lockedBlocks(doc)).toEqual(new Set(['b_2']));
    other();
    expect(lockedBlocks(doc).size).toBe(0);
  });

  it('never holds a lock past LOCK_MAX_MS, whatever its request does', () => {
    vi.useFakeTimers();
    try {
      const doc = newDoc();
      lockBlocks(doc, ['b_1']);
      vi.advanceTimersByTime(LOCK_MAX_MS - 1);
      expect(lockedBlocks(doc).size).toBe(1);
      vi.advanceTimersByTime(1);
      expect(lockedBlocks(doc).size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds what others\' agents have in hand too, until they say otherwise', () => {
    const doc = newDoc();
    const release = lockBlocks(doc, ['b_1']);
    setLockedElsewhere(doc, ['b_1', 'b_2']);
    expect(lockedBlocks(doc)).toEqual(new Set(['b_1', 'b_2']));
    expect(ownLocked(doc)).toEqual(['b_1']);
    const same = lockedBlocks(doc);
    setLockedElsewhere(doc, ['b_1', 'b_2']);
    expect(lockedBlocks(doc)).toBe(same);
    release();
    releaseWritten(doc, { b_2: Date.now() + 1 });
    expect(lockedBlocks(doc)).toEqual(new Set(['b_1', 'b_2']));
    setLockedElsewhere(doc, []);
    expect(lockedBlocks(doc).size).toBe(0);
  });

  it('locks nothing for no blocks', () => {
    const doc = newDoc();
    lockBlocks(doc, [])();
    expect(lockedBlocks(doc).size).toBe(0);
  });

  it('keeps one snapshot between changes, for useSyncExternalStore', () => {
    const doc = newDoc();
    lockBlocks(doc, ['b_1']);
    expect(lockedBlocks(doc)).toBe(lockedBlocks(doc));
  });

  it('releases a block the agent wrote after the lock, not before', () => {
    const doc = newDoc();
    const before = Date.now() - 1000;
    lockBlocks(doc, ['b_1', 'b_2']);
    releaseWritten(doc, { b_1: before, b_2: Date.now() });
    expect(lockedBlocks(doc)).toEqual(new Set(['b_1']));
  });

  it('releases blocks gone from the doc', () => {
    const doc = newDoc();
    lockBlocks(doc, ['b_1', 'b_2']);
    releaseMissing(doc, docOf('b_1', 'b_3'));
    expect(lockedBlocks(doc)).toEqual(new Set(['b_1']));
    releaseMissing(doc, null);
    expect(lockedBlocks(doc)).toEqual(new Set(['b_1']));
  });

  it('names the blocks an edit changes', () => {
    expect(opsBlockIds([
      { op: 'update', id: 'a', set: {} },
      { op: 'delete', target: ['b', 'c'] },
      { op: 'replace', target: 'd' },
      { op: 'move', ids: ['e'], position: { after: 'x' } },
      { op: 'update_cell', table: 'f', row: 'r', col: 'c', value: '' },
      { op: 'insert', position: { after: 'g' }, blocks: [] },
      { op: 'rename_doc', title: 'T' },
    ])).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(touchesLocked([{ op: 'update', id: 'a', set: {} }], new Set(['a']))).toBe(true);
    expect(touchesLocked([{ op: 'insert', position: { after: 'a' }, blocks: [] }], new Set(['a']))).toBe(false);
  });

  it('re-renders a hook reader as locks change', () => {
    const doc = newDoc();
    const { result } = renderHook(() => useLockedBlocks(doc));
    expect(result.current.size).toBe(0);
    let release;
    act(() => { release = lockBlocks(doc, ['b_1']); });
    expect(result.current).toEqual(new Set(['b_1']));
    act(() => release());
    expect(result.current.size).toBe(0);
  });
});

it('a lock covers typing, splitting and joining in a doc edited together', () => {
  const ops = [
    { op: 'text', id: 'a', field: 'text', edit: ['x'] }, { op: 'split', id: 'b', at: 0, block: { id: 'n' } }, { op: 'merge', from: 'd', to: 'c' },
  ];
  expect(opsBlockIds(ops)).toEqual(['a', 'b', 'd', 'c']);
  expect(touchesLocked([ops[2]], new Set(['c']))).toBe(true);
});
