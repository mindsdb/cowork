import { describe, expect, it, vi } from 'vitest';
import {
  FACTORY_QUEUED_SENDS_PATH,
  SEND_RECORD_ID_PATTERN,
  SEND_RECORD_TEXT_MAX_CHARS,
  sendRecordPath,
  trayDeliveryPath,
  trayReleasePath,
  traySendNotesPath,
  type SendRecordWrite,
  type TrayDelivery,
  type TrayNotesEdit,
  type TrayPart,
  type TrayRelease,
  type TrayScreenRead,
  type TraySendAnswer,
  type TraySendState,
} from '../../shared/factory-contract';
import type { SendHoldReason, SendQueueSnapshot } from '../../shared/factory-send-queue';
import type { TraySendOutcome } from '../../shared/factory-tray';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { ClaudeAgentRead } from './agent-stop';
import type { SidecarTarget } from './launch-client';
import type { TypingTerminal } from './launcher';
import {
  createSendQueue, createSendQueueSidecar, newSendRecordId, SEND_QUEUE_POLL_MS, type QueuedAtStart, type RecordAnswer, type SendQueueClock,
  type SendQueueSidecar, type SidecarAnswer, type TrayJoin,
} from './send-queue';
import type { TabScreen, TextTyping, TextTypingResult, TrayReleaseTyping } from './tray-send';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const OTHER = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
const TARGET: SidecarTarget = { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer b-1' }, generation: 'gen-1' };
const WALL = '2026-12-09T15:00:00.000Z';
const ENTERED = '2026-12-09T15:00:01.000Z';
const SCOPE = 'account:org';
const PARTS: readonly TrayPart[] = [{ kind: 'typed', text: 'Notes on the intro (ts_1):\nsecond line' }, { kind: 'pasted', text: 'the intro' }];
const TURN: TrayScreenRead = { session_id: SESSION, turn: 'idle' };

function trayAnswer(overrides: Partial<TraySendAnswer> = {}): TraySendAnswer {
  return {
    send_id: 'ts_1', session_id: SESSION, agent_name: 'build-7', harness: 'claude_code', delivered: 'to_type', reason: null,
    writer_state: 'idle', parts: PARTS, inline: true, asked_since_prompt: false, recent_prompts: [], ...overrides,
  };
}

function recordAnswer(overrides: Partial<RecordAnswer> = {}): RecordAnswer {
  return {
    state: 'queued', reason: null, agentName: 'build-7', delivered: 'to_type', harness: 'claude_code', writerState: 'idle',
    askedSincePrompt: false, recentPrompts: [], ...overrides,
  };
}

function answered<T>(value: T): SidecarAnswer<T> {
  return { kind: 'answered', value, target: TARGET };
}

function refused(status: number, refusal: string | null): SidecarAnswer<never> {
  return { kind: 'refused', status, refusal };
}

const UNAVAILABLE: SidecarAnswer<never> = { kind: 'unavailable' };

type Route = 'release' | 'deliver' | 'editNotes' | 'writeRecord' | 'queuedSends';

/* The sidecar's queue routes, answered as each test sets them. A record
   write that closes the record answers it closed, as the sidecar does. */
class FakeSidecar implements SendQueueSidecar {
  readonly calls: Array<{ readonly route: Route; readonly id: string | null; readonly body: unknown }> = [];
  releaseWith: (sendId: string, body: TrayRelease) => SidecarAnswer<TraySendAnswer> = () => answered(trayAnswer());
  deliverWith: (sendId: string, delivery: TrayDelivery) => SidecarAnswer<TraySendState> = () => answered('returned');
  notesWith: (sendId: string, body: TrayNotesEdit) => SidecarAnswer<TraySendState> = () => answered('queued');
  recordWith: (recordId: string, body: SendRecordWrite) => SidecarAnswer<RecordAnswer> = (_id, body) => answered(
    body.state === 'queued' ? recordAnswer() : recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }),
  );
  queuedWith: () => SidecarAnswer<QueuedAtStart> = () => answered({ traySendIds: [], records: [] });
  /* Each release waits for this first, to hold a check mid-call. */
  gate: Promise<void> = Promise.resolve();

  async release(sendId: string, body: TrayRelease) {
    this.calls.push({ route: 'release', id: sendId, body });
    await this.gate;
    return this.releaseWith(sendId, body);
  }
  async deliver(sendId: string, delivery: TrayDelivery) {
    this.calls.push({ route: 'deliver', id: sendId, body: delivery });
    return this.deliverWith(sendId, delivery);
  }
  async editNotes(sendId: string, body: TrayNotesEdit) {
    this.calls.push({ route: 'editNotes', id: sendId, body });
    return this.notesWith(sendId, body);
  }
  async writeRecord(recordId: string, body: SendRecordWrite) {
    this.calls.push({ route: 'writeRecord', id: recordId, body });
    return this.recordWith(recordId, body);
  }
  async queuedSends() {
    this.calls.push({ route: 'queuedSends', id: null, body: null });
    return this.queuedWith();
  }
  of(route: Route): unknown[] {
    return this.calls.filter((call) => call.route === route).map((call) => call.body);
  }
}

/* tray-send.ts's typing, answered as each test sets it. */
class FakeTyping {
  screenWith: (sessionId: string) => TabScreen = () => ({ turn: TURN, dialog: false });
  trayWith: (release: TrayReleaseTyping) => TraySendOutcome | Promise<TraySendOutcome> = ({ answer }) => ({
    kind: 'typed', sendId: answer.send_id, agentName: answer.agent_name, state: answer.writer_state === 'working' ? 'next_step' : 'typed',
  });
  textWith: (typing: TextTyping) => TextTypingResult | Promise<TextTypingResult> = (typing) => ({
    kind: 'typed', state: typing.writerState === 'working' ? 'next_step' : 'typed', enteredAt: ENTERED,
  });
  readonly trays: TrayReleaseTyping[] = [];
  readonly texts: TextTyping[] = [];
  readonly screen = async (sessionId: string) => this.screenWith(sessionId);
  readonly typeTray = async (release: TrayReleaseTyping) => {
    this.trays.push(release);
    return this.trayWith(release);
  };
  readonly typeText = async (typing: TextTyping) => {
    this.texts.push(typing);
    return this.textWith(typing);
  };
}

/* Lets the queue's promise chains run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

/* A clock whose timers run only as a test moves it on. */
class ManualClock implements SendQueueClock {
  at = 0;
  private timers: Array<{ readonly at: number; readonly run: () => void }> = [];
  readonly now = () => this.at;
  readonly wall = () => new Date(WALL);
  readonly after = (ms: number, run: () => void) => {
    const timer = { at: this.at + ms, run };
    this.timers.push(timer);
    return () => { this.timers = this.timers.filter((pending) => pending !== timer); };
  };
  get pending(): number {
    return this.timers.length;
  }
  /* Moves on by `ms`, running each timer as it comes due, and lets the work
     each starts settle. */
  async advance(ms: number): Promise<void> {
    const end = this.at + ms;
    await settle();
    for (;;) {
      const next = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.at = next.at;
      this.timers = this.timers.filter((timer) => timer !== next);
      next.run();
      await settle();
    }
    this.at = end;
    await settle();
  }
}

