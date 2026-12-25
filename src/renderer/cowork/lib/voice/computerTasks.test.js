import { describe, expect, it, vi } from 'vitest';
import { BACKGROUND_TO_ANTON, HANDOVER_MS, BLOCKED_MS, CORRECTION, HELP_TAKEN_LINE, MOST_QUESTIONS, plainWhy, MOVE_AGAIN_MS, PENDING_MS, QUICK_SETTLE_MS, SCAN_LINE, createComputerTasks, desktopAsk, desktopLine, isGoBack, isOwnApp, itemLines, outcomeOf, readFirstOf, taskResult } from './computerTasks';

// The helper's table as main observes it: one "Meet" button.
const OBS = {
  frame: { seq: 1, jpeg_b64: null },
  elements: { app: 'zoom.us', table_id: 't1', items: [{ n: 1, role: 'button', name: 'Meet', value: '', enabled: true, focused: false, path: '', x: 1, y: 1 }] },
};
const call = (name, args = {}) => ({
  tool_calls: [{ id: 'x', name, arguments: args, p: 0.9 }],
  act: name === 'click' ? { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_press', n: 1 }] } : null,
});

// What a tool result says: a result the task speaks for comes as {text, narrated: true}.
const words = (result) => (result && typeof result === 'object' ? result.text : result);

function setup(decide) {
  const nav = vi.fn(async (op) => (op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true, label: 'Meet' }));
  const tell = vi.fn(() => true);
  // "Sending, posting or calling" turned on, so a call asks.
  const askBefore = () => ({ delete: true, buy: false, send: true });
  const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell, endCall: vi.fn(), askBefore });
  return { tasks, nav, tell };
}

describe('a question not yet answered (draft.10 given.pending, ENG-5836 the owner\'s 17:56 call)', () => {
  it('a follow-up carries the unanswered question; an answer, a new question or two minutes end it', async () => {
    vi.useFakeTimers();
    try {
      const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
      const plan = vi.fn(async () => ({ actions: [], said: "I can't tell from the visible window." }));
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan });
      const given = () => plan.mock.calls.at(-1)[0].given;
      await tasks.operate({ goal: 'summarize what happened last week in daily stats' });
      expect(given()).not.toHaveProperty('pending');
      await tasks.operate({ goal: 'scroll up a bit' });
      expect(given().pending).toEqual({ goal: 'summarize what happened last week in daily stats', said: "I can't tell from the visible window." });
      // Not a follow-up that moves the view: planned as usual, without it.
      await tasks.operate({ goal: 'open Finder' });
      expect(given()).not.toHaveProperty('pending');
      // Answered now: the next follow-up carries nothing.
      plan.mockImplementationOnce(async () => ({ actions: [], said: 'Signups rose 12% week over week.' }));
      await tasks.operate({ goal: 'scroll up more' });
      await tasks.operate({ goal: 'scroll down' });
      expect(given()).not.toHaveProperty('pending');
      // Unanswered again, then two minutes pass.
      await tasks.operate({ goal: 'what happened yesterday' });
      await vi.advanceTimersByTimeAsync(PENDING_MS + 1);
      await tasks.operate({ goal: 'scroll up' });
      expect(given()).not.toHaveProperty('pending');
    } finally {
      vi.useRealTimers();
    }
  });
});

// ENG-5836, the owner's 18:33 call: four stuck deciders, the step task's ladder after the plan's, and the answer to "point me
// to it?" started a new task. Under v2 the plan loop owns the request: one consult, one question, the answer replans it.
describe('one owner per request under v2', () => {
  const setup = ({ consult = null } = {}) => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : op === 'observe' ? { observation: {} } : { ok: true }));
    const decide = vi.fn();
    const plan = vi.fn();
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, consult });
    return { nav, decide, plan, tasks };
  };
  const escalate = { escalate: { reason: 'no quick switcher here', target: 'daily stats in Slack' } };

  it('the owner\'s 20:48 call: "Yes" heard to the question goes to the request at once; the hand-back after is that answer', async () => {
    const consult = vi.fn(async () => ({ confident: false }));
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const tell = vi.fn(() => true);
    const plan = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, consult });
    plan.mockResolvedValueOnce(escalate);
    await tasks.operate({ goal: 'go to the daily stats in Slack and summarize last week', app: 'Slack' });
    plan.mockResolvedValueOnce({ actions: [], said: 'Signups rose 12% last week.' });
    expect(await tasks.heard('Yes')).toEqual({ tool: null });
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
    expect(plan.mock.calls[1][0]).toMatchObject({ say: 'go to the daily stats in Slack and summarize last week', given: { help: { answer: 'Yes' } } });
    const later = await tasks.operate({ goal: 'Yes, the daily stats channel' });
    expect(String(later?.text ?? later)).toMatch(/Signups rose 12% last week|Already going on/);
    expect(plan).toHaveBeenCalledTimes(2);
    // No silent state update while it ran (each one made GPT-Live say "Task running.").
    expect(tell.mock.calls.filter(([, item]) => item?.silent)).toEqual([]);
  });

  it('the answer heard with nobody claiming it: its result is said when it comes', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : { ok: true }));
    const tell = vi.fn(() => true);
    const plan = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, consult: vi.fn(async () => ({ confident: false })) });
    plan.mockResolvedValueOnce(escalate);
    await tasks.operate({ goal: 'go to the daily stats in Slack and summarize last week', app: 'Slack' });
    plan.mockResolvedValueOnce({ actions: [], said: 'Signups rose 12% last week.' });
    await tasks.heard('Yes');
    await vi.waitFor(() => expect(tell.mock.calls.some(([c, item]) => item?.source === 'v2-answer' && /Signups rose 12%/.test(c))).toBe(true));
  });

  it('stuck: one consult, then one question; the answer, "?" and all, replans the same request with it; the step task never runs', async () => {
    const consult = vi.fn(async () => ({ confident: false }));
    const { nav, decide, plan, tasks } = setup({ consult });
    plan.mockResolvedValueOnce(escalate);
    const line = await tasks.operate({ goal: 'go to the daily stats in Slack and summarize last week', app: 'Slack' });
    expect(line).toMatch(/I can't get to daily stats in Slack\. Can you point me to it\?/);
    expect(consult).toHaveBeenCalledTimes(1);
    expect(decide).not.toHaveBeenCalled();
    plan.mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.press', target: { label: 'acme_daily_stats' } }] }).mockResolvedValueOnce({ actions: [], said: 'Signups rose 12% last week.' });
    const after = await tasks.operate({ goal: "It's on the left side? Daily stats.", app: '' });
    expect(plan.mock.calls[1][0]).toMatchObject({ say: 'go to the daily stats in Slack and summarize last week', given: { help: { question: expect.stringMatching(/point me to it/), answer: "It's on the left side? Daily stats." } } });
    expect(after).toMatch(/Signups rose 12% last week/);
    expect(decide).not.toHaveBeenCalled();
    expect(nav).not.toHaveBeenCalledWith('fast_step', expect.anything());
  });

  it('asked once already: a second stuck says it plainly and asks nothing', async () => {
    const { plan, tasks } = setup();
    plan.mockResolvedValueOnce(escalate);
    await tasks.operate({ goal: 'open the daily stats channel in Slack and summarize it', app: 'Slack' });
    plan.mockResolvedValueOnce({ escalate: { reason: 'nothing on screen matches' } });
    const line = await tasks.operate({ goal: 'the one on the left' });
    // Never the planner's words: ours, plain, and no second question with nothing new to try.
    expect(line).toMatch(/That didn't work: I couldn't find daily stats in Slack\. .*ask nothing/);
    expect(line).not.toMatch(/nothing on screen matches/);
  });

  it("a confident consult's advice is replanned once before anyone is asked", async () => {
    const consult = vi.fn(async () => ({ confident: true, plan: ['Click acme_daily_stats in the sidebar'] }));
    const { plan, tasks } = setup({ consult });
    plan.mockResolvedValueOnce(escalate).mockResolvedValueOnce({ actions: [], said: 'It is open.' });
    const line = await tasks.operate({ goal: 'open the daily stats channel in Slack and summarize it', app: 'Slack' });
    expect(plan.mock.calls[1][0].given.help).toEqual({ question: 'What would get this done from here?', answer: 'Click acme_daily_stats in the sidebar' });
    expect(line).toMatch(/It is open/);
  });

  it('a correction goes to the request that just failed, within BLOCKED_MS; later, or naming another app, it is new', async () => {
    vi.useFakeTimers();
    try {
      const { plan, tasks } = setup();
      plan.mockResolvedValueOnce({ cannot: { kind: 'cannot', args: { reason: 'no such channel' } } });
      await tasks.operate({ goal: 'open the daily stats channel in Slack', app: 'Slack' });
      plan.mockResolvedValueOnce({ actions: [], said: 'Opened it.' });
      await tasks.operate({ goal: "No, it's acme_daily_stats." });
      expect(plan.mock.calls[1][0].say).toBe('open the daily stats channel in Slack');
      expect(plan.mock.calls[1][0].given.help.answer).toBe("No, it's acme_daily_stats.");
      plan.mockResolvedValueOnce({ cannot: 'no such channel' });
      await tasks.operate({ goal: 'open the weekly channel in Slack', app: 'Slack' });
      await vi.advanceTimersByTimeAsync(BLOCKED_MS + 1);
      plan.mockResolvedValueOnce({ actions: [], said: 'ok' });
      await tasks.operate({ goal: "No, it's the other one." });
      expect(plan.mock.calls.at(-1)[0].say).toBe("No, it's the other one.");
    } finally {
      vi.useRealTimers();
    }
  });

  it('a correction while the request runs goes to its next round', async () => {
    const { nav, plan, tasks } = setup();
    let release;
    plan.mockImplementationOnce(() => new Promise((r) => { release = r; })).mockResolvedValueOnce({ actions: [], said: 'Done there.' });
    const going = tasks.operate({ goal: 'open the daily stats channel in Slack and summarize it', app: 'Slack' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(words(await tasks.operate({ goal: "It's not general, it's daily stats." }))).toMatch(/Going on with that/);
    release({ actions: [{ id: 'a1', kind: 'element.press', target: { label: 'general' } }] });
    await going;
    expect(plan.mock.calls[1][0].given.help.answer).toBe("It's not general, it's daily stats.");
    expect(plan).toHaveBeenCalledTimes(2);
    // The press planned before the correction never ran (blind C-05).
    expect(nav).not.toHaveBeenCalledWith('run_actions', expect.objectContaining({ actions: [expect.objectContaining({ target: { label: 'general' } })] }));
  });

  it('the planner\'s reasons are never said: ours, plain', () => {
    expect(plainWhy('no step fits')).toBe("I couldn't find a way to do that from what's on the screen");
    expect(plainWhy('Slack didn\'t come to the front', { app: 'Slack' })).toBe("I couldn't bring Slack to the front");
    expect(plainWhy('I couldn\'t confirm I got to daily stats', { place: 'daily stats', app: 'Slack' })).toBe("I couldn't get to daily stats in Slack");
    expect(plainWhy('replan_over_budget', { place: 'daily stats', app: 'Slack' })).toBe("I couldn't find daily stats in Slack");
    expect(CORRECTION.test("No, you didn't go to that channel")).toBe(true);
    expect(CORRECTION.test('Go to the weekly channel')).toBe(false);
  });

  it('an answer with a new place to try, after a second stuck: one more question, with the nearest real rows; never more', async () => {
    const rows = [{ role: 'row', label: 'acme_daily_stats' }, { role: 'row', label: 'general' }];
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', window: 'general - Slack', elements: rows } } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : op === 'observe' ? { observation: {} } : { ok: true }));
    const plan = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan });
    plan.mockResolvedValue({ escalate: { reason: 'no step fits' } });
    const first = words(await tasks.operate({ goal: 'Read the updates from last week in the Day Map area and summarize them', app: 'Slack' }));
    expect(first).toMatch(/Where should I go\?|Do you mean/);
    const second = words(await tasks.operate({ goal: 'Open the channel named Daily stats in Slack.' }));
    expect(second).toMatch(/I couldn't find Daily stats in Slack\. Do you mean acme daily stats\?/);
    expect(second).not.toMatch(/no step fits/);
    const third = words(await tasks.operate({ goal: 'Go to that one' }));
    expect(third).toMatch(/That didn't work: .*ask nothing/);
    expect(MOST_QUESTIONS).toBe(2);
    // One request throughout: every plan was for the first goal.
    expect(new Set(plan.mock.calls.map((c) => c[0].say))).toEqual(new Set(['Read the updates from last week in the Day Map area and summarize them']));
  });

  it('a correction after a step task ended blocked goes to it, through the plan loop (blind C-04)', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : op === 'observe' ? { observation: OBS, window_title: 'Slack', read_ms: 10 } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce({ unavailable: true });
    const decide = vi.fn(async () => call('ask_person', { question: 'Where is the team channel?' }));
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan });
    await tasks.operate({ goal: 'post the weekly numbers in the team channel', app: 'Slack' });
    await vi.waitFor(() => expect(['blocked', 'failed']).toContain(tasks.current()?.get().status));
    await new Promise((r) => setTimeout(r, 0));
    plan.mockResolvedValueOnce({ actions: [], said: 'Posted.' });
    await tasks.operate({ goal: "it's not team, it's the daily stats channel" });
    const last = plan.mock.calls.at(-1)[0];
    expect(last.say).toBe('post the weekly numbers in the team channel');
    expect(last.given.help.answer).toBe("it's not team, it's the daily stats channel");
  });

  it('"No, you didn\'t go to that channel" right after a request goes to it, not a new one', async () => {
    const { plan, tasks } = setup();
    plan.mockResolvedValueOnce({ actions: [], said: 'It is open.' });
    await tasks.operate({ goal: 'open the daily stats channel in Slack and summarize it', app: 'Slack' });
    plan.mockResolvedValueOnce({ actions: [], said: 'Now it is.' });
    await tasks.operate({ goal: "No, you didn't go to that channel" });
    expect(plan.mock.calls.at(-1)[0]).toMatchObject({ say: 'open the daily stats channel in Slack and summarize it', given: { help: { answer: "No, you didn't go to that channel" } } });
  });

  it('while a request waits on its answer, a fragment of speech runs nothing on its own', async () => {
    const { nav, plan, tasks } = setup();
    plan.mockResolvedValueOnce(escalate);
    await tasks.operate({ goal: 'open the daily stats channel in Slack and summarize it', app: 'Slack' });
    expect(await tasks.heard('Side of the')).toEqual({ tool: null });
    expect(nav).not.toHaveBeenCalledWith('fast_step', expect.anything());
  });
});

