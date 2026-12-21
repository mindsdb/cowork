import { describe, expect, it, vi } from 'vitest';
import { PLAN_ROUNDS, planLine, runPlan } from './planLoop';

const view = { given: { stage: { app: 'Google Chrome', elements: [{ n: 2, role: 'textfield', label: 'Email' }] }, windows: [] } };

function navWith(results = [{ id: 'a1', status: 'done' }]) {
  return vi.fn(async (op) => {
    if (op === 'plan_given') return view;
    if (op === 'run_actions') return { results };
    return { ok: true };
  });
}

describe('runPlan', () => {
  it('plans, runs, sends what happened back, and ends when the planner has nothing left', async () => {
    const nav = navWith();
    const plan = vi.fn().mockResolvedValueOnce({ by: 'rules', actions: [{ id: 'a1', kind: 'element.type', target: { element_id: 2 }, args: { text: 'a@example.com' } }] }).mockResolvedValueOnce({ by: 'rules', actions: [] });
    expect(await runPlan({ goal: 'type my email', nav, plan })).toEqual({ done: true, rounds: 1 });
    expect(plan.mock.calls[1][0].given.attempts).toEqual([{ action: { kind: 'element.type', target: { element_id: 2 } }, status: 'done' }]);
    expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ actions: [expect.objectContaining({ id: 'a1' })] }));
    const events = [];
    plan.mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValueOnce({ actions: [] });
    await runPlan({ goal: 'x', nav, plan, onEvent: (e) => events.push(e.type) });
    expect(events).toEqual(['round', 'ran']);
  });
  it('falls back to v1 when v2 can not serve the first round, and reports later failures', async () => {
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ unavailable: true }) })).toEqual({ fallback: true });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ escalate: { reason: 'hard' } }) })).toEqual({ fallback: true });
    expect(await runPlan({ goal: 'x', nav: vi.fn(async () => ({ error: 'off' })), plan: vi.fn() })).toEqual({ fallback: true });
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValue({ error: 'no_model' });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan })).toEqual({ done: false, error: 'no_model' });
  });
  it('passes on a question, a cannot, a confirm, a stop, and gives up after its rounds', async () => {
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ ask: { question: 'Which email?' } }) })).toEqual({ ask: { question: 'Which email?' } });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ cannot: { reason: 'no such app' } }) })).toEqual({ cannot: { reason: 'no such app' } });
    const asks = vi.fn(async (op) => (op === 'plan_given' ? view : op === 'run_actions' ? { results: [{ id: 'a1', status: 'asked' }], ask: 'Send it?' } : {}));
    expect(await runPlan({ goal: 'x', nav: asks, plan: async () => ({ actions: [{ id: 'a1', kind: 'element.press' }] }) })).toEqual({ ask: 'Send it?', confirm: true });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: vi.fn(), stopped: () => true })).toEqual({ stopped: true });
    const plan = vi.fn(async () => ({ actions: [{ id: 'a1', kind: 'key.press' }] }));
    expect(await runPlan({ goal: 'x', nav: navWith(), plan })).toEqual({ done: false, error: 'too many rounds' });
    expect(plan).toHaveBeenCalledTimes(PLAN_ROUNDS);
  });
  it('says each outcome in a line', () => {
    expect(planLine({ done: true }, 'type my email')).toMatch(/^Done: type my email/);
    expect(planLine({ stopped: true })).toMatch(/Stopped/);
    expect(planLine({ waiting: true }, 'send the form')).toMatch(/"send the form" is waiting/);
    expect(planLine({ ask: 'Which email?' })).toMatch(/^Which email\?/);
    expect(planLine({ ask: { question: 'Which one?' } })).toMatch(/^Which one\?/);
    expect(planLine({ cannot: { reason: 'no such app' } })).toMatch(/no such app/);
    expect(planLine({ ask: { kind: 'ask', args: { question: 'What should I click?' } } })).toMatch(/^What should I click\?/);
    expect(planLine({ cannot: { kind: 'cannot', args: { reason: "I don't see the Export button here." } } })).toBe("That can't be done: I don't see the Export button here. Say so in a few words.");
    expect(planLine({ done: false, error: 'too many rounds' })).toMatch(/too many rounds/);
  });
});
