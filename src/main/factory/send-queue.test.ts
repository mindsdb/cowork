import { describe, expect, expectTypeOf, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import {
  FACTORY_QUEUED_SENDS_PATH,
  TRAY_RELEASE_ATTEMPT_ID_PATTERN,
  SEND_RECORD_ID_PATTERN,
  SEND_RECORD_TEXT_MAX_CHARS,
  sendRecordPath,
  sendRecordTakenPath,
  trayDeliveryPath,
  trayReleasePath,
  traySendNotesPath,
  type SendRecordRefusal,
  type SendRecordState,
  type SendRecordWrite,
  type TrayDelivery,
  type TrayNotesEdit,
  type TrayPart,
  type TrayRelease,
  type TrayScreenRead,
  type HostedTraySendAnswer as TraySendAnswer,
  type TraySendState,
  type TrayRefusal,
  type TrayHoldReason,
  type TrayWriterHarness,
} from '../../shared/factory-contract';
import {
  KEEP_PLANNING_LINE, KEY_ECHO_MS, PLAN_APPROVED_LINE, readSendTypeRequest, SEND_QUEUE_EDIT_HOLD_MS, SIGN_OFF_LINE, type CoordinatorLineBox,
  type SendQueueSnapshot, type SendTypeRequest,
} from '../../shared/factory-send-queue';
import type { InputHoldCause, ScreenBlocker, SendNowOff, TraySendOutcome } from '../../shared/factory-tray';
import { FACTORY_SIGNED_IN_HEADER, WINDOW_PROOF_HEADER } from '../../shared/server-launch';
import { AGENT_LIST_POLL_MS } from './agent-list';
import type { ClaudeAgentRead } from './agent-stop';
import type { SidecarTarget } from './launch-client';
import type { InputHold, TypingTerminal } from './launcher';
import { createRedirectCounter, type PromptInput, type SendContext } from './redirects';
import {
  changedSendRecord, createSendQueue, createSendQueueSidecar, newReleaseAttemptId, newSendRecordId, parseQueuedSends, returnCauseOf, SEND_QUEUE_INPUT_RECHECK_MS, SEND_QUEUE_POLL_MS,
  type QueuedAtStart, type RecordAnswer, type RecordWords, type SendQueueClock, type SendQueueSidecar, type SidecarAnswer, type TrayJoin,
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
    state: 'queued', reason: null, agentName: 'build-7', text: null, delivered: 'to_type', harness: 'claude_code', writerState: 'idle',
    askedSincePrompt: false, recentPrompts: [], ...overrides,
  };
}

function answered<T>(value: T): SidecarAnswer<T> {
  return { kind: 'answered', value, target: TARGET };
}

function refused(status: number, refusal: TrayRefusal | SendRecordRefusal | null): SidecarAnswer<never> {
  return { kind: 'refused', status, refusal };
}

const UNAVAILABLE: SidecarAnswer<never> = { kind: 'unavailable' };

type Route = 'release' | 'deliver' | 'editNotes' | 'writeRecord' | 'takeRecord' | 'resolveRecord' | 'queuedSends' | 'recordWords';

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
  takeWith: (recordId: string) => SidecarAnswer<SendRecordState> = () => answered('removed');
  resolveWith: (recordId: string) => SidecarAnswer<SendRecordState> = () => answered('resolved');
  queuedWith: () => SidecarAnswer<QueuedAtStart> = () => answered({ traySends: [], records: [], returned: [] });
  wordsWith: (sessionId: string, recordId: string) => SidecarAnswer<RecordWords | null> = () => answered(null);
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
  async takeRecord(recordId: string) {
    this.calls.push({ route: 'takeRecord', id: recordId, body: null });
    return this.takeWith(recordId);
  }
  async resolveRecord(recordId: string) {
    this.calls.push({ route: 'resolveRecord', id: recordId, body: null });
    return this.resolveWith(recordId);
  }
  async queuedSends() {
    this.calls.push({ route: 'queuedSends', id: null, body: null });
    return this.queuedWith();
  }
  async recordWords(sessionId: string, recordId: string) {
    this.calls.push({ route: 'recordWords', id: recordId, body: sessionId });
    return this.wordsWith(sessionId, recordId);
  }
  of(route: Route): unknown[] {
    return this.calls.filter((call) => call.route === route).map((call) => call.body);
  }
}

/* tray-send.ts's typing, answered as each test sets it. */
class FakeTyping {
  screenWith: (sessionId: string) => TabScreen = () => CLEAR_SCREEN;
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

/* A clear screen whose turn reads idle. */
const CLEAR_SCREEN: TabScreen = { turn: TURN, dialog: false, clear: true, boxText: false, toolWaits: false, blocker: null, unread: null };

/* What a tab at Codex's trust step shows (tray-send.ts's tabScreen). */
const TRUST_STEP_SCREEN: TabScreen = { turn: null, dialog: true, clear: false, boxText: false, toolWaits: false, blocker: 'dialog', unread: null };

/* An agent list poll that reads the writer idle. */
const IDLE_POLL: ClaudeAgentRead = { seq: 1, at: WALL, turnIndex: 1, harnessSessionId: 'h-1', status: 'idle', waitingFor: null };

/* The terminal a release check's own checks read: factory-m0's hold on the
   input, the prompt, the editor mode, and the harness. */
class FakeTerminal {
  harness: TypingTerminal['harness'] = 'claude_code';
  held: InputHold | null = null;
  prompt: PromptInput = { kind: 'clear' };
  /* The user's keys in the tab so far. */
  keys = 0;
  async inputHold(): Promise<InputHold | null> { return this.held; }
  inputMark(): number { return this.keys; }
  typedSince(mark: number): boolean { return this.keys > mark; }
  promptInput(): PromptInput { return this.prompt; }
  /* How long ago the last thing came in the tab (keyAgeMs): by default
     nothing ever did. */
  keyAge: () => number = () => Infinity;
  keyAgeMs(): number { return this.keyAge(); }
  async editorMode(): Promise<'normal'> { return 'normal'; }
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
     each starts settle. Time a timer's work moved on stays, so the clock
     never runs back. */
  async advance(ms: number): Promise<void> {
    const end = this.at + ms;
    await settle();
    for (;;) {
      const next = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.at = Math.max(this.at, next.at);
      this.timers = this.timers.filter((timer) => timer !== next);
      next.run();
      await settle();
    }
    this.at = Math.max(this.at, end);
    await settle();
  }
}

function harness() {
  const sidecar = new FakeSidecar();
  const typing = new FakeTyping();
  const clock = new ManualClock();
  const pushes: SendQueueSnapshot[] = [];
  const terminals = new Set([SESSION, OTHER]);
  const terminal = new FakeTerminal();
  const typesFixedLine = vi.fn<(sessionId: string, text: string) => void>();
  /* The sidecars of other stores, by scope; every other store's calls go to
     `sidecar`. */
  const stores = new Map<string | null, FakeSidecar>();
  const state = {
    scope: SCOPE as string | null, lastPoll: null as ClaudeAgentRead | null, ids: 0, attempts: 0, comesBack: new Set<string>(), trustSteps: new Set<string>(),
  };
  const queue = createSendQueue({
    sidecar,
    storeSidecar: (scope) => stores.get(scope) ?? sidecar,
    typing,
    terminal: (sessionId) => (terminals.has(sessionId) ? (terminal as unknown as TypingTerminal) : null),
    typesFixedLine,
    comesBack: (sessionId) => state.comesBack.has(sessionId),
    trustStep: (sessionId) => state.trustSteps.has(sessionId),
    readAgent: async () => state.lastPoll,
    clock,
    scope: () => state.scope,
    newRecordId: () => `rec_${(state.ids += 1).toString(16).padStart(32, '0')}`,
    newAttemptId: () => `ra_${(state.attempts += 1).toString(16).padStart(32, '0')}`,
    push: (snapshot) => { pushes.push(snapshot); },
  });
  /* A tray send that joins as it starts now. */
  const join = (send: TrayJoin) => queue.join(send, queue.fence());
  return { sidecar, stores, typing, clock, pushes, terminals, terminal, typesFixedLine, state, queue, join };
}

type Harness = ReturnType<typeof harness>;
const RECORD_1 = `rec_${'1'.padStart(32, '0')}`;
const RECORD_2 = `rec_${'2'.padStart(32, '0')}`;

function trayJoin(overrides: Partial<TrayJoin> = {}): TrayJoin {
  return {
    sendId: 'ts_1', sessionId: SESSION, agentName: 'build-7', pageId: 'pg_1', noteCount: 2, reason: 'no_input_state',
    ...overrides,
  };
}

/* Queues a text send the sidecar holds for `reason`. */
async function queueText(h: Harness, reason: TrayHoldReason = 'no_input_state', text = 'run the tests again', sessionId = SESSION) {
  const before = h.sidecar.recordWith;
  h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason, writerState: null }));
  const outcome = await h.queue.type({ sessionId, box: 'chat_view', text });
  h.sidecar.recordWith = before;
  expect(outcome).toMatchObject({ kind: 'queued', reason });
  return outcome.kind === 'queued' ? outcome.id : '';
}

