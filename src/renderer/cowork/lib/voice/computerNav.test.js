import { describe, expect, it, vi } from 'vitest';
import {
  APP_POLL_MS, APP_READY_MS, CLIENT_SLIP, CONFIRM_TIMEOUT_S, LOOK_CLOSER, LOOK_CLOSER_MS, MAX_NONE, MAX_STEPS, READS, RESCUES, STEP_FORMAT, TAB_BROWSER, confirmQuestion, confirmStep, foundInputs, itemFor, missingQuestion, needsConfirmation,
  STEP_CAN, leavesFieldsEmpty, objectiveNames, onScreen, readLines, readsAgain, readResult, readText, recordedObserve, runComputerTask, stepState, stepTabs, stuckContext, tabAsked, withText,
} from './computerNav';
import { createTaskState } from './taskState';
import { routeIntent } from './intent';
import TERMINAL_OBSERVE from '../../../../main/__fixtures__/computer-contract/observe-terminal.json';

// The helper's element table, as main's observe answers it.
const TABLE = [
  { n: 1, role: 'searchfield', name: 'Search', value: '', enabled: true, focused: false, path: 'Top', x: 10, y: 10 },
  { n: 2, role: 'button', name: 'Contacts', value: '', enabled: true, focused: false, path: '', x: 20, y: 10 },
  { n: 3, role: 'button', name: 'Meet', value: '', enabled: true, focused: false, path: '', x: 30, y: 10 },
];
const observation = (items = TABLE) => ({
  frame: { seq: 1, jpeg_b64: null }, elements: { app: 'zoom.us', table_id: 't1', items }, frontmost: { app: 'zoom.us' },
});
const read = (items = TABLE) => ({ observation: observation(items), window_title: 'Zoom', read_ms: 40 });
const SHOT = { observation: { frame: { seq: 2, jpeg_b64: 'QUJD', width: 768, height: 480 }, elements: null }, read_ms: 90 };
// The /act body the server answers for a call (voice_tools.act_request).
const actOf = (name, args) => {
  const n = Number(/^c(\d+)$/.exec(String(args.target || ''))?.[1]);
  const at = TABLE.find((i) => i.n === n);
  if (name === 'press_key') return { frame_seq: 1, table_id: 't1', commands: [{ op: 'press', keys: [args.key] }] };
  if (!at) return null;
  if (name === 'click') return { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_press', n }] };
  if (name === 'type') return { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_type', n, input: args.input }] };
  if (name === 'scroll') return { frame_seq: 1, table_id: 't1', commands: [{ op: 'scroll', x: at.x, y: at.y, dx: 0, dy: 400 }] };
  return null;
};
const call = (name, args = {}, p = 0.95) => ({ tool_calls: [{ id: 'x', name, arguments: args, p }], model: 'jev', ms: 300, act: actOf(name, args) });
const none = () => ({ tool_calls: [], fast_path: true, model: 'jev', act: null });
const OPS = { el_press: 'click', el_type: 'type', press: 'press_key', scroll: 'scroll' };

/* A nav whose reads change after each act, unless `still`. `shot` answers a window observe. */
function fakeNav({ reads = null, acts = {}, still = false, shot = SHOT, items = TABLE } = {}) {
  let n = 0;
  return vi.fn(async (op, args) => {
    if (op === 'observe' && args.window) return shot;
    if (op === 'observe') {
      if (reads) return reads.shift() ?? read(items);
      return read(items.map((c) => ({ ...c, value: still ? '' : `${n}` })));
    }
    if (op === 'act_body') {
      n += 1;
      const first = args.body.commands[0];
      return acts[OPS[first.op]] ?? { ok: true, label: items.find((c) => c.n === first.n)?.name || first.keys?.[0] };
    }
    return {};
  });
}
/** Whether nav ran an /act body on table item `n` (confirmed or not). */
// The window never says a step is confirmed or what asks: main keeps both.
const actedOn = (n) => ['act_body', { body: expect.objectContaining({ commands: [expect.objectContaining({ n })] }) }];
const acts = (nav) => nav.mock.calls.filter((c) => c[0] === 'act_body');
const task = (extra = {}) => createTaskState({ text: 'open contacts and search for Ana', inputs: { contact: 'Ana' }, app: 'zoom.us', ...extra });

describe('needsConfirmation', () => {
  const button = (label) => ({ role: 'AXButton', label });
  it.each(['Delete Note', 'Delete', 'Move to Trash', 'Remove', 'Empty Trash'])('by default a button %j does: deleting asks', (label) => {
    expect(needsConfirmation(button(label))).toBe(true);
  });
  it.each(['Meet', 'Join', 'Send', 'Post', 'Call', 'Video call'])('by default a button %j does: sending and calling ask', (label) => {
    expect(needsConfirmation(button(label))).toBe(true);
  });
  it.each(['Buy now', 'Pay'])('by default a button %j does not: buying and paying go ahead', (label) => {
    expect(needsConfirmation(button(label))).toBe(false);
  });
  it('asks for the categories the switches turn on, and nothing with them all off', () => {
    expect(needsConfirmation(button('Meet'), { delete: true, buy: false, send: true })).toBe(true);
    expect(needsConfirmation(button('Buy now'), { delete: true, buy: true, send: false })).toBe(true);
    expect(needsConfirmation(button('Buy now'), { delete: true, buy: false, send: true })).toBe(false);
    expect(needsConfirmation(button('Delete'), { delete: false, buy: false, send: false })).toBe(false);
  });
  it.each(['Contacts', 'Phone, 4 of 6', 'Callout', 'Search'])('a button %j does not, for a safe goal', (label) => {
    expect(needsConfirmation(button(label))).toBe(false);
  });
  it('a checkbox or a tab never does, whatever its label', () => {
    expect(needsConfirmation({ role: 'AXCheckBox', label: 'Send me a copy' })).toBe(false);
    expect(needsConfirmation({ role: 'AXTab', label: 'Phone' })).toBe(false);
  });
  it('the objective alone never asks: only the risky control does', () => {
    expect(needsConfirmation(button('Contacts'), 'start a Zoom call with Ana')).toBe(false);
    expect(needsConfirmation(button('OK'), 'delete my account')).toBe(false);
  });
});

describe('confirmQuestion', () => {
  it.each([
    ['Call', { contact: 'Sam Rivera' }, 'zoom.us', 'Call Sam Rivera?'],
    ['Meet', { contact: 'Ana' }, 'zoom.us', 'Meet Ana?'],
    ['Send', { to: 'Bo' }, 'Mail', 'Send to Bo?'],
    ['Delete Note', {}, 'Notes', 'Delete Note in Notes?'],
    ['Call Ana', { contact: 'Ana' }, 'zoom.us', 'Call Ana in zoom.us?'],
    ['', {}, '', 'Go ahead?'],
  ])('%j with %j in %j asks %j', (label, inputs, app, question) => {
    expect(confirmQuestion(label, inputs, app)).toBe(question);
  });
});

describe('confirmStep: one pending confirmation, two ways to answer', () => {
  const pending = () => new Promise(() => {});
  it('a spoken yes resolves it and closes the pill', async () => {
    const t = task();
    const nav = vi.fn((op) => (op === 'confirm' ? pending() : Promise.resolve({})));
    const yes = confirmStep(t, nav, 'Call Ana?', 'c3');
    expect(nav).toHaveBeenCalledWith('confirm', { summary: 'Call Ana?', target: 'c3', countdown_s: CONFIRM_TIMEOUT_S });
    expect(t.get()).toMatchObject({ status: 'waiting_confirm', note: 'Call Ana?' });
    t.confirm(true);
    await expect(yes).resolves.toBe(true);
    expect(nav).toHaveBeenCalledWith('dismiss_confirm', {});
    expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(1);
  });

  it('a yes on the pill resolves it: nothing is asked again and the spoken side is answered', async () => {
    const t = task();
    const nav = vi.fn(async (op) => (op === 'confirm' ? { approved: true, reason: 'approve', shown: true } : {}));
    await expect(confirmStep(t, nav, 'Call Ana?', 'c3')).resolves.toBe(true);
    expect(t.get().status).toBe('running');
    // Answered already: a late spoken yes finds nothing waiting.
    expect(t.confirm(true)).toBe(false);
    expect(nav).not.toHaveBeenCalledWith('dismiss_confirm', {});
  });

  it.each([
    ['timeout', "Call Ana? It didn't go through: no answer."],
    ['escape', "Call Ana? It didn't go through: Esc pressed."],
    ['deny', "Call Ana? It didn't go through: the person said no."],
  ])('a pill %s is a no, and the note says it did not go through', async (reason, note) => {
    const t = task();
    const nav = vi.fn(async (op) => (op === 'confirm' ? { approved: false, reason, shown: true } : {}));
    await expect(confirmStep(t, nav, 'Call Ana?', 'c3')).resolves.toBe(false);
    expect(t.get()).toMatchObject({ status: 'stopped', note });
  });

  it('with no pill, no spoken answer within the voice timeout (20 s) is a no', async () => {
    vi.useFakeTimers();
    try {
      const t = task();
      const nav = vi.fn(async (op) => (op === 'confirm' ? { approved: false, reason: 'no_widget', shown: false } : {}));
      const yes = confirmStep(t, nav, 'Call Ana?', 'c3');
      await vi.advanceTimersByTimeAsync(CONFIRM_TIMEOUT_S * 1000 - 100);
      expect(t.get().status).toBe('waiting_confirm');
      await vi.advanceTimersByTimeAsync(2000);
      await expect(yes).resolves.toBe(false);
      expect(t.get()).toMatchObject({ status: 'stopped', note: "Call Ana? It didn't go through: no answer." });
      expect(CONFIRM_TIMEOUT_S).toBe(20);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('stepState', () => {
  it("sends the helper's observe answer as is, with the objective, 8 input names and 9 last steps", () => {
    const inputs = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`in${i}`, 'v']));
    const t = createTaskState({ text: 'x', inputs });
    for (let i = 0; i < 12; i += 1) t.addStep({ action: 'scroll', target_label: 'List', result: 'ok' });
    const observe = observation();
    const state = stepState(t.get(), observe);
    expect(state.observe).toBe(observe);
    expect(state.objective).toBe('x');
    expect(state.inputs).toHaveLength(8);
    expect(state.last_steps).toHaveLength(9);
    expect(state.last_steps.at(-1)).toBe('12. scroll "List": ok');
  });

  it('carries input names, never their values', () => {
    const state = stepState(task().get(), observation());
    expect(state).toMatchObject({ objective: 'open contacts and search for Ana', inputs: ['contact'], last_steps: [] });
    expect(JSON.stringify(state)).not.toContain('"Ana"');
  });
});

describe('withText and itemFor', () => {
  it("fills a typed input's text in place of its name, and refuses an input the task wasn't given", () => {
    const body = { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_type', n: 1, input: 'contact' }] };
    expect(withText(body, { contact: 'Ana' })).toEqual({ frame_seq: 1, table_id: 't1', commands: [{ op: 'el_type', n: 1, text: 'Ana' }] });
    expect(withText(body, {})).toBeNull();
    expect(withText({ commands: [{ op: 'el_press', n: 2 }] })).toEqual({ commands: [{ op: 'el_press', n: 2 }] });
  });

  it("names the table item by the step's target, the table's own n", () => {
    expect(itemFor(TABLE, 'c3')?.name).toBe('Meet');
    expect(itemFor(TABLE, 'c9')).toBeNull();
    expect(itemFor(TABLE, 'x')).toBeNull();
  });
});

describe('runComputerTask', () => {
  it('steps until done, typing the input by name, and records each step', async () => {
    const t = task();
    const nav = fakeNav();
    const record = vi.fn();
    const decide = vi.fn()
      .mockResolvedValueOnce(call('click', { target: 'c2' }))
      .mockResolvedValueOnce(call('type', { target: 'c1', input: 'contact' }))
      .mockResolvedValueOnce(call('press_key', { key: 'return' }))
      .mockResolvedValueOnce(call('done'));
    const final = await runComputerTask(t, { nav, decide, record });
    expect(final.status).toBe('done');
    expect(final.steps.map((s) => [s.action, s.target_label, s.result])).toEqual([
      ['click', 'Contacts', 'ok'], ['type', 'Search', 'ok'], ['press_key', 'return', 'ok'],
    ]);
    expect(nav).toHaveBeenCalledWith('act_body', {
      body: { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_type', n: 1, text: 'Ana' }] },
    });
    // The decision gets the observe answer; the server ranks and cuts it.
    expect(decide.mock.calls[0][0].state.observe).toEqual(observation(TABLE.map((c) => ({ ...c, value: '0' }))));
    // The server builds the step tools from the state: none are sent.
    expect(decide.mock.calls[0][0].purpose).toBe('voice_step');
    expect(decide.mock.calls[0][0]).not.toHaveProperty('tools');
    // The decision never sees what an input holds.
    expect(JSON.stringify(decide.mock.calls.map((c) => c[0].state))).not.toContain('"Ana"');
    expect(record).toHaveBeenCalledTimes(4);
    expect(record.mock.calls[1][0]).toMatchObject({
      format: STEP_FORMAT, n: 2, app: 'zoom.us', objective: { text: t.get().objective.text, inputs: ['contact'] },
      chosen: { name: 'type', arguments: { target: 'c1', input: 'contact' }, p: 0.95 }, expected: null, frame: null,
    });
    expect(record.mock.calls[1][0].history).toEqual(['1. click "Contacts": ok']);
    // step/2: the observe answer and the labelled controls, recorded live.
    expect(STEP_FORMAT).toBe('voice_agent.step/2');
    expect(record.mock.calls[1][0]).toMatchObject({ recorded_by: 'live', observe: { elements: expect.any(Object) } });
    expect(record.mock.calls[1][0].candidates[0]).toMatchObject({ id: 'c1', label: expect.any(String) });
  });

  it(`asks the person after ${MAX_NONE} unsure answers in a row, with no consult to ask first`, async () => {
    const t = task();
    const decide = vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(call('click', { target: 'c2' }))
      .mockResolvedValueOnce(none()).mockResolvedValueOnce(none());
    const running = runComputerTask(t, { nav: fakeNav(), decide, frames: false });
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
    expect(t.get().note).toBe('I can\'t get to "Contacts" in zoom.us. Can you point me to it?');
    expect(decide).toHaveBeenCalledTimes(4);
    t.stop();
    expect((await running).status).toBe('stopped');
  });

  it(`stops at ${MAX_STEPS} steps`, async () => {
    const steps = [['click', 'c1'], ['click', 'c2'], ['scroll', 'c1'], ['scroll', 'c2'], ['scroll', 'c3'], ['type', 'c1']];
    let k = 0;
    const decide = vi.fn(async () => {
      const [name, target] = steps[k % steps.length];
      k += 1;
      return call(name, { target, direction: 'down', input: 'contact' });
    });
    const final = await runComputerTask(task(), { nav: fakeNav(), decide });
    expect(final.status).toBe('blocked');
    expect(final.steps).toHaveLength(MAX_STEPS);
    expect(final.note).toBe(`That took more than ${MAX_STEPS} steps.`);
  });

  it('is blocked when it needs the person', async () => {
    const final = await runComputerTask(task(), { nav: fakeNav(), decide: async () => call('ask_person') });
    expect(final).toMatchObject({ status: 'blocked', note: 'I need you to take over in zoom.us.' });
  });

  it.each([
    ['a read error', { reads: [{ error: 'zoom.us has no window open.' }] }, call('done'), 'zoom.us has no window open.'],
    ['an act error', { acts: { click: { error: 'The window changed before I could act.' } } }, call('click', { target: 'c2' }), 'The window changed before I could act.'],
    ['an input it was not given', {}, call('type', { target: 'c1', input: 'subject' }), 'There was nothing to type.'],
  ])('fails on %s', async (_what, navArgs, answer, note) => {
    const final = await runComputerTask(task(), { nav: fakeNav(navArgs), decide: async () => answer });
    expect(final).toMatchObject({ status: 'failed', note });
  });

  it('fails when the decision fails', async () => {
    const final = await runComputerTask(task(), { nav: fakeNav(), decide: async () => { throw new Error('409'); } });
    expect(final).toMatchObject({ status: 'failed', note: 'The decision failed (409).' });
  });

  it('opens the app once when it is not open', async () => {
    const openApp = vi.fn(async () => 'Opened Zoom.');
    const nav = fakeNav({ reads: [{ error: "zoom.us isn't open." }, read()] });
    const final = await runComputerTask(task(), { nav, decide: async () => call('done'), openApp, wait: async () => {} });
    expect(openApp).toHaveBeenCalledWith('zoom.us');
    expect(final.status).toBe('done');
  });

  it("launches an app that isn't running: says so once, waits for its window, never fails as not open", async () => {
    const openApp = vi.fn(async () => 'Opened Clock.');
    const say = vi.fn();
    const resolveApp = vi.fn(async () => ({ app: { name: 'Clock', bundle: 'com.apple.clock' } }));
    const nav = fakeNav({ reads: [{ error: "com.apple.clock isn't open." }, { error: "com.apple.clock isn't open." }, read()] });
    const t = createTaskState({ text: 'set an alarm at 7am', app: 'clock' });
    const final = await runComputerTask(t, { nav, decide: async () => call('done'), openApp, resolveApp, say, wait: async () => {} });
    expect(say).toHaveBeenCalledWith('Let me open Clock.');
    expect(say).toHaveBeenCalledTimes(1);
    expect(openApp).toHaveBeenCalledWith('Clock');
    // Not open twice, then its window, then once more until the read settles (just launched).
    expect(nav.mock.calls.filter(([op]) => op === 'observe').map(([, a]) => a.app)).toEqual(['com.apple.clock', 'com.apple.clock', 'com.apple.clock', 'com.apple.clock']);
    expect(final.status).toBe('done');
  });

  it("doesn't say it opens the app when the operator just said so (one speaker)", async () => {
    const say = vi.fn();
    const nav = fakeNav({ reads: [{ error: "Clock isn't open." }, read()] });
    await runComputerTask(createTaskState({ text: 'alarm', app: 'Clock' }), {
      nav, decide: async () => call('done'), openApp: async () => 'Opened Clock.', say, announced: 'Let me open Clock.', wait: async () => {},
    });
    expect(say).not.toHaveBeenCalled();
  });

  it('gives up on a launched window after 5 s, and on an app this computer does not have, with a clear line', async () => {
    let t0 = 0;
    const nav = fakeNav({ reads: Array(20).fill({ error: "Clock isn't open." }) });
    const slow = await runComputerTask(createTaskState({ text: 'alarm', app: 'Clock' }), {
      nav, decide: async () => call('done'), openApp: async () => 'Opened Clock.', wait: async () => { t0 += APP_POLL_MS; }, now: () => t0,
    });
    expect(slow).toMatchObject({ status: 'failed', note: "Clock isn't open." });
    expect(nav.mock.calls.filter(([op]) => op === 'observe').length).toBeLessThanOrEqual(APP_READY_MS / APP_POLL_MS + 2);
    const nav2 = fakeNav();
    const missing = await runComputerTask(createTaskState({ text: 'set an alarm', app: 'Alarms' }), {
      nav: nav2, decide: vi.fn(), openApp: vi.fn(), resolveApp: async () => ({ none: true }),
    });
    expect(missing).toMatchObject({ status: 'failed', note: "I couldn't find an app called Alarms on this computer." });
    expect(nav2).not.toHaveBeenCalled();
    const unopenable = await runComputerTask(createTaskState({ text: 'x', app: 'Clock' }), {
      nav: fakeNav({ reads: [{ error: "Clock isn't open." }] }), decide: vi.fn(), openApp: async () => "I couldn't find an app called Clock on this Mac.", wait: async () => {},
    });
    expect(unopenable.note).toBe("I couldn't find an app called Clock on this Mac.");
  });

  it("ends on the person's stop between steps (a takeover, the menu bar), and its first read clears an older one", async () => {
    const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValue(call('done'));
    const nav = fakeNav({ reads: [read(), { error: 'Stopped by the person.', stopped: 'user_input' }] });
    const final = await runComputerTask(task(), { nav, decide });
    expect(final).toMatchObject({ status: 'stopped', note: 'Stopped by the person.' });
    const reads = nav.mock.calls.filter(([op, a]) => op === 'observe' && !a.window).map(([, a]) => a.fresh === true);
    expect(reads).toEqual([true, false]);
  });

  it('a hang-up aborts the decision in flight at once, with no failure said', async () => {
    const t = task();
    let signal;
    const decide = vi.fn(({ signal: given }) => { signal = given; return new Promise((_, reject) => { given.addEventListener('abort', () => reject(new Error('aborted'))); }); });
    const running = runComputerTask(t, { nav: fakeNav(), decide });
    await vi.waitFor(() => expect(decide).toHaveBeenCalled());
    t.stop('The call ended.');
    expect(signal.aborted).toBe(true);
    expect(await running).toMatchObject({ status: 'stopped', note: 'The call ended.' });
  });

  it('marks a click that changed nothing on screen', async () => {
    const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('done'));
    const final = await runComputerTask(task(), { nav: fakeNav({ still: true }), decide });
    expect(final.steps[0].result).toBe('ok, nothing changed on screen');
  });

  describe('the confirmation guard', () => {
    // "Sending, posting or calling" turned on: Zoom's "Meet" asks.
    const SEND_ON = () => ({ delete: true, buy: false, send: true });
    const withDelete = [...TABLE, { n: 4, role: 'button', name: 'Delete', value: '', enabled: true, focused: false, path: '', x: 40, y: 10 }];
    const clickDelete = { ...call('click', { target: 'c4' }), act: { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_press', n: 4 }] } };

    it('with sending switched off clicks "Meet" with no question, and asks before "Delete"', async () => {
      const nav = fakeNav();
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(task({ text: 'start a Zoom call with Ana' }), { nav, decide, askBefore: () => ({ delete: true, buy: false, send: false }) });
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith(...actedOn(3, false));
      expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(0);
      const t = task({ text: 'delete the note', inputs: {} });
      const base = fakeNav({ items: withDelete });
      const nav2 = vi.fn((op, args) => (op === 'confirm' ? new Promise(() => {}) : base(op, args)));
      const running = runComputerTask(t, { nav: nav2, decide: vi.fn().mockResolvedValueOnce(clickDelete).mockResolvedValueOnce(call('done')) });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      expect(t.get().note).toBe('Delete in zoom.us?');
      t.confirm(true);
      expect((await running).status).toBe('done');
      expect(nav2).toHaveBeenCalledWith(...actedOn(4, true));
    });

    it('with every switch off, nothing asks, deleting included', async () => {
      const nav = fakeNav({ items: withDelete });
      const off = () => ({ delete: false, buy: false, send: false });
      const final = await runComputerTask(task(), { nav, decide: vi.fn().mockResolvedValueOnce(clickDelete).mockResolvedValueOnce(call('done')), askBefore: off });
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith(...actedOn(4));
      expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(0);
    });

    it('asks once, at the risky click only: not before the task, not at a safe click of a risky goal', async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const nav = fakeNav();
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('click', { target: 'c3' }))
        .mockResolvedValueOnce(call('done'));
      const running = runComputerTask(t, { nav, decide, askBefore: SEND_ON });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      // "Contacts" went ahead with no question; "Meet" waits, naming the action and who.
      expect(nav).toHaveBeenCalledWith(...actedOn(2, false));
      expect(acts(nav)).toHaveLength(1);
      expect(t.get().note).toBe('Meet Ana?');
      t.confirm(true);
      const final = await running;
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith(...actedOn(3, true));
      // The same action is not asked twice.
      expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(1);
    });

    it('stops when the person says no', async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const nav = fakeNav();
      const running = runComputerTask(t, { nav, decide: async () => call('click', { target: 'c3' }), askBefore: SEND_ON });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      t.confirm(false);
      expect((await running).status).toBe('stopped');
      expect(acts(nav)).toHaveLength(0);
    });

    it("shows the helper's confirm pill beside the control, and closes it on a spoken yes", async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const base = fakeNav();
      // The pill stays up until it is closed.
      const nav = vi.fn((op, args) => (op === 'confirm' ? new Promise(() => {}) : base(op, args)));
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      const running = runComputerTask(t, { nav, decide, askBefore: SEND_ON });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      expect(nav).toHaveBeenCalledWith('confirm', { summary: 'Meet Ana?', target: 'c3', countdown_s: CONFIRM_TIMEOUT_S });
      t.confirm(true);
      expect((await running).status).toBe('done');
      expect(nav).toHaveBeenCalledWith('dismiss_confirm', {});
      // The spoken yes is reported, so main allows that one click.
      expect(nav).toHaveBeenCalledWith('confirm_spoken', {});
    });

    it('a yes on the pill goes on without a spoken one', async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const base = fakeNav();
      const nav = vi.fn(async (op, args) => (op === 'confirm' ? { approved: true, reason: 'approve', shown: true } : base(op, args)));
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      expect((await runComputerTask(t, { nav, decide, askBefore: SEND_ON })).status).toBe('done');
      expect(nav).toHaveBeenCalledWith(...actedOn(3, true));
      expect(nav).not.toHaveBeenCalledWith('dismiss_confirm', {});
      expect(nav).not.toHaveBeenCalledWith('confirm_spoken', {});
    });

    it.each(['timeout', 'escape'])('the pill running out (%s) is a no', async (reason) => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const base = fakeNav();
      const nav = vi.fn(async (op, args) => (op === 'confirm' ? { approved: false, reason, shown: true } : base(op, args)));
      const final = await runComputerTask(t, { nav, decide: async () => call('click', { target: 'c3' }), askBefore: SEND_ON });
      expect(final.status).toBe('stopped');
      expect(acts(nav)).toHaveLength(0);
    });

    it('with no pill to show, waits for the spoken answer', async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const base = fakeNav();
      const nav = vi.fn(async (op, args) => (op === 'confirm' ? { approved: false, reason: 'no_widget', shown: false } : base(op, args)));
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      const running = runComputerTask(t, { nav, decide, askBefore: SEND_ON });
      await vi.waitFor(() => expect(nav).toHaveBeenCalledWith('confirm', expect.anything()));
      await Promise.resolve();
      expect(t.get().status).toBe('waiting_confirm');
      t.confirm(true);
      expect((await running).status).toBe('done');
    });

    it('does not ask before ticking a checkbox, even one that says send', async () => {
      const t = task({ text: 'send support a message' });
      const box = [...TABLE, { n: 4, role: 'checkbox', name: 'Send me a copy', value: '0', enabled: true, focused: false, path: '', x: 40, y: 10 }];
      const nav = fakeNav({ items: box });
      const decide = vi.fn().mockResolvedValueOnce({ ...call('click', { target: 'c4' }), act: { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_press', n: 4 }] } })
        .mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(t, { nav, decide, askBefore: SEND_ON });
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith(...actedOn(4, false));
    });

    it('observes the app with no hint: the server ranks against the objective', async () => {
      const nav = fakeNav();
      await runComputerTask(task(), { nav, decide: async () => call('done') });
      expect(nav).toHaveBeenCalledWith('observe', { app: 'zoom.us', text: true, fresh: true });
    });

    it('fails a decided step the server gave no /act body for', async () => {
      const final = await runComputerTask(task(), { nav: fakeNav(), decide: async () => ({ ...call('click', { target: 'c2' }), act: null }) });
      expect(final).toMatchObject({ status: 'failed', note: 'The step came back with nothing to do.' });
    });

    it("asks when main refuses a risky control's click, for a goal that looked safe", async () => {
      const t = task();
      let refused = false;
      const nav = vi.fn(async (op) => {
        if (op === 'observe') return read();
        if (op === 'act_body' && !refused) { refused = true; return { ask: 'Meet' }; }
        return { ok: true, label: 'Meet' };
      });
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      // This window's copy says nothing asks; main's own switches do.
      const running = runComputerTask(t, { nav, decide, askBefore: () => ({ delete: true, buy: false, send: false }) });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      t.confirm(true);
      expect((await running).status).toBe('done');
      // The same step, on the same table, at once: never re-read, so the yes still fits it.
      const ops = nav.mock.calls.map(([op]) => op).filter((op) => op !== 'confirm' && op !== 'dismiss_confirm' && op !== 'record' && op !== 'apps' && op !== 'go_to_window');
      expect(ops.slice(0, 4)).toEqual(['observe', 'act_body', 'confirm_spoken', 'act_body']);
    });

    it('a Return main holds as a send (a chat\'s message box) asks about that box, so its yes lets the key through', async () => {
      const t = task();
      let refused = false;
      const nav = vi.fn(async (op) => {
        if (op === 'observe') return read();
        if (op === 'act_body' && !refused) { refused = true; return { ask: 'Send "see you at 3"', label: 'Message #general', target: 'c7' }; }
        if (op === 'confirm') return new Promise(() => {});
        return { ok: true, label: 'Message #general' };
      });
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c1' })).mockResolvedValueOnce(call('done'));
      const running = runComputerTask(t, { nav, decide });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      expect(nav).toHaveBeenCalledWith('confirm', expect.objectContaining({ target: 'c7' }));
      t.confirm(true);
      expect((await running).status).toBe('done');
    });

    it('a dry run stops before the click and says so', async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const nav = fakeNav({ acts: { click: { dryRun: true, label: 'Meet' } } });
      const running = runComputerTask(t, { nav, decide: async () => call('click', { target: 'c3' }), askBefore: SEND_ON });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      t.confirm(true);
      const final = await running;
      expect(final).toMatchObject({ status: 'stopped', note: 'Dry run: stopped before clicking "Meet".' });
      expect(final.steps.at(-1).result).toBe('dry run: stopped before it');
    });
  });

  it('takes a new objective at the next step and stops when the task is stopped', async () => {
    const t = task();
    const decide = vi.fn(async ({ state }) => {
      if (state.objective === 'open settings') { t.stop(); return call('done'); }
      t.setObjective({ text: 'open settings' });
      return call('click', { target: 'c2' });
    });
    const final = await runComputerTask(t, { nav: fakeNav(), decide });
    expect(final.status).toBe('stopped');
    expect(decide.mock.calls.map((c) => c[0].state.objective)).toEqual(['open contacts and search for Ana', 'open settings']);
  });

  describe('frames', () => {
    it('when no step clears the threshold, captures the window and asks the same step again with it', async () => {
      const nav = fakeNav();
      const record = vi.fn();
      const decide = vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(task(), { nav, decide, record });
      expect(nav).toHaveBeenCalledWith('observe', { app: 'zoom.us', window: true, quiet: true });
      expect(decide.mock.calls[1][0]).toMatchObject({ purpose: 'voice_step', images: ['data:image/jpeg;base64,QUJD'] });
      expect(decide.mock.calls[1][0].state).toEqual(decide.mock.calls[0][0].state);
      expect(decide.mock.calls[1][0]).not.toHaveProperty('tools');
      expect(nav).toHaveBeenCalledWith(...actedOn(2, false));
      expect(final.status).toBe('done');
      // The step records the frame's size and timing, never the image.
      expect(record.mock.calls[0][0].frame).toMatchObject({ width: 768, height: 480, bytes: 3, capture_ms: 90, why: 'below threshold', cleared: true });
      expect(JSON.stringify(record.mock.calls[0][0])).not.toContain('QUJD');
    });

    it('acts only if the answer with the frame clears the threshold', async () => {
      const nav = fakeNav();
      const t = task();
      const decide = vi.fn().mockResolvedValue(none());
      const running = runComputerTask(t, { nav, decide });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
      expect(acts(nav)).toHaveLength(0);
      expect(decide).toHaveBeenCalledTimes(4);
      t.stop();
      await running;
    });

    it('with no labelled control, asks with a frame even after a sure answer', async () => {
      const bare = TABLE.map((c) => ({ ...c, name: '' }));
      const nav = fakeNav({ items: bare });
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(task(), { nav, decide });
      expect(decide.mock.calls[1][0].images).toHaveLength(1);
      expect(final.status).toBe('done');
      expect(acts(nav)).toHaveLength(0);
      expect(JSON.stringify(decide.mock.calls[1][0].state)).not.toContain('QUJD');
    });

    it('a sure step on labelled controls never captures', async () => {
      const nav = fakeNav();
      await runComputerTask(task(), { nav, decide: vi.fn().mockResolvedValueOnce(call('done')) });
      expect(nav).not.toHaveBeenCalledWith('observe', expect.objectContaining({ window: true }));
    });

    it('without a frame (no Screen Recording), goes on without one and says why on the step', async () => {
      const nav = fakeNav({ shot: { error: 'Screen Recording is off.' } });
      const record = vi.fn();
      const decide = vi.fn().mockResolvedValue(none());
      const t = task();
      const running = runComputerTask(t, { nav, decide, record });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
      t.stop();
      await running;
      expect(decide).toHaveBeenCalledTimes(2);
      expect(record.mock.calls[0][0].frame).toEqual({ error: 'Screen Recording is off.', why: 'below threshold' });
    });

    it('with frames off, never captures', async () => {
      const nav = fakeNav();
      const t = task();
      const running = runComputerTask(t, { nav, frames: false, decide: vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(none()) });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
      t.stop();
      await running;
      expect(nav).not.toHaveBeenCalledWith('observe', expect.objectContaining({ window: true }));
    });
  });
});

describe('stuckContext and leavesFieldsEmpty (the rescue)', () => {
  it('tells why, the running apps, the other windows and the last terminal lines, within 2000 characters', () => {
    const observe = { ...TERMINAL_OBSERVE, elements: { ...TERMINAL_OBSERVE.elements, other_windows: ['Notes'] } };
    const text = stuckContext('loop', observe, ['Terminal', 'Google Chrome']);
    expect(text).toMatch(/^Why it is stuck: the steps are going round in a loop\.\nRunning apps: Terminal, Google Chrome\.\nThe app's other windows: Notes\./);
    expect(text).toContain("The window's last lines:");
    expect(stuckContext('x'.repeat(3000), {}, []).length).toBe(2000);
  });

  it('a done leaves fields empty only with an empty text field and fewer typed steps than inputs', () => {
    const state = { objective: { inputs: { name: 'A', email: 'b' } }, steps: [{ action: 'type', result: 'ok' }] };
    const field = (value) => [{ role: 'textfield', value, enabled: true }];
    expect(leavesFieldsEmpty(state, field(''))).toBe(true);
    expect(leavesFieldsEmpty(state, field('A'))).toBe(false);
    expect(leavesFieldsEmpty({ ...state, steps: [...state.steps, { action: 'type', result: 'ok' }] }, field(''))).toBe(false);
    expect(leavesFieldsEmpty({ objective: { inputs: {} }, steps: [] }, field(''))).toBe(false);
  });
});

describe('the stuck ladder (ENG-5770)', () => {
  // Unsure twice in a row (frames off): stuck. Then done.
  const unsureTwice = (then = call('done')) => vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(none()).mockResolvedValueOnce(then);

  it('first asks the reasoning model, with the window and why it is stuck; says nothing when quick; steps with its plan', async () => {
    const consult = vi.fn(async () => ({ id: 'k1', plan: ['Click Contacts', 'Search for Ana'], next: null, confident: true }));
    const consultOutcome = vi.fn();
    const say = vi.fn();
    const decide = unsureTwice();
    const t = task();
    const doing = [];
    t.subscribe((s) => { if (s.doing) doing.push(s.doing.action); });
    const final = await runComputerTask(t, { nav: fakeNav(), decide, frames: false, consult, consultOutcome, say });
    // The plan worked: the server may keep it as a lesson.
    expect(consultOutcome).toHaveBeenCalledWith('k1', true);
    expect(final.status).toBe('done');
    expect(consult).toHaveBeenCalledTimes(1);
    const body = consult.mock.calls[0][0];
    expect(body).toMatchObject({ mode: 'help', objective: 'open contacts and search for Ana', app: 'zoom.us', inputs: ['contact'], images: ['data:image/jpeg;base64,QUJD'] });
    expect(body.stuck).toMatch(/^Why it is stuck: the step model had no confident step, twice in a row\./);
    expect(body.observe.frame.jpeg_b64).toBeNull();
    // A quick look: no line of its own.
    expect(say).not.toHaveBeenCalled();
    expect(doing).toContain('help');
    expect(decide.mock.calls[2][0].state.last_steps[0]).toBe('Plan: Click Contacts; Search for Ana');
  });

  it("runs the reasoning model's step at once, on the same read and through the same act path, then goes back to the fast path", async () => {
    const consult = vi.fn(async () => ({ id: 'k2', plan: [], next: { name: 'click', arguments: { target: 'c2' } }, act: actOf('click', { target: 'c2' }), confident: true }));
    const decide = unsureTwice();
    const nav = fakeNav();
    const log = vi.fn();
    const final = await runComputerTask(task(), { nav, decide, frames: false, consult, log });
    expect(final.status).toBe('done');
    expect(acts(nav)).toHaveLength(1);
    expect(nav).toHaveBeenCalledWith(...actedOn(2));
    expect(final.steps.find((st) => st.action === 'click')).toMatchObject({ target_label: 'Contacts', result: 'ok' });
    // Back to the fast path: the step after it was decided.
    expect(decide).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ rescue: 1, reason: 'unsure', next: 'click', confident: true }));
  });

  it(`still stuck after ${RESCUES} looks, each with the window now and as it was at the last one, asks the person`, async () => {
    const consult = vi.fn(async () => ({ plan: ['Open the Meetings tab'], confident: true }));
    const say = vi.fn();
    const decide = vi.fn(async () => none());
    const nav = fakeNav();
    const t = task();
    const running = runComputerTask(t, { nav, decide, frames: false, consult, say });
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
    expect(consult).toHaveBeenCalledTimes(RESCUES);
    expect(consult.mock.calls[1][0].images).toEqual(['data:image/jpeg;base64,QUJD', 'data:image/jpeg;base64,QUJD']);
    // One short sentence: never the plan, the window or the objective.
    expect(t.get().note).toBe('I\'m stuck in zoom.us. Where should I go?');
    expect(acts(nav)).toHaveLength(0);
    t.stop();
    await running;
  });

  it('a done that leaves a field empty with an input never typed gets a look first (S4), and its step is typed', async () => {
    const consult = vi.fn(async () => ({ id: 'k3', plan: [], next: { name: 'type', arguments: { target: 'c1', input: 'contact' } }, act: actOf('type', { target: 'c1', input: 'contact' }), confident: true }));
    const decide = vi.fn().mockResolvedValueOnce(call('done')).mockResolvedValueOnce(call('done'));
    const nav = fakeNav({ still: true });
    const final = await runComputerTask(task(), { nav, decide, frames: false, consult });
    expect(consult).toHaveBeenCalledTimes(1);
    expect(consult.mock.calls[0][0].stuck).toMatch(/said done, but a text field is still empty/);
    expect(nav).toHaveBeenCalledWith(...actedOn(1));
    expect(final.status).toBe('done');
  });

  it('a slow look says once, "Let me look more closely."', async () => {
    const consult = vi.fn(() => new Promise((r) => { setTimeout(() => r({ plan: ['Click Contacts'], confident: true }), LOOK_CLOSER_MS + 100); }));
    const say = vi.fn();
    const final = await runComputerTask(task(), { nav: fakeNav(), decide: unsureTwice(), frames: false, consult, say });
    expect(final.status).toBe('done');
    expect(say.mock.calls).toEqual([[LOOK_CLOSER]]);
  }, 10_000);

  // ENG-5836: the v2 planner handed the goal over. The ladder's look comes first, with what it tried, before any decision.
  const HANDED = { attempts: [{ action: { kind: 'element.click', target: { element_id: 4 } }, status: 'failed', error: 'not_found' }, { action: { kind: 'read.element' }, status: 'done' }], reason: 'no progress' };
  it("draft.9: the person is asked about the planner's target, never a key", async () => {
    const t = task();
    const consult = vi.fn(async () => ({ id: 'k9', plan: [], confident: false }));
    const running = runComputerTask(t, { nav: fakeNav(), decide: vi.fn(async () => call('done')), frames: false, consult, consultOutcome: vi.fn(), escalated: { ...HANDED, target: 'the daily stats channel' } });
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
    expect(t.get().note).toMatch(/^I can't get to the daily stats channel/);
    t.stop();
    await running;
  });

  it('a v2 hand-over consults once at the first read, with what the planner tried, then asks the person', async () => {
    const t = task();
    const consult = vi.fn(async () => ({ id: 'k9', plan: [], confident: false }));
    const consultOutcome = vi.fn();
    const decide = vi.fn(async () => call('done'));
    const running = runComputerTask(t, { nav: fakeNav(), decide, frames: false, consult, consultOutcome, escalated: HANDED });
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
    expect(consult).toHaveBeenCalledTimes(1);
    expect(decide).not.toHaveBeenCalled();
    const body = consult.mock.calls[0][0];
    expect(body).toMatchObject({ mode: 'help', images: ['data:image/jpeg;base64,QUJD'] });
    expect(body.stuck).toMatch(/planner handed the goal over/);
    expect(body.stuck).toContain('The planner said: no progress.');
    expect(body.stuck).toContain('What the planner tried: element.click (failed: not_found); read.element (done).');
    expect(consultOutcome).toHaveBeenCalledWith('k9', false);
    t.stop();
    await running;
  });

  it("a v2 hand-over runs the consult's step on that same read, or leads the next steps with its plan", async () => {
    const nav = fakeNav();
    const consult = vi.fn(async () => ({ id: 'k8', plan: [], next: { name: 'click', arguments: { target: 'c2' } }, act: actOf('click', { target: 'c2' }), confident: true }));
    const decide = vi.fn(async () => call('done'));
    const final = await runComputerTask(task(), { nav, decide, frames: true, consult, escalated: HANDED });
    expect(final.status).toBe('done');
    expect(nav).toHaveBeenCalledWith(...actedOn(2));
    expect(consult).toHaveBeenCalledTimes(1);
    const planned = vi.fn(async () => ({ plan: ['Open the File menu', 'Choose New Note'], confident: true }));
    const decided = vi.fn(async () => call('done'));
    await runComputerTask(task(), { nav: fakeNav(), decide: decided, frames: false, consult: planned, escalated: HANDED });
    expect(decided.mock.calls[0][0].state.last_steps[0]).toBe('Plan: Open the File menu; Choose New Note');
  });

  it('with no consult on the server (404), or Anton unsure, asks the person at once', async () => {
    for (const answer of [{ unavailable: true }, { plan: [], confident: false }]) {
      const t = task();
      const consult = vi.fn(async () => answer);
      const say = vi.fn();
      const running = runComputerTask(t, { nav: fakeNav(), decide: unsureTwice(), frames: false, consult, say });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
      expect(consult).toHaveBeenCalledTimes(1);
      t.stop();
      await running;
    }
  });

  it('a step naming a control not in the table is stuck, not a failure', async () => {
    const t = task();
    const running = runComputerTask(t, { nav: fakeNav(), decide: async () => call('click', { target: 'c9' }) });
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
    t.stop();
    expect((await running).status).toBe('stopped');
  });

  it("ends plainly on a server without the step loop (404)", async () => {
    const decide = vi.fn(async () => { throw Object.assign(new Error('Not Found'), { status: 404 }); });
    const final = await runComputerTask(task(), { nav: fakeNav(), decide, frames: false });
    expect(final).toMatchObject({ status: 'failed', note: "This server can't run steps on the computer yet." });
  });

  it('a refused step state (400 bad_state) is logged loudly, never said as the schema error', async () => {
    const refused = Object.assign(new Error('state.inputs are distinct names: letters, digits, _ or -'), { status: 400, code: 'bad_state' });
    const log = vi.fn();
    const shout = vi.spyOn(console, 'error').mockImplementation(() => {});
    const final = await runComputerTask(task(), { nav: fakeNav(), decide: vi.fn(async () => { throw refused; }), log, frames: false });
    expect(final).toMatchObject({ status: 'failed', note: CLIENT_SLIP });
    expect(final.note).not.toMatch(/decision failed|state\.inputs/);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ error: 'bad_state' }));
    expect(shout).toHaveBeenCalled();
    shout.mockRestore();
  });
});

