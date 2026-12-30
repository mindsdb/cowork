// The voice call's operator loop: the model's tool calls run here, one at a
// time, their results go back, and the model's words are what gets said.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../api', () => ({ voiceOperate: vi.fn() }));

import { createComputerTasks } from './computerTasks';
import { createStepLoop } from './stepLoop';
import { asksPerson, claimsOwnAction, describeFound, describeScreen, describeSteps, findTasks, MAX_REQUEST_CHARS, MAX_ROUNDS, noteComputerResult, noteHeard, noteSpoken, runOperator, seedComputerResults, computerRecap, toolContent } from './operator';

describe('the voice operator', () => {
  it('runs the calls in order, sends their results back and returns what to say', async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ content: '', tool_calls: [
        { id: 'c1', name: 'create_project', arguments: { name: 'Sales' } },
        { id: 'c2', name: 'move_task', arguments: { task_id: 't1', project: 'Sales' } },
      ] })
      .mockResolvedValueOnce({ content: 'Made Sales and moved the task there.', tool_calls: [] });
    const order = [];
    const actions = {
      create_project: vi.fn(async ({ name }) => { order.push('create'); return `Created "${name}".`; }),
      move_task: vi.fn(async () => { order.push('move'); return 'Moved.'; }),
    };
    const history = [];

    const said = await runOperator({ request: 'Put this in a new Sales project.', history, snapshot: () => 'Home', actions, operate });

    expect(said).toBe('Made Sales and moved the task there.');
    expect(order).toEqual(['create', 'move']);
    const [, second] = operate.mock.calls;
    expect(second[0].slice(-3)).toEqual([
      { role: 'assistant', content: '', tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'create_project', arguments: '{"name":"Sales"}' } },
        { id: 'c2', type: 'function', function: { name: 'move_task', arguments: '{"task_id":"t1","project":"Sales"}' } },
      ] },
      { role: 'tool', tool_call_id: 'c1', content: 'Created "Sales".' },
      { role: 'tool', tool_call_id: 'c2', content: 'Moved.' },
    ]);
    // The answer joins the history as heard (noteSpoken), never from here: what was said, once.
    expect(history.at(-1)).toEqual({ role: 'tool', tool_call_id: 'c2', content: 'Moved.' });
    expect(history.some((m) => m.content === 'Made Sales and moved the task there.')).toBe(false);
  });

  it('runs a decided turn (calls, no words) and lets the next round, the LLM, speak (ENG-5770)', async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ content: '', route: 'decision', tool_calls: [{ id: 'jev_1', name: 'ask_anton', arguments: { request: 'Book it.', task_id: 'new' } }] })
      .mockResolvedValueOnce({ content: 'On it.', route: 'llm', tool_calls: [] });
    const actions = { ask_anton: vi.fn(async () => 'Started.') };
    const onRound = vi.fn();
    const said = await runOperator({ request: 'Book it.', history: [], snapshot: () => 'Home', actions, operate, onRound });
    expect(actions.ask_anton).toHaveBeenCalledWith({ request: 'Book it.', task_id: 'new' }, { now: false, said: '' });
    expect(operate).toHaveBeenCalledTimes(2);
    expect(said).toBe('On it.');
    // Each round's route and calls, for the dev log: a decided call vs a text answer.
    expect(onRound.mock.calls.map(([r]) => r)).toEqual([
      { round: 0, route: 'decision', calls: ['ask_anton'], words: false },
      { round: 1, route: 'llm', calls: [], words: true },
    ]);
  });

  it("smoke test 3, narrowed: only the voice loop hands an unbacked first-person claim to the computer, never after a look", async () => {
    const look = { id: 'c1', name: 'look_at_screen', arguments: {} };
    const loop = () => true;
    const claimed = (content) => vi.fn().mockResolvedValueOnce({ content, route: 'llm', tool_calls: [] });
    const actions = { look_at_screen: vi.fn(async () => 'The frontmost Google Chrome window.'), operate_computer: vi.fn(async () => 'Reloaded: the page loaded again.') };
    const onCall = vi.fn();
    // The loop on, nothing called this exchange, a first-person action claimed: the request goes to the computer.
    const said = await runOperator({ request: 'Can you refresh this page', history: [], snapshot: () => 'Home', actions, operate: claimed('Refreshing the Example page at example.org.'), onCall, canOperate: loop });
    expect(said).toBe('Reloaded: the page loaded again.');
    expect(actions.operate_computer).toHaveBeenCalledWith({ goal: 'Can you refresh this page' }, { said: '' });
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'operate_computer', args: { goal: 'Can you refresh this page', why: 'unbacked_claim' } }));
    // A computer task that speaks for itself: nothing more said here.
    const narrating = { ...actions, operate_computer: vi.fn(async () => ({ text: 'Working on it.', narrated: true })) };
    expect(await runOperator({ request: 'Can you refresh this page', history: [], snapshot: () => 'Home', actions: narrating, operate: claimed("I'm reloading it."), canOperate: loop })).toBe('');
    // No computer to hand it to: never the claim.
    expect(await runOperator({ request: 'Can you refresh this page', history: [], snapshot: () => 'Home', actions: { look_at_screen: actions.look_at_screen }, operate: claimed('I clicked Reload.'), canOperate: loop })).toBe("I haven't done that yet.");
    // With no flags (canOperate unset), on the web, with Computer control off or the loop off: the words stand.
    for (const canOperate of [undefined, () => false]) {
      const off = { ...actions, operate_computer: vi.fn() };
      expect(await runOperator({ request: 'Can you refresh this page', history: [], snapshot: () => 'Home', actions: off, operate: claimed('Refreshing the Example page at example.org.'), canOperate })).toBe('Refreshing the Example page at example.org.');
      expect(off.operate_computer).not.toHaveBeenCalled();
    }
    // After a look ("what's on my screen?"): nothing started, even with the loop on, and the claim isn't said.
    const afterLook = (content) => vi.fn().mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [look] }).mockResolvedValueOnce({ content, route: 'look', tool_calls: [] });
    const looked = { look_at_screen: actions.look_at_screen, operate_computer: vi.fn() };
    expect(await runOperator({ request: 'Can you refresh this page', history: [], snapshot: () => 'Home', actions: looked, operate: afterLook('Refreshing the Example page at example.org.'), canOperate: loop })).toBe("I haven't done that yet.");
    // Descriptions are not claims: said as they are.
    for (const line of ["Here's your inbox.", 'The Example doc is open on your other screen.', 'I found two emails from Dana.', 'Done.', 'All set.', 'Slack is up.']) {
      expect(await runOperator({ request: "what's on my screen?", history: [], snapshot: () => 'Home', actions: looked, operate: afterLook(line), canOperate: loop })).toBe(line);
      expect(await runOperator({ request: 'and now?', history: [], snapshot: () => 'Home', actions: looked, operate: claimed(line), canOperate: loop })).toBe(line);
    }
    expect(looked.operate_computer).not.toHaveBeenCalled();
    // An action that ran backs its words.
    const opened = vi.fn().mockResolvedValueOnce({ content: '', route: 'decision', tool_calls: [{ id: 'c2', name: 'open_app', arguments: { name: 'Slack' } }] }).mockResolvedValueOnce({ content: 'Opening Slack.', route: 'llm', tool_calls: [] });
    expect(await runOperator({ request: 'open slack', history: [], snapshot: () => 'Home', actions: { open_app: vi.fn(async () => "Slack's up.") }, operate: opened, canOperate: loop })).toBe('Opening Slack.');
  });

  // The owner's 06:37 call (made-up words): "go to Terminal, open the second-to-last tab" got a look, and the look said
  // "You're in Terminal now, and I took that as the second-to-last tab…" with nothing switched.
  it("06:37: a request for an action goes to the computer even when a look was picked; a look's claim is never said", async () => {
    const REQUEST = 'Can you go to Terminal Can you open the tab second to last';
    const look = { id: 'c1', name: 'look_at_screen', arguments: { app: 'Terminal' } };
    const loop = () => true;
    const actions = () => ({ look_at_screen: vi.fn(async () => 'The frontmost Terminal window.'), operate_computer: vi.fn(async () => 'Switched to the second-to-last tab.') });
    // (b) The model picks a look: the computer does it instead.
    const a = actions();
    const onCall = vi.fn();
    const picked = vi.fn().mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [look] }).mockResolvedValueOnce({ content: 'Switched to the second-to-last tab.', route: 'llm', tool_calls: [] });
    expect(await runOperator({ request: REQUEST, history: [], snapshot: () => 'Home', actions: a, operate: picked, onCall, canOperate: loop })).toBe('Switched to the second-to-last tab.');
    expect(a.look_at_screen).not.toHaveBeenCalled();
    expect(a.operate_computer).toHaveBeenCalledWith({ goal: REQUEST }, expect.anything());
    expect(onCall).toHaveBeenCalledWith(expect.objectContaining({ name: 'operate_computer', args: { goal: REQUEST, why: 'action_request' } }));
    // (a) A look already ran and its reply describes doing it: handed to the computer, never said.
    const b = actions();
    // (The look picked beside another call, so (b) leaves the round as it is.)
    const afterLook = vi.fn().mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [look, { id: 'c3', name: 'show_cowork', arguments: {} }] }).mockResolvedValueOnce({ content: "You're in Terminal now, and I took that as the second-to-last tab.", route: 'look', tool_calls: [] });
    expect(await runOperator({ request: REQUEST, history: [], snapshot: () => 'Home', actions: { ...b, show_cowork: vi.fn(async () => 'Cowork is up.') }, operate: afterLook, canOperate: loop })).toBe('Switched to the second-to-last tab.');
    expect(b.look_at_screen).toHaveBeenCalled();
    expect(b.operate_computer).toHaveBeenCalledTimes(1);
    // A plain look ("where am I?") is said as it is, a look's "You're in Terminal" included.
    for (const [request, line] of [["what's on my screen?", "You're in Terminal now, with three tabs."], ['which tab is open?', 'The second tab is open.']]) {
      const c = actions();
      const plain = vi.fn().mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [look] }).mockResolvedValueOnce({ content: line, route: 'look', tool_calls: [] });
      expect(await runOperator({ request, history: [], snapshot: () => 'Home', actions: c, operate: plain, canOperate: loop })).toBe(line);
      expect(c.operate_computer).not.toHaveBeenCalled();
    }
    // Without the loop (canOperate unset): the look runs as picked.
    const d = actions();
    const off = vi.fn().mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [look] }).mockResolvedValueOnce({ content: 'The frontmost Terminal window.', route: 'look', tool_calls: [] });
    await runOperator({ request: REQUEST, history: [], snapshot: () => 'Home', actions: d, operate: off });
    expect(d.look_at_screen).toHaveBeenCalled();
    expect(d.operate_computer).not.toHaveBeenCalled();
  });

  it('claimsOwnAction: first-person actions only', () => {
    for (const line of ["I'm opening Slack.", 'I clicked Send.', "I've opened it.", 'I just typed it.', 'Refreshing the page.', 'Okay, reloading it.', 'I sent it.', 'Sent.', "Okay, it's sent."]) expect(claimsOwnAction(line), line).toBe(true);
    for (const line of ["Here's your inbox.", 'Slack is open.', 'Slack is up.', 'I found two emails.', 'Done.', 'All set.', 'Should I open it?', 'Send it?', 'Going to need the file name.', 'Searching the web for that.']) expect(claimsOwnAction(line), line).toBe(false);
  });

  it("tells the call log each call and its answer; a log that throws changes nothing", async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ content: '', route: 'decision', tool_calls: [{ id: 'c1', name: 'open_app', arguments: { name: 'Terminal' } }] })
      .mockResolvedValueOnce({ content: "Terminal's up.", route: 'llm', tool_calls: [] });
    const onCall = vi.fn(() => { throw new Error('log down'); });
    const said = await runOperator({ request: 'Bring up my terminal.', history: [], snapshot: () => 'Home', actions: { open_app: vi.fn(async () => "Terminal's up.") }, operate, onCall });
    expect(said).toBe("Terminal's up.");
    expect(onCall).toHaveBeenCalledWith({ round: 0, name: 'open_app', args: { name: 'Terminal' }, result: "Terminal's up." });
  });

  it('a compound request (the owner\'s 22:01 call, draft.13): the server\'s srv-0 computer part, its result back verbatim, then srv-1 hands the agent part to Anton with it', async () => {
    const data = 'Dec 14-20: web activity +28%, payments +25%; reported amount -34%.';
    const operate = vi.fn()
      .mockResolvedValueOnce({ content: '', route: 'rule', tool_calls: [{ id: 'srv-0', name: 'operate_computer', arguments: { goal: 'go to the acme_daily_stats channel in Slack and read the last weekly summary', app: 'Slack' } }] })
      .mockResolvedValueOnce({ content: '', route: 'rule', tool_calls: [{ id: 'srv-1', name: 'ask_anton', arguments: { task_id: 'new', separate: true, request: `build me a widget with a chart\n\nData read from the screen (use it as the input; don't open the app or go to the screen for it):\n${data}` } }] })
      .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [] });
    const askAnton = vi.fn(async () => 'Sent to Anton in a new task.');
    const history = [];
    await runOperator({ request: 'Go to Slack, the daily stats channel, tell me about the weekly summary, and build me a widget with a chart', history, snapshot: () => 'Home', actions: { operate_computer: vi.fn(async () => ({ text: data, narrated: true })), ask_anton: askAnton }, operate });
    expect(operate).toHaveBeenCalledTimes(3);
    expect(operate.mock.calls[1][0].at(-1)).toEqual({ role: 'tool', tool_call_id: 'srv-0', content: data });
    expect(askAnton.mock.calls[0][0].request).toContain(data);
  });

  it("adds nothing after a computer task starts: its narrator owns the one result line, so an empty answer stays empty (ENG-5770 overnight)", async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ content: '', route: 'decision', tool_calls: [{ id: 'c1', name: 'operate_computer', arguments: { goal: 'open Finder' } }] })
      .mockResolvedValueOnce({ content: 'Done.', route: 'llm', tool_calls: [] });
    const history = [];
    const said = await runOperator({ request: 'Open Finder.', history, snapshot: () => 'Home', actions: { operate_computer: vi.fn(async () => ({ text: 'Started on the computer.', narrated: true })) }, operate });
    expect(said).toBe('');
    // No round after it (an older server said "Done." there; an error there was spoken over the task).
    expect(operate).toHaveBeenCalledTimes(1);
    expect(history.at(-1)).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'Started on the computer.' });
    // A computer result the operator must put in words (no task started) gets its round.
    const asks = vi.fn()
      .mockResolvedValueOnce({ content: '', tool_calls: [{ id: 'c3', name: 'operate_computer', arguments: { goal: 'go back' } }] })
      .mockResolvedValueOnce({ content: 'Back in Slack.', tool_calls: [] });
    expect(await runOperator({ request: 'Go back.', history: [], snapshot: () => 'Home', actions: { operate_computer: vi.fn(async () => 'Back in Slack. Say only that.') }, operate: asks })).toBe('Back in Slack.');
    // Any other action: its own result, never a bare "Done." it may contradict.
    const other = vi.fn()
      .mockResolvedValueOnce({ content: '', route: 'decision', tool_calls: [{ id: 'c2', name: 'create_project', arguments: { name: 'Sales' } }] })
      .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [] });
    expect(await runOperator({ request: 'Make Sales.', history: [], snapshot: () => 'Home', actions: { create_project: vi.fn(async () => 'Created.') }, operate: other })).toBe('Created.');
  });

  it('keeps every line the person heard in the history, as the server takes it (name "spoken"): each once, never empty', () => {
    const history = [{ role: 'user', content: 'what tabs are open?' }];
    noteSpoken(history, 'Three: GitHub, Docs and Mail.');
    noteSpoken(history, 'Three: GitHub,   Docs and Mail.');
    noteSpoken(history, '  Let me look   into that. ');
    noteSpoken(history, '');
    expect(history.slice(1)).toEqual([
      { role: 'assistant', name: 'spoken', content: 'Three: GitHub, Docs and Mail.' },
      { role: 'assistant', name: 'spoken', content: 'Let me look into that.' },
    ]);
  });

  it('a decided hang_up ends the call at once: no goodbye to wait for, nothing more to say', async () => {
    const operate = vi.fn().mockResolvedValueOnce({ content: '', route: 'decision', tool_calls: [{ id: 'jev_1', name: 'hang_up', arguments: {} }] });
    const hang_up = vi.fn(() => 'Hung up.');
    const history = [];
    const said = await runOperator({ request: "That's all, bye.", history, snapshot: () => 'Home', actions: { hang_up }, operate });
    expect(hang_up).toHaveBeenCalledWith({}, { now: true, said: '' });
    expect(operate).toHaveBeenCalledTimes(1);
    expect(said).toBe('');
    // The model's own hang_up still waits for its goodbye.
    const llm = vi.fn()
      .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [{ id: 'c1', name: 'hang_up', arguments: {} }] })
      .mockResolvedValueOnce({ content: 'Bye!', tool_calls: [] });
    const waits = vi.fn(() => 'Hanging up once your answer is said.');
    expect(await runOperator({ request: 'Bye.', history: [], snapshot: () => 'Home', actions: { hang_up: waits }, operate: llm })).toBe('Bye!');
    expect(waits).toHaveBeenCalledWith({}, { now: false, said: '' });
  });

  it('sends the widgets on screen beside the snapshot, read again every round', async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ tool_calls: [{ id: 'w', name: 'set_widget_state', arguments: { key: 'k', state: { n: 1 } } }] })
      .mockResolvedValueOnce({ content: 'Set.', tool_calls: [] });
    let n = 0;
    const widgets = vi.fn(() => [{ key: 'k', title: 'Pick', display: 'widget', state: { n }, excerpt: '', submittable: true }]);
    const actions = { set_widget_state: vi.fn(() => { n = 1; return 'Set the state of "Pick".'; }) };

    await runOperator({ request: 'Pick one.', history: [], snapshot: () => 'Home', widgets, actions, operate });

    expect(operate.mock.calls[0][2]).toEqual([expect.objectContaining({ key: 'k', state: { n: 0 } })]);
    expect(operate.mock.calls[1][2]).toEqual([expect.objectContaining({ key: 'k', state: { n: 1 } })]);
    expect(actions.set_widget_state).toHaveBeenCalledWith({ key: 'k', state: { n: 1 } }, { now: false, said: '' });
  });

  it('cuts a request past the server limit to its end, what the person said last', async () => {
    const operate = vi.fn().mockResolvedValueOnce({ content: 'On it.', tool_calls: [] });
    const request = `${'a'.repeat(MAX_REQUEST_CHARS)} and then stop the task`;

    await runOperator({ request, history: [], snapshot: () => 'Home', actions: {}, operate });

    const sent = operate.mock.calls[0][0].at(-1).content;
    expect(sent.length).toBe(MAX_REQUEST_CHARS);
    expect(sent.startsWith('…')).toBe(true);
    expect(sent.endsWith(' and then stop the task')).toBe(true);
  });

  it('keeps overlapping requests apart: a stop while Anton works never lands inside the other exchange', async () => {
    let finishAnton;
    const operate = vi.fn(async (messages) => {
      const last = messages.at(-1);
      if (last.role === 'user' && last.content === 'Research Q3.') return { tool_calls: [{ id: 'a', name: 'ask_anton', arguments: { request: 'Research Q3.', task_id: 'new' } }] };
      if (last.role === 'user' && last.content === 'Stop it.') return { tool_calls: [{ id: 's', name: 'stop_task', arguments: { task_id: 't1' } }] };
      return { content: last.content === 'Stopped.' ? 'Stopped it.' : 'Anton was stopped.' };
    });
    const actions = {
      ask_anton: () => new Promise((resolve) => { finishAnton = resolve; }),
      stop_task: async () => { finishAnton('The task was stopped.'); return 'Stopped.'; },
    };
    const history = [];
    const research = runOperator({ request: 'Research Q3.', history, snapshot: () => '', actions, operate });
    await vi.waitFor(() => expect(finishAnton).toBeDefined());
    const stop = runOperator({ request: 'Stop it.', history, snapshot: () => '', actions, operate });

    expect(await stop).toBe('Stopped it.');
    // The stop's own model calls never saw the research's open tool call.
    const stopCalls = operate.mock.calls.map(([m]) => m).filter((m) => m.some((x) => x.content === 'Stop it.'));
    stopCalls.forEach((m) => expect(m.some((x) => x.tool_calls?.[0]?.id === 'a')).toBe(false));
    await research;
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user', 'assistant', 'tool']);
  });

  it('reports a failed or unknown action to the model, and stops after a few rounds', async () => {
    const operate = vi.fn().mockResolvedValue({ tool_calls: [{ id: 'c', name: 'stop_task', arguments: { task_id: 't1' } }, { id: 'd', name: 'nope' }] });
    const history = [];
    const said = await runOperator({
      request: 'Stop it.', history, snapshot: () => '', operate,
      actions: { stop_task: async () => { throw new Error('No such task.'); } },
    });

    expect(operate).toHaveBeenCalledTimes(MAX_ROUNDS);
    expect(history.filter((m) => m.role === 'tool').slice(0, 2).map((m) => m.content))
      .toEqual(['That failed: No such task.', 'There is no action called nope.']);
    expect(said).toMatch(/more steps/);
  });

  it("the owner's simple-mode call: a tool that asked the person is never called again in the same turn; its question is said", async () => {
    const operate = vi.fn().mockResolvedValue({ tool_calls: [{ id: 'c', name: 'operate_computer', arguments: { goal: 'Yeah' } }] });
    const op = vi.fn(async () => "I can't see that it's done yet. Should I keep going?");
    const said = await runOperator({ request: 'Yeah', history: [], snapshot: () => '', operate, actions: { operate_computer: op } });
    expect(op).toHaveBeenCalledTimes(1);
    expect(operate).toHaveBeenCalledTimes(2);
    expect(said).toBe("I can't see that it's done yet. Should I keep going?");
    expect(asksPerson('Send "hi" in Slack? Say yes to go ahead.')).toBe(true);
    expect(asksPerson('Done.')).toBe(false);
  });

  it("replays the owner's simple-mode call: the done it can't see asks once, \"Yeah\" goes on with the same run once, \"Great\" starts nothing", async () => {
    const map = { version: 'computer-map.1', apps: [], displays: [], focus: {}, window: null, digest: 'd' };
    const nav = vi.fn(async (op) => (op === 'map' ? { map } : op === 'api_call' ? { ok: true, verified: false, changed: false, line: "I pressed it, but I can't see the result yet." } : { ok: true }));
    const ASK = { call: { tool: 'ask', args: { question: "I can't see that it's done yet. Should I keep going?" } }, by: 'planning' };
    // The server as it answered that call: a press, then the same ask on every round.
    const next = vi.fn(async ({ history }) => (history.length ? ASK : { call: { tool: 'press', args: { element: 'E2' } }, by: 'planning' }));
    const loop = createStepLoop({ nav, next, api: true, decider: 'simple' });
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), stepLoop: loop });
    const actions = { operate_computer: (args) => tasks.operateNow(args) };
    // The operator's model, as on the call: operate_computer with the person's words, every round.
    const llm = (goal) => vi.fn().mockResolvedValue({ tool_calls: [{ id: 'c', name: 'operate_computer', arguments: { goal } }] });
    expect(await runOperator({ request: 'Click on the channel', history: [], snapshot: () => '', operate: llm('Click on the channel'), actions })).toBe(ASK.call.args.question);
    expect(next).toHaveBeenCalledTimes(2);
    expect(await runOperator({ request: 'Yeah', history: [], snapshot: () => '', operate: llm('Yeah'), actions })).toBe(ASK.call.args.question);
    // One more round for the yes, not five.
    expect(next).toHaveBeenCalledTimes(3);
    expect(new Set(next.mock.calls.map((c) => c[0].run_id)).size).toBe(1);
    expect(next.mock.calls[2][0].history.at(-1)).toMatchObject({ call: { tool: 'ask' }, result: { yes: true } });
  });

  it('describes the screen and a task\'s steps', () => {
    const tasks = [
      { id: 't1', title: 'Q3 sales', projectName: 'Sales', messages: [{ role: '_streaming', content: 'So far', steps: [
        { label: 'Opened the browser', status: 'completed' }, { label: 'Reading the report', status: 'in_progress' },
      ] }] },
      { id: 't2', title: 'Hotels', projectName: 'general', messages: [{ role: 'assistant', content: 'Booked.', steps: [] }] },
    ];
    const screen = describeScreen({ route: 'task', currentTask: tasks[0], projects: [{ name: 'general' }, { name: 'Sales' }], tasks, callTaskId: 't1' });
    expect(screen).toContain('The task this call last gave Anton work in (id t1), running now: "Q3 sales".');
    const busy = describeScreen({ route: 'home', projects: [], tasks, working: [{ request: 'Research Q3', taskId: 't1' }] });
    expect(busy).toContain('- in task t1 ("Q3 sales"): "Research Q3"');
    // ENG-4631: other work isn't held behind it.
    expect(busy).toContain('Work for a new task or another task starts at once, beside it.');
    expect(screen).toContain('the task (id t1) "Q3 sales" in project "Sales"');
    expect(screen).toContain('Projects: "general" (your default), "Sales".');
    expect(screen).toContain('- id t1: "Q3 sales" in "Sales", running now');

    expect(describeSteps(tasks[0])).toBe('Running now. Its steps so far:\n- Opened the browser\n- Reading the report (running)\nIts answer so far: So far');
    expect(describeSteps(tasks[1])).toContain('Its answer: Booked.');
  });
});