/* Queues one item of the kind, held for `reason`, and answers its id. */
async function queueItem(h: Harness, kind: 'tray' | 'text', reason: TrayHoldReason = 'no_input_state'): Promise<string> {
  if (kind === 'text') return queueText(h, reason);
  h.join(trayJoin({ reason }));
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
        state: 'queued', session_id: SESSION, box: 'chat_view', text: 'run the tests again', reason: null, screen: TURN, send_now: false, entered_at: null, retry: false,
      } },
      { route: 'writeRecord', id: RECORD_1, body: {
        state: 'written', session_id: SESSION, box: 'chat_view', text: null, reason: null, screen: null, send_now: false, entered_at: ENTERED, retry: false,
      } },
    ]);
    expect(h.typing.texts).toEqual([expect.objectContaining({
      recordId: RECORD_1, sessionId: SESSION, text: 'run the tests again', harness: 'claude_code', writerState: 'idle', sendAnyway: false, target: TARGET,
      /* The Chat box's image paths go in as pastes (withImagePathsPasted). */
      pastesImagePaths: true,
    })]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  /* Over an empty box the typing drops the text's leading white space,
     Unicode's included, and the sidecar finds a record by the end of the
     prompt that carried it, so the record keeps the text from its first key
     (terminal-typing.ts's fromFirstKey). The typing gets the whole text,
     which keeps its lead after a Send anyway's draft. */
  it('records a text from its first key, and hands the typing the whole text', async () => {
    const h = harness();
    const text = '\u00a0\u3000 run the tests again';
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text })).toMatchObject({ kind: 'typed' });
    expect(h.sidecar.calls[0]).toMatchObject({ route: 'writeRecord', id: RECORD_1, body: { state: 'queued', text: 'run the tests again' } });
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text })]);
  });

  it('types one command for concurrent delivery controls, then accepts a new held batch', async () => {
    const h = harness();
    const request = { sessionId: SESSION, box: 'mail_delivery', text: 'Read your new messages with mail_read.', mailBatchId: 'a'.repeat(64) } as const;
    const [first, second] = await Promise.all([h.queue.type(request), h.queue.type(request)]);
    expect(first).toMatchObject({ kind: 'typed' });
    expect(second).toEqual(first);
    expect(await h.queue.type(request)).toEqual(first);
    expect(h.typing.texts).toHaveLength(1);
    expect(h.sidecar.calls[0]).toMatchObject({ body: { mail_batch_id: request.mailBatchId } });
    expect(await h.queue.type({ ...request, mailBatchId: 'b'.repeat(64) })).toMatchObject({ kind: 'typed' });
    expect(h.typing.texts).toHaveLength(2);
  });

  const mail = { sessionId: SESSION, box: 'mail_delivery', text: 'Read your new messages with mail_read.', mailBatchId: 'a'.repeat(64) } as const;

  it('retries a mail claim whose reply was lost with its original ID and batch before typing once', async () => {
    const h = harness();
    const normal = h.sidecar.recordWith;
    h.sidecar.recordWith = () => UNAVAILABLE;
    const waiting = await h.queue.type(mail);
    expect(waiting).toMatchObject({ kind: 'queued', id: RECORD_1 });
    expect(await h.queue.type(mail)).toEqual(waiting);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([]);
    h.sidecar.recordWith = normal;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.calls.slice(0, 3)).toEqual(Array(3).fill(expect.objectContaining({
      id: RECORD_1, body: expect.objectContaining({ state: 'queued', mail_batch_id: mail.mailBatchId }),
    })));
    expect(await h.queue.type(mail)).toMatchObject({ kind: 'typed', id: RECORD_1 });
    expect(h.typing.texts.map(typed => typed.recordId)).toEqual([RECORD_1]);
  });

  it.each([true, false])('keeps new mail deliverable when a previous claim lost its reply (committed %s)', async committed => {
    const h = harness();
    const normal = h.sidecar.recordWith;
    h.sidecar.recordWith = () => UNAVAILABLE;
    await h.queue.type(mail);
    const newer = { ...mail, mailBatchId: 'b'.repeat(64) };
    h.sidecar.recordWith = (id, write) => write.state === 'queued' && write.mail_batch_id === mail.mailBatchId && !committed
      ? refused(409, 'send_record_closed') : normal(id, write);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toHaveLength(committed ? 1 : 0);
    expect(items(h)).toEqual([]);
    expect(await h.queue.type(newer)).toMatchObject({ kind: 'typed', id: RECORD_2 });
    expect(h.sidecar.calls.filter(call => (call.body as SendRecordWrite).state === 'queued').map(call => [call.id, (call.body as SendRecordWrite).mail_batch_id]))
      .toEqual([[RECORD_1, mail.mailBatchId], [RECORD_1, mail.mailBatchId], [RECORD_2, newer.mailBatchId]]);
  });

  it('drains an uncertain mail claim in its own store and lets the next account make its own claim', async () => {
    const h = harness();
    const original = new FakeSidecar();
    h.stores.set(SCOPE, original);
    const normal = h.sidecar.recordWith;
    h.sidecar.recordWith = () => UNAVAILABLE;
    await h.queue.type(mail);
    h.state.scope = 'account:other';
    expect(items(h)).toEqual([]);
    expect(await h.queue.act({ action: 'remove', id: RECORD_1 })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    await h.queue.drainForSwitch();
    expect(original.calls).toEqual([{ route: 'writeRecord', id: RECORD_1, body: expect.objectContaining({ state: 'removed', reason: 'switched_accounts' }) }]);
    h.sidecar.recordWith = normal;
    expect(await h.queue.type(mail)).toMatchObject({ kind: 'typed', id: RECORD_2 });
    expect(h.typing.texts.map(typed => typed.recordId)).toEqual([RECORD_2]);
  });

  it('releases an uncertain mail claim left by a restart without typing it or returning it to a draft', async () => {
    const before = harness();
    before.sidecar.recordWith = () => UNAVAILABLE;
    await before.queue.type(mail);
    before.queue.stop();
    const after = harness();
    after.state.ids = 1;
    after.sidecar.queuedWith = () => answered({ traySends: [], records: [{
      recordId: RECORD_1, sessionId: mail.sessionId, agentName: 'build-7', box: mail.box, text: mail.text,
    }], returned: [] });
    await after.queue.startRead();
    expect(after.sidecar.calls.at(-1)).toMatchObject({ id: RECORD_1, body: { state: 'removed', reason: 'restarted' } });
    expect(after.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
    expect(after.typing.texts).toEqual([]);
    expect(await after.queue.type(mail)).toMatchObject({ kind: 'typed', id: RECORD_2 });
  });

  it('keeps one fixed mail delivery behind a question and removes it without returning a draft', async () => {
    const h = harness();
    h.sidecar.recordWith = (_id, write) => answered(write.state === 'queued'
      ? recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null })
      : recordAnswer({ state: write.state, delivered: null }));
    const request = mail;
    const result = await h.queue.type(request);
    expect(result).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    expect(await h.queue.type(request)).toEqual(result);
    expect(h.queue.snapshot().queues[0].items).toHaveLength(1);
    await h.queue.act({ action: 'edit_text', id: RECORD_1, text: 'different' });
    expect(h.queue.snapshot().queues[0].items[0]).toMatchObject({ text: request.text });
    expect(await h.queue.act({ action: 'remove', id: RECORD_1 })).toEqual({ kind: 'removed', text: null });
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
    expect(h.typing.texts).toEqual([]);
  });

  const signOff = { sessionId: SESSION, box: 'sign_off_delivery', text: SIGN_OFF_LINE, askId: 'ask-1' } as const;

  it('types the Sign off line with the sign-off it names', async () => {
    const h = harness();
    expect(await h.queue.type(signOff)).toMatchObject({ kind: 'typed', id: RECORD_1 });
    expect(h.sidecar.calls[0]).toMatchObject({ id: RECORD_1, body: { state: 'queued', box: 'sign_off_delivery', text: SIGN_OFF_LINE, ask_id: 'ask-1' } });
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text: SIGN_OFF_LINE })]);
  });

  it('holds the Sign off line behind a dialog, offers no Edit, and returns no draft when removed', async () => {
    const h = harness();
    h.sidecar.recordWith = (_id, write) => answered(write.state === 'queued'
      ? recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null })
      : recordAnswer({ state: write.state, delivered: null }));
    expect(await h.queue.type(signOff)).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    expect(h.typing.texts).toEqual([]);
    expect(await h.queue.act({ action: 'edit_text', id: RECORD_1, text: 'Post every comment.' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(await h.queue.act({ action: 'edit_begin', id: RECORD_1 })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(h.queue.snapshot().queues[0].items[0]).toMatchObject({ box: 'sign_off_delivery', text: SIGN_OFF_LINE });
    expect(await h.queue.act({ action: 'remove', id: RECORD_1 })).toEqual({ kind: 'removed', text: null });
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  it.each(['claude_code', 'codex_tab'] as const)('types a held Sign off line into a %s tab once the dialog closes', async (tab) => {
    const h = harness();
    h.terminal.harness = tab;
    let dialog = true;
    h.sidecar.recordWith = (_id, write) => answered(write.state === 'queued'
      ? (dialog ? recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null, harness: tab }) : recordAnswer({ harness: tab }))
      : recordAnswer({ state: write.state, delivered: null, harness: tab }));
    expect(await h.queue.type(signOff)).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([]);
    dialog = false;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text: SIGN_OFF_LINE, harness: tab })]);
    const queuedWrites = h.sidecar.calls.filter(call => (call.body as SendRecordWrite).state === 'queued');
    expect(queuedWrites.length).toBeGreaterThan(1);
    expect(queuedWrites.every(call => (call.body as SendRecordWrite).ask_id === 'ask-1')).toBe(true);
  });

  /* The claim makes the record, so a lost reply may hide a claim that
     committed: the line waits, and each release check writes the same
     record with the same sign-off until the sidecar answers. */
  it('retries a Sign off claim whose reply was lost with its original ID and sign-off before typing once', async () => {
    const h = harness();
    const normal = h.sidecar.recordWith;
    h.sidecar.recordWith = () => UNAVAILABLE;
    expect(await h.queue.type(signOff)).toMatchObject({ kind: 'queued', id: RECORD_1 });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([]);
    h.sidecar.recordWith = normal;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    const queuedWrites = h.sidecar.calls.filter(call => (call.body as SendRecordWrite).state === 'queued');
    expect(queuedWrites).toEqual(Array(3).fill(expect.objectContaining({
      id: RECORD_1, body: expect.objectContaining({ box: 'sign_off_delivery', ask_id: signOff.askId, text: SIGN_OFF_LINE }),
    })));
    expect(h.typing.texts.map(typed => typed.recordId)).toEqual([RECORD_1]);
  });

  /* The sidecar refuses a second claim of the same Sign off, and a claim of
     an ask that isn't due, as a closed record. */
  it('answers not_due when the sidecar refuses the Sign off line’s claim, and types nothing', async () => {
    const h = harness();
    h.sidecar.recordWith = () => refused(409, 'send_record_closed');
    expect(await h.queue.type(signOff)).toEqual({ kind: 'refused', refusal: 'not_due' });
    expect(h.typing.texts).toEqual([]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  const planGo = { sessionId: SESSION, box: 'plan_delivery', text: PLAN_APPROVED_LINE, askId: 'plan-1', line: 'plan_approved' } as const;
  const keepPlanning = { sessionId: SESSION, box: 'plan_delivery', text: KEEP_PLANNING_LINE, askId: 'plan-1', line: 'keep_planning' } as const;

  /* The approval's typing switches a tab that started ask-first first (tray-send.ts). */
  it('types the approval of a plan with the plan it names, as the plan’s go', async () => {
    const h = harness();
    h.terminal.harness = 'codex_tab';
    expect(await h.queue.type(planGo)).toMatchObject({ kind: 'typed', id: RECORD_1 });
    expect(h.sidecar.calls[0]).toMatchObject({ id: RECORD_1, body: { state: 'queued', box: 'plan_delivery', text: PLAN_APPROVED_LINE, ask_id: 'plan-1' } });
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text: PLAN_APPROVED_LINE, planGo: true })]);
  });

  it('types Keep planning’s line with no go', async () => {
    const h = harness();
    expect(await h.queue.type(keepPlanning)).toMatchObject({ kind: 'typed', id: RECORD_1 });
    expect(h.sidecar.calls[0]).toMatchObject({ body: { box: 'plan_delivery', text: KEEP_PLANNING_LINE, ask_id: 'plan-1' } });
    expect(h.typing.texts).toEqual([expect.objectContaining({ text: KEEP_PLANNING_LINE })]);
    expect(h.typing.texts[0]).not.toHaveProperty('planGo');
  });

  /* A plan's line never joins a running turn (`plan_line` in cowork-server),
     and a tray send behind it waits as for a writer that takes no text yet. */
  it('holds a plan’s line while the writer works, and types it once the turn ends', async () => {
    const h = harness();
    let working = true;
    h.sidecar.recordWith = (_id, write) => answered(write.state === 'queued'
      ? (working ? recordAnswer({ delivered: 'queued', reason: 'writer_working', writerState: 'working' }) : recordAnswer())
      : recordAnswer({ state: write.state, delivered: null }));
    expect(await h.queue.type(planGo)).toMatchObject({ kind: 'queued', reason: 'writer_working' });
    expect(h.queue.snapshot().queues[0].items[0]).toMatchObject({ box: 'plan_delivery', reason: 'writer_working' });
    expect(h.queue.waiting(SESSION)).toEqual({ reason: 'no_input_state' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([]);
    working = false;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text: PLAN_APPROVED_LINE })]);
  });

  /* A revised plan, a new turn or another conversation made the line stale. */
  it('drops a plan’s line the sidecar closes as not due, and gives no words back', async () => {
    const h = harness();
    let stale = false;
    h.sidecar.recordWith = (_id, write) => answered(write.state === 'queued'
      ? (stale ? recordAnswer({ state: 'removed', reason: 'not_due', delivered: null })
        : recordAnswer({ delivered: 'queued', reason: 'writer_working', writerState: 'working' }))
      : recordAnswer({ state: write.state, delivered: null }));
    expect(await h.queue.type(planGo)).toMatchObject({ kind: 'queued', reason: 'writer_working' });
    stale = true;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  it('answers not_due when the sidecar refuses the plan line’s claim, and types nothing', async () => {
    const h = harness();
    h.sidecar.recordWith = () => refused(409, 'send_record_closed');
    expect(await h.queue.type(keepPlanning)).toEqual({ kind: 'refused', refusal: 'not_due' });
    expect(h.typing.texts).toEqual([]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  /* A kept card's click, as desktop main's IPC reads it: the card and the
     line's decision, and no text. The sidecar's claim answers the line. */
  const keptAgain = { sessionId: SESSION, box: 'kept_ask', text: '', askId: 'kept-1', kept: { decision: 'ask_again' } } as const;
  const KEPT_LINE = 'Cowork: your question from 2:04 PM was cut off before the user answered, and the user asked to see it again. Ask it again.';
  /* The sidecar's answers to a kept card's writes: its line on each queued
     write, held for `reason` while `held` says so. */
  function keptRecords(h: Harness, held: () => TrayHoldReason | null = () => null) {
    h.sidecar.recordWith = (_id, write) => {
      if (write.state !== 'queued') return answered(recordAnswer({ state: write.state, reason: write.reason, delivered: null, writerState: null }));
      const reason = held();
      return answered(recordAnswer(reason ? { delivered: 'queued', reason, writerState: null, text: KEPT_LINE } : { text: KEPT_LINE }));
    };
  }

  it("writes a kept card's record with the card and its decision and no text, and types the line the sidecar answers", async () => {
    const h = harness();
    keptRecords(h);
    expect(await h.queue.type(keptAgain)).toMatchObject({ kind: 'typed', id: RECORD_1 });
    expect(h.sidecar.calls[0]).toMatchObject({
      id: RECORD_1, body: { state: 'queued', box: 'kept_ask', text: null, ask_id: 'kept-1', kept: { decision: 'ask_again' } },
    });
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text: KEPT_LINE })]);
    /* A fixed line: nothing kept for a Retry. */
    expect(await h.queue.act({ action: 'retry_record', id: RECORD_1, sessionId: SESSION })).toEqual({ kind: 'not_open' });
  });

  it("answers not_due when the sidecar refuses a kept card's claim, and types nothing", async () => {
    const h = harness();
    h.sidecar.recordWith = () => refused(409, 'send_record_closed');
    expect(await h.queue.type(keptAgain)).toEqual({ kind: 'refused', refusal: 'not_due' });
    expect(h.typing.texts).toEqual([]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  it("closes a kept card's record and types nothing when the sidecar's answer carries no line", async () => {
    const h = harness();
    h.sidecar.recordWith = (_id, write) => answered(write.state === 'queued'
      ? recordAnswer() : recordAnswer({ state: write.state, reason: write.reason, delivered: null, writerState: null }));
    expect(await h.queue.type(keptAgain)).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(h.typing.texts).toEqual([]);
    expect(h.sidecar.calls.at(-1)).toMatchObject({ id: RECORD_1, body: { state: 'removed', reason: 'not_delivered' } });
  });

  it("closes a held kept card's record and types nothing when the release check's answer carries no line either", async () => {
    const h = harness();
    let held: TrayHoldReason | null = 'needs_you';
    h.sidecar.recordWith = (_id, write) => {
      if (write.state !== 'queued') return answered(recordAnswer({ state: write.state, reason: write.reason, delivered: null, writerState: null }));
      return answered(recordAnswer(held ? { delivered: 'queued', reason: held, writerState: null, text: null } : { text: null }));
    };
    expect(await h.queue.type(keptAgain)).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    held = null;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([]);
    expect(items(h)).toEqual([]);
    expect(h.sidecar.calls.at(-1)).toMatchObject({ id: RECORD_1, body: { state: 'removed', reason: 'not_delivered' } });
  });

  it("takes a kept card's line from the release check's answer once its first write held it", async () => {
    const h = harness();
    let held: TrayHoldReason | null = 'needs_you';
    keptRecords(h, () => held);
    expect(await h.queue.type(keptAgain)).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    expect(items(h)).toEqual([expect.objectContaining({ box: 'kept_ask', text: KEPT_LINE })]);
    held = null;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text: KEPT_LINE })]);
    const queuedWrites = h.sidecar.calls.filter(call => (call.body as SendRecordWrite).state === 'queued');
    expect(queuedWrites.every(call => (call.body as SendRecordWrite).text === null && (call.body as SendRecordWrite).ask_id === 'kept-1')).toBe(true);
  });

  it.each(['stopped', 'needs_you'] as const)("holds a new kept card's line behind an older item held as %s, as any line", async (reason) => {
    const h = harness();
    await queueText(h, reason);
    keptRecords(h);
    expect(await h.queue.type(keptAgain)).toMatchObject({ kind: 'queued', reason });
    expect(h.typing.texts).toEqual([]);
  });

  it("refuses a kept card's click that carries text, and never refuses its empty text as empty", async () => {
    expect(readSendTypeRequest({ sessionId: SESSION, box: 'kept_ask', askId: 'kept-1', kept: { decision: 'ask_again' }, text: 'hi' })).toBeNull();
    const h = harness();
    keptRecords(h);
    const request = readSendTypeRequest({ sessionId: SESSION, box: 'kept_ask', askId: 'kept-1', kept: { decision: 'ask_again' } });
    expect(request).toEqual(keptAgain);
    expect(await h.queue.type(request!)).toMatchObject({ kind: 'typed' });
  });

  it("names Cowork's own line to the launcher, and no text that holds words of the user's", async () => {
    const again = harness();
    keptRecords(again);
    expect(await again.queue.type(keptAgain)).toMatchObject({ kind: 'typed' });
    expect(again.typesFixedLine).toHaveBeenCalledExactlyOnceWith(SESSION, KEPT_LINE);
    const answer = harness();
    keptRecords(answer);
    expect(await answer.queue.type({ ...keptAgain, kept: { decision: 'answer', answers: [{ index: 0, values: ['Postgres'] }] } })).toMatchObject({ kind: 'typed' });
    const words = harness();
    expect(await words.queue.type({ sessionId: SESSION, box: 'dock', text: 'ask the build agent' })).toMatchObject({ kind: 'typed' });
    expect(answer.typesFixedLine).not.toHaveBeenCalled();
    expect(words.typesFixedLine).not.toHaveBeenCalled();
  });

  /* The window's ask, as desktop main's IPC reads it: the box and the id,
     with the line built from the id. */
  function coordinatorAsk(box: CoordinatorLineBox, workItemId: string): SendTypeRequest {
    const request = readSendTypeRequest({ sessionId: SESSION, box, workItemId });
    if (!request) throw new Error('unreadable ask');
    return request;
  }

  it.each([
    ['coordinator_prepare', '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c', 'Prepare work item 3f9a1c2e for Scope'],
    ['coordinator_prepare', '8c41d0b7-2e5a-4f93-b1c6-0d7e9a2f4b58', 'Prepare work item 8c41d0b7 for Scope'],
    ['coordinator_suggest', '8c41d0b7-2e5a-4f93-b1c6-0d7e9a2f4b58', 'Suggest a kind of work, a model and a depth for to-do 8c41d0b7'],
    ['coordinator_suggest', '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c', 'Suggest a kind of work, a model and a depth for to-do 3f9a1c2e'],
  ] as const)('types the %s line for %s, with the work item on its record', async (box, workItemId, line) => {
    const h = harness();
    expect(await h.queue.type(coordinatorAsk(box, workItemId))).toMatchObject({ kind: 'typed', id: RECORD_1 });
    expect(h.sidecar.calls[0]).toMatchObject({ id: RECORD_1, body: { state: 'queued', box, text: line, work_item_id: workItemId } });
    expect(h.sidecar.calls[0].body).not.toHaveProperty('ask_id');
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: RECORD_1, text: line })]);
    expect(h.typesFixedLine).toHaveBeenCalledExactlyOnceWith(SESSION, line);
  });

  /* The sidecar holds its own copy of each coordinator line, so it refuses the words of a shell from before a line
     changed as a closed record (`_outdated_coordinator_line` in cowork-server's cowork/factory/send_records.py). */
  it('drops a coordinator line whose words the sidecar no longer takes, new or queued, and types what waited behind it', async () => {
    const h = harness();
    const normal = h.sidecar.recordWith;
    let answering = true;
    h.sidecar.recordWith = (id, write) => {
      if (!answering) return UNAVAILABLE;
      return write.box === 'coordinator_prepare' ? refused(409, 'send_record_closed') : normal(id, write);
    };
    const prepare = coordinatorAsk('coordinator_prepare', '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c');
    expect(await h.queue.type(prepare)).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(items(h)).toEqual([]);
    answering = false;
    expect(await h.queue.type(prepare)).toMatchObject({ kind: 'queued' });
    answering = true;
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' })).toMatchObject({ kind: 'queued' });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
    expect(h.typing.texts.map(typed => typed.text)).toEqual(['hello']);
    expect(items(h)).toEqual([]);
  });

  /* A Codex tab whose hooks don't all reach the sidecar (watch level
     `telemetry`) can't be trusted to take text, so the sidecar holds every
     send to it as `no_input_state`: the line waits in the queue, and no
     release check types it. Like every fixed line, it offers no Edit and no
     draft comes back. */
  it("keeps a coordinator line queued for a Codex tab the sidecar can't trust to take text, and types nothing", async () => {
    const h = harness();
    h.terminal.harness = 'codex_tab';
    h.sidecar.recordWith = (_id, write) => answered(write.state === 'queued'
      ? recordAnswer({ delivered: 'queued', reason: 'no_input_state', writerState: null, harness: 'codex_tab' })
      : recordAnswer({ state: write.state, delivered: null, harness: 'codex_tab' }));
    const todo = '8c41d0b7-2e5a-4f93-b1c6-0d7e9a2f4b58';
    expect(await h.queue.type(coordinatorAsk('coordinator_suggest', todo))).toMatchObject({ kind: 'queued', reason: 'no_input_state' });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
    expect(h.typing.texts).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({
      id: RECORD_1, box: 'coordinator_suggest', text: 'Suggest a kind of work, a model and a depth for to-do 8c41d0b7', reason: 'no_input_state',
    })]);
    const queuedWrites = h.sidecar.calls.filter(call => (call.body as SendRecordWrite).state === 'queued');
    expect(queuedWrites.length).toBeGreaterThan(1);
    expect(queuedWrites.every(call => (call.body as SendRecordWrite).work_item_id === todo)).toBe(true);
    expect(await h.queue.act({ action: 'edit_text', id: RECORD_1, text: 'Fix the flaky signup test' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(await h.queue.act({ action: 'remove', id: RECORD_1 })).toEqual({ kind: 'removed', text: null });
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  /* Ten to-dos added in a row: one line each, and no release check types any again. */
  it('types exactly ten lines for ten asks, one per to-do', async () => {
    const h = harness();
    const ids = Array.from({ length: 10 }, (_, index) => `${String(index).padStart(8, '0')}-2e5a-4f93-b1c6-0d7e9a2f4b58`);
    for (const id of ids) expect(await h.queue.type(coordinatorAsk('coordinator_suggest', id))).toMatchObject({ kind: 'typed' });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
    expect(h.typing.texts.map(typed => typed.text)).toEqual(ids.map(id => `Suggest a kind of work, a model and a depth for to-do ${id.slice(0, 8)}`));
    expect(new Set(h.typing.texts.map(typed => typed.recordId)).size).toBe(10);
  });

  it('answers unavailable for a text send the sidecar refuses as closed', async () => {
    const h = harness();
    h.sidecar.recordWith = () => refused(409, 'send_record_closed');
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' })).toEqual({ kind: 'failed', failure: 'unavailable' });
  });

  it('answers next_step for a working writer, with the answer the typing reads', async () => {
    const h = harness();
    const prompts = [{ at: WALL, digest: 'd', queued: false, drained_at: null }];
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
      ? recordAnswer({ writerState: 'working', askedSincePrompt: true, recentPrompts: prompts }) : recordAnswer({ state: 'written', delivered: null }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'next' })).toMatchObject({ kind: 'typed', state: 'next_step' });
    expect(h.typing.texts[0]).toMatchObject({ writerState: 'working', askedSincePrompt: true, recentPrompts: prompts });
  });

  /* The typing's own reads showed a turn the sidecar's idle answer missed. */
  it('says in the written record that the writer worked, where only the typing read its turn, for a new text and a queued one', async () => {
    const h = harness();
    h.typing.textWith = () => ({ kind: 'typed', state: 'next_step', enteredAt: ENTERED, writerState: 'working' });
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'next' })).toMatchObject({ kind: 'typed', state: 'next_step' });
    const written = {
      state: 'written', session_id: SESSION, text: null, reason: null, screen: null, send_now: false, entered_at: ENTERED, retry: false, writer_state: 'working',
    };
    expect(h.sidecar.of('writeRecord').at(-1)).toEqual({ ...written, box: 'dock' });
    const id = await queueText(h);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'next_step' });
    expect(h.sidecar.of('writeRecord').at(-1)).toEqual({ ...written, box: 'chat_view', send_now: true });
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
    expect(h.queue.snapshot()).toMatchObject(snapshot);
    expect(h.pushes.at(-1)).toMatchObject(snapshot);
  });

  /* The item names what the screen showed as the sidecar held it, from the
     read its record write posted, in the window's answer and in the queue. */
  it.each<[TrayHoldReason, ScreenBlocker | null, ScreenBlocker | undefined]>([
    ['needs_you', 'dialog', 'dialog'], ['needs_you', 'unrecognized', 'unrecognized'], ['no_input_state', 'menu', 'menu'],
    ['no_input_state', null, undefined], ['stopped', 'menu', undefined],
  ])('keeps what the screen showed for a new text the sidecar holds with %s over %s', async (reason, blocker, kept) => {
    const h = harness();
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, clear: blocker === null, dialog: blocker === 'dialog', blocker });
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason, writerState: null }));
    const screen = kept === undefined ? {} : { screen: kept };
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'hello' })).toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason, ...screen });
    expect(items(h)[0].reason).toBe(reason);
    expect(items(h)[0].screen).toBe(kept);
  });

  it.each<[string, TextTypingResult, TrayHoldReason, Record<string, unknown>]>([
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

  /* The box keeps the text, so the closed record's words are taken, and no
     start read gives them back. */
  it('refuses as no_agent, closes the record and marks its words taken, when the terminal is gone at the typing', async () => {
    const h = harness();
    h.typing.textWith = () => ({ kind: 'tab_gone' });
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'hello' })).toEqual({ kind: 'refused', refusal: 'no_agent' });
    expect(h.sidecar.calls.slice(1).map((call) => [call.route, call.id, (call.body as SendRecordWrite | null)?.state ?? null])).toEqual([
      ['writeRecord', RECORD_1, 'tab_gone'], ['takeRecord', RECORD_1, null],
    ]);
    expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'tab_gone', text: null, reason: null });
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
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
      { state: 'removed', session_id: SESSION, box: 'chat_view', text: null, reason: 'not_delivered', screen: null, send_now: false, entered_at: null, retry: false },
    ]);
    expect(h.sidecar.calls.at(-1)).toEqual({ route: 'takeRecord', id: RECORD_1, body: null });
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
    expect(h.pushes.every((pushed) => pushed.returned.length === 0)).toBe(true);
  });

  it('puts a new text behind the older items of its tab, though the sidecar answers to_type', async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'unsent_text' }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'after it' }))
      .toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason: 'unsent_text' });
    expect(h.typing.texts).toEqual([]);
    expect(items(h).map((item) => item.id)).toEqual(['ts_1', RECORD_1]);
    /* Another tab's queue doesn't hold it. */
    expect(await h.queue.type({ sessionId: OTHER, box: 'dock', text: 'elsewhere' })).toMatchObject({ kind: 'typed' });
  });

  /* What the head waits for is what the item behind it waits for, whatever
     the sidecar answered for the item. */
  it.each<[string, Partial<RecordAnswer>]>([
    ['to_type', {}], ['queued for another reason', { delivered: 'queued', reason: 'no_input_state', writerState: null }],
  ])("takes the head's whole hold for a new text the sidecar answers %s", async (_name, answer) => {
    const h = harness();
    h.join(trayJoin({ reason: 'needs_you', screen: 'dialog' }));
    h.sidecar.recordWith = () => answered(recordAnswer(answer));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'after it' }))
      .toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason: 'needs_you', screen: 'dialog' });
    expect(items(h)[1]).toMatchObject({ id: RECORD_1, reason: 'needs_you', screen: 'dialog' });
    h.join(trayJoin({ sendId: 'ts_2', sessionId: OTHER, reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'recent_key' }));
    expect(await h.queue.type({ sessionId: OTHER, box: 'dock', text: 'after it' })).toEqual({ kind: 'queued', id: RECORD_2, agentName: 'build-7', reason: 'input_not_clear' });
    expect(items(h).at(-1)).toMatchObject({ id: RECORD_2, reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'recent_key' });
  });

  it('answers a mail delivery that already waits with what it waits for', async () => {
    const h = harness();
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, clear: false, dialog: true, blocker: 'dialog' });
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    const waiting = { kind: 'queued', id: RECORD_1, agentName: 'build-7', reason: 'needs_you', screen: 'dialog' };
    expect(await h.queue.type(mail)).toEqual(waiting);
    expect(await h.queue.type(mail)).toEqual(waiting);
  });

  /* A record that stays `queued` would give its typed words back at the
     store's next start read, so the written write goes on across a
     sidecar's restart, and the window's answer waits for none of it. */
  it('answers typed at once, and writes the record written again with a doubling wait until a sidecar answers', async () => {
    const h = harness();
    let written = 0;
    h.sidecar.recordWith = (_id, body) => {
      if (body.state === 'queued') return answered(recordAnswer());
      written += 1;
      return written < 4 ? UNAVAILABLE : answered(recordAnswer({ state: 'written', delivered: null }));
    };
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' })).toMatchObject({ kind: 'typed' });
    expect(written).toBe(1);
    await h.clock.advance(499);
    expect(written).toBe(1);
    await h.clock.advance(1);
    expect(written).toBe(2);
    await h.clock.advance(1_000);
    expect(written).toBe(3);
    await h.clock.advance(2_000);
    expect(written).toBe(4);
    await h.clock.advance(60_000);
    expect(written).toBe(4);
    expect(h.clock.pending).toBe(0);
  });

  it('stops writing a record written again at quit', async () => {
    const h = harness();
    h.sidecar.recordWith = (_id, body) => (body.state === 'queued' ? answered(recordAnswer()) : UNAVAILABLE);
    await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' });
    h.queue.stop();
    await h.clock.advance(60_000);
    expect(h.sidecar.of('writeRecord').filter((body) => (body as SendRecordWrite).state === 'written')).toHaveLength(1);
    expect(h.clock.pending).toBe(0);
  });
});

