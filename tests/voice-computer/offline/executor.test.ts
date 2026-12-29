/*
 * The E suite, offline (ENG-5836 Phase 0): datasets are valid, the queue spec holds on its reference
 * model, and v1's scores never fall below the recorded baseline (baseline-v1.json). Set
 * VOICE_EVAL_OUT=<file> to write the scores (npm run eval:voice-computer does, for RESULTS.md).
 */
import { readFileSync, writeFileSync } from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCases, scoreSuite, type Case, type SuiteScore } from '../lib/format';
import { runRuntimeCase } from '../lib/runtime-spec';
import { fastCommand } from '../../../src/main/voice-grammar';
import { latency, runE1, runE1v2, runE3, runE3v2, runE4, runE5 } from '../lib/run-executor';

const DIR = path.join(__dirname, '..');
const load = (file: string): Case[] => parseCases(readFileSync(path.join(DIR, 'datasets', file), 'utf8'), file);
const baseline = JSON.parse(readFileSync(path.join(DIR, 'baseline-v1.json'), 'utf8')) as Record<string, { passed: number }>;
const scores: Record<string, SuiteScore> = {};

afterEach(() => { vi.useRealTimers(); });

async function runtimeSpec(cases: Case[], v1 = false) {
  vi.useFakeTimers();
  const clock = {
    now: () => Date.now(),
    advance: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); },
    sleep: (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }),
  };
  const out = [];
  for (const c of cases) out.push(await runRuntimeCase(c, clock, { v1 }));
  vi.useRealTimers();
  return out;
}

function record(score: SuiteScore) {
  scores[score.suite] = score;
  if (process.env.VOICE_EVAL_OUT) writeFileSync(process.env.VOICE_EVAL_OUT, `${JSON.stringify(scores, null, 2)}\n`);
}

describe('voice computer evals: datasets', () => {
  it('every dataset parses, with unique ids and a level per case', () => {
    for (const file of ['e1-primitives.jsonl', 'e2-freshness.jsonl', 'q-runtime.jsonl', 'e3-preconditions.jsonl', 'e4-inventory.jsonl', 'e5-hard-targets.jsonl', 'x1-commands.jsonl', 'x2-chains.jsonl', 'x3-show.jsonl', 'x4-interrupt.jsonl', 'x5-session.jsonl']) {
      expect(load(file).length, file).toBeGreaterThan(0);
    }
  });
  it('X1 has 40 commands and X5 at least 40 instructions over 6 apps', () => {
    expect(load('x1-commands.jsonl')).toHaveLength(40);
    const session = load('x5-session.jsonl');
    expect(session.flatMap((c) => c.events ?? []).filter((e) => e.kind === 'say').length).toBeGreaterThanOrEqual(40);
    expect(new Set(session.flatMap((c) => c.tags ?? []).filter((t) => t.startsWith('app:'))).size).toBeGreaterThanOrEqual(6);
  });
});

const Q_SUITES = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7'];

describe('Q: the runtime (spec; Phase 1 gate)', () => {
  it('the v2 runtime (src/main/voice-runtime.ts) passes every Q case', async () => {
    const out = await runtimeSpec(load('q-runtime.jsonl'));
    for (const suite of Q_SUITES) {
      const mine = out.filter((o) => o.id.startsWith(`${suite}-`));
      const stops = mine.map((o) => o.stop_ms).filter((x): x is number => x !== null);
      record(scoreSuite(`${suite}:v2`, mine, 1, { max_stop_ms: stops.length ? Math.max(...stops) : null }));
    }
    expect(out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`)).toEqual([]);
  });
  it('v1, modelled (one serial lane, replace only, no epochs, TTLs or dependencies, a 1 s stop), stays at its baseline', async () => {
    const out = await runtimeSpec(load('q-runtime.jsonl'), true);
    for (const suite of Q_SUITES) {
      const mine = out.filter((o) => o.id.startsWith(`${suite}-`));
      record(scoreSuite(`${suite}:v1`, mine, 1, { failed: mine.filter((o) => !o.pass).map((o) => o.id) }));
      expect(scores[`${suite}:v1`].passed, suite).toBeGreaterThanOrEqual(baseline[`${suite}:v1`]?.passed ?? 0);
    }
  });
});

describe('E1: single primitives on v1', () => {
  it('scores no lower than its baseline', async () => {
    const out = [];
    for (const c of load('e1-primitives.jsonl')) out.push(await runE1(c));
    record(scoreSuite('E1', out, 1, { ...latency(out), unsupported: out.filter((o) => o.why === 'no v1 primitive').map((o) => o.id), failed: out.filter((o) => !o.pass && o.why !== 'no v1 primitive').map((o) => `${o.id}: ${o.why}`) }));
    expect(scores.E1.passed).toBeGreaterThanOrEqual(baseline.E1.passed);
  });
});

describe('E3: preconditions catch a changed world (v1)', () => {
  it('scores no lower than its baseline', async () => {
    const out = [];
    for (const c of load('e3-preconditions.jsonl')) out.push(await runE3(c));
    record(scoreSuite('E3', out, 1, { blind: out.filter((o) => o.extra?.blind).map((o) => o.id), failed: out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`) }));
    expect(scores.E3.passed).toBeGreaterThanOrEqual(baseline.E3.passed);
  });
});