/* ENG-5823: the operator hears projects and tasks by the names people see,
   which project is the person's default, and who can see each, never the
   slugs that made "General" mean the org's. */
describe('describeScreen in MindsHub mode', () => {
  const access = (over = {}) => ({ mode: 'private', is_owner: true, org_allowed: false, allowed_team_ids: [], allowed_user_ids: [], ...over });
  const projects = [
    { name: 'general', display_label: 'General', access: access({ mode: 'org', org_allowed: true, is_owner: false }) },
    { name: '_general-3f2a', display_label: 'My workspace', is_default: true, is_personal: true, access: access() },
  ];
  it('names projects and tasks by label, with the default and who can see them', () => {
    const tasks = [{ id: 't1', title: 'Taxes', projectName: '_general-3f2a', messages: [] }];
    const text = describeScreen({ route: 'projects', selectedProject: projects[1], projects, tasks });
    expect(text).toContain('On screen: the project "My workspace".');
    expect(text).toContain('Projects: "General" (everyone at the org), "My workspace" (your default, only you).');
    expect(text).toContain('- id t1: "Taxes" in "My workspace"');
    expect(text).not.toContain('_general-3f2a');
  });

  it('labels the projects of the tasks search_tasks finds', () => {
    const found = findTasks({ query: 'taxes', tasks: [{ id: 't1', title: 'Taxes', projectName: '_general-3f2a' }], projects });
    expect(found[0].project).toBe('My workspace');
  });
});