/* Section 1.1's rule, as the release check meets it: each row's sidecar
   answer or typing hold, for a tray send and a text send. */
describe.each(['tray', 'text'] as const)('the release check of a queued %s send', (kind) => {
  async function queued(reason: TrayHoldReason = 'no_input_state') {
    const h = harness();
    const id = await queueItem(h, kind, reason);
    h.sidecar.calls.length = 0;
    return { h, id };
  }

  /* The sidecar's answer to the head's release check. */
  function answerWith(h: Harness, delivered: 'to_type' | 'queued' | 'held', fields: { reason?: TrayHoldReason; writerState?: 'idle' | 'working' } = {}) {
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
    expect(released(h)).toEqual([kind === 'tray'
      ? { recipient_session_id: SESSION, screen: TURN, send_now: false, attempt_id: expect.stringMatching(TRAY_RELEASE_ATTEMPT_ID_PATTERN) }
      : expect.objectContaining({ screen: TURN, send_now: false })]);
    if (kind === 'tray') {
      expect(h.typing.trays).toEqual([expect.objectContaining({ pageId: 'pg_1', sendNow: false, sendAnyway: false, target: TARGET })]);
      expect(h.typing.trays[0].answer.writer_state).toBe(writerState);
    } else {
      expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: id, writerState, sendAnyway: false })]);
      expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'written', entered_at: ENTERED, send_now: false });
    }
    expect(h.queue.snapshot().returned).toEqual([]);
  });

  it.each<[TrayHoldReason]>([['needs_you'], ['no_input_state'], ['stopped']])(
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

  it.each<[string, TrayHoldReason, Record<string, unknown>]>([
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
    expect(h.queue.snapshot().returned).toMatchObject(kind === 'tray' ? [] : [{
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

  it('takes a tray item out when the sidecar flags its send as the typing finds the terminal gone', async () => {
    if (kind === 'text') return;
    const { h } = await queued();
    answerWith(h, 'to_type');
    h.typing.trayWith = ({ answer }) => ({ kind: 'attention', sendId: answer.send_id, agentName: answer.agent_name, reason: 'tab_gone' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    expect(h.typing.trays).toHaveLength(1);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.typing.trays).toHaveLength(1);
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
        state: 'removed', session_id: SESSION, box: 'chat_view', text: null, reason: 'not_delivered', screen: null, send_now: false, entered_at: null, retry: false,
      });
      /* The words come back once, with the cause their line names. */
      expect(h.queue.snapshot().returned).toMatchObject([{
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
  ])('drops the item when the check is answered %s, and gives a text its words back with not_delivered', async (_name, answer) => {
    const { h, id } = await queued();
    h.sidecar.releaseWith = () => answer;
    h.sidecar.recordWith = () => answer;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    /* A records delete closes a live agent's record; desktop main may hold
       the only copy of the words. */
    expect(h.queue.snapshot().returned).toMatchObject(kind === 'tray' ? [] : [{
      id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'not_delivered', returnedAt: WALL,
    }]);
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

  /* The agent's own permission dialog covers its box, so the sidecar
     answers needs_you, and the item's line names the dialog the screen
     shows. So does a no_input_state item's, as over a menu the user opened.
     A screen with nothing over the box names nothing. */
  it.each<[TrayHoldReason, string, TabScreen['blocker']]>([
    ['needs_you', 'a dialog', 'dialog'], ['needs_you', 'no blocker', null], ['no_input_state', 'a menu', 'menu'], ['no_input_state', 'no blocker', null],
  ])(
    'holds a %s item with what the screen shows over the box: %s', async (reason, _name, blocker) => {
      const { h } = await queued(reason);
      h.typing.screenWith = () => ({ turn: null, dialog: blocker === 'dialog', clear: false, boxText: false, toolWaits: false, blocker, unread: null });
      answerWith(h, 'queued', { reason });
      await h.clock.advance(SEND_QUEUE_POLL_MS);
      expect(items(h)).toEqual([expect.objectContaining({ reason })]);
      expect((items(h)[0] as { screen?: unknown }).screen).toBe(blocker ?? undefined);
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
    h.join(trayJoin({ reason: 'needs_you' }));
    h.join(trayJoin({ sendId: 'ts_2', reason: 'needs_you' }));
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
    h.join(trayJoin({ reason: 'needs_you' }));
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
    h.join(trayJoin({ reason: 'needs_you' }));
    h.join(trayJoin({ sendId: 'ts_9', sessionId: OTHER, reason: 'needs_you' }));
    h.sidecar.releaseWith = (sendId) => answered(trayAnswer({
      send_id: sendId, session_id: sendId === 'ts_9' ? OTHER : SESSION, delivered: 'queued', reason: 'needs_you', writer_state: null,
    }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.calls.map((call) => call.id).sort()).toEqual(['ts_1', 'ts_9']);
  });

  it('run one at a time per tab: a check still typing gets no second check', async () => {
    const h = harness();
    h.join(trayJoin());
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
    h.join(trayJoin());
    h.sidecar.releaseWith = () => answered(trayAnswer({ session_id: OTHER }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.trays).toEqual([]);
    expect(items(h)).toHaveLength(1);
  });
});

/* A dialog only the agent list reported, as the coordinator's permission
   prompt in a signed-in run: the coordinator's hooks open no ask in the
   sidecar, so its ask opened at a poll of the list and closed only at a
   later read of the list that showed the writer moved on. The store's order
   for that line, in ms from its record (20:47:06.258Z), which started the
   queue's 1 s checks:
   - the list's poll that opened the ask at -833 (20:47:05.425Z), and its
     next ones every AGENT_LIST_POLL_MS;
   - the user's answer at 7957 (20:47:14.215Z, the window's Enter);
   - a run of the list and its post: 162 and 165 ms from a poll's time to
     the sidecar's receipt of the ask's open and close;
   - the turn's end at 9495 (20:47:15.753Z), after which the writer is idle;
   - Cowork's Enter at 10373 (written_at 20:47:16.631Z), 2.42 s after the
     answer and 373 ms after the check at 10000 that released the line.
   Each check now posts the screen read with `box: 'clear'` once the box
   shows again, and the sidecar answers the writer from the screen whatever
   its ask says, so the first check after the answer releases the line. */
const ASK_POLL_AT = -833;
const ANSWER_AT = 7_957;
const LIST_RUN_MS = 165;
const TURN_END_AT = 9_495;
const TYPING_MS = 373;
/* The first check after the answer, at 8000, and its typing. */
const FIRST_CHECK_TOOK_MS = 8_000 + TYPING_MS - ANSWER_AT;

describe.each(['tray', 'text'] as const)("a needs_you %s send whose dialog only the agent list reported", (kind) => {
  const WAITING: ClaudeAgentRead = { seq: 1, at: WALL, turnIndex: 2, harnessSessionId: 'h-1', status: 'busy', waitingFor: 'permission prompt' };
  const MOVED_ON: ClaudeAgentRead = { ...WAITING, waitingFor: null };
  const DIALOG_SCREEN: TabScreen = { turn: null, dialog: true, clear: false, boxText: false, toolWaits: false, blocker: 'dialog', unread: null };
  /* A screen that reads the box clear posts it (tray-send.ts's screenReadOf). */
  const WORKING_SCREEN: TabScreen = { ...CLEAR_SCREEN, turn: { session_id: SESSION, turn: 'working', box: 'clear' } };
  const IDLE_SCREEN: TabScreen = { ...CLEAR_SCREEN, turn: { ...TURN, box: 'clear' } };

  interface Replay {
    /* When the user answers the dialog, on the queue's clock. */
    readonly answerAt?: number;
  }

  /* The store's order above, on the queue's clock. Each poll of the list
     posts the writer's row as it stood when the poll started, and the
     sidecar holds the item with `needs_you` while a posted row shows the
     writer waiting and the posted screen read doesn't show the box clear.
     Answers the harness and Cowork's Enter, or null. */
  async function replay(given: Replay = {}) {
    const { answerAt = ANSWER_AT } = given;
    const h = harness();
    const run = { askOpen: true, enteredAt: null as number | null, sidecarHeld: 0 };
    const listed = (startedAt: number) => (startedAt < answerAt ? WAITING : MOVED_ON);
    const post = (row: ClaudeAgentRead) => {
      h.state.lastPoll = row;
      if (row.waitingFor === null) run.askOpen = false;
    };
    const poll = () => {
      const startedAt = h.clock.at;
      h.clock.after(LIST_RUN_MS, () => { post(listed(startedAt)); });
      h.clock.after(AGENT_LIST_POLL_MS, poll);
    };
    h.state.lastPoll = WAITING;
    h.clock.after(ASK_POLL_AT + AGENT_LIST_POLL_MS, poll);
    h.typing.screenWith = () => {
      if (h.clock.at < answerAt) return DIALOG_SCREEN;
      return h.clock.at < TURN_END_AT ? WORKING_SCREEN : IDLE_SCREEN;
    };
    const writer = () => (h.clock.at < TURN_END_AT ? 'working' : 'idle');
    const holdsOn = (screen: TrayScreenRead | null) => run.askOpen && screen?.box !== 'clear';
    h.sidecar.releaseWith = (_id, body) => {
      if (!holdsOn(body.screen)) return answered(trayAnswer({ writer_state: writer() }));
      run.sidecarHeld += 1;
      return answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    };
    const closing = h.sidecar.recordWith;
    h.sidecar.recordWith = (id, body) => {
      if (body.state !== 'queued') return closing(id, body);
      if (!holdsOn(body.screen)) return answered(recordAnswer({ writerState: writer() }));
      run.sidecarHeld += 1;
      return answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    };
    const enter = <T>(result: T) => new Promise<T>((resolve) => {
      h.clock.after(TYPING_MS, () => {
        run.enteredAt = h.clock.at;
        resolve(result);
      });
    });
    h.typing.trayWith = ({ answer }) => enter<TraySendOutcome>({ kind: 'typed', sendId: answer.send_id, agentName: answer.agent_name, state: 'next_step' });
    h.typing.textWith = () => enter<TextTypingResult>({ kind: 'typed', state: 'next_step', enteredAt: ENTERED });
    if (kind === 'tray') h.join(trayJoin({ reason: 'needs_you' }));
    else expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'narrow check: reply ok only' })).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    /* From the answer to Cowork's Enter, or null while nothing typed. */
    const took = () => (run.enteredAt === null ? null : run.enteredAt - answerAt);
    return { h, run, took };
  }

  it(
    'types the line 0.42 s after the answer, at the first check after it, as the screen reads the box clear',
    async () => {
      const { h, run, took } = await replay();
      await h.clock.advance(ANSWER_AT);
      expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
      /* Each check before the answer posted the dialog's screen, which
         shows no box, and the sidecar held the item. */
      expect(run.sidecarHeld).toBe(7 + (kind === 'text' ? 1 : 0));
      await h.clock.advance(2_000);
      expect(items(h)).toEqual([]);
      expect(took()).toBe(FIRST_CHECK_TOOK_MS);
      /* The check that released the line posted the box clear. */
      const posted = kind === 'tray' ? h.sidecar.of('release') : h.sidecar.of('writeRecord').filter((body) => (body as SendRecordWrite).state === 'queued');
      expect(posted.at(-1)).toMatchObject({ screen: { session_id: SESSION, turn: 'working', box: 'clear' } });
    },
  );

  it.each([1, 250, 500, 750, 999])(
    'types within 1.4 s of an answer %i ms after a check',
    async (offset) => {
      const { h, took } = await replay({ answerAt: 7_000 + offset });
      await h.clock.advance(7_000 + offset + 2_000);
      expect(items(h)).toEqual([]);
      expect(took()).toBe(1_000 - offset + TYPING_MS);
      expect(took()).toBeLessThan(1_400);
    },
  );

  it('types at the next check while only the list shows the writer waiting and the screen reads the box clear', async () => {
    const h = harness();
    const id = await queueItem(h, kind, 'needs_you');
    h.state.lastPoll = WAITING;
    h.typing.screenWith = () => WORKING_SCREEN;
    h.sidecar.releaseWith = (_id, body) => (body.screen?.box === 'clear'
      ? answered(trayAnswer({ writer_state: 'working' })) : answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null })));
    const closing = h.sidecar.recordWith;
    h.sidecar.recordWith = (recordId, body) => {
      if (body.state !== 'queued') return closing(recordId, body);
      return body.screen?.box === 'clear'
        ? answered(recordAnswer({ writerState: 'working' })) : answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    if (kind === 'tray') {
      expect(h.sidecar.of('release').at(-1)).toEqual({
        recipient_session_id: SESSION, screen: { session_id: SESSION, turn: 'working', box: 'clear' }, send_now: false,
        attempt_id: expect.stringMatching(TRAY_RELEASE_ATTEMPT_ID_PATTERN),
      });
      expect(h.typing.trays).toEqual([expect.objectContaining({ sendNow: false })]);
    } else {
      expect(h.sidecar.of('writeRecord')).toContainEqual(expect.objectContaining({ state: 'queued', screen: { session_id: SESSION, turn: 'working', box: 'clear' } }));
      expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: id, writerState: 'working' })]);
    }
  });

  it('types nothing while the screen shows the dialog', async () => {
    const { h } = await replay({ answerAt: 60_000 });
    await h.clock.advance(30_000);
    expect(h.typing.trays.length + h.typing.texts.length).toBe(0);
  });

  it.each<[string, TrayHoldReason, ClaudeAgentRead | null, TabScreen]>([
    ["the screen can't be read", 'needs_you', WAITING, { ...WORKING_SCREEN, turn: null, clear: false, blocker: 'unread', unread: 'no_mirror' }],
    ["the list's last poll shows the writer moved on", 'needs_you', MOVED_ON, WORKING_SCREEN],
    ['no recent poll of the list', 'needs_you', null, WORKING_SCREEN],
    ['the head waits for no dialog', 'no_input_state', WAITING, WORKING_SCREEN],
  ])("keeps the sidecar's reason at each check that holds the item, when %s", async (_name, reason, lastPoll, screen) => {
    const h = harness();
    await queueItem(h, kind, reason);
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason, writer_state: null }));
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason, writerState: null }));
    h.state.lastPoll = lastPoll;
    h.typing.screenWith = () => screen;
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(items(h)).toEqual([expect.objectContaining({ reason })]);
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
      expect(h.sidecar.of('release')).toEqual([{ recipient_session_id: SESSION, screen: TURN, send_now: true, attempt_id: expect.stringMatching(TRAY_RELEASE_ATTEMPT_ID_PATTERN) }]);
      expect(h.typing.trays[0]).toMatchObject({ sendNow: true });
    } else {
      expect(h.sidecar.of('writeRecord')).toEqual([
        expect.objectContaining({ state: 'queued', send_now: true }), expect.objectContaining({ state: 'written', send_now: true }),
      ]);
    }
  });

  /* A needs_you hold alone is no dialog: the release checks type the item
     once the screen reads the box clear, and Send now leaves it as it is. */
  it.each(['tray', 'text'] as const)('leaves a needs_you %s send queued, with no dialog refusal, while no dialog shows', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind, 'needs_you');
    /* The check after the action finds the sidecar still holding it. */
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    h.sidecar.calls.length = 0;
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'needs_you' });
    expect(h.sidecar.calls.filter((call) => (call.body as { send_now?: boolean }).send_now)).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
  });

  it('answers dialog_open, and asks the sidecar nothing, while the screen shows a dialog', async () => {
    const h = harness();
    h.join(trayJoin());
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, dialog: true, clear: false, blocker: 'unrecognized' });
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(h.sidecar.of('release').filter((body) => (body as TrayRelease).send_now)).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'no_input_state' })]);
  });

  it("types while only the agent list's last poll shows the writer waiting on the user, and the screen shows no dialog", async () => {
    const h = harness();
    h.join(trayJoin());
    h.state.lastPoll = { seq: 1, at: WALL, turnIndex: 1, harnessSessionId: 'h-1', status: 'busy', waitingFor: 'permission prompt' };
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toMatchObject({ kind: 'typed' });
    expect(h.sidecar.of('release')).toEqual([expect.objectContaining({ send_now: true })]);
    expect(items(h)).toEqual([]);
  });

  it.each(['tray', 'text'] as const)('keeps a %s send queued as needs_you, with no dialog refusal, when the sidecar answers needs_you and the screen shows no dialog', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind);
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'needs_you' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
  });

  /* The typing's own hold names needs_you only where the screen didn't read
     the box clear; with no dialog blocker, Send now keeps the item held. */
  it("keeps the item queued as needs_you, with no dialog refusal, when desktop main's agent list holds the typing", async () => {
    const h = harness();
    h.join(trayJoin());
    h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: 'build-7', reason: 'needs_you' });
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'needs_you' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
  });

  it("answers dialog_open when desktop main's screen check holds the typing at a dialog", async () => {
    const h = harness();
    h.join(trayJoin());
    h.typing.trayWith = ({ answer }) => ({
      kind: 'queued', sendId: answer.send_id, agentName: 'build-7', reason: 'input_not_clear', detail: 'screen', screen: 'dialog',
    });
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', screen: 'dialog' })]);
  });

  it('still lets a draft hold the item', async () => {
    const h = harness();
    h.join(trayJoin());
    h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: 'build-7', reason: 'unsent_text' });
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'unsent_text' });
  });

  /* An input_not_clear item's Send now is its own (below). */
  it.each<[TrayHoldReason]>([['stopped'], ['writer_paused'], ['unsent_text']])(
    'is off for %s: it answers the item as it waits and asks the sidecar nothing',
    async (reason) => {
      const h = harness();
      h.join(trayJoin({ reason }));
      expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason });
      expect(h.sidecar.of('release').filter((body) => (body as TrayRelease).send_now)).toEqual([]);
    },
  );

  /* The dialog the last check saw may have closed since. */
  it.each(['tray', 'text'] as const)('types a no_input_state %s send whose last check saw a dialog, once a fresh read shows none', async (kind) => {
    const h = harness();
    const hold = () => {
      h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, dialog: true, clear: false, blocker: 'dialog' });
      h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'no_input_state', writer_state: null }));
      h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'no_input_state', writerState: null }));
    };
    hold();
    const id = await queueItem(h, kind);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'no_input_state', screen: 'dialog' })]);
    h.typing.screenWith = () => CLEAR_SCREEN;
    h.sidecar.releaseWith = new FakeSidecar().releaseWith;
    h.sidecar.recordWith = new FakeSidecar().recordWith;
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
  });

  it('types nothing into a tab whose terminal is gone', async () => {
    const h = harness();
    h.join(trayJoin());
    h.terminals.clear();
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'no_input_state' });
    expect(h.typing.trays).toEqual([]);
  });
});

/* Send now on an input_not_clear item the key counter held, for a cause a
   clear screen can answer for, whose latest check saw no text in the box
   and no writer at work: it types once this check's screen read shows the
   box clear with no turn working and the agent list's last poll doesn't
   read the writer busy, and the typing's own read of the key log finds
   nothing within KEY_ECHO_MS before its mark. Neither its release nor its
   written report carries send_now. */
