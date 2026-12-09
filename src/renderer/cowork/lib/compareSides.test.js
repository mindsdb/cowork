import { describe, expect, it } from 'vitest';
import {
  turnsLabel,
  compareCreditNotice,
  composerBlock,
  isCreditFailure,
  silentFor,
  unjudgeableReason,
  firstUserText,
  withoutFirstPrompt,
  sideNames,
  verdictLabel,
  divergedAt,
  formatDuration,
  judgeableTurn,
  messagesUpToTurn,
  sendTargets,
  sideStatus,
  titleFromPrompt,
  totalDurationMs,
  turnDurationMs,
  turnsOf,
  combinedCost,
  historyCost,
  formatEstimate,
  formatTokens,
  sideCost,
  turnUsageRows,
  usageTokens,
  compareAvailable,
  comparisonCostProps,
  allCallsIncluded,
} from './compareSides';

const user = (content, created_at = null) => ({ role: 'user', content, created_at });
const reply = (created_at = null) => ({ role: 'assistant', content: 'ok', created_at });

describe('turnsOf', () => {
  it('pairs each user message with how its reply ended', () => {
    const turns = turnsOf([
      user('one'), reply(),
      user('two'), { role: 'error', content: 'boom' },
      user('three'), { role: '_streaming', content: '' },
      user('four'),
    ]);
    expect(turns.map((t) => [t.text, t.reply])).toEqual([
      ['one', 'done'], ['two', 'failed'], ['three', 'running'], ['four', 'none'],
    ]);
  });

  it('ignores anything before the first user message', () => {
    expect(turnsOf([{ role: 'connect_intro' }, reply(), user('q')])).toHaveLength(1);
  });
});

describe('divergedAt', () => {
  it('is null while every turn went to both', () => {
    expect(divergedAt(turnsOf([user('a'), reply()]), turnsOf([user('a'), reply()]))).toBeNull();
  });

  it('is the first turn only one side was asked', () => {
    const a = turnsOf([user('p'), reply(), user('only A'), reply()]);
    const b = turnsOf([user('p'), reply()]);
    expect(divergedAt(a, b)).toBe(1);
  });

  it('stays at the first difference after the sides are asked the same again', () => {
    const a = turnsOf([user('p'), reply(), user('only A'), reply(), user('both'), reply()]);
    const b = turnsOf([user('p'), reply(), user('both'), reply()]);
    expect(divergedAt(a, b)).toBe(1);
  });
});

describe('judgeableTurn', () => {
  it('waits until both sides have finished the turn', () => {
    const a = turnsOf([user('p'), reply()]);
    expect(judgeableTurn(a, turnsOf([user('p'), { role: '_streaming' }]))).toBeNull();
    expect(judgeableTurn(a, turnsOf([user('p'), reply()]))).toBe(0);
  });

  it('counts a failed reply as finished', () => {
    expect(judgeableTurn(turnsOf([user('p'), reply()]), turnsOf([user('p'), { role: 'error' }]))).toBe(0);
  });

  it('is the latest shared finished turn', () => {
    const both = [user('p'), reply(), user('q'), reply()];
    expect(judgeableTurn(turnsOf(both), turnsOf(both))).toBe(1);
  });

  it('never reaches past the point the sides diverged', () => {
    const a = turnsOf([user('p'), reply(), user('only A'), reply()]);
    const b = turnsOf([user('p'), reply(), user('only B'), reply()]);
    expect(judgeableTurn(a, b)).toBe(0);
  });
});

describe('durations', () => {
  it('measures a turn from its message to its reply', () => {
    const [turn] = turnsOf([user('p', '2026-09-23T10:00:00Z'), reply('2026-09-23T10:01:05Z')]);
    expect(turnDurationMs(turn)).toBe(65_000);
  });

  it('is unknown while a reply is missing or out of order', () => {
    expect(turnDurationMs(turnsOf([user('p', '2026-09-23T10:00:00Z')])[0])).toBeNull();
    expect(turnDurationMs(turnsOf([user('p', '2026-09-23T10:00:05Z'), reply('2026-09-23T10:00:00Z')])[0])).toBeNull();
  });

  it('totals only the turns it could measure', () => {
    const turns = turnsOf([
      user('p', '2026-09-23T10:00:00Z'), reply('2026-09-23T10:00:10Z'),
      user('q', '2026-09-23T10:01:00Z'),
    ]);
    expect(totalDurationMs(turns)).toEqual({ total: 10_000, counted: 1 });
  });

  it('formats for a pane header', () => {
    expect(formatDuration(12_400)).toBe('12s');
    expect(formatDuration(184_000)).toBe('3m 04s');
    expect(formatDuration(3_720_000)).toBe('1h 02m');
    expect(formatDuration(null)).toBe('—');
  });
});

