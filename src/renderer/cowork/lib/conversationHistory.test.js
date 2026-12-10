import { describe, it, expect, beforeEach } from 'vitest';
import {
  stripStreaming,
  removeThinkingPlaceholder,
  withThinkingPlaceholder,
  markActivityDone,
  humanizeToken,
  describeActivity,
  reconcileTaskMessages,
  readConvTurns,
  writeConvTurns,
  persistTurnState,
  mergeConvTurns,
  removeConvTurnsFor,
  dropLegacyIndexKeyedSidecar,
  reduceServerEvents,
  failedEventMeta,
  hydrateMessagesFromServerEvents,
  applySessionMessages,
} from './conversationHistory';

const user = (content) => ({ role: 'user', content });
const assistant = (extra = {}) => ({ role: 'assistant', content: 'hi', ...extra });
const streaming = () => ({ role: '_streaming', content: '', steps: [] });
const placeholder = () => ({ role: 'activity', content: 'Thinking…', placeholder: true, state: 'running' });

describe('stripStreaming', () => {
  it('drops _streaming rows and keeps the rest', () => {
    const out = stripStreaming([user('q'), streaming(), assistant()]);
    expect(out).toEqual([user('q'), assistant()]);
  });
});

describe('removeThinkingPlaceholder', () => {
  it('drops only placeholder activity rows', () => {
    const running = { role: 'activity', content: 'Reading file', state: 'running' };
    const out = removeThinkingPlaceholder([user('q'), placeholder(), running]);
    expect(out).toEqual([user('q'), running]);
  });
});

describe('withThinkingPlaceholder', () => {
  it('strips prior _streaming + placeholder, then appends an activity + _streaming stub', () => {
    const out = withThinkingPlaceholder([user('q'), placeholder(), streaming()]);
    expect(out[0]).toEqual(user('q'));
    expect(out).toHaveLength(3); // user + new activity + new _streaming
    expect(out[1]).toMatchObject({ role: 'activity', placeholder: true, content: 'Thinking…' });
    expect(out[2]).toMatchObject({ role: '_streaming', streamStatus: 'thinking', _placeholderLabel: 'Thinking…' });
  });

  it('threads a caller-supplied label through both new rows', () => {
    const out = withThinkingPlaceholder([], { label: 'Creating task…' });
    expect(out[0]).toMatchObject({ role: 'activity', _label: 'Creating task…' });
    expect(out[1]).toMatchObject({ role: '_streaming', _placeholderLabel: 'Creating task…' });
  });
});

describe('markActivityDone', () => {
  it('flips running activity rows to done and leaves others untouched', () => {
    const out = markActivityDone([
      { role: 'activity', state: 'running' },
      { role: 'activity', state: 'done' },
      assistant(),
    ]);
    expect(out[0].state).toBe('done');
    expect(out[1].state).toBe('done');
    expect(out[2]).toEqual(assistant());
  });
});

describe('humanizeToken', () => {
  it('normalizes separators and whitespace', () => {
    expect(humanizeToken('tool_result-name')).toBe('tool result name');
    expect(humanizeToken('  a__b  ')).toBe('a b');
    expect(humanizeToken(null)).toBe('');
  });
});

describe('describeActivity', () => {
  it('describes a tool_result with a capitalized action', () => {
    expect(describeActivity({ type: 'tool_result', action: 'read', name: 'file_store' }))
      .toBe('Read file store');
  });
  it('prefers an explicit message', () => {
    expect(describeActivity({ message: 'Summarizing results' })).toBe('Summarizing results');
  });
  it('maps the reasoning phase to the thinking placeholder', () => {
    expect(describeActivity({ phase: 'reasoning' })).toBe('Thinking...');
  });
  it('falls back to an agent-working line', () => {
    expect(describeActivity({}, 'Ada')).toBe('Ada is working');
    expect(describeActivity({ phase: 'planning' }, 'Ada')).toBe('Ada is planning');
  });
});

