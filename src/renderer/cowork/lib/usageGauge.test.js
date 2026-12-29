import { describe, expect, it } from 'vitest';
import { deriveUsageGauge, gaugeModelId, GAUGE_LOW_FRACTION } from './usageGauge';

const NOW = new Date('2026-12-01T12:00:00Z');
const IN_1H = '2026-12-01T13:00:00Z';
const FRI = '2026-12-04T09:00:00Z';

const free = (fractionLeft, extra = {}) => ({ limit: 100, remaining: fractionLeft * 100, resetsAt: IN_1H, ...extra });
const plan = (tier, fiveUsed, weekUsed) => ({
  tier,
  status: 'active',
  windows: [
    { window: '5h', percentUsed: fiveUsed, resetsAt: IN_1H },
    { window: '7d', percentUsed: weekUsed, resetsAt: FRI },
  ],
});
const balance = (usd, extra = {}) => ({ usd, alert: '', canConsume: usd > 0, ...extra });
const read = (fields) => ({ reachable: true, ...fields });
const gauge = (usage, opts = {}) => deriveUsageGauge(usage, { now: NOW, ...opts });

describe('deriveUsageGauge: when there is no gauge', () => {
  it('shows a loading gauge before the first read answers', () => {
    expect(gauge(null)).toEqual({ state: 'loading' });
  });

  it('shows nothing when usage is unreachable (signed out, self-hosted, no MindsHub)', () => {
    expect(gauge({ reachable: false })).toBeNull();
  });

  it('shows nothing on an own model key: no MindsHub usage is spent', () => {
    expect(gauge(read({ freeTokens: free(0.5) }), { providerType: 'openai' })).toBeNull();
  });
});

describe('deriveUsageGauge: an own model key at boot', () => {
  it('shows no loading ring for an own model key, before the first read', () => {
    expect(gauge(null, { providerType: 'openai' })).toBeNull();
  });
});

describe('deriveUsageGauge: the one-figure path decides on the number it shows', () => {
  it('20.4% left reads 20% and is amber when nothing would take over', () => {
    const g = gauge(read({ freeTokens: { limit: 100, remaining: 20.4, resetsAt: IN_1H }, balance: balance(0) }));
    expect(g.tightest.fractionLeft).toBe(0.2);
    expect(g.tone).toBe('warn');
    expect(g.showTime).toBe(true);
  });

  it('10.4% left reads 10% and is red', () => {
    const g = gauge(read({ freeTokens: { limit: 100, remaining: 10.4, resetsAt: IN_1H }, balance: balance(0) }));
    expect(g.tone).toBe('danger');
  });
});

describe('deriveUsageGauge: a member who may not read the wallet', () => {
  it("trusts auth's yes: a low limit is not red when the balance would carry on", () => {
    const g = gauge(read({ plan: plan('plus', 95, 10), balance: null, walletCanConsume: true }));
    expect(g.tone).toBe('ok');
    expect(g.willStop).toBe(false);
  });

  it("and auth's no still turns it red", () => {
    const g = gauge(read({ plan: plan('plus', 95, 10), balance: null, walletCanConsume: false }));
    expect(g.tone).toBe('danger');
  });
});