describe('createComputerTasks', () => {
  // ENG-5836: Anton's desktop tool's `do` runs as background work; a heard stop or Anton's cancel ends it.
  it("Anton's do runs on the background lane, answers the contract's reply, and stops on a heard stop or a cancel", async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'app.open', args: { app: 'Slack' } }] }).mockResolvedValueOnce({ actions: [] });
    const onStop = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, onStop });
    const done = await tasks.antonDo({ id: 'd-1', request: 'open Slack' });
    expect(done).toEqual({ ok: true, result: { result: 'Done: open Slack.', changed: ['1 step ran on the screen'], lane: 'background' } });
    // Main decides whether to ask (the "Ask before Anton uses the screen" switch): the renderer never says it consented.
    expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ background: true, consented: false, anton: true }));
    // The words Anton wrote go to the planner as given.
    plan.mockResolvedValueOnce({ actions: [] });
    await tasks.antonDo({ id: 'd-2', request: 'reply to the thread', text: 'Friday works.' });
    expect(plan.mock.calls.at(-1)[0].say).toContain('Type exactly this text, as given: Friday works.');
    let release;
    plan.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const going = tasks.antonDo({ id: 'd-3', request: 'archive the newsletter' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(4));
    expect((await tasks.heard('stop')).tool).toBe('stop_task');
    expect(onStop).toHaveBeenCalled();
    release({ actions: [{ id: 'a1', kind: 'key.press' }] });
    expect(await going).toEqual({ ok: false, error: { code: 'stopped', message: 'Stopped by the person.' } });
    plan.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const another = tasks.antonDo({ id: 'd-4', request: 'export the report' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(5));
    expect(tasks.antonCancel(['d-9'])).toBe(0);
    expect(tasks.antonCancel(['d-4'])).toBe(1);
    release({ actions: [{ id: 'a1', kind: 'key.press' }] });
    expect((await another).error.code).toBe('stopped');
  });

  describe("Anton's do never depends on a call (the owner, after the 22:01 call)", () => {
    // Main's background lane: screen work goes once the person has been quiet a moment, if allowed; while they type it
    // waits, then says they're busy.
    const lane = ({ typing = false } = {}) => vi.fn(async (op, body) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack' } } };
      if (op === 'run_actions') {
        if (typing) return { results: [], waiting: true };
        return body.consented || body.anton ? { results: body.actions.map((a) => ({ id: a.id, status: 'done', ...(a.kind === 'read.window' ? { read: 'Weekly summary: signups +12%.' } : {}) })) } : { results: [], ask: 'That needs your screen for a moment. Shall I take it now?' };
      }
      return { ok: true };
    });
    const steps = () => vi.fn(async (body) => (body.given.attempts?.length ? { actions: [], said: 'Signups rose 12% last week.' } : { actions: [{ id: 'a1', kind: 'app.front', args: { name: 'Slack' } }, { id: 'a2', kind: 'read.window' }] }));
    const request = { id: 'd-1', request: 'open the acme_daily_stats channel in Slack and read the weekly summary' };

    it('with no call: it takes the screen (the guards still apply) and answers Anton with the real result', async () => {
      const nav = lane();
      const tell = vi.fn(() => false);
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan: steps() });
      expect(await tasks.antonDo(request)).toEqual({ ok: true, result: { result: `Done: ${request.request}. Signups rose 12% last week.`, changed: ['2 steps ran on the screen'], lane: 'background' } });
      expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ background: true, consented: false, anton: true }));
      expect(tell).not.toHaveBeenCalled();
    });

    it('during a call: the same work and the same answer to Anton', async () => {
      const nav = lane();
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan: steps(), callSince: () => Date.now() - 5000 });
      expect(await tasks.antonDo(request)).toMatchObject({ ok: true, result: { result: `Done: ${request.request}. Signups rose 12% last week.` } });
    });

    // "Ask before Anton uses the screen" on and the person says no on main's pill: main ends it as their stop.
    it('a no on main\'s pill (the switch on): nothing on the screen, and Anton hears the person stopped it', async () => {
      const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack' }, windows: [] } } : op === 'run_actions' ? { results: [], stopped: true, declined: true } : { ok: true }));
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), desktopRuntime: () => true, plan: steps() });
      expect(await tasks.antonDo(request)).toEqual({ ok: false, error: { code: 'stopped', message: 'Stopped by the person.' } });
    });

    it('while the person types: nothing on the screen, and Anton hears they are busy', async () => {
      const nav = lane({ typing: true });
      const log = vi.fn();
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), desktopRuntime: () => true, plan: steps(), log });
      expect(await tasks.antonDo(request)).toEqual({ ok: false, error: { code: 'busy_typing', message: 'The person is using the screen.' } });
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ intent: 'anton_do', done: false, why: 'busy' }));
    });

    it('a stop mid-do (spoken, or a new epoch) ends it before its next step', async () => {
      const nav = lane();
      let release;
      const plan = vi.fn(() => new Promise((r) => { release = r; }));
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, onStop: vi.fn() });
      const going = tasks.antonDo(request);
      await vi.waitFor(() => expect(plan).toHaveBeenCalled());
      expect((await tasks.heard('stop')).tool).toBe('stop_task');
      release({ actions: [{ id: 'a1', kind: 'key.press' }] });
      expect(await going).toEqual({ ok: false, error: { code: 'stopped', message: 'Stopped by the person.' } });
      expect(nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
    });
  });

  describe('a compound request (the owner\'s 22:01 call, draft.13): the computer part, then Anton with what it read, one group on the feed', () => {
    const parts = [
      { goal: 'go to the acme_daily_stats channel in Slack and read the last weekly summary', tier: 'act' },
      { goal: 'build me a widget with a chart of what got worse and what went well', tier: 'agent', after: 0, input: 'result' },
    ];
    const read = 'Dec 14-20: web activity +28%, payments +25%; reported amount -34%.';
    const setup = () => {
      const nav = vi.fn(async (op, body) => {
        if (op === 'plan_given') return { given: { stage: { app: 'Slack' } } };
        if (op === 'run_actions') return { results: body.actions.map((a) => ({ id: a.id, status: 'done' })) };
        if (op === 'background_route') return {};
        return { ok: true };
      });
      const turnV2 = vi.fn(async (body) => (body.say === parts[0].goal ? { route: 'goal', tier: 'act' } : { route: 'goal', tier: 'act', parts }));
      const plan = vi.fn(async (body) => (body.given.attempts?.length ? { actions: [], said: read } : { actions: [{ id: 'a1', kind: 'read.window' }] }));
      const askAnton = vi.fn(async () => "Sent to Anton in a new task. Tell the user in a few words that Anton is on it.");
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, turnV2, askAnton });
      return { nav, turnV2, plan, askAnton, tasks };
    };
    it('runs the computer part as the goal, then hands the agent part to Anton with the data read, never to the screen', async () => {
      const { nav, plan, askAnton, tasks } = setup();
      const line = words(await tasks.operate({ goal: 'Go to Slack, the channel about daily stats, tell me about the last weekly summary and build me a widget with a chart', app: 'Slack' }));
      expect(plan.mock.calls.every(([b]) => b.say === parts[0].goal)).toBe(true);
      expect(askAnton).toHaveBeenCalledTimes(1);
      const { request, feedId } = askAnton.mock.calls[0][0];
      expect(request).toBe(`${parts[1].goal}\n\nData read from the screen (use it as the input; don't open the app or go to the screen for it):\n${read}`);
      expect(line).toContain(read);
      expect(line).toContain('Sent to Anton in a new task.');
      // The feed: the agent part's card follows the computer part's, as one group.
      const goalCard = nav.mock.calls.find(([op, b]) => op === 'store_write' && b.kind === 'goal' && b.by === 'conversation' && b.goal_id?.startsWith('g'))[1];
      expect(nav).toHaveBeenCalledWith('store_write', { kind: 'goal', by: 'conversation', text: parts[1].goal, goal_id: feedId, after: goalCard.goal_id });
      expect(nav).toHaveBeenCalledWith('store_write', { kind: 'goal', by: 'planner', goal_id: feedId, tier: 'agent' });
    });
  });

  it("Anton's do where main's runtime isn't (the web, an older shell): no_desktop, nothing run", async () => {
    const nav = vi.fn(async () => ({ ok: true }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), desktopRuntime: () => false, plan: vi.fn() });
    expect((await tasks.antonDo({ id: 'd-1', request: 'open Slack' })).error.code).toBe('no_desktop');
    expect(nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
  });

  // ENG-5836 P3: the server's planner first, on the desktop; the step task when it can't serve the goal.
  it('on the desktop, a goal goes to the planner loop; unavailable starts the step task; a stop ends the loop', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press', args: { combo: 'return' } }] }).mockResolvedValueOnce({ actions: [] });
    const tasks = createComputerTasks({ nav, decide: vi.fn(async () => call('done')), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan });
    expect(words(await tasks.operate({ goal: 'press enter in the form', app: 'Google Chrome' }))).toMatch(/^Done: press enter in the form/);
    plan.mockResolvedValueOnce({ unavailable: true });
    expect(words(await tasks.operate({ goal: 'turn on dark mode', app: 'System Settings' }))).toMatch(/^Started on the computer/);
    tasks.end();
    let release;
    const slow = vi.fn(() => new Promise((r) => { release = r; }));
    const again = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan: slow });
    const going = again.operate({ goal: 'fill the form', app: 'Google Chrome' });
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    expect((await again.heard('stop')).tool).toBe('stop_task');
    release({ actions: [{ id: 'a1', kind: 'key.press' }] });
    expect(words(await going)).toBe('Stopped, as they asked.');
    expect(nav).toHaveBeenCalledWith('stop_actions', {});
  });

  // ENG-5836: an escalate in any round of the v2 plan loop: one consult (the window's picture and what was tried),
  // then one question to the person. The plan loop keeps the request (the owner's 18:33 call): the step task never starts.
  it.each([0, 3])('on the desktop, an escalate in round %i consults once, then asks the person', async (round) => {
    const nav = vi.fn(async (op, args) => (op === 'plan_given' ? { given: { stage: {} } }
      : op === 'run_actions' ? { results: [{ id: 'a1', status: 'failed', error: 'not_found' }] }
      : op === 'observe' && args?.window ? { observation: { frame: { seq: 2, jpeg_b64: 'QUJD' }, elements: null } }
      : op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true }));
    const plan = vi.fn();
    // A different control each round: the same one missed twice would hand over before the escalate.
    for (let i = 0; i < round; i += 1) plan.mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.click', target: { element_id: i + 1 } }] });
    plan.mockResolvedValueOnce({ escalate: { reason: 'stuck' } });
    const consult = vi.fn(async () => ({ plan: [], confident: false }));
    const decide = vi.fn(async () => call('done'));
    const tell = vi.fn(() => true);
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, consult });
    const said = words(await tasks.operate({ goal: 'press meet in zoom', app: 'zoom.us' }));
    expect(said).toMatch(/I'm stuck in zoom\.us\. Where should I go\?/);
    expect(plan).toHaveBeenCalledTimes(round + 1);
    expect(consult).toHaveBeenCalledTimes(1);
    expect(consult.mock.calls[0][0]).toMatchObject({ mode: 'help', images: ['data:image/jpeg;base64,QUJD'] });
    expect(consult.mock.calls[0][0].stuck).toMatch(round ? /What the planner tried: element\.click \(failed: not_found\)/ : /The planner said: stuck\./);
    expect(decide).not.toHaveBeenCalled();
    expect(tasks.current()).toBeNull();
    tasks.end();
  });

  // The owner's heads-up: a request going the slow way, with nothing said for it yet, gets one short line.
  it('on the desktop, a slow request gets one heads-up before its result; an acknowledged one gets none', async () => {
    vi.useFakeTimers();
    try {
      let release;
      const plan = vi.fn(() => new Promise((r) => { release = r; }));
      const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [] } : { ok: true }));
      const tell = vi.fn(() => true);
      const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan });
      const going = tasks.operate({ goal: 'tidy my inbox', app: 'Mail' });
      await vi.advanceTimersByTimeAsync(2_000);
      const heads = tell.mock.calls.filter(([, item]) => item?.source === 'v2-heads-up');
      expect(heads).toHaveLength(1);
      expect(heads[0][1].said).toMatch(/inbox|mail/i);
      release({ actions: [] });
      await going;
      tell.mockClear();
      const quiet = tasks.operate({ goal: 'tidy my desktop', app: 'Finder', announced: 'Sure.' });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(tell.mock.calls.filter(([, item]) => item?.source === 'v2-heads-up')).toHaveLength(0);
      release({ actions: [] });
      await quiet;
    } finally {
      vi.useRealTimers();
    }
  });

  // ENG-5836 request groups: an ask while a group runs goes to the server's route with the groups; an
  // independent one waits; when the group ends "Next: X, or something else?" is asked once; a yes starts it.
  it('on the desktop, request groups: route with the groups, the backlog, "Next:" once, a yes starts it', async () => {
    let release;
    const plan = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { release = r; }))
      .mockResolvedValue({ actions: [] });
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const routeV2 = vi.fn(async (body) => (body.groups
      ? { by: 'rule', group: body.groups.prompted ? { decision: 'new', target: body.groups.prompted } : { decision: 'independent' } }
      : { route: 'goal' }));
    const nextV2 = vi.fn(async () => ({ unavailable: true }));
    const tell = vi.fn(() => true);
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, routeV2, nextV2 });
    const going = tasks.operate({ goal: 'reply to Sofia', app: 'Mail' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(words(await tasks.operate({ goal: 'archive the invoices', app: 'Finder' }))).toBe('Added to the list: archive the invoices. Say that in a few words.');
    expect(routeV2).toHaveBeenLastCalledWith(expect.objectContaining({ say: 'archive the invoices', groups: expect.objectContaining({ active: expect.objectContaining({ goal: 'reply to Sofia' }), backlog: [], epoch: 1 }) }));
    // One step, done; then nothing left: the goal is done.
    release({ actions: [{ id: 'a1', kind: 'key.press' }] });
    await going;
    await vi.waitFor(() => expect(tell).toHaveBeenCalledWith(expect.stringContaining('Next: archive the invoices, or something else?'), expect.objectContaining({ source: 'v2-group' })));
    expect(plan).toHaveBeenCalledTimes(2);
    await tasks.operate({ goal: 'yes', app: '' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(3));
    expect(plan.mock.calls[2][0]).toMatchObject({ say: 'archive the invoices' });
  });

  it('on the desktop with the turn job, an ask while a group runs goes to /turn with the groups; /route only when it gives no group', async () => {
    let release;
    const plan = vi.fn().mockImplementationOnce(() => new Promise((r) => { release = r; })).mockResolvedValue({ actions: [] });
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Mail' } } } : op === 'run_actions' ? { results: [] } : { ok: true }));
    const turnV2 = vi.fn(async (body) => (body.groups ? { route: 'goal', slow: false, expected_ms: 0, group: { decision: 'independent' } } : { route: 'goal', slow: false, expected_ms: 0 }));
    const routeV2 = vi.fn(async () => ({ group: { decision: 'independent' } }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, routeV2, turnV2 });
    const going = tasks.operate({ goal: 'reply to Sofia', app: 'Mail' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(words(await tasks.operate({ goal: 'archive the invoices', app: 'Finder' }))).toMatch(/^Added to the list/);
    expect(turnV2).toHaveBeenLastCalledWith(expect.objectContaining({ say: 'archive the invoices', given: { stage: { app: 'Mail' } }, groups: expect.objectContaining({ active: expect.objectContaining({ goal: 'reply to Sofia' }) }) }));
    expect(routeV2).not.toHaveBeenCalled();
    turnV2.mockResolvedValueOnce({ unavailable: true });
    await tasks.operate({ goal: 'book a haircut', app: '' });
    expect(routeV2).toHaveBeenCalledTimes(1);
    release({ actions: [] });
    await going;
  });

  // ENG-5836 v2 stop: blind-2 found stops with words around them routed wrong on the server. The client's
  // own match runs on the partial transcript first and kills every lane; the server's route can't undo it.
  it('on the desktop, a stop on the partial transcript kills every lane before any routing, and holds its line', async () => {
    let release;
    const plan = vi.fn(() => new Promise((r) => { release = r; }));
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const decide = vi.fn();
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan });
    const going = tasks.operate({ goal: 'fill the form', app: 'Google Chrome' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalled());
    tasks.partial('para, para ya');
    // At once: no settle timer, no server.
    expect(nav).toHaveBeenCalledWith('stop_actions', {});
    release({ actions: [{ id: 'a1', kind: 'key.press' }] });
    expect(words(await going)).toBe('Stopped, as they asked.');
    expect(nav.mock.calls.some((c) => c[0] === 'run_actions')).toBe(false);
    // The whole line, with words the matcher alone wouldn't take, is still that stop: nothing routes it.
    nav.mockClear();
    expect((await tasks.heard('para, para ya, no sigas')).tool).toBe('stop_task');
    expect(nav.mock.calls.map((c) => c[0])).toEqual(['store_write', 'stop_actions']);
    expect(decide).not.toHaveBeenCalled();
    // GPT-Live hands the same words over as a goal: no plan starts.
    expect(words(await tasks.operate({ goal: 'no sigas' }))).toMatch(/stop/i);
    expect(plan).toHaveBeenCalledTimes(1);
    // The next line is a new request again.
    plan.mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValueOnce({ actions: [] });
    expect(words(await tasks.operate({ goal: 'open the form', app: 'Google Chrome' }))).toMatch(/^Done/);
  });

  it("the step task's stop rows give the same answer on the plan path: each stop kills every lane, partial or heard; nothing else does", async () => {
    const stops = ['Stop.', 'stop', 'No, stop it.', 'Okay, cancel that', 'never mind', 'Fill the form. Stop!', 'wait, stop now', 'Para.', 'arrête', 'Hör auf', 'やめて', '그만', '停止', 'Enough.'];
    const notStops = ['stop the timer', "don't stop", 'Stop. Then open Slack', 'cancel my meeting', 'that is not enough', 'Go to Slack.'];
    const make = () => {
      const nav = vi.fn(async (op) => (op === 'fast_step' ? { handled: false } : { ok: true }));
      return { nav, tasks: createComputerTasks({ nav, decide: vi.fn(async () => ({ tool_calls: [] })), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan: vi.fn() }) };
    };
    for (const said of stops) {
      const a = make();
      a.tasks.partial(said);
      expect(a.nav, `partial ${said}`).toHaveBeenCalledWith('stop_actions', {});
      const b = make();
      expect((await b.tasks.heard(said)).tool, `heard ${said}`).toBe('stop_task');
      expect(b.nav).toHaveBeenCalledWith('stop_actions', {});
    }
    for (const said of notStops) {
      const a = make();
      a.tasks.partial(said);
      expect((await a.tasks.heard(said)).tool, said).not.toBe('stop_task');
      expect(a.nav.mock.calls.some((c) => c[0] === 'stop_actions'), said).toBe(false);
    }
  });

  // ENG-5836 Phase 6: background work a connector can do goes to Anton, never to the screen.
  it('on the desktop, a background goal for a connector is handed to ask_anton; one that needs the screen plans as background', async () => {
    const nav = vi.fn(async (op, a) => (op === 'background_route' ? { background: true, connector: /inbox/.test(a.goal), consented: false } : op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [], waiting: true } : { ok: true }));
    const plan = vi.fn(async () => ({ actions: [{ id: 'a1', kind: 'element.press', target: { element_id: 3 } }] }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan });
    expect(words(await tasks.operate({ goal: 'summarize my inbox in the background' }))).toBe(BACKGROUND_TO_ANTON);
    expect(plan).not.toHaveBeenCalled();
    expect(words(await tasks.operate({ goal: 'in the background, send the form', app: 'Google Chrome' }))).toMatch(/is waiting/);
    expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ background: true, consented: false }));
  });

  // ENG-5836 P2: main's fast path, on the desktop.
  it('on the desktop, a short command heard runs in main now and the hand-back only says it; on the web, nothing changes', async () => {
    const answers = { fast_step: { handled: true, ok: true, kind: 'window.minimize', line: 'Minimized it.' } };
    const nav = vi.fn(async (op) => answers[op] ?? { ok: true });
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true });
    expect(await tasks.heard('minimize this')).toEqual({ tool: null });
    expect(nav).toHaveBeenCalledWith('fast_step', { text: 'minimize this' });
    expect(words(await tasks.operate({ goal: 'Minimize the window' }))).toBe('Minimized it. Say only that, in a few words.');
    // Not a command main takes: the usual way (no fast step remembered for the hand-back).
    answers.fast_step = { handled: false };
    expect(await tasks.heard('hello there')).toEqual({ tool: null });
    const off = vi.fn(async () => ({ ok: true }));
    const old = createComputerTasks({ nav: off, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => false });
    await old.heard('minimize this');
    expect(off.mock.calls.some((c) => c[0] === 'fast_step')).toBe(false);
  });

  it('"Can you open the widget again" (the owner\'s 22:07 call): no widget shown this run in main, so the call\'s own work\'s widget floats again; the hand-back only says so', async () => {
    const nav = vi.fn(async (op) => (op === 'fast_step' ? { handled: false, reopen: { name: '' } } : { ok: true }));
    const reopenWidget = vi.fn(async () => ({ card_id: 't1:/w/weekly.html', title: 'Weekly numbers' }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, reopenWidget });
    expect(await tasks.heard('Can you open the widget again')).toEqual({ tool: null });
    expect(reopenWidget).toHaveBeenCalledWith('');
    expect(words(await tasks.operate({ goal: 'Open the widget again' }))).toBe("The widget's back on screen. Say only that, in a few words.");
    // None to show: the operator answers as before.
    reopenWidget.mockResolvedValueOnce(null);
    expect(await tasks.heard('show me the chart again')).toEqual({ tool: null });
    expect(tasks.fastAnswer('show me the chart again')).toBeNull();
  });

  it('call_contact starts the executor on a Zoom call goal and answers at once', async () => {
    const { tasks, nav } = setup(vi.fn().mockResolvedValueOnce(call('click', { target: 'c1' })).mockResolvedValue(call('done')));
    const said = tasks.callContact({ name: 'Sam' });
    // The task speaks for itself: no round after it, nothing more said.
    expect(said).toEqual({ text: 'Started on the computer in zoom.us. The result comes when it is done.', narrated: true });
    const t = tasks.current();
    expect(t.get().objective).toMatchObject({ app: 'zoom.us', inputs: { contact: 'Sam' } });
    // A call waits for the person before its click.
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
    expect(nav.mock.calls.some((c) => c[0] === 'act_body')).toBe(false);
    expect(tasks.state()).toMatchObject({ status: 'waiting_confirm', note: 'Meet Sam?' });
    // The voice model saying "confirmed" answers nothing: the question waits.
    expect(words(await tasks.operate({ goal: 'start a Zoom video call with Sam', confirmed: true }))).toMatch(/^That waits for the person's own yes or no/);
    expect(t.get().status).toBe('waiting_confirm');
    expect(nav.mock.calls.some((c) => c[0] === 'act_body')).toBe(false);
    // The person's own yes (the intent router) resumes it.
    await tasks.heard('yes, go ahead');
    await vi.waitFor(() => expect(nav).toHaveBeenCalledWith('act_body', expect.anything()));
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
    expect(tasks.state()).toBeNull();
  });

  it("an operator's confirmed: true at the start skips nothing: the risky click still asks, once", async () => {
    const { tasks, nav } = setup(vi.fn().mockResolvedValueOnce(call('click', { target: 'c1' })).mockResolvedValue(call('done')));
    tasks.callContact({ name: 'Sam', confirmed: true });
    const t = tasks.current();
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
    expect(nav.mock.calls.some((c) => c[0] === 'act_body')).toBe(false);
    t.confirm(true);
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
    expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(1);
  });

  it('on web, a computer request ends at once with no read, decision, act or frame', async () => {
    const nav = vi.fn(async () => ({ error: 'That only works in the desktop app on a Mac.' }));
    const decide = vi.fn();
    const tasks = createComputerTasks({ nav, decide, openApp: null, tell: vi.fn(() => true), endCall: vi.fn() });
    tasks.operate({ goal: 'turn on dark mode', app: 'System Settings' });
    const t = tasks.current();
    await vi.waitFor(() => expect(t.get().status).toBe('failed'));
    expect(t.get().note).toBe('That only works in the desktop app on a Mac.');
    expect(nav.mock.calls.map((c) => c[0]).filter((op) => op !== 'go_to_window' && op !== 'attention')).toEqual(['observe']);
    expect(decide).not.toHaveBeenCalled();
  });

  it.each([
    ['open Cowork', ''], ['go back to the app', ''], ['show me what you did', ''], ['show me', ''], ['open MindsHub', ''], ['do it', 'Cowork'],
  ])('%j (app %j) brings this app to the front through main, never a task on the helper', async (goal, app) => {
    const nav = vi.fn();
    const showApp = vi.fn(async () => 'MindsHub Cowork is in front.');
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), showApp });
    await expect(tasks.operate({ goal, app })).resolves.toBe('MindsHub Cowork is in front.');
    expect(showApp).toHaveBeenCalledTimes(1);
    expect(nav).not.toHaveBeenCalled();
    expect(tasks.current()).toBeNull();
  });

  it('knows what a person calls this app', () => {
    for (const name of ['Cowork', 'MindsHub Cowork', 'the app', 'Anton', 'Cowork.app']) expect(isOwnApp(name)).toBe(true);
    for (const name of ['Zoom', 'Notes', 'coworking space', '']) expect(isOwnApp(name)).toBe(false);
  });

  it('brings this app to the front with the result when a task ends, unless the task was to show another app (done or not)', async () => {
    const showApp = vi.fn();
    const make = (decide) => createComputerTasks({ nav: vi.fn(async (op) => (op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true, label: 'Meet' })), decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), showApp });
    const a = make(vi.fn(async () => call('done')));
    a.operate({ goal: 'turn on dark mode', app: 'System Settings' });
    await vi.waitFor(() => expect(showApp).toHaveBeenCalledTimes(1));
    const b = make(vi.fn(async () => call('done')));
    b.operate({ goal: 'open my Downloads folder', app: 'Finder' });
    await vi.waitFor(() => expect(b.current().get().status).toBe('done'));
    await Promise.resolve();
    expect(showApp).toHaveBeenCalledTimes(1);
    // One that failed leaves the person where they are too (owner retest: Cowork never in front after a bring-up).
    const c = make(vi.fn(async () => { throw new Error('409'); }));
    c.operate({ goal: 'open my Downloads folder', app: 'Finder' });
    await vi.waitFor(() => expect(c.current().get().status).toBe('failed'));
    await Promise.resolve();
    expect(showApp).toHaveBeenCalledTimes(1);
    const d = make(vi.fn(async () => { throw new Error('409'); }));
    d.operate({ goal: 'turn on dark mode', app: 'System Settings' });
    await vi.waitFor(() => expect(showApp).toHaveBeenCalledTimes(2));
  });

  it('reports what a finished task did: objective, app, outcome', async () => {
    const onFinished = vi.fn();
    const tasks = createComputerTasks({ nav: vi.fn(async (op) => (op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true })), decide: vi.fn(async () => { throw new Error('409'); }), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), onFinished });
    expect(words(tasks.operate({ goal: 'start a meeting', app: 'zoom.us' }))).toMatch(/^Started on the computer in zoom.us\./);
    await vi.waitFor(() => expect(onFinished).toHaveBeenCalled());
    const [result, id] = onFinished.mock.calls[0];
    expect(result).toMatchObject({ objective: 'start a meeting', status: 'failed', outcome: expect.stringMatching(/409/) });
    expect(result.app).toBeTruthy();
    expect(id).toBe(tasks.current().get().id);
  });

  it("the operator's hand-back of the person's answer to a stuck question goes into the task, never a new task", async () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'start a meeting', app: 'zoom.us' });
    const t = tasks.current();
    void t.waitForHelp('Where should I click?');
    // The router had none of it (no routing of these words): the operator's hand-back is the answer.
    expect(await tasks.operate({ goal: 'click the orange button' })).toEqual({ text: 'Going on with that.', narrated: true });
    expect(tasks.current()).toBe(t);
    expect(t.get()).toMatchObject({ status: 'running' });
    expect(t.get().objective.text).toMatch(/The person's help: click the orange button/);
    // The same answer, handed back again a moment later: not a new task.
    expect(words(await tasks.operate({ goal: 'the orange one' }))).toMatch(/^Already going on/);
    expect(tasks.current()).toBe(t);
  });

  it("the person's stop ends the task and leaves the call", () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'start a meeting', app: 'zoom.us' });
    tasks.stop();
    expect(tasks.current().get()).toMatchObject({ status: 'stopped', note: 'Stopped by the person.' });
  });

  it('the call ending stops the task', () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'open contacts' });
    tasks.end();
    expect(tasks.current().get()).toMatchObject({ status: 'stopped', note: 'The call ended.' });
  });

  it('narrates through the call', async () => {
    const { tasks, tell } = setup(async () => call('done'));
    tasks.operate({ goal: 'open contacts' });
    await vi.waitFor(() => expect(tasks.current().get().status).toBe('done'));
    // The start is the operator's line; the narrator says the end.
    expect(tell.mock.calls[0][1]).toMatchObject({ source: 'task-state', priority: 4, silent: true });
    // The end goes through the call's arbiter as an answer (P2), its words ready to send.
    await vi.waitFor(() => expect(tell.mock.calls.at(-1)[1]).toMatchObject({ source: 'task-done', priority: 2 }));
    expect(tell.mock.calls.at(-1)[0]('')).toMatch(/that it is done/);
  });

  it('routes what the person says only while a task runs', async () => {
    const decide = vi.fn(async () => call('answer_question'));
    const { tasks } = setup(decide);
    expect(await tasks.heard('hello')).toEqual({ tool: null });
    expect(decide).not.toHaveBeenCalled();
  });

  it('a new request replaces the running task', async () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'open contacts' });
    const first = tasks.current();
    // Nothing the router took for these words (it waits a moment for them): a new task.
    await tasks.operate({ goal: 'open settings' });
    expect(first.get()).toMatchObject({ status: 'stopped', note: 'Replaced by a new request.' });
    expect(tasks.current().get().objective.text).toBe('open settings');
    expect(await tasks.operate({ goal: ' ' })).toBe('Say what to do on the computer.');
  });
});