describe('reconcileTaskMessages', () => {
  it('returns a live conversation untouched', () => {
    const msgs = [user('q'), streaming()];
    expect(reconcileTaskMessages(msgs, true)).toBe(msgs);
  });

  it('when the server is in-flight but nothing is rendered yet, shows a Running placeholder', () => {
    const out = reconcileTaskMessages([user('q')], false, true);
    expect(out.at(-1)).toMatchObject({ role: '_streaming', _placeholderLabel: 'Running task…' });
  });

  it('when the server is in-flight with content, leaves it alone', () => {
    const msgs = [user('q'), assistant()];
    expect(reconcileTaskMessages(msgs, false, true)).toBe(msgs);
  });

  it('when not live, drops _streaming/activity and collapses running steps + streamStatus', () => {
    const out = reconcileTaskMessages([
      user('q'),
      streaming(),
      { role: 'activity', state: 'running' },
      { role: 'assistant', streamStatus: 'streaming', steps: [{ status: 'running' }, { status: 'completed' }] },
    ], false);
    expect(out.some((m) => m.role === '_streaming' || m.role === 'activity')).toBe(false);
    const a = out.find((m) => m.role === 'assistant');
    expect(a.streamStatus).toBe('done');
    expect(a.steps[0].status).toBe('completed');
    // No recorded time to end it at, so it gets none rather than "now".
    expect(a.steps[0].completedAt).toBeNull();
    expect(a.steps[1].status).toBe('completed');
  });

  // ENG-4345: a stopped turn saves no terminal event, so its running step is
  // collapsed here on every visit. Its end must not move with the clock.
  it('ends a step left running at the turn\'s last recorded time, the same on every visit', () => {
    const stopped = () => ({
      role: 'assistant',
      startedAt: 1_000,
      steps: [
        { id: 'a', status: 'completed', startedAt: 1_000, completedAt: 5_000 },
        { id: 'b', status: 'in_progress', startedAt: 6_000, _isScratchpad: true },
      ],
    });
    const first = reconcileTaskMessages([user('q'), stopped()], false).at(-1);
    expect(first.steps[1]).toMatchObject({ status: 'completed', completedAt: 6_000 });
    const later = reconcileTaskMessages([user('q'), stopped()], false).at(-1);
    expect(later.steps[1].completedAt).toBe(6_000);
  });

  it('prefers the turn\'s own end when it has one', () => {
    const out = reconcileTaskMessages([user('q'), {
      role: 'assistant',
      endedAt: 9_000,
      steps: [{ id: 'a', status: 'running', startedAt: 2_000 }],
    }], false).at(-1);
    expect(out.steps[0].completedAt).toBe(9_000);
  });
});

