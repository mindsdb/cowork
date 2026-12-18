import { describe, expect, it, vi } from 'vitest';
import { APPS_FRESH_MS, SCREEN_FRESH_MS, SPOKEN_ANSWER_CHARS, createScreenContext, describeWork, splitAnswer, coworkInFront, lookedAt, ownWindowSensitive, withCowork } from './screenContext';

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

describe('Cowork in front describes itself from its state', () => {
  const state = { route: 'task', currentTask: { id: 't1', title: 'Q3 sales' }, selectedProject: null, browserPage: 'example.com', artifacts: [{ title: 'Chart' }] };
  it('adds what the person sees in Cowork only when Cowork is in front', () => {
    expect(withCowork({ app: 'MindsHub Cowork', own: true, summary: [] }, state)).toMatchObject({
      own: true, cowork: { view: 'task', task: 'Q3 sales', pane: 'browser on example.com; artifact "Chart"' },
    });
    const slack = { app: 'Slack', summary: [] };
    expect(withCowork(slack, state)).toBe(slack);
    expect(withCowork(null, state)).toBeNull();
    expect(coworkInFront({ route: 'home' })).toEqual({ view: 'home' });
  });
});

describe("look_at_screen's words", () => {
  it('names the window, and the screen when there are several', () => {
    expect(lookedAt({ app: 'Slack' })).toBe('The frontmost Slack window.');
    expect(lookedAt({ app: 'Safari', displays: 2, active_display: false })).toBe('The frontmost Safari window, on another display (2 displays).');
    expect(lookedAt({ app: 'Slack', displays: 2, active_display: true })).toBe('The frontmost Slack window, on the display the person is working on (2 displays).');
  });
});

describe("whether Cowork's own window may show a secret", () => {
  it('is sensitive with Settings open or a password field in the page, and names Settings without reading it', () => {
    expect(ownWindowSensitive(true, null)).toBe(true);
    expect(ownWindowSensitive(false, { querySelector: () => null })).toBe(false);
    expect(ownWindowSensitive(false, { querySelector: () => ({}) })).toBe(true);
    expect(ownWindowSensitive(false, { querySelector: () => { throw new Error('x'); } })).toBe(true);
    expect(coworkInFront({ route: 'task', currentTask: { title: 'Q3' }, settingsOpen: true })).toEqual({ view: 'settings' });
  });
});
