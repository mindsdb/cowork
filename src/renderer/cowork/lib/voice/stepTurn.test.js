import { describe, expect, it, vi } from 'vitest';
import { composedInput, createStepTurns, namedBefore, stepStuck } from './stepTurn';
import { createComputerTasks, namesPlaceInside, withInputs } from './computerTasks';
import { appsAsked } from './intent';
import { nameFit, nameFromInstruction, opensHelp, runStep, createStepMemory } from './stepMacros';
import { personWords } from './planLoop';

// Main's computer code as the renderer reaches it: a Form Lab window with a Subject field, and run_actions.
const given = (value = '') => ({ given: { stage: { app: 'Form Lab', window: 'Form Lab – Account settings', elements: [{ n: 1, role: 'textfield', label: 'Subject', value }] }, windows: [{ app: 'Form Lab', title: 'Form Lab – Account settings', desktop: 1 }] } });
function mainNav() {
  let subject = '';
  const nav = vi.fn(async (op, args) => {
    if (op === 'plan_given') return given(subject);
    if (op === 'run_actions') {
      for (const a of args.actions) if (a.kind === 'key.type' || a.kind === 'element.type' || a.kind === 'element.set') subject = String(a.args?.text ?? subject);
      return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) };
    }
    return { ok: true };
  });
  return nav;
}

