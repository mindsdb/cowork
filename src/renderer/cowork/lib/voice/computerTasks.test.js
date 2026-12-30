import { describe, expect, it, vi } from 'vitest';
import { MOVE_AGAIN_MS, QUICK_SETTLE_MS, SCAN_LINE, createComputerTasks, desktopAsk, isGoBack, isOwnApp } from './computerTasks';

// The step loop, idle: these tests are about what runs before a request reaches it (stepLoop.test.js covers the loop).
const fakeLoop = () => ({
  run: vi.fn(async () => 'Done.'), correct: vi.fn(), answer: vi.fn(), stop: vi.fn(), reset: vi.fn(), noteHeard: vi.fn(),
  parked: () => null, running: () => false, open: () => false, status: () => null,
});
// computerTasks as the app makes it: the step loop is always there.
const createTasks = (deps) => createComputerTasks({ stepLoop: fakeLoop(), ...deps });

describe('createComputerTasks', () => {
  // ENG-5836: Anton's desktop tool's `do` runs as background work; a heard stop or Anton's cancel ends it.
  it("Anton's do runs on the background lane, answers the contract's reply, and stops on a heard stop or a cancel", async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'app.open', args: { app: 'Slack' } }] }).mockResolvedValueOnce({ actions: [] });
    const onStop = vi.fn();
    const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => true, plan, onStop });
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
      const tasks = createTasks({ nav, openApp: vi.fn(), tell, desktopRuntime: () => true, plan: steps() });
      expect(await tasks.antonDo(request)).toEqual({ ok: true, result: { result: `Done: ${request.request}. Signups rose 12% last week.`, changed: ['2 steps ran on the screen'], lane: 'background' } });
      expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ background: true, consented: false, anton: true }));
      expect(tell).not.toHaveBeenCalled();
    });

    it('during a call: the same work and the same answer to Anton', async () => {
      const nav = lane();
      const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => true, plan: steps(), callSince: () => Date.now() - 5000 });
      expect(await tasks.antonDo(request)).toMatchObject({ ok: true, result: { result: `Done: ${request.request}. Signups rose 12% last week.` } });
    });

    // "Ask before Anton uses the screen" on and the person says no on main's pill: main ends it as their stop.
    it('a no on main\'s pill (the switch on): nothing on the screen, and Anton hears the person stopped it', async () => {
      const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack' }, windows: [] } } : op === 'run_actions' ? { results: [], stopped: true, declined: true } : { ok: true }));
      const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(), desktopRuntime: () => true, plan: steps() });
      expect(await tasks.antonDo(request)).toEqual({ ok: false, error: { code: 'stopped', message: 'Stopped by the person.' } });
    });

    it('while the person types: nothing on the screen, and Anton hears they are busy', async () => {
      const nav = lane({ typing: true });
      const log = vi.fn();
      const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(), desktopRuntime: () => true, plan: steps(), log });
      expect(await tasks.antonDo(request)).toEqual({ ok: false, error: { code: 'busy_typing', message: 'The person is using the screen.' } });
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ intent: 'anton_do', done: false, why: 'busy' }));
    });

    it('a stop mid-do (spoken, or a new epoch) ends it before its next step', async () => {
      const nav = lane();
      let release;
      const plan = vi.fn(() => new Promise((r) => { release = r; }));
      const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => true, plan, onStop: vi.fn() });
      const going = tasks.antonDo(request);
      await vi.waitFor(() => expect(plan).toHaveBeenCalled());
      expect((await tasks.heard('stop')).tool).toBe('stop_task');
      release({ actions: [{ id: 'a1', kind: 'key.press' }] });
      expect(await going).toEqual({ ok: false, error: { code: 'stopped', message: 'Stopped by the person.' } });
      expect(nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
    });
  });

  it("Anton's do where main's runtime isn't (the web, an older shell): no_desktop, nothing run", async () => {
    const nav = vi.fn(async () => ({ ok: true }));
    const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(), desktopRuntime: () => false, plan: vi.fn() });
    expect((await tasks.antonDo({ id: 'd-1', request: 'open Slack' })).error.code).toBe('no_desktop');
    expect(nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
  });

  // ENG-5836 P3: the server's planner first, on the desktop; the step task when it can't serve the goal.
  // ENG-5836: an escalate in any round of the v2 plan loop: one consult (the window's picture and what was tried),
  // then one question to the person. The plan loop keeps the request (the owner's 18:33 call): the step task never starts.
  // The owner's heads-up: a request going the slow way, with nothing said for it yet, gets one short line.
  // ENG-5836 request groups: an ask while a group runs goes to the server's route with the groups; an
  // independent one waits; when the group ends "Next: X, or something else?" is asked once; a yes starts it.
  // ENG-5836 v2 stop: blind-2 found stops with words around them routed wrong on the server. The client's
  // own match runs on the partial transcript first and kills every lane; the server's route can't undo it.
  it("each stop kills every lane, partial or heard; nothing else does", async () => {
    const stops = ['Stop.', 'stop', 'No, stop it.', 'Okay, cancel that', 'never mind', 'Fill the form. Stop!', 'wait, stop now', 'Para.', 'arrête', 'Hör auf', 'やめて', '그만', '停止', 'Enough.'];
    const notStops = ['stop the timer', "don't stop", 'Stop. Then open Slack', 'cancel my meeting', 'that is not enough', 'Go to Slack.'];
    const make = () => {
      const nav = vi.fn(async (op) => (op === 'fast_step' ? { handled: false } : { ok: true }));
      return { nav, tasks: createTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => true, plan: vi.fn() }) };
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
  // ENG-5836 P2: main's fast path, on the desktop.
  it('on the desktop, a short command heard runs in main now and its line is the hand-back\'s answer; on the web, nothing changes', async () => {
    const answers = { fast_step: { handled: true, ok: true, kind: 'window.minimize', line: 'Minimized it.' } };
    const nav = vi.fn(async (op) => answers[op] ?? { ok: true });
    const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => true });
    expect(await tasks.heard('minimize this')).toEqual({ tool: null });
    expect(nav).toHaveBeenCalledWith('fast_step', { text: 'minimize this' });
    expect(await tasks.fastAnswer('Minimize this')).toBe('Minimized it. Say only that, in a few words.');
    // Not a command main takes: the usual way (no fast step remembered for the hand-back).
    answers.fast_step = { handled: false };
    expect(await tasks.heard('hello there')).toEqual({ tool: null });
    const off = vi.fn(async () => ({ ok: true }));
    const old = createTasks({ nav: off, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => false });
    await old.heard('minimize this');
    expect(off.mock.calls.some((c) => c[0] === 'fast_step')).toBe(false);
  });

  it('"Can you open the widget again" (the owner\'s 22:07 call): no widget shown this run in main, so the call\'s own work\'s widget floats again', async () => {
    const nav = vi.fn(async (op) => (op === 'fast_step' ? { handled: false, reopen: { name: '' } } : { ok: true }));
    const reopenWidget = vi.fn(async () => ({ card_id: 't1:/w/weekly.html', title: 'Weekly numbers' }));
    const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => true, reopenWidget });
    expect(await tasks.heard('Can you open the widget again')).toEqual({ tool: null });
    expect(reopenWidget).toHaveBeenCalledWith('');
    // None to show: the operator answers as before.
    reopenWidget.mockResolvedValueOnce(null);
    expect(await tasks.heard('show me the chart again')).toEqual({ tool: null });
    expect(tasks.fastAnswer('show me the chart again')).toBeNull();
  });

  it.each([
    ['open Cowork', ''], ['open MindsHub', ''], ['do it', 'Cowork'],
  ])('%j (app %j) brings this app to the front through main, never a task on the helper', async (goal, app) => {
    const nav = vi.fn();
    const showApp = vi.fn(async () => 'MindsHub Cowork is in front.');
    const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(), showApp });
    await expect(tasks.operate({ goal, app })).resolves.toBe('MindsHub Cowork is in front.');
    expect(showApp).toHaveBeenCalledTimes(1);
    expect(nav).not.toHaveBeenCalled();
  });

  it('knows what a person calls this app', () => {
    for (const name of ['Cowork', 'MindsHub Cowork', 'the app', 'Anton', 'Cowork.app']) expect(isOwnApp(name)).toBe(true);
    for (const name of ['Zoom', 'Notes', 'coworking space', '']) expect(isOwnApp(name)).toBe(false);
  });

});

