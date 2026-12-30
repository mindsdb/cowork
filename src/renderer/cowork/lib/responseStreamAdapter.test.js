import { describe, it, expect } from 'vitest';
import { STAND_IN_PHRASES, answerBody, initialStreamState, liveTurnEndedAt, looksLikeAnswer, reduceStream, reduceAll, standInPhrase, stepDisplayLabel, truncateLabel, visibleFirstTake } from './responseStreamAdapter';

const ASK = {
  type: 'response.ask_user',
  question_id: 'ask:1',
  prompt: 'Which database?',
  select: 'one',
  allow_custom: true,
  timeout_s: 300,
  options: [
    { value: 'pg', label: 'postgres', detail: 'primary' },
    { value: 'my', label: 'mysql', detail: '' },
  ],
};

const ANSWERED = {
  type: 'response.ask_user_answered',
  question_id: 'ask:1',
  status: 'answered',
  values: ['pg'],
  text: '',
};

const question = (state) => state.steps.find((s) => s.badge === 'AskUser');

describe('responseStreamAdapter — ask_user', () => {
  it('creates a badged step carrying the whole question', () => {
    const state = reduceStream(initialStreamState(), ASK);
    const step = question(state);
    expect(step).toBeTruthy();
    expect(step.badge).toBe('AskUser');
    // Fixed label: the prompt can be a long markdown brief, and the label is
    // shown as one truncated line in the ThinkingBlock header / step list.
    expect(step.label).toBe('Question for you');
    expect(step.status).toBe('in_progress');
    expect(step._questionKey).toBe('ask:1');
    expect(step.data.prompt).toBe('Which database?');
    expect(step.data.select).toBe('one');
    expect(step.data.allow_custom).toBe(true);
    expect(step.data.options.map((o) => o.value)).toEqual(['pg', 'my']);
    expect(step.data.answer).toBeNull();
  });

  /* The server's own stamp of when it held the question, never this tab's
     clock: the app approves a held browser step for the person only if it
     was held after they turned approvals off. */
  it('keeps when the server held the question, or null without a stamp', () => {
    expect(question(reduceStream(initialStreamState(), { ...ASK, at_ms: 1_700_000_000_123 })).data.held_at_ms).toBe(1_700_000_000_123);
    expect(question(reduceStream(initialStreamState(), ASK)).data.held_at_ms).toBeNull();
    expect(question(reduceStream(initialStreamState(), { ...ASK, at_ms: '1700000000123' })).data.held_at_ms).toBeNull();
  });

  it('is idempotent — a replayed duplicate does not add a second card', () => {
    const once = reduceStream(initialStreamState(), ASK);
    const twice = reduceStream(once, ASK);
    expect(twice.steps.filter((s) => s.badge === 'AskUser')).toHaveLength(1);
  });

  it('marks the question answered in place', () => {
    const state = reduceAll([ASK, ANSWERED]);
    const step = question(state);
    expect(state.steps.filter((s) => s.badge === 'AskUser')).toHaveLength(1);
    expect(step.status).toBe('completed');
    expect(step.data.answer).toEqual({ status: 'answered', values: ['pg'], text: '' });
  });

  it('records a skip as cancelled', () => {
    const state = reduceAll([ASK, { ...ANSWERED, status: 'cancelled', values: [] }]);
    expect(question(state).data.answer.status).toBe('cancelled');
  });

  it('replaying a finished exchange yields an answered card, never live buttons', () => {
    // This is the /tail-from-seq-0 case: the reducer runs over the whole
    // buffer, so an already-answered question must not come back clickable.
    let state = initialStreamState();
    for (const ev of [ASK, ANSWERED]) {
      state = reduceStream(state, ev, Date.now, { replay: true });
    }
    expect(question(state).status).toBe('completed');
    expect(question(state).data.answer.status).toBe('answered');
  });

  it('an answer for an unknown question is ignored rather than throwing', () => {
    const state = reduceStream(initialStreamState(), ANSWERED);
    expect(state.steps).toHaveLength(0);
  });

  it('drops an ask_user with no question_id', () => {
    // Every retirement path matches on question_id, so an id-less question
    // could never be deduped, answered, or timed out — it would sit at
    // `answer: null` forever and keep the composer redirected into a question
    // nobody can answer. Identity-preserving, like any other ignored event.
    const before = initialStreamState();
    expect(reduceStream(before, { ...ASK, question_id: '' })).toBe(before);
    expect(reduceStream(before, { ...ASK, question_id: undefined })).toBe(before);
  });

  it('leaves state untouched for an unknown event type', () => {
    // Documents the silent-drop behaviour the server-side kill switch exists
    // to protect against.
    const before = initialStreamState();
    expect(reduceStream(before, { type: 'response.some_future_thing' })).toBe(before);
  });
});

describe('currentThought (ENG-1108 — live train of thought, not a step)', () => {
  const now = () => 1000;

  it('accumulates reasoning deltas into a single ephemeral burst, not a step', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'Considering ' },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'the options.' },
    ], initialStreamState(), now);

    expect(state.currentThought).toEqual({ text: 'Considering the options.', startedAt: 1000 });
    // Never becomes a persisted step.
    expect(state.steps).toEqual([]);
  });

  it('surfaces a rate-limit wait as a live line, not silence (ENG-1537)', () => {
    // anton pauses in-turn to wait out a velocity limit. Every OTHER ad-hoc
    // progress phase is discarded by this reducer as noise ("the live step
    // state is enough"), so without an explicit branch the notice was sent by
    // the server and thrown away here — leaving a silent 90s pause that is
    // indistinguishable from a hang.
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      {
        type: 'response.in_progress',
        thought_role: 'thought.progress',
        phase: 'rate_limited',
        message: 'waiting 30s before continuing',
      },
    ], initialStreamState(), now);

    expect(state.currentThought).toEqual({
      text: 'waiting 30s before continuing',
      startedAt: 1000,
    });
    // The turn is still alive and this is not an error state.
    expect(state.status).not.toBe('error');
    expect(state.errorCode).toBeNull();
    // Ephemeral, exactly like a reasoning burst — never a persisted step.
    expect(state.steps).toEqual([]);
  });

  it('still discards other ad-hoc progress phases as noise', () => {
    // Guard the narrowness of the branch above: it must not turn every phase
    // marker into a visible line.
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      {
        type: 'response.in_progress',
        thought_role: 'thought.progress',
        phase: 'reasoning_done',
        message: 'ignored',
      },
    ], initialStreamState(), now);
    expect(state.currentThought).toBeNull();
  });

  it('clears the burst once body text starts streaming', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'Thinking…' },
      { type: 'response.output_text.delta', delta: 'Here' },
    ], initialStreamState(), now);

    expect(state.currentThought).toBeNull();
    expect(state.bodyText).toBe('Here');
  });

  it('clears the burst when a tool call starts, and a later burst starts fresh (no leak from the earlier one)', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'First thought.' },
      { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'a' },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'Second thought.' },
    ], initialStreamState(), now);

    // Only the second burst survives — no trailing text from the first.
    expect(state.currentThought).toEqual({ text: 'Second thought.', startedAt: 1000 });
    // The tool call is a real step; reasoning never is.
    expect(state.steps).toHaveLength(1);
    expect(state.steps[0]._isScratchpad).toBe(true);
  });

  it('clears the burst when a tool call starts', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'thinking', content: 'Deciding…' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.start', content: 'search', tool_use_id: 'a' },
    ], initialStreamState(), now);

    expect(state.currentThought).toBeNull();
  });

  it('clears the burst on response.completed', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'Wrapping up.' },
      { type: 'response.completed' },
    ], initialStreamState(), now);

    expect(state.currentThought).toBeNull();
    expect(state.status).toBe('done');
  });

  it('ends a turn that ran on screen no earlier than its terminal event arrived', () => {
    // The live counter read 1m 22s when the event, stamped at 1m 20s, arrived
    // two seconds late; the finished time must not drop below it.
    expect(liveTurnEndedAt(81000, 83000)).toBe(83000);
    expect(liveTurnEndedAt(81000, 80000)).toBe(81000);
    expect(liveTurnEndedAt(null, 83000)).toBe(83000);
  });

  it('ends a turn at its server stamp when the stream dropped and the end arrived minutes late', () => {
    // A deploy cut a scheduled run at 2m 37s; this screen reconnected and
    // heard the end at 5m 50s. The server's stamp is the turn's end.
    const started = 0;
    const ended = started + 157_000;
    expect(liveTurnEndedAt(ended, started + 350_000)).toBe(ended);
    // Ten seconds late is still a slow event, not an outage.
    expect(liveTurnEndedAt(ended, ended + 10_000)).toBe(ended + 10_000);
  });

  it('records when the turn ended, off the terminal event', () => {
    const done = reduceAll([
      { type: 'response.created', response: { id: 'r1' }, at_ms: 1000 },
      { type: 'response.completed', at_ms: 81000 },
    ], initialStreamState(), now);
    expect(done).toMatchObject({ startedAt: 1000, endedAt: 81000 });
    const failed = reduceAll([
      { type: 'response.created', response: { id: 'r1' }, at_ms: 1000 },
      { type: 'response.failed', at_ms: 5000 },
    ], initialStreamState(), now);
    expect(failed.endedAt).toBe(5000);
  });

  it('clears the burst on response.failed', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'Uh oh.' },
      { type: 'response.failed', error: 'boom' },
    ], initialStreamState(), now);

    expect(state.currentThought).toBeNull();
    expect(state.status).toBe('error');
  });

  it('ignores empty reasoning content without starting a burst', () => {
    const state = reduceStream(initialStreamState(), {
      type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: '',
    }, now);
    expect(state.currentThought).toBeNull();
  });
});