describe("a read's items", () => {
  it('go in the result and the answer card, one line each', () => {
    const items = [{ from: 'Ana Example', gist: 'Invoice overdue' }, { from: '', gist: 'No sender' }, { from: 'Bo', gist: '' }];
    expect(itemLines(items)).toBe('Ana Example: Invoice overdue\nNo sender\nBo');
    expect(itemLines(null)).toBe('');
    const state = { objective: { text: 'read' }, observation: { app: 'Slack' }, status: 'done', note: 'Two new.', steps: [], items };
    expect(taskResult(state).items).toBe(items);
    expect(taskResult({ ...state, items: undefined })).not.toHaveProperty('items');
  });
});

describe('talking to it while it works (owner retest)', () => {
  /* A step loop that waits on each step's decision until the test lets it
     go, and an intent router (voice_intent) whose answer the test picks. */
  function working(intent) {
    const steps = [];
    const decide = vi.fn((req) => {
      if (req.purpose === 'voice_intent') return Promise.resolve(intent());
      if (req.purpose === 'objective_rewrite') return Promise.resolve({ tool_calls: [{ name: 'set_objective', arguments: { text: 'open the Work calendar', inputs: '' } }] });
      return new Promise((resolve, reject) => {
        steps.push({ req, go: resolve });
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });
    const { tasks, nav, tell } = setup(decide);
    tasks.operate({ goal: 'open my calendar', app: 'zoom.us' });
    const nextStep = async (n) => { await vi.waitFor(() => expect(steps.length).toBeGreaterThanOrEqual(n)); return steps[n - 1]; };
    return { tasks, nav, tell, decide, nextStep };
  }
  const intentCall = (name, args = {}) => ({ tool_calls: [{ id: 'i', name, arguments: args, p: 0.9 }] });

  it("a change said mid-step updates the objective, the next step uses it, and the operator's hand-back doesn't restart the task", async () => {
    const { tasks, nextStep } = working(() => intentCall('update_objective', { text: '' }));
    const first = await nextStep(1);
    expect(first.req.state.objective).toBe('open my calendar');
    const routed = await tasks.heard('actually, the Work calendar');
    await routed.rewritten;
    const running = tasks.current();
    // GPT-Live hands the same words to the operator, which asks for a task: the running one already took them.
    expect(words(await tasks.operate({ goal: 'open the Work calendar', app: 'zoom.us' }))).toMatch(/already took that change/);
    expect(tasks.current()).toBe(running);
    first.go({ ...call('press_key', { key: 'down' }), act: { frame_seq: 1, table_id: 't1', commands: [{ op: 'press', keys: ['down'] }] } });
    const second = await nextStep(2);
    expect(second.req.state.objective).toBe('open the Work calendar');
    expect(running.get().objective.version).toBe(2);
    second.go(call('done'));
    await vi.waitFor(() => expect(running.get().status).toBe('done'));
  });

  it('"Stop" ends the task at once, router or not, and drops the decision in flight (ENG-5770 overnight S5)', async () => {
    // The router would keep it going: the local stop never asks it.
    const { tasks, decide, nextStep } = working(() => intentCall('answer_question'));
    const first = await nextStep(1);
    const t = tasks.current();
    const routing = decide.mock.calls.filter(([req]) => req.purpose === 'voice_intent').length;
    // Run together with what came before it, as the transcript does.
    expect((await tasks.heard('and fill in the company too. No, stop.')).tool).toBe('stop_task');
    expect(t.get().status).toBe('stopped');
    expect(first.req.signal?.aborted).toBe(true);
    expect(decide.mock.calls.filter(([req]) => req.purpose === 'voice_intent').length).toBe(routing);
    // GPT-Live hands "stop" to the operator after it: already done, and nothing starts again.
    expect(words(await tasks.operate({ goal: 'stop', app: '' }))).not.toMatch(/Started/);
    expect(tasks.current()).toBe(t);
  });

  it('"Stop" from the transcript as it comes stops the task before the line ends; the heard line and hand-back start nothing', async () => {
    const { tasks, nextStep } = working(() => intentCall('answer_question'));
    const first = await nextStep(1);
    const t = tasks.current();
    vi.useFakeTimers();
    try {
      tasks.partial('Stop');
      await vi.advanceTimersByTimeAsync(QUICK_SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }
    expect(t.get().status).toBe('stopped');
    expect(first.req.signal?.aborted).toBe(true);
    expect((await tasks.heard('Stop.')).tool).toBeNull();
    expect(words(await tasks.operate({ goal: 'stop', app: '' }))).not.toMatch(/Started/);
    expect(tasks.current()).toBe(t);
  });

  it('a question mid-task leaves it running; the call answers it from the task state', async () => {
    const { tasks, nextStep } = working(() => intentCall('answer_question'));
    const first = await nextStep(1);
    const t = tasks.current();
    expect((await tasks.heard('how far along are you?')).tool).toBe('answer_question');
    expect(t.get()).toMatchObject({ status: 'running', objective: { text: 'open my calendar' } });
    // The operator answers it (state() is what it reads); no task starts in its place.
    expect(tasks.state()).toMatchObject({ status: 'running' });
    first.go(call('done'));
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
    expect(tasks.current()).toBe(t);
  });

  it('"stop" mid-step stops at once: the pending decision is aborted and nothing acts', async () => {
    const { tasks, nav, nextStep } = working(() => intentCall('stop_task'));
    await nextStep(1);
    const t = tasks.current();
    await tasks.heard('stop');
    expect(t.get().status).toBe('stopped');
    expect(t.signal.aborted).toBe(true);
    await new Promise((r) => { setTimeout(r, 20); });
    expect(nav.mock.calls.some((c) => c[0] === 'act_body')).toBe(false);
  });

  it("words that aren't for it change nothing, and the task goes on", async () => {
    const { tasks, nextStep, decide } = working(() => ({ tool_calls: [] }));
    const first = await nextStep(1);
    const t = tasks.current();
    expect((await tasks.heard('honey, can you grab the door?')).tool).toBeNull();
    expect(t.get()).toMatchObject({ status: 'running', objective: { text: 'open my calendar', version: 1 } });
    expect(decide.mock.calls.filter(([r]) => r.purpose === 'objective_rewrite')).toHaveLength(0);
    first.go(call('done'));
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
  });

  it('with nothing the router took, the operator can still start a task in its place', async () => {
    const { tasks, nextStep } = working(() => ({ tool_calls: [] }));
    await nextStep(1);
    const first = tasks.current();
    await tasks.heard('open Mail instead');
    await tasks.operate({ goal: 'open Mail', app: 'Mail' });
    expect(first.get()).toMatchObject({ status: 'stopped', note: 'Replaced by a new request.' });
    expect(tasks.current().get().objective.text).toBe('open Mail');
  });
});

describe('a hand-back of noise while it waits for help', () => {
  it('is no answer: the question keeps waiting', async () => {
    const decide = vi.fn().mockResolvedValue({ tool_calls: [] });
    const { tasks } = setup(decide);
    tasks.operate({ goal: 'open the channel', app: 'zoom.us' });
    const t = tasks.current();
    void t.waitForHelp("I'm stuck. Where should I go?");
    expect(words(await tasks.operate({ goal: '[tongue click' }))).toMatch(/no answer/);
    expect(t.get()).toMatchObject({ status: 'waiting_help', objective: { text: 'open the channel' } });
    expect(words(await tasks.operate({ goal: 'under Channels, at the bottom' }))).toBe('Going on with that.');
    expect(t.get().status).toBe('running');
    t.stop();
  });
});

// ENG-5836, the owner's 17:03 call: "Seems like you're in Slack right now" answered the task's question and
// nothing was said back.
// ENG-5836, the harness's "scroll down": main ran it from the transcript, and the operator still guessed
// look_at_screen and said "I can't scroll the page from here".
describe('a short command main ran from the transcript', () => {
  it("is the operator's answer: its line (or its failure), once; other words get none", async () => {
    const nav = vi.fn(async (op) => (op === 'fast_step' ? { handled: true, error: 'Cowork is in the way of that window.' } : { ok: true }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), desktopRuntime: () => true });
    await tasks.heard('Scroll down');
    expect(tasks.fastAnswer('write an email to Ana')).toBeNull();
    expect(await tasks.fastAnswer('Scroll down')).toBe("That didn't work: Cowork is in the way of that window. Say so in a few words.");
    expect(tasks.fastAnswer('Scroll down')).toBeNull();
  });
});

describe("the person's answer to the task's question", () => {
  it('is answered out loud by the task, even when GPT-Live hands nothing over', async () => {
    const decide = vi.fn(async ({ purpose }) => (purpose === 'voice_intent' ? { tool_calls: [] } : new Promise(() => {})));
    const { tasks, tell } = setup(decide);
    tasks.operate({ goal: 'open the daily stats channel', app: 'Slack' });
    const t = tasks.current();
    void t.waitForHelp("I can't find the daily stats channel in Slack. Where is it?");
    const verdict = await tasks.heard('It is under Channels, near the bottom');
    expect(verdict.tool).toBe('append_to_objective');
    const said = tell.mock.calls.find(([, item]) => item?.source === 'task-help');
    expect(said[1]).toMatchObject({ priority: 2, said: HELP_TAKEN_LINE, ack: true });
    t.stop();
  });
});

describe('which routing a hand-back is (review)', () => {
  it("an amendment and then a question: each hand-back gets its own words' routing, never the other's", async () => {
    const routes = { 'actually make it the Work calendar': 'update_objective', 'how far along are you?': 'answer_question' };
    const decide = vi.fn(async ({ purpose, state }) => {
      if (purpose === 'voice_intent') {
        const tool = routes[state.utterance];
        if (tool === 'update_objective') return { tool_calls: [{ id: 'r', name: tool, arguments: { objective: 'open the Work calendar' }, p: 0.95 }] };
        if (tool) return { tool_calls: [{ id: 'r', name: tool, arguments: {}, p: 0.95 }] };
        return { tool_calls: [] };
      }
      return new Promise(() => {});
    });
    const { tasks } = setup(decide);
    tasks.operate({ goal: 'open my calendar', app: 'zoom.us' });
    await tasks.heard('actually make it the Work calendar');
    await tasks.heard('how far along are you?');
    // The amendment's hand-back: the router took it.
    expect(words(await tasks.operate({ goal: 'open the Work calendar', app: 'zoom.us' }))).toMatch(/already took that change/);
    // The question's hand-back is not the amendment's routing (that one is used): the operator's own.
    const first = tasks.current();
    await tasks.operate({ goal: 'tell how far along the task is' });
    expect(tasks.current()).not.toBe(first);
  });

  it('a hand-back that comes before its words are routed waits for them', async () => {
    const decide = vi.fn(async ({ purpose }) => (purpose === 'voice_intent'
      ? { tool_calls: [{ id: 'r', name: 'stop_task', arguments: {}, p: 0.95 }] }
      : new Promise(() => {})));
    const { tasks } = setup(decide);
    tasks.operate({ goal: 'open my calendar', app: 'zoom.us' });
    const answer = tasks.operate({ goal: 'stop the calendar task' });
    await tasks.heard('stop the calendar task');
    expect(words(await answer)).toMatch(/stopped/);
  });
});

describe('a result that says what it did and saw (ENG-5770 owner retest)', () => {
  const state = (extra = {}) => ({
    objective: { text: 'fill the contact form in Chrome with the info from the terminal', app: 'Chrome' },
    observation: { app: 'Google Chrome', window: 'Thanks — Contact us', from: 'Contact us' },
    status: 'done', note: '',
    steps: [{ n: 1, action: 'read', target_label: 'Terminal', result: 'found name, email' }, { n: 2, action: 'type', target_label: 'Email', result: 'ok' }, { n: 3, action: 'none', target_label: '', result: 'no confident step' }],
    found: { name: 'Ada Lovelace', email: 'ada@example.com' },
    ...extra,
  });

  it('says its note, its last step and where, and how the window changed', () => {
    expect(outcomeOf(state())).toBe('Done. Last step: type "Email" (ok) in Google Chrome. The window went from "Contact us" to "Thanks — Contact us".');
    expect(outcomeOf(state({ status: 'stopped', note: "Send message? It didn't go through: the person said no.", observation: { app: 'Google Chrome', window: 'Contact us', from: 'Contact us' } })))
      .toBe('Send message? It didn\'t go through: the person said no. Last step: type "Email" (ok) in Google Chrome. The window showed "Contact us".');
    expect(outcomeOf(state({ status: 'failed', note: 'x', steps: [], observation: {} }))).toBe('x');
  });

  it('carries what a read first found', () => {
    expect(taskResult(state())).toMatchObject({ app: 'Google Chrome', steps: 2, found: { name: 'Ada Lovelace', email: 'ada@example.com' } });
    expect(taskResult(state({ found: {} }))).not.toHaveProperty('found');
  });

  it('operate_computer takes read_first, and a stuck task moves to the browser the person names', async () => {
    const nav = vi.fn(async (op) => {
      if (op === 'resolve_browser') return { app: { name: 'Google Chrome', bundle: 'com.google.Chrome' } };
      if (op === 'observe') return { observation: OBS, window_title: 'Zoom', read_ms: 30 };
      return {};
    });
    // The router has no verdict (nothing clear); the executor's steps never come back.
    const decide = vi.fn(async ({ purpose }) => (purpose === 'voice_intent' ? { tool_calls: [] } : new Promise(() => {})));
    const extract = vi.fn(() => new Promise(() => {}));
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), extract });
    const said = tasks.operate({ goal: 'fill the form with the info from the terminal', app: 'Chrome', read_first: { app: 'Terminal', what: 'the card' } });
    expect(words(said)).toMatch(/^Started on the computer \(reading Terminal first\) in Chrome\./);
    const t = tasks.current();
    expect(t.get().objective.read_first).toEqual({ app: 'Terminal', what: 'the card' });
    await vi.waitFor(() => expect(extract).toHaveBeenCalled());
    t.stop();

    tasks.operate({ goal: 'fill the form', app: 'Terminal' });
    const stuck = tasks.current();
    void stuck.waitForHelp('Can you point me to it?');
    // "To the web browser" while it waits: the router moves it (switch_to, or the line said alone).
    await tasks.heard('To the web browser');
    expect(stuck.get()).toMatchObject({ status: 'running', objective: { app: 'Google Chrome', text: 'fill the form' } });
    void stuck.waitForHelp('Can you point me to it?');
    // The objective handed back again is no answer: never joined to itself.
    expect(words(tasks.operateNow({ goal: 'fill the form' }))).toMatch(/no answer/);
    expect(stuck.get().objective.text).toBe('fill the form');
    stuck.stop();
  });
});

