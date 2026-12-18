import { describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_TIMEOUT_S, MAX_NONE, MAX_STEPS, STEP_FORMAT, candidateLine, confirmQuestion, confirmStep, needsConfirmation, runComputerTask, stepState,
} from './computerNav';
import { createTaskState } from './taskState';

const CANDIDATES = [
  { id: 'c1', role: 'AXSearchField', label: 'Search', value: '', enabled: true, focused: false, path: 'Top' },
  { id: 'c2', role: 'AXButton', label: 'Contacts', value: '', enabled: true, focused: false, path: '' },
  { id: 'c3', role: 'AXButton', label: 'Meet', value: '', enabled: true, focused: false, path: '' },
];
const observation = (candidates = CANDIDATES, extra = {}) => ({
  source: 'app', app: 'zoom.us', pid: 1, window_title: 'Zoom', window_id: 7, candidates, read_ms: 40, node_count: 90, ...extra,
});
const call = (name, args = {}, p = 0.95) => ({ tool_calls: [{ id: 'x', name, arguments: args, p }], model: 'jev', ms: 300 });
const none = () => ({ tool_calls: [], fast_path: true, model: 'jev' });

/* A nav whose reads change after each act, unless `still`. */
function fakeNav({ reads = null, acts = {}, still = false } = {}) {
  let n = 0;
  return vi.fn(async (op, args) => {
    if (op === 'read') {
      if (reads) return reads.shift() ?? { observation: observation() };
      return { observation: observation(CANDIDATES.map((c) => ({ ...c, value: still ? '' : `${n}` }))) };
    }
    if (op === 'act') {
      n += 1;
      return acts[args.action] ?? { ok: true, label: CANDIDATES.find((c) => c.id === args.target)?.label || args.key };
    }
    if (op === 'capture') return { frame: 'QUJD' };
    return {};
  });
}
const task = (extra = {}) => createTaskState({ text: 'open contacts and search for Ana', inputs: { contact: 'Ana' }, app: 'zoom.us', ...extra });