describe('model_wait: the still-working line while a model call is silent', () => {
  const now = () => 1000;
  const tick = (message, at_ms) => ({
    type: 'response.in_progress',
    thought_role: 'thought.progress',
    phase: 'model_wait',
    message,
    content: `Still working: ${message}`,
    eta_seconds: 60,
    at_ms,
  });
  const reasoning = (content, at_ms) => ({
    type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content, at_ms,
  });
  const waiting = { text: 'Waiting for the model (1m 0s)', startedAt: 100, kind: 'model_wait' };

  it('shows the server\'s message as a live line and adds no step', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      tick('Waiting for the model (1m 0s)', 100),
    ], initialStreamState(), now);

    expect(state.currentThought).toEqual(waiting);
    expect(state.steps).toEqual([]);
    expect(state.status).not.toBe('error');
  });

  it('falls back to a generic line when the frame has no message', () => {
    const state = reduceStream(initialStreamState(), { ...tick('', 100), message: undefined }, now);
    expect(state.currentThought).toEqual({ text: 'Waiting for the model', startedAt: 100, kind: 'model_wait' });
  });

  it('replaces the line on the next tick instead of appending to it', () => {
    const state = reduceAll([
      tick('Waiting for the model (1m 0s)', 100),
      tick('The model is still writing (1m 20s)', 120),
    ], initialStreamState(), now);

    expect(state.currentThought).toEqual({
      text: 'The model is still writing (1m 20s)', startedAt: 120, kind: 'model_wait',
    });
  });

  it('shows the line during a tool call\'s arguments after narration already streamed', () => {
    /* The wire order of a non-scratchpad tool: narration, then the
     * formatter's phase-less tool-start progress, then nothing but ticks while
     * the arguments stream. The tick is the only live sign of work there. */
    const state = reduceAll([
      { type: 'response.output_text.delta', delta: 'Building the deck.' },
      { type: 'response.in_progress', thought_role: 'thought.progress', content: 'generate_artifact', at_ms: 110 },
      tick('The model is still writing (1m 0s)', 120),
    ], initialStreamState(), now);

    expect(state.currentThought).toEqual({
      text: 'The model is still writing (1m 0s)', startedAt: 120, kind: 'model_wait',
    });
    expect(state.bodyText).toBe('Building the deck.');
    expect(state.status).toBe('streaming');
  });

  it('a later reasoning delta replaces the line instead of appending to it', () => {
    const afterTick = reduceStream(initialStreamState(), tick('Waiting for the model (1m 0s)', 100), now);
    expect(afterTick.currentThought).toEqual(waiting);

    const state = reduceAll([reasoning('Comparing ', 200), reasoning('the options.', 210)], afterTick, now);
    expect(state.currentThought).toEqual({ text: 'Comparing the options.', startedAt: 200 });
  });

  /* The tool call start, tool progress and scratchpad start cases pin
   * clearing those branches already did (reclassifyPreambleOnToolStart);
   * the other cases fail without the model-wait clear rule. */
  it.each([
    ['a tool call start', { thought_role: 'thought.tool_call.start', content: 'search', tool_use_id: 'a' }],
    ['a tool progress line', { thought_role: 'thought.tool_call.progress', tool_use_id: 'a', tool_name: 'generate_artifact', content: 'Writing the page' }],
    ['a scratchpad start', { thought_role: 'thought.scratchpad.start', tool_use_id: 'a' }],
    ['a scratchpad result', { thought_role: 'thought.scratchpad.result', tool_use_id: 'a', content: '{}' }],
    ['a context compaction notice', { thought_role: 'thought.context_compacted', content: 'Compacted' }],
    ['another progress phase', { thought_role: 'thought.progress', phase: 'reasoning_start' }],
  ])('%s clears the line', (_name, frame) => {
    const afterTick = reduceStream(initialStreamState(), tick('Waiting for the model (1m 0s)', 100), now);
    expect(afterTick.currentThought).toEqual(waiting);

    const state = reduceStream(afterTick, { type: 'response.in_progress', at_ms: 200, ...frame }, now);
    expect(state.currentThought).toBeNull();
  });

  it.each([
    ['answer text', { type: 'response.output_text.delta', delta: 'Here' }],
    ['response.completed', { type: 'response.completed' }],
    ['response.failed', { type: 'response.failed', error: 'boom', code: 'model_timeout' }],
  ])('%s clears the line', (_name, frame) => {
    const afterTick = reduceStream(initialStreamState(), tick('Waiting for the model (1m 0s)', 100), now);
    expect(afterTick.currentThought).toEqual(waiting);

    expect(reduceStream(afterTick, frame, now).currentThought).toBeNull();
  });

  it('an ask_user question clears the line, and its answer leaves it cleared', () => {
    const afterTick = reduceAll([
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'a', tool_name: 'generate_artifact', content: 'Preparing a short brief', at_ms: 50 },
      tick('Waiting for the model (40s)', 100),
    ], initialStreamState(), now);
    expect(afterTick.currentThought).toEqual({ text: 'Waiting for the model (40s)', startedAt: 100, kind: 'model_wait' });

    const asked = reduceStream(afterTick, {
      type: 'response.ask_user', question_id: 'q1', prompt: 'Which one?', options: ['A', 'B'], at_ms: 200,
    }, now);
    expect(asked.currentThought).toBeNull();
    expect(asked.steps.at(-1)).toMatchObject({ badge: 'AskUser', status: 'in_progress' });

    const answered = reduceStream(asked, {
      type: 'response.ask_user_answered', question_id: 'q1', status: 'answered', values: ['A'], at_ms: 300,
    }, now);
    expect(answered.currentThought).toBeNull();
  });

  it('leaves a reasoning burst alone when another progress phase arrives', () => {
    const state = reduceAll([
      reasoning('Thinking it through.', 100),
      { type: 'response.in_progress', thought_role: 'thought.progress', phase: 'reasoning_start', at_ms: 200 },
    ], initialStreamState(), now);

    expect(state.currentThought).toEqual({ text: 'Thinking it through.', startedAt: 100 });
  });
});