describe('read_first, whichever path chose the call (server #1449)', () => {
  it.each([
    [{ app: 'Terminal', what: 'the card' }, { app: 'Terminal', what: 'the card' }],
    ['{"app": "Terminal", "what": "the card"}', { app: 'Terminal', what: 'the card' }],
    ['Terminal', { app: 'Terminal', what: '' }],
    [{ app: ' ', what: 'x' }, null],
    ['', null],
    [null, null],
    [['Terminal'], null],
  ])('%j is %j', (given, taken) => expect(readFirstOf(given)).toEqual(taken));

  it('the decision path and the LLM path start the same task', async () => {
    const make = () => createComputerTasks({ nav: vi.fn(() => new Promise(() => {})), decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), extract: vi.fn() });
    const llm = make();
    llm.operate({ goal: 'fill the form', app: 'Chrome', read_first: { app: 'Terminal', what: 'the card' } });
    const decided = make();
    decided.operate({ goal: 'fill the form', app: 'Chrome', read_first: '{"app":"Terminal","what":"the card"}' });
    expect(decided.current().get().objective).toEqual(llm.current().get().objective);
    llm.end();
    decided.end();
  });
});

describe('go back to where the person was (ENG-5770 overnight)', () => {
  it.each(['go back to what I had before', 'Take me back to where I was.', 'switch back to the previous app', 'go back to the window I had before'])('"%s" asks main for the last place, never this app', async (goal) => {
    const nav = vi.fn(async (op) => (op === 'focus_back' ? { app: 'Google Chrome', window: 'GitHub', tab: 'GitHub' } : {}));
    const showApp = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), showApp });
    expect(await tasks.operateNow({ goal })).toBe('Back in Google Chrome, on GitHub. Say only that, in a few words.');
    expect(showApp).not.toHaveBeenCalled();
  });

  it('says so when there is nowhere to go back to; "go back" alone still means this app', async () => {
    const nav = vi.fn(async () => ({ error: "I don't know where you were before." }));
    const showApp = vi.fn(async () => 'Cowork is in front.');
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), showApp });
    expect(await tasks.operateNow({ goal: 'go back to what I had before' })).toMatch(/^I don't know where they were before/);
    expect(await tasks.operateNow({ goal: 'go back' })).toBe('Cowork is in front.');
  });
});

