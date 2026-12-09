import { describe, expect, it } from 'vitest';
import { railRecents } from './RailRecentTasks';

const task = (id, hour) => ({ id, updatedAt: new Date(Date.UTC(2026, 0, 1, hour)).toISOString() });

describe('railRecents', () => {
  it('mixes pinned and recent tasks newest first, each once, at most the limit', () => {
    const pinned = [task('p', 5), task('b', 3)];
    const recents = [task('a', 9), task('b', 3), task('c', 1)];
    expect(railRecents(pinned, recents, 3).map((t) => t.id)).toEqual(['a', 'p', 'b']);
  });

  it('lists nothing without tasks', () => {
    expect(railRecents(undefined, null)).toEqual([]);
  });
});
