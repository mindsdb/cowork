import { describe, expect, it, vi } from 'vitest';
import { AGENT_TIER_LINE, PLAN_ROUNDS, attemptsSent, namedApp, offTable, personWords, planLine, resultStatus, runPlan, turnPlan } from './planLoop';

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
  it('falls back to the step task when the planner can not serve the first round, and reports later failures', async () => {
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ unavailable: true }) })).toEqual({ fallback: true });
    expect(await runPlan({ goal: 'x', nav: navWith(), plan: async () => ({ escalate: { reason: 'hard' } }) })).toEqual({ fallback: true, escalated: { attempts: [], reason: 'hard' } });
    expect(await runPlan({ goal: 'x', nav: vi.fn(async () => ({ error: 'off' })), plan: vi.fn() })).toEqual({ fallback: true });
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press' }] }).mockResolvedValue({ error: 'no_model' });
    // A later round's failure goes up the step task's ladder too, with what was tried.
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
  it("writes how the goal ended for the feed: done, failed, asked; nothing while the step task still has it", async () => {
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
  it('hands an escalate in any round to the step task with what was tried, never a bare failure', async () => {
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
    // draft.11: the call's language goes with every request.
    expect(resolve).toHaveBeenCalledWith({ say: 'go to the docs tab', given: { ...view.given, language: 'en' } });
  });
  it('a failed single step goes to the planner once, with what was tried; one the resolver cannot place goes with nothing tried', async () => {
    const nav = navWith([{ id: 'a1', status: 'failed', error: 'element_missing' }]);
    const plan = vi.fn().mockResolvedValueOnce({ actions: [] });
    const route = async () => ({ route: 'command' });
    const resolve = async () => ({ actions: [{ id: 'a1', kind: 'element.press', target: { element_id: 9 } }] });
    // Nothing left, but nothing was done: no "Done"; the step task takes it.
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
  // draft.9 (ENG-5836, the owner's 17:03 call: "go to daily stats and summarize" had no summary path).
  it("draft.9: a done read's text goes back to the planner; an answer with `said` and no actions is the goal done, said as given", async () => {
    const nav = navWith([{ id: 'r1', status: 'done', read: 'Ana: the numbers are up' }]);
    const plan = vi.fn()
      .mockResolvedValueOnce({ actions: [{ id: 'r1', kind: 'read.window' }] })
      .mockResolvedValueOnce({ actions: [], said: 'Ana says the numbers are up.' });
    const out = await runPlan({ goal: 'summarize the daily stats channel', nav, plan });
    expect(out).toEqual({ done: true, rounds: 1, ran: 1, said: 'Ana says the numbers are up.' });
    expect(plan.mock.calls[1][0].given.attempts[0]).toMatchObject({ action: { kind: 'read.window' }, status: 'done', text: 'Ana: the numbers are up' });
    expect(planLine(out, 'summarize the daily stats channel')).toContain('"Ana says the numbers are up."');
    // A click's result never carries text; a plan of nothing with no `said` stays as before.
    const clicks = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.click', target: { element_id: 2 } }] }).mockResolvedValueOnce({ actions: [] });
    await runPlan({ goal: 'x', nav: navWith([{ id: 'a1', status: 'done', read: 'ignored' }]), plan: clicks });
    expect(clicks.mock.calls[1][0].given.attempts[0]).not.toHaveProperty('text');
  });

  // draft.10 (ENG-5836, the owner's 17:56 call: the stats table was on screen, the read said it wasn't).
  it('draft.10: a cut read says so, a look sends its picture, and only the newest reads and looks keep theirs', async () => {
    const nav = navWith([{ id: 'r1', status: 'done', read: 'Week Prior Change', cut: true }, { id: 's1', status: 'done', image: 'jpeg64' }]);
    const events = [];
    const plan = vi.fn()
      .mockResolvedValueOnce({ actions: [{ id: 'r1', kind: 'read.window' }, { id: 's1', kind: 'see.screenshot' }] })
      .mockResolvedValueOnce({ actions: [], said: 'Last week was up.' });
    await runPlan({ goal: 'summarize last week', nav, plan, onEvent: (e) => events.push(e) });
    const [read, look] = plan.mock.calls[1][0].given.attempts;
    expect(read).toMatchObject({ text: 'Week Prior Change', cut: true });
    expect(look).toMatchObject({ action: { kind: 'see.screenshot' }, image: 'jpeg64' });
    // The picture and the text never reach the feed.
    expect(JSON.stringify(events)).not.toContain('jpeg64');
    const many = Array.from({ length: 6 }, (_, i) => ({ action: { kind: 'read.window' }, status: 'done', text: `t${i}`, ...(i % 2 ? { image: `i${i}` } : {}) }));
    const sent = attemptsSent([...many, ...many.map((a) => ({ ...a }))]);
    expect(sent.filter((a) => a.text).map((a) => a.text)).toEqual(['t3', 't4', 't5']);
    expect(sent.filter((a) => a.image).length).toBe(3);
  });

  it('draft.10: a follow-up to an unanswered question is planned with it, never a single step', async () => {
    const nav = navWith([{ id: 'p1', status: 'done' }]);
    const turn = vi.fn(async () => ({ route: 'command', actions: [{ kind: 'pointer.scroll', args: { direction: 'up' } }] }));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'p1', kind: 'pointer.scroll', args: { direction: 'up' } }] }).mockResolvedValueOnce({ actions: [], said: 'Week over week it rose.' });
    const pending = { goal: 'summarize what happened last week', said: "I can't see the stats." };
    const out = await runPlan({ goal: "scroll up a bit, it'll say exactly that", nav, plan, turn, pending });
    expect(turn).not.toHaveBeenCalled();
    expect(plan.mock.calls[0][0].given.pending).toEqual(pending);
    expect(out.said).toBe('Week over week it rose.');
  });

  it("draft.9: an escalate's target goes with the hand-over, for the ladder's question", async () => {
    const plan = vi.fn().mockResolvedValueOnce({ escalate: { reason: 'no switcher', target: 'the daily stats channel' } });
    const out = await runPlan({ goal: 'x', nav: navWith(), plan });
    expect(out.escalated.target).toBe('the daily stats channel');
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

// ENG-5836, the owner's 19:42 call: "Done: … 1 step ran" twice for a channel it never reached; blind S-03 and S-06.
describe('no done without proof', () => {
  const slack = (window) => ({ given: { stage: { app: 'Slack', window, elements: [{ n: 52, role: 'row', label: 'acme_daily_stats' }, { n: 53, role: 'row', label: 'general' }] } } });
  const navAt = (windows, results = [{ id: 'a1', status: 'done' }], read = '') => {
    let looks = 0;
    return vi.fn(async (op, args) => {
      if (op === 'plan_given') { looks += 1; return slack(windows[Math.min(looks - 1, windows.length - 1)]); }
      if (op === 'run_actions') return args.actions[0].kind === 'read.window' ? { results: [{ id: args.actions[0].id, status: read ? 'done' : 'failed', read }] } : { results };
      return { ok: true };
    });
  };
  const press = { actions: [{ id: 'a1', kind: 'element.press', target: { element_id: 52 } }] };

  it('a place in a chat app is done only once the window is that place; else once more the other way, then what it shows', async () => {
    const plan = vi.fn().mockResolvedValueOnce(press).mockResolvedValueOnce({ actions: [] }).mockResolvedValueOnce({ actions: [] });
    const nav = navAt(['general - Acme - Slack']);
    const out = await runPlan({ goal: 'Open the Slack channel named Acme Daily Stats. Acme Daily Stats', nav, plan });
    expect(out).toMatchObject({ notArrived: true, place: 'acme_daily_stats', window: 'general - Acme - Slack' });
    // The press went back as changed nothing: the planner tries another way (the switcher), never the same press.
    expect(plan.mock.calls[2][0].given.attempts[0]).toMatchObject({ status: 'done', changed: 'nothing' });
    const line = planLine(out, 'Open the daily stats channel');
    expect(line).toMatch(/didn't get to acme_daily_stats/);
    expect(line).not.toMatch(/^Done/);
  });

  it('arrived (the title names the place): done', async () => {
    const plan = vi.fn().mockResolvedValueOnce(press).mockResolvedValueOnce({ actions: [] });
    const out = await runPlan({ goal: 'go to the channel that says daily stats', nav: navAt(['general - Slack', 'acme_daily_stats (Channel) - Acme - Slack']), plan });
    expect(out).toMatchObject({ done: true, ran: 1 });
  });

  it('a question with nothing read reads the window once and answers from it (S-06); with nothing read, never "Done"', async () => {
    const goal = 'how many sign-ups did we get today?';
    const plan = () => vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.click', target: { element_id: 4 } }] }).mockResolvedValueOnce({ actions: [] });
    const out = await runPlan({ goal, nav: navWith(), plan: plan() });
    expect(out).toMatchObject({ unread: true });
    expect(planLine(out, goal)).not.toMatch(/^Done/);
    const nav = vi.fn(async (op, args) => (op === 'plan_given' ? view : op === 'run_actions' ? { results: args.actions[0].kind === 'read.window' ? [{ id: 'read1', status: 'done', read: 'Sign-ups today: 1,204' }] : [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const read = await runPlan({ goal, nav, plan: plan() });
    expect(read).toMatchObject({ done: true, read: 'Sign-ups today: 1,204' });
    expect(planLine(read, goal)).toMatch(/1,204/);
    // A command, not a question: as before.
    expect(await runPlan({ goal: 'Open a new browser tab', nav: navWith(), plan: plan() })).toEqual({ done: true, rounds: 1, ran: 1 });
  });

  it('the same read twice, the same words, for a question: answered from it (S-03); a goal that waits still hands over', async () => {
    const read = { actions: [{ id: 'a1', kind: 'read.window', args: {} }] };
    const nav = navWith([{ id: 'a1', status: 'done', read: 'Sign-ups today: 1,204' }]);
    const out = await runPlan({ goal: 'how many sign-ups did we get today?', nav, plan: vi.fn().mockResolvedValue(read) });
    expect(out).toMatchObject({ done: true, read: 'Sign-ups today: 1,204' });
    expect(out.fallback).toBeUndefined();
    expect(await runPlan({ goal: 'tell me when the page finishes loading', nav, plan: vi.fn().mockResolvedValue(read) })).toMatchObject({ fallback: true });
  });
});

describe('a read is its own proof', () => {
  it('a question about a channel that read its answer is done with it, title or not (blind S-01)', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done', read: 'Sign-ups today: 1,204' }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'read.window', args: {} }] }).mockResolvedValueOnce({ actions: [] });
    const out = await runPlan({ goal: "what's the latest message in the daily stats channel?", nav, plan });
    expect(out).toMatchObject({ done: true, read: 'Sign-ups today: 1,204' });
  });
});

describe('a step this computer can\'t run is unsupported: never run again, never a ladder', () => {
  const shortcut = { actions: [{ id: 'a1', kind: 'key.shortcut', args: { name: 'quick_switcher' } }] };
  const setup = (result) => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : op === 'run_actions' ? { results: [{ id: 'a1', ...result }] } : { ok: true }));
    return nav;
  };
  const runs = (nav) => nav.mock.calls.filter((c) => c[0] === 'run_actions' && c[1].actions.some((a) => a.kind === 'key.shortcut')).length;

  it.each([
    ['main\'s or the helper\'s "can\'t do … yet", reported as failed', { status: 'failed', error: "I can't do key.shortcut yet." }],
    ['an explicit unsupported', { status: 'unsupported', error: "I can't do key.shortcut quick_switcher here." }],
  ])('%s: marked unsupported to the planner, run once, said plainly', async (_, result) => {
    const nav = setup(result);
    const plan = vi.fn().mockResolvedValue(shortcut);
    const out = await runPlan({ goal: 'open the daily stats channel in Slack', app: 'Slack', nav, plan });
    expect(runs(nav)).toBe(1);
    expect(plan.mock.calls[1][0].given.attempts[0]).toMatchObject({ action: { kind: 'key.shortcut' }, status: 'unsupported' });
    expect(out).not.toHaveProperty('escalated');
    expect(out).not.toHaveProperty('fallback');
    expect(out.unsupported).toMatchObject({ kind: 'key.shortcut', name: 'quick_switcher' });
    expect(planLine(out, 'open the daily stats channel in Slack')).toMatch(/can't do that step \(quick switcher\).*never say it's done/);
  });

  it('another way after it runs, and the goal is done', async () => {
    const nav = vi.fn(async (op, args) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : op === 'run_actions' ? { results: [{ id: 'a1', ...(args.actions[0].kind === 'key.shortcut' ? { status: 'unsupported' } : { status: 'done' }) }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce(shortcut).mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'key.press', args: { combo: 'cmd+k' } }] }).mockResolvedValueOnce({ actions: [] });
    expect(await runPlan({ goal: 'open the quick switcher', app: 'Slack', nav, plan })).toMatchObject({ done: true });
  });

  it('only what can\'t run is unsupported: a real failure stays failed', () => {
    expect(resultStatus({ status: 'failed', error: 'the step did not go through' })).toBe('failed');
    expect(resultStatus({ status: 'failed', error: 'bad_command' })).toBe('unsupported');
    expect(resultStatus({ status: 'done' })).toBe('done');
  });
});

describe('"Done" from the planner is no proof and no answer', () => {
  it('a press that did not get there, then a bare "Done": tried another way, never done', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', window: 'general (Channel) - Orbitly - Slack', elements: [{ n: 7, role: 'row', label: 'orbitly_daily_stats' }] } } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [{ id: 'a1', kind: 'element.press', target: { element_id: 7 } }] }).mockResolvedValue({ actions: [], said: 'Done' });
    const out = await runPlan({ goal: 'go to orbitly_daily_stats in Slack', app: 'Slack', nav, plan });
    expect(out.done).toBeFalsy();
    expect(out).toMatchObject({ notArrived: true });
  });

  it('a question answered "Done" with nothing read: the window is read, and that is the answer', async () => {
    const nav = vi.fn(async (op, args) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', elements: [] } } } : op === 'run_actions' ? { results: [{ id: args.actions[0].id, status: 'done', read: 'Sign-ups today: 1,204' }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValue({ actions: [], said: 'Done' });
    const out = await runPlan({ goal: "what's the latest in the daily stats channel?", app: 'Slack', nav, plan });
    expect(out).toMatchObject({ done: true, read: 'Sign-ups today: 1,204' });
  });

  it('a planner reason in its own words is never said', () => {
    expect(planLine({ cannot: { reason: 'stage_mismatch: no element matches "daily"' } }, 'x')).toBe("That can't be done: I couldn't find a way to do that from what's on the screen. Say so in a few words.");
    expect(planLine({ cannot: { reason: 'Slack is not installed.' } }, 'x')).toBe("That can't be done: Slack is not installed. Say so in a few words.");
  });
});

describe('tiers (draft.12): act runs here, think answers from the screen, agent goes to Anton', () => {
  const navTier = (read = 'Weekly signups: 412, down 8%.') => vi.fn(async (op, body) => {
    if (op === 'plan_given') return { given: { stage: { app: 'Google Chrome', window: 'acme_daily_stats' } } };
    if (op === 'run_actions') return { results: body.actions.map((a) => (a.kind === 'read.window' ? { id: a.id, status: 'done', read } : { id: a.id, status: 'done' })) };
    return { ok: true };
  });
  it('reads the tier off the turn reply; an older server or a stop has none', () => {
    expect(turnPlan({ route: 'question', tier: 'think' }).tier).toBe('think');
    expect(turnPlan({ route: 'stop' }).tier).toBeNull();
    expect(turnPlan({ route: 'goal', tier: 'other' }).tier).toBeNull();
  });
  it('agent: never the screen or the planner; GPT-Live is told to hand it to ask_anton', async () => {
    const nav = navTier();
    const plan = vi.fn();
    const log = vi.fn();
    const out = await runPlan({ goal: 'make a widget of the weekly numbers', nav, plan, turn: async () => ({ route: 'goal', tier: 'agent' }), think: vi.fn(), log });
    expect(out).toEqual({ agent: true });
    expect(planLine(out, 'x')).toBe(AGENT_TIER_LINE);
    expect(plan).not.toHaveBeenCalled();
    expect(nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
    expect(log).toHaveBeenCalledWith({ intent: 'v2_tier', tier: 'agent', route: 'goal' });
    expect(nav).toHaveBeenCalledWith('store_write', expect.objectContaining({ kind: 'goal', by: 'planner', tier: 'agent' }));
  });
  it('think: one read when the server asks for it, then its answer; never a second read, never the planner', async () => {
    const nav = navTier();
    const plan = vi.fn();
    const think = vi.fn().mockResolvedValueOnce({ actions: [{ kind: 'read.window' }] }).mockResolvedValueOnce({ by: 'model', said: 'Signups are down 8% this week.', ms: 900 });
    const out = await runPlan({ goal: 'what does this say about signups?', nav, plan, turn: async () => ({ route: 'question', tier: 'think' }), think });
    expect(out).toMatchObject({ done: true, said: 'Signups are down 8% this week.', by: 'think' });
    expect(think).toHaveBeenCalledTimes(2);
    expect(think.mock.calls[0][0].given.attempts).toBeUndefined();
    expect(think.mock.calls[1][0].given.attempts).toEqual([{ action: { kind: 'read.window', target: null }, status: 'done', text: 'Weekly signups: 412, down 8%.' }]);
    expect(nav.mock.calls.filter(([op]) => op === 'run_actions')).toHaveLength(1);
    expect(plan).not.toHaveBeenCalled();
  });
  it('think escalated ("I couldn\'t answer that from the screen"): the plan loop takes it, as act', async () => {
    const nav = navTier();
    const plan = vi.fn().mockResolvedValueOnce({ said: 'It shows 412 signups.', actions: [] });
    const think = vi.fn().mockResolvedValueOnce({ actions: [{ kind: 'read.window' }] }).mockResolvedValueOnce({ escalate: { reason: "I couldn't answer that from the screen" } });
    expect(await runPlan({ goal: 'how many signups?', nav, plan, turn: async () => ({ route: 'question', tier: 'think' }), think })).toMatchObject({ done: true, said: 'It shows 412 signups.' });
    expect(plan).toHaveBeenCalledTimes(1);
  });
  it('act, and an older server with no tier, plan as before', async () => {
    const nav = navTier();
    const think = vi.fn();
    const turn = async () => ({ route: 'command', tier: 'act', actions: [{ kind: 'key.press', args: { combo: 'return' } }] });
    expect(await runPlan({ goal: 'press enter', nav, plan: vi.fn(), turn, think })).toEqual({ done: true, rounds: 0, single: true });
    expect(await runPlan({ goal: 'press enter', nav, plan: vi.fn(), turn: async () => ({ route: 'command', actions: [{ kind: 'key.press' }] }), think })).toEqual({ done: true, rounds: 0, single: true });
    expect(think).not.toHaveBeenCalled();
  });
});

// ENG-5836, the owner's 03:34 call (made-up names).
describe('what a line says to the person', () => {
  it('drops what it tells GPT-Live: a question is its own words', () => {
    const q = "I couldn't get to Acme Hub daily stats in Slack. Do you mean acmehub daily stats or acmehub payments?";
    expect(personWords(planLine({ ask: q }, 'x'))).toBe(q);
    expect(personWords(planLine({ done: true, said: 'Signups rose 12%.' }, 'x'))).toBe('Signups rose 12%.');
    expect(personWords("That didn't work: I couldn't find it. Say that, in a few words; ask nothing.")).toBe("That didn't work: I couldn't find it.");
    expect(personWords('Done: open Notes. 1 step ran. Say so in a few words; claim nothing beyond this.')).toBe('Done: open Notes. 1 step ran.');
    expect(personWords('Signups rose 12% this week.')).toBe('Signups rose 12% this week.');
  });
});

describe("another app's table for a goal that names an app (03:34: one element.toggle on Cowork's own window)", () => {
  const GOAL = "Can you go to Slack? There's a channel called acme hub daily stats. Can you tell me the highlights of the last message";
  const own = { given: { stage: { app: 'Cowork', window: 'Cowork', table_id: 't9', elements: [{ n: 4, role: 'checkbox', label: 'Show details' }] }, windows: [{ id: 1, app: 'Slack', title: 'general - Acme - Slack' }] } };
  const toggle = [{ id: 't1', kind: 'element.toggle', target: { element_id: 4, table_id: 't9' } }];
  it('names the app the goal names, among the running ones', () => {
    expect(namedApp(GOAL, '', own.given)).toBe('Slack');
    expect(namedApp('press enter', '', own.given)).toBe('');
    expect(namedApp('anything', 'Notes', own.given)).toBe('Notes');
  });
  it('an element of that table is refused; an app step, or the same app\'s table, runs', () => {
    expect(offTable({ goal: GOAL, app: '', given: own.given, actions: toggle })).toEqual({ kind: 'element.toggle', tableApp: 'Cowork', named: 'Slack' });
    expect(offTable({ goal: GOAL, app: '', given: own.given, actions: [{ id: 'a', kind: 'app.open', args: { name: 'Slack' } }] })).toBeNull();
    expect(offTable({ goal: GOAL, app: '', given: { ...own.given, stage: { ...own.given.stage, app: 'Slack' } }, actions: toggle })).toBeNull();
    expect(offTable({ goal: 'tick the box', app: '', given: own.given, actions: toggle })).toBeNull();
    expect(offTable({ goal: 'open the menu in chrome', app: 'Chrome', given: { stage: { app: 'Google Chrome', table_id: 't1' } }, actions: toggle })).toBeNull();
  });
  it('the single step never runs it, and the plan loop is told why and plans again; never "done"', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? own : op === 'run_actions' ? { results: [{ id: 't1', status: 'done' }] } : { ok: true }));
    const log = vi.fn();
    const plan = vi.fn()
      .mockResolvedValueOnce({ actions: toggle })
      .mockResolvedValueOnce({ escalate: { reason: "I couldn't confirm I got to the slack channel" } });
    const out = await runPlan({ goal: GOAL, nav, plan, turn: async () => ({ route: 'command', tier: 'act', actions: toggle }), log });
    expect(nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ intent: 'v2_refused', why: 'other_app_table', kind: 'element.toggle' }));
    expect(plan.mock.calls[1][0].given.attempts).toEqual([expect.objectContaining({ status: 'failed', error: expect.stringMatching(/Cowork's window, not Slack/) })]);
    expect(out.done).toBeFalsy();
  });
});

describe('a goal that asks to be told something is never done by a command (03:34: "Done: … tell me the highlights")', () => {
  it('a single step that ran and read nothing goes on to the plan loop, which reads and answers', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? view : op === 'run_actions' ? { results: [{ id: 't1', status: 'done' }] } : { ok: true }));
    const plan = vi.fn().mockResolvedValueOnce({ actions: [], said: 'Signups rose 12%; payments fell 3%.' });
    const out = await runPlan({ goal: 'Open the stats tab and tell me the highlights', nav, plan, turn: async () => ({ route: 'command', tier: 'act', actions: [{ kind: 'key.press', args: { combo: 'cmd+2' } }] }) });
    expect(plan).toHaveBeenCalledTimes(1);
    expect(plan.mock.calls[0][0].given.attempts).toEqual([expect.objectContaining({ action: expect.objectContaining({ kind: 'key.press' }), status: 'done' })]);
    expect(out).toMatchObject({ done: true, said: 'Signups rose 12%; payments fell 3%.' });
  });
  it('a command goal still ends at its single step', async () => {
    const nav = vi.fn(async (op) => (op === 'plan_given' ? view : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    expect(await runPlan({ goal: 'press enter', nav, plan: vi.fn(), turn: async () => ({ route: 'command', tier: 'act', actions: [{ kind: 'key.press' }] }) })).toEqual({ done: true, rounds: 0, single: true });
  });
});
