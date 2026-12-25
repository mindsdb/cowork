/*
 * A hosted tab's send queue on the real parts: the real prompt log
 * (src/main/factory/redirects.ts), the real tray typing (tray-send.ts) and
 * the real send queue (send-queue.ts), with fakes only at the sidecar and
 * the tab: its terminal and Claude Code's agent list's row for its writer.
 * The queue, the typing and the prompt log run on one clock, which moves
 * only as the test moves it on.
 *
 * The fake sidecar answers by the table both repositories hold
 * (writerAnswers.ts), so a rule that changes in cowork-server changes what
 * the queue meets here.
 *
 * A test file that builds the rig mocks '../server-process' first, as the
 * prompt log's default origin reads it.
 */
import type { ClaudeAgentRead } from '../../src/main/factory/agent-stop';
import type { ScreenRead, ScreenSnapshot } from '../../src/main/factory/claude-screen';
import type { ClaudeHookSeen } from '../../src/main/factory/cowork-hook';
import type { SidecarTarget } from '../../src/main/factory/launch-client';
import type { InputHold, TypingTerminal } from '../../src/main/factory/launcher';
import { createRedirectCounter, type RedirectCounter, type SendContext } from '../../src/main/factory/redirects';
import {
  createSendQueue, SEND_QUEUE_POLL_MS, type RecordAnswer, type SendQueue, type SendQueueClock, type SendQueueSidecar, type SidecarAnswer,
} from '../../src/main/factory/send-queue';
import type { TypingClock, TypingHarness } from '../../src/main/factory/terminal-typing';
import { createTrayTyping, createTypingTurns, type TrayTyping } from '../../src/main/factory/tray-send';
import {
  FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SEND_PATH, type HostedTraySendAnswer, type SendRecordWrite, type TrayDelivery, type TrayPrompt,
  type TrayRelease, type TrayScreenRead, type TraySendRequest,
} from '../../src/shared/factory-contract';
import type { QueuedItem } from '../../src/shared/factory-send-queue';
import { inputScreen } from './claudeScreens';
import { IDLE_WRITER, writerOutcome, type WriterOutcome, type WriterRow } from './writerAnswers';