describe('messagesUpToTurn', () => {
  const messages = [user('p'), reply(), user('q'), reply(), user('later'), reply()];

  it('keeps a continued side to the turns that were compared', () => {
    expect(messagesUpToTurn(messages, 2).map((m) => m.content)).toEqual(['p', 'ok', 'q', 'ok']);
  });

  it('keeps everything for a side that was not continued', () => {
    expect(messagesUpToTurn(messages, null)).toBe(messages);
  });
});

describe('sendTargets', () => {
  const free = { continued: false, busy: false };

  it('sends to both, or to the one side asked for', () => {
    expect(sendTargets('both', { a: free, b: free })).toEqual(['a', 'b']);
    expect(sendTargets('b', { a: free, b: free })).toEqual(['b']);
  });

  it('leaves out a side that is answering or was continued', () => {
    expect(sendTargets('both', { a: { ...free, busy: true }, b: free })).toEqual(['b']);
    expect(sendTargets('both', { a: free, b: { ...free, continued: true } })).toEqual(['a']);
  });
});

describe('titleFromPrompt', () => {
  it('takes the first line and shortens it', () => {
    expect(titleFromPrompt('  Build a dashboard\nwith sales data')).toBe('Build a dashboard');
    expect(titleFromPrompt('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`);
  });
});

describe('sideStatus', () => {
  const done = turnsOf([user('p'), reply()]);
  it('reads the side from its latest turn', () => {
    expect(sideStatus(done).label).toBe('Done');
    expect(sideStatus(turnsOf([user('p'), { role: 'error' }])).tone).toBe('failed');
    expect(sideStatus(turnsOf([user('p')])).label).toBe('Stopped');
    expect(sideStatus([]).label).toBe('Waiting');
  });

  it('puts working and continued ahead of the transcript', () => {
    expect(sideStatus(done, { busy: true }).tone).toBe('working');
    expect(sideStatus(done, { busy: true, continued: true }).label).toBe('Continued as a task');
  });
});

describe('composerBlock', () => {
  const free = { continued: false, busy: false };
  const busy = { continued: false, busy: true };

  it('lets a message through when every target can take it', () => {
    expect(composerBlock('both', { a: free, b: free })).toBeNull();
    expect(composerBlock('a', { a: free, b: busy })).toBeNull();
  });

  it('takes nothing before both sides have loaded and the first prompt is out', () => {
    for (const starting of ['loading', 'loadFailed', 'sending', 'firstFailed']) {
      const block = composerBlock('both', { a: free, b: free }, undefined, { starting });
      expect(block?.canSwitch, starting).toBe(false);
      expect(composerBlock('a', { a: free, b: free }, undefined, { starting }), starting).not.toBeNull();
    }
    expect(composerBlock('both', { a: free, b: free }, undefined, { starting: null })).toBeNull();
  });

  it('closes the composer while both models work', () => {
    expect(composerBlock('both', { a: busy, b: busy })).toEqual({
      message: 'You can follow up when both models finish.', canSwitch: false,
    });
    expect(composerBlock('a', { a: busy, b: busy }).canSwitch).toBe(false);
  });

  it('names the busy side and offers the free one', () => {
    expect(composerBlock('both', { a: free, b: busy })).toEqual({
      message: 'B is still working. Send to A only, or wait.', canSwitch: true,
    });
  });

  it('explains a continued side', () => {
    expect(composerBlock('both', { a: { ...free, continued: true }, b: free }).message)
      .toBe('A was continued as a task. Send to B only.');
    expect(composerBlock('b', { a: { ...free, continued: true }, b: busy }).message)
      .toBe('You can follow up when B finishes.');
  });
});

describe('sideNames', () => {
  it('uses the model names', () => {
    expect(sideNames({ name: 'Kimi' }, { name: 'Qwen' })).toEqual({ a: 'Kimi', b: 'Qwen' });
  });

  it('tells the same model apart by effort, then by letter', () => {
    expect(sideNames({ name: 'Kimi', effort: 'low' }, { name: 'Kimi', effort: 'high' }))
      .toEqual({ a: 'Kimi · low', b: 'Kimi · high' });
    expect(sideNames({ name: 'Kimi' }, { name: 'Kimi' })).toEqual({ a: 'Kimi (A)', b: 'Kimi (B)' });
  });
});

describe('verdictLabel', () => {
  it('names the model; the question around it says "better"', () => {
    const names = { a: 'Kimi', b: 'Qwen' };
    expect(verdictLabel('b', names)).toBe('Qwen');
    expect(verdictLabel('neither', names)).toBe('Neither');
    expect(verdictLabel('tie', names)).toBe('About the same');
    expect(verdictLabel(null, names)).toBe('No verdict');
  });
});

describe('composerBlock with model names', () => {
  it('says which model is working', () => {
    const names = { a: 'Kimi', b: 'Qwen' };
    const free = { continued: false, busy: false };
    expect(composerBlock('both', { a: free, b: { ...free, busy: true } }, names).message)
      .toBe('Qwen is still working. Send to Kimi only, or wait.');
  });
});

describe('the first prompt, shown once', () => {
  const messages = [user('the task'), reply(), user('a follow-up'), reply()];

  it('is read from the first user message', () => {
    expect(firstUserText(messages)).toBe('the task');
    expect(firstUserText([])).toBe('');
    expect(firstUserText([{ role: 'connect_intro', content: 'hi' }, ...messages])).toBe('the task');
  });

  it('leaves the panes starting on the answer, follow-ups kept', () => {
    expect(withoutFirstPrompt(messages).map((m) => m.content)).toEqual(['ok', 'a follow-up', 'ok']);
    expect(withoutFirstPrompt([reply()])).toHaveLength(1);
  });
});

const outOfCredits = { role: 'error', code: 'token_limit' };

describe('credit failures', () => {
  it('are told apart from other failures', () => {
    expect(isCreditFailure(turnsOf([user('p'), outOfCredits])[0])).toBe(true);
    expect(isCreditFailure(turnsOf([user('p'), { role: 'error', code: 'included_allowance_exhausted' }])[0])).toBe(true);
    // A Plus or Pro stop with an empty wallet is the account's, not the model's.
    expect(isCreditFailure(turnsOf([user('p'), { role: 'error', code: 'window_allowance_exhausted' }])[0])).toBe(true);
    expect(isCreditFailure(turnsOf([user('p'), { role: 'error', code: 'model_not_in_tier' }])[0])).toBe(true);
    expect(isCreditFailure(turnsOf([user('p'), { role: 'error', code: 'provider_overloaded' }])[0])).toBe(false);
    expect(isCreditFailure(turnsOf([user('p'), reply()])[0])).toBe(false);
  });

  it('read as out of credits, budget reached, or rate limited, in the side header', () => {
    expect(sideStatus(turnsOf([user('p'), outOfCredits])).label).toBe('Out of credits');
    expect(sideStatus(turnsOf([user('p'), { role: 'error', code: 'budget_exceeded' }])).label).toBe('Budget reached');
    expect(sideStatus(turnsOf([user('p'), { role: 'error', code: 'rate_limited' }])).label).toBe('Rate limited');
    expect(sideStatus(turnsOf([user('p'), { role: 'error', code: 'provider_overloaded' }])).label).toBe('Failed');
  });

  it('keep the turn out of the verdict, and say why', () => {
    const a = turnsOf([user('p'), reply()]);
    const b = turnsOf([user('p'), outOfCredits]);
    expect(judgeableTurn(a, b)).toBeNull();
    expect(unjudgeableReason(a, b, { a: 'Kimi', b: 'Qwen' }))
      .toBe("Qwen ran out of credits before finishing, so this turn can't be judged.");
    expect(unjudgeableReason(b, b, { a: 'Kimi', b: 'Qwen' })).toMatch(/^Both models ran out/);
  });

  it('keep a budget-stopped turn out of the verdict, without calling it credits', () => {
    const a = turnsOf([user('p'), reply()]);
    const b = turnsOf([user('p'), { role: 'error', code: 'budget_exceeded' }]);
    expect(judgeableTurn(a, b)).toBeNull();
    expect(unjudgeableReason(a, b, { a: 'Air', b: 'Sonnet' }))
      .toBe("Sonnet hit a budget before finishing, so this turn can't be judged.");
  });

  it('name whose budget stopped a side, and stay neutral when the two sides disagree', () => {
    const ws = turnsOf([user('p'), { role: 'error', code: 'budget_exceeded', budgetScope: 'workspace' }]);
    const key = turnsOf([user('p'), { role: 'error', code: 'budget_exceeded', budgetScope: 'api_key' }]);
    const ok = turnsOf([user('p'), reply()]);
    expect(unjudgeableReason(ok, ws, { a: 'Air', b: 'Sonnet' }))
      .toBe("Sonnet hit this workspace's budget before finishing, so this turn can't be judged.");
    expect(unjudgeableReason(ws, ws, { a: 'Air', b: 'Sonnet' }))
      .toBe("Both models hit this workspace's budget before finishing, so this turn can't be judged.");
    expect(unjudgeableReason(ws, key, { a: 'Air', b: 'Sonnet' }))
      .toBe("Both models hit a budget before finishing, so this turn can't be judged.");
  });

  it('name a team or member budget, reading user and all_members as one', () => {
    const team = turnsOf([user('p'), { role: 'error', code: 'budget_exceeded', budgetScope: 'team' }]);
    const mine = turnsOf([user('p'), { role: 'error', code: 'budget_exceeded', budgetScope: 'user' }]);
    const all = turnsOf([user('p'), { role: 'error', code: 'budget_exceeded', budgetScope: 'all_members' }]);
    const ok = turnsOf([user('p'), reply()]);
    expect(unjudgeableReason(ok, team, { a: 'Air', b: 'Sonnet' }))
      .toBe("Sonnet hit your team's budget before finishing, so this turn can't be judged.");
    expect(unjudgeableReason(mine, all, { a: 'Air', b: 'Sonnet' }))
      .toBe("Both models hit your budget before finishing, so this turn can't be judged.");
  });

  it('do not hide an earlier turn behind a later judgeable one', () => {
    const a = turnsOf([user('p'), outOfCredits, user('q'), reply()]);
    const b = turnsOf([user('p'), reply(), user('q'), reply()]);
    expect(judgeableTurn(a, b)).toBe(1);
    expect(unjudgeableReason(a, b)).toBeNull();
  });

  it('a model failing on its own is still a result to judge', () => {
    const a = turnsOf([user('p'), reply()]);
    const b = turnsOf([user('p'), { role: 'error', code: 'provider_overloaded' }]);
    expect(judgeableTurn(a, b)).toBe(0);
  });

  it('block the composer while the account cannot pay', () => {
    const free = { continued: false, busy: false };
    expect(composerBlock('both', { a: free, b: free }, { a: 'Kimi', b: 'Qwen' }, { outOfCredits: ['b'] })).toEqual({
      message: 'Qwen stopped because the balance ran out. Add funds to keep comparing.',
      canSwitch: false,
      action: 'addFunds',
    });
    expect(composerBlock('both', { a: free, b: free }, undefined, { outOfCredits: [] })).toBeNull();
  });

  describe('a plan stop with balance use off (ENG-4707)', () => {
    const off = (code) => turnsOf([user('p'), { role: 'error', code, balanceUse: 'off' }]);
    const free = { continued: false, busy: false };

    it('reads as the plan limit, not running out of credits', () => {
      expect(off('window_allowance_exhausted').at(-1).balanceUse).toBe('off');
      expect(sideStatus(off('model_not_in_tier')).label).toBe('Plan limit reached');
      expect(unjudgeableReason(off('window_allowance_exhausted'), turnsOf([user('p'), reply()]), { a: 'Kimi', b: 'Qwen' }))
        .toBe("Kimi hit your plan's limit before finishing, so this turn can't be judged.");
    });

    it('points the blocked composer at the setting only when every stopped side hit it', () => {
      const names = { a: 'Kimi', b: 'Qwen' };
      expect(composerBlock('both', { a: free, b: free }, names, { outOfCredits: ['a', 'b'], balanceOff: ['a', 'b'] })).toEqual({
        message: "Both models stopped at your plan's limit. Turn on balance use in Billing to keep comparing.",
        canSwitch: false,
        action: 'turnOnBalanceUse',
      });
      expect(composerBlock('both', { a: free, b: free }, names, { outOfCredits: ['a', 'b'], balanceOff: ['a'] }).action).toBe('addFunds');
      expect(composerBlock('both', { a: free, b: free }, names, { outOfCredits: ['b'], balanceOff: ['b'], walletEmpty: true })).toEqual({
        message: "Qwen stopped at your plan's limit. Turn on balance use and add funds in Billing to keep comparing.",
        canSwitch: false,
        action: 'turnOnBalanceUse',
        addFunds: true,
      });
    });
  });
});

describe('silentFor', () => {
  it('speaks up after two minutes without an event', () => {
    expect(silentFor(0, 119_000)).toBeNull();
    expect(silentFor(0, 120_000)).toBe(120_000);
    expect(silentFor(undefined, 500_000)).toBeNull();
  });
});

describe('compareCreditNotice', () => {
  const low = { kind: 'balance_low', tone: 'warning', title: 'Balance low', body: '$4.20 left.' };
  const empty = { kind: 'balance_empty', tone: 'danger', title: 'Balance empty', body: 'Add funds.' };
  const unranked = { kind: 'other', tone: 'neutral', title: '80% left', body: '' };

  it('takes the more severe side and blocks when either could not run', () => {
    expect(compareCreditNotice([low, empty])).toMatchObject({ kind: 'balance_empty', blocks: true });
    expect(compareCreditNotice([low, null])).toMatchObject({ kind: 'balance_low', blocks: false });
  });

  it('blocks on a used-up plan window with an empty wallet, not on one the wallet carries', () => {
    const windowOut = { kind: 'window_exhausted', tone: 'danger', title: '5-hour allowance used up', body: 'Paused.' };
    const onWallet = { kind: 'window_on_wallet', tone: 'info', title: '5-hour allowance used up', body: 'Continuing.' };
    expect(compareCreditNotice([windowOut, null])).toMatchObject({ kind: 'window_exhausted', blocks: true });
    expect(compareCreditNotice([onWallet, null])).toMatchObject({ kind: 'window_on_wallet', blocks: false });
  });

  it('says why a low balance matters more here', () => {
    expect(compareCreditNotice([low, low]).body)
      .toBe('$4.20 left. A comparison runs two models, so it uses about twice the credits of one task.');
  });

  it('leaves the standing allowance figure out', () => {
    expect(compareCreditNotice([unranked, null])).toBeNull();
  });
});

describe('turnsLabel', () => {
  it('is one number while both sides had the same turns, both once they differ', () => {
    expect(turnsLabel(2, 2)).toEqual({ text: '2', title: undefined });
    expect(turnsLabel(3, 1, { a: 'Kimi', b: 'Qwen' })).toEqual({ text: '3 / 1', title: 'Kimi: 3 turns · Qwen: 1 turn' });
    expect(turnsLabel(undefined, 0).text).toBe('0');
  });
});


describe('cost figures', () => {
  it('keeps two significant figures below a dollar, so cheap models still compare', () => {
    expect([1.2345, 1, 0.042, 0.0031, 0.1, 0].map(formatEstimate)).toEqual(['$1.23', '$1.00', '$0.042', '$0.0031', '$0.1', '$0']);
    expect([null, undefined, NaN, -1].map(formatEstimate)).toEqual([null, null, null, null]);
  });

  it('shortens token counts', () => {
    expect([840, 12400, 1000, 1_234_567].map(formatTokens)).toEqual(['840', '12.4K', '1K', '1.2M']);
  });

  it('counts every kind of token a call processed', () => {
    expect(usageTokens({ inputTokens: 1, outputTokens: 2, cachedInputTokens: 3, cacheWriteTokens: 4 })).toBe(10);
    expect(usageTokens(null)).toBe(0);
  });

  it('marks a side total that is only a floor', () => {
    expect(sideCost({ available: true, estimatedCostUsd: 0.5 })).toEqual({ text: '$0.5', notes: [], partial: false });
    expect(sideCost({ available: true, estimatedCostUsd: 0.5, truncated: true }).text).toBe('$0.5+');
    expect(sideCost({ available: true, estimatedCostUsd: 0.5, unpricedCalls: 2 }).notes).toEqual(["Some calls couldn't be priced and are left out."]);
    expect(sideCost({ available: false })).toBeNull();
    expect(sideCost({ available: true, estimatedCostUsd: null })).toBeNull();
  });

  it('adds both sides, and says so when one is missing', () => {
    const side = (usd) => ({ available: true, estimatedCostUsd: usd });
    expect(combinedCost({ sides: { a: side(0.3), b: side(0.2) } })).toEqual({ text: '$0.5', partial: false });
    expect(combinedCost({ sides: { a: side(0.3), b: { available: false } } })).toEqual({ text: '$0.3+', partial: true });
    expect(combinedCost({ sides: { a: side(0.3), b: { ...side(0.2), truncated: true } } }).partial).toBe(true);
    expect(combinedCost({ sides: { a: { available: false }, b: side(null) } })).toBeNull();
    expect(combinedCost(null)).toBeNull();
  });
});

describe('turnUsageRows', () => {
  it('gives each turn and the total their time, input, output and cost', () => {
    const usage = {
      available: true,
      estimatedCostUsd: 0.12,
      unpricedCalls: 1,
      inputTokens: 1000,
      cachedInputTokens: 500,
      cacheWriteTokens: 200,
      outputTokens: 40,
      turns: [
        { turn: 1, estimatedCostUsd: 0.12, inputTokens: 1000, cachedInputTokens: 500, cacheWriteTokens: 200, outputTokens: 40 },
        { turn: 2, estimatedCostUsd: null },
      ],
    };
    const turns = [{ userAt: '2026-09-23T10:00:00Z', replyAt: '2026-09-23T10:00:41Z' }, {}];
    const [first, second, total] = turnUsageRows(usage, turns);
    expect(first).toMatchObject({ label: 'Turn 1', time: '41s', input: '1.7K', output: '40', cost: '$0.12' });
    expect(first.inputDetail).toBe('1K new · 500 cached · 200 written to cache');
    expect(second).toMatchObject({ label: 'Turn 2', time: null, cost: 'not priced' });
    // The total carries the side's caveat mark.
    expect(total).toMatchObject({ label: 'Total', total: true, time: '41s', input: '1.7K', cost: '$0.12+' });
  });

  it('is empty when the side has no usage', () => {
    expect(turnUsageRows({ available: false })).toEqual([]);
    expect(turnUsageRows(null)).toEqual([]);
  });
});

/* Shaped as the server sends them: a call a plan window or the Free allowance
   covered adds no tokens, no cost and no unpriced count, only `includedCalls`. */
describe('calls the plan covered', () => {
  const priced = { turn: 1, estimatedCostUsd: 0.05, inputTokens: 1000, outputTokens: 40 };

  it('reads a turn or side as covered only when the plan covered every call', () => {
    expect(allCallsIncluded({ includedCalls: 2, estimatedCostUsd: null })).toBe(true);
    // A priced call beside them, even a free one, or an unpriced one, means not every call.
    expect(allCallsIncluded({ includedCalls: 2, estimatedCostUsd: 0.05 })).toBe(false);
    expect(allCallsIncluded({ includedCalls: 2, estimatedCostUsd: 0 })).toBe(false);
    expect(allCallsIncluded({ includedCalls: 2, unpricedCalls: 1, estimatedCostUsd: null })).toBe(false);
    expect(allCallsIncluded({ includedCalls: 0, estimatedCostUsd: null })).toBe(false);
    expect(allCallsIncluded(null)).toBe(false);
  });

  it('shows a covered turn with its time but no tokens or price, and a mixed turn by its priced part', () => {
    const usage = {
      available: true,
      estimatedCostUsd: 0.05,
      inputTokens: 1000,
      outputTokens: 40,
      includedCalls: 3,
      turns: [{ ...priced, includedCalls: 1 }, { turn: 2, estimatedCostUsd: null, includedCalls: 2 }],
    };
    const turns = [
      { userAt: '2026-09-23T10:00:00Z', replyAt: '2026-09-23T10:00:41Z' },
      { userAt: '2026-09-23T10:01:00Z', replyAt: '2026-09-23T10:01:12Z' },
    ];
    const [mixed, covered, total] = turnUsageRows(usage, turns);
    expect(mixed).toMatchObject({ label: 'Turn 1', input: '1K', output: '40', cost: '$0.05' });
    expect(mixed.included).toBeUndefined();
    expect(covered).toEqual({ label: 'Turn 2', time: '12s', included: true });
    expect(total).toMatchObject({ total: true, time: '53s', input: '1K', output: '40', cost: '$0.05' });
  });

  it('marks a side or both together as a floor for unpriced calls, never for covered ones', () => {
    expect(sideCost({ available: true, estimatedCostUsd: 0.05, includedCalls: 3 })).toEqual({ text: '$0.05', notes: [], partial: false });
    expect(sideCost({ available: true, estimatedCostUsd: 0.05, includedCalls: 3, unpricedCalls: 1 }).text).toBe('$0.05+');
    const covered = { available: true, estimatedCostUsd: null, includedCalls: 2 };
    // A side the plan covered whole has no figure of its own, and leaves nothing out of the two together.
    expect(sideCost(covered)).toBeNull();
    expect(combinedCost({ sides: { a: covered, b: { available: true, estimatedCostUsd: 0.3 } } })).toEqual({ text: '$0.3', partial: false });
    expect(combinedCost({ sides: { a: covered, b: { available: true, estimatedCostUsd: 0.3, unpricedCalls: 1 } } }).text).toBe('$0.3+');
    expect(combinedCost({ sides: { a: covered, b: covered } })).toBeNull();
  });

  it("never reads a side cut at the usage service's row cap as all included", () => {
    // Every call read was covered, but a call past the cap may have been paid.
    const cut = { available: true, estimatedCostUsd: null, includedCalls: 2, truncated: true };
    expect(allCallsIncluded({ includedCalls: 2, estimatedCostUsd: null, truncated: true })).toBe(false);
    expect(allCallsIncluded(cut)).toBe(false);
    expect(combinedCost({ sides: { a: cut, b: { available: true, estimatedCostUsd: 0.3 } } })).toEqual({ text: '$0.3+', partial: true });
    const props = comparisonCostProps({ sides: { a: cut, b: { available: true, estimatedCostUsd: 0.3 } } });
    expect(props.cost_a_usd).toBeUndefined();
    expect(props.cost_partial).toBe(true);
  });

  it('reads a usage payload without includedCalls as having none', () => {
    const usage = { available: true, estimatedCostUsd: 0.05, turns: [priced, { turn: 2, estimatedCostUsd: null }] };
    expect(allCallsIncluded(usage.turns[1])).toBe(false);
    expect(turnUsageRows(usage)[1]).toMatchObject({ label: 'Turn 2', input: '0', output: '0', cost: 'not priced' });
    const unread = { available: true, estimatedCostUsd: null };
    expect(combinedCost({ sides: { a: unread, b: { available: true, estimatedCostUsd: 0.3 } } }).text).toBe('$0.3+');
  });
});

describe('historyCost', () => {
  const side = (usage) => ({ usage });
  it('adds both sides as last read, and marks what is missing or partial', () => {
    expect(historyCost([side({ estimatedCostUsd: 0.04 }), side({ estimatedCostUsd: 0.5 })])).toEqual({ text: '$0.54' });
    expect(historyCost([side({ estimatedCostUsd: 0.2 }), side(null)])).toEqual({ text: '$0.2+' });
    expect(historyCost([side({ estimatedCostUsd: 0.2, partial: true }), side({ estimatedCostUsd: 0.1 })])).toEqual({ text: '$0.3+' });
    expect(historyCost([side(null), side({ estimatedCostUsd: null })])).toBeNull();
    expect(historyCost()).toBeNull();
  });

  // Snapshots as the server keeps them: a side the plan covered whole has no figure, no tokens and nothing left out.
  const covered = side({ estimatedCostUsd: null, tokens: 0, partial: false, includedCalls: 3 });
  const priced = (usd, extra = {}) => side({ estimatedCostUsd: usd, tokens: 900, partial: false, includedCalls: 1, ...extra });

  it('reads a side the plan covered whole at $0, with nothing left out', () => {
    expect(historyCost([priced(0.42), covered])).toEqual({ text: '$0.42' });
    expect(historyCost([covered, covered])).toEqual({ included: true });
    // A priced side's own floor still shows.
    expect(historyCost([priced(0.42, { partial: true }), covered])).toEqual({ text: '$0.42+' });
    // Covered calls on a side the server marked partial are not the whole side.
    expect(historyCost([priced(0.42), side({ estimatedCostUsd: null, tokens: 0, partial: true, includedCalls: 3 })])).toEqual({ text: '$0.42+' });
  });

  /* The open comparison shows "Included in your plan" on the covered side and
     no total, so the history cell shows no total either. */
  it.each([
    ['never read, as a bring-your-own-key side is', null, { available: false }],
    ['only unpriced calls', { estimatedCostUsd: null, tokens: 0, partial: true }, { available: true, estimatedCostUsd: null, unpricedCalls: 2 }],
  ])('shows no total for a side the plan covered whole beside one with %s', (_case, snapshot, usage) => {
    expect(historyCost([covered, side(snapshot)])).toBeNull();
    const coveredSide = { available: true, estimatedCostUsd: null, includedCalls: 3 };
    expect(combinedCost({ sides: { a: coveredSide, b: usage } })).toBeNull();
  });

  it('reads a snapshot without includedCalls as having none', () => {
    const old = side({ estimatedCostUsd: null, tokens: 0, partial: false });
    expect(historyCost([side({ estimatedCostUsd: 0.42, tokens: 900, partial: false }), old])).toEqual({ text: '$0.42+' });
    expect(historyCost([old, old])).toBeNull();
  });
});

// Compare offers a model choice, so it follows the composer's picker: always
// with the platform UI; elsewhere only under the operator's picker, and only
// while it offers a model (the composer hides its picker with none).
describe('compareAvailable', () => {
  const models = [{ id: 'kimi' }, { id: 'qwen' }];
  it.each([
    ['the platform UI', { platformUi: true, pickerMode: 'off', models: [] }, true],
    ["the operator's picker with a model to offer", { platformUi: false, pickerMode: 'open', models, modelEnabled: { qwen: false } }, true],
    ["the operator's picker offering none", { platformUi: false, pickerMode: 'default', models, modelEnabled: { kimi: false, qwen: false } }, false],
    ["the operator's picker off", { platformUi: false, pickerMode: 'off', models }, false],
  ])('with %s: %s', (_case, build, available) => {
    expect(compareAvailable(build)).toBe(available);
  });
});

describe('comparisonCostProps', () => {
  const side = (cost, extra = {}) => ({ available: true, estimatedCostUsd: cost, inputTokens: 100, outputTokens: 10, ...extra });

  it('reports each side, the total and which side was cheaper', () => {
    expect(comparisonCostProps({ sides: { a: side(0.02), b: side(0.5) } })).toEqual({
      cost_a_usd: 0.02, cost_b_usd: 0.5, cost_total_usd: 0.52, tokens_a: 110, tokens_b: 110,
      cheaper_side: 'a', cost_partial: false,
    });
    expect(comparisonCostProps({ sides: { a: side(0.3), b: side(0.3) } }).cheaper_side).toBe('same');
  });

  it.each([
    ['a side cut by the gateway cap', { a: side(0.02, { truncated: true }), b: side(0.5) }],
    ['a side with calls it could not price', { a: side(0.02), b: side(0.5, { unpricedCalls: 2 }) }],
  ])('marks the figures a floor for %s, and names no cheaper side from them', (_case, sides) => {
    const props = comparisonCostProps({ sides });
    expect(props.cost_partial).toBe(true);
    // A floor could reverse the order: A truncated at $0.02 may really cost more.
    expect(props.cheaper_side).toBeUndefined();
  });

  it('leaves the figures out when the usage read is behind the turns each side finished', () => {
    const usage = { sides: { a: side(0.02, { turns: [{ turn: 1 }] }), b: side(0.5, { turns: [{ turn: 1 }] }) } };
    expect(comparisonCostProps(usage, { a: 2, b: 2 })).toEqual({ cost_partial: true, cost_stale: true });
    expect(comparisonCostProps(usage, { a: 1, b: 1 })).toMatchObject({ cost_a_usd: 0.02, cheaper_side: 'a', cost_partial: false });
  });

  it('reports a side with calls the plan covered by its priced calls alone, as a partial figure with no cheaper side', () => {
    const covered = { available: true, estimatedCostUsd: null, includedCalls: 2 };
    // The plan covered A whole. Its $0 leaves the covered calls out, so it never names A the cheaper model.
    expect(comparisonCostProps({ sides: { a: covered, b: side(0.5) } })).toEqual({
      cost_a_usd: 0, cost_b_usd: 0.5, cost_total_usd: 0.5, tokens_a: 0, tokens_b: 110,
      cost_partial: true,
    });
    // A's figure counts its one priced call and leaves the covered one out.
    expect(comparisonCostProps({ sides: { a: side(0.02, { includedCalls: 1 }), b: side(0.5) } })).toEqual({
      cost_a_usd: 0.02, cost_b_usd: 0.5, cost_total_usd: 0.52, tokens_a: 110, tokens_b: 110,
      cost_partial: true,
    });
    // Covered calls beside an unpriced one leave the side without a figure.
    const mixed = comparisonCostProps({ sides: { a: { ...covered, unpricedCalls: 1 }, b: side(0.5) } });
    expect(mixed.cost_partial).toBe(true);
    expect(mixed.cost_a_usd).toBeUndefined();
  });

  it('reads a usage payload without includedCalls as having none', () => {
    const props = comparisonCostProps({ sides: { a: { available: true, estimatedCostUsd: null }, b: side(0.5) } });
    expect(props).toMatchObject({ cost_b_usd: 0.5, cost_partial: true });
    expect(props.cost_a_usd).toBeUndefined();
    expect(props.cheaper_side).toBeUndefined();
  });

  it('names no cheaper side when one side has no figure', () => {
    const props = comparisonCostProps({ sides: { a: side(0.02), b: { available: false } } });
    expect(props).toMatchObject({ cost_a_usd: 0.02, cost_partial: true });
    expect(props.cheaper_side).toBeUndefined();
    expect(props.cost_total_usd).toBeUndefined();
    expect(comparisonCostProps(null)).toEqual({ cost_partial: true });
  });
});

describe('composerBlock when the balance ran out', () => {
  const free = { continued: false, busy: false };
  it('offers a member no Add funds beside the balance-use setting, even with an empty wallet', () => {
    const owner = composerBlock('both', { a: free, b: free }, undefined, { outOfCredits: ['a'], balanceOff: ['a'], walletEmpty: true });
    expect(owner.addFunds).toBe(true);
    const member = composerBlock('both', { a: free, b: free }, undefined, { outOfCredits: ['a'], balanceOff: ['a'], walletEmpty: true, asksAdmin: true });
    expect(member.action).toBe('turnOnBalanceUse');
    expect(member.addFunds).toBeUndefined();
  });

  it('asks someone who cannot change the plan to get an owner to turn on balance use, with no button', () => {
    expect(composerBlock('both', { a: free, b: free }, undefined, { outOfCredits: ['a', 'b'], balanceOff: ['a', 'b'], walletEmpty: true, asksAdmin: true, asksOwner: true })).toEqual({
      message: "Both models stopped at your plan's limit. Ask an owner of your organization to turn on balance use and add funds.", canSwitch: false, action: 'askOwner',
    });
  });

  it('asks a role that may add funds itself only for the setting, and keeps its Add funds', () => {
    expect(composerBlock('both', { a: free, b: free }, undefined, { outOfCredits: ['a', 'b'], balanceOff: ['a', 'b'], walletEmpty: true, asksOwner: true })).toEqual({
      message: "Both models stopped at your plan's limit. Ask an owner of your organization to turn on balance use.", canSwitch: false, action: 'askOwner', addFunds: true,
    });
  });

  it('asks an owner to add funds with a button, and a member to get an admin to, with none', () => {
    expect(composerBlock('both', { a: free, b: free }, undefined, { outOfCredits: ['a', 'b'] })).toEqual({
      message: 'Both models stopped because the balance ran out. Add funds to keep comparing.', canSwitch: false, action: 'addFunds',
    });
    expect(composerBlock('both', { a: free, b: free }, undefined, { outOfCredits: ['a'], asksAdmin: true })).toEqual({
      message: 'A stopped because the balance ran out. Ask an admin of your organization to add funds.', canSwitch: false, action: 'askAdmin',
    });
  });
});
