import { describe, expect, it, vi } from 'vitest';
import { appAsked, appsAsked, asksWhatWasDone, confirmAnswer, contradictsDone, helpAnswer, moveToApp, parseInputs, routeIntent, saysNo, saysStop } from './intent';
import { createTaskState } from './taskState';

const call = (name, args = {}, p = 0.95) => ({ tool_calls: [{ id: 'x', name, arguments: args, p }], model: 'jev', ms: 200 });
const task = () => createTaskState({ text: 'start a Zoom call with Ana', inputs: { contact: 'Ana' }, app: 'zoom.us' });

describe('parseInputs', () => {
  it('reads name=value pairs', () => {
    expect(parseInputs('contact=Bo Li; date = Friday ;bad; =x')).toEqual({ contact: 'Bo Li', date: 'Friday' });
    expect(parseInputs('')).toEqual({});
  });
});

describe('routeIntent', () => {
  it('routes nothing without a running task', async () => {
    const decide = vi.fn();
    const t = task();
    t.finish('done');
    expect(await routeIntent({ utterance: 'stop', task: t }, { decide })).toEqual({ tool: null });
    expect(decide).not.toHaveBeenCalled();
  });

  it('sends the utterance, the few before it and the task, compact', async () => {
    const decide = vi.fn(async () => call('answer_question'));
    const t = task();
    expect(await routeIntent({ utterance: 'how is it going?', recent: ['a', 'b', 'c', 'd', 'e'], task: t }, { decide })).toMatchObject({ tool: 'answer_question' });
    const sent = decide.mock.calls[0][0];
    const { state, purpose } = sent;
    // The server holds the intent tools: none are sent.
    expect(purpose).toBe('voice_intent');
    expect(sent).not.toHaveProperty('tools');
    expect(state.utterance).toBe('how is it going?');
    expect(state.recent_utterances).toEqual(['b', 'c', 'd', 'e']);
    expect(JSON.parse(state.task)).toMatchObject({ objective: 'start a Zoom call with Ana', status: 'running', inputs: ['contact'] });
    expect(t.get().objective.version).toBe(1);
  });

  it('appends to the objective with no model', async () => {
    const t = task();
    await routeIntent({ utterance: 'with video off', task: t }, { decide: async () => call('append_to_objective', { text: 'with video off' }) });
    expect(t.get().objective).toMatchObject({ text: 'start a Zoom call with Ana with video off', version: 2 });
  });

  it('rewrites the objective in parallel, and applies it when it comes back', async () => {
    const t = task();
    let finish;
    const decide = vi.fn()
      .mockResolvedValueOnce(call('update_objective'))
      .mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const routed = await routeIntent({ utterance: 'actually call Bo instead', task: t }, { decide });
    expect(routed.tool).toBe('update_objective');
    // Not applied yet: the executor keeps going meanwhile.
    expect(t.get().objective.version).toBe(1);
    expect(decide.mock.calls[1][0]).toMatchObject({ threshold: 0, purpose: 'objective_rewrite', state: { objective: 'start a Zoom call with Ana', utterance: 'actually call Bo instead' } });
    finish(call('set_objective', { text: 'start a Zoom call with Bo', inputs: 'contact=Bo' }));
    await expect(routed.rewritten).resolves.toBe(true);
    expect(t.get().objective).toMatchObject({ text: 'start a Zoom call with Bo', version: 2, inputs: { contact: 'Bo' } });
  });

  it.each(['yes', 'yeah', 'do it', 'go ahead', 'sure', 'call him', 'Yes, go ahead.', 'ok'])('%j answers the waiting question yes, with no call', async (utterance) => {
    const t = task();
    const waiting = t.waitForConfirm('Call Sam?');
    const decide = vi.fn();
    expect(await routeIntent({ utterance, task: t }, { decide })).toMatchObject({ tool: 'confirm' });
    await expect(waiting).resolves.toBe(true);
    expect(decide).not.toHaveBeenCalled();
  });

  it.each(['no', 'wait', 'stop', 'cancel', "no, don't", 'yes, wait'])('%j answers it no', async (utterance) => {
    const t = task();
    const waiting = t.waitForConfirm('Call Sam?');
    await routeIntent({ utterance, task: t }, { decide: vi.fn() });
    await expect(waiting).resolves.toBe(false);
    expect(t.get()).toMatchObject({ status: 'stopped', note: "Call Sam? It didn't go through: the person said no." });
  });

  it('anything else leaves the question waiting, even if the router calls confirm', async () => {
    const t = task();
    t.waitForConfirm('Call Sam?');
    await routeIntent({ utterance: 'which Sam is that', task: t }, { decide: async () => call('confirm', { yes: true }) });
    expect(t.get().status).toBe('waiting_confirm');
    expect(confirmAnswer('what time is it')).toBeNull();
    expect(confirmAnswer("don't call him")).toBe(false);
  });

  it.each(['yes', 'Yeah.', 'yes please', 'ok, go ahead', 'sure', 'do it', 'call him', "that's right", 'Yep, thanks!'])('%j alone is a yes', (said) => {
    expect(confirmAnswer(said)).toBe(true);
  });

  it.each(['definitely not', 'no thanks', 'not now', 'absolutely not', 'yes, wait'])('%j is a no', (said) => {
    expect(confirmAnswer(said)).toBe(false);
  });

  it.each(['I am not sure', 'Are you sure?', 'is that the right file?', 'yes?', 'sure, but which one', 'right after lunch', 'ok so what is it doing', 'yes I think so maybe'])(
    '%j is no answer: the question waits',
    (said) => { expect(confirmAnswer(said)).toBeNull(); },
  );

  it('stops, confirms and ends the call', async () => {
    const t = task();
    const waiting = t.waitForConfirm('click "Meet"');
    await routeIntent({ utterance: 'yes go ahead', task: t }, { decide: async () => call('confirm', { yes: true }) });
    await expect(waiting).resolves.toBe(true);
    const endCall = vi.fn();
    await routeIntent({ utterance: 'bye', task: t }, { decide: async () => call('end_call'), endCall });
    expect(endCall).toHaveBeenCalled();
    await routeIntent({ utterance: 'stop that', task: t }, { decide: async () => call('stop_task') });
    expect(t.get().status).toBe('stopped');
    // Said out loud: GPT-Live answers it, so the narrator doesn't too.
    expect(t.get().heard).toBe(true);
  });

  it('leaves it to the operator when nothing cleared the threshold or the call failed', async () => {
    const t = task();
    expect(await routeIntent({ utterance: 'hmm', task: t }, { decide: async () => ({ tool_calls: [], fast_path: true }) })).toEqual({ tool: null });
    expect(await routeIntent({ utterance: 'hmm', task: t }, { decide: async () => { throw new Error('409'); } })).toEqual({ tool: null });
    expect(t.get()).toMatchObject({ status: 'running', objective: { version: 1 } });
  });
});