describe('Send now on an input_not_clear hold', () => {
  const UP = '\x1b[A';
  const DOWN = '\x1b[B';

  /* The prompt log and the key age are the real counter's, on the queue's
     clock, and the agent list's last poll reads the writer idle until a
     test says otherwise. The typing reads the log as tray-send.ts's
     typeInto does, on a screen read at once after its input mark, with Send
     now's screen answer while the list's read (here the last poll) shows
     the writer idle, and holds with the counter's cause and what its reads
     saw that keeps Send now off. As typeInto does, it reads the writer idle
     where the screen reads the turn idle, or can't tell and the sidecar
     answered idle. The queue's own checks read the same log. */
  function withCounter(h: Harness) {
    const counter = createRedirectCounter({
      fetch: async () => new Response(JSON.stringify({ recorded: true }), { status: 200 }), origin: () => 'http://127.0.0.1:26866',
      headers: () => ({}), now: () => new Date(WALL), monotonicNow: () => h.clock.at, timeoutMs: 1_000,
    });
    h.state.lastPoll = IDLE_POLL;
    h.terminal.promptInput = (context?: SendContext) => {
      if (!context) throw new Error('the queue read the prompt log with no context');
      return counter.promptInput(SESSION, { ...context, permissionMode: null });
    };
    h.terminal.keyAge = () => counter.keyAgeMs(SESSION);
    const typeInto = (
      screenOverKeys: boolean, writerState: 'idle' | 'working' | null,
    ): { readonly input: PromptInput; readonly off: { sendNowOff?: SendNowOff } } => {
      const screen = h.typing.screenWith(SESSION);
      const listIdle = h.state.lastPoll?.status === 'idle';
      const idle = screen.turn === null ? writerState === 'idle' : screen.turn.turn === 'idle';
      const off: SendNowOff | null = screen.boxText ? 'box_text' : !listIdle || !idle ? 'writer_busy'
        : counter.keyAgeMs(SESSION) < KEY_ECHO_MS ? 'recent_key' : null;
      const input = counter.promptInput(SESSION, {
        askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], permissionMode: null,
        screenIdleClear: screen.clear && idle, screenGated: true, sinceMarkMs: 0,
        screenOverKeys: screenOverKeys && listIdle, listedIdle: listIdle && h.state.lastPoll?.waitingFor === null,
      });
      return { input, off: off === null ? {} : { sendNowOff: off } };
    };
    h.typing.trayWith = ({ answer, screenOverKeys }) => {
      const { input, off } = typeInto(screenOverKeys, answer.writer_state);
      return input.kind === 'not_clear'
        ? { kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear', cause: input.cause, ...off }
        : { kind: 'typed', sendId: answer.send_id, agentName: answer.agent_name, state: 'typed' };
    };
    h.typing.textWith = ({ screenOverKeys, writerState }) => {
      const { input, off } = typeInto(screenOverKeys, writerState);
      return input.kind === 'not_clear'
        ? { kind: 'held', reason: 'input_not_clear', cause: input.cause, ...off } : { kind: 'typed', state: 'typed', enteredAt: ENTERED };
    };
    return { counter, press: (keys: string) => counter.input(SESSION, keys, { typedByCowork: false }) };
  }

  /* Queues one item of the kind, which the typing held on the key the user
     just pressed, and answers its id. */
  async function heldOnKey(h: Harness, kind: 'tray' | 'text', cause: InputHoldCause = 'recalled'): Promise<string> {
    if (kind === 'tray') {
      h.join(trayJoin({ reason: 'input_not_clear', cause }));
      return 'ts_1';
    }
    const outcome = await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'run the tests again' });
    expect(outcome).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
    return outcome.kind === 'queued' ? outcome.id : '';
  }

  /* The user clicks Send now `ms` after the key, before the queue's next
     check runs. */
  function clickAfter(h: Harness, ms: number): void {
    h.clock.at += ms;
    h.sidecar.calls.length = 0;
  }

  /* A join that carries nothing that keeps Send now off: the click's own
     check reads the key 6 s old. */
  it.each<[string, string]>([['Down', DOWN], ['Up', UP]])('types a tray send held on %s 6 s before the click at once, with no send_now', async (_key, key) => {
    const h = harness();
    const { press } = withCounter(h);
    await press(key);
    const id = await heldOnKey(h, 'tray');
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'recalled' })]);
    clickAfter(h, 6_000);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
    expect(items(h)).toEqual([]);
    expect(h.sidecar.of('release')).toEqual([expect.objectContaining({ send_now: false })]);
    expect(h.typing.trays).toEqual([expect.objectContaining({ sendNow: false, screenOverKeys: true })]);
  });

  /* A text send's typing read the key under KEY_ECHO_MS old, so the item
     keeps Send now off until a check reads it again; a click that comes
     anyway types nothing. A check that reads a Down old enough types the
     item on its own; one that reads an Up old enough turns Send now on, and
     the click types with no send_now. */
  it.each<[string, string]>([['Down', DOWN], ['Up', UP]])('keeps Send now off on a text send held on %s until a check', async (keyName, key) => {
    const h = harness();
    const { press } = withCounter(h);
    await press(key);
    const id = await heldOnKey(h, 'text');
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'recent_key' })]);
    clickAfter(h, 6_000);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    expect(h.sidecar.calls).toEqual([]);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    if (keyName === 'Up') {
      expect(items(h)).toEqual([expect.objectContaining({ cause: 'recalled' })]);
      expect(items(h)[0].sendNowOff).toBeUndefined();
      expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
      expect(h.typing.texts.at(-1)).toMatchObject({ sendNow: false, screenOverKeys: true });
    } else {
      expect(h.typing.texts.at(-1)).toMatchObject({ sendNow: false, screenOverKeys: false });
    }
    expect(items(h)).toEqual([]);
    expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'written', send_now: false });
  });

  /* The dialog that holds another session's message, which the user denied
     with Esc: no hook follows, so the check's list read tells. */
  it('types an item held on a dialog that only a reminder reported at the first check that lists the writer waiting for nothing', async () => {
    const h = harness();
    const { counter, press } = withCounter(h);
    h.state.lastPoll = { ...IDLE_POLL, waitingFor: 'permission prompt' };
    counter.claudeHook(SESSION, {
      event: 'Notification', notificationType: 'permission_prompt', source: null, reason: null, via: null, toolName: null, toolUseId: null,
      toolCall: null, agentId: null, startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false,
    });
    await press('\x1b');
    await heldOnKey(h, 'text', 'dialog');
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'dialog' })]);
    h.state.lastPoll = IDLE_POLL;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    expect(h.typing.texts.at(-1)).toMatchObject({ sendNow: false, screenOverKeys: false });
  });

  it.each(['tray', 'text'] as const)('holds a %s send while a key came 1 s before the click, and keeps it queued with recent_key', async (kind) => {
    const h = harness();
    const { press } = withCounter(h);
    await press(UP);
    const id = await heldOnKey(h, kind);
    h.clock.at += 5_000;
    await press('x');
    clickAfter(h, 1_000);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    expect(h.sidecar.calls).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'recent_key' })]);
  });

  /* The window keeps Send now off for KEY_ECHO_MS after the last thing in
     the tab, as the typing's read of the key log holds there; the first
     check from then on turns it on, and a click types. A Tab's hold stays
     until a click, since only a recalled key's ages out on its own. */
  it.each(['tray', 'text'] as const)('turns Send now on for a %s send at the first check KEY_ECHO_MS after the key', async (kind) => {
    const h = harness();
    const { press } = withCounter(h);
    await press('\t');
    const keyAt = h.clock.at;
    const id = await heldOnKey(h, kind, 'menu');
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ cause: 'menu', sendNowOff: 'recent_key' })]);
    await h.clock.advance(keyAt + KEY_ECHO_MS - 1 - h.clock.at);
    expect(items(h)).toEqual([expect.objectContaining({ cause: 'menu', sendNowOff: 'recent_key' })]);
    clickAfter(h, 0);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    expect(h.sidecar.calls).toEqual([]);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.clock.at - keyAt).toBeGreaterThanOrEqual(KEY_ECHO_MS);
    expect(items(h)).toEqual([expect.objectContaining({ cause: 'menu' })]);
    expect(items(h)[0].sendNowOff).toBeUndefined();
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
    expect(items(h)).toEqual([]);
  });

  /* A `/` line after a Tab names the hold, though Ctrl+U may have emptied
     it, so Send now stays off; words in its place leave the Tab's hold,
     which the screen answers for at the first click. The keys came 6 s
     before the item. */
  it.each<['tray' | 'text', string, InputHoldCause]>([
    ['tray', '/compact', 'command'], ['text', '/compact', 'command'], ['tray', 'abc', 'menu'], ['text', 'abc', 'menu'],
  ])('holds a %s send on a Tab, %s and Ctrl+U with cause %s', async (kind, line, cause) => {
    const h = harness();
    const { press } = withCounter(h);
    await press('\t');
    await press(line);
    await press('\x15');
    h.clock.at += 6_000;
    const id = await heldOnKey(h, kind, cause);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause })]);
    expect(items(h)[0].sendNowOff).toBeUndefined();
    clickAfter(h, 0);
    if (cause === 'command') {
      expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
      expect(h.sidecar.calls).toEqual([]);
      expect(items(h)).toEqual([expect.objectContaining({ cause: 'command' })]);
    } else {
      expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
      expect(items(h)).toEqual([]);
    }
  });

  it.each<[string, TabScreen]>([
    ...(['menu', 'esc_hint', 'prompt_hooks', 'unread', 'interrupting_enter', 'unrecognized', 'mode', 'insert_unseen', 'no_mirror',
      'mirror_dropped', 'host_gone'] as const).map((blocker): [string, TabScreen] => [
      `the screen shows ${blocker}`, { ...CLEAR_SCREEN, clear: false, blocker },
    ]),
    ['the box shows text', { ...CLEAR_SCREEN, clear: false, boxText: true }],
    ['the turn reads working', { ...CLEAR_SCREEN, turn: { session_id: SESSION, turn: 'working' } }],
  ])('holds, and asks the sidecar nothing, while %s', async (_name, screen) => {
    const h = harness();
    const { press } = withCounter(h);
    await press(UP);
    const id = await heldOnKey(h, 'tray');
    h.typing.screenWith = () => screen;
    clickAfter(h, 6_000);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual(
      screen.blocker ? { kind: 'queued', reason: 'input_not_clear', screen: screen.blocker } : { kind: 'queued', reason: 'input_not_clear' },
    );
    expect(h.sidecar.calls).toEqual([]);
    expect(h.typing.trays).toEqual([]);
    const [item] = items(h);
    expect(item).toMatchObject({ reason: 'input_not_clear', cause: 'recalled' });
    expect(item.screen).toBe(screen.blocker ?? undefined);
    /* So the window turns Send now off. */
    expect(item.sendNowOff).toBe(screen.boxText ? 'box_text' : screen.turn?.turn === 'working' ? 'writer_busy' : undefined);
  });

  /* The screen reads the turn idle, but Send now's typing reads the list
     afresh and holds while it doesn't read the writer idle. */
  it.each<[string, ClaudeAgentRead | null]>([
    ['reads the writer busy', { ...IDLE_POLL, status: 'busy' }],
    ['has no poll', null],
  ])("keeps Send now off with writer_busy on an idle screen while the agent list's last poll %s", async (_name, lastPoll) => {
    const h = harness();
    const { press } = withCounter(h);
    await press('\t');
    const id = await heldOnKey(h, 'tray', 'menu');
    h.state.lastPoll = lastPoll;
    await h.clock.advance(KEY_ECHO_MS);
    expect(items(h)).toEqual([expect.objectContaining({ cause: 'menu', sendNowOff: 'writer_busy' })]);
    clickAfter(h, 0);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    expect(h.sidecar.calls).toEqual([]);
  });

  /* Under auto mode's footer the screen can't tell the turn, so a check
     reads the writer idle on the agent list's last poll, while the typing
     reads it idle only on the sidecar's idle answer too (tray-send.ts's
     typeInto). A click the sidecar answers with the writer idle types. One
     it answers with the writer working types nothing and holds the item
     with writer_busy, which the click's own push shows, and act's own
     follow-up check turns Send now back on at once, with no sidecar call,
     as the queue's rule stays. */
  it.each<['tray' | 'text', 'idle' | 'working']>([['tray', 'idle'], ['text', 'idle'], ['tray', 'working'], ['text', 'working']])(
    "answers a click on a %s send where the screen can't tell the turn and the sidecar answers the writer %s",
    async (kind, writerState) => {
      const h = harness();
      const { press } = withCounter(h);
      await press('\t');
      const id = await heldOnKey(h, kind, 'menu');
      h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null });
      await h.clock.advance(KEY_ECHO_MS);
      expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'menu' })]);
      expect(items(h)[0].sendNowOff).toBeUndefined();
      h.sidecar.releaseWith = () => answered(trayAnswer({ writer_state: writerState }));
      h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
        ? recordAnswer({ writerState })
        : recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }));
      const typings = () => (kind === 'tray' ? h.typing.trays : h.typing.texts).filter((typing) => typing.screenOverKeys);
      clickAfter(h, 0);
      if (writerState === 'idle') {
        expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
        expect(typings()).toHaveLength(1);
        expect(items(h)).toEqual([]);
        return;
      }
      const pushed = h.pushes.length;
      expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
      await settle();
      expect(typings()).toHaveLength(1);
      expect(h.sidecar.of('writeRecord').filter((body) => (body as SendRecordWrite).state === 'written')).toEqual([]);
      /* The click's hold, then the follow-up check's, as the window saw
         them, and the click's own sidecar call alone. */
      const shown = h.pushes.slice(pushed).map((snapshot) => snapshot.queues.flatMap((queue) => queue.items));
      expect(shown.map((pushedItems) => pushedItems.map((item) => [item.id, item.cause, item.sendNowOff]))).toEqual([
        [[id, 'menu', 'writer_busy']], [[id, 'menu', undefined]],
      ]);
      expect(h.sidecar.calls.map((call) => call.route)).toEqual([kind === 'tray' ? 'release' : 'writeRecord']);
      expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'input_not_clear', cause: 'menu' })]);
      expect(items(h)[0].sendNowOff).toBeUndefined();
    },
  );

  it("holds, and asks the sidecar nothing, while the agent list's last poll reads the writer busy", async () => {
    const h = harness();
    const { press } = withCounter(h);
    await press(UP);
    const id = await heldOnKey(h, 'tray');
    h.state.lastPoll = { ...IDLE_POLL, status: 'busy' };
    clickAfter(h, 6_000);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    expect(h.sidecar.calls).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ cause: 'recalled', sendNowOff: 'writer_busy' })]);
    h.state.lastPoll = IDLE_POLL;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)[0].sendNowOff).toBeUndefined();
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
  });

  /* The window keeps Send now off while the item's latest check read text
     in the box or the writer at work. A click that comes anyway goes by
     what the item knows, though the box cleared since, and types nothing;
     a click after a check that reads the box clear with the writer idle
     types. */
  it.each<['tray' | 'text', string, (h: Harness) => void, SendNowOff]>([
    ['tray', 'the box shows text', (h) => { h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, boxText: true }); }, 'box_text'],
    ['text', 'the box shows text', (h) => { h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, boxText: true }); }, 'box_text'],
    ['tray', 'the turn reads working', (h) => {
      h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: { session_id: SESSION, turn: 'working' } });
    }, 'writer_busy'],
    ['text', "the agent list's last poll reads the writer busy", (h) => { h.state.lastPoll = { ...IDLE_POLL, status: 'busy' }; }, 'writer_busy'],
  ])('refuses a click on a %s send whose latest check read that %s, and types at a click after a check reads the box clear', async (
    kind, _name, arrange, off,
  ) => {
    const h = harness();
    const { press } = withCounter(h);
    await press(UP);
    const id = await heldOnKey(h, kind);
    arrange(h);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'recalled', sendNowOff: off })]);
    const overKeys = () => (kind === 'tray' ? h.typing.trays : h.typing.texts).filter((typing) => typing.screenOverKeys);
    h.typing.screenWith = () => CLEAR_SCREEN;
    h.state.lastPoll = IDLE_POLL;
    clickAfter(h, 6_000);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(overKeys()).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'recalled' })]);
    expect(items(h)[0].sendNowOff).toBeUndefined();
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
    expect(overKeys()).toHaveLength(1);
    expect(items(h)).toEqual([]);
  });

  it.each<[InputHoldCause | undefined]>([['paste_open'], ['command'], ['vim_keys'], ['overflow'], [undefined]])(
    'is off for a hold whose cause is %s: it answers the item as it waits and asks the sidecar nothing',
    async (cause) => {
      const h = harness();
      h.join(trayJoin({ reason: 'input_not_clear', ...(cause && { cause }) }));
      h.clock.at += 60_000;
      expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
      expect(h.sidecar.calls).toEqual([]);
      expect(h.typing.trays).toEqual([]);
    },
  );

  it('is off for a hold a screen blocker gave too, whatever the cause', async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'input_not_clear', screen: 'menu', cause: 'recalled' }));
    h.clock.at += 60_000;
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'input_not_clear', screen: 'menu' });
    expect(h.sidecar.calls).toEqual([]);
  });

  /* The window reads what keeps Send now off from the item, whichever way
     the hold came: a join for a new item, a join again for a known one, or
     the type IPC's own typing. A click goes by what the item knows. */
  it('keeps the sendNowOff a join gives a new item, and the one a later join gives a known item', async () => {
    const h = harness();
    h.state.lastPoll = IDLE_POLL;
    h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'box_text' }));
    expect(items(h)).toEqual([expect.objectContaining({ id: 'ts_1', cause: 'recalled', sendNowOff: 'box_text' })]);
    h.join(trayJoin({ sendId: 'ts_2', reason: 'input_not_clear', cause: 'recalled' }));
    expect(items(h)[1].sendNowOff).toBeUndefined();
    h.join(trayJoin({ sendId: 'ts_2', reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'box_text' }));
    expect(items(h)).toEqual([
      expect.objectContaining({ id: 'ts_1', sendNowOff: 'box_text' }), expect.objectContaining({ id: 'ts_2', sendNowOff: 'box_text' }),
    ]);
    h.clock.at += 60_000;
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    expect(h.sidecar.calls).toEqual([]);
    expect(h.typing.trays).toEqual([]);
  });

  it("keeps the sendNowOff the type IPC's typing gives a held text send", async () => {
    const h = harness();
    h.state.lastPoll = IDLE_POLL;
    h.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'box_text' });
    const id = await heldOnKey(h, 'text');
    expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'box_text' })]);
    clickAfter(h, 60_000);
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    expect(h.sidecar.calls).toEqual([]);
  });

  /* A Codex tab's composer stands for its prompt, so no key counter's
     hold is the screen's to answer for there. The click comes on a clear,
     idle screen while the agent list's last poll reads the writer idle and
     no key came for a minute, where a Claude Code tab's click types, so
     only the tab's harness keeps it off. The click's outcome shows the item
     still queued. A Codex tab's regular check, which runs at once after a
     Send now click, types the item next, so once the queue settles the one
     typing is that check's, with no screen answer over keys. */
  it('is off in a Codex tab, whose composer stands for its prompt', async () => {
    const h = harness();
    h.terminal.harness = 'codex_tab';
    h.state.lastPoll = IDLE_POLL;
    h.typing.screenWith = () => CLEAR_SCREEN;
    h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
    h.clock.at += 60_000;
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
    await settle();
    expect(h.typing.trays).toEqual([expect.objectContaining({ sendNow: false, screenOverKeys: false })]);
    expect(items(h)).toEqual([]);
    /* The same click in a Claude Code tab types. */
    const claude = harness();
    claude.state.lastPoll = IDLE_POLL;
    claude.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
    claude.clock.at += 60_000;
    expect(await claude.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'typed', state: 'typed' });
  });

  it.each<[string, (h: Harness) => void, Partial<TrayJoin>]>([
    ['the screen check held the item for a dialog', () => {}, { screen: 'dialog', cause: 'recalled' }],
    ['the screen shows a dialog', (h) => { h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, dialog: true, clear: false, blocker: 'unrecognized' }); }, {}],
    ['the typing meets a dialog on the screen', (h) => {
      h.typing.trayWith = ({ answer }) => ({
        kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear', detail: 'screen', screen: 'dialog',
      });
    }, {}],
    ["the writer's hooks hold the item for a permission prompt the screen still shows", (h) => {
      h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, dialog: true, clear: false, blocker: 'unrecognized' });
    }, { cause: 'dialog', screen: 'unrecognized' }],
  ])('answers dialog_open while %s', async (_name, arrange, join) => {
    const h = harness();
    h.state.lastPoll = IDLE_POLL;
    h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled', ...join }));
    arrange(h);
    h.clock.at += 60_000;
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(h.sidecar.of('release').filter((body) => (body as TrayRelease).send_now)).toEqual([]);
  });

  /* The agent list's waitingFor and the sidecar's needs_you alone are no
     dialog: with none on the screen, the click types or the item stays
     queued with the sidecar's reason. */
  it("types while only the agent list's last poll shows the writer waiting on the user", async () => {
    const h = harness();
    h.state.lastPoll = { ...IDLE_POLL, waitingFor: 'permission prompt' };
    h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
    h.clock.at += 60_000;
    expect(await h.queue.act({ action: 'send_now', id: 'ts_1' })).toEqual({ kind: 'typed', state: 'typed' });
  });

  it.each(['tray', 'text'] as const)('keeps a %s send queued as needs_you, with no dialog refusal, when the sidecar answers needs_you', async (kind) => {
    const h = harness();
    h.state.lastPoll = IDLE_POLL;
    h.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', cause: 'recalled' });
    const id = await heldOnKey(h, kind);
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
      ? recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null })
      : recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }));
    h.clock.at += 60_000;
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'needs_you' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
  });

  /* A text send's release writes its record, and its typing answers as a
     text send's does. */
  it('answers dialog_open for a text send whose typing meets a dialog on the screen', async () => {
    const h = harness();
    h.state.lastPoll = IDLE_POLL;
    h.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', cause: 'recalled' });
    const id = await heldOnKey(h, 'text');
    h.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', screen: 'dialog' });
    h.clock.at += 60_000;
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
  });

  /* The key counter's `dialog` cause can outlast the dialog: a key it
     couldn't follow in one leaves it until the user sends a message in the
     tab. With no dialog on the screen, the item waits and nothing says a
     dialog is open, whether the item came with the cause or the click's own
     typing met it. */
  it.each(['tray', 'text'] as const)("leaves a %s send queued, with no dialog refusal, over the key counter's dialog cause and no dialog on the screen", async (kind) => {
    const waits = { kind: 'queued', reason: 'input_not_clear' };
    const stale = harness();
    stale.state.lastPoll = IDLE_POLL;
    stale.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', cause: 'dialog' });
    if (kind === 'tray') stale.join(trayJoin({ reason: 'input_not_clear', cause: 'dialog' }));
    const id = kind === 'tray' ? 'ts_1' : await heldOnKey(stale, 'text');
    stale.sidecar.calls.length = 0;
    expect(await stale.queue.act({ action: 'send_now', id })).toEqual(waits);
    expect(stale.sidecar.calls).toEqual([]);
    const met = harness();
    met.state.lastPoll = IDLE_POLL;
    met.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', cause: 'recalled' });
    if (kind === 'tray') met.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
    const metId = kind === 'tray' ? 'ts_1' : await heldOnKey(met, 'text');
    met.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', cause: 'dialog' });
    met.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear', cause: 'dialog' });
    met.clock.at += 60_000;
    expect(await met.queue.act({ action: 'send_now', id: metId })).toEqual(waits);
    expect(items(met)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'dialog' })]);
  });

  /* An edit takes the sidecar's reason, and the key counter's cause belongs
     to the hold it replaced. */
  it("types an edited item the sidecar now holds for no_input_state, with the key counter's cause gone", async () => {
    const h = harness();
    h.typing.textWith = () => ({ kind: 'held', reason: 'input_not_clear', cause: 'dialog' });
    const id = await heldOnKey(h, 'text');
    expect(await h.queue.act({ action: 'edit_begin', id })).toEqual({ kind: 'edit_held' });
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'no_input_state', writerState: null }));
    expect(await h.queue.act({ action: 'edit_text', id, text: 'run only the unit tests' })).toEqual({ kind: 'edited' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'no_input_state' })]);
    expect(items(h)[0].cause).toBeUndefined();
    h.sidecar.recordWith = new FakeSidecar().recordWith;
    h.typing.textWith = () => ({ kind: 'typed', state: 'typed', enteredAt: ENTERED });
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
    expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'written', send_now: true });
  });

  /* A check that reads the key log's hold on a screen that doesn't show the
     box clear gives the item that hold's cause, and what keeps Send now
     off. */
  it.each<[string, TabScreen, ClaudeAgentRead | null, SendNowOff | undefined]>([
    ['text in the box', { ...CLEAR_SCREEN, clear: false, boxText: true }, null, 'box_text'],
    ['a menu over a working turn', { ...CLEAR_SCREEN, clear: false, blocker: 'menu', turn: { session_id: SESSION, turn: 'working' } }, null, 'writer_busy'],
    ['a menu while the last poll reads the writer busy', { ...CLEAR_SCREEN, clear: false, blocker: 'menu' }, { ...IDLE_POLL, status: 'busy' }, 'writer_busy'],
    ['a menu over an idle writer', { ...CLEAR_SCREEN, clear: false, blocker: 'menu' }, IDLE_POLL, undefined],
  ])("gives a held item the key log's cause when a check reads the log on a screen that shows %s", async (_name, screen, lastPoll, off) => {
    const h = harness();
    h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
    h.typing.screenWith = () => screen;
    h.state.lastPoll = lastPoll;
    h.terminal.prompt = { kind: 'not_clear', cause: 'stash' };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'stash' })]);
    expect(items(h)[0].screen).toBe(screen.blocker ?? undefined);
    expect(items(h)[0].sendNowOff).toBe(off);
  });

  /* A menu that opens while the queue trusts the hold takes the item's
     blocker at the next check, so the window turns Send now off; the items
     behind the head take the head's hold. */
  it("takes the screen's blocker for a held input at the next check, with no sidecar call", async () => {
    const h = harness();
    const { press } = withCounter(h);
    await press(UP);
    h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
    h.join(trayJoin({ sendId: 'ts_2', reason: 'no_input_state' }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(1);
    expect(items(h)).toEqual([
      expect.objectContaining({ id: 'ts_1', reason: 'input_not_clear', cause: 'recalled' }),
      expect.objectContaining({ id: 'ts_2', reason: 'input_not_clear', cause: 'recalled' }),
    ]);
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, blocker: 'menu' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(1);
    expect(items(h)).toEqual([
      expect.objectContaining({ id: 'ts_1', screen: 'menu', cause: 'recalled' }),
      expect.objectContaining({ id: 'ts_2', screen: 'menu', cause: 'recalled' }),
    ]);
  });

  /* The default level drops INFO, so the cause logs at WARNING, once per
     item and cause, with the session and no text. */
  it("logs an input_not_clear hold's cause at WARNING once per item and cause", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const events = () => warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((record) => String(record.event).startsWith('factory_send_queue_input_not_clear_'));
    try {
      const h = harness();
      h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
      h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
      h.join(trayJoin({ reason: 'input_not_clear', cause: 'stash' }));
      h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
      h.join(trayJoin({ sendId: 'ts_2', reason: 'input_not_clear', cause: 'recalled' }));
      h.join(trayJoin({ sendId: 'ts_3', reason: 'input_not_clear' }));
      h.join(trayJoin({ sendId: 'ts_4', reason: 'unsent_text', cause: 'recalled' }));
      expect(events()).toEqual([
        expect.objectContaining({ logger: 'main.factory.send-queue', log_level: 'WARNING', event: 'factory_send_queue_input_not_clear_recalled', session_id: SESSION }),
        expect.objectContaining({ event: 'factory_send_queue_input_not_clear_stash' }),
        expect.objectContaining({ event: 'factory_send_queue_input_not_clear_recalled' }),
      ]);
    } finally {
      warn.mockRestore();
    }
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

  it.each<[TrayHoldReason]>([['needs_you'], ['no_input_state'], ['stopped'], ['writer_paused'], ['input_not_clear']])(
    'is not offered for %s, and types nothing',
    async (reason) => {
      const h = harness();
      h.join(trayJoin({ reason }));
      expect(await h.queue.act({ action: 'send_anyway', id: 'ts_1' })).toEqual({ kind: 'queued', reason });
      expect(h.typing.trays).toEqual([]);
    },
  );
});

describe('Edit', () => {
  it.each<[TrayHoldReason]>([['needs_you'], ['no_input_state'], ['stopped'], ['writer_paused'], ['unsent_text'], ['input_not_clear']])(
    "writes a %s text send's new text to its record, and checks the head at once",
    async (reason) => {
      const h = harness();
      const id = await queueText(h, reason);
      h.sidecar.calls.length = 0;
      h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason, writerState: null }));
      expect(await h.queue.act({ action: 'edit_text', id, text: 'run only the unit tests' })).toEqual({ kind: 'edited' });
      expect(h.sidecar.calls[0]).toEqual({ route: 'writeRecord', id, body: {
        state: 'queued', session_id: SESSION, box: 'chat_view', text: 'run only the unit tests', reason: null, screen: TURN, send_now: false, entered_at: null, retry: false,
      } });
      expect(items(h)).toEqual([expect.objectContaining({ text: 'run only the unit tests', reason })]);
      await settle();
      /* The check at once after the action. */
      expect(h.sidecar.of('writeRecord')).toHaveLength(2);
    },
  );

  /* The write answers for the screen as the save read it, so the item waits
     for what shows then: a menu the user opened as they edited, or nothing
     once a dialog closed. */
  it('posts the screen as the save reads it, and keeps what it shows with the reason the sidecar answers', async () => {
    const h = harness();
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, dialog: true, clear: false, blocker: 'dialog' });
    const id = await queueText(h, 'needs_you');
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'needs_you', screen: 'dialog' })]);
    expect(await h.queue.act({ action: 'edit_begin', id })).toEqual({ kind: 'edit_held' });
    const working: TrayScreenRead = { session_id: SESSION, turn: 'working' };
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: working, clear: false, blocker: 'menu' });
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'no_input_state', writerState: null }));
    expect(await h.queue.act({ action: 'edit_text', id, text: 'run only the unit tests' })).toEqual({ kind: 'edited' });
    expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ text: 'run only the unit tests', screen: working });
    expect(items(h)).toEqual([expect.objectContaining({ text: 'run only the unit tests', reason: 'no_input_state', screen: 'menu' })]);
    h.typing.screenWith = () => CLEAR_SCREEN;
    expect(await h.queue.act({ action: 'edit_text', id, text: 'run the lint' })).toEqual({ kind: 'edited' });
    expect(items(h)[0].screen).toBeUndefined();
  });

  it('keeps an edited item the sidecar would release as it waits, until its next check', async () => {
    const h = harness();
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, dialog: true, clear: false, blocker: 'dialog' });
    const id = await queueText(h, 'needs_you');
    expect(await h.queue.act({ action: 'edit_begin', id })).toEqual({ kind: 'edit_held' });
    expect(await h.queue.act({ action: 'edit_text', id, text: 'run only the unit tests' })).toEqual({ kind: 'edited' });
    expect(items(h)).toEqual([expect.objectContaining({ text: 'run only the unit tests', reason: 'needs_you', screen: 'dialog' })]);
    expect(h.typing.texts).toEqual([]);
  });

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
    h.join(trayJoin({ reason: 'needs_you' }));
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
    h.join(trayJoin({ reason: 'needs_you' }));
    h.sidecar.notesWith = () => answer;
    expect(await h.queue.act({ action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: 'x' }] })).toEqual(outcome);
    expect(items(h)).toHaveLength(left);
  });

  it('answers not_queued for an Edit of the wrong kind', async () => {
    const h = harness();
    h.join(trayJoin());
    const id = await queueText(h);
    expect(await h.queue.act({ action: 'edit_text', id: 'ts_1', text: 'x' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(await h.queue.act({ action: 'edit_notes', id, notes: [{ noteId: 'tn_1', note: 'x' }] })).toEqual({ kind: 'refused', refusal: 'not_queued' });
  });
});

describe('Remove', () => {
  it('returns a tray send to the tray with removed_by_user', async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'stopped' }));
    expect(await h.queue.act({ action: 'remove', id: 'ts_1' })).toEqual({ kind: 'removed', text: null });
    expect(h.sidecar.calls).toEqual([{ route: 'deliver', id: 'ts_1', body: {
      result: 'removed', reason: 'removed_by_user', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null,
    } }]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  it('gives a text send its words back, closes its record removed, and lists the words for the box', async () => {
    const h = harness();
    const id = await queueText(h, 'writer_paused');
    expect(await h.queue.act({ action: 'remove', id })).toEqual({ kind: 'removed', text: 'run the tests again' });
    expect(h.sidecar.of('writeRecord').at(-1)).toEqual({
      state: 'removed', session_id: SESSION, box: 'chat_view', text: null, reason: 'removed_by_user', screen: null, send_now: false, entered_at: null, retry: false,
    });
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [{
      id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'removed_by_user', returnedAt: WALL,
    }] });
  });

  it.each<[string, SidecarAnswer<never>]>([
    ['not_found', refused(404, 'not_found')], ['send_not_queued', refused(409, 'send_not_queued')], ['delivery_conflict', refused(409, 'delivery_conflict')],
  ])('takes out a tray send the sidecar answers %s, and answers not_queued', async (_name, answer) => {
    const h = harness();
    h.join(trayJoin());
    h.sidecar.deliverWith = () => answer;
    expect(await h.queue.act({ action: 'remove', id: 'ts_1' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(items(h)).toEqual([]);
  });

  it('keeps the item when no sidecar answers', async () => {
    const h = harness();
    h.join(trayJoin());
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

/* A typed record's Retry, Ask again and Resolve, from the text desktop main
   keeps after `written`. */
describe("a typed record's Retry and Resolve", () => {
  async function typed(h: Harness): Promise<string> {
    const outcome = await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'run the tests again' });
    expect(outcome).toMatchObject({ kind: 'typed', id: RECORD_1 });
    h.sidecar.calls.length = 0;
    return RECORD_1;
  }

  it('keeps the text after written, and a Retry writes the record queued again with the same text and id, then written', async () => {
    const h = harness();
    const id = await typed(h);
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'typed', state: 'typed' });
    expect(h.sidecar.of('writeRecord')).toEqual([
      expect.objectContaining({ state: 'queued', session_id: SESSION, box: 'chat_view', text: 'run the tests again', screen: TURN, retry: true }),
      expect.objectContaining({ state: 'written', text: null, retry: false }),
    ]);
    expect(h.sidecar.calls.every((call) => call.id === id)).toBe(true);
    expect(h.typing.texts.at(-1)).toMatchObject({ recordId: id, text: 'run the tests again' });
    /* A second Ask again still has the text. */
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'typed', state: 'typed' });
  });

  it('lets an item the sidecar flagged while it waited leave the queue, and a Retry types its words with retry', async () => {
    const h = harness();
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'check the release notes' })).toMatchObject({ kind: 'queued', id: RECORD_1 });
    h.sidecar.recordWith = () => answered(recordAnswer({ state: 'needs_attention', reason: 'queued_too_long', delivered: null, writerState: null }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.queue.snapshot().queues).toEqual([]);
    expect(h.queue.snapshot().returned).toEqual([]);
    expect(h.sidecar.of('writeRecord').every((body) => (body as SendRecordWrite).retry === false)).toBe(true);
    h.sidecar.calls.length = 0;
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued' ? recordAnswer() : recordAnswer({ state: body.state, delivered: null, writerState: null }));
    expect(await h.queue.act({ action: 'retry_record', id: RECORD_1, sessionId: SESSION })).toEqual({ kind: 'typed', state: 'typed' });
    expect(h.sidecar.of('writeRecord')[0]).toEqual(expect.objectContaining({ state: 'queued', text: 'check the release notes', retry: true }));
    expect(h.sidecar.of('recordWords')).toEqual([]);
  });

  it('answers a Retry the sidecar holds as queued, and the queue keeps it under the record id', async () => {
    const h = harness();
    const id = await typed(h);
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'queued', reason: 'needs_you' });
    expect(h.queue.snapshot().queues[0]?.items).toEqual([expect.objectContaining({ id })]);
  });

  it('keeps a Retry to an agent that comes back in its queue, and refuses one to an agent that ended for good', async () => {
    const h = harness();
    const id = await typed(h);
    h.terminals.delete(SESSION);
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'refused', refusal: 'no_agent' });
    expect(h.sidecar.of('writeRecord')).toEqual([]);
    h.state.comesBack.add(SESSION);
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'stopped', writerState: null }));
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'queued', reason: 'stopped' });
    expect(h.sidecar.of('writeRecord')).toEqual([expect.objectContaining({ state: 'queued', text: 'run the tests again', retry: true })]);
    expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'stopped' })]);
  });

  it.each(['read', 'needs_attention', 'finished_unanswered'] as const)('keeps the text when the record comes to %s', async (state) => {
    const h = harness();
    const id = await typed(h);
    h.queue.recordChanged(id, state);
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toMatchObject({ kind: 'typed' });
  });

  it.each(['answered', 'resolved'] as const)('drops the text when the record comes to %s, and a Retry then writes nothing', async (state) => {
    const h = harness();
    const id = await typed(h);
    h.queue.recordChanged(id, state);
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'not_open' });
    expect(h.sidecar.of('writeRecord')).toEqual([]);
    expect(h.typing.texts).toHaveLength(1);
  });

  it('answers not_open for a record it never typed, and for one of another store', async () => {
    const h = harness();
    expect(await h.queue.act({ action: 'retry_record', id: RECORD_2, sessionId: SESSION })).toEqual({ kind: 'not_open' });
    const id = await typed(h);
    h.state.scope = 'account:other';
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'not_open' });
    expect(h.sidecar.of('writeRecord')).toEqual([]);
  });

  it('types the words the sidecar still holds when it kept none, as after a restart of Cowork', async () => {
    const h = harness();
    h.sidecar.wordsWith = () => answered({ agentName: 'Build', box: 'dock', text: 'check the release notes' });
    expect(await h.queue.act({ action: 'retry_record', id: RECORD_2, sessionId: SESSION })).toEqual({ kind: 'typed', state: 'typed' });
    expect(h.sidecar.calls[0]).toEqual({ route: 'recordWords', id: RECORD_2, body: SESSION });
    expect(h.sidecar.of('writeRecord')[0]).toEqual(expect.objectContaining({ state: 'queued', session_id: SESSION, box: 'dock', text: 'check the release notes' }));
    expect(h.typing.texts.at(-1)).toMatchObject({ recordId: RECORD_2, text: 'check the release notes' });
  });

  it('answers a Retry it can’t read the words for while the sidecar is down as unavailable, and types nothing', async () => {
    const h = harness();
    h.sidecar.wordsWith = () => ({ kind: 'unavailable' });
    expect(await h.queue.act({ action: 'retry_record', id: RECORD_2, sessionId: SESSION })).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(h.sidecar.of('writeRecord')).toEqual([]);
    expect(h.typing.texts).toEqual([]);
  });

  it('answers not_open for a Retry the sidecar refuses as closed, and types nothing', async () => {
    const h = harness();
    const id = await typed(h);
    h.sidecar.recordWith = () => refused(409, 'send_record_closed');
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'not_open' });
    expect(h.typing.texts).toHaveLength(1);
  });

  it('posts Resolve and drops the text', async () => {
    const h = harness();
    const id = await typed(h);
    expect(await h.queue.act({ action: 'resolve_record', id })).toEqual({ kind: 'resolved' });
    expect(h.sidecar.calls).toEqual([{ route: 'resolveRecord', id, body: null }]);
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'not_open' });
  });

  it('answers not_open for a Resolve of a record outside the retry states, and keeps its text', async () => {
    const h = harness();
    const id = await typed(h);
    h.sidecar.resolveWith = () => refused(409, 'send_record_not_open');
    expect(await h.queue.act({ action: 'resolve_record', id })).toEqual({ kind: 'not_open' });
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toMatchObject({ kind: 'typed' });
  });

  it('answers unavailable for a Resolve no sidecar answered, and keeps the text', async () => {
    const h = harness();
    const id = await typed(h);
    h.sidecar.resolveWith = () => UNAVAILABLE;
    expect(await h.queue.act({ action: 'resolve_record', id })).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toMatchObject({ kind: 'typed' });
  });

  it('drops every kept text at a quit', async () => {
    const h = harness();
    const id = await typed(h);
    h.queue.stop();
    expect(await h.queue.act({ action: 'retry_record', id, sessionId: SESSION })).toEqual({ kind: 'failed', failure: 'unavailable' });
  });
});