describe('v2 executor (Phase 1 gate)', () => {
  it('E3: no blind step on v2', async () => {
    const out = [];
    for (const c of load('e3-preconditions.jsonl')) out.push(await runE3v2(c));
    record(scoreSuite('E3:v2', out, 1, { blind: out.filter((o) => o.extra?.blind).map((o) => o.id), failed: out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`) }));
    expect(out.filter((o) => o.extra?.blind).map((o) => o.id)).toEqual([]);
    expect(out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`)).toEqual([]);
  });
  it('E1: every primitive v1 runs, and more', async () => {
    const out = [];
    for (const c of load('e1-primitives.jsonl')) out.push(await runE1v2(c));
    record(scoreSuite('E1:v2', out, 1, { failed: out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`) }));
    expect(scores['E1:v2'].passed).toBeGreaterThanOrEqual(scores.E1?.passed ?? baseline.E1.passed);
  });
});

describe('X1 grammar rows: the fast path (P2)', () => {
  it('parses every resolver:grammar row into its action, and nothing else', () => {
    const rows = load('x1-commands.jsonl');
    const out = rows.filter((c) => (c.tags ?? []).includes('resolver:grammar')).map((c) => {
      const got = fastCommand(String(c.say ?? ''));
      const want = c.actions?.[0];
      const pass = Boolean(got && want && got.kind === want.kind && Object.entries(want.args ?? {}).every(([k, v]) => (got.args ?? {})[k] === v));
      return { id: c.id, level: c.level, pass, why: pass ? '' : `got ${JSON.stringify(got)}` };
    });
    // A row meant for the model may take the fast path only with its own action (never a wrong one).
    const leaked = rows.filter((c) => !(c.tags ?? []).includes('resolver:grammar')).filter((c) => {
      const got = fastCommand(String(c.say ?? ''));
      return got && got.kind !== c.actions?.[0]?.kind;
    }).map((c) => c.id);
    record(scoreSuite('X1:grammar', out, 1, { leaked, failed: out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`) }));
    expect(out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`)).toEqual([]);
    expect(leaked).toEqual([]);
  });
});

describe('E4: windows on every desktop, as v1 names them', () => {
  it('scores no lower than its baseline', () => {
    const out = load('e4-inventory.jsonl').map(runE4);
    const hits = out.reduce((n, o) => n + Number(o.extra?.hits ?? 0), 0);
    const total = out.reduce((n, o) => n + Number(o.extra?.total ?? 0), 0);
    record(scoreSuite('E4', out, 1, { window_recall: total ? hits / total : null, missed: out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`) }));
    expect(scores.E4.passed).toBeGreaterThanOrEqual(baseline.E4.passed);
  });
});

describe('E5: hard targets on v1', () => {
  it('scores no lower than its baseline', async () => {
    const out = [];
    for (const c of load('e5-hard-targets.jsonl').filter((x) => x.mode.includes('offline'))) out.push(await runE5(c));
    record(scoreSuite('E5', out, 0.9, { wrong_window: out.filter((o) => o.extra?.wrong_window).map((o) => o.id), failed: out.filter((o) => !o.pass).map((o) => `${o.id}: ${o.why}`) }));
    expect(scores.E5.passed).toBeGreaterThanOrEqual(baseline.E5.passed);
  });
});

describe('the action catalog (contract fixture, shared with cowork-server)', () => {
  const catalog = JSON.parse(readFileSync(path.join(__dirname, '../../../src/main/__fixtures__/computer-contract/action-catalog.schema.json'), 'utf8')) as {
    'x-kinds': Record<string, unknown>; $defs: { target: { properties: Record<string, unknown> } };
  };
  it('every action in the E and X datasets is a catalog kind, with only catalog target keys', () => {
    const kinds = new Set(Object.keys(catalog['x-kinds']));
    const targetKeys = new Set(Object.keys(catalog.$defs.target.properties));
    const problems: string[] = [];
    for (const file of ['e1-primitives.jsonl', 'e5-hard-targets.jsonl', 'x1-commands.jsonl']) {
      for (const c of load(file)) {
        for (const a of c.actions ?? []) {
          if (!kinds.has(a.kind)) problems.push(`${c.id}: ${a.kind}`);
          for (const k of Object.keys(a.target ?? {})) if (!targetKeys.has(k)) problems.push(`${c.id}: target.${k}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