describe('reading (ENG-5770 owner retest)', () => {
  const TEXT = { lines: [{ text: 'Sam Rivera', path: 'Messages' }, { text: 'Lunch at noon?', path: 'Messages' }, { text: 'Bo', path: 'Thread' }, { text: 'Sure', path: 'Thread' }], cut: false };
  const withScreenText = () => ({ ...read(), observation: { ...observation(), elements: { ...observation().elements, text: TEXT } } });

  it('lays out what the screen says under its places, capped', () => {
    expect(readText({ elements: { text: TEXT } })).toBe('[Messages]\nSam Rivera\nLunch at noon?\n[Thread]\nBo\nSure');
    expect(readText({ elements: { text: TEXT } }, 30)).toBe('[Messages]\nSam Rivera');
    expect(readText({ elements: null })).toBe('');
  });

  it.each([
    ['read my latest unread messages', true], ["check what's new in my email", true], ['what are my latest emails?', true],
    ['open Finder', false], ['turn on dark mode', false], ['start a Zoom call with Ana', false],
  ])('%j reads: %s', (objective, reads) => expect(READS.test(objective)).toBe(reads));

  it("a read (or done) with the server's result says its summary and keeps its items", async () => {
    const nav = vi.fn(async (op) => (op === 'observe' ? withScreenText() : {}));
    const result = { summary: 'Sam asked about lunch.', items: [{ from: 'Sam Rivera', gist: 'Lunch at noon?' }] };
    for (const name of ['read', 'done']) {
      const t = createTaskState({ text: 'read my unread messages in Slack', app: 'Slack' });
      const final = await runComputerTask(t, { nav, decide: async () => ({ ...call(name), result }) });
      expect(final).toMatchObject({ status: 'done', note: 'Sam asked about lunch.', items: [{ from: 'Sam Rivera', gist: 'Lunch at noon?' }] });
      expect(final.read).toBeUndefined();
    }
  });

  it('a read result is clipped and checked', () => {
    expect(readResult(null)).toEqual({ summary: '', items: [] });
    const many = Array.from({ length: 8 }, (_, i) => ({ from: `P${i}`, gist: 'g'.repeat(500) }));
    const r = readResult({ summary: ` ${'s'.repeat(900)} `, items: [null, 'x', { from: '', gist: '' }, ...many] });
    expect(r.summary).toHaveLength(600);
    expect(r.items).toHaveLength(5);
    expect(r.items[0]).toEqual({ from: 'P0', gist: 'g'.repeat(240) });
  });

  it("a read with no result from the server hands over the screen's text", async () => {
    const nav = vi.fn(async (op) => (op === 'observe' ? withScreenText() : {}));
    const final = await runComputerTask(createTaskState({ text: 'open the channel', app: 'Slack' }), { nav, decide: async () => call('read') });
    expect(final.read).toMatch(/^\[Messages\]/);
  });

  it('a done on a read with no answer hands the screen text over; a done on anything else does not', async () => {
    const nav = vi.fn(async (op) => (op === 'observe' ? withScreenText() : {}));
    const reading = await runComputerTask(createTaskState({ text: 'read my unread messages', app: 'Slack' }), { nav, decide: async () => call('done') });
    expect(reading).toMatchObject({ status: 'done', note: '' });
    expect(reading.read).toMatch(/^\[Messages\]\nSam Rivera/);
    const acting = await runComputerTask(createTaskState({ text: 'open Slack preferences', app: 'Slack' }), { nav, decide: async () => call('done') });
    expect(acting.read).toBeUndefined();
  });

  it('records the step without what the screen says: only how many lines', async () => {
    const record = vi.fn();
    const nav = vi.fn(async (op) => (op === 'observe' ? withScreenText() : {}));
    await runComputerTask(createTaskState({ text: 'read my messages', app: 'Slack' }), { nav, decide: async () => call('done'), record });
    const row = record.mock.calls[0][0];
    expect(row.observe.elements.text).toEqual({ lines: [], cut: false, count: 4 });
    expect(JSON.stringify(row)).not.toMatch(/Lunch/);
    const withResult = vi.fn();
    await runComputerTask(createTaskState({ text: 'read my messages', app: 'Slack' }), { nav, decide: async () => ({ ...call('done'), result: { summary: 'Lunch with Sam.', items: [{ from: 'Sam', gist: 'Lunch' }] } }), record: withResult });
    expect(withResult.mock.calls[0][0].result).toEqual({ summary_chars: 15, items: 1 });
    expect(JSON.stringify(withResult.mock.calls[0][0])).not.toMatch(/Lunch|Sam/);
    expect(recordedObserve({ frame: { seq: 1, jpeg_b64: 'QUJD' }, elements: null })).toEqual({ frame: { seq: 1, jpeg_b64: null }, elements: null });
    // The app's other windows (contract v1.7): how many, never their titles.
    expect(recordedObserve({ frame: null, elements: { items: [], other_windows: ['Bank statement - Google Chrome'] } }).elements.other_windows).toEqual(['[window]']);
  });
});