describe('conversation-turn sidecar (localStorage)', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips through read/write', () => {
    expect(readConvTurns('c1')).toBeNull();
    writeConvTurns('c1', { 0: { steps: [{ id: 's' }], startedAt: 1 } });
    expect(readConvTurns('c1')).toEqual({ 0: { steps: [{ id: 's' }], startedAt: 1 } });
  });

  it('persistTurnState whitelists serialisable step fields and ignores empty step lists', () => {
    persistTurnState('c1', 'a1', [], 1);
    expect(readConvTurns('c1')).toBeNull();
    persistTurnState('c1', 'a1', [{ id: 's1', status: 'completed', cellStatus: 'error', fn: () => {}, executionDurationMs: 42 }], 5);
    const saved = readConvTurns('c1')['a1'];
    expect(saved.startedAt).toBe(5);
    expect(saved.steps[0]).toMatchObject({ id: 's1', status: 'completed', cellStatus: 'error', executionDurationMs: 42 });
    expect(saved.steps[0]).not.toHaveProperty('fn');
  });

  // Keyed by the assistant message's own id, not a counted
  // position — a write under a falsy-but-real key (id '0', or index 0
  // pre-rekey) must not be swallowed by a truthiness guard.
  it('persistTurnState accepts a message id that would be falsy as a number', () => {
    persistTurnState('c1', '0', [{ id: 's1', status: 'completed' }], 2);
    expect(readConvTurns('c1')['0'].steps).toEqual([expect.objectContaining({ id: 's1' })]);
  });

  it('mergeConvTurns fills persisted steps onto step-less assistant turns only', () => {
    persistTurnState('c1', 'a1', [{ id: 'saved', status: 'completed' }], 9);
    const out = mergeConvTurns('c1', [
      user('q'),
      assistant({ id: 'a1' }), // no steps → gets the saved ones
    ]);
    expect(out[1].steps).toEqual([expect.objectContaining({ id: 'saved' })]);
  });

  it('mergeConvTurns never overwrites live steps', () => {
    persistTurnState('c1', 'a1', [{ id: 'saved', status: 'completed' }], 9);
    const out = mergeConvTurns('c1', [assistant({ id: 'a1', steps: [{ id: 'live' }] })]);
    expect(out[0].steps).toEqual([{ id: 'live' }]);
  });

  it('mergeConvTurns leaves an id-less assistant turn (still in flight) untouched', () => {
    persistTurnState('c1', 'a1', [{ id: 'saved', status: 'completed' }], 9);
    const out = mergeConvTurns('c1', [assistant()]);
    expect(out[0]).not.toHaveProperty('steps');
  });

  // The whole point of keying by id instead of a counted position: this
  // page has no idea an earlier page exists, but the lookup still lands on
  // the right turn because the key never depended on how much history is
  // loaded.
  it('mergeConvTurns restores the correct steps by id when only a partial page is loaded', () => {
    persistTurnState('c1', 'a1', [{ id: 'old-turn-steps' }], 1);
    persistTurnState('c1', 'a99', [{ id: 'recent-turn-steps' }], 99);
    const partialPage = [user('q2'), assistant({ id: 'a99' })];
    const out = mergeConvTurns('c1', partialPage);
    expect(out[1].steps).toEqual([expect.objectContaining({ id: 'recent-turn-steps' })]);
  });

  it('removeConvTurnsFor drops sidecar entries for the given ids and leaves the rest', () => {
    persistTurnState('c1', 'a1', [{ id: 'keep' }], 1);
    persistTurnState('c1', 'a2', [{ id: 'drop' }], 2);
    removeConvTurnsFor('c1', ['a2', 'a3-not-present']);
    const map = readConvTurns('c1');
    expect(map).toEqual({ a1: { steps: [expect.objectContaining({ id: 'keep' })], startedAt: 1 } });
  });

  it('removeConvTurnsFor tolerates a missing cid or an empty/missing id set', () => {
    persistTurnState('c1', 'a1', [{ id: 'keep' }], 1);
    removeConvTurnsFor(null, ['a1']);
    removeConvTurnsFor('c1', []);
    removeConvTurnsFor('c1', undefined);
    expect(readConvTurns('c1')['a1'].steps).toEqual([expect.objectContaining({ id: 'keep' })]);
  });

  it('clears the old artifact-only sidecar rather than promoting unreadable keys', () => {
    // Its keys were assistant turn indices, which nothing reads since the
    // rekey and which cannot be translated back to message ids.
    localStorage.setItem('anton:conv-artifacts:c1', JSON.stringify({ 0: [{ id: 'art' }] }));
    dropLegacyIndexKeyedSidecar('c1');
    expect(localStorage.getItem('anton:conv-artifacts:c1')).toBeNull();
    expect(readConvTurns('c1')).toBeNull();
  });

  it('prunes turn-index keys from the step sidecar and keeps id-keyed ones', () => {
    localStorage.setItem('anton:conv-turns:c1', JSON.stringify({
      0: { steps: [{ id: 'stale' }], startedAt: 1 },
      12: { steps: [{ id: 'also-stale' }], startedAt: 2 },
      'a1b2c3': { steps: [{ id: 'keep' }], startedAt: 3 },
    }));
    dropLegacyIndexKeyedSidecar('c1');
    expect(Object.keys(readConvTurns('c1'))).toEqual(['a1b2c3']);
  });

  it('persistTurnState keeps what a ToolProgress row needs (ENG-2981)', () => {
    persistTurnState('c1', 'a1', [{
      id: 'step-2', label: 'Writing the page (step 3 of 4)', badge: 'ToolProgress', icon: 'code',
      status: 'completed', startedAt: 1, completedAt: 2, data: null,
      _isScratchpad: false, _isToolCall: false, _scratchpadTabId: 'tc_1',
    }], 1);
    expect(readConvTurns('c1').a1.steps[0]).toMatchObject({
      label: 'Writing the page (step 3 of 4)', badge: 'ToolProgress', _scratchpadTabId: 'tc_1',
    });
  });
});