describe('describeScreen with a long task title', () => {
  it('puts each task id early enough that the server cut of a line keeps it', () => {
    const task = { id: 't1', title: 'x'.repeat(290), projectName: 'Sales', messages: [] };
    const text = describeScreen({
      route: 'task', currentTask: task, projects: [], tasks: [task], callTaskId: 't1', working: { request: 'y'.repeat(290), taskId: 't1' },
    });
    const lines = text.split('\n').filter((line) => line.includes(task.title));
    expect(lines).toHaveLength(4);
    lines.forEach((line) => expect(line.slice(0, 300)).toMatch(/\bt1\b/));
  });
});

describe('describeScreen with several of the call\'s requests running (ENG-4631)', () => {
  it('lists each one in its task, and a running task too old for the recent list', () => {
    const running = (id, title) => ({ id, title, projectName: 'general', messages: [{ role: '_streaming' }] });
    const tasks = [running('t1', 'Churn'), running('t2', 'Pricing'), running('t3', 'Old report')];
    const text = describeScreen({
      route: 'home', projects: [], tasks, maxTasks: 2,
      working: [{ request: 'Look up churn', taskId: 't1' }, { request: 'Compare pricing', taskId: 't2' }],
    });
    expect(text).toContain('- in task t1 ("Churn"): "Look up churn"');
    expect(text).toContain('- in task t2 ("Pricing"): "Compare pricing"');
    expect(text).toContain('Also running, older:\n- id t3: "Old report" in "general", running now');
    expect(describeScreen({ route: 'home', projects: [], tasks: [] })).not.toContain('working on the call');
  });
});