describe('browser tabs (ENG-5770 owner retest)', () => {
  const TABS = [
    { window: 1, tab: 1, title: 'News', url: 'https://news.example.com/today', active: true },
    { window: 1, tab: 2, title: 'Inbox - Mail', url: 'https://mail.mycb.example/inbox', active: false },
    { window: 2, tab: 1, title: 'Docs', url: 'not a url', active: true },
  ];
  const chromeRead = () => ({ ...read(), observation: { ...observation(), elements: { ...observation().elements, app: 'Google Chrome' } } });
  const browserNav = (tabsAnswer = { tabs: TABS }) => vi.fn(async (op) => {
    if (op === 'observe') return chromeRead();
    if (op === 'tabs') return tabsAnswer;
    return {};
  });
  const chromeTask = () => createTaskState({ text: 'find the tab with my company email and check what is new', app: 'Google Chrome' });

  it('knows the browsers main can list', () => {
    ['Google Chrome', 'Safari', 'Arc', 'Microsoft Edge', 'Brave Browser', 'Google Chrome for Testing'].forEach((b) => expect(TAB_BROWSER.test(b)).toBe(true));
    ['Slack', 'Firefox', 'Finder'].forEach((b) => expect(TAB_BROWSER.test(b)).toBe(false));
  });

  it('a step reads each tab as its window and tab, its title, whether it shows, and its host only', () => {
    expect(stepTabs(TABS)).toEqual([
      { window: 1, tab: 1, title: 'News', active: true, host: 'news.example.com' },
      { window: 1, tab: 2, title: 'Inbox - Mail', active: false, host: 'mail.mycb.example' },
      { window: 2, tab: 1, title: 'Docs', active: true, host: '' },
    ]);
    expect(stepTabs(TABS, 1)).toHaveLength(1);
  });

  it("reads switch_tab's tab as the server finishes it, or by its id", () => {
    expect(tabAsked({ window: 1, tab: 2 })).toEqual({ window: 1, tab: 2 });
    expect(tabAsked({ tab: 't2.5' })).toEqual({ window: 2, tab: 5 });
    expect(tabAsked({ tab: 'x' })).toBeNull();
    expect(tabAsked(null)).toBeNull();
  });

  it('lists the tabs into the step, switches to the one chosen, and records no title', async () => {
    const decide = vi.fn().mockResolvedValueOnce(call('switch_tab', { window: 1, tab: 2 })).mockResolvedValueOnce(call('done'));
    const nav = browserNav();
    const record = vi.fn();
    const final = await runComputerTask(chromeTask(), { nav, decide, record });
    expect(decide.mock.calls[0][0].state.tabs[1]).toEqual({ window: 1, tab: 2, title: 'Inbox - Mail', active: false, host: 'mail.mycb.example' });
    expect(nav).toHaveBeenCalledWith('tabs', { op: 'list', app: 'Google Chrome' });
    expect(nav).toHaveBeenCalledWith('tabs', { op: 'switch', app: 'Google Chrome', window: 1, tab: 2 });
    expect(final.status).toBe('done');
    expect(final.steps[0]).toMatchObject({ action: 'switch_tab', target_label: 'Inbox - Mail', result: 'ok' });
    expect(JSON.stringify(record.mock.calls.map((c) => c[0]))).not.toMatch(/Inbox|mycb/);
  });

  it('a tab that is not open is no step; a switch that fails ends the task with why', async () => {
    const decide = vi.fn().mockResolvedValueOnce(call('switch_tab', { window: 9, tab: 9 })).mockResolvedValueOnce(call('switch_tab', { tab: 't1.1' }));
    const nav = vi.fn(async (op, args) => {
      if (op === 'observe') return chromeRead();
      if (op === 'tabs') return args.op === 'list' ? { tabs: TABS } : { error: "That tab isn't open anymore." };
      return {};
    });
    const final = await runComputerTask(chromeTask(), { nav, decide });
    expect(final.steps[0]).toMatchObject({ action: 'switch_tab', result: 'that tab is not open' });
    expect(final).toMatchObject({ status: 'failed', note: "That tab isn't open anymore." });
  });

  it('without the Automation permission, says so once and goes on with the tab strip', async () => {
    const say = vi.fn();
    const decide = vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(call('done'));
    const nav = browserNav({ error: 'denied words', denied: true });
    const final = await runComputerTask(chromeTask(), { nav, decide, say, frames: false });
    expect(final.status).toBe('done');
    expect(say).toHaveBeenCalledTimes(1);
    expect(say.mock.calls[0][0]).toMatch(/allow it in System Settings, Privacy & Security, Automation/);
    expect(decide.mock.calls[0][0].state).not.toHaveProperty('tabs');
  });

  it("without the Automation permission, a goal that isn't about tabs hears nothing of it", async () => {
    const say = vi.fn();
    const decide = vi.fn().mockResolvedValueOnce(call('done'));
    const nav = browserNav({ error: 'denied words', denied: true });
    await runComputerTask(createTaskState({ text: 'Select Team from the Plan menu', app: 'Google Chrome' }), { nav, decide, say, frames: false });
    expect(say).not.toHaveBeenCalled();
  });

  it('list_tabs lists them for the next step', async () => {
    const decide = vi.fn().mockResolvedValueOnce(call('list_tabs')).mockResolvedValueOnce(call('done'));
    const final = await runComputerTask(chromeTask(), { nav: browserNav(), decide });
    expect(final.steps[0]).toMatchObject({ action: 'list_tabs', result: '3 tabs' });
    expect(decide.mock.calls[1][0].state.tabs).toHaveLength(3);
  });

  it('an app that is not a browser lists no tabs', async () => {
    const nav = fakeNav();
    await runComputerTask(task(), { nav, decide: async () => call('done') });
    expect(nav.mock.calls.some(([op]) => op === 'tabs')).toBe(false);
  });
});