describe('step-by-step mode in a call (COWORK_VOICE_STEP_MODE)', () => {
  it('one instruction: the server picks one macro, it runs in front through run_actions, and the line says what the check saw', async () => {
    const nav = mainNav();
    const step = vi.fn(async () => ({ macro: 'set_value', params: { label: 'Subject', value: 'Q3 review' } }));
    const stepTurn = createStepTurns({ nav, step });
    const line = await stepTurn('set the subject to Q3 review', 'Form Lab');
    expect(step.mock.calls[0][0]).toMatchObject({ say: 'set the subject to Q3 review', context: { front_app: 'Form Lab', screen_names: expect.arrayContaining(['Subject']) } });
    const ran = nav.mock.calls.filter(([op]) => op === 'run_actions').flatMap(([, a]) => a.actions);
    expect(ran.length).toBeGreaterThan(0);
    expect(ran.every((a) => a.lane === undefined)).toBe(true);
    expect(line).toMatch(/Q3 review/);
  });
  it('more than one step (anton), or no pick from the server, goes the usual way', async () => {
    const nav = mainNav();
    expect(await createStepTurns({ nav, step: async () => ({ macro: 'anton', params: {} }) })('book a flight and email it', '')).toBeNull();
    expect(await createStepTurns({ nav, step: async () => ({ unavailable: true }) })('type hi', '')).toBeNull();
    expect(nav.mock.calls.some(([op]) => op === 'run_actions')).toBe(false);
  });
  it('a new call starts a fresh memory', async () => {
    const nav = mainNav();
    let call = 1;
    const step = vi.fn(async () => ({ macro: 'type_text', params: { text: 'hello', field: 'Subject' } }));
    const stepTurn = createStepTurns({ nav, step, callSince: () => call });
    await stepTurn('type hello');
    expect(step.mock.calls[1]).toBeUndefined();
    await stepTurn('type it again');
    expect(step.mock.calls[1][0].context.memory.last_value).toBe('hello');
    call = 2;
    await stepTurn('type it');
    expect(step.mock.calls[2][0].context.memory.last_value).toBe('');
  });
  it('with the flag off there is no step turn and operate goes the usual way; on, a step pick answers the turn', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: [] } : { ok: true }));
    const plan = vi.fn(async () => ({ actions: [], said: 'Planned.' }));
    const off = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan });
    await off.operate({ goal: 'scroll down' });
    expect(plan).toHaveBeenCalledTimes(1);
    const stepTurn = vi.fn(async () => 'Scrolled down. Say that in a few words.');
    const on = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, stepTurn });
    expect(await on.operate({ goal: 'scroll down' })).toBe('Scrolled down. Say that in a few words.');
    expect(plan).toHaveBeenCalledTimes(1);
    // Handed back (null): the planner takes it.
    stepTurn.mockImplementationOnce(async () => null);
    await on.operate({ goal: 'plan my week in the calendar' });
    expect(plan).toHaveBeenCalledTimes(2);
  });
  // ENG-5836, the owner's 15:12 call (made-up names here): after "open Slack", "go to the channel X" was handed over as
  // {goal: "Go to the Slack channel", inputs: [X]}, matched the bring-up, and only raised Slack, three times, with the
  // operator's instruction spoken. Now the step turn takes it: the quick switcher, the channel, and the arrival read back.
  it('replay: Slack up, then "go to the channel acme-daily-example" opens it through the quick switcher and checks the arrival', async () => {
    const chan = (name) => `${name} (Channel) - Example Co - Slack`;
    const world = { title: chan('general'), switcher: null, sel: 0 };
    const suggested = () => (world.switcher ? ['acme-daily-example', 'acme-design-example'].filter((x) => x.startsWith(world.switcher.toLowerCase())) : []);
    const elements = () => [
      { n: 1, role: 'button', label: 'general' }, { n: 2, role: 'textarea', label: 'Message #general' },
      ...(world.switcher !== null ? [{ n: 3, role: 'textfield', label: 'switcher', value: world.switcher, focused: true }] : []),
      // Slack's switcher suggests what the typed text starts; the first is selected, and Return opens it.
      ...suggested().map((x, i) => ({ n: 4 + i, role: 'statictext', label: x })),
    ];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack', window: world.title, elements: elements() }, windows: [{ app: 'Slack', title: world.title, desktop: 1 }] } };
      if (op === 'bring_to_front') return { app: 'Slack' };
      if (op === 'run_actions') {
        for (const a of args.actions) {
          if (a.kind === 'key.press' && /^cmd\+k$/.test(a.args?.combo)) { world.switcher = ''; world.sel = 0; }
          else if (a.kind === 'key.press' && a.args?.combo === 'down') world.sel += 1;
          else if (a.kind === 'key.type' && world.switcher !== null) world.switcher += a.args.text;
          else if (a.kind === 'key.press' && a.args?.combo === 'return' && world.switcher !== null) { world.title = chan(suggested()[world.sel] || 'general'); world.switcher = null; }
        }
        return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) };
      }
      return { ok: true };
    });
    const step = vi.fn(async ({ say }) => (/channel/i.test(say) ? { macro: 'open_place', params: { name: 'acme-daily-example' } } : { macro: 'anton', params: {} }));
    const stepTurn = createStepTurns({ nav, step });
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), resolveApp: async (name) => ({ app: { name: /slack/i.test(name) ? 'Slack' : name } }), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan: vi.fn(async () => ({ actions: [], said: 'Planned.' })), stepTurn });
    expect(await tasks.operate({ goal: 'bring up Slack', app: 'Slack' })).toMatch(/^Slack's up\./);
    const line = await tasks.operate({ goal: 'Go to the Slack channel', app: 'Slack', inputs: { channel: 'acme-daily-example' } });
    expect(step.mock.calls.at(-1)[0].say).toBe('Go to the Slack channel acme-daily-example');
    const ran = nav.mock.calls.filter(([op]) => op === 'run_actions').flatMap(([, a]) => a.actions);
    expect(ran.map((a) => a.args?.combo || a.kind)).toEqual(expect.arrayContaining(['cmd+k', 'key.type', 'return']));
    expect(String(ran.find((a) => a.kind === 'key.type')?.args?.text || '')).not.toBe('');
    expect(world.title).toBe(chan('acme-daily-example'));
    expect(line).toMatch(/acme-daily-example/);
    expect(line).not.toMatch(/Slack's up/);
    // What the voice gets is the words only, never the operator's instruction.
    expect(personWords(line)).toMatch(/acme-daily-example/);
    expect(personWords(line)).not.toMatch(/\bSay\b|in a few words/i);
    // Raised once, for "bring up Slack"; never again in place of going to the channel.
    expect(nav.mock.calls.filter(([op]) => op === 'bring_to_front')).toHaveLength(1);
  });
  it('a place inside the app, or inputs, is never only a bring-up; the operator\'s tells never reach the voice', () => {
    expect(namesPlaceInside('Go to the Slack channel', {})).toBe(true);
    expect(namesPlaceInside('go to Slack', { channel: 'acme-daily-example' })).toBe(true);
    for (const g of ['take me to my DMs with Dana Example', 'go to the budget tab', 'switch to the Q3 plan doc']) expect(namesPlaceInside(g, {}), g).toBe(true);
    for (const g of ['go to Slack', 'bring up my terminal', 'show me Chrome']) expect(namesPlaceInside(g, {}), g).toBe(false);
    expect(personWords("Slack's up. Say only that, in a few words, then wait for what they say next.")).toBe("Slack's up.");
    expect(personWords('Back in Chrome. Say only that, in a few words.')).toBe('Back in Chrome.');
    expect(personWords('Ask exactly this: Which channel, acme-daily-example or acme-design-example?')).toBe('Which channel, acme-daily-example or acme-design-example?');
    expect(personWords("I don't know where they were before; say so in a few words.")).toBe("I don't know where they were before");
  });
  // ENG-5836, the owner's 15:25 call (made-up names): the name doubled in the query, the list read before it came,
  // joined words not matched, the request sentence typed as the query, Help opened, and "can you open Slack" dropped.
  it('replay: "acme hub payments" opens acmehub-payments from a list that comes 600 ms after typing, the name said once', async () => {
    const chan = (name) => `${name} (Channel) - Example Co - Slack`;
    const world = { title: chan('general'), switcher: null, typedAt: 0, sel: 0 };
    const ALL = ['Minura Example', 'acmehub_daily_stats', 'acmehub-payments', 'Michael Sample'];
    const suggested = () => (world.switcher && Date.now() - world.typedAt >= 600 ? ALL.filter((x) => x.toLowerCase().startsWith(world.switcher.toLowerCase())) : []);
    const elements = () => [
      { n: 1, role: 'button', label: 'general' },
      ...(world.switcher !== null ? [{ n: 3, role: 'textfield', label: 'switcher', value: world.switcher, focused: true }] : []),
      ...suggested().map((x, i) => ({ n: 10 + i, role: 'option', label: x })),
    ];
    const typed = [];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack', window: world.title, elements: elements() }, windows: [{ app: 'Slack', title: world.title, desktop: 1 }] } };
      if (op === 'run_actions') {
        for (const a of args.actions) {
          if (a.kind === 'key.press' && a.args?.combo === 'cmd+k') { world.switcher = ''; world.sel = 0; }
          else if (a.kind === 'key.type' && world.switcher !== null) { world.switcher += a.args.text; world.typedAt = Date.now(); typed.push(a.args.text); }
          else if (a.kind === 'element.press') { const hit = suggested().find((x) => x === a.target?.label); if (hit) { world.title = chan(hit); world.switcher = null; } }
          else if (a.kind === 'key.press' && a.args?.combo === 'return' && world.switcher !== null) { const hit = suggested()[world.sel]; if (hit) world.title = chan(hit); world.switcher = null; }
        }
        return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) };
      }
      return { ok: true };
    });
    const step = vi.fn(async ({ say }) => ({ macro: 'open_place', params: { name: say.replace(/^Go to the (.+) channel in Slack.*$/i, '$1') } }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), resolveApp: async (name) => ({ app: { name } }), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan: vi.fn(async () => ({ actions: [], said: 'Planned.' })), stepTurn: createStepTurns({ nav, step }) });
    const line = await tasks.operate({ goal: 'Go to the Acme Hub Payments channel in Slack', app: 'Slack', inputs: { channel: 'acme hub payments' } });
    expect(step.mock.calls[0][0].say).toBe('Go to the Acme Hub Payments channel in Slack');
    expect(typed.join('')).toMatch(/^Ac?/);
    expect(world.title).toBe(chan('acmehub-payments'));
    expect(personWords(line)).toMatch(/acmehub-payments/);
  }, 15_000);
  it('the goal with its inputs says each once; a request sentence is never the query; Help keys never pressed unasked', async () => {
    expect(withInputs('Go to the Acme Hub Payments channel', { channel: 'acme hub payments' })).toBe('Go to the Acme Hub Payments channel');
    expect(withInputs('Go to the Slack channel', { channel: 'acme-daily-example' })).toBe('Go to the Slack channel acme-daily-example');
    expect(nameFit('acme hub payments', 'acmehub-payments')).toBeGreaterThanOrEqual(0.95);
    expect(nameFit('acme hub daily stats', 'acmehub_daily_stats')).toBeGreaterThanOrEqual(0.95);
    expect(nameFromInstruction('Open the Acme Hub Payments channel from the visible list Mi')).toEqual({ instruction: true, name: 'Acme Hub Payments' });
    expect(nameFromInstruction('Click the visible Slack search result to open it')).toEqual({ instruction: true, name: null });
    expect(nameFromInstruction('acmehub-payments')).toEqual({ instruction: false, name: 'acmehub-payments' });
    expect(opensHelp({ kind: 'key.press', args: { combo: 'cmd+?' } })).toBe(true);
    expect(opensHelp({ kind: 'key.press', args: { combo: 'f1' } })).toBe(true);
    expect(opensHelp({ kind: 'key.press', args: { combo: 'cmd+k' } })).toBe(false);
    // The request sentence as open_place's name: asked about, nothing typed.
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const see = async () => ({ app: 'Slack', window: 'general (Channel) - Example Co - Slack', elements: [], windows: [] });
    const res = await runStep({ macro: 'open_place', params: { name: 'Click the visible Slack search result to open it' } }, { memory: createStepMemory(), see, act, os: 'mac' });
    expect(res).toMatchObject({ asks: true });
    expect(act).not.toHaveBeenCalled();
    // "Hey, can you open Slack": the app is taken from the words, whatever GPT-Live does with them.
    expect(appsAsked('Hey, can you open Slack')).toEqual([{ name: 'Slack' }]);
    expect(appsAsked('can you go to the channel acme hub payments')).toEqual([]);
  });
  // The owner approved one consult when a step is stuck (made-up names): after "Mi" the list shows acmehub-payments,
  // the heard name matches nothing well, the consult answers "press the row acmehub-payments", and it arrives.
  it('a stuck step consults once: the recovery pick runs in front, is checked, and the arrival is read back', async () => {
    const chan = (name) => `${name} (Channel) - Example Co - Slack`;
    const world = { title: chan('general'), switcher: null };
    const ALL = ['Minura Example', 'acmehub_daily_stats', 'acmehub-payments'];
    const elements = () => [
      { n: 1, role: 'button', label: 'general' },
      ...(world.switcher !== null ? [{ n: 3, role: 'textfield', label: 'switcher', value: world.switcher, focused: true }, ...ALL.map((x, i) => ({ n: 10 + i, role: 'option', label: x }))] : []),
    ];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack', window: world.title, elements: elements() }, windows: [{ app: 'Slack', title: world.title, desktop: 1 }] } };
      if (op === 'run_actions') {
        for (const a of args.actions) {
          if (a.kind === 'key.press' && a.args?.combo === 'cmd+k') world.switcher = '';
          else if (a.kind === 'key.type' && world.switcher !== null) world.switcher += a.args.text;
          else if (a.kind === 'element.press' && world.switcher !== null && ALL.includes(a.target?.label)) { world.title = chan(a.target.label); world.switcher = null; }
        }
        return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) };
      }
      return { ok: true };
    });
    const step = vi.fn(async () => ({ macro: 'open_place', params: { name: 'mint hop payment' } }));
    const consult = vi.fn(async () => ({ id: 'c1', model: 'example-reasoner', pick: { macro: 'click', params: { label: 'acmehub-payments', of: 'row' } } }));
    const consultOutcome = vi.fn();
    const rows = [];
    const said = vi.fn();
    const stepTurn = createStepTurns({ nav, step, consult, consultOutcome, say: said, log: (r) => rows.push(r) });
    const line = await stepTurn('go to the channel mint hop payment', 'Slack');
    expect(consult).toHaveBeenCalledTimes(1);
    expect(consult.mock.calls[0][0].instruction).toMatch(/^step-/);
    expect(consult.mock.calls[0][0]).toMatchObject({ kind: 'step', say: 'go to the channel mint hop payment', tried: { macro: 'name_lookup' }, check: { ok: false }, context: { front_app: 'Slack' } });
    expect(world.title).toBe(chan('acmehub-payments'));
    expect(line).not.toMatch(/^Ask exactly this/);
    expect(consultOutcome).toHaveBeenCalledWith('c1', true);
    expect(rows.find((r) => r.intent === 'step_consult')).toMatchObject({ tried: 'name_lookup', pick: 'click', model: 'example-reasoner', outcome: 'recovered' });
    expect(said).not.toHaveBeenCalled();
    // Can't, or no answer: today's question stands; and never for a refusal, a confirm, or a question on purpose.
    world.title = chan('general'); world.switcher = null;
    const cant = createStepTurns({ nav, step, consult: async () => ({ cant: true }), log: (r) => rows.push(r) });
    expect(await cant('go to the channel mint hop payment', 'Slack')).toMatch(/^Ask exactly this/);
    expect(rows.filter((r) => r.intent === 'step_consult').at(-1)).toMatchObject({ outcome: 'cant' });
    // The consult's own question is said as a step-mode ask; nothing runs.
    world.title = chan('general'); world.switcher = null;
    const asks = createStepTurns({ nav, step, consult: async () => ({ id: 'c2', pick: { macro: 'ask', params: { question: 'Do you mean acmehub-payments?' } } }) });
    expect(await asks('go to the channel mint hop payment', 'Slack')).toBe('Ask exactly this: Do you mean acmehub-payments?');
    expect(world.title).toBe(chan('general'));
    // An older server (422) or none (404): unavailable, today's question.
    const old = createStepTurns({ nav, step, consult: async () => { throw Object.assign(new Error('Unprocessable'), { status: 422 }); }, log: (r) => rows.push(r) });
    expect(await old('go to the channel mint hop payment', 'Slack')).toMatch(/^Ask exactly this/);
    expect(rows.filter((r) => r.intent === 'step_consult').at(-1)).toMatchObject({ outcome: 'unavailable' });
    expect(stepStuck({ ok: true, macro: 'refuse' })).toBe(false);
    expect(stepStuck({ ok: true, asks: true, macro: 'confirm' })).toBe(false);
    // Keys that went out are never typed again (the owner's 05:33 call): only a type that never ran is stuck.
    expect(stepStuck({ ok: false, checked: 'field', record: { macro: 'type_text' } })).toBe(false);
    expect(stepStuck({ ok: false, checked: 'failed', record: { macro: 'type_text' } })).toBe(true);
    expect(stepStuck({ ok: true, asks: true, macro: 'ask' })).toBe(false);
    expect(stepStuck({ ok: false, line: "That didn't work." })).toBe(true);
  });
  // The owner's 22:40 call (made-up names): the switcher marks the letters typed, so its names read in two pieces
  // ("A" and "cmeHub Daily Stats"); then the consult's click only closed the switcher and was logged as recovered.
  it('replay 22:40: a switcher that marks the typed letters still finds the channel; a recovery that lands nowhere is no recovery', async () => {
    const dm = 'Dana Example (DM) - Example Co - Slack';
    const chan = 'acmehub-daily-stats (Channel) - Example Co - Slack';
    const world = { title: dm, switcher: null };
    const elements = () => [
      { n: 1, role: 'button', label: 'Dana Example' },
      ...(world.switcher !== null ? [{ n: 3, role: 'textfield', label: 'switcher', value: world.switcher, focused: true },
        ...(world.switcher ? [{ n: 10, role: 'statictext', label: world.switcher.slice(0, 1).toUpperCase() }, { n: 11, role: 'statictext', label: 'cmeHub Daily Stats' }, { n: 12, role: 'statictext', label: world.switcher.slice(0, 1).toUpperCase() }, { n: 13, role: 'statictext', label: 'rchive' }] : [])] : []),
    ];
    const run = (actions) => {
      for (const a of actions) {
        if (a.kind === 'key.press' && a.args?.combo === 'cmd+k') world.switcher = '';
        else if (a.kind === 'key.type' && world.switcher !== null) world.switcher += a.args.text;
        else if (a.kind === 'key.press' && a.args?.combo === 'return' && world.switcher) { world.title = chan; world.switcher = null; }
        else if (a.kind === 'element.press' || (a.kind === 'key.press' && a.args?.combo === 'escape')) world.switcher = null;
      }
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    };
    const nav = vi.fn(async (op, args) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', window: world.title, elements: elements() }, windows: [{ app: 'Slack', title: world.title, desktop: 1 }] } } : op === 'run_actions' ? run(args.actions) : { ok: true }));
    const step = vi.fn(async () => ({ macro: 'open_place', params: { name: 'Acme Hub daily stats' } }));
    const consult = vi.fn();
    const stepTurn = createStepTurns({ nav, step, consult });
    const line = await stepTurn('open the Acme Hub daily stats channel', 'Slack');
    expect(world.title).toBe(chan);
    expect(consult).not.toHaveBeenCalled();
    expect(line).not.toMatch(/^Ask exactly this/);
    // A list the name isn't in: the consult's click closes the switcher, and that is not "recovered".
    world.title = dm; world.switcher = null;
    const rows = [];
    const closes = createStepTurns({ nav, step: async () => ({ macro: 'open_place', params: { name: 'Zeta weekly' } }), log: (r) => rows.push(r),
      consult: async () => ({ id: 'c9', pick: { macro: 'click', params: { label: 'cmeHub Daily Stats' } } }) });
    const said = await closes('open the Zeta weekly channel', 'Slack');
    expect(world.title).toBe(dm);
    expect(rows.find((r) => r.intent === 'step_consult')).toMatchObject({ outcome: 'still_stuck' });
    expect(said).not.toMatch(/dialog closed/i);
  });
  // The owner's 22:40 call (made-up names): "create a new channel. It's right here, look… this one" while pointing at
  // "Add channels": the look described the screen and did nothing. The pointed control goes to the picker, and is
  // pressed when the picker only asks.
  it('replay 22:40: a pointing request takes what was pointed at, and acts on it', async () => {
    const world = { menu: false };
    const nav = vi.fn(async (op, args) => {
      if (op === 'attention') return { pointed: [{ kind: 'pointed', role: 'AXButton', name: 'Add channels', app: 'Slack', words: 'this one', t: 1 }], deictic: true };
      if (op === 'plan_given') return { given: { stage: { app: 'Slack', window: 'general (Channel) - Example Co - Slack', elements: [{ n: 1, role: 'button', label: 'Add channels' }, ...(world.menu ? [{ n: 2, role: 'menuitem', label: 'Create a new channel' }] : [])] }, windows: [{ app: 'Slack', title: 'general (Channel) - Example Co - Slack', desktop: 1 }] } };
      if (op === 'run_actions') { if (args.actions.some((a) => a.target?.label === 'Add channels')) world.menu = true; return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) }; }
      return { ok: true };
    });
    const step = vi.fn(async () => ({ macro: 'ask', params: { question: 'Which one do you mean?' } }));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), resolveApp: async (name) => ({ app: { name } }), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan: vi.fn(async () => ({ actions: [], said: 'Planned.' })), stepTurn: createStepTurns({ nav, step }) });
    await tasks.operate({ goal: "Now, create a new channel. It's right here, look. This one", app: 'Slack' });
    expect(nav.mock.calls.some(([op, a]) => op === 'attention' && a.op === 'take')).toBe(true);
    expect(step.mock.calls[0][0].context.pointed).toEqual({ name: 'Add channels', role: 'AXButton', app: 'Slack' });
    expect(world.menu).toBe(true);
    // Words that don't point take nothing.
    nav.mockClear();
    await tasks.operate({ goal: 'Open the general channel', app: 'Slack' });
    expect(nav.mock.calls.some(([op]) => op === 'attention')).toBe(false);
  });
  // The owner's 02:36 call (made-up names): the look said "I see it: acmehub_daily_stats is in your sidebar", then
  // "Click that". Nothing pointed at: "that" is what the voice's last line named, clicked by its label as seen.
  it('replay 02:36: "click that" after a look clicks what the look named', async () => {
    const screen = { app: 'Slack', elements: [{ role: 'row', name: 'example-leads' }, { role: 'row', name: 'acmehub_payments' }, { role: 'row', name: 'acmehub_daily_stats' }] };
    const line = 'Yes, I see it: acmehub_daily_stats is in your sidebar, four below example-leads and just under acmehub_payments.';
    expect(namedBefore('Click that', line, screen)).toEqual({ name: 'acmehub_daily_stats', role: 'row', app: 'Slack' });
    expect(namedBefore('Click inbound leads', line, screen)).toBeNull();
    expect(namedBefore('what is that', line, screen)).toBeNull();
    const clicked = [];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack', window: 'example-leads (Channel) - Example Co - Slack', elements: screen.elements.map((e, i) => ({ n: i + 1, role: e.role, label: e.name })) }, windows: [] } };
      if (op === 'run_actions') { clicked.push(...args.actions.map((a) => a.target?.label)); return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) }; }
      return { ok: true };
    });
    const step = vi.fn(async () => ({ macro: 'click', params: { label: 'that' } }));
    await createStepTurns({ nav, step })('Click that', 'Slack', { lastLine: line });
    expect(step.mock.calls[0][0].context.pointed).toEqual({ name: 'acmehub_daily_stats', role: 'row', app: 'Slack' });
    expect(clicked).toContain('acmehub_daily_stats');
  });
  it('creating a channel is asked once, then its control pressed', async () => {
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const see = async () => ({ app: 'Slack', window: 'general (Channel) - Example Co - Slack', elements: [{ n: 4, role: 'menuitem', name: 'Create a new channel' }], windows: [] });
    const memory = createStepMemory();
    const asked = await runStep({ macro: 'confirm', params: { action: 'create', what: 'a new channel', label: 'Create a new channel' } }, { memory, see, act, os: 'mac' });
    expect(asked).toMatchObject({ asks: true, line: 'Create a new channel? Say yes to go ahead.' });
    expect(act).not.toHaveBeenCalled();
    await runStep({ macro: 'yes', params: {} }, { memory, see, act, os: 'mac', permit: vi.fn() });
    expect(act.mock.calls.flat(2)).toEqual([expect.objectContaining({ kind: 'element.press' })]);
  });
  // The owner: text to type that wasn't dictated is written by the person's model, with what is in view (made-up names).
  it('"tell her I\'m running late": "Writing it…", the model writes from the thread, the text is typed, and nothing is sent', async () => {
    const world = { box: '' };
    const elements = () => [
      { n: 1, role: 'button', label: 'Dana Example' }, { n: 2, role: 'statictext', label: 'Dana Example' },
      { n: 3, role: 'statictext', label: 'are we still on for 3?' }, { n: 4, role: 'textarea', label: 'composer', value: world.box, focused: true }, { n: 5, role: 'button', label: 'Send' },
    ];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack', window: 'Slack – Example', elements: elements() }, windows: [{ app: 'Slack', title: 'Slack – Example', desktop: 1 }] } };
      if (op === 'run_actions') { for (const a of args.actions) if (a.kind === 'key.type') world.box += a.args.text; return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) }; }
      return { ok: true };
    });
    const step = vi.fn(async () => ({ macro: 'type_text', params: { field: 'composer', compose: { instruction: "tell her I'm running late", to: 'Dana Example', kind: 'message' } } }));
    const consult = vi.fn(async () => ({ id: 'w1', model: 'example-writer', text: "Sorry, I'm running about 15 minutes late." }));
    const said = vi.fn();
    const rows = [];
    const stepTurn = createStepTurns({ nav, step, consult, say: said, log: (r) => rows.push(r) });
    const line = await stepTurn("tell her I'm running late", 'Slack', { inputs: { message: "I'm running late, sorry!" } });
    expect(said).toHaveBeenCalledWith('Writing it…');
    expect(consult).toHaveBeenCalledTimes(1);
    expect(consult.mock.calls[0][0]).toMatchObject({ kind: 'compose', say: "tell her I'm running late", candidate: "I'm running late, sorry!",
      context: { instruction: "tell her I'm running late", app: 'Slack', field: 'composer', to: 'Dana Example', thread: ['are we still on for 3?'], draft: '', kind: 'message' } });
    expect(world.box).toBe("Sorry, I'm running about 15 minutes late.");
    expect(nav.mock.calls.flatMap(([op, a]) => (op === 'run_actions' ? a.actions : [])).some((a) => /return/.test(a.args?.combo || '') || a.target?.label === 'Send')).toBe(false);
    expect(line).not.toMatch(/claim nothing/);
    // The row says a text was written, never the text.
    expect(JSON.stringify(rows)).not.toMatch(/running/);
    // No answer from the model: nothing typed, said as it is.
    world.box = '';
    const none = createStepTurns({ nav, step, consult: async () => ({ cant: true }) });
    expect(await none("tell her I'm running late", 'Slack')).toMatch(/couldn't write it.*claim nothing/);
    expect(world.box).toBe('');
    expect(composedInput({ goal: 'x', body: ' Hi Dana ' })).toBe('Hi Dana');
    expect(composedInput(null)).toBe('');
  });
  // The owner's 16:34 call (made-up names): a calendar's event chips are buttons with long labels; the name said
  // is one phrase in them. Today's chip (the one on now) is clicked, and what the consult sees holds the chips.
  it('replay: "click the Acme Standup meeting happening right now" presses today\'s event chip, found inside its long label', async () => {
    const at = new Date(2026, 11, 22, 11, 40).getTime();
    const world = { title: 'Google Calendar - Week of December 21, 2026 - Google Chrome', opened: null };
    const filler = Array.from({ length: 120 }, (_, i) => ({ n: 100 + i, role: 'statictext', label: `${(i % 31) + 1}` }));
    const chips = [
      { n: 500, role: 'button', label: '11:30am to 12pm, Acme Standup, Dana Example, Accepted, No location, December 21, 2026' },
      { n: 501, role: 'button', label: '11:30am to 12pm, Acme Standup, Dana Example, Accepted, No location, December 22, 2026' },
      { n: 502, role: 'button', label: '2pm to 3pm, Example Planning, Dana Example, Accepted, No location, December 22, 2026' },
    ];
    const elements = () => [{ n: 1, role: 'button', label: 'Today' }, ...filler, ...chips, ...(world.opened ? [{ n: 900, role: 'heading', label: 'Acme Standup' }] : [])];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Google Chrome', window: world.title, elements: elements() }, windows: [{ app: 'Google Chrome', title: world.title, desktop: 1 }] } };
      if (op === 'run_actions') {
        for (const a of args.actions) if (a.kind === 'element.press' && chips.some((c) => c.n === a.target?.element_id)) world.opened = a.target.element_id;
        return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) };
      }
      return { ok: true };
    });
    const step = vi.fn(async () => ({ macro: 'click', params: { label: 'Acme Standup' } }));
    const stepTurn = createStepTurns({ nav, step });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at);
    try {
      await stepTurn('Click the Acme Standup meeting happening right now in Google Calendar', 'Google Chrome');
    } finally { vi.useRealTimers(); }
    expect(world.opened).toBe(501);
    // The picker's names keep the chips though the page has more than 80 names.
    expect(step.mock.calls[0][0].context.screen_names).toEqual(expect.arrayContaining([chips[1].label]));
  });
  it('a click that finds nothing is said plainly, and a consult that stays stuck adds nothing; the consult sees the controls', async () => {
    const elements = [{ n: 1, role: 'button', label: 'Today' }, { n: 2, role: 'button', label: '9am to 10am, Example Review, December 22, 2026' }];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Google Chrome', window: 'Google Calendar', elements }, windows: [] } };
      if (op === 'run_actions') return { results: args.actions.map((a) => ({ id: a.id, status: 'failed', error: 'That step was missing what it acts on (an element on screen, or its text).' })) };
      return { ok: true };
    });
    const consult = vi.fn(async () => ({ pick: { macro: 'scroll_find', params: { label: 'Acme Standup' } } }));
    const rows = [];
    const stepTurn = createStepTurns({ nav, step: async () => ({ macro: 'click', params: { label: 'Acme Standup' } }), consult, log: (r) => rows.push(r) });
    const line = await stepTurn('Click the Acme Standup meeting', 'Google Chrome');
    expect(personWords(line)).toBe("I couldn't find Acme Standup on the screen.");
    expect(consult.mock.calls[0][0].context.elements).toEqual(expect.arrayContaining([{ role: 'button', label: '9am to 10am, Example Review, December 22, 2026' }]));
  });
  it('step-macros.8: click of event with when "now" presses the showing on now, though the words say no time', async () => {
    const at = new Date(2026, 11, 22, 9, 15).getTime();
    const elements = [
      { n: 7, role: 'button', name: '9am to 10am, Example Review, Dana Example, December 21, 2026' },
      { n: 8, role: 'button', name: '9am to 10am, Example Review, Dana Example, December 22, 2026' },
      { n: 9, role: 'button', name: '4pm to 5pm, Example Review, Dana Example, December 22, 2026' },
    ];
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const see = async () => ({ app: 'Google Chrome', window: 'Google Calendar', elements, windows: [] });
    await runStep({ macro: 'click', params: { label: 'Example Review', of: 'event', when: 'now' } }, { memory: createStepMemory(), see, act, os: 'mac', said: 'Click Example Review', now: () => at });
    expect(act.mock.calls.flatMap(([a]) => a).find((a) => a.kind === 'element.press')?.target?.element_id).toBe(8);
  });
  it('replay: a tab step with Chrome on another app brings Chrome up by its name, never an empty one', async () => {
    const world = { app: 'Terminal', title: 'harness-a' };
    const sent = [];
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') return { given: { stage: { app: world.app, window: world.title, elements: [{ n: 1, role: 'textfield', label: 'Address and search bar', value: '' }] }, windows: [{ app: 'Terminal', title: 'harness-a', desktop: 1 }, { app: 'Google Chrome', title: '', desktop: 3 }] } };
      if (op === 'run_actions') {
        for (const a of args.actions) {
          sent.push(a);
          // main's app.front: the app named in target.app (or args.name), never "".
          if (a.kind === 'app.front') { const name = a.target?.app || a.args?.app || a.args?.name || ''; if (name === 'Google Chrome') { world.app = 'Google Chrome'; world.title = 'New Tab'; } }
        }
        return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) };
      }
      return { ok: true };
    });
    const step = vi.fn(async () => ({ macro: 'tab', params: { op: 'new' }, place: { app: 'Google Chrome' } }));
    const line = await createStepTurns({ nav, step })('Open a new tab in Chrome', 'Google Chrome');
    const front = sent.find((a) => a.kind === 'app.front');
    expect(front.target.app).toBe('Google Chrome');
    expect(personWords(line)).not.toMatch(/couldn't find an app/);
  });
  it('step mode: the same request re-sent right after its step failed gets the honest line again, never a task', async () => {
    const stepTurn = vi.fn(async () => "I couldn't bring Example Browser up. Say that in a few words, and claim nothing beyond this.");
    const plan = vi.fn(async () => ({ actions: [], said: 'Planned.' }));
    const decide = vi.fn();
    const tasks = createComputerTasks({ nav: vi.fn(async () => ({ ok: true })), decide, openApp: vi.fn(), resolveApp: async (name) => ({ app: { name } }), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, stepTurn });
    const first = await tasks.operate({ goal: 'Open a new tab and go to example.com', app: 'Google Chrome' });
    expect(personWords(first)).toBe("I couldn't bring Example Browser up.");
    const again = await tasks.operate({ goal: 'Open a new tab and go to example.com', app: 'Chrome' });
    expect(personWords(again)).toBe("I couldn't bring Example Browser up.");
    expect(stepTurn).toHaveBeenCalledTimes(1);
    expect(plan).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });
  it('"go to Chrome" with its window on another desktop: up on that desktop when it came up, the honest reason when not', async () => {
    const answers = [{ app: { name: 'Google Chrome' }, desktop: 'Desktop 4' }, { error: "Google Chrome is on Desktop 4, and I couldn't switch there.", not_front: true }];
    const nav = vi.fn(async (op) => (op === 'bring_to_front' ? answers.shift() : { ok: true }));
    const make = () => createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), resolveApp: async (name) => ({ app: { name: name === 'Chrome' ? 'Google Chrome' : name } }), tell: vi.fn(() => true), endCall: vi.fn() });
    expect(personWords(await make().operate({ goal: 'Go to Chrome', app: 'Google Chrome' }))).toBe("Google Chrome's up on Desktop 4.");
    const line = await make().operate({ goal: 'Go to Chrome', app: 'Google Chrome' });
    expect(line).toMatch(/couldn't switch there/);
    expect(line).not.toMatch(/'s up/);
  });
  // The owner's 17:37 call (made-up sites): a web address always goes in by the address bar's key.
  const browserWorld = ({ app = 'Google Chrome', elsewhere = false } = {}) => {
    const world = { app: elsewhere ? 'Finder' : app, title: 'Example Start - Google Chrome', tabs: 1, bar: 'example-start.test', focus: null, keys: [] };
    const nav = vi.fn(async (op, args) => {
      if (op === 'plan_given') {
        return { given: { stage: { app: world.app, window: world.title, elements: world.app === 'Google Chrome' ? [{ n: 1, role: 'textfield', label: 'Address and search bar', value: world.bar, ...(world.focus === 'bar' ? { focused: true } : {}) }, { n: 2, role: 'tab', label: 'Example Start' }] : [] },
          windows: [{ app: 'Google Chrome', title: world.title, desktop: elsewhere ? 4 : 1 }, ...(elsewhere ? [{ app: 'Finder', title: 'Downloads', desktop: 1 }] : [])] } };
      }
      if (op === 'run_actions') {
        for (const a of args.actions) {
          world.keys.push(a.kind === 'key.press' ? a.args.combo : a.kind);
          // main's go-to: the app on its desktop, brought up by name.
          if (a.kind === 'app.front' && (a.target?.app || a.args?.name) === 'Google Chrome') world.app = 'Google Chrome';
          else if (a.kind === 'key.press' && a.args.combo === 'cmd+t') { world.tabs += 1; world.bar = ''; world.title = 'New Tab - Google Chrome'; world.focus = 'bar'; }
          else if (a.kind === 'key.press' && a.args.combo === 'cmd+l') world.focus = 'bar';
          else if (a.kind === 'key.press' && a.args.combo === 'cmd+a' && world.focus === 'bar') world.bar = '';
          else if (a.kind === 'key.type' && world.focus === 'bar') world.bar += a.args.text;
          else if (a.kind === 'key.press' && a.args.combo === 'return' && world.focus === 'bar') { world.bar = `https://${world.bar}/`; world.title = `${world.bar} - Google Chrome`; world.focus = null; }
        }
        return { results: args.actions.map((a) => ({ id: a.id, status: 'done' })) };
      }
      return { ok: true };
    });
    return { world, nav };
  };
  it('replay: "open a new tab and go to example-mail.test" read as a tab title is a new tab, the address bar by its key, the address, checked', async () => {
    const { world, nav } = browserWorld();
    const step = vi.fn(async () => ({ macro: 'tab', params: { op: 'title', title: 'example-mail.test' } }));
    const line = await createStepTurns({ nav, step })('Open a new tab and go to example-mail.test', 'Google Chrome');
    expect(world.tabs).toBe(2);
    expect(world.keys).toEqual(['cmd+t', 'cmd+l', 'cmd+a', 'key.type', 'return']);
    expect(world.bar).toBe('https://example-mail.test/');
    expect(personWords(line)).toBe('Opened example-mail.test.');
  });
  it('replay: "type example-mail.test into the address bar" goes in by cmd+L, never a field looked for by its label', async () => {
    const { world, nav } = browserWorld();
    const step = vi.fn(async () => ({ macro: 'type_text', params: { text: 'example-mail.test', field: 'address bar' } }));
    const line = await createStepTurns({ nav, step })('Type example-mail.test into the address bar', 'Google Chrome');
    expect(world.keys).toEqual(['cmd+l', 'cmd+a', 'key.type', 'return']);
    expect(personWords(line)).toBe('Opened example-mail.test.');
  });
  it('replay: Chrome on another desktop comes up by name first, then the address goes in', async () => {
    const { world, nav } = browserWorld({ elsewhere: true });
    const step = vi.fn(async () => ({ macro: 'browse', params: { op: 'url', url: 'example-mail.test' }, place: { app: 'Google Chrome' } }));
    const line = await createStepTurns({ nav, step })('Go to example-mail.test in Chrome', 'Google Chrome');
    expect(world.keys[0]).toBe('app.front');
    expect(world.keys.slice(1)).toEqual(['cmd+l', 'cmd+a', 'key.type', 'return']);
    expect(personWords(line)).toBe('Opened example-mail.test.');
  });
});