describe('the snapshot', () => {
  /* A tray send's item carries no words of the message the agent gets,
     whose first line is the send id and the page's file: each view reads
     the user's own notes from the sidecar's sends list. */
  it("lists each tab's items oldest first, with a tray send's note count and a held item's blocker", async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'input_not_clear', screen: 'menu' }));
    const id = await queueText(h, 'input_not_clear');
    h.join(trayJoin({ sendId: 'ts_9', sessionId: OTHER, agentName: 'review-2', noteCount: 1 }));
    expect(h.queue.snapshot()).toMatchObject({
      queues: [
        { sessionId: SESSION, agentName: 'build-7', items: [
          {
            kind: 'tray', id: 'ts_1', sessionId: SESSION, agentName: 'build-7', pageId: 'pg_1', noteCount: 2,
            reason: 'input_not_clear', queuedAt: WALL, screen: 'menu',
          },
          { kind: 'text', id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', reason: 'input_not_clear', queuedAt: WALL },
        ] },
        { sessionId: OTHER, agentName: 'review-2', items: [{
          kind: 'tray', id: 'ts_9', sessionId: OTHER, agentName: 'review-2', pageId: 'pg_1', noteCount: 1,
          reason: 'no_input_state', queuedAt: WALL,
        }] },
      ],
      returned: [],
    });
    expect(h.queue.snapshot().queues[1].items[0]).toEqual({
      kind: 'tray', id: 'ts_9', sessionId: OTHER, agentName: 'review-2', pageId: 'pg_1', noteCount: 1, reason: 'no_input_state', queuedAt: WALL,
    });
    expect(h.pushes).toHaveLength(3);
    expect(h.pushes.at(-1)).toEqual(h.queue.snapshot());
  });

  it("takes a tray send that joins again as the same item with its new reason", async () => {
    const h = harness();
    h.join(trayJoin());
    h.join(trayJoin({ reason: 'unsent_text' }));
    expect(items(h)).toEqual([expect.objectContaining({ id: 'ts_1', reason: 'unsent_text' })]);
  });

  it('answers what the head waits for, or null for an empty queue', async () => {
    const h = harness();
    expect(h.queue.waiting(SESSION)).toBeNull();
    h.join(trayJoin({ reason: 'stopped' }));
    h.join(trayJoin({ sendId: 'ts_2', reason: 'needs_you' }));
    expect(h.queue.waiting(SESSION)).toEqual({ reason: 'stopped' });
    expect(h.queue.waiting(OTHER)).toBeNull();
    h.join(trayJoin({ sendId: 'ts_3', sessionId: OTHER, reason: 'input_not_clear', screen: 'menu', cause: 'recalled', sendNowOff: 'writer_busy' }));
    expect(h.queue.waiting(OTHER)).toEqual({ reason: 'input_not_clear', screen: 'menu', cause: 'recalled', sendNowOff: 'writer_busy' });
  });
});