// ENG-5836, the harness's "scroll down": main ran it from the transcript, and the operator still guessed
// look_at_screen and said "I can't scroll the page from here".
describe('a short command main ran from the transcript', () => {
  it("is the operator's answer: its line (or its failure), once; other words get none", async () => {
    const nav = vi.fn(async (op) => (op === 'fast_step' ? { handled: true, error: 'Cowork is in the way of that window.' } : { ok: true }));
    const tasks = createTasks({ nav, openApp: vi.fn(), tell: vi.fn(), desktopRuntime: () => true });
    await tasks.heard('Scroll down');
    expect(tasks.fastAnswer('write an email to Ana')).toBeNull();
    expect(await tasks.fastAnswer('Scroll down')).toBe("That didn't work: Cowork is in the way of that window. Say so in a few words.");
    expect(tasks.fastAnswer('Scroll down')).toBeNull();
  });
});

describe('go back said (ENG-5770 overnight: S7 became a task stuck in Slack)', () => {
  it('goes back from the words heard, once, and starts no run', async () => {
    const nav = vi.fn(async (op) => (op === 'focus_back' ? { app: 'Google Chrome', window: 'GitHub', tab: 'GitHub' } : {}));
    const stepLoop = fakeLoop();
    const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop });
    expect(await tasks.heard('Go back to what I had before.')).toEqual({ tool: null });
    expect(nav.mock.calls.filter(([op]) => op === 'focus_back')).toEqual([['focus_back', {}]]);
    expect(stepLoop.run).not.toHaveBeenCalled();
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
    const tasks = createTasks({ nav, openApp: vi.fn(), resolveApp, tell: vi.fn(() => true) });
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

  it('a desktop request heard moves at once; a scan says one short line first', async () => {
    const nav = vi.fn(async (op) => (op === 'desktop' ? { desktop: 'Desktop 2', front: 'Terminal' } : { error: 'no' }));
    const tell = vi.fn(() => true);
    const tasks = createTasks({ nav, openApp: vi.fn(), tell });
    await tasks.heard('go to my other desktop');
    expect(nav).toHaveBeenCalledWith('desktop', { other: true });
    expect(nav.mock.calls.filter(([op]) => op === 'desktop')).toHaveLength(1);
    const fresh = createTasks({ nav, openApp: vi.fn(), tell });
    await fresh.heard('scan my desktops');
    expect(nav).toHaveBeenLastCalledWith('desktop', { scan: true });
    expect(tell.mock.calls.at(-1)[0]).toContain(SCAN_LINE);
  });

});

