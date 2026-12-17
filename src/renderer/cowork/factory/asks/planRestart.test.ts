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

  it('names both values where the plan names both and they differ from what the agent runs at, and moves both rows', () => {
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'xhigh', suggested_ultracode: true }, opening))
      .toEqual({ effort: 'xhigh', ultracode: true, rows: { effort: 'xhigh', ultracode: true } });
  });

  /* A row the plan names no value for is the user's: the hint says nothing
     of it, and Use the suggestion leaves it where it is. */
  it('names only the effort where the plan names only the effort, and moves only that row', () => {
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'low' }, opening))
      .toEqual({ effort: 'low', ultracode: null, rows: { effort: 'low', ultracode: false } });
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'low' }, { effort: 'max', ultracode: true }))
      .toEqual({ effort: 'low', ultracode: null, rows: { effort: 'low', ultracode: true } });
  });

  it('names only Ultracode where the plan names only Ultracode, and moves only that row', () => {
    expect(planSuggestion({ ...RUNNING, suggested_ultracode: true }, opening))
      .toEqual({ effort: null, ultracode: true, rows: { effort: 'high', ultracode: true } });
    expect(planSuggestion({ ...RUNNING, suggested_ultracode: true }, { effort: 'max', ultracode: false }))
      .toEqual({ effort: null, ultracode: true, rows: { effort: 'max', ultracode: true } });
  });

  it('offers none where the plan suggests nothing, as with "Suggest each agent\'s picks" off', () => {
    expect(planSuggestion(RUNNING, opening)).toBeNull();
  });

  it('offers none where the suggestion equals what the agent runs at', () => {
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'high', suggested_ultracode: false }, opening)).toBeNull();
    expect(planSuggestion({ ...RUNNING, suggested_effort: 'high' }, opening)).toBeNull();
    expect(planSuggestion({ ...RUNNING, suggested_ultracode: false }, opening)).toBeNull();
  });

  it('offers none once the rows hold it, and again once a row moves off it', () => {
    const picks = { ...RUNNING, suggested_effort: 'low', suggested_ultracode: true } as const;
    expect(planSuggestion(picks, { effort: 'low', ultracode: true })).toBeNull();
    expect(planSuggestion(picks, { effort: 'max', ultracode: true })).toEqual({ effort: 'low', ultracode: true, rows: { effort: 'low', ultracode: true } });
    /* A row the plan names nothing for doesn't bring the hint back. */
    const effortOnly = { ...RUNNING, suggested_effort: 'low' } as const;
    expect(planSuggestion(effortOnly, { effort: 'low', ultracode: false })).toBeNull();
    expect(planSuggestion(effortOnly, { effort: 'low', ultracode: true })).toBeNull();
  });

  it('offers none where the suggestion names no effort level while the agent runs at none, since Ultracode goes with one', () => {
    const unnamed = { ...RUNNING, running_effort: null, suggested_ultracode: true };
    expect(planSuggestion(unnamed, openingPlanRows(unnamed))).toBeNull();
  });
});