describe('narration becomes steps, the answer area switches once (ENG-1108, ENG-3554)', () => {
  const now = () => 1000;
  const created = (harness = 'anton') => ({ type: 'response.created', response: { id: 'r1' }, harness });
  const text = (delta) => ({ type: 'response.output_text.delta', delta });
  const take = (delta) => ({ type: 'response.first_take.delta', delta });
  const toolStart = { type: 'response.in_progress', thought_role: 'thought.tool_call.start', content: 'search', tool_use_id: 'a' };
  const padStart = { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'a' };
  const notes = (state) => state.steps.filter((s) => s.badge === 'Note');

  it('streams narration as a live Note step, never into the answer, and keeps the first take', () => {
    const state = reduceAll([created(), take('Looking into your sales.'), text('Let me check '), text('the sheet.')], initialStreamState(), now);
    expect(answerBody(state)).toBe('');
    expect(notes(state)).toEqual([expect.objectContaining({ label: 'Let me check the sheet.', status: 'in_progress' })]);
    expect(visibleFirstTake(state.firstTake)?.text).toBe('Looking into your sales.');
  });

  it('keeps the narration as a finished Note before the tool step when a tool starts', () => {
    const state = reduceAll([created(), text("Let me verify SpaceX's status first."), padStart], initialStreamState(), now);
    expect(state.bodyText).toBe('');
    expect(state.currentThought).toBeNull();
    expect(state.steps.map((s) => s.badge || (s._isScratchpad ? 'pad' : '?'))).toEqual(['Note', 'Script']);
    expect(state.steps[0]).toEqual(expect.objectContaining({ label: "Let me verify SpaceX's status first.", status: 'completed' }));
  });

  it('switches the answer area once: first take until the final answer, which replaces it', () => {
    const seen = [];
    let state = initialStreamState();
    for (const ev of [
      created(), take('On it.'), { type: 'response.first_take.done' },
      text('First, let me check.'), toolStart,
      text('Here is '), text('the real answer.'), { type: 'response.completed' },
    ]) {
      state = reduceStream(state, ev, now);
      seen.push(answerBody(state) ? 'answer' : visibleFirstTake(state.firstTake) ? 'take' : 'empty');
    }
    // Never back to empty or to the take once the answer shows, and the take
    // never gives way to narration.
    expect(seen).toEqual(['empty', 'take', 'take', 'take', 'take', 'take', 'take', 'answer']);
    expect(state.bodyText).toBe('Here is the real answer.');
    expect(notes(state).map((n) => n.label)).toEqual(['First, let me check.']);
  });

  it('takes text for the answer as soon as it is plainly one, so the answer still streams', () => {
    const state = reduceAll([created(), take('On it.'), text('Here is what I found:\n\n- Revenue rose')], initialStreamState(), now);
    expect(answerBody(state)).toBe('Here is what I found:\n\n- Revenue rose');
    expect(notes(state)).toEqual([]);
    expect(visibleFirstTake(state.firstTake)).toBeNull();
  });

  it('looksLikeAnswer tells a one-line note from an answer', () => {
    expect(looksLikeAnswer('Let me check the sheet first.')).toBe(false);
    expect(looksLikeAnswer('a'.repeat(300))).toBe(true);
    for (const t of ['One.\n\nTwo.', '# Title', '- item', '1. step', '| a | b |', '```js', '> quote']) {
      expect(looksLikeAnswer(t)).toBe(true);
    }
  });

  it("streams the gate's own answer straight into the answer", () => {
    const state = reduceAll([created('cowork-direct'), text('Hi!')], initialStreamState(), now);
    expect(answerBody(state)).toBe('Hi!');
    expect(notes(state)).toEqual([]);
  });

  it('turns a long narration back into a Note when a tool follows it', () => {
    const long = `Let me look at ${'x'.repeat(300)}`;
    const state = reduceAll([created(), text(long), toolStart], initialStreamState(), now);
    expect(answerBody(state)).toBe('');
    expect(notes(state)).toEqual([expect.objectContaining({ label: long, status: 'completed' })]);
  });

  it('a short final answer becomes the answer when the turn completes', () => {
    const state = reduceAll([created(), take('On it.'), text('Done: 42.'), { type: 'response.completed' }], initialStreamState(), now);
    expect(answerBody(state)).toBe('Done: 42.');
    expect(notes(state)).toEqual([]);
    expect(visibleFirstTake(state.firstTake)).toBeNull();
  });

  it("a forced continuation's replacement streams as the answer", () => {
    const state = reduceAll([created(), text('Short.'), { type: 'response.answer_reset' }, text('Better.')], initialStreamState(), now);
    expect(answerBody(state)).toBe('Better.');
  });

  it('a tool announced by progress markers ends the round too (create_artifact, in-process)', () => {
    // The event order of a real desktop turn: narration, create_artifact
    // announced through progress markers, the next round's narration (led by
    // the server's round break), a scratchpad, then the answer.
    const progress = (extra) => ({ type: 'response.in_progress', thought_role: 'thought.progress', ...extra });
    const seen = [];
    let state = initialStreamState();
    for (const ev of [
      created(), take("I'll build that hybrid game for you."),
      text("I'll create a hybrid game combining tic-tac-toe and Tetris mechanics. Let me register the artifact and build it."),
      progress({ content: 'create_artifact', tool_use_id: 'toolu_1' }),
      progress({ content: '{"name": "Hybrid"}', tool_use_id: 'toolu_1' }),
      progress({ content: 'tool_start: create_artifact', phase: 'tool_start', message: 'create_artifact', tool_use_id: '' }),
      progress({ content: 'reasoning_done', phase: 'reasoning_done', tool_use_id: '' }),
      text("\n\nNow I'll build the game and write it to the artifact folder:"),
      padStart,
      text("\n\nPerfect! I've created the game.\n\n## How it works"),
      { type: 'response.completed' },
    ]) {
      state = reduceStream(state, ev, now);
      seen.push(answerBody(state) ? 'answer' : visibleFirstTake(state.firstTake) ? 'take' : 'empty');
    }
    // The take holds until the answer, which replaces it once.
    expect(seen.slice(1)).toEqual(['take', 'take', 'take', 'take', 'take', 'take', 'take', 'take', 'answer', 'answer']);
    expect(notes(state).map((n) => n.label)).toEqual([
      "I'll create a hybrid game combining tic-tac-toe and Tetris mechanics. Let me register the artifact and build it.",
      "Now I'll build the game and write it to the artifact folder:",
    ]);
    expect(answerBody(state).trim()).toBe("Perfect! I've created the game.\n\n## How it works");
  });

  it("shows a stand-in for Anton's opening line while the first take is on screen", () => {
    const state = reduceAll([
      { ...created(), response: { id: 'resp_42' } }, take('Building your solar system.'),
      text("I'll create an interactive solar system."), padStart,
      text("Now I'll add the orbits."), toolStart,
    ], initialStreamState(), now);
    const [opening, later] = notes(state);
    // The opening line keeps its own text; it just shows a stand-in phrase.
    expect(opening.label).toBe("I'll create an interactive solar system.");
    expect(STAND_IN_PHRASES).toContain(opening.standIn);
    expect(opening.standIn).toBe(standInPhrase('resp_42'));
    expect(stepDisplayLabel(opening)).toBe(opening.standIn);
    // Later narration is shown as written.
    expect(later.standIn).toBeUndefined();
    expect(stepDisplayLabel(later)).toBe("Now I'll add the orbits.");
  });

  it('keeps the opening line as written when no first take is showing', () => {
    const noTake = reduceAll([created(), text("I'll create the game."), padStart], initialStreamState(), now);
    expect(notes(noTake)[0].standIn).toBeUndefined();
    // A reload replays saved events, which never include the take.
    const replayed = [created(), take('On it.'), text("I'll create the game."), padStart]
      .filter((e) => !e.type.startsWith('response.first_take'))
      .reduce((s, e) => reduceStream(s, e, now, { replay: true }), initialStreamState());
    expect(notes(replayed)[0].standIn).toBeUndefined();
  });

  it('has twenty distinct stand-in phrases, picked the same way every time', () => {
    expect(new Set(STAND_IN_PHRASES).size).toBe(20);
    expect(standInPhrase('a')).toBe(standInPhrase('a'));
    const picks = new Set(Array.from({ length: 200 }, (_, i) => standInPhrase(`resp_${i}`)));
    expect(picks.size).toBeGreaterThan(10);
  });

  it("keeps a long, two-paragraph opening narration a step and the first take on screen (Pac-Man turn)", () => {
    const opening = 'I\'ll build you a hybrid Pac-Man and Tetris game — a puzzle game where Tetris pieces fall down the screen, '
      + 'you rotate and place them strategically, and clearing rows makes "food pellets" appear that you collect with a '
      + 'moving Pac-Man character for bonus points.\n\nLet me start by registering the artifact and then building the game.';
    const progress = (extra) => ({ type: 'response.in_progress', thought_role: 'thought.progress', ...extra });
    const seen = [];
    let state = initialStreamState();
    for (const ev of [
      created(), take("I'll build that Pac-Man and Tetris hybrid."), text(opening),
      progress({ content: 'tool_start: create_artifact', phase: 'tool_start', tool_use_id: '' }),
      text("\n\nNow I'll build the game in the scratchpad and write it to the artifact folder."), padStart,
    ]) {
      state = reduceStream(state, ev, now);
      seen.push(answerBody(state) ? 'answer' : visibleFirstTake(state.firstTake) ? 'take' : 'empty');
    }
    expect(seen.slice(1)).toEqual(['take', 'take', 'take', 'take', 'take']);
    const [first, second] = notes(state);
    expect(first.label).toBe(opening);
    expect(STAND_IN_PHRASES).toContain(first.standIn);
    expect(second.standIn).toBeUndefined();
  });

  it('gives the first take back when text taken for the answer was narration after all', () => {
    const state = reduceAll([
      created(), take('On it.'), text('Here is the plan:\n- register the artifact\n- build the game'), padStart,
    ], initialStreamState(), now);
    expect(visibleFirstTake(state.firstTake)?.text).toBe('On it.');
    expect(answerBody(state)).toBe('');
    expect(notes(state)[0]).toEqual(expect.objectContaining({ status: 'completed' }));
    expect(STAND_IN_PHRASES).toContain(notes(state)[0].standIn);
  });

  it('after a tool, a paragraph or a few sentences already reads as the answer', () => {
    expect(looksLikeAnswer('Done.\n\nIt works.')).toBe(true);
    expect(looksLikeAnswer('Done.\n\nIt works.', { opening: true })).toBe(false);
    expect(looksLikeAnswer('x'.repeat(300), { opening: true })).toBe(false);
    expect(looksLikeAnswer('x'.repeat(900), { opening: true })).toBe(true);
    expect(looksLikeAnswer('## Result', { opening: true })).toBe(true);
  });

  it('seals the reasoning burst on a tool start when there is no narration (next burst starts fresh)', () => {
    const state = reduceAll([
      created(),
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'Planning.' },
      padStart,
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'New plan.' },
    ], initialStreamState(), now);
    expect(state.bodyText).toBe('');
    expect(notes(state)).toEqual([]);
    expect(state.currentThought).toEqual({ text: 'New plan.', startedAt: 1000 });
  });
});