describe('deriveUsageGauge: which limit the ring shows', () => {
  it('shows the tighter of the plan limits, naming it', () => {
    const g = gauge(read({ plan: plan('plus', 25, 85), balance: balance(0) }));
    expect(g.mode).toBe('limits');
    expect(g.tightest).toMatchObject({ window: '7d', fractionLeft: 0.15, resetsAt: FRI });
    expect(g.limits.map((l) => l.window)).toEqual(['5h', '7d']);
    expect(g.source).toBe('plan');
  });

  it('reads Free\'s two windows when auth sends them', () => {
    const g = gauge(read({ plan: plan('free', 60, 10), freeTokens: free(0.4), balance: balance(0) }));
    expect(g.source).toBe('free');
    expect(g.limits.map((l) => l.window)).toEqual(['5h', '7d']);
    expect(g.tightest).toMatchObject({ window: '5h', fractionLeft: 0.4 });
  });

  it('falls back to Free\'s one figure from an auth that sends no Free windows', () => {
    const g = gauge(read({ plan: { tier: 'free', status: 'active', windows: [] }, freeTokens: free(0.3) }));
    expect(g.limits).toEqual([{ window: 'allowance', fractionLeft: 0.3, resetsAt: IN_1H }]);
    expect(g.tightest.window).toBe('allowance');
  });

  it('falls back to the one figure when the read carries no plan at all (gate off, older server)', () => {
    const g = gauge(read({ freeTokens: free(0.9) }));
    expect(g.source).toBe('free');
    expect(g.tightest.fractionLeft).toBe(0.9);
  });

  it('keeps the 5-hour limit on a tie, so the label holds still after a small task', () => {
    expect(gauge(read({ plan: plan('free', 0, 0) })).tightest.window).toBe('5h');
    expect(gauge(read({ plan: plan('pro', 50, 50) })).tightest.window).toBe('5h');
  });

  it('breaks a tie between two used-up limits towards the one that frees up later', () => {
    const g = gauge(read({ plan: plan('pro', 100, 100) }));
    expect(g.tightest.window).toBe('7d');
  });
});

describe('deriveUsageGauge: colour and time follow "would the next task stop"', () => {
  it('is calm with plenty left, and names no time', () => {
    const g = gauge(read({ plan: plan('plus', 10, 30), balance: balance(0) }));
    expect(g.tone).toBe('ok');
    expect(g.showTime).toBe(false);
  });

  it('turns amber at 20% left and shows when more is available', () => {
    const g = gauge(read({ plan: plan('plus', 100 - GAUGE_LOW_FRACTION * 100, 30), balance: balance(0) }));
    expect(g.tone).toBe('warn');
    expect(g.showTime).toBe(true);
  });

  it('turns red at 10% left', () => {
    expect(gauge(read({ plan: plan('plus', 90, 30), balance: balance(0) })).tone).toBe('danger');
  });

  it('turns red when a limit is used up and nothing else can pay', () => {
    const g = gauge(read({ plan: plan('plus', 100, 30), balance: balance(0) }));
    expect(g.tone).toBe('danger');
    expect(g.willStop).toBe(true);
    expect(g.balancePays).toBe(false);
    // Still the plan's limit that stopped it, not a balance that isn't paying.
    expect(g.source).toBe('plan');
  });

  it('stays calm while low when the balance would carry on past the limit', () => {
    const g = gauge(read({ plan: plan('plus', 85, 30), balance: balance(20) }));
    expect(g.tone).toBe('ok');
    expect(g.showTime).toBe(true);
  });

  it('drops a time that has already passed', () => {
    const g = gauge(read({ plan: { tier: 'plus', status: 'active', windows: [{ window: '5h', percentUsed: 95, resetsAt: '2026-12-01T11:00:00Z' }, { window: '7d', percentUsed: 0, resetsAt: null }] }, balance: balance(0) }));
    expect(g.showTime).toBe(false);
  });
});