describe('needsConfirmation', () => {
  const button = (label) => ({ role: 'AXButton', label });
  it.each(['Delete Note', 'Delete', 'Move to Trash', 'Remove', 'Empty Trash'])('by default a button %j does: deleting asks', (label) => {
    expect(needsConfirmation(button(label))).toBe(true);
  });
  it.each(['Meet', 'Join', 'Send', 'Post', 'Call', 'Buy now', 'Pay', 'Video call'])('by default a button %j does not: sending, calling, buying and paying go ahead', (label) => {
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
    ['Call', { contact: 'Alejandro Torres' }, 'zoom.us', 'Call Alejandro Torres?'],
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
  it('keeps to the voice_step limits: 25 controls, 8 input names, 9 last steps', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ ...CANDIDATES[1], id: `c${i + 1}`, label: `Row ${i}` }));
    const inputs = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`in${i}`, 'v']));
    const t = createTaskState({ text: 'x', inputs });
    for (let i = 0; i < 12; i += 1) t.addStep({ action: 'scroll', target_label: 'List', result: 'ok' });
    const state = stepState(t.get(), observation(many));
    expect(state.controls).toHaveLength(25);
    expect(state.inputs).toHaveLength(8);
    expect(state.last_steps).toHaveLength(9);
    expect(state.last_steps.at(-1)).toBe('12. scroll "List": ok');
  });

  it('describe a control as the server does', () => {
    expect(candidateLine({ role: 'AXButton', label: 'Go', value: 'x', path: 'Top', enabled: false, focused: true })).toBe("AXButton 'Go' (x) in Top, disabled, focused");
  });

  it('carry input names, never their values', () => {
    const state = stepState(task().get(), observation());
    expect(state).toMatchObject({ objective: 'open contacts and search for Ana', app: 'zoom.us', window: 'Zoom', inputs: ['contact'], last_steps: [] });
    expect(state.controls[0]).toBe("c1: AXSearchField 'Search' in Top");
    expect(JSON.stringify(state)).not.toContain('"Ana"');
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
    expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ action: 'type', target: 'c1', text: 'Ana' }));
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
  });

  it(`is blocked after ${MAX_NONE} answers in a row with no tool`, async () => {
    const decide = vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(call('click', { target: 'c2' }))
      .mockResolvedValueOnce(none()).mockResolvedValueOnce(none());
    const final = await runComputerTask(task(), { nav: fakeNav(), decide, frames: false });
    expect(final.status).toBe('blocked');
    expect(final.note).toMatch(/couldn't tell what to do next in zoom.us/);
    expect(decide).toHaveBeenCalledTimes(4);
  });

  it(`stops at ${MAX_STEPS} steps`, async () => {
    const decide = vi.fn(async () => call('scroll', { target: 'c2', direction: 'down' }));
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
    ['a missing control', {}, call('click', { target: 'c9' }), "The step named a control that isn't there (c9)."],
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
    const nav = fakeNav({ reads: [{ error: "zoom.us isn't open." }, { observation: observation() }] });
    const final = await runComputerTask(task(), { nav, decide: async () => call('done'), openApp, wait: async () => {} });
    expect(openApp).toHaveBeenCalledWith('zoom.us');
    expect(final.status).toBe('done');
  });

  it('marks a click that changed nothing on screen', async () => {
    const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('done'));
    const final = await runComputerTask(task(), { nav: fakeNav({ still: true }), decide });
    expect(final.steps[0].result).toBe('ok, nothing changed on screen');
  });

  describe('the confirmation guard', () => {
    // "Sending, posting or calling" turned on: Zoom's "Meet" asks.
    const SEND_ON = () => ({ delete: true, buy: false, send: true });

    it('by default clicks "Meet" with no question, and asks before "Delete"', async () => {
      const nav = fakeNav();
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(task({ text: 'start a Zoom call with Ana' }), { nav, decide });
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ target: 'c3', confirmed: false }));
      expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(0);
      const withDelete = [...CANDIDATES, { id: 'c4', role: 'AXButton', label: 'Delete', value: '', enabled: true, focused: false, path: '' }];
      const t = task({ text: 'delete the note', inputs: {} });
      const nav2 = vi.fn(async (op) => (op === 'read' ? { observation: observation(withDelete) } : op === 'confirm' ? new Promise(() => {}) : { ok: true, label: 'Delete' }));
      const running = runComputerTask(t, { nav: nav2, decide: vi.fn().mockResolvedValueOnce(call('click', { target: 'c4' })).mockResolvedValueOnce(call('done')) });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      expect(t.get().note).toBe('Delete in zoom.us?');
      t.confirm(true);
      expect((await running).status).toBe('done');
    });

    it('with every switch off, nothing asks, deleting included', async () => {
      const withDelete = [...CANDIDATES, { id: 'c4', role: 'AXButton', label: 'Delete', value: '', enabled: true, focused: false, path: '' }];
      const nav = vi.fn(async (op) => (op === 'read' ? { observation: observation(withDelete.map((c) => ({ ...c, value: String(Math.random()) }))) } : { ok: true, label: 'Delete' }));
      const off = () => ({ delete: false, buy: false, send: false });
      const final = await runComputerTask(task(), { nav, decide: vi.fn().mockResolvedValueOnce(call('click', { target: 'c4' })).mockResolvedValueOnce(call('done')), askBefore: off });
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ target: 'c4', confirmed: false, ask: { delete: false, buy: false, send: false } }));
      expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(0);
    });

    it('asks once, at the risky click only: not before the task, not at a safe click of a risky goal', async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const nav = fakeNav();
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('click', { target: 'c3' }))
        .mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      const running = runComputerTask(t, { nav, decide, askBefore: SEND_ON });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
      // "Contacts" went ahead with no question; "Meet" waits, naming the action and who.
      expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ target: 'c2', confirmed: false }));
      expect(nav.mock.calls.filter((c) => c[0] === 'act')).toHaveLength(1);
      expect(t.get().note).toBe('Meet Ana?');
      t.confirm(true);
      const final = await running;
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ target: 'c3', confirmed: true }));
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
      expect(nav.mock.calls.filter((c) => c[0] === 'act')).toHaveLength(0);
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
    });

    it('a yes on the pill goes on without a spoken one', async () => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const base = fakeNav();
      const nav = vi.fn(async (op, args) => (op === 'confirm' ? { approved: true, reason: 'approve', shown: true } : base(op, args)));
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('done'));
      expect((await runComputerTask(t, { nav, decide, askBefore: SEND_ON })).status).toBe('done');
      expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ target: 'c3', confirmed: true }));
      expect(nav).not.toHaveBeenCalledWith('dismiss_confirm', {});
    });

    it.each(['timeout', 'escape'])('the pill running out (%s) is a no', async (reason) => {
      const t = task({ text: 'start a Zoom call with Ana' });
      const base = fakeNav();
      const nav = vi.fn(async (op, args) => (op === 'confirm' ? { approved: false, reason, shown: true } : base(op, args)));
      const final = await runComputerTask(t, { nav, decide: async () => call('click', { target: 'c3' }), askBefore: SEND_ON });
      expect(final.status).toBe('stopped');
      expect(nav.mock.calls.filter((c) => c[0] === 'act')).toHaveLength(0);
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
      const box = [...CANDIDATES, { id: 'c4', role: 'AXCheckBox', label: 'Send me a copy', value: '0', enabled: true, focused: false, path: '' }];
      const nav = vi.fn(async (op) => (op === 'read' ? { observation: observation(box.map((c, i) => ({ ...c, value: `${i}${Math.random()}` }))) } : { ok: true, label: 'Send me a copy' }));
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c4' })).mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(t, { nav, decide, askBefore: SEND_ON });
      expect(final.status).toBe('done');
      expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ target: 'c4', confirmed: false }));
    });

    it("reads with the objective and its inputs' names as the hint", async () => {
      const nav = fakeNav();
      await runComputerTask(task(), { nav, decide: async () => call('done') });
      expect(nav).toHaveBeenCalledWith('read', { app: 'zoom.us', hint: 'open contacts and search for Ana contact' });
    });

    it("asks when main refuses a risky control's click, for a goal that looked safe", async () => {
      const t = task();
      let refused = false;
      const nav = vi.fn(async (op, args) => {
        if (op === 'read') return { observation: observation() };
        if (op === 'act' && !args.confirmed && !refused) { refused = true; return { ask: 'Meet' }; }
        return { ok: true, label: 'Meet' };
      });
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c3' })).mockResolvedValueOnce(call('click', { target: 'c3' }))
        .mockResolvedValueOnce(call('done'));
      // 'Meet' is a risky label: the renderer asks before main has to.
      const running = runComputerTask(t, { nav, decide, askBefore: SEND_ON });
      await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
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
    const shot = { frame: 'QUJD', width: 768, height: 480, bytes: 3, ms: 90 };

    it('when no step clears the threshold, captures the window and asks the same step again with it', async () => {
      const nav = fakeNav();
      nav.mockImplementation(async (op, args) => (op === 'capture' ? shot : op === 'read' ? { observation: observation() } : { ok: true, label: 'Contacts', args }));
      const record = vi.fn();
      const decide = vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(task(), { nav, decide, record });
      expect(nav).toHaveBeenCalledWith('capture', { quiet: true });
      expect(decide.mock.calls[1][0]).toMatchObject({ purpose: 'voice_step', images: ['data:image/jpeg;base64,QUJD'] });
      expect(decide.mock.calls[1][0].state).toEqual(decide.mock.calls[0][0].state);
      expect(decide.mock.calls[1][0]).not.toHaveProperty('tools');
      expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ action: 'click', target: 'c2' }));
      expect(final.status).toBe('done');
      // The step records the frame's size and timing, never the image.
      expect(record.mock.calls[0][0].frame).toMatchObject({ width: 768, height: 480, bytes: 3, capture_ms: 90, why: 'below threshold', cleared: true });
      expect(JSON.stringify(record.mock.calls[0][0])).not.toContain('QUJD');
    });

    it('acts only if the answer with the frame clears the threshold', async () => {
      const nav = fakeNav();
      nav.mockImplementation(async (op) => (op === 'capture' ? shot : op === 'read' ? { observation: observation() } : { ok: true }));
      const decide = vi.fn().mockResolvedValue(none());
      const final = await runComputerTask(task(), { nav, decide });
      expect(final.status).toBe('blocked');
      expect(nav).not.toHaveBeenCalledWith('act', expect.anything());
      expect(decide).toHaveBeenCalledTimes(4);
    });

    it('with no labelled control, asks with a frame even after a sure answer', async () => {
      const bare = CANDIDATES.map((c) => ({ ...c, label: '' }));
      const nav = vi.fn(async (op) => (op === 'capture' ? shot : op === 'read' ? { observation: observation(bare) } : { ok: true }));
      const decide = vi.fn().mockResolvedValueOnce(call('click', { target: 'c2' })).mockResolvedValueOnce(call('done'));
      const final = await runComputerTask(task(), { nav, decide });
      expect(decide.mock.calls[1][0].images).toHaveLength(1);
      expect(final.status).toBe('done');
      expect(nav).not.toHaveBeenCalledWith('act', expect.anything());
    });

    it('a sure step on labelled controls never captures', async () => {
      const nav = fakeNav();
      await runComputerTask(task(), { nav, decide: vi.fn().mockResolvedValueOnce(call('done')) });
      expect(nav).not.toHaveBeenCalledWith('capture', expect.anything());
    });

    it('without a frame (no Screen Recording), goes on without one and says why on the step', async () => {
      const nav = vi.fn(async (op) => (op === 'capture' ? { error: 'Screen Recording is off.' } : { observation: observation() }));
      const record = vi.fn();
      const decide = vi.fn().mockResolvedValue(none());
      await runComputerTask(task(), { nav, decide, record });
      expect(decide).toHaveBeenCalledTimes(2);
      expect(record.mock.calls[0][0].frame).toEqual({ error: 'Screen Recording is off.', why: 'below threshold' });
    });

    it('with frames off, never captures', async () => {
      const nav = fakeNav();
      await runComputerTask(task(), { nav, frames: false, decide: vi.fn().mockResolvedValueOnce(none()).mockResolvedValueOnce(none()) });
      expect(nav).not.toHaveBeenCalledWith('capture', expect.anything());
    });
  });
});