describe('truncateLabel', () => {
  it('returns the last non-empty line of accumulated text', () => {
    expect(truncateLabel('First line.\nSecond line.\n\nThird line.')).toBe('Third line.');
  });

  it('falls back to a placeholder for empty text', () => {
    expect(truncateLabel('')).toBe('Reasoning…');
    expect(truncateLabel(null)).toBe('Reasoning…');
  });

  it('truncates a long line and appends an ellipsis', () => {
    const long = 'x'.repeat(120);
    const out = truncateLabel(long);
    expect(out).toBe('x'.repeat(77) + '…');
  });
});

describe('tool_call.progress / tool_call.end (ENG-763 stage 2 — generic tool progress display)', () => {
  const now = () => 1000;

  const toolSteps = (state) => state.steps.filter((s) => s._isToolCall);
  const rows = (state) => state.steps.filter((s) => s.badge === 'ToolProgress');

  it('creates a step lazily on the first progress event for a tool call', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      {
        type: 'response.in_progress',
        thought_role: 'thought.tool_call.progress',
        tool_use_id: 'tc_1',
        tool_name: 'streaming_probe',
        content: 'step 1',
      },
    ], initialStreamState(), now);

    expect(state.steps).toHaveLength(2); // parent tool step + one row
    const step = state.steps[0];
    expect(step._isToolCall).toBe(true);
    expect(step._toolUseId).toBe('tc_1');
    expect(step.status).toBe('in_progress');
    expect(step.data.one_line_description).toBe('step 1');
  });

  it('keeps one parent step and adds a row per line; the parent tracks the latest line', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', content: 'step 2' },
    ], initialStreamState(), now);

    expect(toolSteps(state)).toHaveLength(1);
    expect(toolSteps(state)[0].data.one_line_description).toBe('step 2');
    expect(rows(state).map((r) => r.label)).toEqual(['step 1', 'step 2']);
  });

  it('closes the step as completed on tool_call.end', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1', content: '' },
    ], initialStreamState(), now);

    expect(state.steps).toHaveLength(2);
    expect(state.steps.map((s) => s.status)).toEqual(['completed', 'completed']);
  });

  it('marks the step cellStatus "error" when tool_call.end carries ok: false', () => {
    // Without this, a failed tool call renders identically to a
    // successful one — tool_done/tool_call.end fires unconditionally by
    // design, so "it closed" was the only signal the UI had (anton PR
    // #304 review).
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1', ok: false },
    ], initialStreamState(), now);

    expect(state.steps[0].status).toBe('completed');
    expect(state.steps[0].cellStatus).toBe('error');
  });

  it('leaves cellStatus unset when tool_call.end has no ok field or ok: true', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1' },
    ], initialStreamState(), now);

    expect(state.steps[0].cellStatus).toBeUndefined();

    const state2 = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_2', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_2', ok: true },
    ], initialStreamState(), now);

    expect(state2.steps[0].cellStatus).toBeUndefined();
  });

  it('sets executionDurationMs from eta_seconds on tool_call.end', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1', eta_seconds: 1.5 },
    ], initialStreamState(), now);

    expect(state.steps[0].executionDurationMs).toBe(1500);
  });

  it('leaves executionDurationMs unset when tool_call.end has no eta_seconds', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1' },
    ], initialStreamState(), now);

    expect(state.steps[0].executionDurationMs).toBeUndefined();
  });

  it('does not touch any step when tool_call.end arrives with no matching tool-call step', () => {
    // e.g. the tool's only progress event was lost — the step was never
    // created, so tool_call.end must be a strict no-op, not a patch of
    // "the last in-progress step" (which could be an unrelated scratchpad
    // cell running concurrently in the same turn).
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'sp_1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_never_seen', content: 'ignored' },
    ], initialStreamState(), now);

    expect(state.steps).toHaveLength(1);
    expect(state.steps[0]._isScratchpad).toBe(true);
    expect(state.steps[0].status).toBe('in_progress'); // untouched, not silently closed
  });

  it('no-ops on tool_call.end with a missing tool_use_id', () => {
    const state = reduceStream(initialStreamState(), {
      type: 'response.in_progress', thought_role: 'thought.tool_call.end', content: 'ignored',
    }, now);
    expect(state.steps).toEqual([]);
  });

  it('correlates two concurrent tool calls independently', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'web_search', content: 'searching' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_2', tool_name: 'streaming_probe', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1' },
    ], initialStreamState(), now);

    expect(toolSteps(state)).toHaveLength(2);
    const [a, b] = toolSteps(state);
    expect(a._toolUseId).toBe('tc_1');
    expect(a.status).toBe('completed');
    expect(b._toolUseId).toBe('tc_2');
    expect(b.status).toBe('in_progress');
    expect(b.data.one_line_description).toBe('step 1');
    // tc_1's end closes tc_1's row only.
    expect(rows(state).map((r) => [r._scratchpadTabId, r.status])).toEqual([
      ['tc_1', 'completed'],
      ['tc_2', 'in_progress'],
    ]);
  });

  it('gives each tool call its own _scratchpadTabId instead of sharing null', () => {
    // ScratchpadModal groups cells by _scratchpadTabId — if every
    // tool-call step shared the same value (null), three unrelated
    // test_tool invocations would collapse into one synthetic pad and
    // render as "step 1/3", "step 2/3", "step 3/3" as if they were
    // sequential steps of a single execution, instead of three
    // independent invocations (found via manual verification, ENG-763
    // stage 2).
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_1', tool_name: 'test_tool', content: 'step 1' },
      { type: 'response.in_progress', thought_role: 'thought.tool_call.progress', tool_use_id: 'tc_2', tool_name: 'test_tool', content: 'step 1' },
    ], initialStreamState(), now);

    const tools = toolSteps(state);
    expect(tools).toHaveLength(2);
    expect(tools[0]._scratchpadTabId).toBe('tc_1');
    expect(tools[1]._scratchpadTabId).toBe('tc_2');
    expect(tools[0]._scratchpadTabId).not.toBe(tools[1]._scratchpadTabId);
  });
});

