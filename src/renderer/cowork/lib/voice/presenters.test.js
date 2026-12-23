import { describe, expect, it } from 'vitest';
import { P3, P4 } from './speechArbiter';
import { speechItem } from './presenters';

describe('speechItem (the speech presenter)', () => {
  // ENG-5836, the owner's 18:33 call: "Typing now." was said before anything ran, and nothing was typed.
  it('says nothing for a round about to run', () => {
    expect(speechItem({ type: 'round', goal_id: 'g1', round: 0, actions: [{ kind: 'element.set' }, { kind: 'element.set' }, { kind: 'element.press' }] })).toBeNull();
    expect(speechItem({ type: 'round', goal_id: 'g1', round: 2, actions: [{ kind: 'key.type' }] })).toBeNull();
    expect(P3).toBe(3);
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

describe('the silent update names an unsupported step', () => {
  it('says it can\'t be done on this computer', () => {
    const item = speechItem({ type: 'ran', goal_id: 'g3', round: 0, results: [{ id: 'a1', status: 'unsupported', error: 'key.shortcut quick_switcher is not supported' }] }, { goal: 'open the daily stats channel' });
    expect(item.silent).toBe(true);
    expect(item.content).toMatch(/can't be done on this computer \(unsupported\)/);
  });
});