describe('go back said with no task (ENG-5770 overnight: S7 became a task stuck in Slack)', () => {
  it('goes back from the words heard, once; the operator\'s reworded hand-back only says where', async () => {
    const nav = vi.fn(async (op) => (op === 'focus_back' ? { app: 'Google Chrome', window: 'GitHub', tab: 'GitHub' } : {}));
    const decide = vi.fn();
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn() });
    expect(await tasks.heard('Go back to what I had before.')).toEqual({ tool: null });
    expect(nav.mock.calls.filter(([op]) => op === 'focus_back')).toEqual([['focus_back', {}]]);
    expect(await tasks.operateNow({ goal: 'Return to the previous app the person had open' })).toBe('Back in Google Chrome, on GitHub. Say only that, in a few words.');
    expect(nav.mock.calls.filter(([op]) => op === 'focus_back')).toHaveLength(1);
    expect(tasks.state()).toBeNull();
    expect(decide).not.toHaveBeenCalled();
  });
});

describe('one reconciliation of what the person said (ENG-5770 overnight review)', () => {
  const stepper = (intent) => {
    const steps = [];
    const decide = vi.fn((req) => {
      if (req.purpose === 'voice_intent') return Promise.resolve(intent(req.state));
      return new Promise((resolve, reject) => {
        steps.push({ req, go: resolve });
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });
    return { decide, steps };
  };
  const verdict = (name, args = {}) => ({ tool_calls: [{ id: 'i', name, arguments: args, p: 0.95 }] });

  it("a routed switch_to moves the running task, and the operator's hand-back of the same words starts nothing", async () => {
    const { decide, steps } = stepper(() => verdict('switch_to', { app: 'Slack', back: false }));
    const nav = vi.fn(async (op) => {
      if (op === 'observe') return { observation: OBS, window_title: 'Zoom', read_ms: 30 };
      if (op === 'apps') return { apps: ['zoom.us', 'Slack'] };
      return { ok: true };
    });
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), resolveApp: vi.fn(async (name) => ({ app: { name, bundle: '' } })), tell: vi.fn(() => true), endCall: vi.fn() });
    tasks.operate({ goal: 'read the latest message', app: 'zoom.us' });
    const running = tasks.current();
    await vi.waitFor(() => expect(steps.length).toBe(1));
    await tasks.heard('switch to Slack');
    expect(running.get().objective.app).toBe('Slack');
    // The router read the running apps for this utterance, and sent them.
    expect(decide.mock.calls.find(([r]) => r.purpose === 'voice_intent')[0].state.apps).toEqual(['zoom.us', 'Slack']);
    expect(await tasks.operate({ goal: 'switch to Slack', app: 'Slack' })).toEqual({ text: expect.stringMatching(/already moved there/), narrated: true });
    expect(tasks.current()).toBe(running);
    running.stop();
  });

  it('"go back" while a task runs comes off the focus history once, and the task goes there between steps', async () => {
    const { decide, steps } = stepper(() => verdict('switch_to', { app: '', back: true }));
    const nav = vi.fn(async (op, args) => {
      if (op === 'observe') return { observation: OBS, window_title: 'Zoom', read_ms: 30 };
      if (op === 'focus_back') return { app: 'Slack', window: 'general', ...(args?.take ? {} : { brought: true }) };
      return { ok: true };
    });
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn() });
    tasks.operate({ goal: 'read the latest message', app: 'zoom.us' });
    const running = tasks.current();
    await vi.waitFor(() => expect(steps.length).toBe(1));
    await tasks.heard('go back to what I had before');
    expect(running.get().objective.app).toBe('Slack');
    expect(await tasks.operate({ goal: 'go back to what I had before' })).toMatchObject({ narrated: true });
    const backs = nav.mock.calls.filter(([op]) => op === 'focus_back');
    expect(backs).toEqual([['focus_back', { take: true }]]);
    // The step in flight was only deciding: its decision is dropped, and the task brings Slack up once, itself.
    await vi.waitFor(() => expect(nav).toHaveBeenCalledWith('bring_to_front', expect.objectContaining({ name: 'Slack' })));
    expect(nav.mock.calls.filter(([op]) => op === 'bring_to_front')).toHaveLength(1);
    running.stop();
  });

  it('a new task waits for the one it replaces to finish its step: never two on the screen at once', async () => {
    vi.useFakeTimers();
    try {
      let release;
      const decide = vi.fn((req) => (req.purpose === 'voice_step' && !release
        ? new Promise((resolve) => { release = () => resolve({ tool_calls: [{ id: 'x', name: 'done', arguments: {}, p: 0.9 }] }); })
        : new Promise(() => {})));
      const nav = vi.fn(async (op) => (op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true }));
      const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn() });
      tasks.operateNow({ goal: 'open my calendar', app: 'zoom.us' });
      await vi.waitFor(() => expect(release).toBeDefined());
      const reads = () => nav.mock.calls.filter(([op]) => op === 'observe').length;
      const before = reads();
      tasks.operateNow({ goal: 'open my mail', app: 'zoom.us' });
      await vi.advanceTimersByTimeAsync(HANDOVER_MS / 2);
      // The old task's step is still out: the new one hasn't read the screen.
      expect(reads()).toBe(before);
      release();
      await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a switch while it decides (ENG-5770 overnight: a switch waited a median 3.8 s)', () => {
  it('drops the decision for the app it left and switches now; a quick "switch to Slack" moves before the router answers', async () => {
    const steps = [];
    let verdict;
    const decide = vi.fn((req) => {
      if (req.purpose === 'voice_intent') return new Promise((resolve) => { verdict = resolve; });
      return new Promise((resolve, reject) => {
        steps.push({ req, go: resolve });
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });
    const nav = vi.fn(async (op) => {
      if (op === 'observe') return { observation: OBS, window_title: 'Zoom', read_ms: 30 };
      if (op === 'apps') return { apps: ['zoom.us', 'Slack'] };
      return { ok: true };
    });
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), resolveApp: vi.fn(async (name) => ({ app: { name: /slack/i.test(name) ? 'Slack' : name, bundle: '' } })), tell: vi.fn(() => true), endCall: vi.fn() });
    tasks.operate({ goal: 'read the latest message', app: 'zoom.us' });
    const running = tasks.current();
    await vi.waitFor(() => expect(steps.length).toBe(1));
    const routed = tasks.heard('switch to Slack');
    // Before the router's verdict: the task moved, the step's decision was dropped, Slack comes up.
    await vi.waitFor(() => expect(running.get().objective.app).toBe('Slack'));
    expect(steps[0].req.signal.aborted).toBe(true);
    await vi.waitFor(() => expect(nav).toHaveBeenCalledWith('bring_to_front', expect.objectContaining({ name: 'Slack' })));
    // The verdict confirms it: the same app, no second move.
    verdict({ tool_calls: [{ id: 'i', name: 'switch_to', arguments: { app: 'Slack', back: false }, p: 0.95 }] });
    expect(await routed).toMatchObject({ tool: 'switch_to' });
    expect(running.get().objective.version).toBe(2);
    expect(nav.mock.calls.filter(([op]) => op === 'bring_to_front')).toHaveLength(1);
    running.stop();
  });
});