const ASK = {
  type: 'response.ask_user',
  question_id: 'ask:1',
  prompt: 'Which database?',
  select: 'one',
  options: [{ value: 'pg', label: 'postgres' }],
};

describe('reduceServerEvents', () => {
  it('returns null for an empty log', () => {
    expect(reduceServerEvents([])).toBeNull();
    expect(reduceServerEvents(null)).toBeNull();
  });

  it('replays events into steps and a terminal done status', () => {
    const reduced = reduceServerEvents([ASK, { type: 'response.completed' }], 100);
    expect(reduced.status).toBe('done');
    expect(reduced.steps.length).toBeGreaterThan(0);
  });

  it('replays a generate_artifact run with rows placed after the accepting question (ENG-2981)', () => {
    // Trimmed from a recorded run (~/.cowork/streams/04da1410-…/turn_000000.jsonl),
    // with the step lines the old server throttle used to drop put back.
    const progress = (content, at_ms, extra = {}) => ({
      type: 'response.in_progress',
      thought_role: 'thought.tool_call.progress',
      tool_use_id: 'tc_1',
      content,
      at_ms,
      ...extra,
    });
    const reduced = reduceServerEvents([
      { type: 'response.created', response: { id: 'r1' }, at_ms: 1000 },
      progress('Gathering what the artifact needs', 1100, { tool_name: 'generate_artifact' }),
      progress('Preparing a short brief for you', 5000),
      { type: 'response.ask_user', question_id: 'q1', prompt: 'Brief', options: [{ value: 'accept', label: 'Accept' }], at_ms: 8000 },
      { type: 'response.ask_user_answered', question_id: 'q1', status: 'answered', values: ['accept'], at_ms: 20000 },
      progress('Writing down the agreed requirements (step 1 of 4)', 20001),
      progress('Writing the technical specification (step 2 of 4)', 24000),
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1', ok: true, at_ms: 50000 },
      { type: 'response.completed', at_ms: 55000 },
    ], 1000);

    expect(reduced.status).toBe('done');
    expect(reduced.steps.map((s) => (s.badge === 'AskUser' ? 'QUESTION' : s.label))).toEqual([
      'generate_artifact',
      'Gathering what the artifact needs',
      'Preparing a short brief for you',
      'QUESTION',
      'Writing down the agreed requirements (step 1 of 4)',
      'Writing the technical specification (step 2 of 4)',
    ]);
    expect(reduced.steps.find((s) => s.label === 'Preparing a short brief for you').completedAt).toBe(8000);
    expect(reduced.steps.every((s) => s.status === 'completed')).toBe(true);
  });
});

describe('failedEventMeta', () => {
  it('is null when no response.failed is present', () => {
    expect(failedEventMeta([ASK])).toBeNull();
  });

  it('extracts the last failure with its retry hints', () => {
    const meta = failedEventMeta([
      { type: 'response.failed', code: 'rate_limited', error: 'Too many requests', reconnectable: false, retry_after: 30 },
    ]);
    expect(meta).toMatchObject({
      code: 'rate_limited',
      message: 'Too many requests',
      reconnectable: false,
      retryAfter: 30,
      resetAt: null,
    });
  });

  it("extracts a budget stop's scope, and null when an older server sends none", () => {
    const meta = failedEventMeta([
      { type: 'response.failed', code: 'budget_exceeded', error: 'x', budget_scope: 'api_key', budget_period: 'month', budget_model: 'haiku-4-5' },
    ]);
    expect(meta.budgetScope).toBe('api_key');
    expect(meta.budgetModel).toBe('haiku-4-5');
    expect(meta.budgetPeriod).toBe('month');
    const bare = failedEventMeta([{ type: 'response.failed', code: 'budget_exceeded', error: 'x' }]);
    expect(bare.budgetScope).toBeNull();
    expect(bare.budgetPeriod).toBeNull();
    expect(bare.budgetModel).toBeNull();
  });

  it('extracts the request id so a generic failure stays traceable', () => {
    const meta = failedEventMeta([
      { type: 'response.failed', code: 'anton_error', error: 'An unexpected error occurred.', request_id: 'corr-abc' },
    ]);
    expect(meta.requestId).toBe('corr-abc');
  });
});