describe('deriveUsageGauge: the balance paying', () => {
  it('never paints a plan limit as the warning when the picked model does not draw on it', () => {
    const g = gauge(read({ plan: plan('plus', 95, 10), balance: balance(18.6) }), { model: 'opus', coveredByTier: 'pro' });
    expect(g.balancePays).toBe(true);
    expect(g.limitTone).toBe('quiet');
  });

  it('flags the balance when the picked model is outside the plan', () => {
    const g = gauge(read({ plan: plan('plus', 10, 10), balance: balance(18.6) }), { model: 'opus', coveredByTier: 'pro' });
    expect(g).toMatchObject({ balancePays: true, reason: 'outside_plan', source: 'balance', tone: 'ok' });
    expect(g.balance.usd).toBe(18.6);
  });

  it('flags the balance when a limit is used up and the balance carries on, without red', () => {
    const g = gauge(read({ plan: plan('plus', 100, 40), balance: balance(18.6) }));
    expect(g).toMatchObject({ balancePays: true, reason: 'limit_spent', willStop: false });
    expect(g.limitTone).toBe('quiet');
  });

  it('a Free account with a balance pays from it once the free allowance is used up', () => {
    const g = gauge(read({ plan: plan('free', 100, 40), freeTokens: free(0), balance: balance(10) }));
    expect(g).toMatchObject({ balancePays: true, reason: 'limit_spent', source: 'balance' });
  });

  it('a paid model on Free bills the balance from the first call', () => {
    const g = gauge(read({ plan: plan('free', 0, 0), freeTokens: free(1), balance: balance(10) }), { model: 'sonnet', coveredByTier: 'pro' });
    expect(g).toMatchObject({ balancePays: true, reason: 'outside_plan' });
  });

  it('a Free-covered pick on Free runs on the free allowance, not the balance', () => {
    const g = gauge(read({ plan: plan('free', 20, 0), freeTokens: free(0.8), balance: balance(10) }), { model: 'glm-5-3-flash', coveredByTier: 'free' });
    expect(g.balancePays).toBe(false);
  });

  it("the router is read as the model it runs: the balance pays for one outside the allowance", () => {
    const usage = read({ plan: plan('free', 10, 10), freeTokens: free(0.9), balance: balance(19) });
    const g = gauge(usage, { model: 'gpt-6-astra', coveredByTier: 'pro', viaRouter: true });
    expect(g).toMatchObject({ reason: 'outside_plan', balancePays: true, source: 'balance', paidModels: ['gpt-6-astra'] });
    expect(gauge(usage, { model: 'mindshub_air', coveredByTier: 'free', viaRouter: true })).toMatchObject({ reason: null, balancePays: false, source: 'free' });
  });

  it('the router falls back to the allowance once the balance cannot pay, where an explicit pick stops', () => {
    const usage = read({ plan: plan('free', 10, 10), freeTokens: free(0.9), balance: balance(0) });
    const pick = { model: 'gpt-6-astra', coveredByTier: 'pro' };
    expect(gauge(usage, { ...pick, viaRouter: true })).toMatchObject({ reason: null, willStop: false, source: 'free' });
    expect(gauge(usage, pick)).toMatchObject({ reason: 'outside_plan', willStop: true });
    const off = read({ plan: { ...plan('plus', 10, 10), useBalanceBeyondPlan: false }, balance: balance(10) });
    expect(gauge(off, { ...pick, viaRouter: true })).toMatchObject({ reason: null, willStop: false, source: 'plan' });
  });

  it("a comparison's own picks never fall back, whatever the composer is on", () => {
    const usage = read({ plan: plan('free', 10, 10), freeTokens: free(0.9), balance: balance(0) });
    const air = { id: 'mindshub_air', coveredByTier: 'free' };
    const opus = { id: 'opus', coveredByTier: 'pro' };
    const astra = { id: 'gpt-6-astra', coveredByTier: 'pro' };
    expect(gauge(usage, { models: [air, opus], viaRouter: true })).toMatchObject({ mixedBlocked: true, paidModels: ['opus'] });
    expect(gauge(usage, { models: [astra, opus], viaRouter: true })).toMatchObject({ reason: 'outside_plan', willStop: true });
  });

  it('the router on a paid model still names it when the balance cannot be checked', () => {
    const usage = read({ plan: plan('free', 10, 10), freeTokens: free(0.9), balance: null, walletCanConsume: null });
    expect(gauge(usage, { model: 'gpt-6-astra', coveredByTier: 'pro', viaRouter: true }))
      .toMatchObject({ reason: 'outside_plan', balanceUnknown: true, cantPayKnown: false, paidModels: ['gpt-6-astra'] });
  });

  it('the router with no model known, and no pick, run on the allowance first', () => {
    expect(gauge(read({ plan: plan('plus', 10, 10), balance: balance(10) }), { model: null, viaRouter: true }).balancePays).toBe(false);
    expect(gauge(read({ plan: plan('plus', 10, 10), balance: balance(10) }), { model: 'model-router' }).balancePays).toBe(false);
    expect(gauge(read({ plan: plan('plus', 10, 10), balance: balance(10) })).balancePays).toBe(false);
  });

  it('an account with no free allowance always pays from the balance, with no limits to show', () => {
    const g = gauge(read({ plan: { tier: 'free', status: 'active', windows: [] }, freeTokens: { limit: 0, remaining: 0 }, balance: balance(22) }));
    expect(g).toMatchObject({ mode: 'balance', balancePays: true, reason: 'no_allowance', limits: [], tightest: null });
  });

  it('turns the balance amber under $5 and red when empty', () => {
    const low = gauge(read({ plan: plan('plus', 10, 10), balance: balance(3.2) }), { model: 'opus', coveredByTier: 'pro' });
    expect(low.tone).toBe('warn');
    const empty = gauge(read({ freeTokens: { limit: 0, remaining: 0 }, balance: balance(0, { alert: 'depleted', canConsume: false }) }));
    expect(empty).toMatchObject({ tone: 'danger', willStop: true });
  });

  it('a working auto top up keeps a low balance calm', () => {
    const g = gauge(read({ plan: plan('plus', 10, 10), balance: balance(2), autoTopUp: { enabled: true, status: 'ok' } }), { model: 'opus', coveredByTier: 'pro' });
    expect(g.tone).toBe('ok');
  });

  it('a model outside the plan with no money to pay for it would stop', () => {
    const g = gauge(read({ plan: plan('plus', 10, 10), balance: balance(0, { alert: 'depleted', canConsume: false }) }), { model: 'opus', coveredByTier: 'pro' });
    expect(g).toMatchObject({ balancePays: false, willStop: true, reason: 'outside_plan', tone: 'danger' });
  });
});