function harness() {
  const sidecar = new FakeSidecar();
  const typing = new FakeTyping();
  const clock = new ManualClock();
  const pushes: SendQueueSnapshot[] = [];
  const terminals = new Set([SESSION, OTHER]);
  const state = { scope: SCOPE as string | null, lastPoll: null as ClaudeAgentRead | null, ids: 0 };
  const queue = createSendQueue({
    sidecar,
    typing,
    terminal: (sessionId) => (terminals.has(sessionId) ? ({ harness: 'claude_code' } as TypingTerminal) : null),
    agentLastPoll: async () => state.lastPoll,
    clock,
    scope: () => state.scope,
    newRecordId: () => `rec_${(state.ids += 1).toString(16).padStart(32, '0')}`,
    push: (snapshot) => { pushes.push(snapshot); },
  });
  return { sidecar, typing, clock, pushes, terminals, state, queue };
}

type Harness = ReturnType<typeof harness>;
const RECORD_1 = `rec_${'1'.padStart(32, '0')}`;
const RECORD_2 = `rec_${'2'.padStart(32, '0')}`;

function trayJoin(overrides: Partial<TrayJoin> = {}): TrayJoin {
  return {
    sendId: 'ts_1', sessionId: SESSION, agentName: 'build-7', pageId: 'pg_1', noteCount: 2, parts: PARTS, reason: 'no_input_state',
    ...overrides,
  };
}

/* Queues a text send the sidecar holds for `reason`. */
async function queueText(h: Harness, reason: SendHoldReason = 'no_input_state', text = 'run the tests again', sessionId = SESSION) {
  const before = h.sidecar.recordWith;
  h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason, writerState: null }));
  const outcome = await h.queue.type({ sessionId, box: 'chat_view', text });
  h.sidecar.recordWith = before;
  expect(outcome).toMatchObject({ kind: 'queued', reason });
  return outcome.kind === 'queued' ? outcome.id : '';
}

/* Queues one item of the kind, held for `reason`, and answers its id. */
async function queueItem(h: Harness, kind: 'tray' | 'text', reason: SendHoldReason = 'no_input_state'): Promise<string> {
  if (kind === 'text') return queueText(h, reason);
  h.queue.join(trayJoin({ reason }));
  return 'ts_1';
}

function items(h: Harness) {
  return h.queue.snapshot().queues.flatMap((queue) => queue.items);
}

describe('the type IPC', () => {
  it.each<[string, string, 'command' | 'empty' | 'too_long']>([
    ['a slash command', '/clear', 'command'],
    ['a shell command after blanks', '  \n!ls', 'command'],
    ['an empty text', '', 'empty'],
    ['a text of blanks', ' \n\t ', 'empty'],
    ['a text over the cap', 'x'.repeat(SEND_RECORD_TEXT_MAX_CHARS + 1), 'too_long'],
  ])('refuses %s up front and records nothing', async (_name, text, refusal) => {
    const h = harness();
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text })).toEqual({ kind: 'refused', refusal });
    expect(h.sidecar.calls).toEqual([]);
    expect(h.typing.texts).toEqual([]);
  });

  it('takes a text at the cap, counted in code points', async () => {
    const h = harness();
    const outcome = await h.queue.type({ sessionId: SESSION, box: 'dock', text: '👍'.repeat(SEND_RECORD_TEXT_MAX_CHARS) });
    expect(outcome).toMatchObject({ kind: 'typed' });
  });

  it('refuses a session with no hosted tab as no_agent, and records nothing', async () => {
    const h = harness();
    h.terminals.clear();
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'hello' })).toEqual({ kind: 'refused', refusal: 'no_agent' });
    expect(h.sidecar.calls).toEqual([]);
  });

  it('records the text queued with the screen turn, types it at once for a to_type answer, and records it written', async () => {
    const h = harness();
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'run the tests again' }))
      .toEqual({ kind: 'typed', id: RECORD_1, agentName: 'build-7', state: 'typed' });
    expect(RECORD_1).toMatch(SEND_RECORD_ID_PATTERN);
    expect(h.sidecar.calls).toEqual([
      { route: 'writeRecord', id: RECORD_1, body: {
        state: 'queued', session_id: SESSION, box: 'chat_view', text: 'run the tests again', reason: null, screen: TURN, send_now: false, entered_at: null,
      } },
      { route: 'writeRecord', id: RECORD_1, body: {
        state: 'written', session_id: SESSION, box: 'chat_view', text: null, reason: null, screen: null, send_now: false, entered_at: ENTERED,
      } },
    ]);
    expect(h.typing.texts).toEqual([expect.objectContaining({
      recordId: RECORD_1, sessionId: SESSION, text: 'run the tests again', harness: 'claude_code', writerState: 'idle', sendAnyway: false, target: TARGET,
    })]);
    expect(h.queue.snapshot()).toEqual({ queues: [], returned: [] });
  });

  it('answers next_step for a working writer, with the answer the typing reads', async () => {
    const h = harness();
    const prompts = [{ at: WALL, digest: 'd', queued: false, drained_at: null }];
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
      ? recordAnswer({ writerState: 'working', askedSincePrompt: true, recentPrompts: prompts }) : recordAnswer({ state: 'written', delivered: null }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'next' })).toMatchObject({ kind: 'typed', state: 'next_step' });
    expect(h.typing.texts[0]).toMatchObject({ writerState: 'working', askedSincePrompt: true, recentPrompts: prompts });
  });

  it("keeps a text the sidecar answers queued, and pushes the queue", async () => {
    const h = harness();
    expect(await queueText(h, 'needs_you')).toBe(RECORD_1);
    expect(h.typing.texts).toEqual([]);
    const snapshot: SendQueueSnapshot = {
      queues: [{ sessionId: SESSION, agentName: 'build-7', items: [{
        kind: 'text', id: RECORD_1, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again',
        reason: 'needs_you', queuedAt: WALL,
      }] }],
      returned: [],
    };
    expect(h.queue.snapshot()).toEqual(snapshot);
    expect(h.pushes.at(-1)).toEqual(snapshot);
  });

  it.each<[string, TextTypingResult, SendHoldReason, Record<string, unknown>]>([
    ['a draft', { kind: 'held', reason: 'unsent_text' }, 'unsent_text', {}],
    ['a menu on the screen', { kind: 'held', reason: 'input_not_clear', screen: 'menu' }, 'input_not_clear', { screen: 'menu' }],
    ['a typing that waited past its clock', { kind: 'not_typed' }, 'no_input_state', {}],
  ])("queues a text desktop main's checks hold before any key for %s", async (_name, result, reason, screen) => {
    const h = harness();
    h.typing.textWith = () => result;
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'hello' }))
      .toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason, ...screen });
    expect(items(h)).toEqual([expect.objectContaining({ id: RECORD_1, reason, ...screen })]);
    expect(h.sidecar.of('writeRecord')).toHaveLength(1);
  });

  it('refuses as no_agent, and closes the record, when the terminal is gone at the typing', async () => {
    const h = harness();
    h.typing.textWith = () => ({ kind: 'tab_gone' });
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'hello' })).toEqual({ kind: 'refused', refusal: 'no_agent' });
    expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'tab_gone', text: null, reason: null });
    expect(h.queue.snapshot()).toEqual({ queues: [], returned: [] });
  });

  it.each<[string, SidecarAnswer<RecordAnswer>, unknown]>([
    ['a tab_gone answer', answered(recordAnswer({ state: 'tab_gone', delivered: null, writerState: null })), { kind: 'refused', refusal: 'no_agent' }],
    ['an unknown session', refused(404, 'not_found'), { kind: 'refused', refusal: 'no_agent' }],
    ['a harness the records refuse', refused(422, 'harness_not_supported'), { kind: 'refused', refusal: 'no_agent' }],
    ['a refusal it does not name', refused(422, null), { kind: 'failed', failure: 'unavailable' }],
    ['no answer', UNAVAILABLE, { kind: 'failed', failure: 'unavailable' }],
  ])('types nothing and queues nothing for %s', async (_name, answer, outcome) => {
    const h = harness();
    h.sidecar.recordWith = () => answer;
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'hello' })).toEqual(outcome);
    expect(h.typing.texts).toEqual([]);
    expect(h.queue.snapshot().queues).toEqual([]);
  });

  /* The box still holds the words, since the answer neither typed nor
     queued them, so the returned list doesn't give them back a second
     time. */
  it.each([true, false])("answers not_delivered, and closes the record removed with not_delivered, for a typing stopped after Cowork's first key, leftover %s", async (leftover) => {
    const h = harness();
    h.typing.textWith = () => ({ kind: 'stopped', leftover });
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'hello' })).toEqual({ kind: 'failed', failure: 'not_delivered' });
    expect(h.sidecar.of('writeRecord')).toEqual([
      expect.objectContaining({ state: 'queued', text: 'hello' }),
      { state: 'removed', session_id: SESSION, box: 'chat_view', text: null, reason: 'not_delivered', screen: null, send_now: false, entered_at: null },
    ]);
    expect(h.queue.snapshot()).toEqual({ queues: [], returned: [] });
    expect(h.pushes.every((pushed) => pushed.returned.length === 0)).toBe(true);
  });

  it('puts a new text behind the older items of its tab, though the sidecar answers to_type', async () => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'unsent_text' }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'after it' }))
      .toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason: 'unsent_text' });
    expect(h.typing.texts).toEqual([]);
    expect(items(h).map((item) => item.id)).toEqual(['ts_1', RECORD_1]);
    /* Another tab's queue doesn't hold it. */
    expect(await h.queue.type({ sessionId: OTHER, box: 'dock', text: 'elsewhere' })).toMatchObject({ kind: 'typed' });
  });

  it('writes a typed record written again while no sidecar answers, three times at most', async () => {
    const h = harness();
    let written = 0;
    h.sidecar.recordWith = (_id, body) => {
      if (body.state === 'queued') return answered(recordAnswer());
      written += 1;
      return written < 3 ? UNAVAILABLE : answered(recordAnswer({ state: 'written', delivered: null }));
    };
    const typed = h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' });
    await h.clock.advance(5_000);
    expect(await typed).toMatchObject({ kind: 'typed' });
    expect(written).toBe(3);
    written = -10;
    const again = h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' });
    await h.clock.advance(5_000);
    expect(await again).toMatchObject({ kind: 'typed' });
    expect(written).toBe(-7);
  });
});

