import { describe, expect, it } from 'vitest';
import { openingPlanRows, planRestart, planSuggestion } from './planRestart';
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

  it('opens the rows on what the agent runs at, whatever the plan suggests, so an untouched Approve sends none', () => {
    expect(openingPlanRows(RUNNING)).toEqual({ effort: 'high', ultracode: false });
    const suggested = { ...RUNNING, suggested_effort: 'xhigh', suggested_ultracode: true } as const;
    expect(openingPlanRows(suggested)).toEqual({ effort: 'high', ultracode: false });
    expect(planRestart(suggested, openingPlanRows(suggested))).toBeUndefined();
    expect(openingPlanRows({ ...RUNNING, running_effort: null, running_ultracode: true })).toEqual({ effort: null, ultracode: true });
  });
});

describe("the plan's suggestion the card offers", () => {
  const opening = openingPlanRows(RUNNING);

  it('offers both values where the plan names both and they differ from what the agent runs at', () => {
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'xhigh', suggested_ultracode: true }, opening)).toEqual({ effort: 'xhigh', ultracode: true });
  });

  it('keeps what the agent runs at for a row the plan names no value for', () => {
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'low' }, opening)).toEqual({ effort: 'low', ultracode: false });
    expect(planSuggestion({ ...RUNNING, suggested_ultracode: true }, opening)).toEqual({ effort: 'high', ultracode: true });
  });

  it('offers none where the plan suggests nothing, as with "Suggest each agent\'s picks" off', () => {
    expect(planSuggestion(RUNNING, opening)).toBeNull();
  });

  it('offers none where the suggestion equals what the agent runs at', () => {
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'high', suggested_ultracode: false }, opening)).toBeNull();
  });

  it('offers none once the rows hold it, and again once a row moves off it', () => {
    const picks = { ...RUNNING, suggested_effort: 'low', suggested_ultracode: true } as const;
    expect(planSuggestion(picks, { effort: 'low', ultracode: true })).toBeNull();
    expect(planSuggestion(picks, { effort: 'max', ultracode: true })).toEqual({ effort: 'low', ultracode: true });
  });

  it('offers none where the suggestion names no effort level, since Ultracode goes with one', () => {
    const unnamed = { ...RUNNING, running_effort: null, suggested_ultracode: true };
    expect(planSuggestion(unnamed, openingPlanRows(unnamed))).toBeNull();
  });
});