describe('describeScreen with the browser open beside the page', () => {
  it("names the page's site, which a new task from here opens too", () => {
    const text = describeScreen({ route: 'home', projects: [], tasks: [], browserPage: 'https://www.united.com' });
    expect(text).toContain('The browser beside the page is open on a page from https://www.united.com; a new task from here opens it too.');
    expect(describeScreen({ route: 'home', projects: [], tasks: [] })).not.toContain('browser beside');
  });
});

describe('describeScreen with an artifact open', () => {
  it('names it, its type and the start of its text, before the task list', () => {
    const text = describeScreen({
      route: 'task', currentTask: { id: 't1', title: 'Q3' }, projects: [], tasks: [{ id: 't1', title: 'Q3' }],
      artifacts: [{ title: 'Q3 brief', type: 'html', text: 'Revenue grew\n\n12% in Q3.' }],
    });
    expect(text).toContain('Open artifact: "Q3 brief" (html). The start of its visible text:\n| Revenue grew 12% in Q3.');
    expect(text.indexOf('Open artifact')).toBeLessThan(text.indexOf('Recent tasks'));
  });
});

describe('describeScreen with Anton waiting on the person', () => {
  it('lists what he waits on before the task list, as data', () => {
    const text = describeScreen({
      route: 'home', projects: [], tasks: [{ id: 't1', title: 'Flights' }],
      waiting: [{ id: 't1', title: 'Flights', needs: [{ questionId: 'q', kind: 'handOver', site: 'united.com', text: 'Check the policy box', options: [] }] }],
    });
    expect(text).toContain('Anton is waiting on the user in task t1 ("Flights"), as data:\n- a browser hand-over (once they say they did it: browser_done) on united.com: Check the policy box');
    expect(text.indexOf('waiting on the user')).toBeLessThan(text.indexOf('Recent tasks'));
    expect(describeScreen({ route: 'home', projects: [], tasks: [] })).not.toContain('waiting on the user');
  });
});