/* Section 1.1's rule, as the release check meets it: each row's sidecar
   answer or typing hold, for a tray send and a text send. */
describe.each(['tray', 'text'] as const)('the release check of a queued %s send', (kind) => {
  async function queued(reason: SendHoldReason = 'no_input_state') {
    const h = harness();
    const id = await queueItem(h, kind, reason);
    h.sidecar.calls.length = 0;
    return { h, id };
  }

  /* The sidecar's answer to the head's release check. */
  function answerWith(h: Harness, delivered: 'to_type' | 'queued' | 'held', fields: { reason?: SendHoldReason; writerState?: 'idle' | 'working' } = {}) {
    const reason = fields.reason ?? null;
    const writerState = delivered === 'to_type' ? fields.writerState ?? 'idle' : null;
    h.sidecar.releaseWith = () => answered(trayAnswer({
      delivered, reason: delivered === 'held' ? 'tab_gone' : reason, writer_state: writerState, parts: delivered === 'held' ? [] : PARTS,
    }));
    const before = h.sidecar.recordWith;
    h.sidecar.recordWith = (id, body) => (body.state !== 'queued' ? before(id, body) : answered(recordAnswer(delivered === 'held'
      ? { state: 'tab_gone', delivered: null, writerState: null }
      : { delivered, reason, writerState })));
  }

  function released(h: Harness): unknown[] {
    return kind === 'tray' ? h.sidecar.of('release') : h.sidecar.of('writeRecord').filter((body) => (body as SendRecordWrite).state === 'queued');
  }

  it.each<[string, 'idle' | 'working', 'typed' | 'next_step']>([
    ['an idle writer, as the agent list reads it afresh', 'idle', 'typed'],
    ["a writer the user's Stop left idle", 'idle', 'typed'],
    ['a working writer with no ask open', 'working', 'next_step'],
  ])('types the head item for %s, and the item leaves', async (_name, writerState) => {
    const { h, id } = await queued();
    answerWith(h, 'to_type', { writerState });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    expect(released(h)).toEqual([kind === 'tray' ? { screen: TURN, send_now: false } : expect.objectContaining({ screen: TURN, send_now: false })]);
    if (kind === 'tray') {
      expect(h.typing.trays).toEqual([expect.objectContaining({ pageId: 'pg_1', sendNow: false, sendAnyway: false, target: TARGET })]);
      expect(h.typing.trays[0].answer.writer_state).toBe(writerState);
    } else {
      expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: id, writerState, sendAnyway: false })]);
      expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'written', entered_at: ENTERED, send_now: false });
    }
    expect(h.queue.snapshot().returned).toEqual([]);
  });

  it.each<[SendHoldReason]>([['needs_you'], ['no_input_state'], ['stopped']])(
    'keeps the item, and types nothing, while the sidecar answers %s',
    async (reason) => {
      const { h } = await queued(reason === 'no_input_state' ? 'needs_you' : 'no_input_state');
      answerWith(h, 'queued', { reason });
      await h.clock.advance(SEND_QUEUE_POLL_MS);
      expect(items(h)).toEqual([expect.objectContaining({ reason })]);
      expect(h.typing.trays.length + h.typing.texts.length).toBe(0);
      expect(h.pushes.at(-1)?.queues[0].items[0].reason).toBe(reason);
    },
  );

  it.each<[string, SendHoldReason, Record<string, unknown>]>([
    ['factory-m0 froze the tab', 'writer_paused', {}],
    ['a draft in the input', 'unsent_text', {}],
    ['a menu on the screen', 'input_not_clear', { screen: 'menu' }],
    ['the agent list shows the writer waiting on the user', 'needs_you', {}],
  ])("keeps the item when desktop main's checks hold it for %s", async (_name, reason, screen) => {
    const { h } = await queued();
    answerWith(h, 'to_type');
    h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason, ...screen });
    h.typing.textWith = () => ({ kind: 'held', reason, ...screen });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason, ...screen })]);
  });

  it('takes the item out when its terminal is gone, and gives a text its words back', async () => {
    const { h, id } = await queued();
    answerWith(h, 'held');
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    expect(h.queue.snapshot().returned).toEqual(kind === 'tray' ? [] : [{
      id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'agent_ended', returnedAt: WALL,
    }]);
  });

  /* A resumable exit closes the hosted tab, after which the sidecar answers
     a release `tab_gone`: a check then would drop the item the exit kept. */
  it('checks nothing after a resumable exit while the terminal is gone, and keeps the item', async () => {
    const { h, id } = await queued();
    answerWith(h, 'held');
    h.terminals.delete(SESSION);
    await h.queue.agentEnded(SESSION, true);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
    expect(h.sidecar.calls).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'stopped' })]);
    expect(h.queue.snapshot().returned).toEqual([]);
    expect(h.typing.trays.length + h.typing.texts.length).toBe(0);
  });

  it('checks and types the item at the next poll once Resume brings the terminal back', async () => {
    const { h } = await queued();
    h.terminals.delete(SESSION);
    await h.queue.agentEnded(SESSION, true);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(released(h)).toEqual([]);
    h.terminals.add(SESSION);
    answerWith(h, 'to_type');
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(released(h)).toHaveLength(1);
    expect(h.typing.trays.length + h.typing.texts.length).toBe(1);
    expect(items(h)).toEqual([]);
  });

  it('takes the item out when the typing finds the terminal gone', async () => {
    const { h } = await queued();
    answerWith(h, 'to_type');
    h.typing.trayWith = ({ answer }) => ({ kind: 'returned', sendId: answer.send_id, agentName: answer.agent_name, reason: 'tab_gone', staleNoteIds: [] });
    h.typing.textWith = () => ({ kind: 'tab_gone' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    if (kind === 'text') {
      expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'tab_gone' });
      expect(h.queue.snapshot().returned).toEqual([expect.objectContaining({ cause: 'agent_ended' })]);
    }
  });

  /* A hold after Cowork's first key never queues the item again. */
  it("takes the item out for a typing stopped after Cowork's first key", async () => {
    const { h } = await queued();
    answerWith(h, 'to_type');
    h.typing.trayWith = ({ answer }) => ({
      kind: 'returned', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear', staleNoteIds: [], leftover: true,
    });
    h.typing.textWith = () => ({ kind: 'stopped', leftover: true });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    if (kind === 'tray') {
      expect(h.sidecar.of('writeRecord')).toEqual([]);
      expect(h.queue.snapshot().returned).toEqual([]);
    } else {
      expect(h.sidecar.of('writeRecord').at(-1)).toEqual({
        state: 'removed', session_id: SESSION, box: 'chat_view', text: null, reason: 'not_delivered', screen: null, send_now: false, entered_at: null,
      });
      /* The words come back once, with the cause their line names. */
      expect(h.queue.snapshot().returned).toEqual([{
        id: RECORD_1, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'not_delivered', returnedAt: WALL,
      }]);
      await h.clock.advance(SEND_QUEUE_POLL_MS * 2);
      expect(h.queue.snapshot().returned).toHaveLength(1);
    }
  });

  it.each<[string, SidecarAnswer<never>]>([
    ['not_found', refused(404, 'not_found')],
    ['send_not_queued', refused(409, 'send_not_queued')],
    ['send_record_closed', refused(409, 'send_record_closed')],
  ])('drops the item, with nothing returned, when the check is answered %s', async (_name, answer) => {
    const { h } = await queued();
    h.sidecar.releaseWith = () => answer;
    h.sidecar.recordWith = () => answer;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    expect(h.queue.snapshot().returned).toEqual([]);
    expect(h.typing.trays.length + h.typing.texts.length).toBe(0);
  });

  it.each<[string, SidecarAnswer<never>]>([
    ['no answer', UNAVAILABLE],
    ['a refusal that names no drop', refused(422, 'invalid_argument')],
  ])('keeps the item as it was for %s', async (_name, answer) => {
    const { h } = await queued('needs_you');
    h.sidecar.releaseWith = () => answer;
    h.sidecar.recordWith = () => answer;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
  });

  it("types the item within 2 s of the user's answer, at the 1 s checks", async () => {
    const { h } = await queued('needs_you');
    answerWith(h, 'queued', { reason: 'needs_you' });
    await h.clock.advance(1_400);
    expect(items(h)).toHaveLength(1);
    /* The user answers the dialog 1.4 s in. */
    answerWith(h, 'to_type');
    await h.clock.advance(1_000);
    expect(items(h)).toEqual([]);
    expect(h.typing.trays.length + h.typing.texts.length).toBe(1);
  });
});