describe('the drains', () => {
  async function filled() {
    const h = harness();
    h.join(trayJoin({ reason: 'needs_you' }));
    const id = await queueText(h, 'needs_you');
    h.join(trayJoin({ sendId: 'ts_9', sessionId: OTHER }));
    h.sidecar.calls.length = 0;
    return { h, id };
  }

  it('keep the queue of a resumable exit, each item held as stopped, and report nothing', async () => {
    const { h } = await filled();
    await h.queue.agentEnded(SESSION, true);
    expect(h.queue.snapshot().queues[0].items.map((item) => item.reason)).toEqual(['stopped', 'stopped']);
    expect(h.sidecar.calls).toEqual([]);
    expect(h.queue.waiting(SESSION)).toEqual({ reason: 'stopped' });
  });

  it('drain the tab at End agent or an exit that cannot resume: tab_gone, and the words back to their box', async () => {
    const { h, id } = await filled();
    await h.queue.agentEnded(SESSION, false);
    expect(h.sidecar.calls).toEqual(expect.arrayContaining([
      { route: 'deliver', id: 'ts_1', body: { result: 'tab_gone', reason: null, at: null, entered_at: null, recipient_session_id: SESSION, evidence: null } },
      { route: 'writeRecord', id, body: expect.objectContaining({ state: 'tab_gone', reason: null, text: null }) },
    ]));
    expect(h.sidecar.calls).toHaveLength(2);
    expect(h.queue.snapshot()).toMatchObject({
      queues: [expect.objectContaining({ sessionId: OTHER })],
      returned: [expect.objectContaining({ id, cause: 'agent_ended', text: 'run the tests again', box: 'chat_view' })],
    });
    /* Nothing more types for the drained tab. */
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.calls.filter((call) => call.route === 'release').map((call) => call.id)).toEqual(['ts_9']);
  });

  it('drain after the typing a check started, never under it', async () => {
    const h = harness();
    h.join(trayJoin());
    h.join(trayJoin({ sendId: 'ts_2' }));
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
      { route: 'deliver', id: 'ts_1', body: { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null } },
      { route: 'deliver', id: 'ts_9', body: { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, recipient_session_id: OTHER, evidence: null } },
      { route: 'writeRecord', id, body: expect.objectContaining({ state: 'removed', reason: 'switched_accounts' }) },
    ]));
    /* The switch replaces the window, so the record keeps the words for
       the store's next start read. */
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  it('type nothing for a check the sidecar answers after the drain, and return a send it released', async () => {
    const h = harness();
    h.join(trayJoin());
    let answer!: () => void;
    h.sidecar.gate = new Promise((resolve) => { answer = resolve; });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    await h.queue.drainForSwitch();
    answer();
    await settle();
    expect(h.typing.trays).toEqual([]);
    expect(h.sidecar.calls.filter((call) => call.route === 'deliver').map((call) => call.body)).toEqual([
      { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null },
      { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null },
    ]);
  });

  it('type nothing for a check the sidecar answers after the quit, and report nothing', async () => {
    const h = harness();
    h.join(trayJoin());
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
    h.join(trayJoin({ sendId: 'ts_3' }));
    expect(h.sidecar.calls).toEqual([]);
    expect(h.clock.pending).toBe(0);
  });

  it('empty the queue at once, and report a drain no sidecar answers again with a doubling wait until one does', async () => {
    const { h, id } = await filled();
    h.sidecar.deliverWith = () => UNAVAILABLE;
    h.sidecar.recordWith = () => UNAVAILABLE;
    await h.queue.agentEnded(SESSION, false);
    expect(h.sidecar.calls).toHaveLength(2);
    expect(h.queue.snapshot().queues.map((queue) => queue.sessionId)).toEqual([OTHER]);
    /* The words come back once the record closed, which keeps them. */
    expect(h.queue.snapshot().returned).toEqual([]);
    h.sidecar.deliverWith = () => answered('returned');
    h.sidecar.recordWith = (_id, body) => answered(recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }));
    h.terminals.delete(OTHER);
    await h.clock.advance(500);
    expect(h.sidecar.calls.map((call) => [call.route, call.id])).toEqual([
      ['deliver', 'ts_1'], ['writeRecord', id], ['deliver', 'ts_1'], ['writeRecord', id],
    ]);
    expect(h.queue.snapshot().returned).toEqual([expect.objectContaining({ id, cause: 'agent_ended' })]);
    await h.clock.advance(60_000);
    expect(h.sidecar.calls.filter((call) => call.route !== 'release')).toHaveLength(4);
  });
});

describe('the restart return', () => {
  function startAnswer(): QueuedAtStart {
    return {
      traySends: [{ id: 'ts_old', sessionId: SESSION }],
      records: [{ recordId: RECORD_2, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'left from the last run' }],
      returned: [],
    };
  }

  it('returns each queued tray send with restarted, closes each record removed, and gives its words back; nothing types', async () => {
    const h = harness();
    h.sidecar.queuedWith = () => answered(startAnswer());
    await h.queue.startRead();
    expect(h.sidecar.calls).toEqual([
      { route: 'queuedSends', id: null, body: null },
      { route: 'deliver', id: 'ts_old', body: { result: 'removed', reason: 'restarted', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null } },
      { route: 'writeRecord', id: RECORD_2, body: {
        state: 'removed', session_id: SESSION, box: 'dock', text: null, reason: 'restarted', screen: null, send_now: false, entered_at: null, retry: false,
      } },
    ]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [{
      id: RECORD_2, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'left from the last run', cause: 'restarted', returnedAt: WALL,
    }] });
    expect(h.typing.trays.length + h.typing.texts.length).toBe(0);
  });

  it('reads once per store in an app run, and again only when no answer came', async () => {
    const h = harness();
    h.sidecar.queuedWith = () => UNAVAILABLE;
    await h.queue.startRead();
    h.sidecar.queuedWith = () => answered({ traySends: [], records: [], returned: [] });
    await h.queue.startRead();
    await h.queue.startRead();
    expect(h.sidecar.of('queuedSends')).toHaveLength(2);
    /* A run that started in one account reads the next one's store at its
       first ready, and the first store's not again. */
    h.state.scope = 'account:other';
    await h.queue.startRead();
    h.state.scope = SCOPE;
    await h.queue.startRead();
    expect(h.sidecar.of('queuedSends')).toHaveLength(3);
  });

  it('leaves the items this run already queues, and keeps words whose record no sidecar closed out of the list', async () => {
    const h = harness();
    h.join(trayJoin());
    h.sidecar.queuedWith = () => answered({ ...startAnswer(), traySends: [{ id: 'ts_1', sessionId: SESSION }, { id: 'ts_old', sessionId: SESSION }] });
    h.sidecar.recordWith = () => UNAVAILABLE;
    await h.queue.startRead();
    expect(h.sidecar.of('deliver')).toEqual([expect.objectContaining({ reason: 'restarted' })]);
    expect(h.sidecar.calls.filter((call) => call.route === 'deliver').map((call) => call.id)).toEqual(['ts_old']);
    expect(h.queue.snapshot().returned).toEqual([]);
    expect(items(h)).toHaveLength(1);
  });
});

describe("the queue's sidecar calls", () => {
  function fetched(answer: (path: string, init: RequestInit) => Response, proven: SidecarTarget = TARGET) {
    const calls: Array<{ readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: unknown }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return answer(new URL(url).pathname, init ?? {});
    });
    let target: SidecarTarget | null = proven;
    const sidecar = createSendQueueSidecar({ fetch: fetch as unknown as typeof globalThis.fetch, sidecar: () => target });
    return { calls, sidecar, gone: () => { target = null; } };
  }

  const ROW = {
    record_id: RECORD_1, session_id: SESSION, agent_name: 'build-7', box: 'dock', state: 'queued', reason: 'needs_you', text: 'hi',
    created_at: WALL, updated_at: WALL, written_at: null, taken_at: null,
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
      state: 'queued', session_id: SESSION, box: 'dock', text: 'hi', reason: null, screen: null, send_now: false, entered_at: null, retry: false,
    };
    expect(await f.sidecar.writeRecord(RECORD_1, body))
      .toEqual(answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null, text: 'hi' })));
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

  it('reads the queued sends at start, with the closed records whose words no box took and the cause each comes back with', async () => {
    const back = { ...ROW, record_id: RECORD_2, state: 'tab_gone', reason: null, text: 'ended' };
    const f = fetched(() => Response.json({ tray: [{ send_id: 'ts_old', session_id: SESSION, state: 'queued' }], records: [ROW], returned: [back] }));
    expect(await f.sidecar.queuedSends()).toEqual(answered({
      traySends: [{ id: 'ts_old', sessionId: SESSION }], records: [{ recordId: RECORD_1, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'hi' }],
      returned: [{ recordId: RECORD_2, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'ended', cause: 'agent_ended' }],
    }));
    expect(f.calls[0]).toMatchObject({ url: `${TARGET.origin}${FACTORY_QUEUED_SENDS_PATH}`, method: 'GET', body: null });
  });

  /* The start read closes typed records, so the sidecar guards it as it
     guards desktop main's writes: the window proof, the launch's app secret
     and the signed-in assertion. */
  it("reads the queued sends at start with the same headers as a record write", async () => {
    const proven: SidecarTarget = {
      ...TARGET, headers: { Authorization: 'Bearer b-1', [WINDOW_PROOF_HEADER]: 'proof-1', 'X-Cowork-App-Secret': 'secret-1' },
    };
    const f = fetched((pathname) => (pathname === FACTORY_QUEUED_SENDS_PATH
      ? Response.json({ tray: [], records: [], returned: [] })
      : Response.json({ record: ROW, delivered: 'queued', harness: 'claude_code', writer_state: null, asked_since_prompt: false, recent_prompts: [] })), proven);
    await f.sidecar.writeRecord(RECORD_1, {
      state: 'queued', session_id: SESSION, box: 'dock', text: 'hi', reason: null, screen: null, send_now: false, entered_at: null, retry: false,
    });
    await f.sidecar.queuedSends();
    const written = Object.fromEntries(Object.entries(f.calls[0].headers).filter(([name]) => name !== 'content-type'));
    expect(f.calls[1].headers).toEqual(written);
    expect(written).toEqual({
      authorization: 'Bearer b-1', [WINDOW_PROOF_HEADER.toLowerCase()]: 'proof-1', 'x-cowork-app-secret': 'secret-1',
      [FACTORY_SIGNED_IN_HEADER.toLowerCase()]: '1',
    });
  });

  it.each<[SendRecordState, string | null, string | null]>([
    ['tab_gone', null, 'agent_ended'],
    ['removed', 'restarted', 'restarted'],
    ['removed', 'switched_accounts', 'switched_accounts'],
    ['removed', 'not_delivered', 'not_delivered'],
    ['removed', 'removed_by_user', 'removed_by_user'],
    ['removed', 'needs_you', null],
    ['written', null, null],
    ['queued', 'needs_you', null],
  ])('gives a %s record with reason %s back with %s', (state, reason, cause) => {
    expect(returnCauseOf(state, reason as Parameters<typeof returnCauseOf>[1])).toBe(cause);
    const row = { ...ROW, state, reason, text: 'words' };
    expect(parseQueuedSends({ tray: [], records: [], returned: [row] })?.returned).toEqual(
      cause === null ? [] : [{ recordId: RECORD_1, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'words', cause }],
    );
  });

  it('refuses a start read with no returned list, or a returned record with no text', () => {
    expect(parseQueuedSends({ tray: [], records: [] })).toBeNull();
    expect(parseQueuedSends({ tray: [], records: [], returned: [{ ...ROW, state: 'tab_gone', reason: null, text: null }] })).toBeNull();
  });

  it("posts a box's take of a record's words with no body, and reads the record's state", async () => {
    const f = fetched(() => Response.json({ ...ROW, state: 'tab_gone', reason: null, text: null, taken_at: WALL }));
    expect(await f.sidecar.takeRecord(RECORD_1)).toEqual(answered('tab_gone'));
    expect(f.calls).toEqual([{
      url: `${TARGET.origin}${sendRecordTakenPath(RECORD_1)}`, method: 'POST',
      headers: expect.objectContaining({ authorization: 'Bearer b-1' }), body: null,
    }]);
    const queued = fetched(() => Response.json({ detail: 'send_record_queued' }, { status: 409 }));
    expect(await queued.sidecar.takeRecord(RECORD_1)).toEqual(refused(409, 'send_record_queued'));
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
    const f = fetched(() => Response.json({ tray: [], records: [{ ...ROW, text: null }], returned: [] }));
    expect(await f.sidecar.queuedSends()).toEqual(UNAVAILABLE);
  });

  it('makes record ids and release attempt ids the sidecar takes', () => {
    const ids = new Set(Array.from({ length: 20 }, () => newSendRecordId()));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id).toMatch(SEND_RECORD_ID_PATTERN);
    const attempts = new Set(Array.from({ length: 20 }, () => newReleaseAttemptId()));
    expect(attempts.size).toBe(20);
    for (const id of attempts) expect(id).toMatch(TRAY_RELEASE_ATTEMPT_ID_PATTERN);
  });
});

/* A head that desktop main's own checks held gets those checks again with no
   sidecar call, so a draft the user leaves in the input never moves the send
   between `queued` and `sending` each second. */