export const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const TARGET: SidecarTarget = { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer b-1' }, generation: 'gen-1' };
const ENTERED = '2026-12-16T15:00:01.000Z';
/* The rig's clock at its start. */
export const START = Date.parse('2026-12-16T15:00:00.000Z');
const RECORD_ID = `rec_${'1'.padStart(32, '0')}`;
const DELIVERY_PATH = /^\/api\/v1\/factory\/library\/tray\/sends\/[^/]+\/delivery$/;

export function hook(event: string, more: Partial<ClaudeHookSeen> = {}): ClaudeHookSeen {
  return {
    event, notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null,
    startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false, ...more,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function answered<T>(value: T): SidecarAnswer<T> {
  return { kind: 'answered', value, target: TARGET };
}

/* The one part of the rig's tray send, as its words land in the tab. */
export const TRAY_TEXT = 'Notes on the intro (ts_1): shorten it';

/* The writer's tab: its prompt log and tool marks are the real counter's,
   and its screen shows `shown` until Cowork's first write, then what
   `drawn` draws from Cowork's writes, or Cowork's words in an empty box.
   `writtenAt` gives each write's time on the rig's clock, and `listed` is
   Claude Code's agent list's row for the tab's writer, or null while no
   poll lists it. With `logsWrites`, each write goes to the counter as
   Cowork's own right before it reaches the tab, as launcher.ts's typing
   terminal hands it over; without it, the counter never sees Cowork's
   words, Ctrl+U or Enter. */
class WriterTab implements TypingTerminal {
  readonly written: string[] = [];
  readonly writtenAt: number[] = [];
  shown: ScreenSnapshot;
  drawn: ((written: readonly string[]) => ScreenSnapshot) | null = null;
  listed: ClaudeAgentRead | null = null;
  constructor(
    readonly harness: TypingHarness, private readonly counter: RedirectCounter, first: ScreenSnapshot, private readonly now: () => number,
    private readonly logsWrites: boolean,
  ) {
    this.shown = first;
  }
  async write(data: string) {
    if (this.logsWrites) void this.counter.input(SESSION, data, { typedByCowork: true });
    this.written.push(data);
    this.writtenAt.push(this.now());
    return { writtenAt: ENTERED } as const;
  }
  async screen(): Promise<ScreenRead> {
    if (this.written.length === 0) return { kind: 'read', screen: this.shown };
    return { kind: 'read', screen: this.drawn ? this.drawn(this.written) : inputScreen(this.written.filter((data) => data !== '\r').join('')) };
  }
  promptInput(context: SendContext) { return this.counter.promptInput(SESSION, { ...context, permissionMode: null }); }
  keyAgeMs() { return this.counter.keyAgeMs(SESSION); }
  watchTakeBack() { return () => {}; }
  watchRestore() { return () => {}; }
  submitHeld() { return this.counter.submitHeld(SESSION); }
  async editorMode() { return 'normal' as const; }
  running() { return true; }
  planGoCommand() { return null; }
  planGoTyped() {}
  readFolders(): readonly string[] { return []; }
  inputMark() { return this.counter.inputMark(); }
  typedSince(mark: number) { return this.counter.keysSince(SESSION, mark); }
  stoppedSince(mark: number) { return this.counter.stopKeysSince(SESSION, mark); }
  userKeysSince(mark: number) { return this.counter.userKeysSince(SESSION, mark); }
  coworkWordsPressedOut() { this.counter.coworkWordsPressedOut(SESSION); }
  toolPending() { return this.counter.toolPending(SESSION); }
  pendingTools() { return this.counter.pendingTools(SESSION); }
  hooksSeen() { return this.counter.hooksSeen(SESSION); }
  async inputHold(): Promise<InputHold | null> { return null; }
}

/* Lets the queue's promise chains run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

/* The send queue's clock, whose timers run only as the test moves it on. */
class ManualClock implements SendQueueClock {
  at = START;
  private timers: Array<{ readonly at: number; readonly run: () => void }> = [];
  readonly now = () => this.at;
  readonly wall = () => new Date(this.at);
  readonly after = (ms: number, run: () => void) => {
    const timer = { at: this.at + ms, run };
    this.timers.push(timer);
    return () => { this.timers = this.timers.filter((pending) => pending !== timer); };
  };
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

/* The sidecar answers every send, release and queued record write as the
   shared table answers the writer's Agents row, `agent`, and the posted
   screen (writerAnswers.ts), after a question the writer asked, with the
   recent prompts the test sets. The writer is idle, with its hooks at the
   sidecar, unless the test sets another row. `posted` is each screen a send,
   a release or a queued record write posted. */
class TableSidecar implements SendQueueSidecar {
  agent: WriterRow = IDLE_WRITER;
  recentPrompts: readonly TrayPrompt[] = [];
  readonly posted: Array<TrayScreenRead | null> = [];
  /* The turn state the latest answer gave, which a typed send keeps. */
  writerState: WriterOutcome['writer_state'] = null;
  constructor(private readonly harness: TypingHarness) {}
  private answer(screen: TrayScreenRead | null, sendNow: boolean): WriterOutcome {
    this.posted.push(screen);
    const outcome = writerOutcome(this.harness, this.agent, screen, sendNow);
    this.writerState = outcome.writer_state;
    return outcome;
  }
  tray(screen: TrayScreenRead | null, sendNow = false): HostedTraySendAnswer {
    return {
      send_id: 'ts_1', session_id: SESSION, agent_name: 'build-7', harness: this.harness, ...this.answer(screen, sendNow),
      parts: [{ kind: 'typed', text: TRAY_TEXT }], inline: true, asked_since_prompt: true, recent_prompts: this.recentPrompts,
    };
  }
  async release(_id: string, body: TrayRelease) { return answered(this.tray(body.screen, body.send_now)); }
  async deliver() { return answered('returned' as const); }
  async editNotes() { return answered('queued' as const); }
  async writeRecord(_id: string, body: SendRecordWrite) {
    const { delivered, reason, writer_state: writerState } = body.state === 'queued'
      ? this.answer(body.screen, body.send_now) : { delivered: null, reason: null, writer_state: null };
    const answer: RecordAnswer = {
      state: body.state, reason, agentName: 'build-7', text: null, delivered, harness: this.harness, writerState,
      askedSincePrompt: true, recentPrompts: this.recentPrompts,
    };
    return answered(answer);
  }
  async takeRecord() { return answered('removed' as const); }
  async resolveRecord() { return answered('resolved' as const); }
  async recordWords() { return answered(null); }
  async queuedSends() { return answered({ traySends: [], records: [], returned: [] }); }
}

export interface Rig {
  readonly tab: WriterTab;
  readonly counter: RedirectCounter;
  readonly sidecar: TableSidecar;
  readonly typing: TrayTyping;
  readonly queue: SendQueue;
  readonly clock: ManualClock;
  /* A key the user pressed in the tab now. */
  key(data: string): Promise<void>;
  /* A hook the writer's Claude Code ran now. */
  hook(event: string, more?: Partial<ClaudeHookSeen>): void;
  /* The tab's first queued item, or undefined once none waits. */
  item(): QueuedItem | undefined;
  held(): string;
}

/* The tab's harness, Claude Code unless set, and how the rig's prompt log
   runs. With `monotonic`, it times each key on the rig's clock
   (RedirectCounterDeps.monotonicNow), as desktop main's does on
   performance.now(); without it, it times no key. With
   `coworkWrites`, it logs each of Cowork's writes as desktop main's does
   (the typing terminal's write in launcher.ts): Cowork's words and its
   Ctrl+U go on the line, its Enter right after its words is a clean point
   the log starts afresh from, and each write resets the age keyAgeMs
   answers. The log drops the words and presses once the typing says its
   presses emptied the box (redirects.ts's coworkWordsPressedOut). Without
   it, it logs none of them, so that word drops nothing. */
export interface RigOptions {
  readonly harness?: TypingHarness;
  readonly monotonic?: boolean;
  readonly coworkWrites?: boolean;
}

/* The rig with the tab showing `first`. */
export function createRig(first: ScreenSnapshot, options: RigOptions = {}): Rig {
  const clock = new ManualClock();
  const counter = createRedirectCounter({
    fetch: async () => json(200, { recorded: true }), origin: () => 'http://127.0.0.1:26866', headers: () => ({ Authorization: 'Bearer s' }),
    now: () => new Date(clock.at), ...(options.monotonic && { monotonicNow: () => clock.at }), timeoutMs: 1_000,
  });
  const harness = options.harness ?? 'claude_code';
  const tab = new WriterTab(harness, counter, first, () => clock.at, options.coworkWrites === true);
  const sidecar = new TableSidecar(harness);
  const readAgent = async () => tab.listed;
  let queue: SendQueue | null = null;
  const typingClock: TypingClock = { now: () => clock.at, sleep: async (ms) => { clock.at += ms; } };
  const fetchFake = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    if (path === FACTORY_TRAY_NOTES_PATH) {
      return json(200, { notes: [], writer: { session_id: SESSION, agent_name: 'build-7', harness }, returned: null });
    }
    if (path === FACTORY_TRAY_SEND_PATH) return json(200, sidecar.tray((body as TraySendRequest).screen));
    if (DELIVERY_PATH.test(path)) {
      const delivery = body as TrayDelivery;
      if (delivery.result !== 'written') return json(200, { state: 'queued', reason: delivery.reason, closed: false });
      return json(200, { state: (delivery.writer_state ?? sidecar.writerState) === 'working' ? 'next_step' : 'typed', reason: null, closed: false });
    }
    return json(404, {});
  };
  const typing = createTrayTyping({
    fetch: fetchFake as typeof fetch,
    sidecar: () => TARGET,
    terminal: () => tab,
    trustStep: () => false,
    readAgent,
    typingTurns: createTypingTurns(),
    clock: typingClock,
    wallClock: () => new Date(ENTERED),
    queue: {
      waiting: (sessionId) => queue!.waiting(sessionId),
      fence: () => queue!.fence(),
      join: (send, since) => queue!.join(send, since),
    },
  });
  queue = createSendQueue({
    sidecar, storeSidecar: () => sidecar, typing, terminal: () => tab, typesFixedLine: () => {}, comesBack: () => false, trustStep: () => false, readAgent, clock,
    scope: () => 'account:org', newRecordId: () => RECORD_ID, newAttemptId: () => `ra_${'1'.padStart(32, '0')}`, push: () => {},
  });
  const made = queue;
  const item = () => made.snapshot().queues.flatMap((items) => items.items)[0];
  return {
    tab, counter, sidecar, typing, queue: made, clock, item,
    key: async (data) => { await counter.input(SESSION, data, { typedByCowork: false }); },
    hook: (event, more = {}) => { counter.claudeHook(SESSION, hook(event, more)); },
    held: () => {
      const queued = item();
      return queued ? `held:${queued.reason}` : 'left';
    },
  };
}

/* Moves the queue's clock on until a message types, with an Enter of
   Cowork's after those it wrote before, and answers how long that took, or
   null once `within` passed with nothing typed. */
export async function typedWithin(r: Rig, within: number): Promise<number | null> {
  const enters = () => r.tab.written.filter((data) => data === '\r').length;
  const before = enters();
  const from = r.clock.at;
  while (r.clock.at - from < within) {
    await r.clock.advance(SEND_QUEUE_POLL_MS / 4);
    if (enters() > before) return r.clock.at - from;
  }
  return null;
}