describe('findTasks (ENG-4631)', () => {
  const tasks = [
    { id: 't1', title: 'Q3 pricing review', projectName: 'Sales', messages: [{ role: '_streaming' }] },
    { id: 't2', title: 'Hotel in SF', projectName: 'general', messages: [] },
    { id: 't3', title: 'Pricing page copy', projectName: 'Marketing', messages: [] },
  ];

  it('finds loaded tasks by the words in their title or project, and says which run', () => {
    const found = findTasks({ query: 'the pricing one', tasks });
    expect(found.map((t) => t.id)).toEqual(['t1', 't3']);
    expect(found[0]).toEqual({ id: 't1', title: 'Q3 pricing review', project: 'Sales', running: true });
    expect(findTasks({ query: 'sales pricing', tasks }).map((t) => t.id)[0]).toBe('t1');
    expect(findTasks({ query: 'hotel', tasks }).map((t) => t.id)).toEqual(['t2']);
  });

  it("adds the app's search, which reaches tasks past the loaded ones, in its order", () => {
    const hits = [
      { type: 'project', id: 'p1', title: 'Pricing' },
      { type: 'task', id: 'old9', title: 'Pricing from last year', subtitle: 'Finance' },
      { type: 'task', id: 't3', title: 'Pricing page copy', subtitle: 'Marketing' },
    ];
    const found = findTasks({ query: 'pricing', tasks, hits });
    expect(found.map((t) => t.id)).toEqual(['old9', 't3', 't1']);
    expect(found[0]).toEqual({ id: 'old9', title: 'Pricing from last year', project: 'Finance', running: false });
  });

  it('finds nothing for an empty query, and says so for no match', () => {
    expect(findTasks({ query: '  ', tasks })).toEqual([]);
    expect(describeFound('budget', [])).toContain('No task matches "budget"');
    expect(describeFound('pricing', findTasks({ query: 'pricing', tasks })))
      .toBe('Tasks matching "pricing", best first:\n- id t1: "Q3 pricing review" in "Sales", running now\n- id t3: "Pricing page copy" in "Marketing"');
  });
});

