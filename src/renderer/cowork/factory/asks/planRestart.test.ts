import { describe, expect, it } from 'vitest';
import { openingPlanRows, planRestart } from './planRestart';
import type { PlanPicks } from './types';

const RUNNING: PlanPicks = { running_effort: 'high', running_ultracode: false, suggested_effort: null, suggested_ultracode: null };

describe("Approve plan's restart", () => {
  it('sends none while both rows hold what the agent runs at', () => {
    expect(planRestart(RUNNING, { effort: 'high', ultracode: false })).toBeUndefined();
    expect(planRestart({ ...RUNNING, running_ultracode: true }, { effort: 'high', ultracode: true })).toBeUndefined();
  });

  it.each([
    ['the effort row', { effort: 'max', ultracode: false }],
    ['the Ultracode row', { effort: 'high', ultracode: true }],
    ['both rows', { effort: 'low', ultracode: true }],
  ] as const)('sends both rows when %s differs', (_row, rows) => {
    expect(planRestart(RUNNING, rows)).toEqual(rows);
  });

  it('reads any picked effort as a change for an agent that runs at no named level', () => {
    const unnamed = { ...RUNNING, running_effort: null };
    expect(planRestart(unnamed, { effort: 'high', ultracode: false })).toEqual({ effort: 'high', ultracode: false });
    expect(planRestart(unnamed, { effort: null, ultracode: true })).toBeUndefined();
  });

  it("opens the rows on the plan's suggestion, else on what the agent runs at", () => {
    expect(openingPlanRows(RUNNING)).toEqual({ effort: 'high', ultracode: false });
    const suggested = { ...RUNNING, suggested_effort: 'xhigh', suggested_ultracode: true } as const;
    expect(openingPlanRows(suggested)).toEqual({ effort: 'xhigh', ultracode: true });
    expect(planRestart(suggested, openingPlanRows(suggested))).toEqual({ effort: 'xhigh', ultracode: true });
    expect(openingPlanRows({ ...RUNNING, suggested_effort: 'low' })).toEqual({ effort: 'low', ultracode: false });
  });
});