describe('the release checks', () => {
  it('check only the head item, every second, and stop once the queues are empty', async () => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'needs_you' }));
    h.queue.join(trayJoin({ sendId: 'ts_2', reason: 'needs_you' }));
    h.sidecar.releaseWith = (sendId) => answered(trayAnswer({ send_id: sendId, delivered: 'queued', reason: 'needs_you', writer_state: null }));
    expect(h.sidecar.calls).toEqual([]);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.calls.map((call) => call.id)).toEqual(['ts_1', 'ts_1', 'ts_1']);
    h.sidecar.releaseWith = (sendId) => answered(trayAnswer({ send_id: sendId }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.trays.map((release) => release.answer.send_id)).toEqual(['ts_1']);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.trays.map((release) => release.answer.send_id)).toEqual(['ts_1', 'ts_2']);
    expect(items(h)).toEqual([]);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.clock.pending).toBe(0);
  });

  it('keep the order: a tray send and a text send type oldest first', async () => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'needs_you' }));
    const id = await queueText(h, 'needs_you');
    const order: string[] = [];
    h.typing.trayWith = ({ answer }) => {
      order.push(answer.send_id);
      return { kind: 'typed', sendId: answer.send_id, agentName: 'build-7', state: 'typed' };
    };
    h.typing.textWith = (typing) => {
      order.push(typing.recordId);
      return { kind: 'typed', state: 'typed', enteredAt: ENTERED };
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS * 2);
    expect(order).toEqual(['ts_1', id]);
  });

  it("check each tab's head, one call per tab", async () => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'needs_you' }));
    h.queue.join(trayJoin({ sendId: 'ts_9', sessionId: OTHER, reason: 'needs_you' }));
    h.sidecar.releaseWith = (sendId) => answered(trayAnswer({
      send_id: sendId, session_id: sendId === 'ts_9' ? OTHER : SESSION, delivered: 'queued', reason: 'needs_you', writer_state: null,
    }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.calls.map((call) => call.id).sort()).toEqual(['ts_1', 'ts_9']);
  });

  it('run one at a time per tab: a check still typing gets no second check', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    let finish!: () => void;
    h.typing.trayWith = ({ answer }) => new Promise((resolve) => {
      finish = () => resolve({ kind: 'typed', sendId: answer.send_id, agentName: 'build-7', state: 'typed' });
    });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 4);
    expect(h.sidecar.of('release')).toHaveLength(1);
    finish();
    await settle();
    expect(items(h)).toEqual([]);
  });

  it('type nothing for an answer that names another session', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    h.sidecar.releaseWith = () => answered(trayAnswer({ session_id: OTHER }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.trays).toEqual([]);
    expect(items(h)).toHaveLength(1);
  });
});