describe('go to a place through the quick switcher (owner retest)', () => {
  const slack = (items, title) => ({
    // A line of text: a Slack that has built its tree (a thin one is read again, readsAgain).
    observation: { frame: { seq: 1, jpeg_b64: null }, elements: { app: 'Slack', table_id: `t-${title}`, items, text: { lines: [{ text: 'Slack', path: 'window' }], cut: false } }, frontmost: { app: 'Slack' } },
    window_title: title, read_ms: 30,
  });
  const SIDEBAR = [{ n: 58, role: 'row', name: 'acme_daily_stats', enabled: true }];
  const SWITCHER = [{ n: 1, role: 'combobox', name: 'Search', enabled: true, focused: false }];
  const goTo = (text = 'Open the channel named in channel') => createTaskState({ text, inputs: { channel: 'Daily Stats' }, app: 'Slack' });

  it('opens the switcher, types the name, presses Return, and is done once the window is the channel: no model guess', async () => {
    const nav = fakeNav({ reads: [slack(SIDEBAR, '* inbound-inquiries'), slack(SWITCHER, 'Home'), slack(SWITCHER, 'Home'), slack(SIDEBAR, '* acme_daily_stats')] });
    const decide = vi.fn();
    const t = goTo();
    const final = await runComputerTask(t, { nav, decide, wait: async () => {} });
    expect(decide).not.toHaveBeenCalled();
    expect(acts(nav).map(([, a]) => a.body.commands[0])).toEqual([
      { op: 'press', keys: ['cmd', 'k'] },
      { op: 'el_type', n: 1, text: 'Daily Stats' },
      { op: 'press', keys: ['return'] },
    ]);
    // Each act is on the table it read (main refuses another).
    expect(acts(nav).map(([, a]) => a.body.table_id)).toEqual(['t-* inbound-inquiries', 't-Home', 't-Home']);
    expect(final).toMatchObject({ status: 'done', note: 'Daily Stats is open.' });
    expect(final.steps.map((s) => s.action)).toEqual(['press_key', 'type', 'press_key']);
  });

  // ENG-5836, the owner's 17:03 call: the v2 planner handed over at round 0, the jump got to the channel, and
  // the ladder still climbed for the hand-over and asked "I can't get to "return" in Slack".
  it('arrived with more to do after a hand-over: no climb for it, and the window is the place', async () => {
    const nav = fakeNav({ reads: [slack(SIDEBAR, '* inbound-inquiries'), slack(SWITCHER, 'Home'), slack(SWITCHER, 'Home'), slack([...SIDEBAR, { n: 70, role: 'heading', name: 'acme_daily_stats', enabled: true }], 'Home'), slack(SIDEBAR, 'Home')] });
    const decide = vi.fn().mockResolvedValue(call('done'));
    const consult = vi.fn(async () => ({ next: null, confident: false }));
    const final = await runComputerTask(goTo('Open the daily stats channel in channel and summarize what happened'), { nav, decide, consult, frames: false, wait: async () => {}, escalated: { attempts: [] } });
    expect(consult).not.toHaveBeenCalled();
    expect(final.status).toBe('done');
    expect(final.steps.every((s) => s.action !== 'help')).toBe(true);
  });

  it("didn't get there: closes the switcher and goes on step by step", async () => {
    const nav = fakeNav({ reads: [slack(SIDEBAR, '* inbound-inquiries'), slack(SWITCHER, 'Home'), slack(SWITCHER, 'Home'), ...Array.from({ length: 4 }, () => slack(SIDEBAR, '* inbound-inquiries'))] });
    const decide = vi.fn().mockResolvedValue(call('done'));
    const final = await runComputerTask(goTo(), { nav, decide, wait: async () => {} });
    expect(acts(nav).map(([, a]) => a.body.commands[0].keys?.join('+') || a.body.commands[0].op)).toEqual(['cmd+k', 'el_type', 'return', 'escape']);
    expect(decide).toHaveBeenCalled();
    expect(final.status).toBe('done');
  });

  it("the switcher didn't open: nothing is typed, not even into the message box that was already there", async () => {
    const COMPOSER = [...SIDEBAR, { n: 70, role: 'textarea', name: 'Message to inbound-inquiries', enabled: true, focused: true }];
    const nav = fakeNav({ reads: Array.from({ length: 6 }, () => slack(COMPOSER, '* inbound-inquiries')) });
    const decide = vi.fn().mockResolvedValue(call('done'));
    await runComputerTask(goTo(), { nav, decide, wait: async () => {} });
    expect(acts(nav).map(([, a]) => a.body.commands[0].keys?.join('+') || a.body.commands[0].op)).toEqual(['cmd+k', 'escape']);
  });

  it('never presses Return once the switcher has closed: it would send the message box\'s draft', async () => {
    const COMPOSER = [...SIDEBAR, { n: 70, role: 'textarea', name: 'Message to inbound-inquiries', enabled: true }];
    const nav = fakeNav({ reads: [slack(SIDEBAR, '* inbound-inquiries'), slack(SWITCHER, 'Home'), slack(COMPOSER, 'Home'), ...Array.from({ length: 4 }, () => slack(COMPOSER, 'Home'))] });
    await runComputerTask(goTo(), { nav, decide: vi.fn().mockResolvedValue(call('done')), wait: async () => {} });
    const keys = acts(nav).map(([, a]) => a.body.commands[0].keys?.join('+') || a.body.commands[0].op);
    expect(keys).toEqual(['cmd+k', 'el_type']);
  });

  it("after a jump that didn't get there, the next decision is on a fresh read, not the table from before", async () => {
    const reads = [slack(SIDEBAR, '* inbound-inquiries'), slack(SWITCHER, 'Home'), slack(SWITCHER, 'Home'), ...Array.from({ length: 3 }, () => slack(SIDEBAR, '* inbound-inquiries')), slack(SIDEBAR, 'fresh')];
    const nav = fakeNav({ reads });
    const decide = vi.fn().mockResolvedValue(call('done'));
    await runComputerTask(goTo(), { nav, decide, wait: async () => {} });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide.mock.calls[0][0].state.observe.elements.table_id).toBe('t-fresh');
  });

  it("can't bring the app to the front: says so plainly, and does nothing else", async () => {
    const nav = fakeNav({ reads: [slack(SIDEBAR, '* inbound-inquiries')], acts: { press_key: { error: "I couldn't bring Slack to the front.", notFront: true } } });
    const final = await runComputerTask(goTo(), { nav, decide: vi.fn(), wait: async () => {} });
    expect(final).toMatchObject({ status: 'failed', note: "I couldn't bring Slack to the front." });
    expect(acts(nav)).toHaveLength(1);
  });

  it('with more to do once there, it goes on from the channel', async () => {
    const nav = fakeNav({ reads: [slack(SIDEBAR, '* inbound-inquiries'), slack(SWITCHER, 'Home'), slack(SWITCHER, 'Home'), slack(SIDEBAR, '* acme_daily_stats'), slack(SIDEBAR, '* acme_daily_stats')] });
    const decide = vi.fn().mockResolvedValue(call('done'));
    const final = await runComputerTask(goTo('Go to the channel in channel and read the latest messages'), { nav, decide, wait: async () => {} });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(final.status).toBe('done');
  });
});


