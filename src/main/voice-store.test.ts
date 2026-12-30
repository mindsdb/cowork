import { describe, expect, it, vi } from 'vitest';
import { createVoiceStore } from './voice-store';

describe('createVoiceStore', () => {
  it('keeps a request group that overflowed the backlog, written by the planner only (ENG-5836)', async () => {
    const { groupOf } = await import('./computer-nav');
    const store = createVoiceStore({ now: () => 1 });
    expect(store.write({ kind: 'group', by: 'conversation', group: groupOf({ id: 'g1', goal: 'x' }) })).toBeNull();
    expect(store.write({ kind: 'group', by: 'planner', group: groupOf({ id: 'g1', goal: 'Archive the invoices', extra: 1 }) })).toMatchObject({ group: { id: 'g1', goal: 'Archive the invoices', state: 'overflow' } });
    expect(groupOf(null)).toEqual({ id: '', goal: '', state: 'overflow' });
  });

  it('keeps events in order, one writer per kind, the newest few, and appends each line', async () => {
    const append = vi.fn(async () => undefined);
    let t = 0;
    const store = createVoiceStore({ now: () => ++t, append, most: 3 });
    expect(store.write({ kind: 'utterance', by: 'conversation', text: 'x'.repeat(5000) })?.text).toHaveLength(2000);
    expect(store.write({ kind: 'result', by: 'planner' })).toBeNull();
    store.write({ kind: 'plan', by: 'planner', goal_id: 'g1' });
    store.write({ kind: 'action', by: 'executor' });
    store.write({ kind: 'result', by: 'executor' });
    expect(store.recent().map((e) => e.kind)).toEqual(['plan', 'action', 'result']);
    expect(store.recent(10, ['plan'])).toMatchObject([{ kind: 'plan', goal_id: 'g1', at_ms: 2, id: 's2' }]);
    expect(append).toHaveBeenCalledTimes(4);
    store.clear();
    expect(store.recent()).toEqual([]);
  });
});