describe('quick-routed turns and the computer task (ENG-5766, ENG-5770)', () => {
  it("runs the quick router's calls like the model's: ask_anton in a new task, and hang_up", async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ content: '', tool_calls: [{ id: 'jev_1', name: 'ask_anton', arguments: { request: 'Book a hotel.', task_id: 'new' } }] })
      .mockResolvedValueOnce({ content: 'On it.', tool_calls: [] })
      .mockResolvedValueOnce({ content: '', tool_calls: [{ id: 'jev_2', name: 'hang_up', arguments: {} }] })
      .mockResolvedValueOnce({ content: 'Bye.', tool_calls: [] });
    const actions = { ask_anton: vi.fn(async () => 'Sent to Anton in a new task.'), hang_up: vi.fn(() => 'Hanging up.') };
    const history = [];
    await runOperator({ request: 'Book a hotel.', history, snapshot: () => 'Home', actions, operate });
    await runOperator({ request: 'Bye.', history, snapshot: () => 'Home', actions, operate });
    expect(actions.ask_anton).toHaveBeenCalledWith({ request: 'Book a hotel.', task_id: 'new' }, expect.anything());
    expect(actions.hang_up).toHaveBeenCalledWith({}, expect.anything());
    expect(history.find((m) => m.role === 'tool' && m.tool_call_id === 'jev_1').content).toBe('Sent to Anton in a new task.');
  });

  it('sends the running computer task, read each round (ENG-5770)', async () => {
    const operate = vi.fn(async () => ({ content: 'Going.', tool_calls: [] }));
    await runOperator({
      request: 'How is it going?', history: [], snapshot: () => 'Home', actions: {}, operate,
      taskState: () => ({ objective: 'x', status: 'running' }),
    });
    await runOperator({ request: 'Hi.', history: [], snapshot: () => 'Home', actions: {}, operate, taskState: () => null });
    expect(operate.mock.calls[0].slice(3)).toEqual([{ objective: 'x', status: 'running' }]);
    expect(operate.mock.calls[1].slice(3)).toEqual([undefined]);
  });
});