describe('look, then act (ENG-5770 owner retest)', () => {
  // Terminal, as the helper reads it (contract v1.7's fixture: its output's last lines first, a key already masked).
  const terminal = { observation: TERMINAL_OBSERVE, window_title: 'demo — zsh', read_ms: 30 };
  // scripts/voice-eval/web/contact.html in Chrome, as the helper reads it.
  const CONTACT = [
    { n: 1, role: 'textfield', name: 'Your name', value: '', enabled: true, focused: false, path: 'Contact us', x: 100, y: 100 },
    { n: 2, role: 'textfield', name: 'Email', value: '', enabled: true, focused: false, path: 'Contact us', x: 100, y: 140 },
    { n: 3, role: 'popupbutton', name: 'Topic', value: 'Billing', enabled: true, focused: false, path: 'Contact us', x: 100, y: 180 },
    { n: 4, role: 'textarea', name: 'Message', value: '', enabled: true, focused: false, path: 'Contact us', x: 100, y: 220 },
    { n: 5, role: 'checkbox', name: 'Send me a copy', value: '0', enabled: true, focused: false, path: 'Contact us', x: 100, y: 300 },
    { n: 6, role: 'button', name: 'Send message', value: '', enabled: true, focused: false, path: 'Contact us', x: 100, y: 340 },
    { n: 7, role: 'button', name: 'Clear', value: '', enabled: true, focused: false, path: 'Contact us', x: 200, y: 340 },
  ];
  const APPS = { Terminal: { name: 'Terminal', bundle: 'com.apple.Terminal' }, Chrome: { name: 'Google Chrome', bundle: 'com.google.Chrome' }, 'Google Chrome': { name: 'Google Chrome', bundle: 'com.google.Chrome' } };
  const resolveApp = vi.fn(async (name) => (APPS[name] ? { app: APPS[name] } : { none: true }));
  const contactAct = (name, args) => {
    const n = Number(/^c(\d+)$/.exec(String(args.target || ''))?.[1]);
    if (name === 'click') return { frame_seq: 7, table_id: 'c7', commands: [{ op: 'el_press', n }] };
    return { frame_seq: 7, table_id: 'c7', commands: [{ op: 'el_type', n, input: args.input }] };
  };
  const step = (name, args) => ({ tool_calls: [{ id: 's', name, arguments: args, p: 0.95 }], model: 'jev', ms: 200, act: contactAct(name, args) });

  /* The person's two apps: what is typed into the form shows in its next read. Terminal stays in front until Chrome is brought up. */
  function desk({ pill = { approved: false, reason: 'no', shown: true } } = {}) {
    const typed = {};
    let front = 'Terminal';
    const nav = vi.fn(async (op, args) => {
      if (op === 'observe' && args.window) return SHOT;
      if (op === 'observe' && args.app === 'com.apple.Terminal') return terminal;
      if (op === 'observe' && args.app === 'com.google.Chrome') {
        const items = CONTACT.map((c) => ({ ...c, value: typed[c.n] ?? c.value }));
        return { observation: { frame: { seq: 7, jpeg_b64: null }, elements: { app: 'Google Chrome', table_id: 'c7', items }, frontmost: { app: front } }, window_title: 'Contact us', read_ms: 40 };
      }
      if (op === 'front_app') return { app: front, own: false };
      if (op === 'apps') return { apps: args.running ? [front, ...['Google Chrome', 'Terminal', 'Notes'].filter((n) => n !== front)] : ['Google Chrome', 'Notes', 'Terminal'] };
      if (op === 'bring_to_front') {
        const app = APPS[args.name];
        if (!app) return { error: `I couldn't find an app called ${args.name} on this computer.` };
        front = app.name;
        return { app: { name: app.name, bundle: app.bundle } };
      }
      if (op === 'act_body') {
        const [command] = args.body.commands;
        if (command.op === 'el_type') typed[command.n] = command.text;
        return { ok: true };
      }
      if (op === 'confirm') return pill;
      return {};
    });
    const openApp = vi.fn(async (name) => { front = name; return `${name} is open.`; });
    return { nav, openApp, typed };
  }
  const deciding = () => {
    const steps = [step('type', { target: 'c1', input: 'name' }), step('type', { target: 'c2', input: 'email' }), step('click', { target: 'c6' }), call('done')];
    return vi.fn(async ({ purpose }) => (purpose === 'voice_step' ? steps.shift() ?? none() : none()));
  };
  const reading = () => createTaskState({ text: 'fill the contact form in Chrome with the info from the terminal', app: 'Chrome', readFirst: { app: 'Terminal', what: 'the contact card' } });

  it('reads Terminal, switches to Chrome, fills the form with what it found, and stops before it sends (Ask before)', async () => {
    const { nav, openApp, typed } = desk();
    const extract = vi.fn(async () => ({ found: { name: 'Ada Lovelace', email: 'ada@example.com', company: 'Acme' }, missing: [], note: '' }));
    const decide = deciding();
    const t = reading();
    const doing = [];
    t.subscribe((s) => { if (s.doing && doing.at(-1) !== `${s.doing.action} ${s.doing.target}`) doing.push(`${s.doing.action} ${s.doing.target}`); });
    const record = vi.fn();
    const end = await runComputerTask(t, { nav, decide, openApp, resolveApp, extract, record, recent: () => ['look at the terminal', 'then help me fill a form in my browser with that'], askBefore: () => ({ delete: true, buy: true, send: true }), frames: false, wait: async () => {} });

    // Read: Terminal by its bundle, text only, nothing done there.
    expect(nav.mock.calls.find((c) => c[0] === 'observe')).toEqual(['observe', { app: 'com.apple.Terminal', text: true, fresh: true }]);
    expect(extract).toHaveBeenCalledWith({
      goal: 'fill the contact form in Chrome with the info from the terminal (what to read in Terminal: the contact card)',
      read: { app: 'Terminal', lines: expect.arrayContaining(['name: Ada Lovelace', 'email: ada@example.com', 'company: Acme']) },
      recent: ['look at the terminal', 'then help me fill a form in my browser with that'],
    });
    // The key the terminal showed never left masked.
    expect(JSON.stringify(extract.mock.calls)).not.toMatch(/sk-/);
    // Switch: Chrome to the front (and waited for), then read there; never back to Terminal, which stayed named in the objective.
    expect(nav).toHaveBeenCalledWith('bring_to_front', expect.objectContaining({ name: 'Google Chrome' }));
    expect(openApp).not.toHaveBeenCalled();
    expect(nav.mock.calls.filter(([op, a]) => op === 'observe' && a.app === 'com.apple.Terminal')).toHaveLength(1);
    // Fill: what it found, typed by name.
    expect(typed).toEqual({ 1: 'Ada Lovelace', 2: 'ada@example.com' });
    // The widget's lines: reading Terminal, in Chrome, then filling the form there.
    expect(doing.slice(0, 3)).toEqual(['read_from Terminal', 'switch_app Google Chrome', 'fill Google Chrome']);
    // Ask before: the send asked, the person said no, nothing was sent.
    expect(nav).toHaveBeenCalledWith('confirm', expect.objectContaining({ target: 'c6' }));
    expect(acts(nav).map(([, a]) => a.body.commands[0].n)).toEqual([1, 2]);
    expect(end).toMatchObject({ status: 'stopped', found: { name: 'Ada Lovelace', email: 'ada@example.com', company: 'Acme' } });
    expect(end.steps[0]).toMatchObject({ action: 'read', target_label: 'Terminal', result: 'found name, email, company' });
    // Recorded steps name the inputs, never the values found (the fields' own values are the table's).
    expect(JSON.stringify(record.mock.calls.map(([row]) => [row.objective, row.history, row.chosen]))).not.toContain('Ada Lovelace');
    expect(record.mock.calls[0][0]).toMatchObject({ app: 'Google Chrome', objective: { inputs: ['name', 'email', 'company'] }, chosen: { name: 'type' } });
  });

  it('reads again after the person rewrites the objective: "use the work email instead" types a value the first read had no reason to find (overnight S4)', async () => {
    const { nav, openApp, typed } = desk();
    const extract = vi.fn(async ({ goal }) => (/work email/.test(goal)
      ? { found: { work_email: 'ada@work.example' }, missing: [], note: '' }
      : { found: { personal_email: 'ada@example.com' }, missing: [], note: '' }));
    const t = createTaskState({ text: 'fill the form in Chrome with the personal email from the terminal', app: 'Chrome', readFirst: { app: 'Terminal', what: '' } });
    const steps = [step('type', { target: 'c2', input: 'personal_email' }), step('type', { target: 'c2', input: 'work_email' }), call('done')];
    const decide = vi.fn(async ({ purpose }) => {
      if (purpose !== 'voice_step') return none();
      const next = steps.shift() ?? none();
      // Said while the first step is decided: the router's rewrite (intent.js) lands.
      if (steps.length === 2) t.setObjective({ text: 'fill the form in Chrome with the work email from the terminal', heard: true, reread: true });
      return next;
    });
    const end = await runComputerTask(t, { nav, decide, openApp, resolveApp, extract, frames: false, wait: async () => {} });
    expect(extract).toHaveBeenCalledTimes(2);
    expect(extract.mock.calls[1][0].goal).toMatch(/work email/);
    expect(typed[2]).toBe('ada@work.example');
    expect(end.status).toBe('done');
    // Two reads: the first, and the one after the rewrite.
    const terminalReads = nav.mock.calls.filter(([op, a]) => op === 'observe' && a.app === 'com.apple.Terminal');
    expect(terminalReads).toHaveLength(2);
    // Only the first read clears a stop from before it.
    expect(terminalReads.map(([, a]) => Boolean(a.fresh))).toEqual([true, false]);
  });

  it("asks the person one short question for a value it didn't find, and types their answer", async () => {
    const { nav, openApp, typed } = desk({ pill: { approved: true, reason: 'approve', shown: true } });
    const extract = vi.fn(async () => ({ found: { name: 'Ada Lovelace' }, missing: ['email'], note: '' }));
    const t = reading();
    const running = runComputerTask(t, { nav, decide: deciding(), openApp, resolveApp, extract, askBefore: () => ({ delete: true, buy: true, send: true }), frames: false, wait: async () => {} });
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
    expect(t.get().note).toBe("I didn't find the email in Terminal. What is it?");
    // One word is an answer here: it is the value asked for.
    await routeIntent({ utterance: 'ada@example.com', task: t }, { decide: vi.fn() });
    const end = await running;
    expect(typed).toEqual({ 1: 'Ada Lovelace', 2: 'ada@example.com' });
    expect(end.status).toBe('done');
  });

  it('with no model to read for it (unavailable), asks the person for the values', async () => {
    const { nav, openApp } = desk();
    const t = reading();
    const running = runComputerTask(t, { nav, decide: deciding(), openApp, resolveApp, extract: async () => ({ found: {}, missing: [], note: 'unavailable' }), frames: false, wait: async () => {} });
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
    expect(t.get().note).toBe("I can't pull the details out of Terminal myself. What should I fill in?");
    t.stop();
    await running;
  });

  it('an extract that fails or refuses (a 403, a 422) asks the person for the values: never a crash or a stuck task', async () => {
    for (const extract of [async () => { throw new Error('422'); }, async () => null, async () => ({ found: {}, missing: [], note: 'unavailable' })]) {
      const { nav, openApp } = desk();
      const t = reading();
      const running = runComputerTask(t, { nav, decide: deciding(), openApp, resolveApp, extract, frames: false, wait: async () => {} });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_help'));
      expect(t.get().note).toMatch(/^I can't pull the details out of Terminal myself/);
      t.stop();
      await expect(running).resolves.toMatchObject({ status: 'stopped' });
    }
  });

  it("fails plainly when the app to read isn't open", async () => {
    const nav = vi.fn(async () => ({ error: "Terminal isn't open." }));
    const end = await runComputerTask(reading(), { nav, decide: vi.fn(), resolveApp, extract: vi.fn(), frames: false });
    expect(end).toMatchObject({ status: 'failed', note: "Terminal isn't open." });
  });

  it('a task moved to the browser mid-way brings it to the front and reads it there', async () => {
    const { nav, openApp } = desk();
    const t = createTaskState({ text: 'fill the contact form', app: 'Terminal' });
    const answers = [() => { t.setObjective({ text: '', app: 'Google Chrome', heard: true }); return none(); }, () => step('type', { target: 'c1', input: 'name' }), () => call('done')];
    const decide = vi.fn(async () => answers.shift()());
    t.update((s) => ({ objective: { ...s.objective, inputs: { name: 'Ada Lovelace' } } }));
    const running = runComputerTask(t, { nav, decide, openApp, resolveApp, frames: false, maxSteps: 3, wait: async () => {} });
    await running;
    expect(nav).toHaveBeenCalledWith('bring_to_front', expect.objectContaining({ name: 'Google Chrome' }));
    // Chrome, just switched to, is read twice before the step (it settles: two reads alike).
    expect(nav.mock.calls.filter(([op]) => op === 'observe').map(([, a]) => a.app)).toEqual(['com.apple.Terminal', 'com.google.Chrome', 'com.google.Chrome', 'com.google.Chrome']);
    // A main from before bring_to_front: open_app, a moment, and on.
    const old = desk();
    const plain = old.nav.getMockImplementation();
    old.nav.mockImplementation(async (op, args) => (op === 'bring_to_front' ? { error: 'There is no operation bring_to_front.' } : plain(op, args)));
    const t2 = createTaskState({ text: 'fill the contact form', app: 'Terminal' });
    const again = [() => { t2.setObjective({ text: '', app: 'Google Chrome', heard: true }); return none(); }, () => call('done')];
    await runComputerTask(t2, { nav: old.nav, decide: vi.fn(async () => again.shift()()), openApp: old.openApp, resolveApp, frames: false, maxSteps: 3, wait: async () => {} });
    expect(old.openApp).toHaveBeenCalledWith('Google Chrome');
  });

  it('Chrome, then Terminal, then Chrome: the step model switches apps (switch_app), and each next step reads the app switched to', async () => {
    const { nav, openApp } = desk();
    nav.mockClear();
    const t = createTaskState({ text: 'copy the order number from my terminal into the Chrome form', app: 'Google Chrome' });
    const doing = [];
    t.subscribe((s) => { if (s.doing && doing.at(-1) !== `${s.doing.action} ${s.doing.target}`) doing.push(`${s.doing.action} ${s.doing.target}`); });
    const answers = [
      () => call('switch_app', { app: 'Terminal' }),
      () => none(),
      () => call('switch_app', { app: 'Chrome' }),
      () => call('done'),
    ];
    const decide = vi.fn(async ({ purpose }) => (purpose === 'voice_step' ? (answers.shift() ?? none)() : none()));
    const end = await runComputerTask(t, { nav, decide, openApp, resolveApp, frames: false, maxSteps: 6, wait: async () => {} });
    expect(end.status).toBe('done');
    // Each switch brought the app up; the reads in between are of it.
    expect(nav.mock.calls.filter(([op]) => op === 'bring_to_front').map(([, a]) => a.name)).toEqual(['Terminal', 'Chrome']);
    expect(nav.mock.calls.filter(([op, a]) => op === 'observe' && !a.window).map(([, a]) => a.app)).toEqual(['com.google.Chrome', 'com.apple.Terminal', 'com.apple.Terminal', 'com.google.Chrome', 'com.google.Chrome']);
    expect(end.objective.app).toBe('Google Chrome');
    expect(end.steps.filter((x) => x.action === 'switch_app')).toEqual([
      expect.objectContaining({ target_label: 'Terminal', result: 'ok' }),
      expect.objectContaining({ target_label: 'Google Chrome', result: 'ok' }),
    ]);
    // The widget said where it went.
    expect(doing).toEqual(expect.arrayContaining(['switch_app Terminal', 'switch_app Chrome']));
  });

  it("offers switch_app the apps to go to (state.apps: running first), read once per task and again after a switch; a decided switch_app goes through bring_to_front", async () => {
    const { nav, openApp } = desk();
    nav.mockClear();
    const t = createTaskState({ text: 'copy the order number from my terminal into the Chrome form', app: 'Google Chrome' });
    const states = [];
    const answers = [() => call('switch_app', { app: 'Terminal' }), () => none(), () => call('done')];
    const decide = vi.fn(async ({ purpose, state }) => {
      if (purpose !== 'voice_step') return none();
      states.push(state);
      return answers.shift()();
    });
    const end = await runComputerTask(t, { nav, decide, openApp, resolveApp, frames: false, maxSteps: 4, wait: async () => {} });
    expect(end.status).toBe('done');
    // Names only, the app in front first; read again after the switch, not on every step.
    expect(states[0].apps).toEqual(['Terminal', 'Google Chrome', 'Notes']);
    expect(states[1].apps).toEqual(['Terminal', 'Google Chrome', 'Notes']);
    expect(nav.mock.calls.filter(([op]) => op === 'apps')).toEqual([['apps', { running: true }], ['apps', { running: true }]]);
    expect(nav).toHaveBeenCalledWith('bring_to_front', expect.objectContaining({ name: 'Terminal' }));
    expect(end.objective.app).toBe('Terminal');
    // Only voice_step carries them.
    expect(decide.mock.calls.filter(([a]) => a.purpose !== 'voice_step' && a.state?.apps)).toEqual([]);
  });

  it('caps the apps offered and leaves them out when main has none', async () => {
    const { nav, openApp } = desk();
    const plain = nav.getMockImplementation();
    nav.mockImplementation(async (op, args) => (op === 'apps' ? { apps: Array.from({ length: 60 }, (_, k) => `App ${k}`) } : plain(op, args)));
    const states = [];
    await runComputerTask(createTaskState({ text: 'fill the form', app: 'Google Chrome' }), { nav, decide: vi.fn(async ({ state }) => { states.push(state); return call('done'); }), openApp, resolveApp, frames: false, maxSteps: 1, wait: async () => {} });
    expect(states[0].apps).toHaveLength(40);
    nav.mockImplementation(async (op, args) => (op === 'apps' ? { error: 'That only works in the desktop app on a Mac or a PC.' } : plain(op, args)));
    states.length = 0;
    await runComputerTask(createTaskState({ text: 'fill the form', app: 'Google Chrome' }), { nav, decide: vi.fn(async ({ state }) => { states.push(state); return call('done'); }), openApp, resolveApp, frames: false, maxSteps: 1, wait: async () => {} });
    expect(states[0]).not.toHaveProperty('apps');
  });

  it('reads an app just switched to until it settles: Chrome thin at first, then its page (owner retest)', async () => {
    const { nav, openApp } = desk();
    const plain = nav.getMockImplementation();
    // Chrome right after coming up: fewer elements and no text, then all of it, then the same again.
    const counts = [2, 4, 7, 7];
    let chromeReads = 0;
    nav.mockImplementation(async (op, args) => {
      if (op === 'observe' && args.app === 'com.google.Chrome' && !args.window) {
        const k = counts[Math.min(chromeReads, counts.length - 1)];
        chromeReads += 1;
        const shown = await plain(op, args);
        return { ...shown, observation: { ...shown.observation, elements: { ...shown.observation.elements, items: shown.observation.elements.items.slice(0, k) } } };
      }
      return plain(op, args);
    });
    const t = createTaskState({ text: 'fill the contact form', app: 'Terminal' });
    const states = [];
    const answers = [() => call('switch_app', { app: 'Chrome' }), () => call('done')];
    const end = await runComputerTask(t, { nav, decide: vi.fn(async ({ purpose, state }) => { if (purpose === 'voice_step') states.push(state); return answers.shift()(); }), openApp, resolveApp, frames: false, maxSteps: 3, wait: async () => {} });
    expect(end.status).toBe('done');
    // Four reads: 2, 4, 7 and 7 elements; the step after the switch decided on the settled one.
    expect(chromeReads).toBe(4);
    expect(states[1].observe.elements.items).toHaveLength(7);
  });

  it('readsAgain: thin Chromium or Electron reads, and a read right after a switch until two alike or it has text', () => {
    const obs = (app, items, lines = 0) => ({ elements: { app, items: Array.from({ length: items }, (_, n) => ({ n })), text: { lines: Array.from({ length: lines }, () => ({ text: 'x' })) } } });
    // Slack from behind: 3 elements, no text (Electron builds its tree late).
    expect(readsAgain(obs('Slack', 3), null)).toBe(true);
    expect(readsAgain(obs('Slack', 150, 54), null)).toBe(false);
    // Few elements in an app that isn't Chromium or Electron is what it is.
    expect(readsAgain(obs('Calculator', 2), null)).toBe(false);
    // Just switched: until two reads alike, or it shows text.
    expect(readsAgain(obs('Notes', 0), null, { switched: true })).toBe(true);
    expect(readsAgain(obs('Notes', 26), { items: 20, lines: 0 }, { switched: true })).toBe(true);
    expect(readsAgain(obs('Notes', 26), { items: 26, lines: 0 }, { switched: true })).toBe(false);
    expect(readsAgain(obs('Google Chrome', 74, 12), null, { switched: true })).toBe(false);
    expect(readsAgain(obs('Google Chrome', 62), null, { switched: false })).toBe(false);
  });

  it("a switch_app to an app that doesn't come up is a failed step, and the task stays where it was", async () => {
    const { nav, openApp } = desk();
    const plain = nav.getMockImplementation();
    nav.mockImplementation(async (op, args) => (op === 'bring_to_front' ? { error: "Terminal didn't come to the front.", not_front: true } : plain(op, args)));
    const t = createTaskState({ text: 'fill the contact form', app: 'Google Chrome' });
    const answers = [() => call('switch_app', { app: 'Terminal' }), () => call('done')];
    const end = await runComputerTask(t, { nav, decide: vi.fn(async () => answers.shift()()), openApp, resolveApp, frames: false, maxSteps: 3, wait: async () => {} });
    expect(end.steps[0]).toMatchObject({ action: 'switch_app', target_label: 'Terminal', result: "failed: Terminal didn't come to the front." });
    expect(end.objective.app).toBe('Google Chrome');
  });

  it('a terminal with nothing readable from behind comes to the front for the read (owner retest: found nothing)', async () => {
    const { nav, openApp } = desk();
    const plain = nav.getMockImplementation();
    let up = false;
    nav.mockImplementation(async (op, args) => {
      if (op === 'bring_to_front') up = args.name === 'Terminal';
      if (op === 'observe' && args.app === 'com.apple.Terminal' && !up) return { observation: { frame: { seq: 1 }, elements: { app: 'Terminal', table_id: 't0', items: [] }, text: { lines: [] } }, window_title: '' };
      return plain(op, args);
    });
    const extract = vi.fn(async () => ({ found: { name: 'Ada Lovelace', email: 'ada@example.com' }, missing: [], note: '' }));
    const end = await runComputerTask(reading(), { nav, decide: deciding(), openApp, resolveApp, extract, askBefore: () => ({}), frames: false, wait: async () => {} });
    const order = nav.mock.calls.filter(([op, a]) => op === 'bring_to_front' || (op === 'observe' && !a.window)).map(([op, a]) => `${op} ${a.name || a.app}`);
    // Read from behind, nothing; Terminal up, read again; then Chrome back up to act in.
    expect(order.slice(0, 4)).toEqual(['observe com.apple.Terminal', 'bring_to_front Terminal', 'observe com.apple.Terminal', 'bring_to_front Google Chrome']);
    expect(extract.mock.calls[0][0].read.lines).toEqual(expect.arrayContaining(['name: Ada Lovelace']));
    expect(end.steps[0]).toMatchObject({ action: 'read', result: 'found name, email' });
  });

  it('follows the person to an app they bring up, when the objective names it', async () => {
    const { nav } = desk();
    const t = createTaskState({ text: 'copy the order number from Terminal into the Chrome form', app: 'Terminal' });
    nav.mockImplementation(async (op, args) => {
      if (op === 'front_app') return { app: 'Google Chrome', own: false };
      if (op === 'observe') return args.app === 'com.apple.Terminal' ? terminal : { observation: { frame: { seq: 7 }, elements: { app: 'Google Chrome', table_id: 'c7', items: CONTACT } }, window_title: 'Contact us' };
      return {};
    });
    const answers = [none(), call('done')];
    await runComputerTask(t, { nav, decide: vi.fn(async () => answers.shift()), resolveApp, frames: false, maxSteps: 2, wait: async () => {} });
    expect(t.get().objective.app).toBe('Google Chrome');
    expect(nav.mock.calls.filter(([op]) => op === 'observe').map(([, a]) => a.app)).toEqual(['com.apple.Terminal', 'com.google.Chrome']);
  });

  it('pieces: the lines it reads, the inputs it keeps, the question it asks, the apps an objective names', () => {
    expect(readLines(TERMINAL_OBSERVE).slice(0, 4)).toEqual(['$ cat card.txt', 'name: Ada Lovelace', 'email: ada@example.com', 'company: Acme']);
    // A terminal's newest lines are kept (its last ones), then the window's other lines from the top, 400 in all, each 1000 at most.
    const scroll = [...Array.from({ length: 450 }, (_, i) => ({ path: 'terminal', text: `line ${i}` })), { path: '', text: 'title' }];
    expect(readLines({ elements: { text: { lines: scroll } } })).toEqual(Array.from({ length: 400 }, (_, i) => `line ${i + 50}`));
    const short = [{ path: 'terminal', text: 'a'.repeat(1200) }, { path: '', text: ' ' }, { path: '', text: 'b' }, { path: '', text: 'c' }];
    expect(readLines({ elements: { text: { lines: short } } }, { most: 2 })).toEqual(['a'.repeat(1000), 'b']);
    expect(foundInputs({ 'first name': 'Ada', zip: 12345, empty: '', obj: {} })).toEqual({ first_name: 'Ada', zip: '12345' });
    expect(missingQuestion(['phone', 'job_title'], { app: 'Terminal' })).toEqual({ question: "I didn't find the phone and job title in Terminal. What are they?", wants: 'details' });
    expect(objectiveNames('fill the form in chrome', 'Google Chrome')).toBe(true);
    expect(objectiveNames('fill the form in my browser', 'Safari')).toBe(true);
    expect(objectiveNames('fill the form in my browser', 'Slack')).toBe(false);
    expect(objectiveNames('read the terminal', 'Terminal')).toBe(true);
  });
});


/* Owner live test: "Ask Claude in the terminal to summarize…" failed typing into the terminal's
   read-only output; the clipboard didn't work at all. */
describe('typing where the keyboard is, and the clipboard, in a step', () => {
  const lines = (texts) => ({ ...observation(), elements: { ...observation().elements, text: { lines: texts.map((text) => ({ text })) } } });
  const withLines = { observation: lines(['work: jane@work.test', 'home: jane@home.test']), window_title: 'Terminal', read_ms: 20 };
  function run(answers, { clipboard = {}, inputs = {}, text = 'copy the work email from the terminal' } = {}) {
    let reads = 0;
    const nav = vi.fn(async (op, args) => {
      if (op === 'observe' && args.window) return SHOT;
      // Each read a little different, as after an act.
      if (op === 'observe') {
        reads += 1;
        const seen = lines(['work: jane@work.test', 'home: jane@home.test']);
        return { ...withLines, observation: { ...seen, elements: { ...seen.elements, items: TABLE.map((c) => ({ ...c, value: `${reads}` })) } } };
      }
      if (op === 'clipboard') return clipboard[args.op] ?? { ok: true };
      if (op === 'act_body') return { ok: true };
      return {};
    });
    const decide = vi.fn(async ({ purpose }) => (purpose === 'voice_step' ? (answers.shift() ?? (() => call('done')))() : none()));
    const t = createTaskState({ text, inputs, app: 'zoom.us' });
    return { nav, decide, t, end: runComputerTask(t, { nav, decide, frames: false, maxSteps: 6, wait: async () => {} }) };
  }

  it('tells the server what it can do beyond the controls', () => {
    expect(stepState(createTaskState({ text: 'x', app: 'a' }).get(), {}).can).toEqual(STEP_CAN);
    expect(STEP_CAN).toEqual(['keyboard', 'clipboard']);
  });

  it("types with no control where the keyboard is: the input's text in place, then return", async () => {
    const typed = { tool_calls: [{ id: 'x', name: 'type', arguments: { input: 'command' }, p: 0.9 }], model: 'jev', act: { frame_seq: 1, table_id: 't1', commands: [{ op: 'type', input: 'command' }] } };
    const { nav, end } = run([() => typed, () => call('press_key', { key: 'return' })], { inputs: { command: 'ls' }, text: 'type ls in the terminal and press enter' });
    expect((await end).status).toBe('done');
    expect(acts(nav).map(([, a]) => a.body.commands)).toEqual([[{ op: 'type', text: 'ls' }], [{ op: 'press', keys: ['return'] }]]);
    expect(withText({ commands: [{ op: 'type', input: 'nope' }] }, {})).toBeNull();
  });

  it('copies only text that is on screen, and never says or keeps it', async () => {
    expect(onScreen(withLines.observation, 'jane@work.test')).toBe(true);
    expect(onScreen(withLines.observation, 'jane@made.up')).toBe(false);
    const { nav, end } = run([() => call('copy', { text: 'jane@made.up' }), () => call('copy', { text: 'jane@work.test' })]);
    const done = await end;
    expect(nav.mock.calls.filter(([op]) => op === 'clipboard').map(([, a]) => a)).toEqual([{ op: 'write', text: 'jane@work.test' }]);
    expect(done.steps.filter((x) => x.action === 'copy').map((x) => x.result)).toEqual(['that text is not on screen', 'ok']);
    expect(JSON.stringify(done.steps)).not.toContain('jane@');
  });

  it('copies a control or the selection, and pastes into a control or where the keyboard is', async () => {
    const { nav, end } = run([() => call('copy', { target: 'c1' }), () => call('copy'), () => call('paste', { target: 'c1' }), () => call('paste'), () => call('copy', { target: 'c9' })]);
    await end;
    expect(nav.mock.calls.filter(([op]) => op === 'clipboard').map(([, a]) => a)).toEqual([{ op: 'copy', n: 1 }, { op: 'copy' }, { op: 'paste', n: 1 }, { op: 'paste' }]);
  });

  it('reads what they copied as the input "clipboard", by length in the steps; a failed paste is a step that failed', async () => {
    const { end } = run([() => call('clipboard_text'), () => call('paste')], { clipboard: { read: { text: 'Lighthouse' }, paste: { error: "That didn't work." } } });
    const done = await end;
    expect(done.objective.inputs.clipboard).toBe('Lighthouse');
    expect(done.steps.map((x) => `${x.action}: ${x.result}`)).toEqual(expect.arrayContaining(['clipboard_text: ok, 10 characters', "paste: failed: That didn't work."]));
    expect(JSON.stringify(done.steps)).not.toContain('Lighthouse');
  });
});
