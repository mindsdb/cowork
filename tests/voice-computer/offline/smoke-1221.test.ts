/*
 * Regression rows from the owner's smoke test of v2 on staging (2026-12-21, recorded/smoke-1221.jsonl,
 * text redacted): a plan of nothing reported as done, read.element missing, the same read for ten
 * rounds, a stop nobody said, and a bare "Done." after a result that said otherwise.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's plan loop is plain JS
import { runPlan } from '../../../src/renderer/cowork/lib/voice/planLoop.js';
import { mainKind, type MainKindNav } from '../../../src/main/voice-main-kinds';
import type { RuntimeAction } from '../../../src/main/voice-runtime';

// The rows differ by issue; each test reads the fields its issue has.
type Step = { actions: object[] };
type Row = {
  id: string; issue: number; side?: string; app: string; goal: string;
  plan: Step[] | 'repeat'; repeat: Step; results: object[][] | 'repeat'; repeat_result: object[];
  observation: object; action: object; stopped_by: string; operator: [object, object];
  expect: { out: object; line_not: string; answer: object; rounds_max: number; operator_not: string };
};
const ROWS: Row[] = readFileSync(join(__dirname, '../recorded/smoke-1221.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const row = (id: string) => ROWS.find((r) => r.id === id)!;

function replay(r: Row) {
  const plan = vi.fn(async () => (r.plan === 'repeat' ? r.repeat : r.plan[plan.mock.calls.length - 1] ?? { actions: [] }));
  let ran = 0;
  const nav = vi.fn(async (op: string) => {
    if (op === 'plan_given') return { given: { stage: { app: r.app, elements: [] } } };
    if (op === 'run_actions') { ran += 1; return { results: r.results === 'repeat' ? r.repeat_result : r.results[ran - 1] ?? [] }; }
    return { ok: true };
  });
  return { plan, run: () => runPlan({ goal: r.goal, app: r.app, nav, plan }) };
}

describe('owner smoke test, 2026-12-21: regression rows', () => {
  it('has every issue as a row, the server-side one marked for the server', () => {
    expect(ROWS.map((r) => r.issue).sort()).toEqual([1, 1, 2, 3, 4, 5, 6, 7]);
    expect(row('S7-notes-new-note').side).toBe('server');
  });

  it.each(['S1-zero-actions-done', 'S1-failed-then-nothing-done'])('%s: never "Done" for nothing done', async (id) => {
    const r = row(id);
    const out = await replay(r).run();
    expect(out).toMatchObject(r.expect.out);
  });

  it('S2: read.element reads what the element shows, a terminal its last lines', async () => {
    const r = row('S2-read-element');
    const observe = vi.fn(async () => ({ observation: r.observation }));
    const nav = { observe } as unknown as MainKindNav;
    expect(await mainKind(nav, r.action as RuntimeAction)).toEqual(r.expect.answer);
    expect(observe).toHaveBeenCalledWith('Terminal', false, true, true, true);
  });

  it('S3: the same read finding the same is a miss; twice goes to the ladder, not ten rounds', async () => {
    const r = row('S3-same-read-ten-rounds');
    const { plan, run } = replay(r);
    const out = await run();
    expect(plan.mock.calls.length).toBeLessThanOrEqual(r.expect.rounds_max);
    expect(out).toMatchObject(r.expect.out);
    expect(out.escalated.attempts.at(-1)).toMatchObject({ status: 'done', changed: 'nothing' });
    // draft.9: a done read's text goes back to the planner (attempt.text), the newest few only (draft.10).
    const sent = (plan.mock.calls.at(-1) as unknown as [{ given: { attempts: { text?: string }[] } }])[0].given.attempts;
    expect(sent.filter((a) => a.text).length).toBeLessThanOrEqual(3);
  });

});
