import { describe, expect, it, vi } from 'vitest';
import { APPS_FRESH_MS, SCREEN_FRESH_MS, SPOKEN_ANSWER_CHARS, createScreenContext, describeWork, splitAnswer } from './screenContext';

const SCREEN = { app: 'Notes', window_title: 'Groceries', focused: null, summary: [] };

describe('createScreenContext', () => {
  it('is nothing with Computer control off, and never reads', async () => {
    const read = vi.fn();
    const ctx = createScreenContext({ read, enabled: () => false });
    expect(await ctx.get()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('reads at the start of speech, and a request takes that read', async () => {
    let t = 0;
    const read = vi.fn(async () => ({ screen: SCREEN }));
    const ctx = createScreenContext({ read, enabled: () => true, now: () => t });
    await ctx.refresh();
    t += 100;
    expect(await ctx.get()).toEqual(SCREEN);
    expect(read).toHaveBeenCalledTimes(1);
    t += SCREEN_FRESH_MS;
    await ctx.get();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('never holds a request up: a slow read goes without (or with the last one)', async () => {
    let finish;
    const read = vi.fn(() => new Promise((r) => { finish = r; }));
    let waited;
    const ctx = createScreenContext({ read, enabled: () => true, wait: () => new Promise((r) => { waited = r; }) });
    const asked = ctx.get();
    await Promise.resolve();
    waited();
    expect(await asked).toBeNull();
    finish({ screen: SCREEN });
  });

  it('holds another answer the same way: the installed apps, read again after 10 minutes', async () => {
    let t = 0;
    const read = vi.fn(async () => ({ apps: ['Clock', 'Notes'] }));
    const apps = createScreenContext({ read, enabled: () => true, now: () => t, pick: (a) => a?.apps, freshMs: APPS_FRESH_MS });
    expect(await apps.get()).toEqual(['Clock', 'Notes']);
    t += 60_000;
    await apps.get();
    expect(read).toHaveBeenCalledTimes(1);
    t += APPS_FRESH_MS;
    await apps.get();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('an error reads as no screen', async () => {
    const ctx = createScreenContext({ read: async () => ({ error: 'Accessibility is off.' }), enabled: () => true });
    expect(await ctx.get()).toBeNull();
  });
});

describe('describeWork', () => {
  it("tells the running task, its step; else the task on screen and its last answer; else nothing", () => {
    const running = { id: 'a', title: 'Q3 report', messages: [{ role: '_streaming', steps: [{ label: 'Reading sales', status: 'done' }, { label: 'Drawing a chart', status: 'in_progress' }] }] };
    const idle = { id: 'b', title: 'Pricing', messages: [{ role: 'assistant', content: 'Prices went up 4%.' }] };
    expect(describeWork({ tasks: [idle, running], currentTask: idle })).toEqual({ task: 'Q3 report', status: 'running', step: 'Drawing a chart' });
    expect(describeWork({ tasks: [idle], currentTask: idle })).toEqual({ task: 'Pricing', status: 'idle', result: 'Prices went up 4%.' });
    expect(describeWork({ tasks: [], currentTask: null })).toBeNull();
  });
});

describe('splitAnswer', () => {
  it('says a short answer whole', () => {
    expect(splitAnswer('Notes is open on Groceries.')).toEqual({ spoken: 'Notes is open on Groceries.', detail: '' });
  });
  it('says a long one in short and shows it whole', () => {
    const long = `${'Your screen shows Notes with a grocery list. '.repeat(3)}${'It has many items. '.repeat(30)}`;
    const { spoken, detail } = splitAnswer(long);
    expect(spoken.length).toBeLessThanOrEqual(SPOKEN_ANSWER_CHARS + 40);
    expect(spoken).toMatch(/The rest is on the screen\.$/);
    expect(detail).toBe(long.trim());
  });
});
