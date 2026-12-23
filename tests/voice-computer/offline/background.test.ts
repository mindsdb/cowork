/* B1 and B3 offline (ENG-5836 Phase 6): the background lane on a played desk (lib/background-spec.ts). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCases } from '../lib/format';
import { playBackground, scoreBackground } from '../lib/background-spec';

const CASES = parseCases(readFileSync(join(__dirname, '../datasets/b-background.jsonl'), 'utf8')).filter((c) => c.suite === 'B1' || c.suite === 'B3');

describe('background lane offline', () => {
  for (const c of CASES) it(`${c.id}: ${c.title}`, () => { expect(scoreBackground(c, playBackground(c))).toEqual([]); });
  it('v1 (no background lane) leaves the person untouched in fewer cases', () => {
    const v1 = CASES.filter((c) => scoreBackground(c, playBackground(c, { v1: true })).length === 0).map((c) => c.id);
    console.info(`[background] v1 ${v1.length}/${CASES.length}: ${v1.join(', ')}`);
    expect(v1.length).toBeLessThan(CASES.length);
  });
});