/* Section 1.2's table, per hold reason. */
describe('Send now', () => {
  it.each(['tray', 'text'] as const)('types a no_input_state %s send at once, and marks it send_now', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind);
    h.sidecar.calls.length = 0;
    h.sidecar.releaseWith = (_id, body) => answered(trayAnswer({ writer_state: body.send_now ? 'working' : null, delivered: body.send_now ? 'to_type' : 'queued' }));
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
      ? recordAnswer({ delivered: body.send_now ? 'to_type' : 'queued', reason: 'no_input_state', writerState: 'working' })
      : recordAnswer({ state: 'written', delivered: null }));
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'next_step' });
    expect(items(h)).toEqual([]);
    if (kind === 'tray') {
      expect(h.sidecar.of('release')).toEqual([{ screen: TURN, send_now: true }]);
      expect(h.typing.trays[0]).toMatchObject({ sendNow: true });
    } else {
      expect(h.sidecar.of('writeRecord')).toEqual([
        expect.objectContaining({ state: 'queued', send_now: true }), expect.objectContaining({ state: 'written', send_now: true }),
      ]);
    }
  });

  it.each(['tray', 'text'] as const)('stays off for a %s send that waits on a dialog', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind, 'needs_you');
    h.sidecar.calls.length = 0;
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(h.sidecar.calls.filter((call) => (call.body as { send_now?: boolean }).send_now)).toEqual([]);
  });

  it.each<[string, (h: Harness) => void]>([
    ["the agent list's last poll shows the writer waiting on the user", (h) => {
      h.state.lastPoll = { seq: 1, at: WALL, turnIndex: 1, harnessSessionId: 'h-1', status: 'busy', waitingFor: 'permission prompt' };
    }],
    ['the screen shows a dialog', (h) => { h.typing.screenWith = () => ({ turn: null, dialog: true }); }],
  ])('answers dialog_open, and asks the sidecar nothing, while %s', async (_name, arrange) => {
    const h = harness();
    h.queue.join(trayJoin());
    arrange(h);
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(h.sidecar.of('release').filter((body) => (body as TrayRelease).send_now)).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'no_input_state' })]);
  });

  it.each(['tray', 'text'] as const)('answers dialog_open when the sidecar answers a %s send needs_you, and keeps it so', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind);
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
  });

  it("answers dialog_open when desktop main's screen check holds the typing at a dialog", async () => {
    const h = harness();
    h.queue.join(trayJoin());
    h.typing.trayWith = ({ answer }) => ({
      kind: 'queued', sendId: answer.send_id, agentName: 'build-7', reason: 'input_not_clear', detail: 'screen', screen: 'dialog',
    });
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', screen: 'dialog' })]);
  });

  it('still lets a draft hold the item', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: 'build-7', reason: 'unsent_text' });
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'unsent_text' });
  });

  it.each<[SendHoldReason]>([['stopped'], ['writer_paused'], ['unsent_text'], ['input_not_clear']])(
    'is off for %s: it answers the item as it waits and asks the sidecar nothing',
    async (reason) => {
      const h = harness();
      h.queue.join(trayJoin({ reason }));
      expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason });
      expect(h.sidecar.of('release').filter((body) => (body as TrayRelease).send_now)).toEqual([]);
    },
  );

  it('types nothing into a tab whose terminal is gone', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    h.terminals.clear();
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'no_input_state' });
    expect(h.typing.trays).toEqual([]);
  });
});

describe('Send anyway', () => {
  it.each(['tray', 'text'] as const)('types an unsent_text %s send after the draft', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind, 'unsent_text');
    expect(await h.queue.act({ action: 'send_anyway', id })).toEqual({ kind: 'typed', state: 'typed' });
    if (kind === 'tray') expect(h.typing.trays[0]).toMatchObject({ sendAnyway: true, sendNow: false });
    else expect(h.typing.texts[0]).toMatchObject({ sendAnyway: true });
    expect(items(h)).toEqual([]);
  });

  it.each<[SendHoldReason]>([['needs_you'], ['no_input_state'], ['stopped'], ['writer_paused'], ['input_not_clear']])(
    'is not offered for %s, and types nothing',
    async (reason) => {
      const h = harness();
      h.queue.join(trayJoin({ reason }));
      expect(await h.queue.act({ action: 'send_anyway', id: 'ts_1' })).toEqual({ kind: 'queued', reason });
      expect(h.typing.trays).toEqual([]);
    },
  );
});