describe("a head held by desktop main's own checks", () => {
  function released(h: Harness, kind: 'tray' | 'text'): unknown[] {
    return kind === 'tray' ? h.sidecar.of('release') : h.sidecar.of('writeRecord').filter((body) => (body as SendRecordWrite).state === 'queued');
  }

  it.each(['tray', 'text'] as const)('runs five checks of an unsent_text %s send, with the draft still on the screen, and asks the sidecar nothing', async (kind) => {
    const h = harness();
    await queueItem(h, kind, 'unsent_text');
    h.sidecar.calls.length = 0;
    h.terminal.prompt = { kind: 'draft' };
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, clear: false });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
    expect(released(h, kind)).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'unsent_text' })]);
    /* The user clears the draft: the next check asks the sidecar, which
       releases it. */
    h.terminal.prompt = { kind: 'clear' };
    h.typing.screenWith = () => CLEAR_SCREEN;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(released(h, kind)).toHaveLength(1);
    expect(items(h)).toEqual([]);
  });

  /* Typing again would hold Cowork's Enter for the same call and press the
     words out again. */
  it.each(['tray', 'text'] as const)("holds a %s send, and asks the sidecar nothing, while the tool call that held Cowork's Enter waits", async (kind) => {
    const h = harness();
    await queueItem(h, kind, 'input_not_clear');
    h.sidecar.calls.length = 0;
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: { ...TURN, turn: 'working', box: 'clear' }, toolWaits: true });
    await h.clock.advance(SEND_QUEUE_INPUT_RECHECK_MS + SEND_QUEUE_POLL_MS * 5);
    expect(released(h, kind)).toEqual([]);
    expect([...h.typing.trays, ...h.typing.texts]).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', screen: 'tool_waits' })]);
    expect(items(h)[0]).not.toHaveProperty('cause');
    /* The call ran, and the writer's turn goes on. */
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: { ...TURN, turn: 'working', box: 'clear' } });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(released(h, kind)).toHaveLength(1);
  });

  /* A draft or a menu says more of the wait than the call does. */
  it("names the user's draft or the menu over the box while that call waits", async () => {
    const h = harness();
    await queueItem(h, 'tray', 'input_not_clear');
    h.sidecar.calls.length = 0;
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, blocker: 'menu', toolWaits: true });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', screen: 'menu' })]);
    h.terminal.prompt = { kind: 'draft' };
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, boxText: true, toolWaits: true });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'unsent_text' })]);
    expect(h.sidecar.of('release')).toEqual([]);
  });

  /* A Codex tab's composer stands for its prompt: the key counter can't
     follow keys Codex reads, so its log isn't asked. */
  it("holds an unsent_text send to a Codex tab while its composer shows the user's text, and releases it once the composer reads empty", async () => {
    const h = harness();
    h.terminal.harness = 'codex_tab';
    await queueItem(h, 'tray', 'unsent_text');
    h.sidecar.calls.length = 0;
    h.terminal.prompt = { kind: 'not_clear', cause: 'vim_keys' };
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, blocker: null });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.of('release')).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'unsent_text' })]);
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, blocker: 'dialog' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear', screen: 'dialog' })]);
    h.typing.screenWith = () => CLEAR_SCREEN;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(1);
  });

  it.each<[string, (h: Harness) => void, TrayHoldReason, Record<string, unknown>]>([
    ['factory-m0 still pauses the writer', (h) => { h.terminal.held = 'writer_paused'; }, 'writer_paused', {}],
    ["the user's keys still wait for the folder's authority", (h) => { h.terminal.held = 'keys_waiting'; }, 'input_not_clear', {}],
    ['a menu still shows', (h) => { h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, blocker: 'menu' }); }, 'input_not_clear', { screen: 'menu' }],
    ['the screen still has no mirror', (h) => {
      h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, clear: false, blocker: 'no_mirror', unread: 'no_mirror' });
    }, 'input_not_clear', { screen: 'no_mirror' }],
  ])('holds a writer_paused item, with no sidecar call, while %s', async (_name, arrange, reason, screen) => {
    const h = harness();
    await queueItem(h, 'tray', 'writer_paused');
    arrange(h);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.of('release')).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason, ...screen })]);
  });

  /* A Codex tab's composer stands for its prompt, so the key counter's
     log keeps no trust in a held input there: a check that reads the
     composer clear with the writer idle asks the sidecar again. In a
     Claude Code tab the same log keeps the trust. */
  it.each<[TypingTerminal['harness'], number]>([['codex_tab', 2], ['claude_code', 1]])(
    "ends the trust in a %s tab's held input on a clear, idle screen while the key log reads not clear: %i release calls",
    async (tab, releases) => {
      const h = harness();
      h.terminal.harness = tab;
      h.terminal.prompt = { kind: 'not_clear', cause: 'recalled' };
      await queueItem(h, 'tray');
      h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear' });
      await h.clock.advance(SEND_QUEUE_POLL_MS);
      expect(h.sidecar.of('release')).toHaveLength(1);
      expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear' })]);
      await h.clock.advance(SEND_QUEUE_POLL_MS);
      expect(h.sidecar.of('release')).toHaveLength(releases);
    },
  );

  /* A check whose key log reads no hold gives the item no cause, so the
     window never offers Send now there, and nothing the check read keeps
     it off. */
  it('gives a held item no cause and no sendNowOff when the key log reads clear under text in the box', async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'writer_busy' }));
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, boxText: true });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear' })]);
    expect(items(h)[0].cause).toBeUndefined();
    expect(items(h)[0].sendNowOff).toBeUndefined();
  });

  /* No key counter's hold in a Codex tab is the screen's to answer for, so
     a check that trusts its held input gives the item nothing that keeps
     Send now off. */
  it("gives a Codex tab's trusted input_not_clear hold no sendNowOff while its turn reads working", async () => {
    const h = harness();
    h.terminal.harness = 'codex_tab';
    await queueItem(h, 'tray');
    h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: { session_id: SESSION, turn: 'working' } });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.of('release')).toHaveLength(1);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear' })]);
    expect(items(h)[0].sendNowOff).toBeUndefined();
  });

  it('holds a draft only the prompt log shows with no release while no key goes in, and asks again after a key or the recheck time', async () => {
    const h = harness();
    await queueItem(h, 'tray', 'unsent_text');
    /* The screen reads clear, so only the typing's prompt check finds the
       draft, after the sidecar released the send. */
    h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'unsent_text' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(1);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
    expect(h.sidecar.of('release')).toHaveLength(1);
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'unsent_text' })]);
    /* A key in the tab may have cleared the draft, so the next check asks. */
    h.terminal.keys += 1;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(2);
    /* With no key since, the check trusts the input until the recheck time. */
    await h.clock.advance(SEND_QUEUE_INPUT_RECHECK_MS - SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(2);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(3);
  });

  /* The typing held the item on a Down the user pressed in the tab, which
     recalled nothing the box shows (KEY_ECHO_MS). The trust
     in the held input ends at the first check whose screen shows the box
     clear with the turn idle KEY_ECHO_MS after the Down, so the item types
     then rather than SEND_QUEUE_INPUT_RECHECK_MS after the hold. */
  describe('an input_not_clear hold on a recalled key', () => {
    const DOWN_AT = 300;

    /* The prompt log is the real counter's, on the queue's clock. The
       typing reads it as tray-send.ts does on a screen read at once after
       its input mark, and types once it reads clear. The item joins
       `joinAfterMs` after the Down. Answers when the item typed, and the
       contexts the queue's own checks read the log with. */
    async function heldOnDown(h: Harness, joinAfterMs = 0) {
      const counter = createRedirectCounter({
        fetch: async () => new Response(JSON.stringify({ recorded: true }), { status: 200 }), origin: () => 'http://127.0.0.1:26866',
        headers: () => ({}), now: () => new Date(WALL), monotonicNow: () => h.clock.at, timeoutMs: 1_000,
      });
      const contexts: SendContext[] = [];
      h.terminal.promptInput = (context?: SendContext) => {
        if (!context) throw new Error('the queue read the prompt log with no context');
        contexts.push(context);
        return counter.promptInput(SESSION, { ...context, permissionMode: null });
      };
      let typedAt: number | null = null;
      h.typing.trayWith = ({ answer }) => {
        const screen = h.typing.screenWith(SESSION);
        const input = counter.promptInput(SESSION, {
          askedSincePrompt: answer.asked_since_prompt, editorMode: 'normal', recentPrompts: [], permissionMode: null,
          screenIdleClear: screen.clear && screen.turn?.turn === 'idle', screenGated: true, sinceMarkMs: 0,
        });
        if (input.kind === 'not_clear') {
          return { kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear', cause: input.cause };
        }
        if (input.kind !== 'clear') return { kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'input_not_clear' };
        typedAt = h.clock.at;
        return { kind: 'typed', sendId: answer.send_id, agentName: answer.agent_name, state: 'typed' };
      };
      await h.clock.advance(DOWN_AT);
      await counter.input(SESSION, '\x1b[B', { typedByCowork: false });
      await h.clock.advance(joinAfterMs);
      h.join(trayJoin({ reason: 'input_not_clear', cause: 'recalled' }));
      await h.clock.advance(SEND_QUEUE_POLL_MS);
      expect(h.sidecar.of('release')).toHaveLength(1);
      expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear' })]);
      return { typedAt: () => typedAt, contexts };
    }

    it('types at the first check KEY_ECHO_MS after the Down, with no sidecar call before it', async () => {
      const h = harness();
      const held = await heldOnDown(h);
      await h.clock.advance(DOWN_AT + KEY_ECHO_MS - h.clock.at - 1);
      expect(h.sidecar.of('release')).toHaveLength(1);
      await h.clock.advance(SEND_QUEUE_POLL_MS + 1);
      expect(h.sidecar.of('release')).toHaveLength(2);
      expect(held.typedAt()).toBeGreaterThanOrEqual(DOWN_AT + KEY_ECHO_MS);
      expect(held.typedAt()).toBeLessThanOrEqual(DOWN_AT + KEY_ECHO_MS + SEND_QUEUE_POLL_MS);
      expect(items(h)).toEqual([]);
    });

    /* Each trusted check gives the item what its reads saw that keeps Send
       now off, so the window turns Send now off there: a writer no read
       shows idle is busy for Send now. A screen that can't tell the turn
       while the agent list's last poll reads the writer idle reads nothing
       that keeps it off, and the menu that keeps the hold keeps Send now
       off by its own blocker. */
    it.each<[string, TabScreen, ClaudeAgentRead | null, SendNowOff | undefined]>([
      ['the turn reads working', { ...CLEAR_SCREEN, turn: { session_id: SESSION, turn: 'working' } }, null, 'writer_busy'],
      ["the screen can't tell the turn and the agent list has no poll", { ...CLEAR_SCREEN, turn: null }, null, 'writer_busy'],
      ["the screen can't tell the turn and the agent list's last poll reads the writer busy", { ...CLEAR_SCREEN, turn: null },
        { ...IDLE_POLL, status: 'busy' }, 'writer_busy'],
      ['the box shows text', { ...CLEAR_SCREEN, clear: false, boxText: true }, IDLE_POLL, 'box_text'],
      ["the screen can't tell the turn under a menu and the agent list's last poll reads the writer idle",
        { ...CLEAR_SCREEN, turn: null, clear: false, blocker: 'menu' }, IDLE_POLL, undefined],
    ])('trusts the hold until SEND_QUEUE_INPUT_RECHECK_MS while %s', async (_name, screen, lastPoll, off) => {
      const h = harness();
      const held = await heldOnDown(h);
      const heldAt = h.clock.at;
      h.typing.screenWith = () => screen;
      h.state.lastPoll = lastPoll;
      await h.clock.advance(SEND_QUEUE_INPUT_RECHECK_MS - SEND_QUEUE_POLL_MS);
      expect(h.sidecar.of('release')).toHaveLength(1);
      expect(held.typedAt()).toBeNull();
      expect(items(h)).toEqual([expect.objectContaining({ reason: 'input_not_clear' })]);
      expect(items(h)[0].sendNowOff).toBe(off);
      expect(h.clock.at - heldAt).toBeGreaterThan(KEY_ECHO_MS);
      /* No check told the prompt log the box shows clear with the writer
         idle on a screen that showed otherwise. */
      expect(held.contexts.filter((context) => context.screenIdleClear)).toEqual([]);
    });

    /* A key's age on a check's screen counts from before the screen read,
       so a read that takes 1 s ages no key by it: a Down 4.5 s before the
       read began still holds, though 5.5 s passed by the read's end. */
    it('counts the Down\'s age from before the check\'s screen read', async () => {
      const h = harness();
      /* Checks run 1.8 s, 2.8 s, 3.8 s and 4.8 s into the test. */
      const held = await heldOnDown(h, 500);
      let slowRead = false;
      h.typing.screenWith = () => {
        if (slowRead) h.clock.at += 1_000;
        slowRead = false;
        return CLEAR_SCREEN;
      };
      await h.clock.advance(DOWN_AT + 4_500 - h.clock.at - 1);
      expect(h.sidecar.of('release')).toHaveLength(1);
      slowRead = true;
      await h.clock.advance(1);
      expect(slowRead).toBe(false);
      expect(h.clock.at).toBe(DOWN_AT + 5_500);
      expect(h.sidecar.of('release')).toHaveLength(1);
      expect(held.typedAt()).toBeNull();
      expect(held.contexts.at(-1)).toMatchObject({ screenIdleClear: true, sinceMarkMs: 1_000 });
      /* The next check began more than KEY_ECHO_MS after the Down. */
      await h.clock.advance(SEND_QUEUE_POLL_MS);
      expect(h.sidecar.of('release')).toHaveLength(2);
      expect(held.typedAt()).not.toBeNull();
      expect(items(h)).toEqual([]);
    });

    /* Auto mode's footer shows no idle sign, so the screen can't tell the
       turn right after the trust dialog (the 2.1.348 recording's
       v348-idle-after-trust state), while the agent list's last poll reads
       the writer idle. A coordinator line held on the user's Down, then
       Enter, types at the first check KEY_ECHO_MS after the Down, not
       SEND_QUEUE_INPUT_RECHECK_MS after the hold. */
    it("types a coordinator line held on a Down, then Enter, under auto mode's footer within a check of KEY_ECHO_MS", async () => {
      const h = harness();
      const counter = createRedirectCounter({
        fetch: async () => new Response(JSON.stringify({ recorded: true }), { status: 200 }), origin: () => 'http://127.0.0.1:26866',
        headers: () => ({}), now: () => new Date(WALL), monotonicNow: () => h.clock.at, timeoutMs: 1_000,
      });
      h.terminal.promptInput = (context?: SendContext) => {
        if (!context) throw new Error('the queue read the prompt log with no context');
        return counter.promptInput(SESSION, { ...context, permissionMode: null });
      };
      h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null });
      h.state.lastPoll = IDLE_POLL;
      /* As typeInto reads the writer where the screen can't tell the turn:
         idle on the sidecar's idle answer. */
      let typedAt: number | null = null;
      h.typing.textWith = ({ writerState }) => {
        const screen = h.typing.screenWith(SESSION);
        const idle = screen.turn === null ? writerState === 'idle' : screen.turn.turn === 'idle';
        const input = counter.promptInput(SESSION, {
          askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], permissionMode: null,
          screenIdleClear: screen.clear && idle, screenGated: true, sinceMarkMs: 0,
        });
        if (input.kind === 'not_clear') return { kind: 'held', reason: 'input_not_clear', cause: input.cause };
        typedAt = h.clock.at;
        return { kind: 'typed', state: 'typed', enteredAt: ENTERED };
      };
      await h.clock.advance(DOWN_AT);
      await counter.input(SESSION, '\x1b[B', { typedByCowork: false });
      await counter.input(SESSION, '\r', { typedByCowork: false });
      const request = readSendTypeRequest({ sessionId: SESSION, box: 'coordinator_prepare', workItemId: '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c' });
      if (!request) throw new Error('unreadable ask');
      expect(await h.queue.type(request)).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
      const heldAt = h.clock.at;
      expect(items(h)).toEqual([expect.objectContaining({ box: 'coordinator_prepare', reason: 'input_not_clear', cause: 'recalled' })]);
      await h.clock.advance(DOWN_AT + KEY_ECHO_MS - h.clock.at - 1);
      expect(typedAt).toBeNull();
      await h.clock.advance(SEND_QUEUE_POLL_MS + 1);
      expect(typedAt).toBeGreaterThanOrEqual(DOWN_AT + KEY_ECHO_MS);
      expect(typedAt).toBeLessThanOrEqual(DOWN_AT + KEY_ECHO_MS + SEND_QUEUE_POLL_MS);
      expect(typedAt! - heldAt).toBeLessThan(SEND_QUEUE_INPUT_RECHECK_MS);
      expect(items(h)).toEqual([]);
    });
  });

  it('still asks the sidecar first for a head the sidecar held', async () => {
    const h = harness();
    await queueItem(h, 'tray', 'needs_you');
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, clear: false, blocker: 'menu' });
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    await h.clock.advance(SEND_QUEUE_POLL_MS * 2);
    expect(h.sidecar.of('release')).toHaveLength(2);
  });

  it('logs a screen it could not read once per item and reason', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const h = harness();
      await queueItem(h, 'tray', 'input_not_clear');
      h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, clear: false, blocker: 'mirror_dropped', unread: 'mirror_dropped' });
      await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
      const events = log.mock.calls.map(([line]) => (JSON.parse(String(line)) as { event: string }).event);
      expect(events.filter((event) => event.startsWith('factory_send_queue_screen_unread'))).toEqual(['factory_send_queue_screen_unread_mirror_dropped']);
    } finally {
      log.mockRestore();
    }
  });
});

describe('the items behind a held head', () => {
  it("take the head's reason and blocker at each check that holds it", async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'no_input_state' }));
    h.join(trayJoin({ sendId: 'ts_2', reason: 'no_input_state' }));
    const id = await queueText(h, 'no_input_state');
    h.typing.trayWith = ({ answer }) => ({ kind: 'queued', sendId: answer.send_id, agentName: 'build-7', reason: 'input_not_clear', screen: 'dialog' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h).map((item) => [item.id, item.reason, item.screen])).toEqual([
      ['ts_1', 'input_not_clear', 'dialog'], ['ts_2', 'input_not_clear', 'dialog'], [id, 'input_not_clear', 'dialog'],
    ]);
    /* So Send now on an item behind the head answers dialog_open too. */
    expect(await h.queue.act({ action: 'send_now', id: 'ts_2' })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    /* A needs_you hold alone is no dialog: Send now leaves those items
       queued with the head's reason. */
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h).map((item) => item.reason)).toEqual(['needs_you', 'needs_you', 'needs_you']);
    expect(await h.queue.act({ action: 'send_now', id: 'ts_2' })).toEqual({ kind: 'queued', reason: 'needs_you' });
  });
});

/* An Interrupted or Failed agent keeps its queue for Resume: a new send
   joins it, Edit keeps the reason, and a check whose answer says a text's
   terminal is gone leaves the item for agentEnded to decide. A tray send the
   sidecar returned to the tray leaves at once. */
describe('a tab whose agent comes back', () => {
  it('takes a new text into its queue as stopped, and a tab that ended for good refuses it', async () => {
    const h = harness();
    h.terminals.delete(SESSION);
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'after the crash' })).toEqual({ kind: 'refused', refusal: 'no_agent' });
    expect(h.sidecar.calls).toEqual([]);
    h.state.comesBack.add(SESSION);
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'stopped', writerState: null }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'after the crash' }))
      .toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason: 'stopped' });
    expect(h.sidecar.of('writeRecord')).toEqual([expect.objectContaining({ state: 'queued', text: 'after the crash', screen: TURN })]);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.of('writeRecord')).toHaveLength(1);
    expect(items(h)).toEqual([expect.objectContaining({ id: RECORD_1, reason: 'stopped' })]);
  });

  /* The sidecar's launch of a relaunch that opened no process has no tab,
     so it answers no_input_state, or needs_you after a Start again. */
  it.each(['no_input_state', 'needs_you'] as const)('holds a new message as stopped after a relaunch that opened no process, where the sidecar answers %s', async (reason) => {
    const h = harness();
    h.terminals.delete(SESSION);
    h.state.comesBack.add(SESSION);
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, blocker: null, unread: null });
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason, writerState: null }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'after the refusal' }))
      .toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason: 'stopped' });
    const tray = harness();
    tray.terminals.delete(SESSION);
    tray.state.comesBack.add(SESSION);
    tray.join(trayJoin({ reason, screen: 'dialog' }));
    expect(items(tray)).toEqual([expect.objectContaining({ id: 'ts_1', reason: 'stopped' })]);
    expect(items(tray)[0]).not.toHaveProperty('screen');
  });

  /* Codex's trust step takes no typing, so each check asks the sidecar, and
     nothing types until the step's Start runs the agent. */
  it('holds what the user sends to a Codex trust step with its dialog, and types it once the agent runs', async () => {
    const h = harness();
    h.terminals.delete(SESSION);
    h.state.comesBack.add(SESSION);
    h.state.trustSteps.add(SESSION);
    h.typing.screenWith = () => TRUST_STEP_SCREEN;
    const answerRecord = h.sidecar.recordWith;
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null }));
    expect(await h.queue.type({ sessionId: SESSION, box: 'chat_view', text: 'start with the parser' }))
      .toEqual({ kind: 'queued', id: RECORD_1, agentName: 'build-7', reason: 'needs_you', screen: 'dialog' });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('writeRecord')).toEqual([
      expect.objectContaining({ state: 'queued', screen: null }), expect.objectContaining({ state: 'queued', screen: null }),
    ]);
    expect(items(h)).toEqual([expect.objectContaining({ id: RECORD_1, reason: 'needs_you', screen: 'dialog' })]);
    /* Start stops the trust step, and no check runs until the agent's own
       terminal does. */
    h.state.trustSteps.delete(SESSION);
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.of('writeRecord')).toHaveLength(2);
    expect(h.typing.texts).toEqual([]);
    h.terminals.add(SESSION);
    h.typing.screenWith = () => CLEAR_SCREEN;
    h.sidecar.recordWith = answerRecord;
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toEqual([expect.objectContaining({ text: 'start with the parser' })]);
    expect(items(h)).toEqual([]);
  });

  it('keeps a text whose typing finds the terminal gone as stopped', async () => {
    const h = harness();
    h.typing.textWith = () => {
      h.terminals.delete(SESSION);
      h.state.comesBack.add(SESSION);
      return { kind: 'tab_gone' };
    };
    expect(await h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' })).toMatchObject({ kind: 'queued', reason: 'stopped' });
    expect(h.sidecar.of('writeRecord')).toHaveLength(1);
  });

  it('keeps a stopped item and its reason through an Edit the sidecar keeps queued, and gives the words back once the sidecar closes the record tab_gone', async () => {
    const h = harness();
    const id = await queueText(h, 'no_input_state');
    h.terminals.delete(SESSION);
    await h.queue.agentEnded(SESSION, true);
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'stopped', writerState: null }));
    expect(await h.queue.act({ action: 'edit_text', id, text: 'new words' })).toEqual({ kind: 'edited' });
    expect(items(h)).toEqual([expect.objectContaining({ id, text: 'new words', reason: 'stopped' })]);
    expect(h.queue.snapshot().returned).toEqual([]);
    /* A tab_gone close means the writer offers no Resume: the words go back
       to their box. */
    h.sidecar.recordWith = () => answered(recordAnswer({ state: 'tab_gone', delivered: null, writerState: null }));
    expect(await h.queue.act({ action: 'edit_text', id, text: 'newer words' })).toMatchObject({ kind: 'refused' });
    expect(items(h)).toEqual([]);
    expect(h.queue.snapshot().returned).toMatchObject([{ id, text: 'newer words', cause: 'agent_ended' }]);
  });

  it('keeps a text item as stopped when a check meets an exit that offers Resume, and gives the words back for one that does not', async () => {
    for (const resumable of [true, false]) {
      const h = harness();
      const id = await queueText(h, 'no_input_state');
      h.sidecar.calls.length = 0;
      /* The exit lands while the check's call runs. The sidecar keeps the
         record queued as stopped for a writer that offers Resume, and closes
         it tab_gone for one that doesn't. */
      h.sidecar.recordWith = (_id, body) => {
        h.terminals.delete(SESSION);
        if (body.state !== 'queued') return answered(recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }));
        return answered(recordAnswer(resumable
          ? { delivered: 'queued', reason: 'stopped', writerState: null } : { state: 'tab_gone', delivered: null, writerState: null }));
      };
      await h.clock.advance(SEND_QUEUE_POLL_MS);
      if (resumable) {
        expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'stopped' })]);
        expect(h.queue.snapshot().returned).toEqual([]);
        await h.queue.agentEnded(SESSION, true);
        expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'stopped' })]);
      } else {
        expect(items(h)).toEqual([]);
        expect(h.queue.snapshot().returned).toMatchObject([{ id, cause: 'agent_ended' }]);
      }
    }
  });

  /* The sidecar returned the notes to the tray for good, so a copy kept for
     Resume would show the send queued and in the tray at once, and drop
     with no word at Resume. */
  it.each<[string, (h: Harness) => void]>([
    ['the release answers held', (h) => {
      h.sidecar.releaseWith = () => {
        h.terminals.delete(SESSION);
        return answered(trayAnswer({ delivered: 'held', reason: 'tab_gone', writer_state: null, parts: [] }));
      };
    }],
    ["the typing's report comes back returned", (h) => {
      h.typing.trayWith = ({ answer }) => {
        h.terminals.delete(SESSION);
        return { kind: 'returned', sendId: answer.send_id, agentName: answer.agent_name, reason: 'tab_gone', staleNoteIds: [] };
      };
    }],
  ])('takes a tray item out when the exit lands and %s, though the tab offers Resume', async (_name, arrange) => {
    const h = harness();
    h.join(trayJoin({ reason: 'needs_you' }));
    arrange(h);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([]);
    h.state.comesBack.add(SESSION);
    await h.queue.agentEnded(SESSION, true);
    expect(items(h)).toEqual([]);
    /* Resume runs the terminal again, and nothing more is asked or typed. */
    h.terminals.add(SESSION);
    const asked = h.sidecar.calls.length;
    await h.clock.advance(SEND_QUEUE_POLL_MS * 3);
    expect(h.sidecar.calls).toHaveLength(asked);
    expect(h.sidecar.of('deliver')).toEqual([]);
  });
});

/* The words of a text send live in the sidecar's record until a box takes
   them, and each item belongs to the store it joined in. */