// The owner's 04:35 call: Chrome brought up by open_app, and the step memory still on Slack.
describe('an app brought up outside a step: the step memory follows the person', () => {
  it('broughtUp moves the last place there, and keeps the one before for "go back"', async () => {
    const memory = createStepMemory();
    memory.place({ app: 'Slack' });
    const turns = createStepTurns({ nav: vi.fn(async () => null), step: vi.fn(), callSince: () => 1, newMemory: () => memory });
    turns.broughtUp('Google Chrome');
    expect(memory.get().last_place).toEqual({ app: 'Google Chrome' });
    expect(memory.get().app_history).toEqual(['Slack']);
    turns.broughtUp('');
    expect(memory.get().last_place).toEqual({ app: 'Google Chrome' });
  });
});

describe('open_app tells the step memory (computerTasks)', () => {
  it('a bring-up by open_app calls stepTurn.broughtUp with the app that came up', async () => {
    const stepTurn = Object.assign(vi.fn(async () => null), { broughtUp: vi.fn() });
    const nav = vi.fn(async (op) => (op === 'bring_to_front' ? { app: { name: 'Google Chrome' } } : {}));
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), stepTurn });
    await tasks.openApp('Google Chrome');
    expect(stepTurn.broughtUp).toHaveBeenCalledWith('Google Chrome');
  });
});