// ─── the artifact card's fields have to survive the adapter ────────────────
//
// The server builds this card AFTER the turn's publish reconciliation so it can
// arrive with `publishedUrl` already set, and on an org deployment that URL is
// the only route to the content — there is no path-based fallback. The adapter
// copies a hand-written subset of the payload into `step.data`, and identity and
// publish state were not in it, so the inline card announced an artifact it then
// could not open.
//
// Nothing else covers the gap between "the server puts a field on the card" and
// "the card uses it", which is exactly where this went wrong.

const ARTIFACT_EVENT = {
  type: 'response.artifact_created',
  artifact: {
    id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70',
    slug: 'clock-7db94eb8',
    title: 'Current time',
    type: 'html-app',
    ext: '.html',
    path: '/proj/.anton/artifacts/clock-7db94eb8/index.html',
    artifactKey: 'artifact/7db94eb8-f0a5-4c7e-9c1d-2b3a4f5e6d70',
    draftUrl: '/api/v1/artifacts/drafts/proj-1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/index.html',
    capabilities: { role: 'owner', canEdit: true, canComment: true },
    projectId: 'proj-1',
    projectName: 'general',
    publishedUrl: 'https://view.staging.mindshub.ai/view/97901f016/845b3777',
    serveUrl: '/api/v1/artifacts/serve/general/clock-7db94eb8/index.html',
  },
};

describe('artifact_created → step.data', () => {
  const stepOf = (event) => {
    const state = reduceStream(initialStreamState(), event);
    return state.steps.find((s) => s.badge === 'Artifact');
  };

  it('carries the published URL through', () => {
    expect(stepOf(ARTIFACT_EVENT).data.publishedUrl)
      .toBe('https://view.staging.mindshub.ai/view/97901f016/845b3777');
  });

  it('carries the org addressing triple through', () => {
    const { data } = stepOf(ARTIFACT_EVENT);
    // projectId + slug is how an artifact is addressed once paths stop being
    // usable; id is the one identity behind it, and the slug carries its
    // first eight characters.
    expect(data.projectId).toBe('proj-1');
    expect(data.slug).toBe('clock-7db94eb8');
    expect(data.id).toBe('7db94eb8f0a54c7e9c1d2b3a4f5e6d70');
    expect(data.projectName).toBe('general');
  });

  it('keeps workspace identity and permissions for immediate edit and review', () => {
    const { data } = stepOf(ARTIFACT_EVENT);
    expect(data).toMatchObject({
      id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70',
      artifactKey: 'artifact/7db94eb8-f0a5-4c7e-9c1d-2b3a4f5e6d70',
      draftUrl: expect.stringContaining('/artifacts/drafts/'),
      capabilities: { role: 'owner', canEdit: true, canComment: true },
    });
  });

  // ENG-1998: the server's card_for_folder() puts `serveUrl` on every
  // artifact (services/artifacts.py), including images — but this adapter
  // dropped it on the floor, so the live-turn card had no URL to fetch an
  // image thumbnail/preview from until the artifact was reopened from the
  // persisted list (whose fetch path builds the card differently).
  it('carries the serve URL through', () => {
    expect(stepOf(ARTIFACT_EVENT).data.serveUrl)
      .toBe('/api/v1/artifacts/serve/general/clock-7db94eb8/index.html');
  });

  it('defaults the new fields to empty rather than undefined', () => {
    // A desktop card carries no publishedUrl; consumers do `!!publishedUrl`, so
    // the shape must stay stable instead of gaining and losing keys.
    const { data } = stepOf({
      type: 'response.artifact_created',
      artifact: { title: 'Local', path: '/p/a/index.html' },
    });
    expect(data.publishedUrl).toBe('');
    expect(data.projectId).toBe('');
    expect(data.slug).toBe('');
    expect(data.serveUrl).toBe('');
  });
});

