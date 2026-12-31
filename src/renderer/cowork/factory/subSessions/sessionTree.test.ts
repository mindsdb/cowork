import { describe, expect, it } from 'vitest';
import { workItemUuid } from '../inbox/inboxFixtures';
import { agent } from '../inbox/inboxFixtures';
import { MAX_INDENT, nestPlaces, sessionsByParent, sessionsUnder } from './sessionTree';
import { sessionOf } from './sessionFixtures';

const ID = workItemUuid(1);

describe('sessionsUnder', () => {
  it('lists each session before the ones started from it, in start order', () => {
    const build = agent('build', ID);
    const rows = [sessionOf('build', ID, [10]), sessionOf('s2', ID, [2, 3]), sessionOf('build', ID, [2]), sessionOf('other', ID, [4])];
    expect(sessionsUnder(build, sessionsByParent([build, ...rows])).map(({ agent: row, parent, depth }) => [row.session_id, parent.session_id, depth]))
      .toEqual([['s2', 'build', 1], ['s3', 's2', 2], ['s10', 'build', 1]]);
  });
});

describe('nestPlaces', () => {
  it('draws each line down to the last row under the same parent, and no further', () => {
    expect(nestPlaces([1, 2, 1, 2])).toEqual([
      { level: 1, first: true, continues: true, passes: [] },
      { level: 2, first: true, continues: false, passes: [1] },
      { level: 1, first: false, continues: false, passes: [] },
      { level: 2, first: true, continues: false, passes: [] },
    ]);
  });

  it('keeps two rows of one depth apart when they nest under different parents', () => {
    const [, , second] = nestPlaces([2, 1, 2].map(depth => depth));
    expect(second.first).toBe(true);
    expect(nestPlaces([1, 2, 1, 2])[1].continues).toBe(false);
  });

  it('stops the indent at the fifth level', () => {
    const places = nestPlaces(Array.from({ length: 10 }, (_, at) => at + 1));
    expect(places.map(place => place.level)).toEqual([1, 2, 3, 4, 5, 5, 5, 5, 5, 5]);
    expect(Math.max(...places.map(place => place.level))).toBe(MAX_INDENT);
  });
});