describe('a click label only part of a control holds (04:35: "the first email about Northwind" pressed "First time")', () => {
  it('needs every word that names something, never an ordinal or the kind of thing alone', async () => {
    const els = [{ n: 9, role: 'link', name: 'First time here? Take the tour' }, { n: 1, role: 'row', name: 'Notice of upcoming debit - Northwind' }, { n: 2, role: 'row', name: 'Your weekly summary' }];
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done', verified: true })) }));
    const see = async () => ({ app: 'Google Chrome', window: 'Inbox - Mail', elements: els, windows: [] });
    await runStep({ macro: 'click', params: { label: 'first email about Northwind' } }, { memory: createStepMemory(), see, act, os: 'mac', said: 'Open the first email about Northwind' });
    expect(act.mock.calls.flat(2).find((a) => a.kind === 'element.press')).toMatchObject({ target: { label: 'Notice of upcoming debit - Northwind', element_id: 1 } });
    act.mockClear();
    const res = await runStep({ macro: 'click', params: { label: 'first email about Contoso' } }, { memory: createStepMemory(), see, act, os: 'mac', said: 'Open the first email about Contoso' });
    expect(act.mock.calls.flat(2).some((a) => a.target?.element_id === 9)).toBe(false);
    expect(res.ok).toBe(false);
  });
});