describe('noteComputerResult (ENG-5770)', () => {
  it("puts a finished computer task in the call's history as operate_computer's exchange, for the server to remember", () => {
    const history = [];
    noteComputerResult(history, { objective: 'start a meeting', app: 'zoom.us', status: 'done', outcome: 'Done.', steps: 2 }, 'ct_1');
    expect(history).toEqual([
      { role: 'assistant', content: '', tool_calls: [{ id: 'ct_done_ct_1', type: 'function', function: { name: 'operate_computer', arguments: JSON.stringify({ goal: 'start a meeting', app: 'zoom.us' }) } }] },
      { role: 'tool', tool_call_id: 'ct_done_ct_1', content: JSON.stringify({ finished: true, objective: 'start a meeting', app: 'zoom.us', status: 'done', outcome: 'Done.', steps: 2 }) },
    ]);
  });
});

describe('the screen and a look at it (ENG-5770)', () => {
  it("sends the screen and Anton's work with each round, and a picture only to the round that asked", async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ tool_calls: [{ id: 't1', name: 'look_at_screen', arguments: {} }] })
      .mockResolvedValueOnce({ content: 'Notes, on a grocery list.', tool_calls: [] });
    const history = [];
    const extra = { screen: { app: 'Notes' }, work: null };
    const said = await runOperator({
      request: "what's on my screen?", history, snapshot: () => 'Home', context: async () => extra, operate,
      actions: { look_at_screen: async () => ({ text: 'The frontmost window, in Notes.', image: 'data:image/jpeg;base64,QUJD' }) },
    });
    expect(said).toBe('Notes, on a grocery list.');
    expect(operate.mock.calls[0][4]).toEqual(extra);
    const tool = operate.mock.calls[1][0].find((m) => m.role === 'tool');
    expect(tool.content).toEqual([{ type: 'text', text: 'The frontmost window, in Notes.' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }]);
    expect(JSON.stringify(history)).not.toContain('QUJD');
    expect(history.find((m) => m.role === 'tool').content).toMatch(/The frontmost window, in Notes\./);
  });

  it("hands on the server's detail for a look's answer, and says its short part", async () => {
    const onDetail = vi.fn();
    const operate = vi.fn().mockResolvedValueOnce({ content: 'A sales chart, up in Q3.', detail: 'Q1 10, Q2 12, Q3 18.', tool_calls: [] });
    expect(await runOperator({ request: 'what is this chart?', history: [], snapshot: () => '', operate, onDetail, actions: {} })).toBe('A sales chart, up in Q3.');
    expect(onDetail).toHaveBeenCalledWith('Q1 10, Q2 12, Q3 18.');
  });

  it('a word result stays words', () => {
    expect(toolContent('Opened Zoom.')).toBe('Opened Zoom.');
    expect(toolContent(undefined)).toBe('Done.');
  });
});