describe('deriveUsageGauge: a limit with room waits on a used-up one', () => {
  const waiting = (g) => Object.fromEntries(g.limits.map((l) => [l.window, l.waitingOn ?? null]));

  it('pauses the 5-hour limit while the weekly one is used up', () => {
    const g = gauge(read({ plan: plan('plus', 4, 100), balance: balance(247.94) }));
    expect(waiting(g)).toEqual({ '5h': '7d', '7d': null });
    // The panel finds the used-up row by identity, for its tone and time.
    expect(g.limits).toContain(g.tightest);
  });

  it('pauses the weekly limit while the 5-hour one is used up, whether or not anything can pay', () => {
    expect(waiting(gauge(read({ plan: plan('plus', 100, 40), balance: balance(18.6) })))).toEqual({ '5h': null, '7d': '5h' });
    expect(waiting(gauge(read({ plan: plan('plus', 100, 40), balance: balance(0) })))).toEqual({ '5h': null, '7d': '5h' });
  });

  it('pauses nothing while every limit has room, or when every limit is used up', () => {
    expect(waiting(gauge(read({ plan: plan('plus', 90, 95), balance: balance(0) })))).toEqual({ '5h': null, '7d': null });
    expect(waiting(gauge(read({ plan: plan('plus', 100, 100), balance: balance(0) })))).toEqual({ '5h': null, '7d': null });
  });
});

describe('gaugeModelId: the model the screen on show will send with', () => {
  const base = { codeDefaultModel: 'gpt-terra', route: 'home', taskModel: { id: 'opus' }, composerModel: { id: 'mindshub_air' } };

  it('reads the open Code task while it is on screen', () => {
    expect(gaugeModelId({ ...base, code: true, codeTaskOnScreen: true, codeTaskModel: 'fable' })).toBe('fable');
  });

  it('reads the default on the Code new-task screen, not the last task', () => {
    expect(gaugeModelId({ ...base, code: true, codeTaskOnScreen: false, codeTaskModel: 'fable' })).toBe('gpt-terra');
  });

  it('reads the open chat task on a task, and the composer pick on Home and Projects', () => {
    expect(gaugeModelId({ ...base, code: false, route: 'task' })).toBe('opus');
    expect(gaugeModelId({ ...base, code: false, route: 'home' })).toBe('mindshub_air');
    expect(gaugeModelId({ ...base, code: false, route: 'projects' })).toBe('mindshub_air');
  });
});