describe('hydrateMessagesFromServerEvents', () => {
  it('passes through messages that carry no events', () => {
    const msgs = [user('q'), assistant()];
    expect(hydrateMessagesFromServerEvents(msgs)).toEqual(msgs);
  });

  it('reduces an events sidecar into steps, marks the turn complete, and drops raw events', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', content: '', events: [ASK, { type: 'response.completed' }] },
    ]);
    expect(out[0]).not.toHaveProperty('events');
    expect(out[0]._turnComplete).toBe(true);
    expect(out[0].steps.length).toBeGreaterThan(0);
  });

  it('keeps when the turn ended, so a page of older messages shows the time it showed live', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', content: 'Done', events: [
        { type: 'response.created', response: { id: 'r1' }, at_ms: 1000 },
        { ...ASK, at_ms: 2000 },
        { type: 'response.completed', at_ms: 81000 },
      ] },
    ]);
    expect(out[0]).toMatchObject({ startedAt: 1000, endedAt: 81000 });
  });

  it('appends a plain error bubble after a non-config failure', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', content: '', events: [{ type: 'response.failed', code: 'rate_limited', error: 'Too many requests' }] },
    ]);
    const err = out.find((m) => m.role === 'error');
    expect(err).toMatchObject({ content: 'Too many requests', code: 'rate_limited' });
  });

  it('carries the request id onto the error bubble', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', content: '', events: [{ type: 'response.failed', code: 'anton_error', error: 'An unexpected error occurred.', request_id: 'corr-abc' }] },
    ]);
    const err = out.find((m) => m.role === 'error');
    expect(err.requestId).toBe('corr-abc');
  });

  it('carries the plan stop fields onto a reloaded error bubble (ENG-4707)', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', content: '', events: [{ type: 'response.failed', code: 'model_not_in_tier', error: 'x', required_tier: 'pro', balance_use: 'off' }] },
    ]);
    expect(out.find((m) => m.role === 'error')).toMatchObject({ requiredTier: 'pro', balanceUse: 'off', allowanceWindow: null });
  });

  it('appends a provider_required bubble after a config failure', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', content: '', events: [{ type: 'response.failed', code: 'config_required', error: 'Configure ANTON_API_KEY' }] },
    ]);
    expect(out.some((m) => m.role === 'provider_required')).toBe(true);
  });

  /* A stall and a Stop both keep the partial answer. The server saves a stall
   * with a `stalled` failure event and a Stop with `response.cancelled`
   * (older servers saved no terminal at all), so only the stall reloads with
   * an error row. */
  it('reloads a saved stall as a stalled error row after the partial answer', () => {
    const out = hydrateMessagesFromServerEvents([
      user('q'),
      {
        role: 'assistant',
        content: 'Partial answer',
        events: [
          { type: 'response.created', response: { id: 'r1' } },
          { type: 'response.output_text.delta', delta: 'Partial answer' },
          { type: 'response.failed', code: 'stalled', error: 'The response stalled and was ended. Please try sending again.', request_id: 'corr-1' },
        ],
      },
    ]);
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'error']);
    expect(out[1].content).toBe('Partial answer');
    expect(out[2]).toMatchObject({ code: 'stalled', requestId: 'corr-1' });
  });

  it('reloads a Stop as the partial answer with no error row', () => {
    const out = hydrateMessagesFromServerEvents([
      user('q'),
      {
        role: 'assistant',
        content: 'Partial answer',
        events: [
          { type: 'response.created', response: { id: 'r1' } },
          { type: 'response.output_text.delta', delta: 'Partial answer' },
        ],
      },
    ]);
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(out[1].content).toBe('Partial answer');
  });

  // ENG-4345: the saved Stop marks the turn stopped and ends its time there.
  it('reloads a saved Stop as stopped, ended when it was stopped', () => {
    const out = hydrateMessagesFromServerEvents([
      user('q'),
      {
        role: 'assistant',
        content: 'Partial answer',
        events: [
          { type: 'response.created', response: { id: 'r1' }, at_ms: 1000 },
          { ...ASK, at_ms: 2000 },
          { type: 'response.output_text.delta', delta: 'Partial answer', at_ms: 3000 },
          { type: 'response.cancelled', at_ms: 9000 },
        ],
      },
    ]);
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(out[1]).toMatchObject({
      content: 'Partial answer',
      incompleteReason: 'user_stopped',
      _turnComplete: true,
      startedAt: 1000,
      endedAt: 9000,
    });
  });
});

