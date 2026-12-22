/* T1, T3 and T5 offline (ENG-5836 Phase 5): the product's teach recorders on played cases (lib/teach-spec.ts). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCases } from '../lib/format';
import { playTeach, scoreAnchors, scoreDemonstration, scoreHandoff } from '../lib/teach-spec';

const CASES = parseCases(readFileSync(join(__dirname, '../datasets/t-teach.jsonl'), 'utf8'));
const by = (suite: string) => CASES.filter((c) => c.suite === suite);

describe('teach offline', () => {
  for (const [suite, score] of [['T1', scoreAnchors], ['T3', scoreDemonstration], ['T5', scoreHandoff]] as const) {
    for (const c of by(suite)) {
      it(`${c.id}: ${c.title}`, () => {
        expect(score(c, playTeach(c))).toEqual([]);
      });
    }
  }
});