/* Owner retest: "bring up my terminal, it should bring it up, and then stay there so I can continue
   giving instructions"; "or go to my browser and then I can give instructions". Each path that can
   bring an app up: it comes up, and nothing switches back or puts Cowork in front after. */
describe('"bring up my X": it comes up and stays, on every path', () => {
  const resolveApp = vi.fn(async (name) => ({ app: { name: /term/i.test(name) ? 'Terminal' : name } }));
  function make({ front = { app: { name: 'Terminal', bundle: 'com.apple.Terminal' } } } = {}) {
    const nav = vi.fn(async (op) => {
      if (op === 'bring_to_front') return front;
      if (op === 'resolve_browser') return { app: { name: 'Google Chrome' } };
      return { ok: true };
    });
    const showApp = vi.fn();
    const openApp = vi.fn(async () => 'Opened.');
    const tasks = createTasks({ nav, openApp, resolveApp, tell: vi.fn(() => true), showApp });
    const moves = () => nav.mock.calls.filter(([op]) => op === 'desktop' || op === 'focus_back');
    return { tasks, nav, showApp, openApp, moves };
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

});

// W1 (ENG-5836, the owner's 03:43 smoke test: "move the widget to the desktop" went to the planner, stuck in Chrome).
describe('a widget request handed over as operate_computer', () => {
  const make = (widget) => {
    const nav = vi.fn(async (op) => (op === 'widget_op' ? widget : op === 'plan_given' ? { given: { stage: { app: 'Google Chrome', elements: [] } } } : { ok: true }));
    const plan = vi.fn(async () => ({ actions: [], said: 'x' }));
    const reopenWidget = vi.fn(async () => ({ card_id: 'c' }));
    const stepLoop = fakeLoop();
    const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), desktopRuntime: () => true, plan, reopenWidget, stepLoop });
    return { tasks, nav, plan, reopenWidget, stepLoop };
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
  it('new work with a chart in it is a run of the step loop', async () => {
    const { tasks, stepLoop } = make({ handled: false });
    await tasks.operate({ goal: 'make a chart in Google Sheets of column B', app: 'Google Sheets' });
    expect(stepLoop.run).toHaveBeenCalledWith('make a chart in Google Sheets of column B', expect.objectContaining({ app: 'Google Sheets' }));
  });
});

describe('words that steer toward the question asked (smoke test 2)', () => {
  it('are elaborations: where to look, that this is the place; a new question is not', async () => {
    const { isElaboration } = await import('./computerTasks');
    for (const t of ['Yes, if you scroll down', 'scroll up a bit', "No, that's where I wanted. So, compare them", 'keep going', 'you can scroll down', 'It is above that']) expect([t, isElaboration(t)]).toEqual([t, true]);
    for (const t of ["What's the weather", 'Open Notes', "Tell me about today's performance"]) expect([t, isElaboration(t)]).toEqual([t, false]);
  });
});