describe('applySessionMessages', () => {
  beforeEach(() => localStorage.clear());

  it('hydrates, merges the sidecar, and reconciles in one pass', () => {
    persistTurnState('c1', 'a1', [{ id: 'saved', status: 'completed' }], 9);
    const out = applySessionMessages('c1', [user('q'), assistant({ id: 'a1' })], { isLive: false });
    // sidecar steps merged onto the step-less assistant turn
    expect(out.find((m) => m.role === 'assistant').steps).toEqual([expect.objectContaining({ id: 'saved' })]);
  });

  it('skips the local sidecar merge when asked', () => {
    persistTurnState('c1', 'a1', [{ id: 'saved', status: 'completed' }], 9);
    const out = applySessionMessages('c1', [assistant({ id: 'a1' })], { skipLocalSidecar: true });
    expect(out[0]).not.toHaveProperty('steps');
  });
});

/* The event as the server saves it, and the parsed copy a turn keeps. */
const STEP = { tool_use_id: 'toolu_01', kind: 'file', label: 'stock.csv', path: 'stock.csv', url: null, queries: [], requests: [] };
const FIGURE_LIST = [
  { start: 9, end: 12, text: '250', origin: 'step', sources: [{ tool_use_id: 'toolu_01', page: null }] },
  { start: 30, end: 33, text: '$30', origin: 'none', sources: [] },
];
const FIGURE_EVENT = { type: 'response.figure_sources', item_id: 'msg-1', project_id: 'proj-1', steps: [STEP], figures: FIGURE_LIST };
const FIGURES = { project_id: 'proj-1', steps: [{ ...STEP, attachment_id: null }], figures: FIGURE_LIST };

describe('figure sources on reload', () => {
  beforeEach(() => localStorage.clear());

  it('reduceServerEvents replays them', () => {
    expect(reduceServerEvents([FIGURE_EVENT, { type: 'response.completed' }]).figureSources).toEqual(FIGURES);
    expect(reduceServerEvents([{ type: 'response.completed' }]).figureSources).toBeNull();
  });

  it('hydrateMessagesFromServerEvents puts them on the assistant turn', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', id: 'a1', content: 'You have 250 units; last year $30.', events: [FIGURE_EVENT, { type: 'response.completed' }] },
    ]);
    expect(out[0].figureSources).toEqual(FIGURES);
  });

  it('hydrateMessagesFromServerEvents adds no field when the turn sent none', () => {
    const out = hydrateMessagesFromServerEvents([
      { role: 'assistant', id: 'a1', content: 'hi', events: [{ type: 'response.completed' }] },
    ]);
    expect(out[0]).not.toHaveProperty('figureSources');
  });

  /* The server replays a turn's figure sources with its saved events. A live
     turn's copy indexes the live message, which can lack narration the saved
     answer keeps, so browser storage never holds one. */
  it('persistTurnState saves no figure sources', () => {
    persistTurnState('c1', 'a1', [{ id: 'step-1', status: 'completed', _isScratchpad: true, _toolUseId: 'toolu_01' }], 5, FIGURES);
    const saved = readConvTurns('c1').a1;
    expect(saved).toEqual({ steps: [expect.objectContaining({ id: 'step-1' })], startedAt: 5 });
    expect(saved.steps[0]).not.toHaveProperty('_toolUseId');
  });

  it('mergeConvTurns puts no figure sources from browser storage on a turn', () => {
    writeConvTurns('c1', { a1: { steps: [{ id: 'saved' }], startedAt: 5, figureSources: FIGURES } });
    const [out] = mergeConvTurns('c1', [assistant({ id: 'a1' })]);
    expect(out.steps).toEqual([{ id: 'saved' }]);
    expect(out).not.toHaveProperty('figureSources');
  });
});