describe('response.answer_reset — a forced continuation replaces the answer', () => {
  const DELTA = (delta) => ({ type: 'response.output_text.delta', delta });
  const RESET = { type: 'response.answer_reset', item_id: 'msg-1' };

  it('drops the answer the replacement supersedes', () => {
    // Anton's verifier judged the turn incomplete and forced a continuation.
    // Everything streamed before the reset is an answer the user already read
    // and is about to read again — appending is what makes one message
    // contradict itself.
    const state = reduceAll([DELTA('SUPERSEDED'), RESET, DELTA('REPLACEMENT')]);
    expect(state.bodyText).toBe('REPLACEMENT');
  });

  it('keeps the working steps, which are an honest record of the turn', () => {
    const withStep = reduceAll([
      { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', content: 'x = 1' },
      DELTA('SUPERSEDED'),
    ]);
    const after = reduceStream(withStep, RESET);
    expect(after.steps).toBe(withStep.steps);
    expect(after.bodyText).toBe('');
  });

  it('gives the answer back when the continuation hands back instead', () => {
    // A continuation narrates before its first tool call, so that narration
    // spends the boundary. If the turn then hands back rather than answering,
    // the answer the user had already read has to return.
    const state = reduceAll([
      DELTA('THE ANSWER THE USER READ'),
      RESET,
      DELTA('Checking.'),
      { type: 'response.answer_restore', text: 'THE ANSWER THE USER READ' },
      DELTA(' Giving up.'),
    ]);
    expect(state.bodyText).toBe('THE ANSWER THE USER READChecking. Giving up.');
  });

  it('ignores a restore carrying no text', () => {
    const before = reduceAll([DELTA('kept')]);
    expect(reduceStream(before, { type: 'response.answer_restore' })).toBe(before);
  });

  it('ends the current thought burst, as a delta does', () => {
    const thinking = reduceAll([
      { type: 'response.in_progress', thought_role: 'thought.progress', subtype: 'reasoning', content: 'hmm' },
    ]);
    expect(thinking.currentThought).not.toBeNull();
    expect(reduceStream(thinking, RESET).currentThought).toBeNull();
  });
});

describe('bodyTextMap retains exact server offsets through continuations', () => {
  const delta = (text) => ({ type: 'response.output_text.delta', delta: text });
  const reset = { type: 'response.answer_reset' };
  const restore = (text) => ({ type: 'response.answer_restore', text });
  const tool = (thought_role) => ({ type: 'response.in_progress', thought_role, tool_use_id: 'toolu_01' });

  it.each(['thought.scratchpad.start', 'thought.tool_call.start'])('keeps the gap removed by %s after a restore', (role) => {
    const state = reduceAll([
      delta('📦 250'), reset, delta('Checking 250.'), tool(role), restore('📦 250'), delta(' Still 250.'),
    ]);
    expect(state.bodyText).toBe('📦 250 Still 250.');
    expect(state.bodyTextMap).toEqual({ sourceLength: 30, ranges: [[0, 6], [19, 30]] });
  });

  it('coalesces chunked text and a restore with no removed narration', () => {
    const before = reduceAll([delta('Old'), reset, delta('25'), delta('0')]);
    const state = reduceStream(before, restore('A '));
    expect(before.bodyTextMap).toEqual({ sourceLength: 3, ranges: [[0, 3]] });
    expect(state.bodyText).toBe('A 250');
    expect(state.bodyTextMap).toEqual({ sourceLength: 5, ranges: [[0, 5]] });
  });

  it('discards the previous source coordinates at each reset', () => {
    const state = reduceAll([
      delta('First'), reset, delta('Checking'), tool('thought.scratchpad.start'), restore('First'),
      delta(' Handing back.'), reset, delta('Replacement'),
    ]);
    expect(state.bodyText).toBe('Replacement');
    expect(state.bodyTextMap).toEqual({ sourceLength: 11, ranges: [[0, 11]] });
  });

  it('retains whitespace when tool-start handling retains the body', () => {
    const state = reduceAll([delta('\n\n'), tool('thought.scratchpad.start'), delta('250')]);
    expect(state.bodyText).toBe('\n\n250');
    expect(state.bodyTextMap).toEqual({ sourceLength: 5, ranges: [[0, 5]] });
  });
});

// The persisted assistant message id rides response.completed/
// response.failed at the frame ROOT (not nested under `response`) — same
// placement as conversation_id/harness on response.created.
describe('assistantMessageId', () => {
  it('starts null', () => {
    expect(initialStreamState().assistantMessageId).toBeNull();
  });

  it('captures the id from response.completed', () => {
    const state = reduceAll([
      { type: 'response.completed', assistant_message_id: 'msg-123' },
    ]);
    expect(state.assistantMessageId).toBe('msg-123');
  });

  it('stays null when response.completed omits the field (an empty turn persisted nothing)', () => {
    const state = reduceAll([{ type: 'response.completed' }]);
    expect(state.assistantMessageId).toBeNull();
  });

  it('captures the id from response.failed when a partial row was persisted', () => {
    const state = reduceAll([
      { type: 'response.failed', error: 'boom', assistant_message_id: 'msg-456' },
    ]);
    expect(state.assistantMessageId).toBe('msg-456');
  });

  it('stays null when response.failed omits the field (nothing persisted)', () => {
    const state = reduceAll([{ type: 'response.failed', error: 'boom' }]);
    expect(state.assistantMessageId).toBeNull();
  });

  it('does not read event.response.id — the field is root-level, not nested', () => {
    const state = reduceAll([
      { type: 'response.completed', response: { id: 'resp-not-this-one' } },
    ]);
    expect(state.assistantMessageId).toBeNull();
  });

  it('captures the user message id from response.created', () => {
    // The user's own row is appended optimistically on send and has no id
    // until this frame supplies one.
    const state = reduceStream(initialStreamState(), {
      type: 'response.created', conversation_id: 'c1', user_message_id: 'u-real',
    });
    expect(state.userMessageId).toBe('u-real');
  });

  it('leaves the user message id null when the frame omits it', () => {
    const state = reduceStream(initialStreamState(), {
      type: 'response.created', conversation_id: 'c1',
    });
    expect(state.userMessageId).toBeNull();
  });
});

// ─── ENG-2981: every tool progress line is its own step ────────────────────
//
// generate_artifact announces each pipeline step as a tool_call.progress line.
// The chat shows steps, so each line becomes a 'ToolProgress' row kept in event
// order (like the CLI prints them), and a row ends when the tool moves on, asks
// the user, finishes, or the turn ends.

describe('ToolProgress rows (ENG-2981)', () => {
  const now = () => 1000;
  const progress = (content, at_ms, tool_use_id = 'tc_1') => ({
    type: 'response.in_progress',
    thought_role: 'thought.tool_call.progress',
    tool_use_id,
    tool_name: 'generate_artifact',
    content,
    at_ms,
  });
  const ask = (qid, at_ms) => ({ ...ASK, question_id: qid, at_ms });
  const answer = (qid, at_ms) => ({ ...ANSWERED, question_id: qid, at_ms });
  const rows = (state) => state.steps.filter((s) => s.badge === 'ToolProgress');

  it('adds one row per line, linked to its tool, and closes the previous row', () => {
    const state = reduceAll([
      progress('Gathering what the artifact needs', 100),
      progress('Preparing a short brief for you', 200),
    ], initialStreamState(), now);

    const [parent, first, second] = state.steps;
    expect(parent._isToolCall).toBe(true);
    expect(parent.label).toBe('generate_artifact');
    expect(first).toMatchObject({
      label: 'Gathering what the artifact needs',
      badge: 'ToolProgress',
      icon: parent.icon,
      status: 'completed',
      startedAt: 100,
      completedAt: 200,
      _isToolCall: false,
      _isScratchpad: false,
      _scratchpadTabId: 'tc_1',
    });
    expect(second).toMatchObject({ status: 'in_progress', startedAt: 200, completedAt: null });
    expect(new Set(state.steps.map((s) => s.id)).size).toBe(3);
  });

  it('keeps the same line twice when a question separates them', () => {
    const state = reduceAll([
      progress('Updating the brief with your changes', 100),
      ask('q1', 150),
      answer('q1', 300),
      progress('Updating the brief with your changes', 310),
    ], initialStreamState(), now);

    expect(rows(state).map((r) => r.label)).toEqual([
      'Updating the brief with your changes',
      'Updating the brief with your changes',
    ]);
  });

  it('adds a retry line as a new row', () => {
    const state = reduceAll([
      progress('Writing the page (step 3 of 4)', 100),
      progress('Writing the page (step 3 of 4, attempt 2)', 200),
    ], initialStreamState(), now);

    expect(rows(state).map((r) => r.label)).toEqual([
      'Writing the page (step 3 of 4)',
      'Writing the page (step 3 of 4, attempt 2)',
    ]);
  });

  it('closes the open row when a question is asked, and the answer does not reopen it', () => {
    const asked = reduceAll([
      progress('Preparing a short brief for you', 100),
      ask('q1', 150),
    ], initialStreamState(), now);

    expect(rows(asked)[0]).toMatchObject({ status: 'completed', completedAt: 150 });
    // The tool itself is still running.
    expect(asked.steps.find((s) => s._isToolCall).status).toBe('in_progress');

    const answered = reduceStream(asked, answer('q1', 300), now);
    expect(rows(answered)[0]).toMatchObject({ status: 'completed', completedAt: 150 });
  });

  it('leaves rows alone when an ignored ask_user arrives', () => {
    const state = reduceAll([progress('Preparing a short brief for you', 100)], initialStreamState(), now);
    const noId = reduceStream(state, { ...ASK, question_id: '', at_ms: 150 }, now);
    expect(noId).toBe(state);

    const asked = reduceStream(state, ask('q1', 150), now);
    const reopened = reduceStream(
      { ...asked, steps: asked.steps.map((s) => (s.badge === 'ToolProgress' ? { ...s, status: 'in_progress', completedAt: null } : s)) },
      ask('q1', 160), // duplicate question id → ignored before any row is touched
      now,
    );
    expect(rows(reopened)[0].status).toBe('in_progress');
  });

  it('closes the last row on tool_call.end and marks it failed when ok is false', () => {
    const state = reduceAll([
      progress('Verifying the page (step 4 of 4)', 100),
      { type: 'response.in_progress', thought_role: 'thought.tool_call.end', tool_use_id: 'tc_1', ok: false, at_ms: 400 },
    ], initialStreamState(), now);

    expect(rows(state)[0]).toMatchObject({ status: 'completed', completedAt: 400, cellStatus: 'error' });
  });

  it('closes an open row on response.completed and on response.failed', () => {
    const open = reduceAll([progress('Writing the page (step 3 of 4)', 100)], initialStreamState(), now);

    const done = reduceStream(open, { type: 'response.completed', at_ms: 500 }, now);
    expect(rows(done)[0]).toMatchObject({ status: 'completed', completedAt: 500 });

    const failed = reduceStream(open, { type: 'response.failed', error: 'boom', at_ms: 600 }, now);
    expect(rows(failed)[0]).toMatchObject({ status: 'completed', completedAt: 600 });
  });

  it('with interleaved tools, a line closes only its own tool\'s previous row', () => {
    const state = reduceAll([
      progress('Writing the backend (step 4 of 9)', 100, 'tc_1'),
      progress('other tool line', 150, 'tc_2'),
      progress('Verifying the backend (step 5 of 9)', 200, 'tc_1'),
    ], initialStreamState(), now);

    expect(rows(state).map((r) => [r.label, r.status])).toEqual([
      ['Writing the backend (step 4 of 9)', 'completed'],
      ['other tool line', 'in_progress'],
      ['Verifying the backend (step 5 of 9)', 'in_progress'],
    ]);
  });
});

describe('response.browser_session_opened', () => {
  it('adds one Browser step per session, naming the session alone', () => {
    const events = [
      { type: 'response.created', response: { id: 'r' } },
      { type: 'response.browser_session_opened', session_id: 't-abc', at_ms: 5 },
      { type: 'response.browser_session_opened', session_id: 't-abc', at_ms: 6 },
    ];
    const state = reduceAll(events);
    const browser = state.steps.filter((s) => s.badge === 'Browser');
    expect(browser).toHaveLength(1);
    expect(browser[0].data).toEqual({ sessionId: 't-abc' });
  });

  it("counts the event's show on the session's step", () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r' } },
      { type: 'response.browser_session_opened', session_id: 't-abc', at_ms: 5 },
      { type: 'response.browser_session_opened', session_id: 't-abc', show: true, at_ms: 6 },
    ]);
    expect(state.steps.filter((s) => s.badge === 'Browser').map((s) => s.data)).toEqual([{ sessionId: 't-abc', showSeq: 1 }]);
  });

  it('keeps no viewer link a stored event still carries', () => {
    const state = reduceAll([{
      type: 'response.browser_session_opened',
      session_id: 't-abc',
      view_url: 'https://evil.example/browser/sessions/t-abc/view?et=tok',
      expires_at: 99,
    }]);
    expect(state.steps.map((s) => s.data)).toEqual([{ sessionId: 't-abc' }]);
  });

  it('ignores an event with no usable session id', () => {
    expect(reduceAll([{ type: 'response.browser_session_opened' }]).steps).toEqual([]);
    expect(reduceAll([{ type: 'response.browser_session_opened', session_id: '../x' }]).steps).toEqual([]);
  });
});