describe('a stuck task asking where to go (ENG-5770)', () => {
  it("takes the person's answer into the objective as said, with no model, and a give-up stops it", async () => {
    const t = createTaskState({ text: 'start a meeting', app: 'zoom.us' });
    const helped = t.waitForHelp("I can't find New Meeting. Where should I click?");
    const decide = vi.fn();
    expect(await routeIntent({ utterance: "it's the orange button", task: t }, { decide })).toMatchObject({ tool: 'append_to_objective' });
    // The router is asked first (a new goal or a stop would win); with no verdict it is help.
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'voice_intent' }));
    decide.mockClear();
    expect(await helped).toBe(true);
    expect(t.get()).toMatchObject({ status: 'running', heard: true });
    expect(t.get().objective.text).toBe("start a meeting (The person's help: it's the orange button)");
    void t.waitForHelp('Where now?');
    await routeIntent({ utterance: 'never mind', task: t }, { decide });
    expect(t.get().status).toBe('stopped');
  });
});

describe("the person's help for a stuck task (owner retest)", () => {
  it('takes real words only: never noise the transcription marked, fillers or a scrap', () => {
    for (const noise of ['[tongue click', '[tongue click]', '(noise)', '*cough*', '<inaudible>', 'um', 'uh, hmm', '[music] uh', 'ok', '']) {
      expect(helpAnswer(noise)).toBe('');
    }
    expect(helpAnswer('it is under Channels, near the bottom')).toBe('it is under Channels, near the bottom');
    expect(helpAnswer('[noise] try the quick switcher')).toBe('try the quick switcher');
    // One word is help only when it names something in the window.
    expect(helpAnswer('Sales')).toBe('');
    expect(helpAnswer('Sales', { names: ['Sales', 'General'] })).toBe('Sales');
  });

  it('rejects what the owner retest heard as help: "Yeah", "window", "No, but"', () => {
    const names = ['acme_daily_stats', 'monitoring-prod', 'Search'];
    for (const said of ['Yeah', 'window', 'No, but', 'yes', 'okay then', 'that one', 'the window', 'um, no']) {
      expect(helpAnswer(said, { names })).toBe('');
    }
    expect(helpAnswer('daily stats', { names })).toBe('daily stats');
    expect(helpAnswer('stats', { names })).toBe('stats');
    expect(helpAnswer('use the search box', { names })).toBe('use the search box');
  });

  it('only a plain no ends the wait: "wait", "hold on", "not yet" keep the question waiting', () => {
    for (const said of ['No.', 'nope', 'Nah', 'no thanks', 'stop', 'Cancel!', 'never mind', 'nevermind']) expect(saysNo(said)).toBe(true);
    for (const said of ['wait', 'hold on', 'hang on', 'not yet', 'No, but', 'no, try the other one', '']) expect(saysNo(said)).toBe(false);
  });

  it('a plain stop is the whole last sentence, in any language, never a goal that starts with "stop"', () => {
    for (const said of ['Stop.', 'stop', 'No, stop it.', 'Okay, cancel that', 'never mind', 'Fill the form. Stop!', 'wait, stop now', 'Para.', 'arrête', 'Hör auf', 'やめて', '그만', '停止', 'Enough.', 'para, para ya', 'Stop, stop.', 'ちょっと止め', 'ちょっと、やめて']) expect(saysStop(said)).toBe(true);
    for (const said of ['stop the timer', "don't stop", 'Stop. Then open Slack', 'cancel my meeting', 'that is not enough', '', 'Go to Slack.', 'stop the timer stop', 'ちょっと待って']) expect(saysStop(said)).toBe(false);
  });

  it('"my Chrome tabs", "the Slack window": the app they mean', () => {
    expect(appsAsked('Actually, no. Show me my Chrome tabs')).toEqual([{ name: 'Chrome' }]);
    expect(appsAsked('go to the Slack window')).toEqual([{ name: 'Slack' }]);
    expect(appsAsked('go to the tab')).toEqual([]);
  });

  it('a question back or "I don\'t know" is not help: the operator answers it and the question keeps waiting', async () => {
    const t = createTaskState({ text: 'open the Daily Stats channel', app: 'Slack' });
    t.setSeen(['acme_daily_stats']);
    void t.waitForHelp("I can't get to it. Can you point me to it?");
    // The transcript often drops the "?": a line that opens with a question word asks too (ENG-5770 overnight S9).
    for (const said of ['Which channel do you mean?', "I don't know", 'not sure, is it the daily stats one', "What's in the Finder sidebar", 'what sections does System Settings have']) {
      expect(helpAnswer(said, { names: t.seen() })).toBe('');
      expect(await routeIntent({ utterance: said, task: t }, { decide: vi.fn() })).toEqual({ tool: null, operator: true });
    }
    expect(t.get()).toMatchObject({ status: 'waiting_help', objective: { text: 'open the Daily Stats channel' } });
    await routeIntent({ utterance: 'hold on', task: t }, { decide: vi.fn() });
    expect(t.get().status).toBe('waiting_help');
    // Help that opens otherwise is still help: "how about…" and an answer naming where.
    expect(helpAnswer('how about the daily stats one', { names: t.seen() })).toBe('how about the daily stats one');
    expect(helpAnswer("it's under Channels, the daily stats one", { names: t.seen() })).not.toBe('');
  });

  it('a plain no ends the wait: the task stops, nothing is appended', async () => {
    const t = createTaskState({ text: 'open the Daily Stats channel', app: 'Slack' });
    void t.waitForHelp("I can't get to it. Can you point me to it?");
    const decide = vi.fn();
    expect(await routeIntent({ utterance: 'No.', task: t }, { decide })).toMatchObject({ tool: 'stop_task' });
    expect(t.get()).toMatchObject({ status: 'stopped', objective: { text: 'open the Daily Stats channel' } });
    expect(decide).not.toHaveBeenCalled();
  });

  it('a one-word answer naming a control in the window is help', async () => {
    const t = createTaskState({ text: 'open the Daily Stats channel', app: 'Slack' });
    t.setSeen(['acme_daily_stats', 'Search']);
    void t.waitForHelp("I can't get to it. Can you point me to it?");
    await routeIntent({ utterance: 'Yeah', task: t }, { decide: vi.fn() });
    expect(t.get().status).toBe('waiting_help');
    await routeIntent({ utterance: 'acme_daily_stats', task: t }, { decide: vi.fn() });
    expect(t.get().status).toBe('running');
    expect(t.get().objective.text).toContain("(The person's help: acme_daily_stats)");
  });

  it('noise while it waits leaves the question waiting; real words go on', async () => {
    const t = createTaskState({ text: 'open the Daily Stats channel', app: 'Slack' });
    void t.waitForHelp("I'm stuck in Slack. Where should I go?");
    const decide = vi.fn();
    expect(await routeIntent({ utterance: '[tongue click', task: t }, { decide })).toEqual({ tool: null });
    expect(t.get()).toMatchObject({ status: 'waiting_help', objective: { text: 'open the Daily Stats channel' } });
    await routeIntent({ utterance: 'it is called acme daily stats', task: t }, { decide });
    expect(t.get().status).toBe('running');
    expect(t.get().objective.text).toBe("open the Daily Stats channel (The person's help: it is called acme daily stats)");
    // Noise asks no model; the real words were weighed once.
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('a new goal, a stop or a move said while it waits is that, never help (ENG-5770 overnight)', async () => {
    const stuck = () => {
      const t = createTaskState({ text: 'fill the contact form', app: 'Google Chrome' });
      void t.waitForHelp('Can you point me to it?');
      return t;
    };
    const t = stuck();
    const decide = vi.fn()
      .mockResolvedValueOnce(call('new_objective'))
      .mockResolvedValueOnce(call('set_objective', { text: 'show the Chrome tabs' }));
    const routed = await routeIntent({ utterance: 'actually forget that, show me my Chrome tabs', task: t }, { decide });
    expect(routed.tool).toBe('new_objective');
    await routed.rewritten;
    expect(t.get().objective.text).toBe('show the Chrome tabs');
    expect(t.get().objective.text).not.toMatch(/person's help/);
    const t2 = stuck();
    await routeIntent({ utterance: 'no wait, leave it for now', task: t2 }, { decide: vi.fn(async () => call('stop_task')) });
    expect(t2.get().status).toBe('stopped');
  });

  it('switch_to: the apps go with the request; an app named moves the task, "back" takes the focus history (cowork-server #1449)', async () => {
    const t = createTaskState({ text: 'fill the contact form', app: 'Google Chrome' });
    const decide = vi.fn(async () => call('switch_to', { app: 'Terminal', back: false }));
    const findApp = vi.fn(async (asked) => (asked.name === 'Terminal' ? { name: 'Terminal' } : null));
    const apps = vi.fn(async () => ['Google Chrome', 'Terminal', 'Slack']);
    expect(await routeIntent({ utterance: 'over to the terminal for a sec', task: t }, { decide, findApp, apps })).toMatchObject({ tool: 'switch_to' });
    expect(decide.mock.calls[0][0].state.apps).toEqual(['Google Chrome', 'Terminal', 'Slack']);
    expect(t.get().objective.app).toBe('Terminal');
    const back = vi.fn(async () => ({ name: 'Slack' }));
    await routeIntent({ utterance: 'go back to what I had before', task: t }, { decide: vi.fn(async () => call('switch_to', { app: 'Chrome', back: true })), findApp, apps, back });
    expect(back).toHaveBeenCalled();
    expect(t.get().objective.app).toBe('Slack');
    // Without apps (an older main), nothing is sent for them.
    const plain = vi.fn(async () => null);
    await routeIntent({ utterance: 'over to the terminal for a sec', task: t }, { decide: plain, findApp });
    expect(plain.mock.calls[0][0].state).not.toHaveProperty('apps');
  });
});

describe('moving a task to another app (ENG-5770 owner retest)', () => {
  it.each([
    ['To the web browser', { browser: true }],
    ['go to the web browser', { browser: true }],
    ['open the browser instead', { browser: true }],
    ['in the browser', { browser: true }],
    ['Switch to Chrome', { name: 'Chrome' }],
    ['now in Slack', { name: 'Slack' }],
    ['No, go back to Terminal.', { name: 'Terminal' }],
    ['Open the Terminal app.', { name: 'Terminal' }],
    ['open the Slack application', { name: 'Slack' }],
    ['No, not in Chrome, my terminal on my computer', { name: 'terminal' }],
    ['not in Chrome but in my terminal', { name: 'terminal' }],
    ['use my browser', { browser: true }],
  ])('"%s" names an app', (said, asked) => expect(appAsked(said)).toEqual(asked));

  it.each([
    'go to settings', 'go to the next page', 'what is in the browser?', 'fill the form with the info from the terminal', 'click send', '',
    'not in Chrome', "don't use Safari", 'type my name', 'use my email address', 'fill in my details', 'do it on my computer',
    'copy the order number from my terminal into the Chrome form',
  ])('"%s" names none', (said) => {
    expect(appAsked(said)).toBeNull();
  });

  const reading = () => createTaskState({ text: 'fill the contact form with the info from the terminal', app: 'Terminal' });
  const findApp = vi.fn(async (asked) => (asked.browser ? { name: 'Google Chrome' } : asked.name === 'Terminal' ? { name: 'Terminal' } : null));

  it('with no verdict (an older server, nothing clear), the line said alone still moves the running task', async () => {
    const t = reading();
    const decide = vi.fn(async () => ({ tool_calls: [] }));
    expect(await routeIntent({ utterance: 'go to the web browser', task: t }, { decide, findApp })).toEqual({ tool: 'update_objective', p: 1, rewritten: null, app: 'Google Chrome' });
    expect(t.get().objective).toMatchObject({ app: 'Google Chrome', version: 2, text: 'fill the contact form with the info from the terminal' });
    expect(t.get().heard).toBe(true);
    // The server's verdict is asked first: one app-switch path, the line said alone only its fallback.
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("the server's switch_to wins over the line said alone: one move, to the app it names", async () => {
    const t = reading();
    const decide = vi.fn(async () => call('switch_to', { app: 'Slack', back: false }));
    const find = vi.fn(async (asked) => ({ name: asked.browser ? 'Google Chrome' : asked.name }));
    expect(await routeIntent({ utterance: 'go to the web browser', task: t }, { decide, findApp: find })).toMatchObject({ tool: 'switch_to' });
    expect(t.get().objective).toMatchObject({ app: 'Slack', version: 2 });
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('answers a waiting question with the move, never by joining the words to the objective', async () => {
    const t = reading();
    const waiting = t.waitForHelp('Can you point me to it?');
    expect(await routeIntent({ utterance: 'To the web browser', task: t }, { decide: vi.fn(), findApp })).toMatchObject({ tool: 'update_objective', app: 'Google Chrome' });
    await expect(waiting).resolves.toBe(true);
    expect(t.get()).toMatchObject({ status: 'running', objective: { app: 'Google Chrome', text: 'fill the contact form with the info from the terminal' } });
  });

  it('turns from the app named "not" to the one after it: "no, not in Chrome, my terminal" is a move, never help', async () => {
    expect(appsAsked('No, not in Chrome, my terminal on my computer')).toEqual([{ name: 'terminal' }]);
    const t = createTaskState({ text: 'open the Terminal app', app: 'Google Chrome' });
    const waiting = t.waitForHelp("I'm stuck in Google Chrome. Where should I go?");
    const find = vi.fn(async (asked) => (/^terminal$/i.test(asked.name || '') ? { name: 'Terminal' } : null));
    const decide = vi.fn(async () => ({ tool_calls: [] }));
    expect(await routeIntent({ utterance: 'No, not in Chrome, my terminal on my computer', task: t }, { decide, findApp: find })).toMatchObject({ tool: 'update_objective', app: 'Terminal' });
    await expect(waiting).resolves.toBe(true);
    expect(t.get()).toMatchObject({ status: 'running', objective: { app: 'Terminal', text: 'open the Terminal app' } });
    expect(t.get().objective.text).not.toMatch(/person's help/);
  });

  it('an amended objective that names another app moves the task there before its next step (owner retest)', async () => {
    const t = createTaskState({ text: 'fill the contact form', app: 'Google Chrome' });
    const find = vi.fn(async (asked) => (/^terminal$/i.test(asked.name || '') ? { name: 'Terminal' } : null));
    const decide = vi.fn()
      .mockResolvedValueOnce(call('update_objective'))
      .mockResolvedValueOnce(call('set_objective', { text: 'Open the Terminal app.' }));
    const routed = await routeIntent({ utterance: 'actually forget the form, I want you to open the terminal app on this mac please', task: t }, { decide, findApp: find });
    expect(routed.tool).toBe('update_objective');
    await expect(routed.rewritten).resolves.toBe(true);
    expect(t.get().objective).toMatchObject({ text: 'Open the Terminal app.', app: 'Terminal' });
    // Added to: "…, in my terminal".
    const t2 = createTaskState({ text: 'check the build', app: 'Google Chrome' });
    const added = await routeIntent({ utterance: 'and do the check with the long command that we ran yesterday, in my terminal', task: t2 }, { decide: vi.fn(async () => call('append_to_objective', { text: 'in my terminal' })), findApp: find });
    await added.rewritten;
    expect(t2.get().objective).toMatchObject({ text: 'check the build in my terminal', app: 'Terminal' });
  });

  it('leaves the task where it is for an app it is already in, or one this computer lacks', async () => {
    const t = reading();
    expect(await moveToApp(t, 'go back to Terminal', { findApp })).toBeNull();
    expect(await moveToApp(t, 'switch to Notion', { findApp })).toBeNull();
    expect(await moveToApp(t, 'go to the browser', { findApp: null })).toBeNull();
    expect(t.get().objective.version).toBe(1);
  });
});

describe('help never joins the objective to itself (ENG-5770 owner retest)', () => {
  const stuck = () => {
    const t = createTaskState({ text: 'fill the contact form with the info from the terminal', app: 'Terminal' });
    void t.waitForHelp('Can you point me to it?');
    return t;
  };

  it('the objective said again keeps the question waiting', async () => {
    const t = stuck();
    expect(await routeIntent({ utterance: 'Fill the contact form with the info from the terminal.', task: t }, { decide: vi.fn() })).toEqual({ tool: null });
    expect(t.get()).toMatchObject({ status: 'waiting_help', objective: { text: 'fill the contact form with the info from the terminal', version: 1 } });
  });

  it('the objective with more adds only the more; help given twice is joined once', async () => {
    const t = stuck();
    expect(t.answerHelp('fill the contact form with the info from the terminal, the one in the second tab')).toBe(true);
    expect(t.get().objective.text).toBe("fill the contact form with the info from the terminal (The person's help: the one in the second tab)");
    void t.waitForHelp('Can you point me to it?');
    expect(t.answerHelp('the one in the second tab')).toBe(false);
  });

  it("a router's append that repeats the objective changes nothing", async () => {
    const t = createTaskState({ text: 'fill the contact form', app: 'Google Chrome' });
    await routeIntent({ utterance: 'fill the contact form', task: t }, { decide: vi.fn(async () => call('append_to_objective', { text: 'fill the contact form' })) });
    expect(t.get().objective).toMatchObject({ text: 'fill the contact form', version: 1 });
  });
});

describe('what was done: asked or contradicted (the owner\'s 04:52 call)', () => {
  it('a question about what was done is a status question, never a request', () => {
    for (const said of ['Did you send it', 'did it send?', 'Is it done?', 'So did you type it', 'have you sent it yet', 'Was it sent']) expect(asksWhatWasDone(said)).toBe(true);
    for (const said of ['Send it', 'Can you type hello', 'did', 'go to the third tab', 'Do it']) expect(asksWhatWasDone(said)).toBe(false);
  });
  it('a correction of what was said is one, unless it asks for something too', () => {
    for (const said of ["no, you didn't", "Mm no, you didn't", "No. You didn't.", "that's wrong", "It didn't send", "you didn't send it", 'wrong']) expect(contradictsDone(said)).toBe(true);
    for (const said of ["no, you didn't, send it now", 'no', 'Yeah', "you didn't go to the third tab yet, go there", 'Send it', 'It is not sent', "it's not sent"]) expect(contradictsDone(said)).toBe(false);
  });
});