describe("the store an item belongs to", () => {
  const STORE_A = '["owner-a",null,"/stores/a"]';
  const STORE_B = '["owner-b",null,"/stores/b"]';

  it("drains at a switch in the item's own store, after the account record named the next one, and gives nothing back in memory", async () => {
    const h = harness();
    const storeA = new FakeSidecar();
    h.stores.set(STORE_A, storeA);
    h.state.scope = STORE_A;
    h.join(trayJoin({ reason: 'needs_you' }));
    const id = await queueText(h, 'needs_you');
    /* A's session lapsed, and the user signed in as B. */
    h.state.scope = STORE_B;
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
    await h.queue.drainForSwitch();
    expect(storeA.calls).toEqual([
      { route: 'deliver', id: 'ts_1', body: { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null } },
      { route: 'writeRecord', id, body: expect.objectContaining({ state: 'removed', reason: 'switched_accounts', text: null }) },
    ]);
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
    h.state.scope = STORE_A;
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  it("gives a switch's words back at the store's next start read in the same run, with switched_accounts", async () => {
    const h = harness();
    h.state.scope = STORE_A;
    await h.queue.startRead();
    const id = await queueText(h, 'needs_you');
    await h.queue.drainForSwitch();
    h.state.scope = STORE_B;
    await h.queue.startRead();
    h.state.scope = STORE_A;
    h.sidecar.queuedWith = () => answered({ traySends: [], records: [], returned: [
      { recordId: id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'switched_accounts' },
    ] });
    await h.queue.startRead();
    expect(h.sidecar.of('queuedSends')).toHaveLength(3);
    expect(h.queue.snapshot().returned).toMatchObject([{
      id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'switched_accounts', returnedAt: WALL,
    }]);
    expect(await h.queue.act({ action: 'take_returned', id })).toEqual({ kind: 'taken' });
    expect(h.sidecar.calls.at(-1)).toEqual({ route: 'takeRecord', id, body: null });
  });

  it("seeds the returned list from the start read's queued and closed records, and leaves this run's own", async () => {
    const h = harness();
    const own = await queueText(h, 'needs_you');
    await h.queue.act({ action: 'remove', id: own });
    const RECORD_3 = `rec_${'3'.padStart(32, '0')}`;
    const RECORD_4 = `rec_${'4'.padStart(32, '0')}`;
    h.sidecar.queuedWith = () => answered({
      traySends: [],
      records: [
        { recordId: RECORD_3, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'queued at the quit' },
        { recordId: own, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again' },
      ],
      returned: [
        { recordId: RECORD_4, sessionId: SESSION, agentName: 'build-7', box: 'dock', text: 'ended before the quit', cause: 'agent_ended' },
        { recordId: own, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'removed_by_user' },
      ],
    });
    h.sidecar.calls.length = 0;
    await h.queue.startRead();
    expect(h.sidecar.calls.map((call) => [call.route, call.id])).toEqual([['queuedSends', null], ['writeRecord', RECORD_3]]);
    expect(h.queue.snapshot().returned.map((back) => [back.id, back.cause])).toEqual([
      [own, 'removed_by_user'], [RECORD_4, 'agent_ended'], [RECORD_3, 'restarted'],
    ]);
  });

  /* A switch that drained the queues and then didn't happen leaves the same
     store, whose sidecar never starts again: the failure step's start read
     gives the words back in this run. */
  it("gives a switch's words back in the same run when the switch fails and the store stays", async () => {
    const h = harness();
    await h.queue.startRead();
    const id = await queueText(h, 'needs_you');
    await h.queue.drainForSwitch();
    expect(h.queue.snapshot().returned).toEqual([]);
    h.sidecar.queuedWith = () => answered({ traySends: [], records: [], returned: [
      { recordId: id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'switched_accounts' },
    ] });
    await h.queue.startRead();
    expect(h.sidecar.of('queuedSends')).toHaveLength(2);
    expect(h.queue.snapshot().returned).toMatchObject([{ id, text: 'run the tests again', cause: 'switched_accounts' }]);
  });

  it("reads after a text the switch drain found typing settles, so its words come back too", async () => {
    const h = harness();
    await h.queue.startRead();
    const id = await queueText(h, 'no_input_state');
    let finish!: (result: TextTypingResult) => void;
    h.typing.textWith = () => new Promise((resolve) => { finish = resolve; });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    await h.queue.drainForSwitch();
    h.sidecar.queuedWith = () => answered({ traySends: [], records: [], returned: [
      { recordId: id, sessionId: SESSION, agentName: 'build-7', box: 'chat_view', text: 'run the tests again', cause: 'switched_accounts' },
    ] });
    const reading = h.queue.startRead();
    await settle();
    expect(h.sidecar.of('queuedSends')).toHaveLength(1);
    finish({ kind: 'held', reason: 'input_not_clear' });
    await reading;
    expect(h.sidecar.of('writeRecord').at(-1)).toMatchObject({ state: 'removed', reason: 'switched_accounts' });
    expect(h.sidecar.of('queuedSends')).toHaveLength(2);
    expect(h.queue.snapshot().returned).toMatchObject([{ id, cause: 'switched_accounts' }]);
  });

  it("marks words taken in their own store, again with a doubling wait until the sidecar answers", async () => {
    const h = harness();
    const id = await queueText(h);
    await h.queue.act({ action: 'remove', id });
    let takes = 0;
    h.sidecar.takeWith = () => {
      takes += 1;
      return takes < 3 ? UNAVAILABLE : refused(404, 'not_found');
    };
    expect(await h.queue.act({ action: 'take_returned', id })).toEqual({ kind: 'taken' });
    await h.clock.advance(500);
    await h.clock.advance(1_000);
    await h.clock.advance(60_000);
    expect(takes).toBe(3);
    expect(h.sidecar.of('takeRecord')).toHaveLength(3);
  });
});

describe('a quit while a check types', () => {
  it('leaves a text record queued for the restart return, and gives nothing back', async () => {
    const h = harness();
    const id = await queueText(h, 'no_input_state');
    let finish!: (result: TextTypingResult) => void;
    h.typing.textWith = () => new Promise((resolve) => { finish = resolve; });
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.typing.texts).toHaveLength(1);
    h.queue.stop();
    finish({ kind: 'tab_gone' });
    await settle();
    expect(h.sidecar.of('writeRecord').every((body) => (body as SendRecordWrite).state === 'queued')).toBe(true);
    expect(h.queue.snapshot().returned).toEqual([]);
    expect(items(h)).toEqual([expect.objectContaining({ id })]);
  });

  it("leaves a window's text record queued when the quit cuts its typing short", async () => {
    const h = harness();
    let finish!: (result: TextTypingResult) => void;
    h.typing.textWith = () => new Promise((resolve) => { finish = resolve; });
    const typed = h.queue.type({ sessionId: SESSION, box: 'dock', text: 'hello' });
    await settle();
    h.queue.stop();
    finish({ kind: 'stopped', leftover: false });
    expect(await typed).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(h.sidecar.of('writeRecord')).toEqual([expect.objectContaining({ state: 'queued' })]);
  });
});

/* A drain marks the item a release types and cancels its Enter, and the
   release settles the item once, by its outcome. */
describe('a drain that meets a typing or a join in flight', () => {
  it.each<[string, TextTypingResult, string[]]>([
    ['typed', { kind: 'typed', state: 'typed', enteredAt: ENTERED }, ['written']],
    ['held before its Enter', { kind: 'held', reason: 'input_not_clear' }, ['removed']],
  ])('settles a text the switch drain found typing once: %s', async (_name, result, closes) => {
    const h = harness();
    const id = await queueText(h, 'no_input_state');
    let finish!: (result: TextTypingResult) => void;
    let cancelled = () => false;
    h.typing.textWith = (typing) => {
      cancelled = typing.cancelled;
      return new Promise((resolve) => { finish = resolve; });
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    h.sidecar.calls.length = 0;
    await h.queue.drainForSwitch();
    expect(cancelled()).toBe(true);
    expect(h.sidecar.calls).toEqual([]);
    finish(result);
    await settle();
    expect(h.sidecar.of('writeRecord').map((body) => (body as SendRecordWrite).state)).toEqual(closes);
    if (closes[0] === 'removed') expect(h.sidecar.of('writeRecord')[0]).toMatchObject({ reason: 'switched_accounts' });
    expect(h.queue.snapshot()).toMatchObject({ queues: [], returned: [] });
    expect(id).toBe(RECORD_1);
  });

  it('settles a tray send the switch drain found typing once, by its outcome', async () => {
    const h = harness();
    h.join(trayJoin());
    let finish!: (outcome: TraySendOutcome) => void;
    let cancelled = () => false;
    h.typing.trayWith = (release) => {
      cancelled = release.cancelled;
      return new Promise((resolve) => { finish = resolve; });
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    h.sidecar.calls.length = 0;
    await h.queue.drainForSwitch();
    expect(cancelled()).toBe(true);
    expect(h.sidecar.calls).toEqual([]);
    finish({ kind: 'queued', sendId: 'ts_1', agentName: 'build-7', reason: 'no_input_state' });
    await settle();
    expect(h.sidecar.calls).toEqual([{ route: 'deliver', id: 'ts_1', body: {
      result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null,
    } }]);
  });

  it('cancels the Enter of a typing in flight at End agent, and drains after it', async () => {
    const h = harness();
    h.join(trayJoin());
    let finish!: (outcome: TraySendOutcome) => void;
    let cancelled = () => false;
    h.typing.trayWith = (release) => {
      cancelled = release.cancelled;
      return new Promise((resolve) => { finish = resolve; });
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    const draining = h.queue.agentEnded(SESSION, false);
    expect(cancelled()).toBe(true);
    finish({ kind: 'queued', sendId: 'ts_1', agentName: 'build-7', reason: 'no_input_state' });
    await draining;
    expect(h.sidecar.of('deliver')).toEqual([{ result: 'tab_gone', reason: null, at: null, entered_at: null, recipient_session_id: SESSION, evidence: null }]);
    expect(items(h)).toEqual([]);
  });

  it('drains a text that joins while End agent waits on the type IPC, with no early return for an empty queue', async () => {
    const h = harness();
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => { answer = resolve; });
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
      ? recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null })
      : recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }));
    const writeRecord = h.sidecar.writeRecord.bind(h.sidecar);
    h.sidecar.writeRecord = async (id, body) => {
      if (body.state === 'queued') await gate;
      return writeRecord(id, body);
    };
    const typed = h.queue.type({ sessionId: SESSION, box: 'dock', text: 'just as it ends' });
    await settle();
    const ended = h.queue.agentEnded(SESSION, false);
    answer();
    /* The end came while the sidecar answered: the box keeps the words, and
       the record closes with them taken. */
    expect(await typed).toEqual({ kind: 'refused', refusal: 'no_agent' });
    await ended;
    expect(items(h)).toEqual([]);
    expect(h.sidecar.calls.map((call) => call.route)).toEqual(['writeRecord', 'writeRecord', 'takeRecord']);
    expect(h.sidecar.of('writeRecord')[1]).toMatchObject({ state: 'tab_gone' });
    expect(h.queue.snapshot().returned).toEqual([]);
  });

  it.each<[string, (h: Harness) => Promise<void>, TrayDelivery]>([
    ['a switch drain', (h) => h.queue.drainForSwitch(), { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, recipient_session_id: SESSION, evidence: null }],
    ['End agent', (h) => h.queue.agentEnded(SESSION, false), { result: 'tab_gone', reason: null, at: null, entered_at: null, recipient_session_id: SESSION, evidence: null }],
  ])('returns a tray send that started before %s and joins after it, and never queues it', async (_name, end, delivery) => {
    const h = harness();
    const fence = h.queue.fence();
    await end(h);
    h.queue.join(trayJoin(), fence);
    await settle();
    expect(items(h)).toEqual([]);
    expect(h.sidecar.of('deliver')).toEqual([delivery]);
    /* A send that starts after the end joins as before. */
    h.join(trayJoin({ sendId: 'ts_2' }));
    expect(items(h)).toEqual([expect.objectContaining({ id: 'ts_2' })]);
  });

  it("closes a window's text that a switch drain met before it joined, and leaves its words to the store's next start read", async () => {
    const h = harness();
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => { answer = resolve; });
    const writeRecord = h.sidecar.writeRecord.bind(h.sidecar);
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
      ? recordAnswer({ delivered: 'queued', reason: 'needs_you', writerState: null })
      : recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }));
    h.sidecar.writeRecord = async (id, body) => {
      if (body.state === 'queued') await gate;
      return writeRecord(id, body);
    };
    const typed = h.queue.type({ sessionId: SESSION, box: 'dock', text: 'just as it switches' });
    await settle();
    await h.queue.drainForSwitch();
    answer();
    expect(await typed).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(items(h)).toEqual([]);
    expect(h.sidecar.of('writeRecord')[1]).toMatchObject({ state: 'removed', reason: 'switched_accounts' });
    expect(h.sidecar.of('takeRecord')).toEqual([]);
  });
});

describe('an Edit box', () => {
  it('holds the release checks of its tab while it is open, and the check comes at once when it closes', async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'needs_you' }));
    const id = await queueText(h, 'needs_you');
    h.sidecar.calls.length = 0;
    expect(await h.queue.act({ action: 'edit_begin', id })).toEqual({ kind: 'edit_held' });
    await h.clock.advance(SEND_QUEUE_POLL_MS * 5);
    expect(h.sidecar.of('release')).toEqual([]);
    expect(h.typing.trays.length + h.typing.texts.length).toBe(0);
    h.sidecar.recordWith = () => answered(recordAnswer({ delivered: 'queued', reason: 'no_input_state', writerState: null }));
    expect(await h.queue.act({ action: 'edit_text', id, text: 'edited' })).toEqual({ kind: 'edited' });
    await settle();
    expect(h.sidecar.of('release')).toEqual([]);
    expect(await h.queue.act({ action: 'edit_end', id })).toEqual({ kind: 'edit_held' });
    await settle();
    expect(h.sidecar.of('release')).toHaveLength(1);
  });

  it(`lets the hold lapse ${SEND_QUEUE_EDIT_HOLD_MS} ms after it opened`, async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'needs_you' }));
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    await h.queue.act({ action: 'edit_begin', id: 'ts_1' });
    await h.clock.advance(SEND_QUEUE_EDIT_HOLD_MS - SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toEqual([]);
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(h.sidecar.of('release')).toHaveLength(1);
  });

  it('answers not_queued for an item that left the queue', async () => {
    const h = harness();
    expect(await h.queue.act({ action: 'edit_begin', id: 'ts_404' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(await h.queue.act({ action: 'edit_end', id: 'ts_404' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
  });
});

describe("a release's attempt", () => {
  it('names the same attempt again after no answer came, and a new one after an answer', async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'needs_you' }));
    h.sidecar.releaseWith = () => UNAVAILABLE;
    await h.clock.advance(SEND_QUEUE_POLL_MS * 2);
    h.sidecar.releaseWith = () => answered(trayAnswer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
    await h.clock.advance(SEND_QUEUE_POLL_MS * 2);
    const attempts = h.sidecar.of('release').map((body) => (body as TrayRelease).attempt_id);
    expect(attempts).toEqual([`ra_${'1'.padStart(32, '0')}`, `ra_${'1'.padStart(32, '0')}`, `ra_${'1'.padStart(32, '0')}`, `ra_${'2'.padStart(32, '0')}`]);
  });
});

describe('Remove of a tray send the queue does not hold', () => {
  it('posts removed with removed_by_user, so a send whose join never landed leaves the sidecar queue', async () => {
    const h = harness();
    expect(await h.queue.act({ action: 'remove', id: 'ts_lost' })).toEqual({ kind: 'removed', text: null });
    expect(h.sidecar.calls).toEqual([{ route: 'deliver', id: 'ts_lost', body: {
      result: 'removed', reason: 'removed_by_user', at: null, entered_at: null, evidence: null,
    } }]);
    h.sidecar.deliverWith = () => refused(409, 'delivery_conflict');
    expect(await h.queue.act({ action: 'remove', id: 'ts_lost' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    h.sidecar.deliverWith = () => UNAVAILABLE;
    expect(await h.queue.act({ action: 'remove', id: 'ts_lost' })).toEqual({ kind: 'failed', failure: 'unavailable' });
  });
});

describe('an Edit the sidecar refuses as closed', () => {
  it("gives a text send's words back with not_delivered", async () => {
    const h = harness();
    const id = await queueText(h);
    h.sidecar.recordWith = () => refused(409, 'send_record_closed');
    expect(await h.queue.act({ action: 'edit_text', id, text: 'new' })).toEqual({ kind: 'refused', refusal: 'not_queued' });
    expect(h.queue.snapshot().returned).toEqual([expect.objectContaining({ id, text: 'run the tests again', cause: 'not_delivered' })]);
  });
});

/* A Codex tab's screen shows its approvals and questions, so Send now goes
   by the screen there as it does in a Claude Code tab. */
describe('Send now in a Codex tab', () => {
  async function codexItem() {
    const h = harness();
    h.terminal.harness = 'codex_tab';
    const id = await queueText(h, 'no_input_state');
    h.sidecar.calls.length = 0;
    const releases = () => h.sidecar.of('writeRecord').filter((body) => (body as SendRecordWrite).send_now && (body as SendRecordWrite).state === 'queued');
    return { h, id, releases };
  }

  it('types a no_input_state item once, over a composer that reads clear', async () => {
    const { h, id, releases } = await codexItem();
    h.sidecar.recordWith = (_id, body) => answered(body.state === 'queued'
      ? recordAnswer({ harness: 'codex_tab' }) : recordAnswer({ state: body.state, delivered: null, harness: 'codex_tab' }));
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'typed', state: 'typed' });
    expect(releases()).toHaveLength(1);
    expect(h.typing.texts).toEqual([expect.objectContaining({ recordId: id, harness: 'codex_tab', sendNow: true })]);
    expect(items(h)).toEqual([]);
  });

  it('answers dialog_open and asks the sidecar nothing while the screen shows an approval', async () => {
    const { h, id, releases } = await codexItem();
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: null, dialog: true, clear: false, blocker: 'dialog' });
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'refused', refusal: 'dialog_open' });
    expect(releases()).toEqual([]);
    expect(h.typing.texts).toEqual([]);
  });

  it("leaves the item queued for the user's draft, with no dialog refusal", async () => {
    const { h, id } = await codexItem();
    h.typing.screenWith = () => ({ ...CLEAR_SCREEN, turn: { ...TURN, box: 'text' }, clear: false, boxText: true });
    h.typing.textWith = () => ({ kind: 'held', reason: 'unsent_text' });
    expect(await h.queue.act({ action: 'send_now', id })).toEqual({ kind: 'queued', reason: 'unsent_text' });
    expect(items(h)).toEqual([expect.objectContaining({ reason: 'unsent_text' })]);
  });
});

/* While a release types an item, the window shows it sending with no
   action, in every view. */
describe('an item a release types', () => {
  it.each(['tray', 'text'] as const)('shows a %s item as typing until its typing settles, and as held again after', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind, 'needs_you');
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    h.typing.trayWith = async ({ answer, writing }) => {
      writing?.();
      await gate;
      return { kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'needs_you' };
    };
    h.typing.textWith = async ({ writing }) => {
      writing?.();
      await gate;
      return { kind: 'held', reason: 'needs_you' };
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)).toEqual([expect.objectContaining({ id, typing: true })]);
    expect(h.pushes.at(-1)?.queues[0].items[0]).toMatchObject({ id, typing: true });
    finish();
    await settle();
    expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'needs_you' })]);
    expect(items(h)[0]).not.toHaveProperty('typing');
    expect(h.pushes.at(-1)?.queues[0].items[0]).not.toHaveProperty('typing');
  });

  it('marks only the item that types, not the items behind it', async () => {
    const h = harness();
    h.join(trayJoin({ reason: 'needs_you' }));
    h.join(trayJoin({ sendId: 'ts_2', reason: 'needs_you' }));
    h.typing.trayWith = ({ writing }) => {
      writing?.();
      return new Promise(() => {});
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h).map((item) => [item.id, item.typing ?? false])).toEqual([['ts_1', true], ['ts_2', false]]);
  });

  /* The typing's own checks run before its first write, and an item they
     hold never reads as typing, so its actions stay. */
  it.each(['tray', 'text'] as const)('never shows a %s item as typing while the typing only runs its checks', async (kind) => {
    const h = harness();
    const id = await queueItem(h, kind, 'needs_you');
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    h.typing.trayWith = async ({ answer }) => {
      await gate;
      return { kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: 'unsent_text' };
    };
    h.typing.textWith = async () => {
      await gate;
      return { kind: 'held', reason: 'unsent_text' };
    };
    await h.clock.advance(SEND_QUEUE_POLL_MS);
    expect(items(h)[0]).not.toHaveProperty('typing');
    expect(h.pushes.every((pushed) => pushed.queues.every((view) => view.items.every((item) => !('typing' in item))))).toBe(true);
    finish();
    await settle();
    expect(items(h)).toEqual([expect.objectContaining({ id, reason: 'unsent_text' })]);
  });
});

/* Checked by `npm run typecheck:test`; the assertion does nothing at run
   time. */
describe("a send record write's answer", () => {
  it("names the writer's harness as the contract's harnesses do", () => {
    expectTypeOf<RecordAnswer['harness']>().toEqualTypeOf<TrayWriterHarness>();
  });
});

describe('changedSendRecord', () => {
  const RECORD = 'rec_' + 'a'.repeat(32);
  it('reads the record id and state of a send_record.changed event', () => {
    expect(changedSendRecord({ kind: 'send_record.changed', data: { record_id: RECORD, box: 'chat', state: 'answered', reason: null } }))
      .toEqual({ recordId: RECORD, state: 'answered' });
  });
  it('ignores another kind, a malformed id and an unknown state', () => {
    expect(changedSendRecord({ kind: 'tray_send.changed', data: { record_id: RECORD, state: 'answered' } })).toBeNull();
    expect(changedSendRecord({ kind: 'send_record.changed', data: { record_id: 'rec_x', state: 'answered' } })).toBeNull();
    expect(changedSendRecord({ kind: 'send_record.changed', data: { record_id: RECORD, state: 'gone' } })).toBeNull();
  });
});
