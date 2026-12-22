import { describe, expect, it, vi } from 'vitest';
import { createStepTurns } from './stepTurn';
import { createComputerTasks } from './computerTasks';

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
    const off = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), fastPath: () => true, plan });
    await off.operate({ goal: 'scroll down' });
    expect(plan).toHaveBeenCalledTimes(1);
    const stepTurn = vi.fn(async () => 'Scrolled down. Say that in a few words.');
    const on = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), fastPath: () => true, plan, stepTurn });
    expect(await on.operate({ goal: 'scroll down' })).toBe('Scrolled down. Say that in a few words.');
    expect(plan).toHaveBeenCalledTimes(1);
    // Handed back (null): the planner takes it.
    stepTurn.mockImplementationOnce(async () => null);
    await on.operate({ goal: 'plan my week in the calendar' });
    expect(plan).toHaveBeenCalledTimes(2);
  });
});
