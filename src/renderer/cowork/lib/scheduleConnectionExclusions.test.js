import { describe, expect, it } from 'vitest';
import { matchesScheduleExclusion, scheduleConnectionExclusions, toggleScheduleExclusion } from './scheduleConnectionExclusions';

describe('scheduled datasource exclusions', () => {
  it('keeps a renamed datasource excluded and still lets the user allow it', () => {
    const original = { engine: 'postgres', name: 'Primary', datasourceId: 12 };
    const renamed = { ...original, name: 'Renamed' };
    const other = { ...renamed, datasourceId: 13 };
    const excluded = toggleScheduleExclusion([], original, false);
    expect(excluded).toEqual([{ engine: 'postgres', name: 'Primary', datasource_id: 12 }]);
    const saved = scheduleConnectionExclusions(excluded);
    expect(matchesScheduleExclusion(saved[0], renamed)).toBe(true);
    expect(matchesScheduleExclusion(saved[0], other)).toBe(false);
    expect(toggleScheduleExclusion(saved, renamed, true)).toEqual([]);
  });

  it('keeps a datasource added again under its name excluded, and lets the user give it back', () => {
    const saved = [{ engine: 'postgres', name: 'Primary', datasource_id: 12 }];
    const added = { engine: 'postgres', name: 'Primary', datasourceId: 13 };
    const other = { engine: 'postgres', name: 'Other', datasourceId: 14 };
    const listed = [added, other];
    expect(matchesScheduleExclusion(saved[0], added, listed)).toBe(true);
    expect(matchesScheduleExclusion(saved[0], other, listed)).toBe(false);
    expect(toggleScheduleExclusion(saved, added, true, listed)).toEqual([]);
  });

  it('does not match by name while the excluded datasource is still listed', () => {
    const saved = [{ engine: 'postgres', name: 'Primary', datasource_id: 12 }];
    const renamed = { engine: 'postgres', name: 'Renamed', datasourceId: 12 };
    const newcomer = { engine: 'postgres', name: 'Primary', datasourceId: 13 };
    expect(matchesScheduleExclusion(saved[0], newcomer, [renamed, newcomer])).toBe(false);
  });
});

describe('a database shared with you in a task', () => {
  const own = { engine: 'postgres', name: 'Sales', datasourceId: 80 };
  const shared = { engine: 'postgres', name: 'Sales', datasourceId: 69, sharedWithYou: true };

  it('is left out by its id, marked shared, and leaves your own in', () => {
    const exclusions = toggleScheduleExclusion([], shared, false, [own, shared]);

    expect(exclusions).toEqual([{ engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true }]);
    expect(matchesScheduleExclusion(exclusions[0], own, [own, shared])).toBe(false);
  });

  it('keeps leaving out nothing of yours once its owner stops sharing it', () => {
    const entry = { engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true };

    expect(matchesScheduleExclusion(entry, own, [own])).toBe(false);
  });

  it('is never left out by a name-only entry from before', () => {
    const entry = { engine: 'postgres', name: 'Sales' };

    expect(matchesScheduleExclusion(entry, shared, [own, shared])).toBe(false);
    expect(matchesScheduleExclusion(entry, own, [own, shared])).toBe(true);
  });

  it('does not count as yours when your own deleted one falls back to its name', () => {
    // Your own Sales (80) was deleted and you added another under the name;
    // the shared Sales holds no id of yours.
    const entry = { engine: 'postgres', name: 'Sales', datasource_id: 80 };
    const readded = { engine: 'postgres', name: 'Sales', datasourceId: 81 };

    expect(matchesScheduleExclusion(entry, readded, [readded, shared])).toBe(true);
    expect(matchesScheduleExclusion(entry, shared, [readded, shared])).toBe(false);
  });

  it('keeps its mark when the task is loaded', () => {
    expect(scheduleConnectionExclusions([{ engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true }]))
      .toEqual([{ engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true }]);
  });

  it('keeps leaving out the connection by its id once you manage it yourself', () => {
    const entry = { engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true };
    const nowYours = { engine: 'postgres', name: 'Sales', datasourceId: 69 };

    expect(matchesScheduleExclusion(entry, nowYours, [nowYours])).toBe(true);
  });

  it('does not fall back to the name while the id is still listed, even shared with you', () => {
    // Your own Sales (69) is now another member's, shared with you: it was not
    // deleted, so your own new Sales (81) stays in, as the server decides.
    const entry = { engine: 'postgres', name: 'Sales', datasource_id: 69 };
    const sharedNow = { engine: 'postgres', name: 'Sales', datasourceId: 69, sharedWithYou: true };
    const yours = { engine: 'postgres', name: 'Sales', datasourceId: 81 };

    expect(matchesScheduleExclusion(entry, yours, [yours, sharedNow])).toBe(false);
    expect(matchesScheduleExclusion(entry, sharedNow, [yours, sharedNow])).toBe(true);
  });
});