describe("the agent's browser tool calls", () => {
  // The events the server sends for one call: its start names the tool, its
  // input's end carries the arguments, and tool_done ends it.
  const progress = (extra) => ({ type: 'response.in_progress', thought_role: 'thought.progress', ...extra });
  const call = (id, args, at = 1) => [
    progress({ content: 'browser', tool_use_id: id, at_ms: at }),
    progress({ content: JSON.stringify(args), tool_use_id: id, at_ms: at + 1 }),
    progress({ content: 'tool_start: browser', phase: 'tool_start', message: 'browser', tool_use_id: '', at_ms: at + 2 }),
  ];
  const done = (id, at) => progress({ content: 'tool_done: browser', phase: 'tool_done', message: 'browser', tool_use_id: id, at_ms: at });

  it('makes each call a step, labelled from its arguments, never keeping them', () => {
    const state = reduceAll([
      ...call('c1', { action: 'open', url: 'https://www.united.com/' }), done('c1', 5),
      ...call('c2', { action: 'act', step: { action: 'type', element: 4, text: 'hunter2' } }, 6),
    ]);
    const calls = state.steps.filter((s) => s.badge === 'BrowserAction');
    expect(calls.map((s) => [s.label, s.status])).toEqual([['Opening united.com', 'completed'], ['Working on the page', 'in_progress']]);
    expect(JSON.stringify(state.steps)).not.toContain('hunter2');
  });

  it('ends a call whose tool_done never came when the next starts, and every call when the turn ends', () => {
    const state = reduceAll([
      ...call('c1', { action: 'page' }),
      ...call('c2', { action: 'screenshot' }, 4),
      { type: 'response.completed', response: { id: 'r', status: 'completed' }, at_ms: 9 },
    ]);
    expect(state.steps.filter((s) => s.badge === 'BrowserAction').map((s) => s.status)).toEqual(['completed', 'completed']);
  });

  it("leaves other tools' events as they were", () => {
    const state = reduceAll([progress({ content: 'web_search', tool_use_id: 'w1' }), progress({ content: '{"query":"x"}', tool_use_id: 'w1' })]);
    expect(state.steps).toEqual([]);
  });
});

// ENG-3436: an answer that stopped early says why on response.completed.
describe('incompleteReason', () => {
  it('starts null', () => {
    expect(initialStreamState().incompleteReason).toBeNull();
  });

  it('captures the reason when the response is incomplete', () => {
    const state = reduceAll([
      { type: 'response.output_text.delta', delta: 'part' },
      { type: 'response.completed', response: { status: 'incomplete', incomplete_details: { reason: 'spend_ceiling' } } },
    ]);
    expect(state.status).toBe('done');
    expect(state.incompleteReason).toBe('spend_ceiling');
    expect(state.bodyText).toBe('part');
  });

  // ENG-4345: a Stop ends the turn as stopped, live and on replay.
  it('marks a stopped turn, keeps what it wrote, and ends it at the Stop', () => {
    const state = [
      { type: 'response.created', response: { id: 'r1' }, at_ms: 1000 },
      { type: 'response.output_text.delta', delta: 'part', at_ms: 2000 },
      { type: 'response.cancelled', at_ms: 5000 },
    ].reduce((s, e) => reduceStream(s, e, () => 99999, { replay: true }), initialStreamState());
    expect(state).toMatchObject({ status: 'done', incompleteReason: 'user_stopped', endedAt: 5000, bodyText: 'part' });
  });

  it('stays null for a finished answer, and for a server that sends no status', () => {
    expect(reduceAll([
      { type: 'response.completed', response: { status: 'completed', incomplete_details: null } },
    ]).incompleteReason).toBeNull();
    expect(reduceAll([{ type: 'response.completed' }]).incompleteReason).toBeNull();
  });
});

describe('response.figure_sources', () => {
  const STEPS = [
    { tool_use_id: 'toolu_01', kind: 'file', label: 'stock.csv', path: 'stock.csv', attachment_id: null, url: null, queries: [], requests: [] },
  ];
  const FIGURES = [
    { start: 9, end: 12, text: '250', origin: 'step', sources: [{ tool_use_id: 'toolu_01', page: null }] },
    { start: 30, end: 33, text: '$30', origin: 'none', sources: [] },
  ];
  const turn = (withFigures) => [
    { type: 'response.created', response: { id: 'r1' }, at_ms: 1000 },
    { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'toolu_01', at_ms: 1100 },
    { type: 'response.output_text.delta', delta: 'You have 250 units; last year $30.', at_ms: 1200 },
    ...(withFigures
      ? [{ type: 'response.figure_sources', sequence_number: 57, item_id: 'msg-1', at_ms: 1300, project_id: 'proj-1', steps: STEPS, figures: FIGURES }]
      : []),
    { type: 'response.completed', assistant_message_id: 'a1', at_ms: 1400 },
  ];
  const fold = (events, replay) => events.reduce(
    (s, e) => reduceStream(s, e, () => 5000, { replay }),
    initialStreamState(),
  );

  it('starts null', () => {
    expect(initialStreamState().figureSources).toBeNull();
  });

  it.each([[false], [true]])('keeps the steps and figures on a live stream and on replay (replay=%s)', (replay) => {
    expect(fold(turn(true), replay).figureSources).toEqual({ project_id: 'proj-1', steps: STEPS, figures: FIGURES });
  });

  it('changes nothing else in the state', () => {
    const { figureSources, ...withEvent } = fold(turn(true), false);
    const { figureSources: none, ...without } = fold(turn(false), false);
    expect(figureSources).toEqual({ project_id: 'proj-1', steps: STEPS, figures: FIGURES });
    expect(none).toBeNull();
    expect(withEvent).toEqual(without);
  });

  it('ignores an event without a figure list', () => {
    const before = fold(turn(false).slice(0, 3), false);
    expect(reduceStream(before, { type: 'response.figure_sources' })).toBe(before);
    expect(reduceStream(before, { type: 'response.figure_sources', steps: STEPS })).toBe(before);
  });
});