describe('Edit', () => {
  it.each<[SendHoldReason]>([['needs_you'], ['no_input_state'], ['stopped'], ['writer_paused'], ['unsent_text'], ['input_not_clear']])(
    "writes a %s text send's new text to its record, and checks the head at once",
    async (reason) => {
      const h = harness();
      const id = await queueText(h, reason);
      h.sidecar.calls.length = 0;
      h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason, writerState: null }));
      expect(await h.queue.act({ action: 'edit_text', id, text: 'run only the unit tests' })).toEqual({ kind: 'edited' });
      expect(h.sidecar.calls[0]).toEqual({ route: 'writeRecord', id, body: {
        state: 'queued', session_id: SESSION, box: 'chat_view', text: 'run only the unit tests', reason: null, screen: null, send_now: false, entered_at: null,
      } });
      expect(items(h)).toEqual([expect.objectContaining({ text: 'run only the unit tests', reason })]);
      await settle();
      /* The check at once after the action. */
      expect(h.sidecar.of('writeRecord')).toHaveLength(2);
    },
  );

  it.each<[string, 'command' | 'empty' | 'too_long']>([
    ['/compact', 'command'], ['  ', 'empty'], ['x'.repeat(SEND_RECORD_TEXT_MAX_CHARS + 1), 'too_long'],
  ])('refuses the new text %#, and writes nothing', async (text, refusal) => {
    const h = harness();
    const id = await queueText(h);
    h.sidecar.calls.length = 0;
    expect(await h.queue.act({ action: 'edit_text', id, text })).toEqual({ kind: 'refused', refusal });
    expect(h.sidecar.of('writeRecord').filter((body) => (body as SendRecordWrite).text === text)).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ text: 'run the tests again' })]);
  });

  it('drops a text send whose record closed, and answers not_queued', async () => {
    const h = harness();
    const id = await queueText(h);
    h.sidecar.recordWith = () => refused(409, 'send_record_closed');
    expect(await h.queue.act({ action: 'edit_text', id, text: 'new' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(items(h)).toEqual([]);
  });

  it("posts a tray send's edited notes and keeps it queued", async () => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'needs_you' }));
    expect(await h.queue.act({ action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: 'tighter' }, { noteId: 'tn_2', note: null }] }))
      .toEqual({ kind: 'edited' });
    expect(h.sidecar.calls[0]).toEqual({ route: 'editNotes', id: 'ts_1', body: { notes: [{ note_id: 'tn_1', note: 'tighter' }, { note_id: 'tn_2', note: null }] } });
    expect(items(h)).toHaveLength(1);
  });

  it.each<[string, SidecarAnswer<never>, unknown, number]>([
    ['a send no longer queued', refused(409, 'send_not_queued'), { kind: 'refused', refusal: 'not_queued' }, 0],
    ['an unknown note', refused(422, 'invalid_argument'), { kind: 'failed', failure: 'unavailable' }, 1],
    ['no answer', UNAVAILABLE, { kind: 'failed', failure: 'unavailable' }, 1],
  ])('answers an Edit of notes for %s', async (_name, answer, outcome, left) => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'needs_you' }));
    h.sidecar.notesWith = () => answer;
    expect(await h.queue.act({ action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: 'x' }] })).toEqual(outcome);
    expect(items(h)).toHaveLength(left);
  });

  it('answers not_queued for an Edit of the wrong kind', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    const id = await queueText(h);
    expect(await h.queue.act({ action: 'edit_text', id: 'ts_1', text: 'x' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(await h.queue.act({ action: 'edit_notes', id, notes: [{ noteId: 'tn_1', note: 'x' }] })).toEqual({ kind: 'refused', refusal: 'not_queued' });
  });
});

describe('Remove', () => {
  it('returns a tray send to the tray with removed_by_user', async () => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'stopped' }));
    expect(await h.queue.act({ action: 'remove', id: 'ts_1' })).toEqual({ kind: 'removed', text: null });
    expect(h.sidecar.calls).toEqual([{ route: 'deliver', id: 'ts_1', body: {
      result: 'removed', reason: 'removed_by_user', at: null, entered_at: null, evidence: null,
    } }]);
    expect(h.queue.snapshot()).toEqual({ queues: [], returned: [] });
  });

  it('gives a text send its words back, closes its record removed, and lists the words for the box', async () => {
    const h = harness();
    const id = await queueText(h, 'writer_paused');
    expect(await h.queue.act({ action: 'remove', id })).toEqual({ kind: 'removed', text: 'run the tests again' });
    expect(h.sidecar.of('writeRecord').at(-1)).toEqual({
      state: 'removed', session_id: SESSION, box: 'chat_view', text: null, reason: 'removed_by_user', screen: null, send_now: false, entered_at: null,
    });
    expect(h.queue.snapshot()).toEqual({ queues: [], returned: [{
      id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'removed_by_user', returnedAt: WALL,
    }] });
  });

  it.each<[string, SidecarAnswer<never>]>([
    ['not_found', refused(404, 'not_found')], ['send_not_queued', refused(409, 'send_not_queued')], ['delivery_conflict', refused(409, 'delivery_conflict')],
  ])('takes out a tray send the sidecar answers %s, and answers not_queued', async (_name, answer) => {
    const h = harness();
    h.queue.join(trayJoin());
    h.sidecar.deliverWith = () => answer;
    expect(await h.queue.act({ action: 'remove', id: 'ts_1' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(items(h)).toEqual([]);
  });

  it('keeps the item when no sidecar answers', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    const id = await queueText(h);
    h.sidecar.deliverWith = () => UNAVAILABLE;
    h.sidecar.recordWith = () => UNAVAILABLE;
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'no_input_state', writer_state: null }));
    expect(await h.queue.act({ action: 'remove', id: 'ts_1' })).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(await h.queue.act({ action: 'remove', id })).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(items(h)).toHaveLength(2);
    expect(h.queue.snapshot().returned).toEqual([]);
  });
});

