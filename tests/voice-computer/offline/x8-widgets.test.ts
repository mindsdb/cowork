/*
 * X8 offline (ENG-5836 Phase 7): the floating-widget flow on the mock inbox, on the product's client
 * path (lib/widgets-spec.ts), scored against v1. The agent's writing is X8's live half.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCases } from '../lib/format';
import { playX8 } from '../lib/widgets-spec';

const CASES = parseCases(readFileSync(join(__dirname, '../datasets/x8-widgets.jsonl'), 'utf8'), 'x8-widgets.jsonl').filter((c) => c.suite === 'X8');

describe('X8 offline: widgets from the mock inbox', () => {
  for (const c of CASES) it(c.id, () => expect(playX8(c).why).toBe(''));
  it('scores v1 below v2 (v1 has no widget windows)', () => {
    const v1 = CASES.filter((c) => playX8(c, { v1: true }).pass).length;
    const v2 = CASES.filter((c) => playX8(c).pass).length;
    console.log(`[x8] v1 ${v1}/${CASES.length}, v2 ${v2}/${CASES.length}`);
    expect(v2).toBe(CASES.length);
    expect(v1).toBeLessThan(v2);
  });
});
