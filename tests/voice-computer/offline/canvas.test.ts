/*
 * V2 and V3 offline (ENG-5836 Phase 0): the canvas spec holds on its reference model, and v1 is
 * scored for the baseline. The T, B and X6–X8 live datasets parse and use only catalog kinds.
 * Set VOICE_EVAL_OUT_CANVAS=<file> to write the scores.
 */
import { readFileSync, writeFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { parseCases, scoreSuite, type Case, type SuiteScore } from '../lib/format';
import { referenceCanvas, runCanvasCase, v1Canvas } from '../lib/canvas-spec';

const DIR = path.join(__dirname, '..');
const load = (file: string): Case[] => parseCases(readFileSync(path.join(DIR, 'datasets', file), 'utf8'), file);
const scores: Record<string, SuiteScore> = {};
const record = (s: SuiteScore) => {
  scores[s.suite] = s;
  if (process.env.VOICE_EVAL_OUT_CANVAS) writeFileSync(process.env.VOICE_EVAL_OUT_CANVAS, `${JSON.stringify(scores, null, 2)}\n`);
};

describe('the T, B, V and X6–X8 datasets', () => {
  const files = ['t-teach.jsonl', 'b-background.jsonl', 'v-visual.jsonl', 'x6-teach.jsonl', 'x7-delegate.jsonl', 'x8-widgets.jsonl'];
  it('parse, with unique ids, levels and the right suites', () => {
    for (const file of files) expect(load(file).length, file).toBeGreaterThan(0);
    const suites = new Set(files.flatMap((f) => load(f).map((c) => c.suite)));
    for (const s of ['T1', 'T3', 'T5', 'B1', 'B3', 'V2', 'V3', 'X6', 'X7', 'X8']) expect(suites.has(s as Case['suite']), s).toBe(true);
  });
  it('use only catalog kinds, and keep no typed text or clipboard contents in what T3 expects', () => {
    const catalog = JSON.parse(readFileSync(path.join(__dirname, '../../../src/main/__fixtures__/computer-contract/action-catalog.schema.json'), 'utf8')) as { 'x-kinds': Record<string, unknown> };
    const kinds = new Set(Object.keys(catalog['x-kinds']));
    for (const file of files) {
      for (const c of load(file)) {
        const ops = ((c.given as { canvas?: { ops?: { op: string; action?: { kind: string } }[] } } | undefined)?.canvas?.ops ?? []).filter((o) => o.op === 'act').map((o) => o.action as { kind: string });
        for (const a of [...(c.actions ?? []), ...ops]) expect(kinds.has(a.kind), `${c.id}: ${a.kind}`).toBe(true);
      }
    }
    for (const c of load('t-teach.jsonl').filter((x) => x.suite === 'T3')) {
      const demo = (c.expect as { demonstration?: { typed_text_kept?: boolean; clipboard_text_kept?: boolean } }).demonstration;
      expect(demo?.typed_text_kept, c.id).toBe(false);
      if (demo && 'clipboard_text_kept' in demo) expect(demo.clipboard_text_kept, c.id).toBe(false);
    }
  });
});

describe('V2 and V3: the canvas spec', () => {
  const cases = load('v-visual.jsonl');
  it('the reference canvas passes every case', () => {
    const out = cases.map((c) => runCanvasCase(c, referenceCanvas));
    expect(out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`)).toEqual([]);
  });
  it('v1 (no widget windows, results as new tasks) is scored for the baseline', () => {
    for (const suite of ['V2', 'V3'] as const) {
      const out = cases.filter((c) => c.suite === suite).map((c) => runCanvasCase(c, v1Canvas));
      record(scoreSuite(suite, out, suite === 'V2' ? 0.95 : 0.9, { failed: out.filter((o) => !o.pass).map((o) => o.id) }));
      expect(scores[suite].total).toBeGreaterThan(0);
    }
  });
});