describe('returned words', () => {
  it('leave the list once the box takes them, and only the current store sees them', async () => {
    const h = harness();
    const id = await queueText(h);
    await h.queue.act({ action: 'remove', id });
    h.state.scope = 'account:other';
    expect(h.queue.snapshot().returned).toEqual([]);
    /* Another store's take leaves this store's words. */
    expect(await h.queue.act({ action: 'take_returned', id })).toEqual({ kind: 'taken' });
    h.state.scope = SCOPE;
    expect(h.queue.snapshot().returned).toEqual([expect.objectContaining({ id })]);
    const pushed = h.pushes.length;
    expect(await h.queue.act({ action: 'take_returned', id })).toEqual({ kind: 'taken' });
    expect(h.queue.snapshot().returned).toEqual([]);
    expect(h.pushes).toHaveLength(pushed + 1);
    expect(h.pushes.at(-1)?.returned).toEqual([]);
  });

  /* The window takes Remove's words from its answer, then takes them from
     the list whether the list holds them or not. */
  it('answer taken, with no push, for words already taken or never listed, after a quit too', async () => {
    const h = harness();
    const id = await queueText(h);
    await h.queue.act({ action: 'remove', id });
    expect(await h.queue.act({ action: 'take_returned', id })).toEqual({ kind: 'taken' });
    const pushed = h.pushes.length;
    expect(await h.queue.act({ action: 'take_returned', id })).toEqual({ kind: 'taken' });
    expect(await h.queue.act({ action: 'take_returned', id: RECORD_2 })).toEqual({ kind: 'taken' });
    h.queue.stop();
    expect(await h.queue.act({ action: 'take_returned', id })).toEqual({ kind: 'taken' });
    expect(h.pushes).toHaveLength(pushed);
  });

  it('answer not_queued for an action on an id no queue holds', async () => {
    const h = harness();
    expect(await h.queue.act({ action: 'send_now', id: 'ts_404' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(await h.queue.act({ action: 'remove', id: RECORD_2 })).toEqual({ kind: 'refused', refusal: 'not_queued' });
  });
});

describe('the snapshot', () => {
  it("lists each tab's items oldest first, with a tray send's summary and a held item's blocker", async () => {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'input_not_clear', screen: 'menu' }));
    const id = await queueText(h, 'input_not_clear');
    h.queue.join(trayJoin({ sendId: 'ts_9', sessionId: OTHER, agentName: 'review-2', noteCount: 1 }));
    expect(h.queue.snapshot()).toEqual({
      queues: [
        { sessionId: SESSION, agentName: 'build-7', items: [
          {
            kind: 'tray', id: 'ts_1', sessionId: SESSION, agentName: 'build-7', pageId: 'pg_1', noteCount: 2,
            summary: 'Notes on the intro (ts_1):', reason: 'input_not_clear', queuedAt: WALL, screen: 'menu',
          },
          { kind: 'text', id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', reason: 'input_not_clear', queuedAt: WALL },
        ] },
        { sessionId: OTHER, agentName: 'review-2', items: [{
          kind: 'tray', id: 'ts_9', sessionId: OTHER, agentName: 'review-2', pageId: 'pg_1', noteCount: 1,
          summary: 'Notes on the intro (ts_1):', reason: 'no_input_state', queuedAt: WALL,
        }] },
      ],
      returned: [],
    });
    expect(h.pushes).toHaveLength(3);
    expect(h.pushes.at(-1)).toEqual(h.queue.snapshot());
  });

  it("takes a tray send that joins again as the same item with its new reason", async () => {
    const h = harness();
    h.queue.join(trayJoin());
    h.queue.join(trayJoin({ reason: 'unsent_text' }));
    expect(items(h)).toEqual([expect.objectContaining({ id: 'ts_1', reason: 'unsent_text' })]);
  });

  it('answers the reason the head waits for, or null for an empty queue', async () => {
    const h = harness();
    expect(h.queue.waiting(SESSION)).toBeNull();
    h.queue.join(trayJoin({ reason: 'stopped' }));
    h.queue.join(trayJoin({ sendId: 'ts_2', reason: 'needs_you' }));
    expect(h.queue.waiting(SESSION)).toBe('stopped');
    expect(h.queue.waiting(OTHER)).toBeNull();
  });
});

describe('the drains', () => {
  async function filled() {
    const h = harness();
    h.queue.join(trayJoin({ reason: 'needs_you' }));
    const id = await queueText(h, 'needs_you');
    h.queue.join(trayJoin({ sendId: 'ts_9', sessionId: OTHER }));
    h.sidecar.calls.length = 0;
    return { h, id };
  }

  it('keep the queue of a resumable exit, each item held as stopped, and report nothing', async () => {
    const { h } = await filled();
    await h.queue.agentEnded(SESSION, true);
    expect(h.queue.snapshot().queues[0].items.map((item) => item.reason)).toEqual(['stopped', 'stopped']);
    expect(h.sidecar.calls).toEqual([]);
    expect(h.queue.waiting(SESSION)).toBe('stopped');
  });

  it('drain the tab at End agent or an exit that cannot resume: tab_gone, and the words back to their box', async () => {
    const { h, id } = await filled();
    await h.queue.agentEnded(SESSION, false);
    expect(h.sidecar.calls).toEqual(expect.arrayContaining([
      { route: 'deliver', id: 'ts_1', body: { result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null } },
      { route: 'writeRecord', id, body: expect.objectContaining({ state: 'tab_gone', reason: null, text: null }) },
    ]));
    expect(h.sidecar.calls).toHaveLength(2);
    expect(h.queue.snapshot()).toEqual({
      queues: [expect.objectContaining({ sessionId: OTHER })],
      returned: [expect.objectContaining({ id, cause: 'agent_ended', text: 'run the tests again', box: 'chat_view' })],
    });
    /* Nothing more types for the drained tab. */
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.calls.filter((call) => call.route === 'release').map((call) => call.id)).toEqual(['ts_9']);
  });

  it('drain after the typing a check started, never under it', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    h.queue.join(trayJoin({ sendId: 'ts_2' }));
    let finish!: () => void;
    h.typing.trayWith = ({ answer }) => new Promise((resolve) => {
      finish = () => resolve({ kind: 'typed', sendId: answer.send_id, agentName: 'build-7', state: 'typed' });
    });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    const draining = h.queue.agentEnded(SESSION, false);
    await settle();
    expect(h.sidecar.of('deliver')).toEqual([]);
    finish();
    await draining;
    expect(h.sidecar.calls.filter((call) => call.route === 'deliver').map((call) => call.id)).toEqual(['ts_2']);
  });

  it('drain every tab at sign-out or an account switch with switched_accounts, without waiting for a typing', async () => {
    const { h, id } = await filled();
    h.sidecar.gate = new Promise(() => {});
    void h.clock.advance(SEND_QUEUE_POLL_MS);
    await settle();
    await h.queue.drainForSwitch();
    const reports = h.sidecar.calls.filter((call) => call.route !== 'release' && (call.body as { state?: string }).state !== 'queued');
    expect(reports).toEqual(expect.arrayContaining([
      { route: 'deliver', id: 'ts_1', body: { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, evidence: null } },
      { route: 'deliver', id: 'ts_9', body: { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, evidence: null } },
      { route: 'writeRecord', id, body: expect.objectContaining({ state: 'removed', reason: 'switched_accounts' }) },
    ]));
    expect(h.queue.snapshot()).toEqual({
      queues: [], returned: [expect.objectContaining({ id, cause: 'switched_accounts' })],
    });
  });

  it('type nothing for a check the sidecar answers after the drain, and return a send it released', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    let answer!: () => void;
    h.sidecar.gate = new Promise((resolve) => { answer = resolve; });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    await h.queue.drainForSwitch();
    answer();
    await settle();
    expect(h.typing.trays).toEqual([]);
    expect(h.sidecar.calls.filter((call) => call.route === 'deliver').map((call) => call.body)).toEqual([
      { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, evidence: null },
      { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null },
    ]);
  });

  it('type nothing for a check the sidecar answers after the quit, and report nothing', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    let answer!: () => void;
    h.sidecar.gate = new Promise((resolve) => { answer = resolve; });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    h.queue.stop();
    answer();
    await settle();
    expect(h.typing.trays).toEqual([]);
    expect(h.sidecar.calls.map((call) => call.route)).toEqual(['release']);
  });

  it('stop at quit: no more checks, actions or reports', async () => {
    const { h, id } = await filled();
    h.queue.stop();
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.calls).toEqual([]);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hi' })).toEqual({ kind: 'failed', failure: 'unavailable' });
    await h.queue.agentEnded(SESSION, false);
    await h.queue.drainForSwitch();
    h.queue.join(trayJoin({ sendId: 'ts_3' }));
    expect(h.sidecar.calls).toEqual([]);
    expect(h.clock.pending).toBe(0);
  });

  it('report a drain no sidecar answers once, and still empty the queue', async () => {
    const { h } = await filled();
    h.sidecar.deliverWith = () => UNAVAILABLE;
    h.sidecar.recordWith = () => UNAVAILABLE;
    await h.queue.agentEnded(SESSION, false);
    expect(h.sidecar.calls).toHaveLength(2);
    expect(h.queue.snapshot().queues.map((queue) => queue.sessionId)).toEqual([OTHER]);
  });
});