/* The figures' offsets index the answer the server saved, which keeps the
   narration a live message moves into a thought at the next tool call. */
describe('answerText', () => {
  const NARRATION = 'Let me read stock.csv first.';
  const ANSWER = '\n\nYou have 250 units.';
  const completed = (text) => ({
    type: 'response.completed',
    assistant_message_id: 'a1',
    response: { id: 'r1', status: 'completed', output: [{ id: 'msg-1', status: 'completed', content: [{ type: 'output_text', text }] }] },
  });
  const fold = (events) => events.reduce((s, e) => reduceStream(s, e, () => 5000), initialStreamState());

  it('starts null', () => {
    expect(initialStreamState().answerText).toBeNull();
  });

  it('is the text response.completed carries, narration included, while bodyText is the last round', () => {
    const state = fold([
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.output_text.delta', delta: NARRATION },
      { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'toolu_01' },
      { type: 'response.output_text.delta', delta: ANSWER },
      completed(NARRATION + ANSWER),
    ]);
    expect(state.answerText).toBe(NARRATION + ANSWER);
    expect(state.bodyText).toBe(ANSWER);
  });

  it('keeps the text of an answer that stopped early, next to its reason', () => {
    const state = fold([
      { type: 'response.output_text.delta', delta: ANSWER },
      {
        type: 'response.completed',
        response: {
          status: 'incomplete',
          incomplete_details: { reason: 'spend_ceiling' },
          output: [{ id: 'msg-1', status: 'completed', content: [{ type: 'output_text', text: ANSWER }] }],
        },
      },
    ]);
    expect(state.answerText).toBe(ANSWER);
    expect(state.incompleteReason).toBe('spend_ceiling');
  });

  it('stays null when response.completed carries no text', () => {
    expect(fold([{ type: 'response.output_text.delta', delta: ANSWER }, { type: 'response.completed' }]).answerText).toBeNull();
    expect(fold([{ type: 'response.completed', response: { output: [{ content: [{ text: 7 }] }] } }]).answerText).toBeNull();
  });
});

describe('startedAt', () => {
  const now = () => 9_000_000;

  it('takes the server stamp on response.created, not the replay clock', () => {
    // Reopening a chat replays its saved events. The answer footer shows this
    // time, so reading the clock here made the last turn show "now".
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' }, at_ms: 1_000 },
    ], initialStreamState(), now);

    expect(state.startedAt).toBe(1_000);
  });

  it('falls back to the clock when the event has no stamp', () => {
    const state = reduceAll([
      { type: 'response.created', response: { id: 'r1' } },
    ], initialStreamState(), now);

    expect(state.startedAt).toBe(9_000_000);
  });
});

describe('a scratchpad cell that failed', () => {
  const start = { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'a' };
  const result = (cell, extra = {}) => ({
    type: 'response.in_progress', thought_role: 'thought.scratchpad.result', tool_use_id: 'a',
    content: JSON.stringify(cell), ...extra,
  });

  it('is marked failed from its error field when the server sends no status, as a reopened turn does', () => {
    const state = reduceAll([start, result({ stdout: '', stderr: '', error: "ModuleNotFoundError: No module named 'nope'" })]);
    expect(state.steps[0].cellStatus).toBe('error');
  });

  it('is marked failed when the server says so', () => {
    const state = reduceAll([start, result({ stdout: '', error: null }, { cell_status: 'error' })]);
    expect(state.steps[0].cellStatus).toBe('error');
  });

  // A command the cell ran itself (subprocess.run without check=True) that
  // exits non-zero leaves the cell's error empty: the code may read the exit
  // code on purpose, so only an exception marks the cell failed.
  it('is marked clean when a command exits non-zero without raising', () => {
    const state = reduceAll([start, result({ stdout: '', stderr: 'No module named nope\n', error: null })]);
    expect(state.steps[0].cellStatus).toBe('ok');
  });
});

// The server sends memorize / recall / recall_skill as their own roles and a
// compaction notice as thought.context_compacted (cowork-server
// stream_formatter.py). The adapter used to drop all of them, so the turn
// showed no trace of saving or reading memory, or of losing older history.
describe('memory and compaction rows', () => {
  const now = () => 0;
  const frame = (thought_role, extra = {}) => ({ type: 'response.in_progress', thought_role, ...extra });

  it('turns a memorize call into one row that the result closes', () => {
    const state = reduceAll([
      frame('thought.memorize.start', { content: 'memorize', tool_use_id: 'm1', at_ms: 100 }),
      frame('thought.memorize.end', {
        tool_use_id: 'm1', at_ms: 110,
        content: JSON.stringify({ entries: [{ text: 'Prefers weekly buckets', kind: 'profile', scope: 'global' }] }),
      }),
      frame('thought.scratchpad.result', { tool_use_id: 'm1', tool_name: 'memorize', content: 'Memorized 1 entry', at_ms: 300 }),
    ], initialStreamState(), now);

    expect(state.steps).toHaveLength(1);
    expect(state.steps[0]).toMatchObject({
      badge: 'Memory', icon: 'memory', label: 'Saving to memory: Prefers weekly buckets',
      status: 'completed', startedAt: 100, completedAt: 300, _isScratchpad: false, _isToolCall: false,
    });
  });

  it('labels recall with its query and recall_skill with the skill', () => {
    const state = reduceAll([
      frame('thought.recall.start', { content: 'recall', tool_use_id: 'r1' }),
      frame('thought.recall.end', { tool_use_id: 'r1', content: JSON.stringify({ query: 'pricing call' }) }),
      frame('thought.recall.start', { content: 'recall_skill', tool_use_id: 'r2' }),
      frame('thought.recall.end', { tool_use_id: 'r2', content: JSON.stringify({ label: 'build-html-dashboard' }) }),
    ], initialStreamState(), now);
    expect(state.steps.map((s) => [s.label, s.icon])).toEqual([
      ['Searching past conversations for "pricing call"', 'memory'],
      ['Loading the build-html-dashboard skill', 'cube'],
    ]);
  });

  it.each(['error', 'timeout'])('preserves a memory result marked %s', (cellStatus) => {
    const state = reduceAll([
      frame('thought.recall.start', { content: 'recall', tool_use_id: 'r1' }),
      frame('thought.scratchpad.result', { tool_use_id: 'r1', tool_name: 'recall', cell_status: cellStatus }),
    ], initialStreamState(), now);

    expect(state.steps[0]).toMatchObject({ badge: 'Memory', status: 'completed', cellStatus });
  });

  it('does not let a memory result patch the scratchpad cell before it', () => {
    const state = reduceAll([
      frame('thought.scratchpad.start', { tool_use_id: 'c1' }),
      frame('thought.recall.start', { content: 'recall', tool_use_id: 'r1' }),
      frame('thought.scratchpad.result', { tool_use_id: 'r1', tool_name: 'recall', content: 'No episodes found.' }),
    ], initialStreamState(), now);
    expect(state.steps[0]).toMatchObject({ _isScratchpad: true, status: 'in_progress', result: null });
    expect(state.steps[1]).toMatchObject({ badge: 'Memory', status: 'completed' });
  });

  it('closes a memory row the turn ended without a result for', () => {
    const state = reduceAll([
      frame('thought.memorize.start', { content: 'memorize', tool_use_id: 'm1', at_ms: 100 }),
      { type: 'response.completed', at_ms: 500 },
    ], initialStreamState(), now);
    expect(state.steps[0]).toMatchObject({ status: 'completed', completedAt: 500 });
  });

  it('adds a finished row for a context compaction', () => {
    const state = reduceStream(initialStreamState(), frame('thought.context_compacted', {
      content: 'Context was getting long — older history has been summarized.', at_ms: 200,
    }), now);
    expect(state.steps).toEqual([expect.objectContaining({
      badge: 'Compaction', icon: 'compact', status: 'completed',
      label: 'Context was getting long — older history has been summarized.',
    })]);
  });
});