describe("one speaker for each line (#1419's decided lines)", () => {
  it("says a decided turn's line before its calls run, and tells the action it was said", async () => {
    const order = [];
    const say = vi.fn((line) => order.push(`say:${line}`));
    const operate = vi.fn()
      .mockResolvedValueOnce({ route: 'decision', content: 'Let me open Clock.', tool_calls: [{ id: 'jev_1', name: 'operate_computer', arguments: { goal: 'set an alarm at 7am', app: 'Clock' } }] })
      .mockResolvedValueOnce({ content: 'On it.', tool_calls: [] });
    const operate_computer = vi.fn(async (_args, { said }) => { order.push(`run:${said}`); return 'Started on the computer in Clock.'; });
    await runOperator({ request: 'set an alarm at 7am', history: [], snapshot: () => '', operate, say, actions: { operate_computer } });
    expect(order).toEqual(['say:Let me open Clock.', 'run:Let me open Clock.']);
  });

  it("sends GPT-Live's own handing-over line before the request, which stays last; the history has it once, as heard", async () => {
    const operate = vi.fn().mockResolvedValue({ content: 'Done.', tool_calls: [] });
    const history = [];
    await runOperator({ request: 'open Notes', filler: 'One moment.', history, snapshot: () => '', operate, actions: {} });
    const sent = operate.mock.calls[0][0];
    expect(sent.slice(-2)).toEqual([{ role: 'assistant', content: 'One moment.' }, { role: 'user', content: 'open Notes' }]);
    expect(history.map((m) => m.content)).toEqual(['open Notes']);
    // Heard already (noteSpoken): not sent twice.
    const heard = [{ role: 'assistant', name: 'spoken', content: 'One moment.' }];
    await runOperator({ request: 'open Notes', filler: 'One moment.', history: heard, snapshot: () => '', operate, actions: {} });
    expect(operate.mock.calls[1][0].filter((m) => m.content === 'One moment.')).toHaveLength(1);
  });
});

describe('what the computer did on earlier calls (ENG-5770 owner retest)', () => {
  const earlier = [
    { objective: 'fill the contact form with the info from the terminal', app: 'Google Chrome', status: 'done', outcome: 'Done. Last step: type "Email" (ok) in Google Chrome.', found: { name: 'Ada Lovelace', email: 'ada@example.com' }, minutes_ago: 12 },
    { objective: '', status: 'done' },
  ];

  it("joins a new call's history as finished operate_computer exchanges", () => {
    const history = [];
    seedComputerResults(history, earlier);
    expect(history).toHaveLength(2);
    expect(history[0].tool_calls[0]).toMatchObject({ id: 'ct_done_earlier_0', function: { name: 'operate_computer' } });
    expect(JSON.parse(history[1].content)).toMatchObject({ finished: true, earlier_call: true, found: { email: 'ada@example.com' }, minutes_ago: 12 });
    seedComputerResults(history, null);
    expect(history).toHaveLength(2);
  });

  it('is one line for the call to start with, naming what was found but not the values', () => {
    const line = computerRecap(earlier);
    expect(line).toBe('What you did on this computer for the user on a past call: "fill the contact form with the info from the terminal" in Google Chrome (done, found name, email, 12 min ago). "What did you do?", "what did you just do?", "do the same again" or "do it again" mean this, not your greeting: hand them to the agent, never answer them yourself.');
    expect(line).not.toContain('ada@example.com');
    expect(computerRecap([])).toBe('');
  });

  it('keeps the hand-over rule whole however long the list (ENG-5770 overnight: "what did you just do?" was answered from the greeting)', () => {
    const long = Array.from({ length: 4 }, (_, i) => ({ objective: `${'x'.repeat(200)} ${i}`, app: 'Google Chrome', status: 'done' }));
    const line = computerRecap(long);
    expect(line.length).toBeLessThanOrEqual(600);
    expect(line).toMatch(/hand them to the agent, never answer them yourself\.$/);
  });
});

describe('operate_computer with read_first, decided or from the LLM (server #1449)', () => {
  it.each(['decision', 'llm'])('a %s turn hands read_first to the action as it came', async (route) => {
    const args = { goal: 'fill the form in Chrome with the info from the terminal', app: 'Chrome', read_first: { app: 'Terminal', what: 'the contact card' } };
    const operate = vi.fn()
      .mockResolvedValueOnce({ route, content: '', tool_calls: [{ id: 'c1', name: 'operate_computer', arguments: args }] })
      .mockResolvedValueOnce({ content: 'On it.', tool_calls: [] });
    const operateComputer = vi.fn(() => 'Started on the computer.');
    await runOperator({ request: 'fill the form', history: [], snapshot: () => ({}), actions: { operate_computer: operateComputer }, operate });
    expect(operateComputer).toHaveBeenCalledWith(args, expect.anything());
  });
  // The owner's 22:40 call (made-up names): three pieces of a request the voice never handed over, then "No, you're
  // not". The operator sees what was said; a request handed over replaces the heard lines it is made of.
  it('replay 22:40: what the person said reaches the operator history, once', async () => {
    const history = [];
    for (const line of ['In Slack, find the channel', 'Acme daily', 'stats']) noteHeard(history, line);
    noteSpoken(history, "Slack is up. I'm showing the Acme daily stats channel.");
    noteHeard(history, "No, you're not");
    const operate = vi.fn(async () => ({ content: 'On it.' }));
    await runOperator({ request: "No, you're not", history, snapshot: () => 'Slack', actions: {}, operate });
    const sent = operate.mock.calls[0][0];
    expect(sent.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['In Slack, find the channel', 'Acme daily', 'stats', "No, you're not"]);
    expect(sent.filter((m) => m.name === 'heard').map((m) => m.content)).toEqual(['In Slack, find the channel', 'Acme daily', 'stats']);
    noteHeard(history, '');
    expect(history.filter((m) => m.name === 'heard')).toHaveLength(3);
  });
});