describe('the restart return', () => {
  function startAnswer(): QueuedAtStart {
    return {
      traySendIds: ['ts_old'],
      records: [{ recordId: RECORD_2, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'left from the last run' }],
    };
  }

  it('returns each queued tray send with restarted, closes each record removed, and gives its words back; nothing types', async () => {
    const h = harness();
    h.sidecar.queuedWith = () => answered(startAnswer());
    await h.queue.startRead();
    expect(h.sidecar.calls).toEqual([
      { route: 'queuedSends', id: null, body: null },
      { route: 'deliver', id: 'ts_old', body: { result: 'removed', reason: 'restarted', at: null, entered_at: null, evidence: null } },
      { route: 'writeRecord', id: RECORD_2, body: {
        state: 'removed', session_id: SESSION, box: 'dock', text: null, reason: 'restarted', screen: null, send_now: false, entered_at: null,
      } },
    ]);
    expect(h.queue.snapshot()).toEqual({ queues: [], returned: [{
      id: RECORD_2, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'left from the last run', cause: 'restarted', returnedAt: WALL,
    }] });
    expect(h.typing.trays.length + h.typing.texts.length).toBe(0);
  });

  it('reads once per app run, and again only when no answer came', async () => {
    const h = harness();
    h.sidecar.queuedWith = () => UNAVAILABLE;
    await h.queue.startRead();
    h.sidecar.queuedWith = () => answered({ traySendIds: [], records: [] });
    await h.queue.startRead();
    await h.queue.startRead();
    expect(h.sidecar.of('queuedSends')).toHaveLength(2);
  });

  it('leaves the items this run already queues, and keeps words whose record no sidecar closed out of the list', async () => {
    const h = harness();
    h.queue.join(trayJoin());
    h.sidecar.queuedWith = () => answered({ ...startAnswer(), traySendIds: ['ts_1', 'ts_old'] });
    h.sidecar.recordWith = () => UNAVAILABLE;
    await h.queue.startRead();
    expect(h.sidecar.of('deliver')).toEqual([expect.objectContaining({ reason: 'restarted' })]);
    expect(h.sidecar.calls.filter((call) => call.route === 'deliver').map((call) => call.id)).toEqual(['ts_old']);
    expect(h.queue.snapshot().returned).toEqual([]);
    expect(items(h)).toHaveLength(1);
  });
});

describe("the queue's sidecar calls", () => {
  function fetched(answer: (path: string, init: RequestInit) => Response) {
    const calls: Array<{ readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: unknown }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return answer(new URL(url).pathname, init ?? {});
    });
    let target: SidecarTarget | null = TARGET;
    const sidecar = createSendQueueSidecar({ fetch: fetch as unknown as typeof globalThis.fetch, sidecar: () => target });
    return { calls, sidecar, gone: () => { target = null; } };
  }

  const ROW = {
    record_id: RECORD_1, session_id: SESSION, agent_name: 'build-7', box: 'dock', state: 'queued', reason: 'needs_you', text: 'hi',
    created_at: WALL, updated_at: WALL, written_at: null,
  };

  it('posts a release with the proof headers and the signed-in assertion, and reads the answer', async () => {
    const f = fetched(() => Response.json(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null })));
    expect(await f.sidecar.release('ts_1', { screen: TURN, send_now: true }))
      .toEqual(answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null })));
    expect(f.calls).toEqual([{
      url: `${TARGET.origin}${trayReleasePath('ts_1')}`, method: 'POST',
      headers: expect.objectContaining({ authorization: 'Bearer b-1', [FACTORY_SIGNED_IN_HEADER.toLowerCase()]: '1' }),
      body: { screen: TURN, send_now: true },
    }]);
  });

  it('puts a record write and reads its answer', async () => {
    const f = fetched(() => Response.json({
      record: ROW, delivered: 'queued', harness: 'claude_code', writer_state: null, asked_since_prompt: false, recent_prompts: [],
    }));
    const body: SendRecordWrite = {
      state: 'queued', session_id: SESSION, box: 'dock', text: 'hi', reason: null, screen: null, send_now: false, entered_at: null,
    };
    expect(await f.sidecar.writeRecord(RECORD_1, body))
      .toEqual(answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null })));
    expect(f.calls[0]).toMatchObject({ url: `${TARGET.origin}${sendRecordPath(RECORD_1)}`, method: 'PUT', body });
  });

  it("posts a delivery and a notes edit, and reads each send's state", async () => {
    const f = fetched(() => Response.json({ send_id: 'ts_1', state: 'returned', reason: 'removed_by_user' }));
    expect(await f.sidecar.deliver('ts_1', { result: 'removed', reason: 'removed_by_user', at: null, entered_at: null, evidence: null }))
      .toEqual(answered('returned'));
    expect(await f.sidecar.editNotes('ts_1', { notes: [{ note_id: 'tn_1', note: 'x' }] })).toEqual(answered('returned'));
    expect(f.calls.map((call) => [call.method, new URL(call.url).pathname])).toEqual([
      ['POST', trayDeliveryPath('ts_1')], ['POST', traySendNotesPath('ts_1')],
    ]);
  });

  it('reads the queued sends at start', async () => {
    const f = fetched(() => Response.json({ tray: [{ send_id: 'ts_old', state: 'queued' }], records: [ROW] }));
    expect(await f.sidecar.queuedSends()).toEqual(answered({
      traySendIds: ['ts_old'], records: [{ recordId: RECORD_1, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'hi' }],
    }));
    expect(f.calls[0]).toMatchObject({ url: `${TARGET.origin}${FACTORY_QUEUED_SENDS_PATH}`, method: 'GET', body: null });
  });

  it.each<[string, () => Response, SidecarAnswer<unknown>]>([
    ['a named refusal', () => Response.json({ detail: 'send_not_queued' }, { status: 409 }), refused(409, 'send_not_queued')],
    ['a record refusal', () => Response.json({ detail: 'send_record_closed' }, { status: 409 }), refused(409, 'send_record_closed')],
    ['a refusal it does not name', () => Response.json({ detail: 'nope' }, { status: 403 }), refused(403, null)],
    ['a 5xx', () => Response.json({}, { status: 503 }), UNAVAILABLE],
    ['a body that does not read', () => Response.json({ delivered: 'later' }), UNAVAILABLE],
  ])('answers %s', async (_name, answer, outcome) => {
    const f = fetched(answer);
    expect(await f.sidecar.release('ts_1', { screen: null, send_now: false })).toEqual(outcome);
  });

  it('answers unavailable, and calls nothing, with no proven sidecar', async () => {
    const f = fetched(() => Response.json({}));
    f.gone();
    expect(await f.sidecar.queuedSends()).toEqual(UNAVAILABLE);
    expect(f.calls).toEqual([]);
  });

  it('refuses a start read whose record carries no text', async () => {
    const f = fetched(() => Response.json({ tray: [], records: [{ ...ROW, text: null }] }));
    expect(await f.sidecar.queuedSends()).toEqual(UNAVAILABLE);
  });

  it('makes record ids the sidecar takes', () => {
    const ids = new Set(Array.from({ length: 20 }, () => newSendRecordId()));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id).toMatch(SEND_RECORD_ID_PATTERN);
  });
});
