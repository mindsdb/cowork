// The canvas model's evals are V2 and V3 (tests/voice-computer/offline/canvas.test.ts); these check the feed from the store.
import { describe, expect, it } from 'vitest';
import { cardsFromStore, createCanvasModel, FOLD_AFTER_MS } from './voice-canvas';

describe('the voice feed', () => {
  it('makes one card per goal from the store, with how it went', () => {
    const cards = cardsFromStore([
      { kind: 'goal', at_ms: 1, goal_id: 'g1', text: 'fill the form' },
      { kind: 'result', at_ms: 2, goal_id: 'g1', result: { status: 'done' } },
      { kind: 'goal', at_ms: 2, goal_id: 'g1', status: 'done' },
      { kind: 'goal', at_ms: 3, goal_id: 'g2', text: 'send it' },
      { kind: 'result', at_ms: 4, goal_id: 'g2', result: { status: 'asked' } },
      { kind: 'goal', at_ms: 5, goal_id: 'g3', text: 'tile it' },
      { kind: 'result', at_ms: 6, goal_id: 'g3', result: { status: 'done' } },
      { kind: 'result', at_ms: 6, goal_id: 'g3', result: { status: 'failed' } },
      { kind: 'goal', at_ms: 6, goal_id: 'g3', status: 'failed' },
      { kind: 'goal', at_ms: 6.5, goal_id: 'g4', text: 'still going' },
      { kind: 'result', at_ms: 6.6, goal_id: 'g4', result: { status: 'done' } },
      { kind: 'result', at_ms: 7, goal_id: 'nope', result: { status: 'done' } },
      { kind: 'utterance', at_ms: 8, text: 'hello' },
    ]);
    expect(cards.map((c) => [c.goal_id, c.status, c.steps, c.text])).toEqual([['g1', 'done', 1, 'fill the form'], ['g2', 'asked', 1, 'send it'], ['g3', 'failed', 2, 'tile it'], ['g4', 'working', 1, 'still going']]);
  });
  it('groups cards by project and folds old ones', () => {
    const model = createCanvasModel({ x: 0, y: 0, width: 1000, height: 800 });
    const now = FOLD_AFTER_MS * 2;
    model.apply({ op: 'card', card: { id: 'a', goal_id: 'g1', t: 0, kind: 'goal' } }, { typing: false, now });
    model.apply({ op: 'card', card: { id: 'b', goal_id: 'g2', project: 'Q3', t: now, kind: 'goal' } }, { typing: false, now });
    expect(model.feed({ typing: false, now })).toEqual([{ project: 'Unsorted', cards: [{ id: 'a', folded: true }] }, { project: 'Q3', cards: [{ id: 'b', folded: false }] }]);
  });
});
