import { describe, expect, it } from 'vitest';
import { reportTurnEnd, waitForTurnEnd } from './turnEnds';

describe('waiting for a turn to end', () => {
  it('resolves for the task it names, by any of its ids', async () => {
    const turn = waitForTurnEnd('conv-1');
    reportTurnEnd(['conv-2'], { content: 'other task' });
    reportTurnEnd(['tmp-9', 'conv-1'], { content: 'Booked.', finalId: 'conv-1b' });
    await expect(turn.promise).resolves.toEqual({ content: 'Booked.', error: null, finalId: 'conv-1b' });
  });

  it('passes an error on, and a cancelled wait hears nothing', async () => {
    const cancelled = waitForTurnEnd('conv-3');
    cancelled.cancel();
    const turn = waitForTurnEnd('conv-3');
    reportTurnEnd(['conv-3'], { error: 'The task was stopped.' });
    await expect(turn.promise).resolves.toMatchObject({ error: 'The task was stopped.', finalId: 'conv-3' });
  });
});

describe('onAnyTurnEnd', () => {
  it('hears every turn end, in any task, until it unsubscribes', async () => {
    const { onAnyTurnEnd, reportTurnEnd } = await import('./turnEnds');
    const heard = [];
    const off = onAnyTurnEnd((ids, outcome) => heard.push([ids, outcome.error]));
    reportTurnEnd(['t1', null], { content: 'ok' });
    reportTurnEnd(['t2'], { error: 'boom' });
    off();
    reportTurnEnd(['t3']);
    expect(heard).toEqual([[['t1'], null], [['t2'], 'boom']]);
  });
});