describe('"go back", as the person or the operator words it (live harness)', () => {
  it.each([
    'go back to what I had before',
    'Go back to the previous page or view you had open before.',
    'Take me back to where I was.',
    'switch back to the previous app',
    'Return back to the window I had open earlier.',
  ])('%s', (goal) => expect(isGoBack(goal)).toBe(true));

  it.each(['go back', 'go back to the app', 'Go back to the inbox.', 'go back one page in Chrome'])('not "%s"', (goal) => expect(isGoBack(goal)).toBe(false));
});

describe('a switch said plainly with no task going (ENG-5770 overnight: idle switch ~3.5-4 s)', () => {
  const make = () => {
    const nav = vi.fn(async (op) => (op === 'resolve_browser' ? { app: { name: 'Google Chrome', bundle: '' } } : { ok: true }));
    const resolveApp = vi.fn(async (name) => ({ app: { name: /slack/i.test(name) ? 'Slack' : /notes/i.test(name) ? 'Notes' : name, bundle: '' } }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), resolveApp, tell: vi.fn(() => true), endCall: vi.fn() });
    return { nav, tasks };
  };
  const fronts = (nav) => nav.mock.calls.filter(([op]) => op === 'bring_to_front').map(([, a]) => a.name);

  it('brings the app up from the transcript as it comes, once, and the heard line changes nothing more', async () => {
    vi.useFakeTimers();
    try {
      const { nav, tasks } = make();
      tasks.partial('Go to');
      tasks.partial('Go to Slack');
      await vi.advanceTimersByTimeAsync(QUICK_SETTLE_MS - 1);
      expect(fronts(nav)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(fronts(nav)).toEqual(['Slack']);
      expect(await tasks.heard('Go to Slack.')).toEqual({ tool: null });
      expect(fronts(nav)).toEqual(['Slack']);
      // Said again later: a new request.
      await vi.advanceTimersByTimeAsync(MOVE_AGAIN_MS);
      await tasks.heard('Go to Slack.');
      expect(fronts(nav)).toEqual(['Slack', 'Slack']);
      expect(tasks.current()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // ENG-5836, the owner's 17:56 call: "Okay, go to Slack" then "Okay, go to Slack, go to the daily…" moved twice.
  it('the same app as the words grow is one move, not two', async () => {
    vi.useFakeTimers();
    try {
      const { nav, tasks } = make();
      tasks.partial('Okay, go to Slack');
      await vi.advanceTimersByTimeAsync(QUICK_SETTLE_MS);
      tasks.partial('Okay, go to Slack, go');
      await vi.advanceTimersByTimeAsync(QUICK_SETTLE_MS);
      expect(fronts(nav)).toEqual(['Slack']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('"Actually, no. Show me my Chrome tabs" brings Chrome up even when GPT-Live hands nothing over (overnight S2)', async () => {
    const { nav, tasks } = make();
    await tasks.heard('Open Finder.');
    await tasks.heard('Actually, no. Show me my Chrome tabs');
    expect(fronts(nav)).toEqual(['Finder', 'Chrome']);
  });

  it('the last app said wins: an older request\'s open_app for another app is told it moved on', async () => {
    const { tasks } = make();
    const asked = Date.now();
    expect(tasks.movedSince(asked, 'Google Chrome')).toBe('');
    await tasks.heard('Actually, back to Terminal.');
    expect(tasks.movedSince(asked, 'Google Chrome')).toBe('Terminal');
    expect(tasks.movedSince(asked, 'Terminal')).toBe('');
    // A round that began after the move is the newer word.
    expect(tasks.movedSince(Date.now() + 1, 'Google Chrome')).toBe('');
  });

  it('only one app named plainly: never two, a long line, this app, or a place inside an app', async () => {
    const { nav, tasks } = make();
    await tasks.heard('go to the browser');
    expect(fronts(nav)).toEqual(['Google Chrome']);
    for (const said of ['open Slack and then Notes', 'go to Slack, read the latest message from the design channel and tell me', 'open Cowork', 'go to settings']) await tasks.heard(said);
    expect(fronts(nav)).toEqual(['Google Chrome']);
  });
});

describe('GPT-Live inputs (ENG-5822 owner retest: 400 bad_state)', () => {
  it('names with a space or a dot reach /voice/decide as valid names', async () => {
    const decide = vi.fn().mockResolvedValue(call('done'));
    const { tasks } = setup(decide);
    tasks.operate({ goal: 'tail the log in the terminal', inputs: { 'terminal session': 'x', 'log.file': 'y' } });
    await vi.waitFor(() => expect(decide.mock.calls.some(([r]) => r.purpose === 'voice_step')).toBe(true));
    const [step] = decide.mock.calls.find(([r]) => r.purpose === 'voice_step');
    expect(step.state.inputs).toEqual(['terminal_session', 'log_file']);
    expect(step.state.inputs.every((n) => /^[A-Za-z0-9_-]{1,40}$/.test(n))).toBe(true);
    tasks.stop();
  });
});

describe('desktops (ENG-5822 owner retest: "not capable of switching between desktops")', () => {
  it('knows a request only about desktops, and nothing else', () => {
    expect(desktopAsk('go to my other desktop')).toEqual({ other: true });
    expect(desktopAsk('Switch to desktop 2.')).toEqual({ index: 2 });
    expect(desktopAsk('take me to desktop two')).toEqual({ index: 2 });
    expect(desktopAsk('go to the second desktop')).toEqual({ index: 2 });
    expect(desktopAsk('next desktop please')).toBeNull();
    expect(desktopAsk('move to the next space')).toEqual({ step: 1 });
    expect(desktopAsk('okay, go back to the previous desktop')).toEqual({ step: -1 });
    expect(desktopAsk('scan my desktops')).toEqual({ scan: true });
    expect(desktopAsk('check all my other desktops')).toEqual({ scan: true });
    expect(desktopAsk("what's on my desktops?")).toEqual({ scan: true });
    // A task that happens to name a desktop is a task.
    expect(desktopAsk('read my Terminal on the other desktop')).toBeNull();
    expect(desktopAsk('go to the other desktop and read the terminal')).toBeNull();
    expect(desktopAsk('open the desktop folder')).toBeNull();
  });

  it('says where it went, what is on each desktop after a scan, or why it could not', () => {
    expect(desktopLine({ desktop: 'Desktop 2', front: 'Terminal' })).toBe('On Desktop 2 now, Terminal in front. Say only that, in a few words.');
    expect(desktopLine({ error: 'There is only one desktop.' })).toMatch(/^There is only one desktop\. Say so/);
    expect(desktopLine(null)).toMatch(/couldn't switch desktops/);
    const scan = desktopLine({ back: true, desktops: [
      { desktop: 'Desktop 1', current: true, windows: ['Google Chrome: Docs'], front: 'Google Chrome: Docs', lines: [] },
      { desktop: 'Desktop 2', windows: ['Terminal: build'], front: 'Terminal: build', lines: ['ok', 'done'] },
      { desktop: 'Desktop 3', reached: false },
    ] });
    expect(scan).toContain('Desktop 1 (where they are): Google Chrome: Docs');
    expect(scan).toContain('showing "ok / done"');
    expect(scan).toContain("Desktop 3: couldn't get there");
    expect(scan).toContain('and back where they were');
  });

  it('a desktop request heard with no task moves at once; a scan says one short line first, and the hand-back says what it found', async () => {
    const nav = vi.fn(async (op) => (op === 'desktop' ? { desktop: 'Desktop 2', front: 'Terminal' } : { error: 'no' }));
    const tell = vi.fn(() => true);
    const decide = vi.fn();
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell, endCall: vi.fn() });
    await tasks.heard('go to my other desktop');
    expect(nav).toHaveBeenCalledWith('desktop', { other: true });
    // The operator's operate_computer for the same words: no second move, no task.
    expect(await tasks.operate({ goal: 'Switch to the other desktop.' })).toBe('On Desktop 2 now, Terminal in front. Say only that, in a few words.');
    expect(nav.mock.calls.filter(([op]) => op === 'desktop')).toHaveLength(1);
    expect(decide).not.toHaveBeenCalled();
    const fresh = createComputerTasks({ nav, decide, openApp: vi.fn(), tell, endCall: vi.fn() });
    await fresh.operate({ goal: 'scan my desktops' });
    expect(nav).toHaveBeenLastCalledWith('desktop', { scan: true });
    expect(tell.mock.calls.at(-1)[0]).toContain(SCAN_LINE);
  });

  it('a task that went to another desktop to read comes back after; one to bring it up stays', async () => {
    const run = async (goal, went = { went: true, from: 1, to: 2, ms: 300 }) => {
      const nav = vi.fn(async (op) => {
        if (op === 'go_to_window') return went;
        if (op === 'observe') return { observation: OBS, window_title: 'Zoom', read_ms: 30 };
        return { ok: true };
      });
      const tasks = createComputerTasks({ nav, decide: vi.fn().mockResolvedValue(call('done')), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn() });
      tasks.operate({ goal, app: 'Terminal' });
      await vi.waitFor(() => expect(tasks.state()).toBeNull());
      await new Promise((r) => { setTimeout(r, 0); });
      return nav.mock.calls.filter(([op]) => op === 'desktop').map(([, a]) => a);
    };
    expect(await run('read my Terminal on the other desktop')).toEqual([{ to: 1 }]);
    // By the Space's id when main gives it: the numbers move as macOS rearranges Spaces.
    expect(await run('read my Terminal on the other desktop', { went: true, from: 1, from_space: 3, to: 2 })).toEqual([{ space: 3 }]);
    expect(await run('bring up my Terminal from the other desktop')).toEqual([]);
  });
});

/* Owner retest: "bring up my terminal, it should bring it up, and then stay there so I can continue
   giving instructions"; "or go to my browser and then I can give instructions". Each path that can
   bring an app up: it comes up, and nothing switches back or puts Cowork in front after. */
describe('"bring up my X": it comes up and stays, on every path', () => {
  const resolveApp = vi.fn(async (name) => ({ app: { name: /term/i.test(name) ? 'Terminal' : name } }));
  function make({ decide = vi.fn().mockResolvedValue(call('done')), front = { app: { name: 'Terminal', bundle: 'com.apple.Terminal' } }, went = { went: false } } = {}) {
    const nav = vi.fn(async (op) => {
      if (op === 'bring_to_front') return front;
      if (op === 'resolve_browser') return { app: { name: 'Google Chrome' } };
      if (op === 'go_to_window') return went;
      if (op === 'observe') return { observation: OBS, window_title: 'Zoom', read_ms: 30 };
      return { ok: true };
    });
    const showApp = vi.fn();
    const openApp = vi.fn(async () => 'Opened.');
    const extract = vi.fn(async () => ({ found: { link: 'https://example.test/x' }, missing: [] }));
    const tasks = createComputerTasks({ nav, decide, openApp, resolveApp, tell: vi.fn(() => true), endCall: vi.fn(), showApp, extract });
    const moves = () => nav.mock.calls.filter(([op]) => op === 'desktop' || op === 'focus_back');
    return { tasks, nav, showApp, openApp, decide, moves };
  }
  const settle = () => new Promise((r) => { setTimeout(r, 0); });

  it('the idle quick switch: main raises the window the words mean, and nothing comes back', async () => {
    const { tasks, nav, showApp, moves } = make();
    await tasks.heard('bring up my terminal');
    await settle();
    expect(nav).toHaveBeenCalledWith('bring_to_front', { name: 'Terminal', words: 'bring up my terminal' });
    expect(moves()).toEqual([]);
    expect(showApp).not.toHaveBeenCalled();
  });

  it("operate_computer's \"bring up my terminal\": no task, one short line, the call goes on", async () => {
    const { tasks, nav, showApp, decide, moves } = make();
    const said = await tasks.operate({ goal: 'Bring up my terminal', app: 'Terminal' });
    expect(said).toMatch(/^Terminal's up\. Say only that/);
    expect(nav).toHaveBeenCalledWith('bring_to_front', { name: 'Terminal', words: 'Bring up my terminal' });
    expect(decide).not.toHaveBeenCalled();
    expect(tasks.current()).toBeNull();
    expect(moves()).toEqual([]);
    expect(showApp).not.toHaveBeenCalled();
    // After the quick switch brought it up, the hand-back only says so: no second move.
    const again = make();
    await again.tasks.heard('show me my terminal');
    await settle();
    expect(await again.tasks.operate({ goal: 'Show me my terminal' })).toMatch(/^Terminal's up/);
    expect(again.nav.mock.calls.filter(([op]) => op === 'bring_to_front')).toHaveLength(1);
  });

  it("one that can't come up says why, and still leaves Cowork where it is", async () => {
    const { tasks, showApp } = make({ front: { error: "Terminal didn't come to the front.", not_front: true } });
    expect(await tasks.operate({ goal: 'go to my terminal' })).toMatch(/^I couldn't bring up Terminal: Terminal didn't come to the front\./);
    expect(showApp).not.toHaveBeenCalled();
  });

  it("the operator's open_app: raised by main and it stays; open_app only where main can't", async () => {
    const { tasks, nav, openApp } = make();
    expect(await tasks.openApp('Terminal')).toMatch(/^Terminal's up/);
    expect(nav).toHaveBeenCalledWith('bring_to_front', { name: 'Terminal' });
    expect(openApp).not.toHaveBeenCalled();
    expect(tasks.movedSince(0, 'Slack')).toBe('Terminal');
    // "My browser": the one they use.
    expect(await tasks.openApp('my browser')).toMatch(/^Terminal's up/);
    expect(nav).toHaveBeenCalledWith('resolve_browser', {});
    expect(nav).toHaveBeenLastCalledWith('bring_to_front', { name: 'Google Chrome' });
    const off = make({ front: { error: 'Computer control is off.' } });
    expect(await off.tasks.openApp('Terminal')).toBe('Opened.');
    expect(off.openApp).toHaveBeenCalledWith('Terminal');
  });

  it('"go to my browser", then an instruction: the browser used last comes up, and the task acts there, with no way back nor Cowork after', async () => {
    const { tasks, nav, showApp, decide, moves } = make({ front: { app: { name: 'Google Chrome', bundle: 'com.google.Chrome' } } });
    expect(await tasks.operate({ goal: 'go to my browser' })).toMatch(/^Google Chrome's up/);
    expect(nav).toHaveBeenCalledWith('resolve_browser', {});
    expect(nav).toHaveBeenCalledWith('bring_to_front', { name: 'Google Chrome', words: 'go to my browser' });
    expect(decide).not.toHaveBeenCalled();
    tasks.operate({ goal: 'search for flights to Lisbon', app: 'Google Chrome' });
    await vi.waitFor(() => expect(tasks.state()).toBeNull());
    await settle();
    expect(decide).toHaveBeenCalled();
    expect(moves()).toEqual([]);
    expect(showApp).not.toHaveBeenCalled();
  });

  it("the router's switch_to: the task moves there, and it ends there, even after a read on another desktop", async () => {
    let release;
    const decide = vi.fn(async ({ purpose }) => {
      if (purpose === 'voice_intent') return { tool_calls: [{ id: 'r', name: 'switch_to', arguments: { app: 'Terminal' }, p: 0.95 }] };
      if (!release) await new Promise((r) => { release = r; });
      return call('done');
    });
    const { tasks, showApp, moves } = make({ decide, went: { went: true, from: 1, from_space: 3, to: 2 } });
    tasks.operate({ goal: 'check my mail for the invoice', app: 'Mail' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect((await tasks.heard('no, go to my terminal'))?.tool).toBe('switch_to');
    expect(tasks.current().get().objective.app).toBe('Terminal');
    release();
    await vi.waitFor(() => expect(tasks.state()).toBeNull());
    await settle();
    expect(moves()).toEqual([]);
    expect(showApp).not.toHaveBeenCalled();
  });

  it('read_first under a bring-up stays; only an explicit read goes back, and then Cowork shows the result', async () => {
    const up = make({ went: { went: true, from: 1, from_space: 3, to: 2 } });
    up.tasks.operate({ goal: 'switch to Terminal and paste the link from Chrome', app: 'Terminal', read_first: { app: 'Google Chrome', what: 'the link' } });
    await vi.waitFor(() => expect(up.tasks.state()).toBeNull());
    await settle();
    expect(up.moves()).toEqual([]);
    expect(up.showApp).not.toHaveBeenCalled();
    const read = make({ went: { went: true, from: 1, from_space: 3, to: 2 } });
    read.tasks.operate({ goal: 'read my terminal on the other desktop', app: 'Terminal' });
    await vi.waitFor(() => expect(read.tasks.state()).toBeNull());
    await settle();
    expect(read.moves().map(([, a]) => a)).toEqual([{ space: 3 }]);
    await vi.waitFor(() => expect(read.showApp).toHaveBeenCalled());
  });
});

/* Owner request B/C: where the person was looking as they asked goes on the task; the words they
   said, with times, go to main to pair with what they pointed at. */
describe('attention on the task', () => {
  function make(took) {
    const nav = vi.fn(async (op) => {
      if (op === 'attention') return took;
      if (op === 'observe') return { observation: OBS, window_title: 'form', read_ms: 30 };
      return { ok: true };
    });
    const decide = vi.fn().mockResolvedValue(call('done'));
    const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn() });
    return { tasks, nav, decide };
  }

  it('"type Lighthouse here": the line leads the steps, their app and selection are the task\'s, the frame goes once', async () => {
    const { tasks, nav, decide } = make({ line: 'While saying it the person was looking at Google Chrome, the pointer over the textfield "Company".', app: 'Google Chrome', deictic: true, selection: 'Acme', image: 'QUJD', pointed: [] });
    tasks.partial('type Lighthouse');
    await tasks.heard('type Lighthouse here');
    tasks.operate({ goal: 'type Lighthouse here', inputs: { text: 'Lighthouse' } });
    await vi.waitFor(() => expect(decide).toHaveBeenCalled());
    const took = nav.mock.calls.find(([op]) => op === 'attention')[1];
    expect(took).toMatchObject({ op: 'take', words: 'type Lighthouse here' });
    expect(took.said.map((w) => w.text)).toEqual(['type Lighthouse', 'type Lighthouse here']);
    const [{ state, images }] = decide.mock.calls[0];
    expect(state.last_steps[0]).toMatch(/^Attention: While saying it the person was looking at Google Chrome/);
    expect(images).toEqual(['data:image/jpeg;base64,QUJD']);
    await vi.waitFor(() => expect(tasks.state()).toBeNull());
    const t = tasks.current().get();
    expect(t.objective.app).toBe('Google Chrome');
    expect(t.objective.inputs).toMatchObject({ text: 'Lighthouse', selection: 'Acme' });
  });

  it('words that name their app, or point nowhere, keep it; with no attention at all the task runs as before', async () => {
    const named = make({ line: 'While saying it the person was looking at Notes.', app: 'Notes', deictic: false, pointed: [] });
    named.tasks.operate({ goal: 'go to my terminal and type ls', app: 'Terminal', inputs: { command: 'ls' } });
    await vi.waitFor(() => expect(named.decide).toHaveBeenCalled());
    expect(named.tasks.current().get().objective).toMatchObject({ app: 'Terminal', inputs: { command: 'ls' } });
    expect(named.decide.mock.calls[0][0].images).toBeUndefined();
    const none = make({ none: true });
    none.tasks.operate({ goal: 'turn on dark mode', app: 'System Settings' });
    await vi.waitFor(() => expect(none.decide).toHaveBeenCalled());
    expect(none.decide.mock.calls[0][0].state.last_steps.some((l) => l.startsWith('Attention'))).toBe(false);
  });
});

// W1 (ENG-5836, the owner's 03:43 smoke test: "move the widget to the desktop" went to the planner, stuck in Chrome).
describe('a widget request handed over as operate_computer', () => {
  const make = (widget) => {
    const nav = vi.fn(async (op) => (op === 'widget_op' ? widget : op === 'plan_given' ? { given: { stage: { app: 'Google Chrome', elements: [] } } } : { ok: true }));
    const plan = vi.fn(async () => ({ actions: [], said: 'x' }));
    const reopenWidget = vi.fn(async () => ({ card_id: 'c' }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, reopenWidget });
    return { tasks, nav, plan, reopenWidget };
  };
  it("goes to main's widget commands, never the planner", async () => {
    const { tasks, nav, plan } = make({ handled: true, ok: true, kind: 'widget.move', line: 'The widget stays on this desktop now.' });
    expect(await tasks.operate({ goal: 'Move the Acme stock performance widget to the desktop', app: 'Google Chrome' })).toBe('The widget stays on this desktop now. Say so in a few words.');
    expect(nav).toHaveBeenCalledWith('widget_op', { text: 'Move the Acme stock performance widget to the desktop' });
    expect(plan).not.toHaveBeenCalled();
  });
  it("one none shown this run: the call's work's widget floated again; never Cowork", async () => {
    const { tasks, reopenWidget, plan } = make({ handled: false, reopen: { name: 'performance' } });
    expect(await tasks.operate({ goal: 'open the widget about this performance again' })).toMatch(/^The widget's back on screen/);
    expect(reopenWidget).toHaveBeenCalledWith('performance');
    expect(plan).not.toHaveBeenCalled();
  });
  it('new work with a chart in it goes on as before', async () => {
    const { tasks, plan } = make({ handled: false });
    await tasks.operate({ goal: 'make a chart in Google Sheets of column B', app: 'Google Sheets' });
    await vi.waitFor(() => expect(plan).toHaveBeenCalled());
  });
});

describe('words that steer toward the question asked (smoke test 2, simple mode)', () => {
  it('are elaborations: where to look, that this is the place; a new question is not', async () => {
    const { isElaboration } = await import('./computerTasks');
    for (const t of ['Yes, if you scroll down', 'scroll up a bit', "No, that's where I wanted. So, compare them", 'keep going', 'you can scroll down', 'It is above that']) expect([t, isElaboration(t)]).toEqual([t, true]);
    for (const t of ["What's the weather", 'Open Notes', "Tell me about today's performance"]) expect([t, isElaboration(t)]).toEqual([t, false]);
  });
});
