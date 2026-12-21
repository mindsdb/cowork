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
    expect(await runPlan({ goal: 'type my email', nav, plan })).toEqual({ done: true, rounds: 1, ran: 1 });
    expect(plan.mock.calls[1][0].given.attempts).toEqual([{ action: { kind: 'element.type', target: { element_id: 2 } }, status: 'done' }]);
    expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ actions: [expect.objectContaining({ id: 'a1' })] }));
    const events = [];
    plan.mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValueOnce({ actions: [] });
    await runPlan({ goal: 'x', nav, plan, onEvent: (e) => events.push(e.type) });
    // The second round is the next step, not a replan: no slow cue unless the server's reply says so.
    expect(events).toEqual(['round', 'ran']);
    plan.mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValueOnce({ actions: [], slow: true, slow_kind: 'replan' });
    const cued = [];
    await runPlan({ goal: 'x', nav, plan, onEvent: (e) => cued.push(e.type === 'slow' ? `slow:${e.kind}` : e.type) });
    expect(cued).toEqual(['round', 'ran', 'slow:replan']);
  });
  it('falls back to v1 when v2 can not serve the first round, and reports later failures', async () => {
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ unavailable: true }) })).toEqual({ fallback: true });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ escalate: { reason: 'hard' } }) })).toEqual({ fallback: true, escalated: { attempts: [], reason: 'hard' } });
    expect(await runPlan({ goal: 'x', nav: vi.fn(async () => ({ error: 'off' })), plan: vi.fn() })).toEqual({ fallback: true });
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValue({ error: 'no_model' });
    // A later round's failure goes up v1's ladder too, with what was tried.
    expect(await runPlan({ goal: 'x', nav: navWith(), plan })).toMatchObject({ fallback: true, escalated: { reason: 'the planner failed: no_model' } });
  });
  it("sends the call's recent words and goals as items on plan and resolve (draft.8 compose context)", async () => {
    const events = [{ kind: 'utterance', text: 'type a message asking if the build passed' }, { kind: 'action', text: 'x' }, { kind: 'goal', text: 'ask in Terminal', goal_id: 'g1' }];
    const nav = vi.fn(async (op) => (op === 'store_recent' ? { events } : op === 'plan_given' ? view : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : {}));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.type', args: { text: 'did the build pass?' } }] }).mockResolvedValueOnce({ actions: [] });
    const resolve = vi.fn(async () => ({ actions: [] }));
    await runPlan({ goal: 'ask it', nav, plan, route: async () => ({ route: 'command' }), resolve });
    const items = [{ kind: 'utterance', text: 'type a message asking if the build passed' }, { kind: 'goal', text: 'ask in Terminal', goal_id: 'g1' }];
    expect(resolve.mock.calls[0][0].items).toEqual(items);
    expect(plan.mock.calls[0][0].items).toEqual(items);
    // An earlier call's words stay out: the store outlives calls.
    const old = [{ kind: 'utterance', text: 'an earlier call', at_ms: 10 }, { kind: 'goal', text: 'this call', goal_id: 'g2', at_ms: 500 }];
    const nav2 = vi.fn(async (op) => (op === 'store_recent' ? { events: old } : op === 'plan_given' ? view : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : {}));
    const plan2 = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValueOnce({ actions: [] });
    await runPlan({ goal: 'x', nav: nav2, plan: plan2, since: 100 });
    expect(plan2.mock.calls[0][0].items).toEqual([{ kind: 'goal', text: 'this call', goal_id: 'g2' }]);
  });
  it("writes how the goal ended for the feed: done, failed, asked; nothing while v1 still has it", async () => {
    const written = [];
    const nav = (results) => vi.fn(async (op, a) => {
      if (op === 'store_write') written.push(a);
      return op === 'plan_given' ? view : op === 'run_actions' ? { results } : {};
    });
    const statuses = () => written.filter((w) => w.kind === 'goal' && w.status).map((w) => w.status);
    await runPlan({ goal: 'x', nav: nav([{ id: 'a1', status: 'done' }]), plan: vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValueOnce({ actions: [] }) });
    await runPlan({ goal: 'x', nav: nav([]), plan: async () => ({ cannot: { reason: 'no' } }) });
    await runPlan({ goal: 'x', nav: nav([]), plan: async () => ({ ask: { question: 'which?' } }) });
    await runPlan({ goal: 'x', nav: nav([]), plan: async () => ({ unavailable: true }) });
    expect(statuses()).toEqual(['done', 'failed', 'asked']);
  });
  it('hands an escalate in any round to v1 with what was tried, never a bare failure', async () => {
    const plan = vi.fn()
      .mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.click', target: { element_id: 4 } }] })
      .mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.click', target: { element_id: 5 } }] })
      .mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.click', target: { element_id: 6 } }] })
      .mockResolvedValueOnce({ escalate: true });
    const out = await runPlan({ goal: 'x', nav: navWith([{ id: 'a1', status: 'failed', error: 'not_found' }]), plan });
    expect(out).toEqual({ fallback: true, escalated: { attempts: [4, 5, 6].map((n) => ({ action: { kind: 'element.click', target: { element_id: n } }, status: 'failed', error: 'not_found' })), reason: '' } });
  });
  it('passes on a question, a cannot, a confirm, a stop, and gives up after its rounds', async () => {
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ ask: { question: 'Which email?' } }) })).toEqual({ ask: { question: 'Which email?' } });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ cannot: { reason: 'no such app' } }) })).toEqual({ cannot: { reason: 'no such app' } });
    const asks = vi.fn(async (op) => (op === 'plan_given' ? view : op === 'run_actions' ? { results: [{ id: 'a1', status: 'asked' }], ask: 'Send it?' } : {}));
    expect(await runPlan({ goal: 'x', nav: asks, plan: async () => ({ actions: [{ id: 'a1', kind: 'element.press' }] }) })).toEqual({ ask: 'Send it?', confirm: true });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: vi.fn(), stopped: () => true })).toEqual({ stopped: true });
    const plan = vi.fn(async () => ({ actions: [{ id: 'a1', kind: 'key.press' }] }));
    expect(await runPlan({ goal: 'x', nav: navWith(), plan })).toMatchObject({ fallback: true, escalated: { reason: 'too many rounds' } });
    expect(plan).toHaveBeenCalledTimes(PLAN_ROUNDS);
  });
  // The owner's rule: single step first; the planner only when the step can't be placed or fails.
  it('a one-command ask is resolved and run, and never reaches the planner', async () => {
    const nav = navWith();
    const plan = vi.fn();
    const route = vi.fn(async () => ({ route: 'command', by: 'grammar' }));
    const resolve = vi.fn(async () => ({ by: 'grammar', actions: [{ id: 'a1', kind: 'tab.switch', args: { title: 'Docs' } }] }));
    expect(await runPlan({ goal: 'go to the docs tab', nav, plan, route, resolve })).toEqual({ done: true, rounds: 0, single: true });
    expect(plan).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledWith({ say: 'go to the docs tab', given: view.given });
  });
  it('a failed single step goes to the planner once, with what was tried; one the resolver cannot place goes with nothing tried', async () => {
    const nav = navWith([{ id: 'a1', status: 'failed', error: 'element_missing' }]);
    const plan = vi.fn().mockResolvedValueOnce({ actions: [] });
    const route = async () => ({ route: 'command' });
    const resolve = async () => ({ actions: [{ id: 'a1', kind: 'element.press', target: { element_id: 9 } }] });
    // Nothing left, but nothing was done: no "Done"; v1's task takes it.
    expect(await runPlan({ goal: 'press send', nav, plan, route, resolve })).toEqual({ fallback: true });
    expect(plan).toHaveBeenCalledTimes(1);
    expect(plan.mock.calls[0][0].given.attempts).toEqual([{ action: { kind: 'element.press', target: { element_id: 9 } }, status: 'failed', error: 'element_missing' }]);
    const plan2 = vi.fn().mockResolvedValueOnce({ actions: [] });
    await runPlan({ goal: 'press send', nav: navWith(), plan: plan2, route, resolve: async () => ({ actions: [] }) });
    expect(plan2.mock.calls[0][0].given.attempts).toEqual([]);
  });
  it('a multi-step goal, an older server and background work go straight to the planner', async () => {
    const resolve = vi.fn();
    for (const route of [async () => ({ route: 'goal' }), async () => ({ unavailable: true })]) {
      const plan = vi.fn().mockResolvedValueOnce({ actions: [] });
      await runPlan({ goal: 'fill the form from the terminal', nav: navWith(), plan, route, resolve });
      expect(plan).toHaveBeenCalledTimes(1);
    }
    const plan = vi.fn().mockResolvedValueOnce({ actions: [] });
    await runPlan({ goal: 'x', nav: navWith(), plan, route: async () => ({ route: 'command' }), resolve, background: { background: true } });
    expect(plan).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
    // A single step's question is passed on; a stop during it ends everything.
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: vi.fn(), route: async () => ({ route: 'command' }), resolve: async () => ({ ask: { kind: 'ask', args: { question: 'Which tab?' } } }) })).toEqual({ ask: { kind: 'ask', args: { question: 'Which tab?' } } });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: vi.fn(), route: async () => ({ route: 'command' }), resolve: async () => ({ actions: [{ id: 'a1', kind: 'key.press' }] }), stopped: () => true })).toEqual({ stopped: true });
  });
  it('draft.7: one turn request per utterance; an older server without it still gets route then resolve', async () => {
    const nav = vi.fn(async (op, body) => (op === 'plan_given' ? { given: { stage: {} } } : op === 'run_actions' ? { results: body.actions.map((a) => ({ id: a.id, status: 'done' })) } : { ok: true }));
    const plan = vi.fn();
    const turn = vi.fn(async () => ({ route: 'command', slow: false, expected_ms: 0, actions: [{ kind: 'key.press', args: { combo: 'return' } }] }));
    const route = vi.fn();
    expect(await runPlan({ goal: 'press enter', nav, plan, turn, route, resolve: vi.fn() })).toEqual({ done: true, rounds: 0, single: true });
    expect(route).not.toHaveBeenCalled();
    expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ actions: [expect.objectContaining({ id: 't1', kind: 'key.press' })] }));
    const old = vi.fn(async () => ({ unavailable: true }));
    const resolve = vi.fn(async () => ({ actions: [{ id: 'a1', kind: 'key.press' }] }));
    expect(await runPlan({ goal: 'press enter', nav, plan, turn: old, route: async () => ({ route: 'command' }), resolve })).toMatchObject({ done: true, single: true });
    expect(resolve).toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
    // The plan call carries the group's id and epoch (a late replan is adopted only for the same ones).
    plan.mockResolvedValueOnce({ actions: [] });
    await runPlan({ goal: 'plan a trip', nav, plan, group: { id: 'grp-1', epoch: 3 } });
    expect(plan).toHaveBeenLastCalledWith(expect.objectContaining({ given: expect.objectContaining({ group: { id: 'grp-1', epoch: 3 } }) }));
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