describe('deriveUsageGauge: balance use off (ENG-4707)', () => {
  const off = (p) => ({ ...p, useBalanceBeyondPlan: false });

  it('stops, not pays, past a used-up limit even with money in the balance', () => {
    const g = gauge(read({ plan: off(plan('plus', 100, 40)), balance: balance(9.8) }));
    expect(g).toMatchObject({ reason: 'limit_spent', balancePays: false, willStop: true, balanceUseOff: true, source: 'plan', tone: 'danger' });
  });

  it('stops on a model outside the plan', () => {
    const g = gauge(read({ plan: off(plan('plus', 10, 10)), balance: balance(9.8) }), { model: 'opus', coveredByTier: 'pro' });
    expect(g).toMatchObject({ reason: 'outside_plan', balancePays: false, willStop: true });
  });

  it('lets the balance pay as before once the setting is on', () => {
    const g = gauge(read({ plan: { ...plan('plus', 100, 40), useBalanceBeyondPlan: true }, balance: balance(9.8) }));
    expect(g).toMatchObject({ balancePays: true, willStop: false, balanceUseOff: false });
  });
});

describe('deriveUsageGauge: the models a run sends with', () => {
  const freeWindows = (extra = {}) => read({ freeTokens: free(0.5), plan: plan('free', 40, 60), balance: balance(20), ...extra });

  it('names the model the balance pays for when it is outside the plan', () => {
    const g = gauge(freeWindows(), { model: 'opus', coveredByTier: 'plus' });
    expect(g.reason).toBe('outside_plan');
    expect(g.paidModels).toEqual(['opus']);
    expect(g.mixed).toBe(false);
  });

  it('pays for none when the allowance covers the pick', () => {
    const g = gauge(freeWindows(), { model: 'air', coveredByTier: 'free' });
    expect(g.reason).toBeNull();
    expect(g.paidModels).toEqual([]);
  });

  it('reads a comparison of one covered and one outside model as mixed: the limits apply and the balance pays for the other', () => {
    const g = gauge(freeWindows(), { models: [{ id: 'air', coveredByTier: 'free' }, { id: 'opus', coveredByTier: 'plus' }] });
    expect(g.reason).toBeNull();
    expect(g.mixed).toBe(true);
    expect(g.source).toBe('mixed');
    expect(g.paidModels).toEqual(['opus']);
    expect(g.coveredModels).toEqual(['air']);
    expect(g.mixedBlocked).toBe(false);
    expect(g.badgeTone).toBe('ok');
  });

  it('marks the outside side blocked, in red, when the balance is empty in a mixed comparison', () => {
    const g = gauge(freeWindows({ balance: balance(0, { alert: 'depleted' }) }), { models: [{ id: 'air', coveredByTier: 'free' }, { id: 'opus', coveredByTier: 'plus' }] });
    expect(g.mixedBlocked).toBe(true);
    expect(g.willStop).toBe(false);
    expect(g.badgeTone).toBe('danger');
  });

  it('reads a comparison of two models outside the plan as outside the plan, naming both', () => {
    const g = gauge(freeWindows(), { models: [{ id: 'opus', coveredByTier: 'plus' }, { id: 'gpt', coveredByTier: 'pro' }] });
    expect(g.reason).toBe('outside_plan');
    expect(g.mixed).toBe(false);
    expect(g.paidModels).toEqual(['opus', 'gpt']);
  });

  it('prefers the run\'s models over the single pick', () => {
    const g = gauge(freeWindows(), { model: 'opus', coveredByTier: 'plus', models: [{ id: 'air', coveredByTier: 'free' }] });
    expect(g.reason).toBeNull();
  });
});
