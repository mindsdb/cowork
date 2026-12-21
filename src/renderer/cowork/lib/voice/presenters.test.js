import { describe, expect, it } from 'vitest';
import { P3, P4 } from './speechArbiter';
import { speechItem } from './presenters';

describe('speechItem (the speech presenter)', () => {
  it('says what a longer plan starts as progress, once per round, and nothing for a short first round', () => {
    expect(speechItem({ type: 'round', goal_id: 'g1', round: 0, actions: [{ kind: 'element.set' }, { kind: 'element.set' }] })).toBeNull();
    const item = speechItem({ type: 'round', goal_id: 'g1', round: 0, actions: [{ kind: 'element.set' }, { kind: 'element.set' }, { kind: 'element.press' }] });
    expect(item).toMatchObject({ priority: P3, said: 'Filling in and pressing now.', event: 'v2:g1:round:0' });
    expect(speechItem({ type: 'round', goal_id: 'g1', round: 1, actions: [{ kind: 'system.wait' }] })).toBeNull();
  });
  it('keeps GPT-Live up to date silently after each round, and goes stale with the goal', () => {
    let live = true;
    const item = speechItem({ type: 'ran', goal_id: 'g1', round: 0, results: [{ id: 'a1', status: 'done' }, { id: 'a2', status: 'failed', error: 'no such field' }] }, { goal: 'fill the form', live: () => live });
    expect(item).toMatchObject({ priority: P4, silent: true });
    expect(item.content).toMatch(/1 step\(s\) done, one failed: no such field/);
    expect(item.stale()).toBe(false);
    live = false;
    expect(item.stale()).toBe(true);
    expect(speechItem({ type: 'other', goal_id: 'g1' })).toBeNull();
    expect(speechItem(null)).toBeNull();
  });
});
