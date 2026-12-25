import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Terminal } from '@xterm/headless';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { fixtureScreen, inputScreen, takeBackKeyScreens, transcriptScreen } from '../../../tests/helpers/claudeScreens';
import { codexComposerShowing, codexFixtureScreen, codexPastedText } from '../../../tests/helpers/codexScreens';

import {
  FACTORY_TRAY_NOTES_PATH,
  FACTORY_TRAY_SEND_PATH,
  FACTORY_TRAY_SENDS_PATH,
  TRAY_HOLD_REASONS,
  TRAY_RELEASE_ATTEMPT_ID_PATTERN,
  TRAY_LINE_MAX,
  TRAY_NOTE_MAX_CHARS,
  TRAY_RECENT_PROMPTS,
  TRAY_REOPENABLE_KEPT,
  TRAY_REOPENABLE_REASONS,
  TRAY_REOPEN_OFFS,
  TRAY_SUBMIT_CHECK_SECONDS,
  type TrayDelivery,
  type TrayHoldReason,
  type SendRecordState,
  type SendRecordWrite,
  type TrayReason,
  type TrayScreenRead,
  type HostedTraySendAnswer as TraySendAnswer,
  type TraySendState,
} from '../../shared/factory-contract';
import type { InputHoldCause, ScreenBlocker, SendNowOff, TraySendIpcRequest, TraySendOutcome } from '../../shared/factory-tray';
import { KEEP_PLANNING_LINE, KEY_ECHO_MS, PLAN_APPROVED_LINE } from '../../shared/factory-send-queue';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { ClaudeAgentRead } from './agent-stop';
import {
  findInputBox, readInputArea, readTakeBackScreen, rowText, SCREEN_TERMINAL_OPTIONS, screenMessage, snapshotOf, type ScreenRead, type ScreenSnapshot,
  type ScreenUnread, type ScreenVerdict,
} from './claude-screen';
import type { SidecarTarget } from './launch-client';
import type { InputHold, TypingTerminal } from './launcher';
import { RESTORE_WATCHES_MAX, type RestoreArm, type RestoreReportKind } from './restore-watch';
import { createRedirectCounter, type EditorMode, type PromptInput, type SendContext, type TakeBackKey } from './redirects';
import { createSendQueue, type RecordAnswer, type SendQueueSidecar, type SidecarAnswer, type TrayJoin } from './send-queue';
import { PASTE_END, PASTE_START, writtenParts, type TerminalWriteReceipt, type TypingClock, type TypingHarness } from './terminal-typing';
import {
  agentListHold, createTrayTyping, createTypingTurns, deliveryFor, newReleaseAttemptId, parseTraySendAnswer, readTrayReopen, screenReadOf,
  readTrayReopenSendRequest, readTrayRetryRequest, readTraySendRequest, takeBackEvidence, WRITTEN_REPEAT_MS,
  type TextTyping, type TextTypingResult, type TrayHold,
} from './tray-send';

/* The input box's text for Cowork's writes since its last Enter, as Claude
   Code draws them: typed words as they are, a pasted path to an image file
   as the image it attached, and each other paste as its placeholder with its
   line breaks. */
function boxText(written: readonly string[]): string {
  let pastes = 0;
  let images = 0;
  return written.slice(written.lastIndexOf('\r') + 1).map((data) => {
    if (!data.startsWith(PASTE_START)) return data;
    const inside = data.slice(PASTE_START.length, -PASTE_END.length);
    if (/^'[^'\n]*\.png'$/u.test(inside)) return `[Image #${++images}]`;
    const breaks = inside.split('\n').length - 1;
    pastes += 1;
    return `[Pasted text #${pastes}${breaks > 0 ? ` +${breaks} lines` : ''}]`;
  }).join('');
}

/* `screen` with its input box drawn again to hold `text` from the glyph row
   on, as Claude Code draws a box that holds it. */
function boxed(screen: ScreenSnapshot, text: string): ScreenSnapshot {
  const box = findInputBox(screen.rows.map((row) => rowText(row.map((run) => run.text).join(''))), screen.cols);
  if (!box || box.glyph === null) throw new Error('the screen shows no input box with its glyph');
  const rows = text.split('\n').map((line, index) => [{ text: `${index === 0 ? `${box.glyph} ` : '  '}${line}`, dim: false }]);
  return { ...screen, rows: [...screen.rows.slice(0, box.first), ...rows, ...screen.rows.slice(box.bottom)] };
}

/* A box holding `input` under a turn the user stopped, whose last row over
   the box is Claude Code's "Interrupted" row, over `footer`'s rows. With no
   finished-turn row and no "? for shortcuts" in the footer, the screen can't
   tell the turn. */
function interruptedScreen(footer: readonly string[], input = ''): ScreenSnapshot {
  const cols = 80;
  const row = (text: string) => [{ text, dim: false }];
  const rule = row('─'.repeat(cols));
  const [first, ...more] = input.split('\n');
  return {
    cols,
    rows: [
      row('⏺ Bash(sleep 20)'), row('  ⎿  Interrupted · What should Claude do instead?'), row(''),
      rule, row(`❯ ${first}`), ...more.map((text) => row(`  ${text}`)), rule, ...footer.map(row),
    ],
  };
}
/* The footers that show no idle sign, with the editor mode that draws each. */
const NO_IDLE_SIGN_FOOTERS: ReadonlyArray<readonly [string, readonly string[], EditorMode]> = [
  ['plan mode', ['  ⏸ plan mode on (shift+tab to cycle)'], 'normal'],
  ['auto mode', ['  ⏵⏵ auto mode on (shift+tab to cycle)'], 'normal'],
  ['accept edits', ['  ⏵⏵ accept edits on (shift+tab to cycle)'], 'normal'],
  ['a status line', ['  model haiku | dir proj', '  ⏸ manual mode on'], 'normal'],
  ['vim insert mode', ['  -- INSERT --'], 'vim'],
];

const ORIGIN = 'http://127.0.0.1:47311';
const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const RECEIPT = { writtenAt: '2026-12-05T15:00:00.000Z' } as const;
/* A recent prompt's time and digest, as the sidecar answers them. */
const AT = '2026-12-05T15:00:01.000Z';
const DIGEST = 'a'.repeat(63) + '0';
const DRAINED = '2026-12-05T15:00:04.000Z';
/* The wall time the sender's typing reads just before Enter. */
const ENTERED = '2026-12-05T15:00:06.500Z';
/* A recent prompt Claude Code ran at once, and one it queued under a running
   turn, as the sidecar answers them. */
const PROMPT = { at: AT, digest: DIGEST, queued: false, drained_at: null } as const;
const QUEUED = { at: AT, digest: DIGEST, queued: true, drained_at: DRAINED } as const;

function without<T extends object>(value: T, key: keyof T): Partial<T> {
  const copy: Partial<T> = { ...value };
  delete copy[key];
  return copy;
}
const HEADERS = { Authorization: 'Bearer bearer-1', 'X-Cowork-Window-Proof': 'proof-1', 'X-Cowork-App-Secret': 'secret-1' };
const REQUEST: TraySendIpcRequest = {
  pageId: 'pg_1',
  notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }, { note_id: 'tn_2', resolved_version: 3, line: 40, number: 2 }],
  sendAnyway: false,
};

function answer(overrides: Partial<TraySendAnswer> = {}): TraySendAnswer {
  return {
    send_id: 'ts_1', session_id: SESSION, agent_name: 'start-work-12', harness: 'claude_code',
    delivered: 'to_type', reason: null, writer_state: 'idle',
    parts: [{ kind: 'typed', text: 'Notes on the intro (ts_1):' }, { kind: 'pasted', text: 'the intro' }],
    inline: true, asked_since_prompt: false, recent_prompts: [],
    ...overrides,
  };
}

const UNAVAILABLE: TraySendOutcome = { kind: 'failed', failure: 'unavailable' };
const DELIVERY_PATH = /^\/api\/v1\/factory\/library\/tray\/sends\/([^/]+)\/delivery$/;
const RETRY_PATH = /^\/api\/v1\/factory\/library\/tray\/sends\/([^/]+)\/(?:retry|coordinator|reopen)$/;

function returned(reason: TrayReason, sendId = 'ts_1'): Extract<TraySendOutcome, { kind: 'returned' }> {
  return { kind: 'returned', sendId, agentName: 'start-work-12', reason, ...(reason === 'unsent_text' && { draftSessionId: SESSION }), staleNoteIds: [] };
}

/* The window's answer for a send held before Cowork's first key, which the
   writer's send queue keeps, with the key counter's cause when it held the
   send, and what the typing's reads saw that keeps Send now off. */
function held(
  reason: TrayHoldReason, sendId = 'ts_1', cause?: InputHoldCause, off?: SendNowOff,
): Extract<TraySendOutcome, { kind: 'queued' }> {
  return { kind: 'queued', sendId, agentName: 'start-work-12', reason, ...(cause && { cause }), ...(off && { sendNowOff: off }) };
}

function typedAs(state: 'typed' | 'next_step', sendId = 'ts_1'): TraySendOutcome {
  return { kind: 'typed', sendId, agentName: 'start-work-12', state };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

/* A writer's terminal that records what it was given. */
class FakeTerminal implements TypingTerminal {
  harness: TypingHarness = 'claude_code';
  readonly written: string[] = [];
  /* What promptInput answers, and the contexts it was asked with. */
  prompt: PromptInput = { kind: 'clear' };
  readonly contexts: SendContext[] = [];
  /* The take-back watches the sender holds now. */
  readonly takeBackWatches = new Set<(key: TakeBackKey) => void>();
  /* How many more times submitHeld answers true, for a window that holds
     the user's Enter. */
  heldPolls = 0;
  mode: EditorMode = 'normal';
  live = true;
  receipt: TerminalWriteReceipt = RECEIPT;
  /* Each write waits for this first, to hold a send mid-typing. */
  writeGate: Promise<void> = Promise.resolve();
  /* Runs after each write with the count so far, to press a key mid-send. */
  afterWrite: (count: number) => void = () => {};
  /* What the screen shows given the writes so far: Cowork's words after
     the last Enter (boxText), or an empty input. */
  screenFor: (written: readonly string[]) => ScreenSnapshot | null = (written) => inputScreen(boxText(written));
  /* Why a screen that screenFor gives as null can't be read. */
  unread: ScreenUnread = 'timeout';
  /* The count of writes at each screen read. */
  readonly screenReads: number[] = [];
  /* Whether a tool call of the writer's is pending (redirects.ts's
     toolPending), asked at each Enter's last check. */
  pending: () => boolean = () => false;
  toolPending(): boolean { return this.pending(); }
  /* Whether a call pendingTools handed out is still pending, by default
     whether any call is pending at all. */
  samePending: () => boolean = () => this.pending();
  readonly writerTurnEnded = vi.fn();
  pendingTools() { return { waiting: () => this.samePending(), writerTurnEnded: this.writerTurnEnded }; }
  /* Whether a hook of the tab's reached desktop main since its launch. */
  hooked = true;
  hooksSeen(): boolean { return this.hooked; }
  private marks = 0;
  private lastKey = 0;
  private lastStop = 0;
  private lastUserKey = 0;
  async write(data: string): Promise<TerminalWriteReceipt> {
    if (!this.live) return false;
    this.written.push(data);
    await this.writeGate;
    this.afterWrite(this.written.length);
    return this.receipt;
  }
  async screen(): Promise<ScreenRead> {
    this.screenReads.push(this.written.length);
    const screen = this.screenFor(this.written);
    return screen ? { kind: 'read', screen } : { kind: 'unread', reason: this.unread };
  }
  promptInput(context: SendContext): PromptInput {
    this.contexts.push(context);
    return this.prompt;
  }
  /* What keyAgeMs answers: by default no key ever came in the tab. */
  keyAge: () => number = () => Infinity;
  keyAgeMs(): number { return this.keyAge(); }
  watchTakeBack(onKey: (key: TakeBackKey) => void): () => void {
    this.takeBackWatches.add(onKey);
    return () => { this.takeBackWatches.delete(onKey); };
  }
  /* A key at `at`, with the screen right before it, as the counter calls
     each watch Cowork's Enter opened; the counter keeps the watch until the
     sender drops it. */
  takeBackKey(at: Date, kind: TakeBackKey['kind'] = 'up', screen: ScreenSnapshot | null = null): void {
    for (const onKey of [...this.takeBackWatches]) onKey({ at, kind, screen: Promise.resolve(screen) });
  }
  /* Why factory-m0 holds the writer's input, answered at each ask. */
  held: InputHold | null = null;
  readonly heldAsks: number[] = [];
  async inputHold(): Promise<InputHold | null> {
    this.heldAsks.push(this.written.length);
    return this.held;
  }
  /* The restore watches the sender armed, by send, with the count of writes
     at each arm, until it stops them. */
  readonly restoreWatches = new Map<string, {
    readonly arm: RestoreArm; readonly onReport: (at: Date, kind: RestoreReportKind) => void; readonly writes: number;
  }>();
  readonly stoppedRestores: string[] = [];
  watchRestore(arm: RestoreArm, onReport: (at: Date, kind: RestoreReportKind) => void): () => void {
    this.restoreWatches.set(arm.id, { arm, onReport, writes: this.written.length });
    return () => {
      this.restoreWatches.delete(arm.id);
      this.stoppedRestores.push(arm.id);
    };
  }
  /* The pty host's watch saw the send's message back in the box at `at`,
     or its "Operation stopped by hook" row. */
  restore(sendId: string, at: Date, kind: RestoreReportKind = 'restored'): void {
    this.restoreWatches.get(sendId)?.onReport(at, kind);
  }
  submitHeld(): boolean {
    if (this.heldPolls === 0) return false;
    this.heldPolls -= 1;
    return true;
  }
  async editorMode(): Promise<EditorMode> { return this.mode; }
  running(): boolean { return this.live; }
  /* The command a plan's approval types first, until the sender says it typed it. */
  planGo: string | null = null;
  planGoCommand(): string | null { return this.planGo; }
  planGoTyped(): void { this.planGo = null; }
  /* The tab's read folders, which a Chat send's image paths go in as pastes by. */
  folders: readonly string[] = [];
  readFolders(): readonly string[] { return this.folders; }
  inputMark(): number { return this.marks; }
  typedSince(mark: number): boolean { return this.lastKey > mark; }
  stoppedSince(mark: number): boolean { return this.lastStop > mark; }
  userKeysSince(mark: number): boolean { return this.lastUserKey > mark; }
  /* The count of writes at each time Cowork's presses emptied the box, as
     the prompt log hears of it (redirects.ts's coworkWordsPressedOut). */
  readonly pressedOut: number[] = [];
  coworkWordsPressedOut(): void { this.pressedOut.push(this.written.length); }
  userKey(): void { this.lastKey = this.lastUserKey = ++this.marks; }
  /* A dialog's open, which the counter counts as a key. */
  dialogOpened(): void { this.lastKey = ++this.marks; }
  /* Cowork's Stop for the writer pressed its stop key. */
  coworkStop(): void { this.lastKey = this.lastStop = ++this.marks; }
}

const CLOCK: TypingClock = (() => {
  let at = 0;
  return { now: () => at, sleep: async (ms: number) => { at += ms; } };
})();

type Waiting = TrayHoldReason | TrayHold | null;

interface SidecarOptions {
  sessionId?: string;
  send?: () => Response | Promise<Response>;
  /* The notes list's answer, which names the page's writer. */
  notes?: () => Response | Promise<Response>;
  /* The agent list's read of the writer: a fresh one, or its last poll. */
  agent?: (fresh: boolean) => ClaudeAgentRead | null;
  delivery?: (delivery: TrayDelivery, sendId: string) => Response | Promise<Response>;
  terminal?: FakeTerminal | null;
  clock?: TypingClock;
  /* The page's open sends list, and how often the sender asks for it. */
  sends?: () => Response | Promise<Response>;
  openSendsPollMs?: number;
  /* Why the oldest item of the writer's send queue waits, a reason alone or
     with the blocker and the cause it carries, or null when the queue is
     empty, read at each ask. */
  waiting?: Waiting | (() => Waiting);
  /* Whether Cowork quits, read at each report. */
  quitting?: () => boolean;
  /* The writer's tab runs Codex's trust step. */
  trustStep?: boolean;
  /* The retry route's answer for a send's Retry or Ask again. */
  retry?: (body: unknown, sendId: string) => Response | Promise<Response>;
}

/* The join fence the harness's queue answers. */
const FENCE = { scope: 'account:org', switches: 0, ends: 0 };

/* The notes list's answer, whose writer is the send's Claude Code tab. */
const NOTES_LIST = { notes: [], writer: { session_id: SESSION, agent_name: 'start-work-12', harness: 'claude_code' }, returned: null };

/* Whether the sidecar closed a send for good, as cowork-server's
   tray_joins.closed_for_good answers it for a writer whose launch still runs. */
function closedFor(state: unknown, reason: unknown): boolean {
  return state === 'resolved' || (state === 'returned' && !(TRAY_REOPENABLE_REASONS as readonly unknown[]).includes(reason));
}

/* A delivery's answer as the sidecar's TraySendRow carries it: `closed` as
   closedFor gives it when the test's answer leaves it out. */
async function withClosed(reply: Response): Promise<Response> {
  if (!reply.ok) return reply;
  const body: unknown = await reply.clone().json().catch(() => null);
  if (typeof body !== 'object' || body === null || 'closed' in body) return reply;
  const { state, reason } = body as { state?: unknown; reason?: unknown };
  return json(reply.status, { ...body, closed: closedFor(state, reason) });
}

/* A sidecar that answers the notes list, the send and its delivery, and
   records each post in `calls` and each read in `reads`. A restart gives it
   a new generation and a new bearer token. */
function sidecar(options: SidecarOptions = {}) {
  const calls: Call[] = [];
  const reads: Call[] = [];
  const agentReads: string[] = [];
  /* Whether each agent-list read waited for a fresh poll. */
  const agentFresh: boolean[] = [];
  let target: SidecarTarget | null = { origin: ORIGIN, headers: HEADERS, generation: 'gen-1' };
  const terminal = options.terminal === undefined ? new FakeTerminal() : options.terminal;
  /* As the sidecar answers a delivery: a `queued` report whose reason is a
     hold reason keeps the send queued, unless it came after Cowork's first
     key, a `written` one that says the writer worked reads `next_step`, and
     every other report but `written` returns it. */
  const deliveredState = (delivery: TrayDelivery): TraySendState => {
    if (delivery.result === 'written') return delivery.writer_state === 'working' ? 'next_step' : 'typed';
    if (delivery.result === 'queued' && (TRAY_HOLD_REASONS as readonly unknown[]).includes(delivery.reason) && !delivery.after_keys) return 'queued';
    return 'returned';
  };
  const joined: TrayJoin[] = [];
  const head = (): TrayHold | null => {
    const waits = typeof options.waiting === 'function' ? options.waiting() : options.waiting ?? null;
    return typeof waits === 'string' ? { reason: waits } : waits;
  };
  let attempts = 0;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    let body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    if (DELIVERY_PATH.test(url.pathname)) {
      const { recipient_session_id, ...delivery } = body;
      expect(recipient_session_id).toBe(options.sessionId ?? SESSION);
      body = delivery;
    }
    const call = { method: init?.method ?? 'GET', path: `${url.pathname}${url.search}`, headers: Object.fromEntries(new Headers(init?.headers).entries()), body };
    if (call.method === 'GET') {
      reads.push(call);
      if (url.pathname === FACTORY_TRAY_NOTES_PATH) return options.notes ? options.notes() : json(200, NOTES_LIST);
      if (url.pathname === FACTORY_TRAY_SENDS_PATH && options.sends) return options.sends();
      return json(404, {});
    }
    calls.push({ ...call, path: url.pathname });
    if (url.pathname === FACTORY_TRAY_SEND_PATH) return options.send ? options.send() : json(200, answer());
    const retried = RETRY_PATH.exec(url.pathname);
    if (retried) return options.retry ? options.retry(body, decodeURIComponent(retried[1])) : json(200, answer());
    if (DELIVERY_PATH.test(url.pathname)) {
      const delivery = body as TrayDelivery;
      const sendId = decodeURIComponent(DELIVERY_PATH.exec(url.pathname)![1]);
      return withClosed(await (options.delivery
        ? options.delivery(delivery, sendId) : json(200, { state: deliveredState(delivery), reason: delivery.reason })));
    }
    return json(404, {});
  });
  const typing = createTrayTyping({
    fetch: fetch as unknown as typeof globalThis.fetch,
    sidecar: () => target,
    terminal: vi.fn(() => terminal),
    trustStep: () => options.trustStep ?? false,
    readAgent: async (sessionId, fresh) => {
      agentReads.push(sessionId);
      agentFresh.push(fresh);
      return options.agent ? options.agent(fresh) : null;
    },
    typingTurns: createTypingTurns(),
    clock: options.clock ?? CLOCK,
    wallClock: () => new Date(ENTERED),
    ...(options.openSendsPollMs !== undefined && { openSendsPollMs: options.openSendsPollMs }),
    queue: {
      waiting: head,
      fence: () => FENCE,
      join: (joining) => { joined.push(joining); },
    },
    ...(options.quitting && { quitting: options.quitting }),
    newAttemptId: () => `ra_${(attempts += 1).toString(16).padStart(32, '0')}`,
  });
  const { send } = typing;
  return {
    calls, reads, agentReads, agentFresh, terminal, fetch, send, typing, joined,
    target: () => target!,
    restart: () => { target = { origin: ORIGIN, headers: { ...HEADERS, Authorization: 'Bearer bearer-2' }, generation: 'gen-2' }; },
    stop: () => { target = null; },
    deliveries: () => calls.filter((call) => DELIVERY_PATH.test(call.path)).map((call) => call.body),
    /* Each delivery with its send id and the bearer token it carried. */
    deliveryCalls: () => calls.flatMap((call) => {
      const sendId = DELIVERY_PATH.exec(call.path)?.[1];
      return sendId ? [{ sendId, body: call.body, authorization: call.headers.authorization }] : [];
    }),
  };
}

describe('the sidecar-selected recipient', () => {
  const native = { ...answer(), harness: 'codex_engine', writer_state: null, parts: [], recent_prompts: [], asked_since_prompt: false };
  const anton = { ...native, harness: 'anton', anton_attempt_id: 'ra_' + 'a'.repeat(32), conversation_id: SESSION, project_id: 'project-1',
    delivered: 'queued', parts: [{ kind: 'typed', text: 'Notes on the plan' }] };

  it.each([['queued', 'next_step'], ['started', 'read']])('shows the engine %s receipt without terminal input', async (delivered, state) => {
    const h = sidecar({ send: () => json(200, { ...native, delivered }) });
    expect(await h.send({ ...REQUEST, to: 'coordinator', summary: 'Schedule?', intent: 'start_line' })).toMatchObject({ kind: 'typed', state });
    expect(h.calls[0].body).toMatchObject({ to: 'coordinator', summary: 'Schedule?', intent: 'start_line', screen: null });
    expect(h.terminal?.written).toEqual([]);
    expect(h.joined).toEqual([]);
  });

  it('leaves a question-blocked engine instruction with its sidecar queue', async () => {
    const h = sidecar({ send: () => json(200, { ...native, delivered: 'queued', reason: 'needs_you' }) });
    expect(await h.send(REQUEST)).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    expect(h.joined).toEqual([]);
    expect(h.terminal?.written).toEqual([]);
  });

  it('returns the notes when the selected engine writer has ended', async () => {
    const h = sidecar({ send: () => json(200, { ...native, delivered: 'held', inline: false, reason: 'tab_gone' }) });
    expect(await h.send(REQUEST)).toMatchObject({ kind: 'returned', reason: 'tab_gone', sendId: 'ts_1' });
    expect(h.terminal?.written).toEqual([]);
  });

  it('limits each private chat receipt to one main-process handoff', async () => {
    const h = sidecar({ send: () => json(200, anton) });
    const handoff = await h.send(REQUEST);
    if (handoff.kind !== 'anton') throw new Error('Expected a private Anton handoff');
    expect(handoff).toMatchObject({ conversationId: SESSION, projectId: 'project-1', text: 'Notes on the plan' });
    const receipt = { sendId: handoff.sendId, sessionId: SESSION, attemptId: handoff.attemptId, result: 'written' as const };
    await h.typing.antonReceipt({ ...receipt, attemptId: 'stale-attempt' });
    expect(h.deliveries()).toEqual([]);
    await h.typing.antonReceipt(receipt);
    await h.typing.antonReceipt(receipt);
    expect(h.deliveries()).toEqual([expect.objectContaining({ result: 'written', entered_at: ENTERED, anton_attempt_id: anton.anton_attempt_id })]);
    expect(h.terminal?.written).toEqual([]);
  });

  it('rejects a handoff that names a different conversation', async () => {
    const h = sidecar({ send: () => json(200, { ...anton, conversation_id: 'other' }) });
    expect(await h.send(REQUEST)).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(h.terminal?.written).toEqual([]);
  });

  it('refreshes Sent when a repeated transfer was already dispatched', async () => {
    const h = sidecar({ retry: () => json(200, { ...native, delivered: 'already_dispatched' }) });
    expect(await h.typing.transfer({ sendId: 'ts_1', pageId: 'pg_1', noteCount: 1, notes: [] })).toEqual({ kind: 'already_transferred' });
    expect(h.calls[0].path).toBe('/api/v1/factory/library/tray/sends/ts_1/coordinator');
    expect(h.terminal?.written).toEqual([]);
  });

  it('refreshes a repeated native retry without submitting it again', async () => {
    const h = sidecar({ retry: () => json(200, { ...native, delivered: 'already_dispatched' }) });
    expect(await h.typing.retry({ sendId: 'ts_1', pageId: 'pg_1', sessionId: SESSION, noteCount: 1, notes: [] })).toEqual({ kind: 'already_retried' });
    expect(h.terminal?.written).toEqual([]);
  });

  it('recovers a lost transfer response and types once for concurrent clicks', async () => {
    const attempts: unknown[] = [];
    const h = sidecar({ retry(body) {
      attempts.push(body);
      if (attempts.length === 1) throw new Error('Lost response');
      return json(200, answer());
    } });
    const request = { sendId: 'ts_1', pageId: 'pg_1', noteCount: 1, notes: [] };
    const results = await Promise.all([h.typing.transfer(request), h.typing.transfer(request)]);
    expect(results).toEqual([typedAs('typed'), typedAs('typed')]);
    expect(attempts).toEqual([expect.objectContaining({ attempt_id: expect.any(String) }), attempts[0]]);
    expect(h.terminal?.written.filter(text => text === '\r')).toHaveLength(1);
    expect(h.deliveries()).toEqual([expect.objectContaining({ result: 'written' })]);
  });
});

const threadReply = {
  thread_id: 'th_' + 'a'.repeat(32), revision: 1, version: 4, line: 45, text: 'What changed?',
  to: 'writer', request_id: '940af369-86b6-4120-90d3-297bb7dcf9cd',
} as const;
const reply = { ...REQUEST, to: threadReply.to, notes: [], threadReply };

describe('a reply to a Library passage', () => {
  it('takes the recipient and displayed revision, never a caller-supplied quote or session', () => {
    expect(readTraySendRequest({ ...reply, threadReply: { ...threadReply, session: 'another', quote: 'changed', handoff_attempt: 'ra_' + 'a'.repeat(32) } })).toEqual(reply);
    const explicit = { ...reply, threadReply: { ...threadReply, to_explicit: true } };
    expect(readTraySendRequest(explicit)).toEqual(explicit);
    const atLimit = { ...reply, threadReply: { ...threadReply, text: '🎈'.repeat(TRAY_NOTE_MAX_CHARS) } };
    expect(readTraySendRequest(atLimit)).toEqual(atLimit);
    for (const extra of [
      { notes: REQUEST.notes }, { to: 'coordinator' }, { summary: 'new' }, { intent: 'start_line' },
      { sendAnyway: true }, { confirmedSessionId: SESSION }, { threadReply: null },
    ]) expect(readTraySendRequest({ ...reply, ...extra })).toBeNull();
    for (const malformed of [
      { thread_id: '' }, { revision: 0 }, { version: 0 }, { line: TRAY_LINE_MAX + 1 }, { line: 0 },
      { request_id: 'invalid' }, { text: ' ' }, { text: '\ud800' }, { text: 'x'.repeat(TRAY_NOTE_MAX_CHARS + 1) },
      { to: 'review' }, { to_explicit: 'yes' },
    ]) expect(readTraySendRequest({ ...reply, threadReply: { ...threadReply, ...malformed } })).toBeNull();
  });

  it('includes the window proof, types once and reads only the receipt on a repeated request', async () => {
    let first = true;
    const h = sidecar({ send: () => {
      if (!first) return json(200, answer({ delivered: 'already_dispatched', writer_state: null, parts: [] }));
      first = false;
      return json(200, answer());
    } });
    expect(await h.send(reply)).toEqual(typedAs('typed'));
    expect(h.calls[0]).toMatchObject({
      path: FACTORY_TRAY_SEND_PATH, headers: { 'x-cowork-window-proof': 'proof-1', 'x-cowork-app-secret': 'secret-1' },
      body: { page_id: reply.pageId, notes: [], thread_reply: threadReply, to: 'writer', screen: { session_id: SESSION } },
    });
    expect(await h.send(reply)).toEqual({ kind: 'already_dispatched', sendId: 'ts_1' });
    expect(h.terminal?.written.filter(text => text === '\r')).toHaveLength(1);
    expect(h.deliveries()).toHaveLength(1);
  });

  it.each([false, true])('recovers the lost HTTP handoff exactly once (queued=%s)', async blocked => {
    const handoff = blocked ? answer({ delivered: 'queued', reason: 'needs_you', writer_state: null }) : answer();
    let calls = 0;
    const h = sidecar({ send: () => {
      calls++;
      if (calls === 1) throw new Error('Response lost after commit');
      if (calls === 2) return json(200, handoff);
      return json(200, answer({ delivered: 'already_dispatched', writer_state: null, parts: [] }));
    } });
    const results = await Promise.all([h.send(reply), h.send(reply)]);
    expect(results).toEqual([blocked ? held('needs_you') : typedAs('typed'), { kind: 'already_dispatched', sendId: 'ts_1' }]);
    const attempts = h.calls.filter(call => call.path === FACTORY_TRAY_SEND_PATH)
      .map(call => (call.body as { thread_reply: { handoff_attempt: string } }).thread_reply.handoff_attempt);
    expect(attempts).toHaveLength(3);
    expect(attempts[0]).toMatch(/^ra_[0-9a-f]{32}$/);
    expect(attempts[1]).toBe(attempts[0]);
    expect(attempts[2]).not.toBe(attempts[0]);
    expect(h.joined).toHaveLength(blocked ? 1 : 0);
    expect(h.terminal?.written.filter(text => text === '\r')).toHaveLength(blocked ? 0 : 1);
  });

  it('reports a definitive revision conflict so the next Reply can use the current passage', async () => {
    const h = sidecar({ send: () => json(409, { detail: 'request_conflict' }) });
    expect(await h.send(reply)).toEqual({ kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: [] });
  });

  it('counts one queued passage and leaves the terminal alone while the chosen coordinator cannot take input', async () => {
    const h = sidecar({ send: () => json(200, answer({ delivered: 'queued', reason: 'no_input_state', writer_state: null })) });
    const picked = { ...threadReply, to: 'coordinator' } as const;
    expect(await h.send({ ...reply, to: 'coordinator', threadReply: picked })).toEqual(held('no_input_state'));
    expect(h.calls[0].body).toMatchObject({ to: 'coordinator', thread_reply: picked });
    expect(h.joined).toEqual([expect.objectContaining({ noteCount: 1, reason: 'no_input_state' })]);
    expect(h.terminal?.written).toEqual([]);
  });
});

describe('the send', () => {
  it('posts the page and the notes with the sidecar headers and the signed-in assertion', async () => {
    const { calls, send } = sidecar();
    await send(REQUEST);
    expect(calls[0]).toEqual({
      method: 'POST',
      path: FACTORY_TRAY_SEND_PATH,
      headers: expect.objectContaining({
        authorization: 'Bearer bearer-1', 'x-cowork-window-proof': 'proof-1', 'x-cowork-app-secret': 'secret-1',
        [FACTORY_SIGNED_IN_HEADER.toLowerCase()]: '1', 'content-type': 'application/json',
      }),
      body: { page_id: 'pg_1', to: 'writer', notes: REQUEST.notes, screen: { session_id: SESSION, turn: 'idle', box: 'clear' } },
    });
    expect(calls[1].headers).toMatchObject({ 'x-cowork-app-secret': 'secret-1', [FACTORY_SIGNED_IN_HEADER.toLowerCase()]: '1' });
  });

  it.each([
    ['no_writer', {}],
    ['harness_not_supported', {}],
    ['queue_full', {}],
    ['engine_unavailable', {}],
    ['message_too_long', {}],
    ['no_coordinator', {}],
  ] as const)('returns the notes for a %s refusal and types nothing', async (reason, body) => {
    const { send, terminal, deliveries } = sidecar({ send: () => json(422, body, { 'X-Cowork-Reason': reason }) });
    expect(await send(REQUEST)).toEqual({ kind: 'returned', sendId: null, agentName: null, reason, staleNoteIds: [] });
    expect(terminal?.written).toEqual([]);
    expect(deliveries()).toEqual([]);
  });

  it.each([
    ['at the top', { notes: ['tn_2'] }],
    ["under FastAPI's detail", { detail: { notes: ['tn_2'] } }],
  ])('names the stale notes of a stale_passage refusal given %s', async (_where, body) => {
    const { send, terminal } = sidecar({ send: () => json(422, body, { 'X-Cowork-Reason': 'stale_passage' }) });
    expect(await send(REQUEST)).toEqual({ kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: ['tn_2'] });
    expect(terminal?.written).toEqual([]);
  });

  it.each([
    ['a stale_passage refusal that names no notes', () => json(422, { detail: 'stale_passage' }, { 'X-Cowork-Reason': 'stale_passage' })],
    ['a 422 with no reason header', () => json(422, { detail: [{ loc: ['body', 'notes'] }] })],
    ['a 422 with a reason the send never gives', () => json(422, {}, { 'X-Cowork-Reason': 'unsent_text' })],
    ['a 401', () => json(401, { detail: 'unauthorized' })],
    ['a 500', () => json(500, {})],
    ['an answer that is not JSON', () => new Response('<html>', { status: 200 })],
    ['an answer missing its parts', () => json(200, { ...answer(), parts: undefined })],
    ['an answer whose session is no UUID', () => json(200, answer({ session_id: '../s1' }))],
    ['a held answer with no reason', () => json(200, answer({ delivered: 'held', reason: null }))],
    ['an answer missing asked_since_prompt', () => json(200, { ...answer(), asked_since_prompt: undefined })],
    ['an answer whose asked_since_prompt is no boolean', () => json(200, { ...answer(), asked_since_prompt: 'yes' })],
    ['an answer missing recent_prompts', () => json(200, { ...answer(), recent_prompts: undefined })],
    ['an answer whose recent_prompts is no list', () => json(200, { ...answer(), recent_prompts: PROMPT })],
    ['a recent prompt with no offset', () => json(200, answer({ recent_prompts: [{ ...PROMPT, at: '2026-12-05T15:00:01' }] }))],
    ['a recent prompt whose time is no time', () => json(200, answer({ recent_prompts: [{ ...PROMPT, at: '2026-13-45T25:00:01Z' }] }))],
    ['a recent prompt with no time', () => json(200, { ...answer(), recent_prompts: [without(PROMPT, 'at')] })],
    ['a recent prompt whose digest is upper case', () => json(200, answer({ recent_prompts: [{ ...PROMPT, digest: DIGEST.toUpperCase() }] }))],
    ['a recent prompt whose digest is short', () => json(200, answer({ recent_prompts: [{ ...PROMPT, digest: DIGEST.slice(1) }] }))],
    ['a recent prompt with no digest', () => json(200, { ...answer(), recent_prompts: [without(PROMPT, 'digest')] })],
    ['a recent prompt with no queued', () => json(200, { ...answer(), recent_prompts: [without(QUEUED, 'queued')] })],
    ['a recent prompt whose queued is no boolean', () => json(200, { ...answer(), recent_prompts: [{ ...QUEUED, queued: 'true' }] })],
    ['a recent prompt whose queued is null', () => json(200, { ...answer(), recent_prompts: [{ ...QUEUED, queued: null }] })],
    ['a recent prompt with no drained_at', () => json(200, { ...answer(), recent_prompts: [without(QUEUED, 'drained_at')] })],
    ['a recent prompt whose drained_at has no offset', () => json(200, { ...answer(), recent_prompts: [{ ...QUEUED, drained_at: '2026-12-05T15:00:04' }] })],
    ['a recent prompt whose drained_at is no time', () => json(200, { ...answer(), recent_prompts: [{ ...QUEUED, drained_at: 4 }] })],
    ['a recent prompt that drained with no queue', () => json(200, { ...answer(), recent_prompts: [{ ...PROMPT, drained_at: DRAINED }] })],
    ['a recent prompt that still carries editable', () => json(200, { ...answer(), recent_prompts: [{ at: AT, digest: DIGEST, editable: false }] })],
    ['a recent prompt that is no object', () => json(200, { ...answer(), recent_prompts: [AT] })],
    [`more than ${TRAY_RECENT_PROMPTS} recent prompts`, () => json(200, answer({
      recent_prompts: Array.from({ length: TRAY_RECENT_PROMPTS + 1 }, () => PROMPT),
    }))],
    ['a not_found refusal', () => json(404, { detail: 'not_found' })],
    ['a request_conflict refusal', () => json(409, { detail: 'request_conflict' })],
    ['an invalid_argument refusal', () => json(422, { detail: 'invalid_argument' })],
    ['a refused call', () => Promise.reject(new TypeError('fetch failed'))],
  ])('is unavailable for %s, and types nothing', async (_name, reply) => {
    const { send, terminal, deliveries } = sidecar({ send: reply });
    expect(await send(REQUEST)).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(terminal?.written).toEqual([]);
    expect(deliveries()).toEqual([]);
  });

  /* The sidecar's 409 when it can't check the page's file for an outside
     edit, as a file over the size limit gives every time: a failure of its
     own, so the window never offers a send again that meets the same check. */
  it("answers page_check_failed for the sidecar's page_check_failed refusal, and types nothing", async () => {
    const { send, terminal, deliveries } = sidecar({ send: () => json(409, { detail: 'page_check_failed' }) });
    expect(await send(REQUEST)).toEqual({ kind: 'failed', failure: 'page_check_failed' });
    expect(terminal?.written).toEqual([]);
    expect(deliveries()).toEqual([]);
  });

  it('is unavailable with no sidecar this app proved, and posts nothing', async () => {
    const { send, stop, fetch } = sidecar();
    stop();
    expect(await send(REQUEST)).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['needs_you', 'stopped', 'no_input_state'] as const)('returns the notes when the sidecar holds the send: %s', async (reason) => {
    const { send, terminal, deliveries } = sidecar({ send: () => json(200, answer({ delivered: 'held', reason, parts: [] })) });
    expect(await send(REQUEST)).toEqual({ kind: 'returned', sendId: 'ts_1', agentName: 'start-work-12', reason, staleNoteIds: [] });
    expect(terminal?.written).toEqual([]);
    expect(deliveries()).toEqual([]);
  });

  it('is unavailable for a held answer from a sidecar that restarted after answering', async () => {
    const harness = sidecar({ send: async () => { harness.restart(); return json(200, answer({ delivered: 'held', reason: 'stopped', parts: [] })); } });
    expect(await harness.send(REQUEST)).toEqual(UNAVAILABLE);
    expect(harness.deliveries()).toEqual([]);
  });
});

describe('a send to type', () => {
  it('types the parts, presses Enter and reports written', async () => {
    const { send, terminal, deliveries } = sidecar();
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal?.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\r']);
    expect(deliveries()).toEqual([{ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }]);
  });

  it('answers next_step when the sidecar says the writer was working', async () => {
    const { send } = sidecar({
      send: () => json(200, answer({ writer_state: 'working' })),
      delivery: () => json(200, { state: 'next_step' }),
    });
    expect(await send(REQUEST)).toEqual(typedAs('next_step'));
  });

  it.each(['read', 'answered'] as const)('answers typed for a send the writer already %s', async (state) => {
    const { send } = sidecar({ send: () => json(200, answer({ writer_state: 'working' })), delivery: () => json(200, { state }) });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
  });

  it("asks the prompt with the answer's asked_since_prompt, its recent prompts and the tab's editor mode", async () => {
    const terminal = new FakeTerminal();
    terminal.mode = 'vim';
    const recent = [
      { at: '2026-12-05T15:00:01.123456Z', digest: DIGEST, queued: true, drained_at: null },
      { at: '2026-12-05T10:00:00-05:00', digest: '0'.repeat(64), queued: true, drained_at: '2026-12-05T10:00:04.5-05:00' },
      { at: '2026-12-05T09:59:00-05:00', digest: '1'.repeat(64), queued: false, drained_at: null },
    ];
    const { send } = sidecar({ terminal, send: () => json(200, answer({ asked_since_prompt: true, recent_prompts: recent })) });
    await send(REQUEST);
    expect(terminal.contexts).toEqual([{
      askedSincePrompt: true,
      editorMode: 'vim',
      /* Vim's footer shows no idle sign. */
      screenIdleClear: false,
      screenGated: true,
      sinceMarkMs: 0,
      screenOverKeys: false,
      listedIdle: false,
      recentPrompts: [
        { at: new Date('2026-12-05T15:00:01.123Z'), digest: DIGEST, queued: true, drainedAt: null },
        { at: new Date('2026-12-05T15:00:00.000Z'), digest: '0'.repeat(64), queued: true, drainedAt: new Date('2026-12-05T15:00:04.500Z') },
        { at: new Date('2026-12-05T14:59:00.000Z'), digest: '1'.repeat(64), queued: false, drainedAt: null },
      ],
    }]);
  });

  it('asks the prompt with no recent prompts when the answer has none', async () => {
    const terminal = new FakeTerminal();
    const { send } = sidecar({ terminal, send: () => json(200, answer({ recent_prompts: [] })) });
    await send(REQUEST);
    expect(terminal.contexts).toEqual([{
      askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: true, screenGated: true, sinceMarkMs: 0, screenOverKeys: false,
      listedIdle: false,
    }]);
  });

  it("tells the prompt the screen reads the box clear while the writer is idle: the screen's turn reads idle, or the screen can't tell and the sidecar answers idle", async () => {
    const contexts = async (screen: ScreenSnapshot | null, writerState: TraySendAnswer['writer_state'] = 'idle') => {
      const terminal = new FakeTerminal();
      terminal.screenFor = () => screen;
      await sidecar({ terminal, send: () => json(200, answer({ writer_state: writerState })) }).send(REQUEST);
      return terminal.contexts.map((context) => context.screenIdleClear);
    };
    const running = transcriptScreen(['❯ go on', '', '✻ Whirlpooling…'], '');
    const autoFooter = NO_IDLE_SIGN_FOOTERS[1][1];
    expect(await contexts(inputScreen(''))).toEqual([true]);
    expect(await contexts(inputScreen(''), 'working')).toEqual([true]);
    expect(await contexts(interruptedScreen(autoFooter))).toEqual([true]);
    expect(await contexts(interruptedScreen(autoFooter), 'working')).toEqual([false]);
    expect(await contexts(interruptedScreen(autoFooter), null)).toEqual([false]);
    expect(await contexts(running)).toEqual([false]);
    expect(await contexts(inputScreen('my draft'))).toEqual([false]);
    expect(await contexts(interruptedScreen(autoFooter, 'my draft'))).toEqual([false]);
    expect(await contexts(null)).toEqual([false]);
  });

  /* Every screen a Claude Code tab's read gives that isn't clear holds the
     send, an unread one included, so the prompt leaves to that check what
     the screen shows. */
  it.each<[string, ScreenSnapshot | null]>([
    ['an empty box', inputScreen('')],
    ['a draft', inputScreen('my draft')],
    ['no screen', null],
  ])("tells the prompt a screen check follows its read in a Claude Code tab: %s", async (_name, screen) => {
    const terminal = new FakeTerminal();
    terminal.screenFor = () => screen;
    await sidecar({ terminal }).send(REQUEST);
    expect(terminal.contexts.map((context) => context.screenGated)).toEqual([true]);
  });

  it(`reads up to ${TRAY_RECENT_PROMPTS} recent prompts, with an offset other than Z`, () => {
    const recent = Array.from({ length: TRAY_RECENT_PROMPTS }, (_, index) => ({
      at: '2026-12-05T10:00:01-05:00', digest: DIGEST, queued: index % 2 === 0, drained_at: index % 4 === 0 ? '2026-12-05T10:00:02-05:00' : null,
    }));
    expect(parseTraySendAnswer(answer({ recent_prompts: recent }))?.recent_prompts).toEqual(recent);
  });

  it("reports tab_gone when the writer's terminal is gone", async () => {
    const { send, deliveries } = sidecar({ terminal: null, delivery: () => json(200, { state: 'returned' }) });
    expect(await send(REQUEST)).toEqual(returned('tab_gone'));
    expect(deliveries()).toEqual([{ result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null }]);
  });

  it("reports unsent_text and types nothing while the prompt holds the user's draft", async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const { send, deliveries, joined } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(held('unsent_text'));
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'unsent_text', at: null, entered_at: null, evidence: null }]);
    expect(joined).toEqual([{
      sendId: 'ts_1', sessionId: SESSION, agentName: 'start-work-12', pageId: REQUEST.pageId, noteCount: REQUEST.notes.length,
      reason: 'unsent_text',
    }]);
  });

  it('keeps the replacement coordinator’s draft when the confirmation names the former coordinator', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const { send } = sidecar({ terminal, delivery: () => json(200, { state: 'returned', reason: 'unsent_text' }) });
    const outcome = await send({ ...REQUEST, to: 'coordinator', sendAnyway: true, confirmedSessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000002' });
    expect(outcome).toMatchObject({ kind: 'returned', reason: 'unsent_text', draftSessionId: SESSION });
    expect(terminal.written).toEqual([]);
  });

  it('types after a draft when the user picked Send anyway', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const { send, deliveries } = sidecar({ terminal });
    expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(typedAs('typed'));
    expect(terminal.written.at(-1)).toBe('\r');
    expect(deliveries()).toEqual([{ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }]);
  });

  /* The agent list gives no read here, so Send now's typing would hold:
     the item carries writer_busy. */
  it.each([false, true])('reports input_not_clear and types nothing for a prompt that is not clear, Send anyway %s', async (sendAnyway) => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'not_clear', cause: 'menu' };
    const { send, deliveries } = sidecar({ terminal });
    expect(await send({ ...REQUEST, sendAnyway, confirmedSessionId: SESSION })).toEqual(held('input_not_clear', 'ts_1', 'menu', 'writer_busy'));
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }]);
  });

  /* Only a send the queue keeps carries the counter's cause. */
  it('returns the notes with no cause when the sidecar returns a send the counter held', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'not_clear', cause: 'menu' };
    const { send, joined } = sidecar({ terminal, delivery: () => json(200, { state: 'returned', reason: 'input_not_clear' }) });
    expect(await send(REQUEST)).toEqual(returned('input_not_clear'));
    expect(joined).toEqual([]);
  });

  /* The sidecar's reason for a send it keeps queued wins over the report's,
     and the counter's cause names only its own input_not_clear hold. */
  it("names no cause when the sidecar keeps a send the counter held queued for a reason of its own", async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'not_clear', cause: 'menu' };
    const { send, joined } = sidecar({ terminal, delivery: () => json(200, { state: 'queued', reason: 'needs_you' }) });
    expect(await send(REQUEST)).toEqual(held('needs_you'));
    expect(joined).toEqual([expect.objectContaining({ reason: 'needs_you' })]);
    expect(joined[0]).not.toHaveProperty('cause');
  });

  it('logs why the prompt is not clear, with no text', async () => {
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const terminal = new FakeTerminal();
      terminal.prompt = { kind: 'not_clear', cause: 'taken_back' };
      const { send } = sidecar({ terminal });
      await send(REQUEST);
      const records = log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(records).toEqual([expect.objectContaining({
        logger: 'main.factory.tray-send', log_level: 'INFO', event: 'factory_tray_input_not_clear_taken_back',
      })]);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('reports input_not_clear, presses no Enter and says some words may be left when the user typed while the send typed', async () => {
    const terminal = new FakeTerminal();
    terminal.afterWrite = (count) => { if (count === 1) terminal.userKey(); };
    const { send, deliveries } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(leftover(returned('input_not_clear')));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):']);
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null, after_keys: true }]);
  });

  it('reports not_delivered when the first write failed', async () => {
    const terminal = new FakeTerminal();
    terminal.receipt = false;
    const { send, deliveries } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(returned('not_delivered'));
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }]);
  });

  it('reports tab_gone when the process ended before anything was typed', async () => {
    const terminal = new FakeTerminal();
    terminal.live = false;
    const { send, deliveries } = sidecar({ terminal, delivery: () => json(200, { state: 'returned', reason: 'tab_gone' }) });
    expect(await send(REQUEST)).toEqual(returned('tab_gone'));
    expect(deliveries()).toEqual([{ result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null }]);
  });

  it('keeps the notes out of the tray when the sidecar flags a send whose terminal is gone', async () => {
    const terminal = new FakeTerminal();
    terminal.live = false;
    const { send, deliveries } = sidecar({
      terminal, delivery: () => json(200, { state: 'needs_attention', reason: 'tab_gone', closed: false }),
    });
    expect(await send(REQUEST)).toEqual({ kind: 'attention', sendId: 'ts_1', agentName: 'start-work-12', reason: 'tab_gone' });
    expect(deliveries()).toEqual([{ result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null }]);
  });

  it('types nothing when the sidecar restarted after the answer, and tells the one running now', async () => {
    const harness = sidecar({ send: async () => { harness.restart(); return json(200, answer()); } });
    expect(await harness.send(REQUEST)).toEqual(returned('not_delivered'));
    expect(harness.terminal?.written).toEqual([]);
    expect(harness.deliveryCalls()).toEqual([
      { sendId: 'ts_1', body: { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }, authorization: 'Bearer bearer-2' },
    ]);
  });

  it('types nothing for a send that waited behind another while the sidecar restarted', async () => {
    const terminal = new FakeTerminal();
    let release!: () => void;
    terminal.writeGate = new Promise((done) => { release = done; });
    let sends = 0;
    const harness = sidecar({
      terminal,
      send: () => { sends += 1; return json(200, answer({ send_id: `ts_${sends}`, parts: [{ kind: 'typed', text: `send ${sends}` }] })); },
    });
    const first = harness.send(REQUEST);
    await vi.waitFor(() => expect(terminal.written).toEqual(['send 1']));
    const second = harness.send(REQUEST);
    await vi.waitFor(() => expect(sends).toBe(2));
    /* Lets the second send reach its wait behind the first. */
    await new Promise((done) => setTimeout(done, 0));
    harness.restart();
    release();
    expect(await first).toEqual(typedAs('typed'));
    expect(await second).toEqual(returned('not_delivered', 'ts_2'));
    expect(terminal.written).toEqual(['send 1', '\r']);
    expect(harness.deliveryCalls()).toEqual([
      { sendId: 'ts_1', body: { result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }, authorization: 'Bearer bearer-2' },
      { sendId: 'ts_2', body: { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }, authorization: 'Bearer bearer-2' },
    ]);
  });

  /* The sidecar returns the notes of a send still `sending` 120 s after it
     made it. Its writer works, so no written report repeats on the clock. */
  it.each<[string, number, TraySendOutcome]>([
    ['types nothing, and returns the notes as not_delivered, for', 90_001, returned('not_delivered', 'ts_2')],
    ['still types', 89_000, typedAs('next_step', 'ts_2')],
  ])('%s a send that waited %i ms behind another', async (_name, waited, outcome) => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let at = 0;
      const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
      const terminal = new FakeTerminal();
      let release!: () => void;
      terminal.writeGate = new Promise((done) => { release = done; });
      let sends = 0;
      const harness = sidecar({
        terminal, clock,
        send: () => {
          sends += 1;
          return json(200, answer({ send_id: `ts_${sends}`, writer_state: 'working', parts: [{ kind: 'typed', text: `send ${sends}` }] }));
        },
        delivery: (delivery) => json(200, delivery.result === 'written' ? { state: 'next_step' } : { state: 'returned', reason: delivery.reason }),
      });
      const first = harness.send(REQUEST);
      await vi.waitFor(() => expect(terminal.written).toEqual(['send 1']));
      const second = harness.send(REQUEST);
      await vi.waitFor(() => expect(sends).toBe(2));
      /* Lets the second send reach its wait behind the first. */
      await new Promise((done) => setTimeout(done, 0));
      at += waited;
      release();
      expect(await first).toEqual(typedAs('next_step'));
      expect(await second).toEqual(outcome);
      if (outcome.kind === 'returned') {
        expect(terminal.written).toEqual(['send 1', '\r']);
        expect(harness.deliveryCalls().at(-1)).toEqual({
          sendId: 'ts_2', body: { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }, authorization: 'Bearer bearer-1',
        });
        expect(log.mock.calls.map(([line]) => (JSON.parse(String(line)) as Record<string, unknown>).event)).toEqual([
          'factory_tray_send_waited_past_sending_clock',
        ]);
      } else {
        expect(terminal.written).toEqual(['send 1', '\r', 'send 2', '\r']);
      }
    } finally {
      log.mockRestore();
    }
  });

  it('types nothing when the sidecar restarted while the editor mode was read', async () => {
    const terminal = new FakeTerminal();
    const harness = sidecar({ terminal });
    /* The first read is the screen turn's, before the send. */
    let reads = 0;
    terminal.editorMode = async () => { if (++reads === 2) harness.restart(); return 'normal'; };
    expect(await harness.send(REQUEST)).toEqual(returned('not_delivered'));
    expect(terminal.written).toEqual([]);
    expect(terminal.contexts).toEqual([]);
    expect(harness.deliveryCalls()).toEqual([
      { sendId: 'ts_1', body: { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }, authorization: 'Bearer bearer-2' },
    ]);
  });

  it("checks for a restart before the terminal, so a gone tab after a restart still returns the notes", async () => {
    const harness = sidecar({
      terminal: null,
      send: async () => { harness.restart(); return json(200, answer()); },
      delivery: () => json(404, { detail: 'not_found' }),
    });
    expect(await harness.send(REQUEST)).toEqual(returned('not_delivered'));
    expect(harness.deliveries()).toEqual([{ result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }]);
  });

  it('posts the delivery again, a second apart, while no answer comes or the sidecar answers 5xx, and reads the answer that came', async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const postedAt: number[] = [];
    const replies = [() => Promise.reject(new TypeError('fetch failed')), () => json(503, {}), () => json(200, { state: 'typed' })];
    const harness = sidecar({ clock, delivery: () => { postedAt.push(at); return replies.shift()!(); } });
    expect(await harness.send(REQUEST)).toEqual(typedAs('typed'));
    expect(harness.deliveries()).toEqual(Array(3).fill({ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }));
    expect([postedAt[1] - postedAt[0], postedAt[2] - postedAt[1]]).toEqual([1_000, 1_000]);
  });

  /* The send may sit queued in the sidecar, so it joins the writer's queue,
     whose next check drops it when it doesn't. */
  it('stops posting a delivery after three tries, and keeps a hold no sidecar answered in the queue', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const harness = sidecar({ terminal, delivery: () => json(500, {}) });
    expect(await harness.send(REQUEST)).toEqual(held('unsent_text'));
    expect(harness.deliveries()).toHaveLength(3);
    expect(harness.joined).toEqual([expect.objectContaining({ sendId: 'ts_1', reason: 'unsent_text' })]);
  });

  it.each([
    ['a delivery_conflict refusal', () => json(409, { detail: 'delivery_conflict' })],
    ['a not_found refusal', () => json(404, { detail: 'not_found' })],
    ['a returned answer', () => json(200, { state: 'returned', reason: 'unsent_text' })],
  ])('posts a delivery once when the sidecar answers %s', async (_name, delivery) => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const harness = sidecar({ terminal, delivery });
    await harness.send(REQUEST);
    expect(harness.deliveries()).toHaveLength(1);
  });

  it('returns the notes when the sidecar running now never had a send it was told nothing was typed', async () => {
    const harness = sidecar({
      send: async () => { harness.restart(); return json(200, answer()); },
      delivery: () => json(404, { detail: 'not_found' }),
    });
    expect(await harness.send(REQUEST)).toEqual(returned('not_delivered'));
  });

  it.each([
    ['a 404 with no refusal code', () => json(404, {})],
    ['a delivery_conflict refusal', () => json(409, { detail: 'delivery_conflict' })],
    ['a delivery_pending refusal', () => json(409, { detail: 'delivery_pending' })],
  ])('is unavailable when a not_delivered delivery gets %s', async (_name, delivery) => {
    const harness = sidecar({ send: async () => { harness.restart(); return json(200, answer()); }, delivery });
    expect(await harness.send(REQUEST)).toEqual(UNAVAILABLE);
  });

  it.each([
    ['a not_found refusal', () => json(404, { detail: 'not_found' })],
    ['a delivery answer it cannot read', () => json(200, { state: 'lost' })],
    ['a delivery answer that left the send sending', () => json(200, { state: 'sending' })],
  ])('is unavailable, and keeps nothing, for %s to a held send', async (_name, delivery) => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const { send, joined } = sidecar({ terminal, delivery });
    expect(await send(REQUEST)).toEqual(UNAVAILABLE);
    expect(joined).toEqual([]);
  });

  it.each([
    ['a refused delivery', () => json(500, {})],
    ['a refused call', () => Promise.reject(new TypeError('fetch failed'))],
  ])('keeps a held send in the queue for %s, which says nothing of what the sidecar recorded', async (_name, delivery) => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const { send, joined } = sidecar({ terminal, delivery });
    expect(await send(REQUEST)).toEqual(held('unsent_text'));
    expect(joined).toEqual([expect.objectContaining({ sendId: 'ts_1', reason: 'unsent_text' })]);
  });

  it.each([
    ['a refused delivery', () => json(500, {})],
    ['a delivery_conflict refusal', () => json(409, { detail: 'delivery_conflict' })],
    ['a delivery answer it cannot read', () => json(200, { state: 'lost' })],
    ['a returned answer', () => json(200, { state: 'returned', reason: 'not_delivered' })],
    ['a refused call', () => Promise.reject(new TypeError('fetch failed'))],
  ])('answers typed once Enter went in, whatever the delivery gets: %s', async (_name, delivery) => {
    for (const [writerState, state] of [['idle', 'typed'], ['working', 'next_step']] as const) {
      const { send } = sidecar({ send: () => json(200, answer({ writer_state: writerState })), delivery });
      expect(await send(REQUEST)).toEqual(typedAs(state));
    }
  });

  it('keeps a held send in the queue when the sidecar restarted after answering its report', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const harness = sidecar({
      terminal,
      delivery: (delivery) => { harness.restart(); return json(200, { state: 'returned', reason: delivery.reason }); },
    });
    expect(await harness.send(REQUEST)).toEqual(held('unsent_text'));
    expect(harness.joined).toEqual([expect.objectContaining({ sendId: 'ts_1', reason: 'unsent_text' })]);
  });

  it('answers typed when the sidecar restarted after answering a written send', async () => {
    const harness = sidecar({
      send: () => json(200, answer({ writer_state: 'working' })),
      delivery: () => { harness.restart(); return json(200, { state: 'next_step' }); },
    });
    expect(await harness.send(REQUEST)).toEqual(typedAs('next_step'));
  });

  it('types two sends to one terminal one after the other', async () => {
    const terminal = new FakeTerminal();
    let sends = 0;
    const { send } = sidecar({ terminal, send: () => json(200, answer({ parts: [{ kind: 'typed', text: `send ${++sends}` }] })) });
    await Promise.all([send(REQUEST), send(REQUEST)]);
    expect(terminal.written).toEqual(['send 1', '\r', 'send 2', '\r']);
  });
});

function screened(outcome: TraySendOutcome, screen?: ScreenBlocker): TraySendOutcome {
  return { ...outcome, detail: 'screen', ...(screen ? { screen } : {}) } as TraySendOutcome;
}

/* The window's answer for a send whose typing stopped after it wrote some of
   the message, which may sit in the prompt. */
function leftover(outcome: TraySendOutcome): TraySendOutcome {
  return { ...outcome, leftover: true } as TraySendOutcome;
}

describe("the writer's send queue", () => {
  const JOINED_TS_1 = {
    sendId: 'ts_1', sessionId: SESSION, agentName: 'start-work-12', pageId: REQUEST.pageId, noteCount: REQUEST.notes.length,
  };

  it('keeps a send the sidecar answers queued, and types and reports nothing', async () => {
    const terminal = new FakeTerminal();
    const { send, deliveries, joined } = sidecar({
      terminal, send: () => json(200, answer({ delivered: 'queued', reason: 'needs_you', writer_state: null })),
    });
    expect(await send(REQUEST)).toEqual(held('needs_you'));
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([]);
    expect(joined).toEqual([{ ...JOINED_TS_1, reason: 'needs_you' }]);
  });

  /* The item names what the screen showed as the sidecar held it, in the
     window's answer and in the queue, from the read the send posted. */
  it.each<[TrayHoldReason, string, ScreenBlocker]>([
    ['needs_you', 'bash-dialog', 'unrecognized'], ['needs_you', 'slash-menu', 'menu'], ['no_input_state', 'slash-menu', 'menu'],
  ])('keeps the blocker the screen showed for a send the sidecar answers queued with %s over the %s screen', async (reason, label, blocker) => {
    const shown = (await fixtureScreen(label)).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    const queuedAnswer = () => json(200, answer({ delivered: 'queued', reason, writer_state: null }));
    const h = sidecar({ terminal, send: queuedAnswer, retry: queuedAnswer });
    expect(await h.send(REQUEST)).toEqual({ ...held(reason), screen: blocker });
    expect(await h.typing.retry({ sendId: 'ts_1', pageId: 'pg_1', sessionId: SESSION, noteCount: 2, notes: [] })).toEqual({ ...held(reason), screen: blocker });
    expect(h.joined).toEqual([{ ...JOINED_TS_1, reason, screen: blocker }, { ...JOINED_TS_1, reason, screen: blocker }]);
    expect(terminal.written).toEqual([]);
  });

  /* A Codex tab at its trust step has no terminal Cowork types into. */
  it("keeps a send to a Codex tab at its trust step queued with that step's dialog", async () => {
    const { send, calls, deliveries, joined } = sidecar({
      terminal: null, trustStep: true, notes: () => json(200, { ...NOTES_LIST, writer: { ...NOTES_LIST.writer, harness: 'codex_tab' } }),
      send: () => json(200, answer({ harness: 'codex_tab', delivered: 'queued', reason: 'needs_you', writer_state: null })),
    });
    expect(await send(REQUEST)).toEqual({ ...held('needs_you'), screen: 'dialog' });
    expect(calls[0].body).toMatchObject({ screen: null });
    expect(deliveries()).toEqual([]);
    expect(joined).toEqual([{ ...JOINED_TS_1, reason: 'needs_you', screen: 'dialog' }]);
  });

  /* The page's writer changed since the read, so the read says nothing of
     the tab the send waits for. */
  it("keeps no blocker from another session's screen than the writer the sidecar answers", async () => {
    const shown = (await fixtureScreen('slash-menu')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    const other = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
    const { send, joined } = sidecar({
      terminal, notes: () => json(200, { ...NOTES_LIST, writer: { ...NOTES_LIST.writer, session_id: other } }),
      send: () => json(200, answer({ delivered: 'queued', reason: 'needs_you', writer_state: null })),
    });
    expect(await send(REQUEST)).toEqual(held('needs_you'));
    expect(joined).toEqual([{ ...JOINED_TS_1, reason: 'needs_you' }]);
  });

  it('answers unavailable, and keeps nothing, for a queued answer whose reason is no hold reason', async () => {
    const { send, joined } = sidecar({
      send: () => json(200, answer({ delivered: 'queued', reason: 'not_delivered', writer_state: null })),
    });
    expect(await send(REQUEST)).toEqual(UNAVAILABLE);
    expect(joined).toEqual([]);
  });

  /* A new send never types ahead of an older one, and waits for what the
     oldest waits for: Resume, for `stopped`. */
  it.each<[TrayHoldReason]>([
    ['unsent_text'], ['input_not_clear'], ['needs_you'], ['no_input_state'], ['writer_paused'], ['stopped'],
  ])('holds a send the sidecar answered to_type behind an older item that waits for %s, with that reason, and types nothing', async (reason) => {
    const terminal = new FakeTerminal();
    const { send, deliveries, joined } = sidecar({ terminal, waiting: reason });
    expect(await send(REQUEST)).toEqual(held(reason));
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([{ result: 'queued', reason, at: null, entered_at: null, evidence: null }]);
    expect(joined).toEqual([{ ...JOINED_TS_1, reason }]);
  });

  /* What the head waits for is what a send behind it waits for, whichever
     of the sidecar's answer and desktop main's own queue held it. */
  it.each<[string, TrayHold]>([
    ['a dialog', { reason: 'needs_you', screen: 'dialog' }],
    ['a menu', { reason: 'no_input_state', screen: 'menu' }],
    ['a key the counter lost', { reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'recent_key' }],
  ])('takes the whole hold of an older item that waits for %s', async (_name, head) => {
    const { reason, ...more } = head;
    const toType = sidecar({ waiting: head });
    expect(await toType.send(REQUEST)).toEqual({ ...held(reason), ...more });
    expect(toType.joined).toEqual([{ ...JOINED_TS_1, ...head }]);
    const asks: Array<TrayHold | null> = [null, head];
    const later = sidecar({ waiting: () => asks.shift() ?? head });
    expect(await later.send(REQUEST)).toEqual({ ...held(reason), ...more });
    expect(later.joined).toEqual([{ ...JOINED_TS_1, ...head }]);
    expect(later.terminal?.written).toEqual([]);
    const queued = sidecar({ waiting: head, send: () => json(200, answer({ delivered: 'queued', reason: 'no_input_state', writer_state: null })) });
    expect(await queued.send(REQUEST)).toEqual({ ...held(reason), ...more });
    expect(queued.joined).toEqual([{ ...JOINED_TS_1, ...head }]);
  });

  it('keeps the blocker of a send the screen held though no sidecar answered the report', async () => {
    const shown = (await fixtureScreen('slash-menu')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    const { send, joined } = sidecar({ terminal, delivery: () => json(503, {}) });
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'menu'));
    expect(joined).toEqual([{ ...JOINED_TS_1, reason: 'input_not_clear', screen: 'menu' }]);
  });

  it('keeps the screen blocker of a send the screen held', async () => {
    const shown = (await fixtureScreen('slash-menu')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    const { send, joined } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'menu'));
    expect(joined).toEqual([{ ...JOINED_TS_1, reason: 'input_not_clear', screen: 'menu' }]);
  });

  it('keeps nothing when the sidecar returns a held report as it did before the queue', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const { send, joined } = sidecar({ terminal, delivery: () => json(200, { state: 'returned', reason: 'unsent_text' }) });
    expect(await send(REQUEST)).toEqual(returned('unsent_text'));
    expect(joined).toEqual([]);
  });

  it('returns, rather than queues, a send held after Cowork\'s first key, and names the hold to the window', async () => {
    const terminal = new FakeTerminal();
    terminal.afterWrite = (count) => { if (count === 1) terminal.userKey(); };
    const { send, deliveries, joined } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(leftover(returned('input_not_clear')));
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null, after_keys: true }]);
    expect(joined).toEqual([]);
  });

  it('reports a typed send with no send_now', async () => {
    const { send, deliveries } = sidecar();
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(deliveries()).toEqual([{ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }]);
  });

  /* An older send joined the queue while this one waited its turn: this one
     waits behind it rather than type first. */
  it('holds a new send behind an item that joined while it waited its turn, and types nothing', async () => {
    const terminal = new FakeTerminal();
    const asks: Array<TrayHoldReason | null> = [null, 'input_not_clear'];
    const { send, deliveries, joined } = sidecar({ terminal, waiting: () => asks.shift() ?? 'input_not_clear' });
    expect(await send(REQUEST)).toEqual(held('input_not_clear'));
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }]);
    expect(joined).toEqual([{ ...JOINED_TS_1, reason: 'input_not_clear' }]);
  });

  /* A send the sidecar queued joins once the writer's typing in flight is
     done, so it joins behind the send that typing holds. */
  it("joins a send the sidecar queued after the writer's typing in flight, which joins first", async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    terminal.inputHold = async () => { await gate; return null; };
    let sends = 0;
    const harness = sidecar({
      terminal,
      send: () => {
        sends += 1;
        return json(200, sends === 1 ? answer() : answer({ send_id: 'ts_2', delivered: 'queued', reason: 'needs_you', writer_state: null }));
      },
    });
    const first = harness.send(REQUEST);
    await vi.waitFor(() => expect(sends).toBe(1));
    const second = harness.send(REQUEST);
    await vi.waitFor(() => expect(sends).toBe(2));
    await new Promise((done) => setTimeout(done, 0));
    expect(harness.joined).toEqual([]);
    release();
    expect(await Promise.all([first, second])).toEqual([held('unsent_text'), held('needs_you', 'ts_2')]);
    expect(harness.joined.map((joining) => joining.sendId)).toEqual(['ts_1', 'ts_2']);
  });

  /* The sidecar may hold the send queued though its answer never came, and
     the queue's next check drops it when it doesn't. */
  it.each<[string, SidecarOptions, TrayHoldReason]>([
    ["a hold report of desktop main's own checks", { terminal: (() => { const t = new FakeTerminal(); t.prompt = { kind: 'draft' }; return t; })() }, 'unsent_text'],
    ['a hold behind an older item', { waiting: 'needs_you' }, 'needs_you'],
  ])('joins the queue though no sidecar answered %s', async (_name, options, reason) => {
    const { send, joined } = sidecar({ ...options, delivery: () => json(503, {}) });
    expect(await send(REQUEST)).toEqual(held(reason));
    expect(joined).toEqual([{ ...JOINED_TS_1, reason }]);
  });

  it('joins a send the sidecar queued though that sidecar restarted after answering', async () => {
    const harness = sidecar({
      send: async () => { harness.restart(); return json(200, answer({ delivered: 'queued', reason: 'needs_you', writer_state: null })); },
    });
    expect(await harness.send(REQUEST)).toEqual(held('needs_you'));
    expect(harness.joined).toEqual([{ ...JOINED_TS_1, reason: 'needs_you' }]);
  });
});

/* A queued item's typing once the sidecar released it: the send queue
   (send-queue.ts) calls typeTray for a tray send and typeText for a text
   send, through the same checks a new send's typing runs. */
describe("a released item's typing", () => {
  function release(
    harness: ReturnType<typeof sidecar>, overrides: Partial<TraySendAnswer> = {}, sendNow = false, sendAnyway = false, screenOverKeys = false,
  ) {
    return harness.typing.typeTray({
      answer: answer(overrides), target: harness.target(), pageId: REQUEST.pageId, sendAnyway, sendNow, screenOverKeys, postedAt: CLOCK.now(),
      cancelled: () => false,
    });
  }

  function text(harness: ReturnType<typeof sidecar>, overrides: Partial<TextTyping> = {}) {
    return harness.typing.typeText({
      recordId: 'rec_0123456789abcdef0123456789abcdef', sessionId: SESSION, agentName: 'start-work-12', text: 'run the tests again',
      harness: 'claude_code', writerState: 'idle', askedSincePrompt: false, recentPrompts: [], sendAnyway: false, sendNow: false,
      screenOverKeys: false, target: harness.target(), postedAt: CLOCK.now(), cancelled: () => false, ...overrides,
    });
  }

  it('takes a fresh agent-list read before every typing, for an idle or a working answer', async () => {
    const idle = sidecar();
    expect(await release(idle)).toEqual(typedAs('typed'));
    expect(idle.agentFresh).toEqual([true]);
    const working = sidecar({ delivery: () => json(200, { state: 'next_step', reason: null }) });
    expect(await release(working, { writer_state: 'working' })).toEqual(typedAs('next_step'));
    expect(working.agentFresh).toEqual([true]);
    const textIdle = sidecar();
    expect(await text(textIdle)).toMatchObject({ kind: 'typed', state: 'typed' });
    expect(textIdle.agentFresh).toEqual([true]);
    const textWorking = sidecar();
    expect(await text(textWorking, { writerState: 'working' })).toMatchObject({ kind: 'typed', state: 'next_step' });
    expect(textWorking.agentFresh).toEqual([true]);
  });

  /* Claude Code attaches an image path only inside a bracketed paste. */
  it("types a Chat send's image path in the tab's read folder as a paste, and any other send's as keys", async () => {
    const folder = '/Users/me/.cowork/library/p1/images';
    const path = `'${folder}/0b6c.png'`;
    const chat = sidecar();
    chat.terminal!.folders = [folder];
    expect(await text(chat, { text: `look ${path} here`, pastesImagePaths: true })).toMatchObject({ kind: 'typed' });
    expect(chat.terminal!.written.join('')).toContain(`\x1b[200~${path}\x1b[201~`);
    const other = sidecar();
    other.terminal!.folders = [folder];
    expect(await text(other, { text: `look ${path} here` })).toMatchObject({ kind: 'typed' });
    expect(other.terminal!.written.join('')).not.toContain('\x1b[200~');
  });

  /* The last poll can predate a dialog that opened since, or the answer that
     closed one, so only the fresh read counts, and it holds only where the
     screen doesn't read the box clear. */
  it("holds a working writer whose fresh read shows it waiting on the user over a screen that isn't clear, whatever the last poll says", async () => {
    const answered = sidecar({
      agent: (fresh) => (fresh ? agentRead({ status: 'busy' }) : agentRead({ status: 'busy', waitingFor: 'permission prompt' })),
      delivery: () => json(200, { state: 'next_step', reason: null }),
    });
    expect(await release(answered, { writer_state: 'working' })).toEqual(typedAs('next_step'));
    expect(answered.agentFresh).toEqual([true]);
    const menu = (await fixtureScreen('slash-menu')).screen;
    const overMenu = () => {
      const terminal = new FakeTerminal();
      terminal.screenFor = () => menu;
      return sidecar({ terminal, agent: (fresh) => (fresh ? agentRead({ waitingFor: 'permission prompt' }) : agentRead()) });
    };
    const opened = overMenu();
    expect(await release(opened, { writer_state: 'working' })).toEqual({ ...held('needs_you'), screen: 'menu' });
    expect(opened.agentFresh).toEqual([true]);
    expect(opened.terminal?.written).toEqual([]);
    const textOpened = overMenu();
    expect(await text(textOpened, { writerState: 'working' })).toEqual({ kind: 'held', reason: 'needs_you', screen: 'menu' });
    expect(textOpened.terminal?.written).toEqual([]);
  });

  /* Factory's own record of the agent holds nothing by itself: a box the
     screen reads clear takes the message whether or not a turn runs. */
  it("types over a clear box though the fresh list read shows the writer waiting on the user", async () => {
    const asking = sidecar({
      agent: () => agentRead({ status: 'busy', waitingFor: 'permission prompt' }),
      delivery: () => json(200, { state: 'next_step', reason: null }),
    });
    expect(await release(asking, { writer_state: 'working' })).toEqual(typedAs('next_step'));
    expect(asking.terminal?.written.at(-1)).toBe('\r');
    const textAsking = sidecar({ agent: () => agentRead({ waitingFor: 'permission prompt' }) });
    expect(await text(textAsking)).toMatchObject({ kind: 'typed', state: 'typed' });
  });

  /* Over a dialog the screen check would hold the send anyway; the list's
     waitingFor names it needs_you there, with what the screen shows. */
  it.each([['bash-dialog'], ['ask-dialog']])("holds as needs_you a send whose fresh list read waits on the user over the %s screen", async (label) => {
    const shown = (await fixtureScreen(label)).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    const asking = sidecar({ terminal, agent: () => agentRead({ waitingFor: 'permission prompt' }) });
    expect(await release(asking)).toEqual({ ...held('needs_you'), screen: 'unrecognized' });
    expect(terminal.written).toEqual([]);
  });

  it('tells the queue it writes only once its checks passed, and never for a typing its checks hold', async () => {
    let writes = 0;
    const typed = sidecar();
    expect(await typed.typing.typeTray({
      answer: answer(), target: typed.target(), pageId: REQUEST.pageId, sendAnyway: false, sendNow: false, screenOverKeys: false, postedAt: CLOCK.now(),
      cancelled: () => false, writing: () => { writes += 1; },
    })).toEqual(typedAs('typed'));
    expect(writes).toBe(1);
    const menu = (await fixtureScreen('slash-menu')).screen;
    const blocked = new FakeTerminal();
    blocked.screenFor = () => menu;
    const asked = sidecar({ terminal: blocked, agent: () => agentRead({ waitingFor: 'permission prompt' }) });
    expect(await asked.typing.typeTray({
      answer: answer({ writer_state: 'working' }), target: asked.target(), pageId: REQUEST.pageId, sendAnyway: false, sendNow: false,
      screenOverKeys: false, postedAt: CLOCK.now(), cancelled: () => false, writing: () => { writes += 1; },
    })).toEqual({ ...held('needs_you'), screen: 'menu' });
    expect(writes).toBe(1);
  });

  /* Send now types whatever the writer's turn, so the list's busy read for
     a writer the hooks read idle holds nothing. Over a box the screen reads
     clear, neither the busy read nor the list's waitingFor holds anything;
     over a screen that isn't clear, the busy read holds a release that
     isn't a Send now, and waitingFor holds every one. */
  it("types through a busy list read or the list's waitingFor over a clear box, and holds for them over a menu", async () => {
    /* A clear box under a footer with no idle sign, so the screen can't
       tell the turn. */
    const quiet = (written: readonly string[]) => interruptedScreen(NO_IDLE_SIGN_FOOTERS[1][1], boxText(written));
    const menu = (await fixtureScreen('slash-menu')).screen;
    const harness = (read: ClaudeAgentRead, screenFor: (written: readonly string[]) => ScreenSnapshot) => {
      const terminal = new FakeTerminal();
      terminal.screenFor = screenFor;
      return sidecar({ terminal, agent: () => read });
    };
    const busy = agentRead({ status: 'busy' });
    expect(await release(harness(busy, quiet), { writer_state: 'idle' })).toMatchObject({ kind: 'typed' });
    expect(await text(harness(busy, quiet))).toMatchObject({ kind: 'typed' });
    expect(await release(harness(busy, quiet), { writer_state: 'idle' }, true)).toMatchObject({ kind: 'typed' });
    expect(await text(harness(busy, quiet), { sendNow: true })).toMatchObject({ kind: 'typed' });
    expect(await release(harness(busy, () => menu), { writer_state: 'idle' })).toEqual({ ...held('no_input_state'), screen: 'menu' });
    expect(await text(harness(busy, () => menu))).toEqual({ kind: 'held', reason: 'no_input_state', screen: 'menu' });
    const asking = harness(agentRead({ waitingFor: 'permission prompt' }), quiet);
    expect(await release(asking, { writer_state: 'idle' }, true)).toMatchObject({ kind: 'typed' });
    const askingOverMenu = harness(agentRead({ waitingFor: 'permission prompt' }), () => menu);
    expect(await release(askingOverMenu, { writer_state: 'idle' }, true)).toEqual({ ...held('needs_you'), screen: 'menu' });
    expect(askingOverMenu.terminal?.written).toEqual([]);
  });

  /* A busy list over the sidecar's idle answer, over a clear box, types as
     a writer that works: the screen alone no longer says the writer is
     idle where it can't tell the turn. */
  it('types over a clear box a send whose list reads busy what the sidecar answered idle, as working', async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => interruptedScreen(NO_IDLE_SIGN_FOOTERS[1][1], boxText(written));
    const busy = sidecar({ terminal, agent: () => agentRead({ status: 'busy' }) });
    expect(await release(busy, { writer_state: 'idle' })).toEqual(typedAs('next_step'));
    expect(terminal.written.at(-1)).toBe('\r');
    expect(terminal.contexts.map((context) => context.screenIdleClear)).toEqual([false]);
    /* The user's Send now skips the list's hold, and not what the list says
       of the turn. */
    const sendNow = new FakeTerminal();
    sendNow.screenFor = terminal.screenFor;
    expect(await release(sidecar({ terminal: sendNow, agent: () => agentRead({ status: 'busy' }) }), { writer_state: 'idle' }, true)).toEqual(typedAs('next_step'));
    expect(sendNow.contexts.map((context) => context.screenIdleClear)).toEqual([false]);
    /* The same screen with the list idle reads the writer idle. */
    const idleTerminal = new FakeTerminal();
    idleTerminal.screenFor = terminal.screenFor;
    expect(await release(sidecar({ terminal: idleTerminal, agent: () => agentRead() }), { writer_state: 'idle' })).toEqual(typedAs('typed'));
    expect(idleTerminal.contexts.map((context) => context.screenIdleClear)).toEqual([true]);
  });

  /* The sidecar answered idle for a turn the hooks missed, and stores the
     message as one that waits for the writer's next step only when the
     report says so. */
  describe('a message typed into a turn only desktop main read', () => {
    const running = (written: readonly string[]) => transcriptScreen(['❯ send 1', '', '✶ Tinkering… (2s · ↓ 10 tokens)'], boxText(written));
    const quiet = (written: readonly string[]) => interruptedScreen(NO_IDLE_SIGN_FOOTERS[1][1], boxText(written));
    const over = (screenFor: (written: readonly string[]) => ScreenSnapshot, status: 'busy' | 'idle', options: SidecarOptions = {}) => {
      const terminal = new FakeTerminal();
      terminal.screenFor = screenFor;
      return sidecar({ ...options, terminal, agent: () => agentRead({ status }) });
    };
    const plain = { result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null };

    it.each<[string, (written: readonly string[]) => ScreenSnapshot, 'busy' | 'idle']>([
      ["the agent list reads busy where the screen can't tell the turn", quiet, 'busy'],
      ['the screen reads working while the list reads idle', running, 'idle'],
      ['both read', running, 'busy'],
    ])('reports the writer working, and answers next_step, where %s', async (_name, screenFor, status) => {
      const tray = over(screenFor, status);
      expect(await release(tray, { writer_state: 'idle' })).toEqual(typedAs('next_step'));
      expect(tray.deliveries()).toEqual([{ ...plain, writer_state: 'working' }]);
      const sendNow = over(screenFor, status);
      expect(await release(sendNow, { writer_state: 'idle' }, true)).toEqual(typedAs('next_step'));
      expect(sendNow.deliveries()).toEqual([{ ...plain, writer_state: 'working', send_now: true }]);
      expect(await text(over(screenFor, status))).toEqual({ kind: 'typed', state: 'next_step', enteredAt: ENTERED, writerState: 'working' });
    });

    /* No hook of the tab's would hold Cowork's Enter off a permission dialog
       that the running turn opens. */
    it.each<[string, (written: readonly string[]) => ScreenSnapshot, 'busy' | 'idle']>([
      ["the agent list reads busy where the screen can't tell the turn", quiet, 'busy'],
      ['the screen reads working while the list reads idle', running, 'idle'],
    ])('holds the message before its first key in a Claude Code tab with no hook since its launch, where %s', async (_name, screenFor, status) => {
      const hookless = (options: SidecarOptions = {}) => {
        const rig = over(screenFor, status, options);
        rig.terminal!.hooked = false;
        return rig;
      };
      const tray = hookless();
      expect(await release(tray, { writer_state: 'idle' })).toEqual(held('no_input_state'));
      expect(tray.deliveries()).toEqual([{ result: 'queued', reason: 'no_input_state', at: null, entered_at: null, evidence: null }]);
      expect(tray.terminal?.written).toEqual([]);
      const words = hookless();
      expect(await text(words)).toEqual({ kind: 'held', reason: 'no_input_state' });
      expect(words.terminal?.written).toEqual([]);
      /* The user's Send now types into the turn. */
      expect(await release(hookless(), { writer_state: 'idle' }, true)).toEqual(typedAs('next_step'));
      expect(await text(hookless(), { sendNow: true })).toMatchObject({ kind: 'typed', state: 'next_step' });
      /* So does Send anyway, after the user's draft. */
      const anyway = hookless();
      anyway.terminal!.prompt = { kind: 'draft' };
      expect(await text(anyway, { sendAnyway: true })).toMatchObject({ kind: 'typed', state: 'next_step' });
      /* The sidecar answers `working` only where hooks reach it, though none
         reached desktop main. */
      const known = hookless({ delivery: () => json(200, { state: 'next_step', reason: null }) });
      expect(await release(known, { writer_state: 'working' })).toEqual(typedAs('next_step'));
    });

    it('types into the same tab once its turn is idle, and names what holds it otherwise', async () => {
      const idle = over(quiet, 'idle');
      idle.terminal!.hooked = false;
      expect(await release(idle, { writer_state: 'idle' })).toEqual(typedAs('typed'));
      const draft = over(running, 'busy');
      Object.assign(draft.terminal!, { hooked: false, prompt: { kind: 'draft' } });
      expect(await release(draft, { writer_state: 'idle' })).toEqual(held('unsent_text'));
    });

    it('answers next_step from its own reads when no sidecar answers the report', async () => {
      expect(await release(over(running, 'idle', { delivery: () => json(503, {}) }), { writer_state: 'idle' })).toEqual(typedAs('next_step'));
    });

    it('leaves the writer state out where the sidecar knew of the turn, and where no turn runs', async () => {
      const known = over(running, 'busy', { delivery: () => json(200, { state: 'next_step', reason: null }) });
      expect(await release(known, { writer_state: 'working' })).toEqual(typedAs('next_step'));
      expect(known.deliveries()).toEqual([plain]);
      expect(await text(over(running, 'busy'), { writerState: 'working' })).toEqual({ kind: 'typed', state: 'next_step', enteredAt: ENTERED });
      const idle = over(quiet, 'idle');
      expect(await release(idle, { writer_state: 'idle' })).toEqual(typedAs('typed'));
      expect(idle.deliveries()).toEqual([plain]);
    });

    it("reads a Codex tab's turn from its screen", async () => {
      const working = (await codexFixtureScreen('main-120x40.ansi#working-empty')).screen;
      const terminal = new FakeTerminal();
      terminal.harness = 'codex_tab';
      terminal.screenFor = (written) => (codexPastedText(written) ? codexComposerShowing(working, codexPastedText(written)) : working);
      /* Codex's hooks never reach the counter. */
      terminal.hooked = false;
      const codex = sidecar({ terminal });
      expect(await release(codex, { harness: 'codex_tab', writer_state: 'idle' })).toEqual(typedAs('next_step'));
      expect(codex.deliveries()).toEqual([{ ...plain, writer_state: 'working' }]);
    });
  });

  /* The user's Send now on an input_not_clear hold (send-queue.ts's
     send_now_over_keys): the screen answers for the key log's cause while
     the fresh list read shows the writer idle, once no key came in the tab
     for KEY_ECHO_MS before the mark. Its written report carries no
     send_now. */
  describe('Send now on a hold of the key log', () => {
    const UP = '\x1b[A';

    /* A tab whose prompt log and key age are the real counter's, on a
       monotonic clock the test moves, with the agent list's fresh read
       `read`. */
    function overKeys(read: ClaudeAgentRead | null) {
      let at = 0;
      const counter = createRedirectCounter({
        fetch: vi.fn(async () => Response.json({ recorded: true })),
        origin: () => ORIGIN, headers: () => ({}), now: () => new Date(AT), monotonicNow: () => at, timeoutMs: 1_000,
      });
      const terminal = new FakeTerminal();
      terminal.promptInput = (context) => {
        terminal.contexts.push(context);
        return counter.promptInput(SESSION, { ...context, permissionMode: null });
      };
      terminal.keyAge = () => counter.keyAgeMs(SESSION);
      return { ...sidecar({ terminal, agent: () => read }), counter, terminal, wait: (ms: number) => { at += ms; } };
    }

    it('types over an Up 6 s old on a clear screen with the writer idle, and reports written with no send_now', async () => {
      const h = overKeys(agentRead());
      await h.counter.input(SESSION, UP, { typedByCowork: false });
      h.wait(6_000);
      expect(await release(h)).toEqual(held('input_not_clear', 'ts_1', 'recalled'));
      expect(await release(h, {}, false, false, true)).toEqual(typedAs('typed'));
      expect(h.terminal.contexts.map((context) => context.screenOverKeys)).toEqual([false, true]);
      expect(h.deliveries().at(-1)).toEqual({ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null });
      const typed = overKeys(agentRead());
      await typed.counter.input(SESSION, UP, { typedByCowork: false });
      typed.wait(6_000);
      expect(await text(typed, { screenOverKeys: true })).toMatchObject({ kind: 'typed', state: 'typed' });
    });

    /* The dialog that holds another session's message, which the user denied
       with Esc: Claude Code sends no hook after that key. */
    it.each<[string, ClaudeAgentRead | null, unknown]>([
      ['waits for nothing', agentRead(), typedAs('typed')],
      ['still waits on the dialog', agentRead({ waitingFor: 'permission prompt' }), held('input_not_clear', 'ts_1', 'dialog')],
    ])("after a dialog that only a reminder reported, types once the fresh list says that the writer %s", async (_name, read, outcome) => {
      const h = overKeys(read);
      h.counter.claudeHook(SESSION, {
        event: 'Notification', notificationType: 'permission_prompt', source: null, reason: null, via: null, toolName: null, toolUseId: null,
        toolCall: null, agentId: null, startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false,
      });
      await h.counter.input(SESSION, '\x1b', { typedByCowork: false });
      h.wait(6_000);
      expect(await release(h)).toEqual(outcome);
    });

    /* A key under KEY_ECHO_MS old keeps Send now off on the held item, as
       the screen's answer waits that long after it; from KEY_ECHO_MS on the
       item offers Send now, and the click types. */
    it('holds over a key that came 1 s before the mark, with recent_key', async () => {
      const h = overKeys(agentRead());
      await h.counter.input(SESSION, UP, { typedByCowork: false });
      h.wait(1_000);
      expect(await release(h, {}, false, false, true)).toEqual(held('input_not_clear', 'ts_1', 'recalled', 'recent_key'));
      expect(h.terminal.written).toEqual([]);
    });

    it.each<[number, SendNowOff | undefined]>([
      [KEY_ECHO_MS - 1, 'recent_key'],
      [KEY_ECHO_MS, undefined],
    ])('gives a hold on a key %i ms old recent_key or nothing', async (age, off) => {
      const h = overKeys(agentRead());
      await h.counter.input(SESSION, UP, { typedByCowork: false });
      h.wait(age);
      expect(await release(h)).toEqual(held('input_not_clear', 'ts_1', 'recalled', off));
      expect(await release(h, {}, false, false, true)).toEqual(off ? held('input_not_clear', 'ts_1', 'recalled', off) : typedAs('typed'));
    });

    /* The sidecar answers the writer working, so the busy row holds no
       release on its own. A list read that doesn't read the writer idle
       keeps Send now off on the held item, since Send now's typing holds
       there. */
    it.each<[string, ClaudeAgentRead | null, SendNowOff | undefined]>([
      ['shows the writer busy', agentRead({ status: 'busy' }), 'writer_busy'],
      ['gives nothing', null, 'writer_busy'],
    ])('holds over an old Up while the fresh list read %s', async (_name, read, off) => {
      const h = overKeys(read);
      await h.counter.input(SESSION, UP, { typedByCowork: false });
      h.wait(6_000);
      expect(await release(h, { writer_state: 'working' }, false, false, true)).toEqual(held('input_not_clear', 'ts_1', 'recalled', off));
      expect(h.terminal.contexts.map((context) => context.screenOverKeys)).toEqual([false]);
      expect(h.terminal.written).toEqual([]);
    });
  });

  /* A drain took the item: no key before the cancel, and no Enter after
     it. */
  it('types nothing once a drain cancelled the item, and presses no Enter when the cancel comes during the typing', async () => {
    const before = sidecar();
    expect(await before.typing.typeTray({
      answer: answer(), target: before.target(), pageId: REQUEST.pageId, sendAnyway: false, sendNow: false, screenOverKeys: false, postedAt: CLOCK.now(), cancelled: () => true,
    })).toEqual(held('no_input_state'));
    expect(before.terminal?.written).toEqual([]);
    const terminal = new FakeTerminal();
    let cancelled = false;
    terminal.afterWrite = (count) => { if (count === 1) cancelled = true; };
    const during = sidecar({ terminal });
    const outcome = await during.typing.typeTray({
      answer: answer(), target: during.target(), pageId: REQUEST.pageId, sendAnyway: false, sendNow: false, screenOverKeys: false, postedAt: CLOCK.now(),
      cancelled: () => cancelled,
    });
    expect(outcome).toMatchObject({ kind: 'returned', reason: 'input_not_clear' });
    expect(terminal.written).not.toContain('\r');
  });

  /* A quit stopped the typing before Enter: the sidecar's quit receipt
     returns the send with `restarted`, so nothing reports it. An Enter that
     went in still reports written. */
  it('reports nothing for a typing that the quit cut short before Enter, and still reports an Enter that went in', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const quitting = sidecar({ terminal, quitting: () => true });
    expect(await release(quitting)).toEqual(UNAVAILABLE);
    expect(quitting.deliveries()).toEqual([]);
    expect(await text(sidecar({ terminal: null, quitting: () => true }))).toEqual({ kind: 'not_typed' });
    const typed = sidecar({ quitting: () => true });
    expect(await release(typed)).toEqual(typedAs('typed'));
    expect(typed.deliveries()).toEqual([{ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }]);
  });

  it("marks Send now's written report with send_now, and only Send now's", async () => {
    const now = sidecar();
    expect(await release(now, {}, true)).toEqual(typedAs('typed'));
    expect(now.deliveries()).toEqual([{ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null, send_now: true }]);
    const check = sidecar();
    expect(await release(check)).toEqual(typedAs('typed'));
    expect(check.deliveries()).toEqual([{ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }]);
  });

  it('holds a released tray send before any key without joining the queue again', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const harness = sidecar({ terminal });
    expect(await release(harness)).toEqual(held('unsent_text'));
    expect(harness.joined).toEqual([]);
    expect(await release(harness, {}, false, true)).toEqual(typedAs('typed'));
  });

  it("types a text send's text as one typed part, and reports nothing to the tray", async () => {
    const harness = sidecar();
    expect(await text(harness)).toEqual({ kind: 'typed', state: 'typed', enteredAt: ENTERED });
    expect(harness.terminal?.written).toEqual(['run the tests again', '\r']);
    expect(harness.calls).toEqual([]);
  });

  it('holds a text send for a draft, after it for Send anyway, and with the blocker the screen shows', async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    const harness = sidecar({ terminal });
    expect(await text(harness)).toEqual({ kind: 'held', reason: 'unsent_text' });
    expect(terminal.written).toEqual([]);
    expect(await text(harness, { sendAnyway: true })).toMatchObject({ kind: 'typed' });
    const menu = (await fixtureScreen('slash-menu')).screen;
    const blocked = new FakeTerminal();
    blocked.screenFor = () => menu;
    expect(await text(sidecar({ terminal: blocked }))).toEqual({ kind: 'held', reason: 'input_not_clear', screen: 'menu' });
  });

  /* A tab whose box holds `draft` before Cowork's words, and the prompt the
     counter reads as the user's draft, for Send anyway; '' draws the box
     empty. */
  function over(draft: string): FakeTerminal {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    terminal.screenFor = (written) => inputScreen(`${draft}${boxText(written)}`);
    return terminal;
  }

  /* Send anyway types on the draft's line, where Claude Code's task pill
     can't take the focus, so the message keeps its leading white space
     there: " and the outro" after "see the intro" submits "see the intro
     and the outro". Over an empty box it goes nowhere (terminal-typing.ts). */
  it("keeps a Send anyway's leading blank after the user's draft, and drops it over an empty box", async () => {
    const drafted = over('see the intro');
    expect(await text(sidecar({ terminal: drafted }), { text: ' and the outro', sendAnyway: true })).toMatchObject({ kind: 'typed' });
    expect(drafted.written).toEqual([' and the outro', '\r']);
    const empty = over('');
    expect(await text(sidecar({ terminal: empty }), { text: ' and the outro', sendAnyway: true })).toMatchObject({ kind: 'typed' });
    expect(empty.written).toEqual(['and the outro', '\r']);
  });

  /* The restore watch reads the message as Cowork writes it: after the
     draft its first line holds no letter or digit, so the screen can't find
     it and no watch arms, and over an empty box it arms with the first
     words. */
  it("keeps the leading line breaks of a tray message's first part after the user's draft, and drops them over an empty box", async () => {
    const parts: TraySendAnswer['parts'] = [{ kind: 'typed', text: '\r\n\nNotes on the intro (ts_1):' }, { kind: 'pasted', text: 'the intro' }];
    /* The restore watch armed by Cowork's first write, if any. */
    const armedAtFirstWrite = (terminal: FakeTerminal) => {
      let armed: { arm: RestoreArm } | undefined;
      terminal.afterWrite = () => { armed ??= terminal.restoreWatches.get('ts_1'); };
      return () => armed?.arm;
    };
    const drafted = over('see the intro');
    const draftedArm = armedAtFirstWrite(drafted);
    expect(await release(sidecar({ terminal: drafted }), { parts }, false, true)).toEqual(typedAs('typed'));
    expect(drafted.written).toEqual(['\n\nNotes on the intro (ts_1):', `${PASTE_START}the intro${PASTE_END}`, '\r']);
    expect(draftedArm()).toBeUndefined();
    const empty = over('');
    const emptyArm = armedAtFirstWrite(empty);
    expect(await release(sidecar({ terminal: empty }), { parts }, false, true)).toEqual(typedAs('typed'));
    expect(empty.written).toEqual(['Notes on the intro (ts_1):', `${PASTE_START}the intro${PASTE_END}`, '\r']);
    expect(emptyArm()).toEqual({
      id: 'ts_1', message: screenMessage([{ kind: 'typed', text: 'Notes on the intro (ts_1):' }, { kind: 'pasted', text: 'the intro' }]),
    });
  });

  /* A draft under an ask holds as unsent text, not as the ask, so the
     queue offers Send anyway. */
  it.each<[string, (terminal: FakeTerminal) => void, ClaudeAgentRead | null, 'unsent_text' | 'writer_paused']>([
    ["the user's draft sits in the box while the agent list shows the writer waiting on the user", (terminal) => {
      terminal.screenFor = () => inputScreen('my draft');
      terminal.prompt = { kind: 'draft' };
    }, agentRead({ waitingFor: 'permission prompt' }), 'unsent_text'],
    ['factory-m0 holds the input', (terminal) => { terminal.held = 'writer_paused'; }, null, 'writer_paused'],
  ])('holds a text send while %s', async (_name, arrange, read, reason) => {
    const terminal = new FakeTerminal();
    arrange(terminal);
    expect(await text(sidecar({ terminal, agent: () => read }))).toEqual({ kind: 'held', reason });
    expect(terminal.written).toEqual([]);
  });

  it('says tab_gone for a text send whose terminal is gone, and not_typed for a tab of another harness', async () => {
    expect(await text(sidecar({ terminal: null }))).toEqual({ kind: 'tab_gone' });
    const terminal = new FakeTerminal();
    terminal.harness = 'codex_tab';
    expect(await text(sidecar({ terminal }))).toEqual({ kind: 'not_typed' });
    expect(terminal.written).toEqual([]);
  });

  /* The writer may have taken the text before its terminal ended, so the
     item is never kept for Resume, which would type it again. */
  it.each<[string, (terminal: FakeTerminal) => (count: number) => void, TextTypingResult]>([
    ['its Enter went in with no receipt', (terminal) => (count) => {
      if (count === 2) {
        terminal.receipt = 'unknown';
        terminal.live = false;
      }
    }, { kind: 'stopped', leftover: false }],
    ["Cowork's words went in and Enter found no terminal", (terminal) => (count) => {
      if (count === 1) terminal.live = false;
    }, { kind: 'stopped', leftover: true }],
  ])('says stopped, not tab_gone, for a text send whose terminal ended after %s', async (_name, ending, result) => {
    const terminal = new FakeTerminal();
    terminal.afterWrite = ending(terminal);
    expect(await text(sidecar({ terminal }))).toEqual(result);
    expect(terminal.written[0]).toBe('run the tests again');
  });

  it("says stopped, with words maybe left, for a text send the user's key stopped after Cowork's first key", async () => {
    const terminal = new FakeTerminal();
    terminal.afterWrite = (count) => { if (count === 1) terminal.userKey(); };
    expect(await text(sidecar({ terminal }), { text: 'first line\nsecond line' })).toEqual({ kind: 'stopped', leftover: true });
    expect(terminal.written).not.toContain('\r');
  });

  it('never types a command, though the queue refuses one first', async () => {
    const harness = sidecar();
    expect(await text(harness, { text: '/clear' })).toEqual({ kind: 'not_typed' });
    expect(harness.terminal?.written).toEqual([]);
  });

  /* A Codex tab's screens are Codex 0.178.0's own (codex-screens.json):
     the recorded idle composer until Cowork's paste, then that composer
     showing the paste, unless a test draws another. */
  describe('a Codex tab', () => {
    async function codex(after: (written: readonly string[]) => ScreenSnapshot | null = () => null, label = 'main-120x40.ansi#idle-empty') {
      const idle = (await codexFixtureScreen(label)).screen;
      const terminal = new FakeTerminal();
      terminal.harness = 'codex_tab';
      terminal.screenFor = (written) => {
        const pasted = codexPastedText(written);
        return pasted ? after(written) ?? codexComposerShowing(idle, pasted) : idle;
      };
      return terminal;
    }

    it("types a released tray send and a text send as one paste, by Codex's screen and no agent list", async () => {
      const tray = sidecar({ terminal: await codex() });
      expect(await release(tray, { harness: 'codex_tab' })).toEqual(typedAs('typed'));
      expect(tray.terminal?.written).toEqual([`${PASTE_START}Notes on the intro (ts_1):the intro${PASTE_END}`, '\r']);
      expect(tray.terminal?.screenReads.length).toBeGreaterThan(0);
      expect(tray.agentReads).toEqual([]);
      const typed = sidecar({ terminal: await codex() });
      expect(await text(typed, { harness: 'codex_tab' })).toEqual({ kind: 'typed', state: 'typed', enteredAt: ENTERED });
      expect(typed.terminal?.written).toEqual([`${PASTE_START}run the tests again${PASTE_END}`, '\r']);
      expect(typed.terminal?.contexts).toEqual([]);
      expect(typed.agentReads).toEqual([]);
    });

    it.each<[string, string, TextTypingResult]>([
      ["the user's draft", 'main-120x40.ansi#draft', { kind: 'held', reason: 'unsent_text' }],
      ["a command's approval", 'main-120x40.ansi#exec-approval', { kind: 'held', reason: 'input_not_clear', screen: 'dialog' }],
      ["an MCP tool's approval", 'main-120x40.ansi#mcp-approval', { kind: 'held', reason: 'input_not_clear', screen: 'dialog' }],
      ['the model menu', 'main-120x40.ansi#model-menu', { kind: 'held', reason: 'input_not_clear', screen: 'menu' }],
      ['the slash command list', 'main-120x40.ansi#slash-popup', { kind: 'held', reason: 'input_not_clear', screen: 'menu' }],
      ['the slash command list over the usage warning', 'usage-120x40.ansi#notice-slash-popup', { kind: 'held', reason: 'input_not_clear', screen: 'menu' }],
      ['shell mode', 'main-120x40.ansi#shell-mode', { kind: 'held', reason: 'input_not_clear', screen: 'mode' }],
      ['the trust prompt', 'trust-120x40.ansi#trust-prompt', { kind: 'held', reason: 'input_not_clear', screen: 'unrecognized' }],
    ])('holds a text send for %s, typing nothing', async (_name, label, held) => {
      const shown = (await codexFixtureScreen(label)).screen;
      const terminal = await codex();
      terminal.screenFor = () => shown;
      expect(await text(sidecar({ terminal }), { harness: 'codex_tab' })).toEqual(held);
      expect(terminal.written).toEqual([]);
    });

    it('holds a text send for a paused writer', async () => {
      const terminal = await codex();
      terminal.held = 'writer_paused';
      expect(await text(sidecar({ terminal }), { harness: 'codex_tab' })).toEqual({ kind: 'held', reason: 'writer_paused' });
      expect(terminal.written).toEqual([]);
    });

    it('types into a Codex tab mid-turn, whose message joins the running turn', async () => {
      const working = (await codexFixtureScreen('main-120x40.ansi#working-empty')).screen;
      const terminal = await codex();
      terminal.screenFor = (written) => (codexPastedText(written) ? codexComposerShowing(working, codexPastedText(written)) : working);
      const typed = sidecar({ terminal, delivery: () => json(200, { state: 'next_step', reason: null }) });
      expect(await release(typed, { harness: 'codex_tab', writer_state: 'working' })).toEqual(typedAs('next_step'));
      expect(terminal.written.at(-1)).toBe('\r');
    });

    it("types under the usage warning Codex shows over its composer, idle and mid-turn, as no menu", async () => {
      const idle = await codex(undefined, 'usage-120x40.ansi#notice-done');
      expect(await release(sidecar({ terminal: idle }), { harness: 'codex_tab' })).toEqual(typedAs('typed'));
      expect(idle.written).toEqual([`${PASTE_START}Notes on the intro (ts_1):the intro${PASTE_END}`, '\r']);
      const working = await codex(undefined, 'usage-80x24.ansi#notice-working');
      const typed = sidecar({ terminal: working, delivery: () => json(200, { state: 'next_step', reason: null }) });
      expect(await release(typed, { harness: 'codex_tab', writer_state: 'working' })).toEqual(typedAs('next_step'));
      expect(working.written.at(-1)).toBe('\r');
    });

    it("presses no Enter when an approval opened over Cowork's paste, and says its words may sit in the composer", async () => {
      const approval = (await codexFixtureScreen('main-120x40.ansi#exec-approval')).screen;
      const terminal = await codex(() => approval);
      expect(await release(sidecar({ terminal }), { harness: 'codex_tab' }))
        .toMatchObject({ kind: 'returned', reason: 'input_not_clear', detail: 'screen', screen: 'dialog', leftover: true });
      expect(terminal.written).not.toContain('\r');
    });

    it('says tab_gone once the Codex tab is gone', async () => {
      expect(await text(sidecar({ terminal: null }), { harness: 'codex_tab' })).toEqual({ kind: 'tab_gone' });
    });

    /* As codex-screens.json's permissions recording: the command, Enter, the
       composer clear and idle again, then the approval's line and Enter. */
    const COMMAND = '/permissions :workspace --approval-policy=on-request --reviewer=user ';

    it('switches a tab that started ask-first to its after-approval setting before the approval’s line, once', async () => {
      const terminal = await codex();
      terminal.planGo = COMMAND;
      expect(await text(sidecar({ terminal }), { harness: 'codex_tab', text: PLAN_APPROVED_LINE, planGo: true }))
        .toEqual({ kind: 'typed', state: 'typed', enteredAt: ENTERED });
      expect(terminal.written).toEqual([`${PASTE_START}${COMMAND}${PASTE_END}`, '\r', `${PASTE_START}${PLAN_APPROVED_LINE}${PASTE_END}`, '\r']);
      expect(terminal.planGo).toBeNull();
      const again = await codex();
      expect(await text(sidecar({ terminal: again }), { harness: 'codex_tab', text: PLAN_APPROVED_LINE, planGo: true }))
        .toEqual({ kind: 'typed', state: 'typed', enteredAt: ENTERED });
      expect(again.written).toEqual([`${PASTE_START}${PLAN_APPROVED_LINE}${PASTE_END}`, '\r']);
    });

    it('types no command with Keep planning’s line, and none into a Claude Code tab', async () => {
      const terminal = await codex();
      terminal.planGo = COMMAND;
      expect(await text(sidecar({ terminal }), { harness: 'codex_tab', text: KEEP_PLANNING_LINE }))
        .toEqual({ kind: 'typed', state: 'typed', enteredAt: ENTERED });
      expect(terminal.written).toEqual([`${PASTE_START}${KEEP_PLANNING_LINE}${PASTE_END}`, '\r']);
      expect(terminal.planGo).toBe(COMMAND);
      const claude = new FakeTerminal();
      claude.planGo = COMMAND;
      expect(await text(sidecar({ terminal: claude }), { text: PLAN_APPROVED_LINE, planGo: true })).toMatchObject({ kind: 'typed' });
      expect(claude.written.join('')).not.toContain('/permissions');
    });

    /* Codex keeps a command it refuses, as under an administrator's rule, in
       its composer, so the line waits as for any text there. */
    it('holds the approval’s line while the composer still shows the command, and types the command only once', async () => {
      const idle = (await codexFixtureScreen('main-120x40.ansi#idle-empty')).screen;
      const terminal = await codex();
      terminal.planGo = COMMAND;
      terminal.screenFor = (written) => {
        const pasted = codexPastedText(written) || (written.length > 0 ? COMMAND : '');
        return pasted ? codexComposerShowing(idle, pasted) : idle;
      };
      expect(await text(sidecar({ terminal }), { harness: 'codex_tab', text: PLAN_APPROVED_LINE, planGo: true }))
        .toEqual({ kind: 'held', reason: 'input_not_clear' });
      expect(terminal.written).toEqual([`${PASTE_START}${COMMAND}${PASTE_END}`, '\r']);
      expect(terminal.planGo).toBeNull();
      expect(await text(sidecar({ terminal }), { harness: 'codex_tab', text: PLAN_APPROVED_LINE, planGo: true }))
        .toEqual({ kind: 'held', reason: 'unsent_text' });
      expect(terminal.written).toHaveLength(2);
    });
  });
});

/* What a queued item's release check reads of its tab's screen. */
describe("a release check's screen read", () => {
  /* A trust, permission or question prompt replaces the input box, which
     the screen check reads as no box at all, not as its `dialog` blocker. */
  it.each([['trust-dialog'], ['bash-dialog'], ['ask-dialog']])('says a dialog shows for the %s screen, and that the input is not clear', async (label) => {
    const shown = (await fixtureScreen(label)).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    expect(await sidecar({ terminal }).typing.screen(SESSION)).toMatchObject({ dialog: true, clear: false });
  });

  /* Claude Code's rewind list takes the box's place too, but the user opened
     it: nothing there waits for an answer. */
  it.each(['rewind-list', 'p349-rewind-list'])('says no dialog shows for the %s screen, whose blocker is unrecognized', async (label) => {
    const shown = (await fixtureScreen(label)).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    expect(await sidecar({ terminal }).typing.screen(SESSION)).toMatchObject({ dialog: false, clear: false, blocker: 'unrecognized' });
  });

  it('says an empty input reads clear with no dialog, and a menu blocks it', async () => {
    expect(await sidecar().typing.screen(SESSION)).toEqual({
      turn: { session_id: SESSION, turn: 'idle', box: 'clear' }, dialog: false, clear: true, boxText: false, toolWaits: false, blocker: null, unread: null,
    });
    const menu = (await fixtureScreen('slash-menu')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => menu;
    expect(await sidecar({ terminal }).typing.screen(SESSION)).toMatchObject({ dialog: false, clear: false, blocker: 'menu' });
  });

  /* Text in the box, which may be a line Down recalled, keeps Send now off
     on an input_not_clear hold. */
  it('says a box that shows text reads not clear, with text in the box and no blocker', async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = () => inputScreen('my draft');
    expect(await sidecar({ terminal }).typing.screen(SESSION)).toMatchObject({
      turn: { session_id: SESSION, turn: null, box: 'text' }, dialog: false, clear: false, boxText: true, toolWaits: false, blocker: null,
    });
  });

  /* The queue logs an unread screen once per item, so the read itself logs
     nothing. */
  it("answers why the screen couldn't be read, and logs nothing", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const terminal = new FakeTerminal();
      terminal.screenFor = () => null;
      terminal.unread = 'no_mirror';
      expect(await sidecar({ terminal }).typing.screen(SESSION)).toMatchObject({ clear: false, blocker: 'no_mirror', unread: 'no_mirror' });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

/* The send queue (send-queue.ts) over this file's typing and terminal, as
   launch-wiring.ts builds it, so a released item reaches the terminal
   through the real typing. The queue's sidecar answers each release and each
   `queued` record write as the test sets them, and one clock runs both the
   typing's waits and the queue's checks as the test moves it on. */
describe('the send queue over this typing', () => {
  function queueOver(options: Pick<SidecarOptions, 'send' | 'delivery' | 'agent'> = {}) {
    let at = 0;
    let timers: Array<{ readonly at: number; readonly run: () => void }> = [];
    let writtenAt: number | null = null;
    const harness = sidecar({
      ...options,
      clock: { now: () => at, sleep: async (ms) => { at += ms; } },
      delivery: (delivery, sendId) => {
        if (delivery.result === 'written') writtenAt = at;
        return options.delivery ? options.delivery(delivery, sendId) : json(200, { state: 'typed', reason: null });
      },
    });
    const routes = {
      release: answer({ delivered: 'queued', reason: 'needs_you', writer_state: null }),
      record: { delivered: 'queued', reason: 'needs_you', writerState: null } as Pick<RecordAnswer, 'delivered' | 'reason' | 'writerState'>,
    };
    const records: SendRecordWrite[] = [];
    const outcomes: TraySendOutcome[] = [];
    /* Whether the writer's tab offers Resume once its process ended. */
    const exit = { resumable: false };
    const answered = <T,>(value: T): SidecarAnswer<T> => ({ kind: 'answered', value, target: harness.target() });
    const queueSidecar: SendQueueSidecar = {
      release: async () => answered(routes.release),
      deliver: async () => answered<TraySendState>('returned'),
      editNotes: async () => answered<TraySendState>('queued'),
      writeRecord: async (_recordId, body) => {
        records.push(body);
        const open = body.state === 'queued';
        return answered<RecordAnswer>({
          state: body.state, reason: open ? routes.record.reason : body.reason, agentName: 'start-work-12', text: null, harness: 'claude_code',
          delivered: open ? routes.record.delivered : null, writerState: open ? routes.record.writerState : null,
          askedSincePrompt: false, recentPrompts: [],
        });
      },
      takeRecord: async () => answered<SendRecordState>('removed'),
      resolveRecord: async () => answered<SendRecordState>('resolved'),
      queuedSends: async () => answered({ traySends: [], records: [], returned: [] }),
      recordWords: async () => answered(null),
    };
    const queue = createSendQueue({
      sidecar: queueSidecar,
      storeSidecar: () => queueSidecar,
      typing: {
        screen: harness.typing.screen,
        typeText: harness.typing.typeText,
        typeTray: async (release) => {
          const outcome = await harness.typing.typeTray(release);
          outcomes.push(outcome);
          return outcome;
        },
      },
      terminal: () => (harness.terminal?.running() ? harness.terminal : null),
      typesFixedLine: () => {},
      comesBack: () => exit.resumable,
      trustStep: () => false,
      readAgent: async () => null,
      clock: {
        now: () => at,
        wall: () => new Date(ENTERED),
        after: (ms, run) => {
          const timer = { at: at + ms, run };
          timers.push(timer);
          return () => { timers = timers.filter((pending) => pending !== timer); };
        },
      },
      scope: () => 'account:org',
      newRecordId: () => `rec_${'1'.padStart(32, '0')}`,
      newAttemptId: () => `ra_${'1'.padStart(32, '0')}`,
      push: () => {},
    });
    /* Lets the queue's checks and the typing they start run. */
    async function settle(): Promise<void> {
      for (let i = 0; i < 50; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
    }
    /* Moves the clock to the queue's next release check and runs it. */
    async function nextCheck(): Promise<void> {
      await settle();
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      timers = timers.filter((timer) => timer !== next);
      at = Math.max(at, next.at);
      next.run();
      await settle();
    }
    return { harness, queue, routes, records, outcomes, exit, settle, nextCheck, now: () => at, writtenAt: () => writtenAt };
  }

  /* A tray send held for the writer's open ask waits in the queue, and the
     first check after the user answers the ask types it into the writer,
     which works on. */
  it.each([false, true])('types once after the ask closes, including a recovered thread handoff (lost=%s)', async lost => {
    let calls = 0;
    const over = queueOver({
      send: () => {
        calls++;
        if (lost && calls === 1) throw new Error('Queue response lost');
        if (lost && calls > 2) return json(200, answer({ delivered: 'already_dispatched', writer_state: null, parts: [] }));
        return json(200, answer({ delivered: 'queued', reason: 'needs_you', writer_state: null }));
      },
      delivery: (delivery) => json(200, { state: delivery.result === 'written' ? 'next_step' : 'returned', reason: delivery.reason }),
    });
    const { harness, queue, routes } = over;
    expect(await harness.send(lost ? reply : REQUEST)).toEqual(held('needs_you'));
    queue.join(harness.joined[0], queue.fence());
    if (lost) {
      expect(await harness.send(reply)).toEqual({ kind: 'already_dispatched', sendId: 'ts_1' });
      expect(harness.joined).toHaveLength(1);
    }
    /* Two checks while the ask is open keep the item and type nothing. */
    await over.nextCheck();
    await over.nextCheck();
    expect(queue.snapshot().queues[0].items).toEqual([expect.objectContaining({ id: 'ts_1', reason: 'needs_you' })]);
    expect(harness.terminal?.written).toEqual([]);
    const answeredAt = over.now();
    routes.release = answer({ writer_state: 'working' });
    await over.nextCheck();
    await vi.waitFor(() => expect(over.outcomes).toEqual([typedAs('next_step')]));
    expect(harness.terminal?.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\r']);
    expect(harness.deliveries()).toEqual([{ result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }]);
    expect(over.writtenAt()! - answeredAt).toBeLessThanOrEqual(2_000);
    expect(queue.snapshot().queues).toEqual([]);
  });

  /* The agent list's last poll was taken while the prompt was still open,
     and the next poll is seconds away: one fresh read lets the first check
     after the answer type the send. */
  it("types within 2 s of the answer though the list's last poll still shows the answered prompt", async () => {
    const over = queueOver({
      send: () => json(200, answer({ delivered: 'queued', reason: 'needs_you', writer_state: null })),
      delivery: (delivery) => json(200, { state: delivery.result === 'written' ? 'next_step' : 'returned', reason: delivery.reason }),
      agent: (fresh) => (fresh ? agentRead({ status: 'busy' }) : agentRead({ status: 'busy', waitingFor: 'permission prompt' })),
    });
    const { harness, queue, routes } = over;
    expect(await harness.send(REQUEST)).toEqual(held('needs_you'));
    queue.join(harness.joined[0], queue.fence());
    await over.nextCheck();
    const answeredAt = over.now();
    routes.release = answer({ writer_state: 'working' });
    await over.nextCheck();
    await vi.waitFor(() => expect(over.outcomes).toEqual([typedAs('next_step')]));
    expect(over.writtenAt()! - answeredAt).toBeLessThanOrEqual(2_000);
    expect(harness.agentFresh.slice(-1)).toEqual([true]);
    expect(queue.snapshot().queues).toEqual([]);
  });

  it("types only a queued text send's edited text once the sidecar releases it", async () => {
    const over = queueOver();
    const { harness, queue, routes, records } = over;
    const sent = await queue.type({ sessionId: SESSION, box: 'chat_view', text: 'run the tests again' });
    expect(sent).toMatchObject({ kind: 'queued', reason: 'needs_you' });
    const id = sent.kind === 'queued' ? sent.id : '';
    expect(await queue.act({ action: 'edit_text', id, text: 'run only the unit tests' })).toEqual({ kind: 'edited' });
    await over.settle();
    expect(harness.terminal?.written).toEqual([]);
    routes.record = { delivered: 'to_type', reason: null, writerState: 'idle' };
    await over.nextCheck();
    await vi.waitFor(() => expect(records.at(-1)).toMatchObject({ state: 'written' }));
    expect(harness.terminal?.written).toEqual(['run only the unit tests', '\r']);
    /* Every write after the first, the release check's included, carries the
       edited text. */
    expect(records.filter((write) => write.state === 'queued').map((write) => write.text))
      .toEqual(['run the tests again', 'run only the unit tests', 'run only the unit tests', 'run only the unit tests']);
    expect(queue.snapshot()).toMatchObject({ queues: [], returned: [] });
  });

  /* The writer may have taken the text before the host ended, so Resume
     must not type it again: the record closes, and the words go back to
     their box, as for a typing stopped after Cowork's first key. */
  it("gives a queued text back, and never types it again after Resume, when its Enter went in with no receipt as the terminal ended", async () => {
    const over = queueOver();
    const { harness, queue, routes, records } = over;
    const terminal = harness.terminal!;
    const sent = await queue.type({ sessionId: SESSION, box: 'dock', text: 'run the tests again' });
    const id = sent.kind === 'queued' ? sent.id : '';
    terminal.afterWrite = (count) => {
      if (count !== 2) return;
      terminal.receipt = 'unknown';
      terminal.live = false;
      over.exit.resumable = true;
    };
    routes.record = { delivered: 'to_type', reason: null, writerState: 'idle' };
    await over.nextCheck();
    await vi.waitFor(() => expect(records.at(-1)).toMatchObject({ state: 'removed', reason: 'not_delivered', text: null }));
    expect(queue.snapshot()).toMatchObject({ queues: [], returned: [{ id, text: 'run the tests again', cause: 'not_delivered' }] });
    await queue.agentEnded(SESSION, true);
    /* Resume runs the terminal again. */
    terminal.receipt = RECEIPT;
    terminal.live = true;
    await over.settle();
    expect(terminal.written).toEqual(['run the tests again', '\r']);
    expect(queue.snapshot().queues).toEqual([]);
  });
});

describe("the screen check on a Claude Code writer's screen", () => {
  const HELD = [{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }];
  /* A hold after Cowork's first key names its reason, and `after_keys` has
     the sidecar return the send rather than queue it. */
  const AFTER_KEYS = [{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null, after_keys: true }];

  it("reads the screen for the writer's turn before the send, then before it types, before the second write and before Enter", async () => {
    const { send, terminal } = sidecar();
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal?.screenReads.slice(0, 4)).toEqual([0, 0, 1, 2]);
    /* Any later read is the take-back window's, after Enter. */
    expect(terminal?.screenReads.slice(4).every((count) => count === 3)).toBe(true);
  });

  it.each<[string, ScreenBlocker]>([
    ['auto-teach-dialog', 'dialog'], ['bash-dialog', 'unrecognized'], ['teammate-dialog', 'unrecognized'], ['slash-menu', 'menu'],
    ['shell-mode', 'mode'], ['esc-again-hint', 'esc_hint'], ['rewind-list', 'unrecognized'], ['agents-view', 'menu'],
    ['agents-view-draft', 'menu'], ['history-search', 'menu'], ['team-focused', 'menu'],
  ])(
    'holds a send whose counter reads clear while the screen shows %s, with the detail screen and the blocker %s',
    async (label, blocker) => {
      const shown = (await fixtureScreen(label)).screen;
      const terminal = new FakeTerminal();
      terminal.screenFor = () => shown;
      const { send, deliveries } = sidecar({ terminal });
      for (const sendAnyway of [false, true]) {
        expect(await send({ ...REQUEST, sendAnyway, confirmedSessionId: SESSION })).toEqual(screened(held('input_not_clear'), blocker));
      }
      expect(terminal.written).toEqual([]);
      expect(deliveries()).toEqual([...HELD, ...HELD]);
    },
  );

  it('holds a send while the screen shows words in the input that the counter missed, unless the user picked Send anyway', async () => {
    const draft = (await fixtureScreen('running-esc-esc-draft')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => (written.length > 0 ? boxed(draft, `${readInputArea(draft)!.text} ${boxText(written)}`) : draft);
    const { send } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear')));
    expect(terminal.written).toEqual([]);
    /* The screen shows a turn running, which the sidecar's idle answer
       missed. */
    expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(typedAs('next_step'));
    expect(terminal.written.at(-1)).toBe('\r');
  });

  it("types after the user's draft for Send anyway when the screen shows the draft and nothing that blocks", async () => {
    const draft = (await fixtureScreen('draft')).screen;
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    terminal.screenFor = (written) => (written.length > 0 ? boxed(draft, `${readInputArea(draft)!.text} ${boxText(written)}`) : draft);
    const { send } = sidecar({ terminal });
    expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(typedAs('typed'));
  });

  /* A box taller than the screen hides its glyph row, which may be shell
     mode's, so Send anyway types only after a draft whose glyph shows. */
  it('holds Send anyway after a draft in a box taller than the screen', async () => {
    const tall = (await fixtureScreen('tall-100x24-5-before-enter')).screen;
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    terminal.screenFor = () => tall;
    const { send } = sidecar({ terminal });
    expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(screened(held('input_not_clear')));
    expect(terminal.written).toEqual([]);
  });

  /* The counter's input_not_clear carries the blocker the screen shows too,
     so the queue keeps Send now off while it shows. */
  it("keeps the counter's own reasons first: unsent_text for its draft, and input_not_clear with its cause and the screen's blocker", async () => {
    const dialog = (await fixtureScreen('bash-dialog')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => dialog;
    terminal.prompt = { kind: 'draft' };
    const { send, joined } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(held('unsent_text'));
    terminal.prompt = { kind: 'not_clear', cause: 'menu' };
    /* A permission dialog takes the input box's place. */
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear', 'ts_1', 'menu', 'writer_busy'), 'unrecognized'));
    expect(joined.at(-1)).toMatchObject({ reason: 'input_not_clear', screen: 'unrecognized', cause: 'menu' });
  });

  /* A box that shows text, which no blocker names, adds no screen detail;
     Send now stays off, since the text may be a line Down recalled. */
  it("keeps the counter's input_not_clear with its cause and box_text on a box that shows text", async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = () => inputScreen('my draft');
    terminal.prompt = { kind: 'not_clear', cause: 'recalled' };
    const { send, joined } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(held('input_not_clear', 'ts_1', 'recalled', 'box_text'));
    expect(joined).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'box_text' })]);
    expect(joined[0]).not.toHaveProperty('screen');
  });

  /* A text send the queue types gives the queue the same detail. */
  it("gives a text send's input_not_clear hold box_text on a box that shows text", async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = () => inputScreen('my draft');
    terminal.prompt = { kind: 'not_clear', cause: 'recalled' };
    const harness = sidecar({ terminal, agent: () => agentRead() });
    expect(await harness.typing.typeText({
      recordId: 'rec_0123456789abcdef0123456789abcdef', sessionId: SESSION, agentName: 'start-work-12', text: 'run the tests again',
      harness: 'claude_code', writerState: 'idle', askedSincePrompt: false, recentPrompts: [], sendAnyway: false, sendNow: false,
      screenOverKeys: false, target: harness.target(), postedAt: CLOCK.now(), cancelled: () => false,
    })).toEqual({ kind: 'held', reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'box_text' });
    expect(terminal.written).toEqual([]);
  });

  /* A turn the screen reads working keeps Send now off on the held item,
     though the agent list's fresh read shows the writer idle. */
  it("gives the counter's input_not_clear writer_busy on a screen whose turn reads working", async () => {
    const running = (await fixtureScreen('running-empty')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => running;
    terminal.prompt = { kind: 'not_clear', cause: 'recalled' };
    const { send, joined } = sidecar({ terminal, agent: () => agentRead() });
    expect(await send(REQUEST)).toEqual(held('input_not_clear', 'ts_1', 'recalled', 'writer_busy'));
    expect(joined).toEqual([expect.objectContaining({ reason: 'input_not_clear', cause: 'recalled', sendNowOff: 'writer_busy' })]);
  });

  it('holds a send when the screen could not be read, and logs that with no text', async () => {
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const events = (spy: typeof log) => spy.mock.calls.map(([line]) => (JSON.parse(String(line)) as Record<string, unknown>).event);
    try {
      const terminal = new FakeTerminal();
      terminal.screenFor = () => null;
      const { send } = sidecar({ terminal });
      expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'unread'));
      expect(terminal.written).toEqual([]);
      /* Read twice for the turn and twice before typing, each pair a retry. */
      expect(terminal.screenReads).toEqual([0, 0, 0, 0]);
      expect(events(warn)).toEqual(['factory_tray_screen_unread_timeout', 'factory_tray_screen_unread_timeout']);
      expect(events(log)).toEqual(['factory_tray_input_not_clear_screen_unread']);
    } finally {
      log.mockRestore();
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  /* Only a timeout passes; a host with no mirror, one whose mirror dropped
     and one that is gone stay so, so a second read can't help. */
  it.each<[Exclude<ScreenUnread, 'timeout'>]>([['no_mirror'], ['mirror_dropped'], ['host_gone']])(
    'holds a send whose screen reads %s with that reason, read once each time, and logs it', async (reason) => {
      vi.stubEnv('LOG_LEVEL', 'INFO');
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const events = (spy: typeof log) => spy.mock.calls.map(([line]) => (JSON.parse(String(line)) as Record<string, unknown>).event);
      try {
        const terminal = new FakeTerminal();
        terminal.screenFor = () => null;
        terminal.unread = reason;
        const { send } = sidecar({ terminal });
        expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), reason));
        expect(terminal.screenReads).toEqual([0, 0]);
        expect(events(warn)).toEqual([`factory_tray_screen_unread_${reason}`, `factory_tray_screen_unread_${reason}`]);
        expect(events(log)).toEqual([`factory_tray_input_not_clear_screen_${reason}`]);
      } finally {
        log.mockRestore();
        warn.mockRestore();
        vi.unstubAllEnvs();
      }
    },
  );

  /* Round 13's c-blocktyping1 (restore-watch-replay.test.ts's header), from
     Cowork's first write of its next message, 1.9 s after the Enter of the
     last one, whose user hook sleeps 3 s and then blocks it: every chunk's
     screen with its time since that write, as the pty host's mirror drew
     it. The recorder typed the next message as Cowork types it. */
  function recordedTimeline(name: string, mark: string, spanMs: number): Promise<Array<{ readonly at: number; readonly screen: ScreenSnapshot }>> {
    const dir = join(__dirname, '__fixtures__', 'restore-watch');
    const session = (JSON.parse(readFileSync(join(dir, 'recordings-r13.json'), 'utf8')) as {
      sessions: Array<{ name: string; cols: number; rows: number; marks: Array<{ label: string; t_ms: number }> }>;
    }).sessions.find((recorded) => recorded.name === name)!;
    const from = session.marks.find((recorded) => recorded.label === mark)!.t_ms;
    const raw = gunzipSync(readFileSync(join(dir, `${name}.bin.gz`)));
    const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
    const out: Array<{ at: number; screen: ScreenSnapshot }> = [];
    return (async () => {
      for (let i = 0; i + 12 <= raw.length;) {
        const at = Number(raw.readBigUInt64LE(i)) / 1_000 - from;
        const length = raw.readUInt32LE(i + 8);
        if (at > spanMs) break;
        await new Promise<void>((resolve) => terminal.write(raw.subarray(i + 12, i + 12 + length), resolve));
        out.push({ at, screen: snapshotOf(terminal) });
        i += 12 + length;
      }
      terminal.dispose();
      return out;
    })();
  }

  it('waits for the "running UserPromptSubmit hooks" row to clear before it types, and holds the send when the box then holds the blocked message (c-blocktyping1)', async () => {
    const timeline = await recordedTimeline('r13-c-blocktyping1-120x32', 'tB-arm', 2_500);
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    const reads: number[] = [];
    terminal.screenFor = () => {
      reads.push(at);
      return timeline.filter((frame) => frame.at <= at).at(-1)!.screen;
    };
    const { send } = sidecar({ terminal, clock, send: () => json(200, answer({ parts: TRAY_PARTS })) });
    const outcome = await send(REQUEST);
    expect(outcome).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
    expect(terminal.written).toEqual([]);
    /* It read on past the row's clearing, about 1.1 s in, within its 2 s wait. */
    expect(Math.max(...reads)).toBeGreaterThan(1_000);
    expect(Math.max(...reads)).toBeLessThanOrEqual(2_100);
  });

  /* The agent list's read can wait for its next poll, so it can take longer
     than the hooks row's whole wait. */
  describe('the hooks row after a slow agent-list read', () => {
    const HOOKS = transcriptScreen(['❯ earlier prompt', '', '✻ Proofing… (running UserPromptSubmit hooks… 1/2 · 0s)'], '');

    /* A writer whose agent read takes 2.5 s, and whose hooks row shows from
       the first read after it until `clearsAfter` ms past that read. */
    function slowAgent(clearsAfter: number) {
      let at = 0;
      const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
      const terminal = new FakeTerminal();
      const reads: number[] = [];
      let firstRead: number | undefined;
      terminal.screenFor = (written) => {
        /* The first read is the screen turn's, before the send. */
        if (terminal.screenReads.length === 1) return inputScreen('');
        firstRead ??= at;
        reads.push(at - firstRead);
        return at - firstRead < clearsAfter ? HOOKS : inputScreen(boxText(written));
      };
      const harness = sidecar({ terminal, clock, agent: () => { at += 2_500; return null; } });
      return { ...harness, terminal, reads, firstRead: () => firstRead, now: () => at };
    }

    it('waits up to 2 s from its first read, and types once the row clears 1 s in', async () => {
      const { send, terminal, firstRead } = slowAgent(1_000);
      expect(await send(REQUEST)).toEqual(typedAs('typed'));
      expect(firstRead()).toBe(2_500);
      expect(terminal.written.at(-1)).toBe('\r');
    });

    /* The mark comes after the agent list's read and before the hooks
       row's wait, so a key's age on the screen read counts that wait. */
    it("tells the prompt how long before its read the input mark came, the hooks row's wait included", async () => {
      const { send, terminal, firstRead, now } = slowAgent(1_000);
      let askedAt: number | null = null;
      const ask = terminal.promptInput.bind(terminal);
      terminal.promptInput = (context) => {
        askedAt = now();
        return ask(context);
      };
      expect(await send(REQUEST)).toEqual(typedAs('typed'));
      /* The mark came as the wait began, at its first read. */
      const sinceMark = (askedAt ?? NaN) - (firstRead() ?? NaN);
      expect(sinceMark).toBeGreaterThan(1_000);
      expect(terminal.contexts.map((context) => context.sinceMarkMs)).toEqual([sinceMark]);
    });

    it('holds the send with the blocker prompt_hooks when the row still shows 2 s after its first read', async () => {
      const { send, terminal, reads } = slowAgent(Infinity);
      expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'prompt_hooks'));
      expect(terminal.written).toEqual([]);
      expect(Math.max(...reads)).toBe(2_000);
    });
  });

  it("stops with no Enter, and holds as input_not_clear, when the user's own prompt a hook blocked lands in the box after Cowork's words", async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => inputScreen(`${boxText(written)}${written.length >= 2 ? 'run the tests again' : ''}`, 120);
    const { send } = sidecar({ terminal, send: () => json(200, answer({ parts: TRAY_PARTS })) });
    expect(await send(REQUEST)).toMatchObject({ kind: 'returned', reason: 'input_not_clear', leftover: true });
    expect(terminal.written).not.toContain('\r');
    expect(terminal.written).toHaveLength(2);
  });

  it("asks a vim launch's screen for insert mode", async () => {
    const terminal = new FakeTerminal();
    terminal.mode = 'vim';
    const normal = (await fixtureScreen('vim-normal-empty')).screen;
    terminal.screenFor = () => normal;
    const { send } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'insert_unseen'));
    const insert = (await fixtureScreen('vim-insert-empty')).screen;
    terminal.screenFor = (written) => (written.length > 0 ? boxed(insert, boxText(written)) : insert);
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
  });

  it('reads the screen again while it shows no typed words yet, and presses Enter once it does', async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    const typedAt: number[] = [];
    terminal.afterWrite = (count) => { if (count === 2) typedAt.push(at); };
    terminal.screenFor = (written) => inputScreen(written.length === 2 && at >= typedAt[0] + 400 ? boxText(written) : '');
    const { send } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal.written.at(-1)).toBe('\r');
    expect(terminal.screenReads.filter((count) => count === 2).length).toBeGreaterThan(2);
  });

  /* Claude Code may draw a long paste or typed run a moment after the pty
     takes it, so before Enter the box can show only the start of the
     message. Enter waits until the box shows all of it. */
  it('presses no Enter while the box shows only a start of the message, and holds the send when the rest never shows within a second', async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    let pastedAt = Number.NaN;
    terminal.afterWrite = (count) => { if (count === 2) pastedAt = at; };
    terminal.screenFor = (written) => inputScreen(boxText(written.slice(0, 1)));
    const { send, deliveries } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'))));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~']);
    expect(deliveries()).toEqual(AFTER_KEYS);
    expect(at - pastedAt).toBeGreaterThanOrEqual(1_000);
    expect(at - pastedAt).toBeLessThan(1_500);
  });

  it('presses Enter once the box shows the rest of the message within the wait', async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    let pastedAt = Number.NaN;
    let enteredAt = Number.NaN;
    terminal.afterWrite = (count) => {
      if (count === 2) pastedAt = at;
      if (terminal.written.at(-1) === '\r') enteredAt = at;
    };
    terminal.screenFor = (written) => inputScreen(boxText(at >= pastedAt + 400 ? written : written.slice(0, 1)));
    const { send } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal.written.at(-1)).toBe('\r');
    expect(enteredAt - pastedAt).toBeGreaterThanOrEqual(400);
    expect(enteredAt - pastedAt).toBeLessThan(1_000);
  });

  it('presses no Enter when the typed words never show within a second, and holds the send with the detail screen', async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    terminal.screenFor = () => inputScreen('');
    const { send, deliveries } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'))));
    expect(terminal.written).not.toContain('\r');
    expect(deliveries()).toEqual(AFTER_KEYS);
    expect(at).toBeGreaterThanOrEqual(1_000);
    expect(at).toBeLessThan(1_500);
  });

  it('stops at once, with no Enter, when a dialog draws over the typed words', async () => {
    const dialog = (await fixtureScreen('dialog-over-typed')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => (written.length === 2 ? dialog : inputScreen(''));
    const { send } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'), 'unrecognized')));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~']);
    expect(terminal.screenReads).toEqual([0, 0, 1, 2]);
  });

  it('stops before the second write when a menu opened after the first', async () => {
    const menu = (await fixtureScreen('slash-menu')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => (written.length === 1 ? menu : inputScreen(''));
    const { send } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'), 'menu')));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):']);
  });

  it('gives the detail to a send the screen held that waits, and to none the sidecar returned for another reason', async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = () => null;
    const tabGone = sidecar({ terminal, delivery: () => json(200, { state: 'returned', reason: 'tab_gone' }) });
    expect(await tabGone.send(REQUEST)).toEqual(returned('tab_gone'));
    /* No sidecar answered the hold: the send joins the queue all the same,
       with what held it. */
    const down = sidecar({ terminal, delivery: () => json(503, {}) });
    expect(await down.send(REQUEST)).toEqual(screened(held('input_not_clear'), 'unread'));
  });

  /* A working writer's screen with Responsive mode on, whose footer shows
     "enter to interrupt and send" once the box holds words. */
  const responsive = (input: string) => {
    const box = transcriptScreen(['✶ Tinkering… (9s)', ''], input);
    if (input === '') return box;
    return { ...box, rows: [...box.rows.slice(0, -1), [{ text: '  enter to interrupt and send · ctrl+x then enter to queue', dim: false }]] };
  };

  /* Responsive mode's hint under a draft: Enter there would stop the
     writer's turn to send the box, the user's draft included. */
  it("holds Send anyway at Responsive mode's interrupting Enter, before typing or before Enter, and says when words may be left", async () => {
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    terminal.screenFor = () => responsive('my draft');
    const { send, deliveries } = sidecar({ terminal });
    expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(screened(held('input_not_clear'), 'interrupting_enter'));
    expect(terminal.written).toEqual([]);
    /* The hint shows once the words are in, as when the writer's turn
       started while the send typed: no Enter, and no key that would erase
       the user's draft with Cowork's words. */
    terminal.screenFor = (written) => (written.length === 2 ? responsive('my draft Notes') : transcriptScreen([], written.length > 0 ? 'my draft Notes' : 'my draft'));
    expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(leftover(screened(returned('input_not_clear'), 'interrupting_enter')));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~']);
    expect(deliveries()).toEqual([...HELD, ...AFTER_KEYS]);
  });

  /* With Responsive mode on, a working writer's empty box shows no hint, so
     a plain send starts typing, and the hint draws once Cowork's words are
     in: before the next write, or before Enter for a message of one part.
     The user's next Enter there would stop the writer's turn and submit
     them, so Cowork takes them back out with Ctrl+U. */
  it.each<[string, TraySendAnswer['parts']]>([
    ['before its second write', answer().parts],
    ['before Enter', [{ kind: 'typed', text: 'Notes on the intro (ts_1):' }]],
  ])("takes a plain send's words back out when Responsive mode's interrupting Enter stops it %s, and says none stayed", async (_name, parts) => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    let shown = '';
    terminal.afterWrite = () => { shown = terminal.written.at(-1) === '\x15' ? afterCtrlU(shown) : boxText(terminal.written); };
    terminal.screenFor = () => responsive(shown);
    const { send, deliveries } = sidecar({ terminal, clock, send: () => json(200, answer({ writer_state: 'working', parts })) });
    expect(await send(REQUEST)).toEqual(screened(returned('input_not_clear'), 'interrupting_enter'));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x15']);
    expect(shown).toBe('');
    expect(deliveries()).toEqual(AFTER_KEYS);
  });

  /* The agent list's waitingFor holds nothing over a clear box, and the
     interrupting Enter still takes Cowork's words back out. */
  it("takes a send's words back out at Responsive mode's interrupting Enter though the agent list shows the writer waiting on the user", async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    let shown = '';
    terminal.afterWrite = () => { shown = terminal.written.at(-1) === '\x15' ? afterCtrlU(shown) : boxText(terminal.written); };
    terminal.screenFor = () => responsive(shown);
    const { send, deliveries } = sidecar({
      terminal, clock, agent: () => agentRead({ status: 'busy', waitingFor: 'permission prompt' }), send: () => json(200, answer({ writer_state: 'working' })),
    });
    expect(await send(REQUEST)).toEqual(screened(returned('input_not_clear'), 'interrupting_enter'));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x15']);
    expect(shown).toBe('');
    expect(deliveries()).toEqual(AFTER_KEYS);
  });

  it("presses nothing at Responsive mode's interrupting Enter after the user's key, and says Cowork's words may be left", async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => {
      if (written.length === 0) return responsive('');
      terminal.userKey();
      return responsive(boxText(written));
    };
    const { send } = sidecar({ terminal, clock, send: () => json(200, answer({ writer_state: 'working' })) });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'), 'interrupting_enter')));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):']);
  });

  /* A Codex tab's composer stands for its prompt: the queue's checks read
     text there as text in the box. */
  it("reads a Codex tab's composer for the queue's checks: clear when empty, and text with no blocker when it shows words", async () => {
    const idle = (await codexFixtureScreen('main-120x40.ansi#idle-empty')).screen;
    const terminal = new FakeTerminal();
    terminal.harness = 'codex_tab';
    terminal.screenFor = () => idle;
    const { typing } = sidecar({ terminal });
    expect(await typing.screen(SESSION)).toMatchObject({ turn: { session_id: SESSION, turn: 'idle', box: 'clear' }, clear: true, boxText: false, blocker: null });
    terminal.screenFor = () => codexComposerShowing(idle, 'my draft');
    expect(await typing.screen(SESSION)).toMatchObject({
      turn: { session_id: SESSION, turn: 'idle', box: 'text' }, clear: false, boxText: true, blocker: null, dialog: false,
    });
  });

  /* A Codex tab's screen gives the send its turn from Codex's own state. */
  it("reads a Codex writer's turn from its screen for the send, and types the paste", async () => {
    const idle = (await codexFixtureScreen('main-120x40.ansi#idle-empty')).screen;
    const terminal = new FakeTerminal();
    terminal.harness = 'codex_tab';
    terminal.screenFor = (written) => (codexPastedText(written) ? codexComposerShowing(idle, codexPastedText(written)) : idle);
    const codexWriter = { ...NOTES_LIST, writer: { ...NOTES_LIST.writer, harness: 'codex_tab' } };
    const { send, agentReads, calls } = sidecar({
      terminal, send: () => json(200, answer({ harness: 'codex_tab' })), notes: () => json(200, codexWriter),
    });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect((calls[0].body as Record<string, unknown>).screen).toEqual({ session_id: SESSION, turn: 'idle', box: 'clear' });
    expect(terminal.written.at(-1)).toBe('\r');
    expect(agentReads).toEqual([]);
  });

  /* The checks key on the harness the tab runs, so an answer that names
     another can't turn them off. */
  it.each<[TypingHarness, TypingHarness]>([
    ['claude_code', 'codex_tab'],
    ['codex_tab', 'claude_code'],
  ])("types nothing, returns the notes as not_delivered and logs why, for a %s tab the sidecar's answer names %s", async (tab, named) => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const terminal = new FakeTerminal();
      terminal.harness = tab;
      const { send, deliveries, agentReads } = sidecar({ terminal, send: () => json(200, answer({ harness: named })) });
      expect(await send(REQUEST)).toEqual(returned('not_delivered'));
      expect(terminal.written).toEqual([]);
      expect(agentReads).toEqual([]);
      expect(deliveries()).toEqual([{ result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }]);
      expect(log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)).toEqual([
        expect.objectContaining({ logger: 'main.factory.tray-send', log_level: 'WARNING', event: 'factory_tray_harness_mismatch' }),
      ]);
    } finally {
      log.mockRestore();
    }
  });
});

/* A fresh read of the writer from Claude Code's agent list. */
function agentRead(overrides: Partial<ClaudeAgentRead> = {}): ClaudeAgentRead {
  return { seq: 4, at: AT, turnIndex: 2, harnessSessionId: 'h-1', status: 'idle', waitingFor: null, ...overrides };
}

describe("Claude Code's agent list, read afresh before typing", () => {
  /* The list holds only where the screen doesn't read the box clear, and a
     busy row only while the screen, read after the list, reads the turn
     working or can't tell. */
  it.each<[string, ClaudeAgentRead, TraySendAnswer['writer_state'], string, 'needs_you' | 'no_input_state', ScreenBlocker]>([
    ['a row that waits on a permission prompt, over the dialog', agentRead({ waitingFor: 'permission prompt' }), 'idle', 'bash-dialog', 'needs_you', 'unrecognized'],
    ['a busy row that waits on the user, over a menu', agentRead({ status: 'busy', waitingFor: 'permission prompt' }), 'working', 'slash-menu', 'needs_you', 'menu'],
    ['a busy row for a writer the sidecar answered idle, over a menu', agentRead({ status: 'busy' }), 'idle', 'slash-menu', 'no_input_state', 'menu'],
  ])('holds the send for %s, and types nothing', async (_name, read, writerState, label, reason, blocker) => {
    const terminal = new FakeTerminal();
    const shown = (await fixtureScreen(label)).screen;
    terminal.screenFor = () => shown;
    const { send, deliveries, agentReads, joined } = sidecar({
      terminal, agent: () => read, send: () => json(200, answer({ writer_state: writerState })),
    });
    expect(await send(REQUEST)).toEqual({ ...held(reason), screen: blocker });
    expect(agentReads).toEqual([SESSION]);
    expect(terminal.written).toEqual([]);
    expect(terminal.screenReads).toEqual([0, 0]);
    expect(deliveries()).toEqual([{ result: 'queued', reason, at: null, entered_at: null, evidence: null }]);
    expect(joined).toEqual([expect.objectContaining({ sendId: 'ts_1', sessionId: SESSION, reason, screen: blocker })]);
  });

  /* A box that shows, is empty and nothing covers takes the message
     whatever the list says, whether or not a turn runs. */
  const working = (written: readonly string[]) => transcriptScreen(['❯ send 1', '', '✶ Tinkering… (2s · ↓ 10 tokens)'], boxText(written));
  const quiet = (written: readonly string[]) => interruptedScreen(NO_IDLE_SIGN_FOOTERS[1][1], boxText(written));
  it.each<[string, ClaudeAgentRead | null, TraySendAnswer['writer_state'], ((written: readonly string[]) => ScreenSnapshot) | null]>([
    ['no row in time', null, 'idle', null],
    ['an idle row', agentRead(), 'idle', null],
    ['a busy row for a writer the sidecar answered working', agentRead({ status: 'busy' }), 'working', null],
    ['a busy row for a writer the sidecar answered idle, whose screen reads idle', agentRead({ status: 'busy' }), 'idle', null],
    ['a row that waits on a permission prompt, over a clear box', agentRead({ waitingFor: 'permission prompt' }), 'idle', null],
    ['a busy row that waits on the user, over a clear box with the turn working', agentRead({ status: 'busy', waitingFor: 'permission prompt' }), 'working', working],
    ['a busy row for a writer the sidecar answered idle, over a clear box with the turn working', agentRead({ status: 'busy' }), 'idle', working],
    ["a busy row for a writer the sidecar answered idle, over a clear box whose screen can't tell the turn", agentRead({ status: 'busy' }), 'idle', quiet],
  ])('leaves the send to the hooks and the screen for %s', async (_name, read, writerState, screenFor) => {
    const terminal = new FakeTerminal();
    if (screenFor) terminal.screenFor = screenFor;
    const { send } = sidecar({ terminal, agent: () => read, send: () => json(200, answer({ writer_state: writerState })) });
    expect(await send(REQUEST)).toMatchObject({ kind: 'typed' });
    expect(terminal.written.at(-1)).toBe('\r');
  });

  /* Sends from two pages one writer owns: the sidecar answers both before
     the first types, so both say the writer is idle, and the list reads busy
     after the first Enter. */
  describe('sends that wait behind another to the same writer', () => {
    const RUNNING_ROW = '✶ Tinkering… (2s · ↓ 10 tokens)';

    /* A writer that reads busy when `busy` says so, as the agent list and
       the screen show it, whose first send waits in its checks until the
       others have their answers and wait behind it. */
    async function queuedSends(texts: readonly string[], busy: (written: readonly string[]) => boolean, hooked = true) {
      const terminal = new FakeTerminal();
      terminal.hooked = hooked;
      let release!: () => void;
      const gate = new Promise<void>((done) => { release = done; });
      let holdAsks = 0;
      terminal.inputHold = async () => {
        holdAsks += 1;
        if (holdAsks === 1) await gate;
        return null;
      };
      terminal.screenFor = (written) => (busy(written)
        ? transcriptScreen(['❯ send 1', '', RUNNING_ROW], boxText(written)) : inputScreen(boxText(written)));
      let sends = 0;
      const harness = sidecar({
        terminal,
        send: () => { sends += 1; return json(200, answer({ send_id: `ts_${sends}`, parts: [{ kind: 'typed', text: texts[sends - 1] }] })); },
        agent: () => agentRead({ status: busy(terminal.written) ? 'busy' : 'idle' }),
      });
      const first = harness.send(REQUEST);
      await vi.waitFor(() => expect(holdAsks).toBe(1));
      const rest = texts.slice(1).map(() => harness.send(REQUEST));
      await vi.waitFor(() => expect(sends).toBe(texts.length));
      /* Lets the later sends reach their wait behind the first. */
      await new Promise((done) => setTimeout(done, 0));
      release();
      return { outcomes: await Promise.all([first, ...rest]), terminal };
    }

    it("types a send that waited behind one whose Enter went in, though the list reads busy what the sidecar answered idle", async () => {
      const { outcomes, terminal } = await queuedSends(['send 1', 'send 2'], (written) => written.includes('\r'));
      expect(outcomes).toEqual([typedAs('typed', 'ts_1'), typedAs('next_step', 'ts_2')]);
      expect(terminal.written).toEqual(['send 1', '\r', 'send 2', '\r']);
    });

    /* The first send's Enter started a turn that no hook of the tab's
       watches, even before the screen or the list shows it. */
    it.each([['shows', (written: readonly string[]) => written.includes('\r')], ["doesn't show yet", () => false]] as const)(
      'holds a send that waited behind one whose Enter went in to a Claude Code tab with no hook since its launch, whose turn the screen %s',
      async (_name, busy) => {
        const { outcomes, terminal } = await queuedSends(['send 1', 'send 2'], busy, false);
        expect(outcomes).toEqual([typedAs('typed', 'ts_1'), held('no_input_state', 'ts_2')]);
        expect(terminal.written).toEqual(['send 1', '\r']);
      },
    );

    it('types a send that waited behind a refused one that itself waited behind an Enter that went in', async () => {
      const { outcomes, terminal } = await queuedSends(['send 1', '/clear', 'send 3'], (written) => written.includes('\r'));
      expect(outcomes).toEqual([typedAs('typed', 'ts_1'), returned('not_delivered', 'ts_2'), typedAs('next_step', 'ts_3')]);
      expect(terminal.written).toEqual(['send 1', '\r', 'send 3', '\r']);
    });

    /* The list reads busy what the sidecar answered idle with no Enter of
       Cowork's before the first send, but the screen reads the box clear,
       so each types as a writer that works. */
    it('types sends whose list reads busy what the sidecar answered idle over a clear box, though no Enter went in before them', async () => {
      const { outcomes, terminal } = await queuedSends(['send 1', 'send 2'], () => true);
      expect(outcomes).toEqual([typedAs('next_step', 'ts_1'), typedAs('next_step', 'ts_2')]);
      expect(terminal.written).toEqual(['send 1', '\r', 'send 2', '\r']);
    });
  });

  it('takes the input mark after the agent read and before the screen read, so a key during the screen read stops the typing', async () => {
    const terminal = new FakeTerminal();
    let reads = 0;
    const shown = terminal.screenFor;
    terminal.screenFor = (written) => {
      reads += 1;
      if (reads === 2) terminal.userKey();
      return shown(written);
    };
    const { send } = sidecar({ terminal, agent: () => { terminal.userKey(); return agentRead(); } });
    expect(await send(REQUEST)).toEqual(held('unsent_text'));
    expect(terminal.written).toEqual([]);
  });
});

describe("the writer's screen turn on the send", () => {
  it("reads the page's writer from the notes list and sends what its screen shows of the turn", async () => {
    const running = (await fixtureScreen('sl2-running')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => running;
    const { send, reads, calls } = sidecar({ terminal });
    await send(REQUEST);
    expect(reads).toEqual([{ method: 'GET', path: `${FACTORY_TRAY_NOTES_PATH}?page_id=pg_1`, headers: expect.objectContaining({
      authorization: 'Bearer bearer-1',
    }), body: null }]);
    expect(calls[0].body).toEqual({ page_id: 'pg_1', to: 'writer', notes: REQUEST.notes, screen: { session_id: SESSION, turn: 'working', box: 'clear' } });
  });

  it.each<[string, SidecarOptions]>([
    ['a notes list that names no writer', { notes: () => json(200, { ...NOTES_LIST, writer: null }) }],
    ['a notes list the sidecar refused', { notes: () => json(401, { detail: 'signed_in_account_required' }) }],
    ["a notes list whose writer's session is no UUID", { notes: () => json(200, { ...NOTES_LIST, writer: { ...NOTES_LIST.writer, session_id: '../s1' } }) }],
    ['a writer whose tab this app never hosted', { terminal: null }],
  ])('sends a null screen read for %s', async (_name, options) => {
    const { send, calls } = sidecar(options);
    await send(REQUEST);
    expect((calls[0].body as Record<string, unknown>).screen).toBeNull();
  });

  /* Idle goes only on a positive sign: a finished-turn row, or the idle
     footer over a clear empty input. A draft shows neither, so its read
     carries the box alone, and a screen that shows no sign of the turn with
     something over the box sends no read. */
  it.each<[string, string, TrayScreenRead | null]>([
    ['a draft with no sign of the turn', 'sn-stream-draft-2', { session_id: SESSION, turn: null, box: 'text' }],
    ['a draft in a box taller than the screen', 'tall-100x24-5-before-enter', { session_id: SESSION, turn: null, box: 'text' }],
    ['a menu', 'slash-menu', null],
  ])('sends what the box shows, or a null screen read, for %s', async (_name, label, read) => {
    const shown = (await fixtureScreen(label)).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    const { send, calls } = sidecar({ terminal });
    await send(REQUEST);
    expect((calls[0].body as Record<string, unknown>).screen).toEqual(read);
  });

  it('sends no turn for a streamed reply in a vim launch, whatever it reads of the box', async () => {
    const shown = (await fixtureScreen('sv-stream-insert-2')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = () => shown;
    const { send, calls } = sidecar({ terminal });
    await send(REQUEST);
    const screen = (calls[0].body as { screen: { turn: unknown } | null }).screen;
    expect(screen?.turn ?? null).toBeNull();
  });

  /* A box that shows, is empty and nothing covers goes as box clear, with
     the turn the screen reads or none, so the sidecar answers the writer
     from the screen whatever its own record of the agent says. */
  it('sends the box clear with no turn for an empty box under a footer with no idle sign', async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => interruptedScreen(NO_IDLE_SIGN_FOOTERS[1][1], boxText(written));
    const { send, calls } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect((calls[0].body as Record<string, unknown>).screen).toEqual({ session_id: SESSION, turn: null, box: 'clear' });
  });

  it('builds the read from the turn and the verdict: the box on a clear or a text verdict, and none over a blocker', () => {
    const clear: ScreenVerdict = { kind: 'clear' };
    expect(screenReadOf(SESSION, 'working', clear)).toEqual({ session_id: SESSION, turn: 'working', box: 'clear' });
    expect(screenReadOf(SESSION, null, clear)).toEqual({ session_id: SESSION, turn: null, box: 'clear' });
    expect(screenReadOf(SESSION, 'idle', { kind: 'text', glyphShown: true })).toEqual({ session_id: SESSION, turn: 'idle', box: 'text' });
    expect(screenReadOf(SESSION, null, { kind: 'text', glyphShown: false })).toEqual({ session_id: SESSION, turn: null, box: 'text' });
    expect(screenReadOf(SESSION, 'working', { kind: 'blocked', blocker: 'dialog' })).toEqual({ session_id: SESSION, turn: 'working' });
    expect(screenReadOf(SESSION, null, { kind: 'blocked', blocker: 'menu' })).toBeNull();
  });

  /* The read names its session, and the sidecar ignores a read of another
     session than the writer it picks. */
  it("types for another writer than the one whose screen read idle, and sends the read's session", async () => {
    const other = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
    const { send, calls } = sidecar({ notes: () => json(200, { ...NOTES_LIST, writer: { ...NOTES_LIST.writer, session_id: other } }) });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect((calls[0].body as Record<string, unknown>).screen).toEqual({ session_id: other, turn: 'idle', box: 'clear' });
  });

  it('types for another writer than the one whose screen read working, which says nothing of idle', async () => {
    const other = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
    const running = (await fixtureScreen('running-empty')).screen;
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => (written.length === 0 && terminal.screenReads.length === 1 ? running : inputScreen(boxText(written)));
    const { send } = sidecar({ terminal, notes: () => json(200, { ...NOTES_LIST, writer: { ...NOTES_LIST.writer, session_id: other } }) });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
  });

  it('reads a screen the first read missed once more, and types', async () => {
    const terminal = new FakeTerminal();
    const shown = terminal.screenFor;
    /* The second read is the one before typing. */
    terminal.screenFor = (written) => (terminal.screenReads.length === 2 ? null : shown(written));
    const { send } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal.screenReads.slice(0, 5)).toEqual([0, 0, 0, 1, 2]);
  });
});

describe('a next_step send the user takes back', () => {
  const KEY_AT = new Date('2026-12-05T15:00:07.250Z');
  const TAKEN_BACK: TrayDelivery = { result: 'taken_back', reason: null, at: '2026-12-05T15:00:07.250Z', entered_at: null, evidence: null };
  const WRITTEN_NOW: TrayDelivery = { result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null };

  /* A sidecar whose writer works, so a written send answers next_step, and
     whose clock the test moves. */
  function working(options: {
    delivery?: (delivery: TrayDelivery) => Response | Promise<Response>; writer?: 'idle' | 'working'; onSleep?: (ms: number) => void;
  } = {}) {
    let at = 0;
    /* Each sleep yields to timers, so a report that retries can't starve them. */
    const clock: TypingClock = {
      now: () => at,
      sleep: async (ms) => { at += ms; options.onSleep?.(ms); await new Promise((done) => setTimeout(done, 0)); },
    };
    const harness = sidecar({
      clock,
      send: () => json(200, answer({ writer_state: options.writer ?? 'working' })),
      delivery: options.delivery ?? ((delivery) => {
        if (delivery.result === 'written') return json(200, { state: options.writer === 'idle' ? 'typed' : 'next_step' });
        return json(200, { state: 'returned', reason: delivery.result === 'taken_back' ? 'taken_back' : delivery.reason });
      }),
    });
    return { ...harness, terminal: harness.terminal!, advance: (ms: number) => { at += ms; } };
  }

  it("reports taken_back with the key's time at each key the counter reports, through a returned send, until the sidecar closes it", async () => {
    let reports = 0;
    const answers = [{ state: 'next_step' }, { state: 'returned', reason: 'taken_back' }, { state: 'returned', reason: 'taken_back_by_user' }];
    const harness = working({
      delivery: (delivery) => json(200, delivery.result === 'written' ? { state: 'next_step' } : answers[reports++]),
    });
    expect(await harness.send(REQUEST)).toEqual(typedAs('next_step'));
    expect(harness.terminal.takeBackWatches.size).toBe(1);
    const at = (time: string): TrayDelivery => ({ ...TAKEN_BACK, at: time });
    harness.terminal.takeBackKey(KEY_AT);
    await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK]));
    expect(harness.deliveryCalls()[1].sendId).toBe('ts_1');
    harness.terminal.takeBackKey(new Date('2026-12-05T15:00:09.000Z'));
    await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK, at('2026-12-05T15:00:09.000Z')]));
    /* Returned with taken_back: the user can submit the message again, so both watches stay. */
    await new Promise((done) => setTimeout(done, 20));
    expect(harness.terminal.takeBackWatches.size).toBe(1);
    expect(harness.terminal.restoreWatches.size).toBe(1);
    harness.terminal.takeBackKey(new Date('2026-12-05T15:00:11.000Z'));
    /* The answer says the sidecar closed it (Back to tray), so both watches end. */
    await vi.waitFor(() => expect(harness.terminal.takeBackWatches.size).toBe(0));
    expect(harness.terminal.stoppedRestores).toEqual(['ts_1']);
    expect(harness.deliveries()).toHaveLength(4);
  });

  it('stops watching once the sidecar answers a report with the send resolved', async () => {
    const harness = working({
      delivery: (delivery) => json(200, delivery.result === 'written' ? { state: 'next_step' } : { state: 'resolved' }),
    });
    await harness.send(REQUEST);
    harness.terminal.takeBackKey(KEY_AT);
    await vi.waitFor(() => expect(harness.terminal.takeBackWatches.size).toBe(0));
    expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK]);
  });

  /* A restored message returns a read or answered send too (C9), so the
     window stays open for one. */
  it.each(['read', 'answered'] as const)('keeps watching a send the sidecar answers %s', async (state) => {
    const harness = working({
      delivery: (delivery) => json(200, delivery.result === 'written' ? { state: 'next_step' } : { state }),
    });
    await harness.send(REQUEST);
    harness.terminal.takeBackKey(KEY_AT);
    await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK]));
    await new Promise((done) => setTimeout(done, 20));
    expect(harness.terminal.takeBackWatches.size).toBe(1);
  });

  it('counts a key that came while the written delivery posted, and reports it after the answer', async () => {
    const harness = working({
      delivery: (delivery) => {
        if (delivery.result === 'written') harness.terminal.takeBackKey(KEY_AT);
        return json(200, delivery.result === 'written' ? { state: 'next_step' } : { state: 'returned', reason: 'taken_back' });
      },
    });
    expect(await harness.send(REQUEST)).toEqual(typedAs('next_step'));
    await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK]));
    await new Promise((done) => setTimeout(done, 20));
    expect(harness.terminal.takeBackWatches.size).toBe(1);
  });

  it("follows a send the window gets as next_step when the written delivery's answer never came", async () => {
    let posts = 0;
    const harness = working({ delivery: () => (++posts <= 3 ? json(503, {}) : json(200, { state: 'returned', reason: 'taken_back' })) });
    expect(await harness.send(REQUEST)).toEqual(typedAs('next_step'));
    harness.terminal.takeBackKey(KEY_AT);
    await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, WRITTEN_NOW, WRITTEN_NOW, TAKEN_BACK]));
  });

  it('follows a send the window gets as typed, whose turn an Esc may stop before it shows anything', async () => {
    const harness = working({ writer: 'idle' });
    expect(await harness.send(REQUEST)).toEqual(typedAs('typed'));
    expect(harness.terminal.takeBackWatches.size).toBe(1);
    harness.terminal.takeBackKey(KEY_AT);
    await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK]));
  });

  it('drops the watch for a send that stopped before Enter, and watches nothing for one the prompt held', async () => {
    const harness = working();
    harness.terminal.afterWrite = (count) => { if (count === 1) harness.terminal.userKey(); };
    expect(await harness.send(REQUEST)).toEqual(leftover(returned('input_not_clear')));
    expect(harness.terminal.takeBackWatches.size).toBe(0);
    const watch = vi.spyOn(harness.terminal, 'watchTakeBack');
    harness.terminal.prompt = { kind: 'draft' };
    expect(await harness.send(REQUEST)).toEqual(returned('unsent_text'));
    expect(watch).not.toHaveBeenCalled();
  });

  it('reports a key an hour after the Enter, since a queue may hold the send that long', async () => {
    const harness = working();
    await harness.send(REQUEST);
    harness.advance(3_600_000);
    harness.terminal.takeBackKey(KEY_AT);
    await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK]));
  });

  it('posts taken_back again, each wait twice the last from 0.5 s up to 30 s, until the sidecar records it, and logs once that none did', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let failures = 9;
      const sleeps: number[] = [];
      const harness = working({
        onSleep: (ms) => sleeps.push(ms),
        delivery: (delivery) => {
          if (delivery.result === 'written') return json(200, { state: 'next_step' });
          return failures-- > 0 ? json(502, {}) : json(200, { state: 'returned', reason: 'taken_back' });
        },
      });
      await harness.send(REQUEST);
      sleeps.length = 0;
      harness.terminal.takeBackKey(KEY_AT);
      await vi.waitFor(() => expect(harness.deliveries()).toHaveLength(11));
      expect(harness.deliveries().slice(1)).toEqual(Array(10).fill(TAKEN_BACK));
      expect(sleeps).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
      expect(log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)).toEqual([
        expect.objectContaining({ logger: 'main.factory.tray-send', log_level: 'WARNING', event: 'factory_tray_taken_back_not_recorded', status_code: 502 }),
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it('posts taken_back again when a post gets no answer, as a sidecar that went or a fetch that timed out, and when an answer reads as nothing', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let tries = 0;
      const harness = working({
        delivery: (delivery) => {
          if (delivery.result === 'written') return json(200, { state: 'next_step' });
          tries += 1;
          if (tries === 1) throw new DOMException('The operation timed out.', 'TimeoutError');
          return tries === 2 ? new Response('not json', { status: 200 }) : json(200, { state: 'returned', reason: 'taken_back' });
        },
      });
      await harness.send(REQUEST);
      harness.terminal.takeBackKey(KEY_AT);
      await vi.waitFor(() => expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK, TAKEN_BACK]));
      /* The answer that read as nothing still recorded the report: no third post. */
      await new Promise((done) => setTimeout(done, 20));
      expect(tries).toBe(2);
      expect(log.mock.calls.map(([line]) => (JSON.parse(String(line)) as Record<string, unknown>).event)).toEqual(['factory_tray_taken_back_not_recorded']);
      /* The watch still follows the send, so a later key reports too. */
      harness.terminal.takeBackKey(new Date('2026-12-05T15:00:09.000Z'));
      await vi.waitFor(() => expect(harness.deliveries()).toHaveLength(4));
    } finally {
      log.mockRestore();
    }
  });

  it('posts each hooks row report as its own result, with its time and no evidence, and keeps the send as the sidecar answers it', async () => {
    const harness = working({ writer: 'idle', delivery: () => json(200, { state: 'typed' }) });
    await harness.send(REQUEST);
    harness.terminal.restore('ts_1', new Date('2026-12-05T15:00:07.050Z'), 'hooks_running');
    harness.terminal.restore('ts_1', new Date('2026-12-05T15:00:08.600Z'), 'hooks_done');
    await vi.waitFor(() => expect(harness.deliveries()).toHaveLength(3));
    expect(harness.deliveries().slice(1)).toEqual([
      { result: 'hooks_running', reason: null, at: '2026-12-05T15:00:07.050Z', entered_at: null, evidence: null },
      { result: 'hooks_done', reason: null, at: '2026-12-05T15:00:08.600Z', entered_at: null, evidence: null },
    ]);
    expect(harness.terminal.restoreWatches.has('ts_1')).toBe(true);
  });

  it.each([404, 409, 422])('ends a report the sidecar answers %i, which says the send is closed or unknown, and logs it', async (status) => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const harness = working({ delivery: (delivery) => (delivery.result === 'written' ? json(200, { state: 'next_step' }) : json(status, {})) });
      await harness.send(REQUEST);
      harness.terminal.takeBackKey(KEY_AT);
      await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
      await new Promise((done) => setTimeout(done, 20));
      expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK]);
      expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual(expect.objectContaining({
        log_level: 'WARNING', event: 'factory_tray_taken_back_refused', status_code: status,
      }));
    } finally {
      log.mockRestore();
    }
  });

  it('keeps a report no sidecar recorded across a sidecar restart, with its first time, and posts it to the new sidecar', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let tries = 0;
      let naps = 0;
      const harness: ReturnType<typeof working> = working({
        onSleep: () => { if (tries >= 1 && ++naps === 3) harness.restart(); },
        delivery: (delivery) => {
          if (delivery.result === 'written') return json(200, { state: 'next_step' });
          tries += 1;
          if (tries === 1) harness.stop();
          return tries === 1 ? json(503, {}) : json(200, { state: 'returned', reason: 'taken_back' });
        },
      });
      await harness.send(REQUEST);
      harness.terminal.takeBackKey(KEY_AT);
      /* The sidecar stopped after the first try: the next tries find none, until one runs again. */
      await vi.waitFor(() => expect(harness.deliveryCalls().filter((call) => call.authorization === 'Bearer bearer-2')).toHaveLength(1));
      expect(harness.deliveries()).toEqual([WRITTEN_NOW, TAKEN_BACK, TAKEN_BACK]);
    } finally {
      log.mockRestore();
    }
  });
});

describe("the window's held Enter", () => {
  /* The window holds the user's Enter in the tab while it attests the line
     (AgentTerminal.tsx), so the input may hold a submit the pty hasn't seen. */
  it("waits for a held Enter to land before it reads the screen's turn, the prompt and the screen", async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    terminal.heldPolls = 4;
    const reads: string[] = [];
    const prompt = terminal.promptInput.bind(terminal);
    terminal.promptInput = (context) => { reads.push(`prompt ${at}`); return prompt(context); };
    const screen = terminal.screenFor;
    terminal.screenFor = (written) => { reads.push(`screen ${at}`); return screen(written); };
    const { send } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(reads.slice(0, 3)).toEqual(['screen 150', 'screen 150', 'prompt 150']);
  });

  /* Two waits of 2 s each, one before the turn's read and one before the
     prompt's, for an Enter the window never releases. */
  it('reads the prompt and the screen 2 s after each wait starts when the held Enter never lands', async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    terminal.heldPolls = 1_000;
    const reads: number[] = [];
    const prompt = terminal.promptInput.bind(terminal);
    terminal.promptInput = (context) => { reads.push(at); return prompt(context); };
    const { send } = sidecar({ terminal, clock });
    await send(REQUEST);
    expect(reads).toEqual([4_000]);
  });
});

describe('a long typed part, and an Enter while a tool may ask', () => {
  /* A stop after Cowork's first key names its reason, and `after_keys` has
     the sidecar return the send rather than queue it. */
  const AFTER_KEYS = [{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null, after_keys: true }];
  /* One whose words came back out of the box, which the sidecar queues. */
  const HELD_CLEAR = [{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }];
  const NOTE = 'n'.repeat(1_000);

  function clocked() {
    let at = 0;
    return { clock: { now: () => at, sleep: async (ms: number) => { at += ms; } } as TypingClock, now: () => at };
  }

  /* Claude Code 2.1.337 took a 4,000-character typed note written at once as
     pastes, so the part goes in writes of at most 400 characters, each once
     the screen drew the one before. */
  it('types a long typed part in writes of at most 400 characters, each once the screen drew the one before', async () => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    let drawn = 0;
    /* Each write draws at the second read after it. */
    terminal.screenFor = (written) => {
      const shown = inputScreen(boxText(written.slice(0, drawn)), 120);
      drawn = written.length;
      return shown;
    };
    const { send } = sidecar({ terminal, clock, send: () => json(200, answer({ parts: [{ kind: 'typed', text: NOTE }] })) });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal.written.map((data) => data.length)).toEqual([400, 400, 200, 1]);
    expect(terminal.written.join('')).toBe(`${NOTE}\r`);
    /* The turn's and the start's reads, then two reads after each write. */
    expect(terminal.screenReads.slice(2, 8)).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it('stops a long typed part with no Enter when the screen never draws a write, and says words may be left', async () => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => inputScreen(boxText(written.slice(0, 1)).slice(0, 100), 120);
    const { send, deliveries } = sidecar({ terminal, clock, send: () => json(200, answer({ parts: [{ kind: 'typed', text: NOTE }] })) });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'))));
    expect(terminal.written).toEqual([NOTE.slice(0, 400)]);
    expect(deliveries()).toEqual(AFTER_KEYS);
  });

  /* Rows Claude Code 2.1.337 drew for a Bash call whose PreToolUse hook
     runs: on the cold path no hook reaches desktop main, so only the screen
     holds the Enter there. */
  it('holds the Enter while the latest tool line waits for its PreToolUse hook and permission check, then sends', async () => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    let reads = 0;
    terminal.screenFor = (written) => {
      reads += 1;
      const line = written.length < 2 || reads < 6 ? '  ⎿  Waiting…' : '  ⎿  Running…';
      return transcriptScreen(['⏺ Bash(touch q4-ran.txt)', line, ''], boxText(written), 120);
    };
    const { send } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\r']);
    expect(reads).toBeGreaterThanOrEqual(6);
  });

  it.each([
    ['the counter marks a tool pending', (terminal: FakeTerminal) => { terminal.pending = () => true; }, 'ready'],
    ['the screen shows a tool that may ask', () => undefined, 'waiting'],
  ] as const)("stops with no Enter once %s past the sending clock's margin, and takes Cowork's words back out", async (_name, hold, line) => {
    const { clock, now } = clocked();
    const terminal = new FakeTerminal();
    hold(terminal);
    let shown = '';
    terminal.afterWrite = () => { shown = terminal.written.at(-1) === '\x15' ? afterCtrlU(shown) : boxText(terminal.written); };
    terminal.screenFor = () => transcriptScreen(line === 'waiting' ? ['⏺ Bash(touch q4-ran.txt)', '  ⎿  Waiting…', ''] : [], shown, 120);
    const { send, deliveries } = sidecar({ terminal, clock });
    /* The send queues again, as one a dialog stopped. */
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'tool_waits'));
    /* The box held the words on one line, which one Ctrl+U empties, and the
       prompt log hears that the press emptied it. */
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\x15']);
    expect(shown).toBe('');
    expect(terminal.pressedOut).toEqual([3]);
    expect(deliveries()).toEqual(HELD_CLEAR);
    /* The sidecar's clock runs 120 s from the post, and the report goes
       well inside it. */
    expect(now()).toBeGreaterThan(90_000);
    expect(now()).toBeLessThan(110_000);
  });

  /* The agent list's waitingFor holds nothing over a clear box, and the
     Enter still holds for a tool call that may ask. */
  it("holds the Enter for a pending tool call though the agent list shows the writer waiting on the user over a clear box", async () => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    terminal.pending = () => true;
    let shown = '';
    terminal.afterWrite = () => { shown = terminal.written.at(-1) === '\x15' ? afterCtrlU(shown) : boxText(terminal.written); };
    terminal.screenFor = () => transcriptScreen([], shown, 120);
    const { send, deliveries } = sidecar({ terminal, clock, agent: () => agentRead({ status: 'busy', waitingFor: 'permission prompt' }) });
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'tool_waits'));
    expect(terminal.written).not.toContain('\r');
    expect(shown).toBe('');
    expect(deliveries()).toEqual(HELD_CLEAR);
  });

  /* The user's Enter while Cowork's words come back out submits what is
     left of them, so the send comes back rather than type them twice. */
  it("returns the send whose Enter a pending tool call held once the user pressed a key while its words came out", async () => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    terminal.pending = () => true;
    let shown = '';
    terminal.afterWrite = () => {
      const pressed = terminal.written.at(-1) === '\x15';
      shown = pressed ? '' : boxText(terminal.written);
      if (pressed) terminal.userKey();
    };
    terminal.screenFor = () => transcriptScreen([], shown, 120);
    const { send, deliveries, typing } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(screened(returned('input_not_clear')));
    expect(deliveries()).toEqual(AFTER_KEYS);
    expect((await typing.screen(SESSION)).toolWaits).toBe(false);
  });

  /* Vim's Ctrl+U takes no whole box out, so the words may be left. */
  it('returns the send whose Enter a pending tool call held once the words stay in the box', async () => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    terminal.mode = 'vim';
    terminal.pending = () => true;
    terminal.screenFor = (written) => {
      const { cols, rows } = transcriptScreen([], boxText(written), 120);
      return { cols, rows: [...rows, [{ text: '  -- INSERT --', dim: false }]] };
    };
    const { send, deliveries, typing } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'))));
    expect(deliveries()).toEqual(AFTER_KEYS);
    expect((await typing.screen(SESSION)).toolWaits).toBe(false);
  });

  describe("what the tab's screen says of the tool call that held Cowork's Enter (TabScreen.toolWaits)", () => {
    const CALL = '⏺ Bash(touch q4-ran.txt)';
    /* A tab whose Enter `hold` held past its bound, with Cowork's words out
       of the box again and `transcript` over it. */
    async function afterHeldEnter(hold: { readonly samePending?: () => boolean; readonly transcript?: readonly string[] }) {
      const { clock } = clocked();
      const terminal = new FakeTerminal();
      if (hold.samePending) Object.assign(terminal, { pending: () => true, samePending: hold.samePending });
      let shown = '';
      const tab = { transcript: hold.transcript ?? [] };
      terminal.afterWrite = () => { shown = terminal.written.at(-1) === '\x15' ? afterCtrlU(shown) : boxText(terminal.written); };
      terminal.screenFor = () => transcriptScreen(tab.transcript, shown, 120);
      const rig = sidecar({ terminal, clock });
      expect((await rig.typing.screen(SESSION)).toolWaits).toBe(false);
      expect(await rig.send(REQUEST)).toEqual(screened(held('input_not_clear'), 'tool_waits'));
      return { terminal, tab, toolWaits: async () => (await rig.typing.screen(SESSION)).toolWaits };
    }

    it("waits while the counter's mark that held the Enter is pending, and not for another call's mark", async () => {
      let same = true;
      const { terminal, toolWaits } = await afterHeldEnter({ samePending: () => same });
      expect(await toolWaits()).toBe(true);
      same = false;
      expect(terminal.toolPending()).toBe(true);
      expect(await toolWaits()).toBe(false);
    });

    it('waits while the row that held the Enter waits, through the blink of its glyph and a new row over it', async () => {
      const { tab, toolWaits } = await afterHeldEnter({ transcript: [CALL, '  ⎿  Waiting…', ''] });
      expect(await toolWaits()).toBe(true);
      tab.transcript = ['⏺ A line that came since.', '', CALL.replace('⏺', ' '), '  ⎿  Waiting…', ''];
      expect(await toolWaits()).toBe(true);
      tab.transcript = [CALL, '  ⎿  Running…', ''];
      expect(await toolWaits()).toBe(false);
      /* The same words later are another call's. */
      tab.transcript = [CALL, '  ⎿  Waiting…', ''];
      expect(await toolWaits()).toBe(false);
    });

    it("doesn't wait for another call's row, and keeps the wait over a screen it can't read", async () => {
      const { terminal, tab, toolWaits } = await afterHeldEnter({ transcript: [CALL, '  ⎿  Waiting…', ''] });
      const { screenFor } = terminal;
      terminal.screenFor = () => null;
      expect(await toolWaits()).toBe(true);
      terminal.screenFor = screenFor;
      expect(await toolWaits()).toBe(true);
      tab.transcript = [CALL, '  ⎿  (No output)', '', '⏺ Bash(ls)', '  ⎿  Waiting…', ''];
      expect(await toolWaits()).toBe(false);
    });
  });

  /* A hook that would clear the mark can get lost, and the writer's calls
     ended with its turn. */
  it.each([
    ['manual mode', null], ...NO_IDLE_SIGN_FOOTERS.filter(([, , mode]) => mode === 'normal').map(([name, footer]) => [name, footer] as const),
  ] satisfies ReadonlyArray<readonly [string, readonly string[] | null]>)("ends the writer's marks once the screen shows no turn and the agent list reads idle: %s", async (_name, footer) => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    let pending = true;
    let listed: 'busy' | 'idle' = 'busy';
    let running = true;
    terminal.pending = () => pending;
    terminal.writerTurnEnded.mockImplementation(() => { pending = false; });
    let shown = '';
    terminal.afterWrite = () => { shown = terminal.written.at(-1) === '\x15' ? afterCtrlU(shown) : boxText(terminal.written); };
    terminal.screenFor = () => (running ? transcriptScreen(['✶ Tinkering… (9s · ↓ 81 tokens)'], shown, 120) : footer ? interruptedScreen(footer, shown) : inputScreen(shown));
    const { send, typing } = sidecar({ terminal, clock, agent: () => agentRead({ status: listed }) });
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'tool_waits'));
    const toolWaits = async () => (await typing.screen(SESSION)).toolWaits;
    listed = 'idle';
    expect(await toolWaits()).toBe(true);
    [listed, running] = ['busy', false];
    expect(await toolWaits()).toBe(true);
    expect(terminal.writerTurnEnded).not.toHaveBeenCalled();
    listed = 'idle';
    expect(await toolWaits()).toBe(false);
    expect(terminal.writerTurnEnded).toHaveBeenCalledTimes(1);
  });

  /* Fifteen lines could take thirty presses, and each press waits up to
     500 ms for a box that never redraws. The Enter holds until 100 s after
     the post, and the presses stop at the margin's end less the report's
     call, 110 s after it: no press starts whose wait could end later. So
     the presses stop with the box still full, and the answer says the
     words may be left. */
  it("stops pressing at the margin's deadline when a box of many lines never redraws, and says words may be left", async () => {
    const { clock, now } = clocked();
    const terminal = new FakeTerminal();
    terminal.pending = () => true;
    const lines = Array.from({ length: 15 }, (_, line) => `Line ${line + 1} of the notes.`).join('\n');
    let shown = '';
    const pressedAt: number[] = [];
    terminal.afterWrite = () => {
      if (terminal.written.at(-1) === '\x15') pressedAt.push(now());
      else shown = boxText(terminal.written);
    };
    terminal.screenFor = () => transcriptScreen([], shown, 120);
    const { send, deliveries } = sidecar({ terminal, clock, send: () => json(200, answer({ parts: [{ kind: 'typed', text: lines }] })) });
    expect(await send(REQUEST)).toEqual(leftover(screened(returned('input_not_clear'))));
    expect(shown).toBe(lines);
    /* The presses start once the Enter's hold ends, the last one's wait
       ends by the deadline, and the next one's could not have. */
    expect(pressedAt[0]).toBeGreaterThanOrEqual(100_000);
    const last = pressedAt.at(-1) ?? 0;
    expect(last + 500).toBeLessThanOrEqual(110_000);
    expect(last + 1_000).toBeGreaterThan(110_000);
    expect(now()).toBe(last + 500);
    expect(deliveries()).toEqual(AFTER_KEYS);
  });

  /* The rows of a permission dialog Claude Code 2.1.337 draws over the box,
     as the pty host's mirror shows it when it refuses Cowork's Enter. */
  const dialogScreen = (cols = 120): ScreenSnapshot => ({
    cols,
    rows: [' Bash command', ' touch q4-ran.txt', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].map((text) => [{ text, dim: false }]),
  });

  /* A writer whose pty host refuses Cowork's Enter: the box shows the
     message once the dialog that refused it closes, after `dialogReads`
     reads, and each Ctrl+U changes the box as Claude Code's does. */
  function refusedEnter(dialogReads: number) {
    const { clock, now } = clocked();
    const terminal = new FakeTerminal();
    let shown = '';
    let dialogLeft = -1;
    terminal.write = async (data) => {
      terminal.written.push(data);
      if (data === '\r') {
        dialogLeft = dialogReads;
        return false;
      }
      shown = data === '\x15' ? afterCtrlU(shown) : boxText(terminal.written);
      terminal.afterWrite(terminal.written.length);
      return RECEIPT;
    };
    terminal.screenFor = () => {
      if (dialogLeft > 0) {
        dialogLeft -= 1;
        return dialogScreen();
      }
      return inputScreen(shown, 120);
    };
    return { clock, now, terminal, shown: () => shown };
  }

  it("takes Cowork's words back out of the box when the pty host refused the Enter, and returns the send with the screen as its reason", async () => {
    const { clock, terminal, shown } = refusedEnter(0);
    const { send, deliveries } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(screened(returned('input_not_clear')));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\r', '\x15']);
    expect(shown()).toBe('');
    expect(deliveries()).toEqual(AFTER_KEYS);
  });

  it("waits for the dialog that refused the Enter to close, then takes Cowork's words back out, and names the dialog", async () => {
    const { clock, now, terminal, shown } = refusedEnter(30);
    const { send, deliveries } = sidecar({ terminal, clock });
    const outcome = await send(REQUEST);
    expect(outcome).toMatchObject({ kind: 'returned', reason: 'input_not_clear', detail: 'screen' });
    expect(outcome).not.toHaveProperty('leftover');
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\r', '\x15']);
    expect(shown()).toBe('');
    expect(deliveries()).toEqual(AFTER_KEYS);
    expect(now()).toBeLessThan(10_000);
  });

  it("leaves the words and says so when the dialog that refused the Enter outlasts the Enter's bound, or the user types once it closes", async () => {
    const outlasts = refusedEnter(Number.POSITIVE_INFINITY);
    const late = sidecar({ terminal: outlasts.terminal, clock: outlasts.clock });
    expect(await late.send(REQUEST)).toMatchObject({ kind: 'returned', reason: 'input_not_clear', detail: 'screen', leftover: true });
    expect(outlasts.terminal.written).not.toContain('\x15');
    expect(outlasts.now()).toBeGreaterThan(90_000);
    expect(outlasts.now()).toBeLessThan(110_000);

    const typing = refusedEnter(3);
    let reads = 0;
    const box = typing.terminal.screenFor;
    typing.terminal.screenFor = (written) => {
      const screen = box(written);
      if (written.includes('\r') && (reads += 1) === 4) typing.terminal.userKey();
      return screen;
    };
    const keyed = sidecar({ terminal: typing.terminal, clock: typing.clock });
    expect(await keyed.send(REQUEST)).toMatchObject({ kind: 'returned', reason: 'input_not_clear', detail: 'screen', leftover: true });
    expect(typing.terminal.written).not.toContain('\x15');
  });

  /* Claude Code 2.1.348's permission dialog over a box that holds text, as
     askOverTextScreen recorded it: the dialog takes no answer until the box
     is empty, then takes the box's place. */
  const overText = (shown: string): ScreenSnapshot => (shown === '' ? dialogScreen() : transcriptScreen(
    [' Bash command', ' touch q4-ran.txt', ' Do you want to proceed?', '   1. Yes', '   2. No', '', '  Send or clear your message to answer · ctrl+s to stash', ''],
    shown, 120,
  ));
  /* Claude Code 2.1.337's dialog, which hides the box until the user
     answers it, after `answeredAt` reads. */
  const hidesBox = (answeredAt: number) => (shown: string, reads: number): ScreenSnapshot => (
    reads < answeredAt ? dialogScreen() : inputScreen(shown, 120)
  );

  /* A writer whose Enter holds for a pending tool until a dialog opens at
     the third screen read at the Enter. The dialog's open counts as a key
     there (`hook`), and the dialog draws from the next read with `draw`,
     given the box's text and the reads since it drew. With no hook, as on
     the cold path, the dialog draws at that read. Each Ctrl+U changes the
     box as `ctrlU` says, as Claude Code's does by default, and `atOpen`
     runs at the open. */
  function dialogDuringHold(
    draw: (shown: string, reads: number) => ScreenSnapshot,
    options: { hook?: boolean; atOpen?: (terminal: FakeTerminal) => void; ctrlU?: (shown: string) => string } = {},
  ) {
    const { clock, now } = clocked();
    const terminal = new FakeTerminal();
    terminal.pending = () => true;
    let shown = '';
    let atEnter = 0;
    let drawn = -1;
    const ctrlU = options.ctrlU ?? afterCtrlU;
    terminal.afterWrite = () => { shown = terminal.written.at(-1) === '\x15' ? ctrlU(shown) : boxText(terminal.written); };
    terminal.screenFor = (written) => {
      if (drawn >= 0) return draw(shown, drawn++);
      if (written.length < 2 || (atEnter += 1) < 3) return inputScreen(shown, 120);
      options.atOpen?.(terminal);
      if (options.hook === false) return draw(shown, drawn = 0);
      terminal.dialogOpened();
      drawn = 0;
      return inputScreen(shown, 120);
    };
    return { clock, now, terminal, shown: () => shown };
  }

  it.each([
    ["Claude Code 2.1.348's dialog over the words", overText, true],
    ["Claude Code 2.1.348's dialog over the words, drawn with no hook", overText, false],
    ["Claude Code 2.1.337's dialog, which hides the box until it's answered", hidesBox(5), true],
  ] as const)("takes Cowork's words back out once a dialog opens while the Enter holds, and holds the send again: %s", async (_name, draw, hook) => {
    const { clock, now, terminal, shown } = dialogDuringHold((box, reads) => {
      if (reads === 2) terminal.userKey();
      return draw(box, reads);
    }, { hook });
    const { send, deliveries } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toMatchObject({ kind: 'queued', reason: 'input_not_clear', detail: 'screen' });
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\x15']);
    expect(shown()).toBe('');
    /* The box read empty, or the dialog took its place, after the press. */
    expect(terminal.pressedOut).toEqual([3]);
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }]);
    expect(now()).toBeLessThan(10_000);
  });

  it("holds as input_not_clear, not as the user's text, when a dialog opens before Cowork's first write", async () => {
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => {
      if (written.length === 0) terminal.dialogOpened();
      return inputScreen(boxText(written), 120);
    };
    const { send, deliveries } = sidecar({ terminal });
    expect(await send(REQUEST)).toEqual(held('input_not_clear'));
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }]);
  });

  it("presses again while Claude Code 2.1.348's box under the dialog still holds a line of the words", async () => {
    const { clock, terminal, shown } = dialogDuringHold(overText, {
      ctrlU: (box) => (box.includes('[Pasted') ? 'Notes on the intro (ts_1):' : ''),
    });
    const { send } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
    expect(terminal.written.slice(2)).toEqual(['\x15', '\x15']);
    expect(shown()).toBe('');
    expect(terminal.pressedOut).toEqual([4]);
  });

  /* The user's Enter right after their answer submits the words before the
     poll that shows the box again, which then shows it empty. */
  it("returns the send when the user's Enter submitted its words between the dialog's close and the next read", async () => {
    const { clock, terminal } = dialogDuringHold((_box, reads) => {
      if (reads === 4) terminal.userKey();
      return reads < 5 ? dialogScreen() : inputScreen('', 120);
    });
    const { send, deliveries } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toMatchObject({ kind: 'returned', reason: 'input_not_clear' });
    expect(terminal.written).not.toContain('\r');
    expect(deliveries()).toEqual(AFTER_KEYS);
  });

  /* The box shows again once the user answered the dialog, and the key that
     lands as Cowork's words come out may have submitted some of them. */
  it("returns the send a dialog stopped once the user pressed a key while its words came out", async () => {
    const { clock, terminal, shown } = dialogDuringHold(hidesBox(3), { ctrlU: () => { terminal.userKey(); return ''; } });
    const { send, deliveries } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(returned('input_not_clear'));
    expect(shown()).toBe('');
    expect(terminal.written.at(-1)).toBe('\x15');
    expect(deliveries()).toEqual(AFTER_KEYS);
  });

  it("names the dialog over Claude Code 2.1.348's box as the held send's blocker", async () => {
    const { clock, terminal } = dialogDuringHold(overText);
    const { send } = sidecar({ terminal, clock });
    expect(await send(REQUEST)).toEqual(screened(held('input_not_clear'), 'dialog'));
  });

  it("leaves the words and says so when the user's key came with the dialog, or the dialog that hides the box outlasts the Enter's bound", async () => {
    const keyed = dialogDuringHold(overText, { atOpen: (terminal) => terminal.userKey() });
    const first = sidecar({ terminal: keyed.terminal, clock: keyed.clock });
    expect(await first.send(REQUEST)).toEqual(leftover(returned('input_not_clear')));
    expect(keyed.terminal.written).not.toContain('\x15');
    expect(keyed.terminal.pressedOut).toEqual([]);
    expect(first.deliveries()).toEqual(AFTER_KEYS);

    /* The user's key came before the dialog that hides the box drew, so the
       box may hold it once the dialog goes. */
    const hidden = dialogDuringHold(hidesBox(3), { atOpen: (terminal) => terminal.userKey() });
    const second = sidecar({ terminal: hidden.terminal, clock: hidden.clock });
    expect(await second.send(REQUEST)).toEqual(leftover(returned('input_not_clear')));
    expect(hidden.terminal.written).not.toContain('\x15');

    const outlasts = dialogDuringHold(hidesBox(Number.POSITIVE_INFINITY));
    const late = sidecar({ terminal: outlasts.terminal, clock: outlasts.clock });
    expect(await late.send(REQUEST)).toMatchObject({ kind: 'returned', reason: 'input_not_clear', leftover: true });
    expect(outlasts.terminal.written).not.toContain('\x15');
    expect(outlasts.now()).toBeGreaterThan(90_000);
    expect(outlasts.now()).toBeLessThan(110_000);
  });

  it("leaves a Send anyway's words, typed after the user's draft, when the Enter holds past its bound, and says words may be left", async () => {
    const { clock } = clocked();
    const terminal = new FakeTerminal();
    terminal.prompt = { kind: 'draft' };
    terminal.pending = () => true;
    terminal.screenFor = (written) => inputScreen(`my draft${boxText(written)}`, 120);
    const { send } = sidecar({ terminal, clock });
    expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(leftover(screened(returned('input_not_clear'))));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~']);
  });
});

/* Claude Code 2.1.337's Ctrl+U in the input box, as round 10 saw it live:
   it deletes the last line's words, or the line break before an empty last
   line. */
function afterCtrlU(text: string): string {
  const lines = text.split('\n');
  if (lines.at(-1) !== '') lines[lines.length - 1] = '';
  else lines.pop();
  return lines.join('\n');
}

describe("Cowork's Stop while a send types", () => {
  const NOT_DELIVERED: TrayDelivery = { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null };
  /* A stop that left words in the box names its reason, and `after_keys`
     has the sidecar return the send rather than queue it. A box Cowork
     emptied reports not_delivered with no flag. */
  const KEPT_WORDS: TrayDelivery = { result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null, after_keys: true };
  const STOPPED = { detail: 'stopped' } as const;

  /* A writer whose Stop the user presses in the window right after Cowork's
     first write, and whose box holds `box` then, which each Ctrl+U Cowork
     presses changes as Claude Code's does, on a screen `cols` columns wide,
     60 unless the options say. */
  function stoppedSend(parts: TraySendAnswer['parts'], box: string, options: { mode?: EditorMode; keyAtPress?: number; cols?: number } = {}) {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    terminal.mode = options.mode ?? 'normal';
    let shown = box;
    terminal.afterWrite = (count) => {
      if (count === 1) terminal.coworkStop();
      if (terminal.written.at(-1) !== '\x15') return;
      shown = afterCtrlU(shown);
      if (terminal.written.filter((data) => data === '\x15').length === options.keyAtPress) terminal.userKey();
    };
    terminal.screenFor = (written) => {
      const insert = terminal.mode === 'normal' ? [] : [[{ text: '  -- INSERT --', dim: false }]];
      const screen = transcriptScreen([], written.length === 0 ? '' : shown, options.cols ?? 60);
      return { ...screen, rows: [...screen.rows, ...insert] };
    };
    return { ...sidecar({ terminal, clock, send: () => json(200, answer({ parts })) }), terminal };
  }

  it("takes Cowork's words back out with Ctrl+U, reading the box after each press, and returns the notes", async () => {
    const parts: TraySendAnswer['parts'] = [{ kind: 'typed', text: 'Notes on the intro (ts_1):\nsecond line' }, { kind: 'pasted', text: 'the intro' }];
    const { send, terminal, deliveries } = stoppedSend(parts, 'Notes on the intro (ts_1):\nsecond line');
    expect(await send(REQUEST)).toEqual({ ...returned('not_delivered'), ...STOPPED });
    expect(terminal.written.slice(1)).toEqual(['\x15', '\x15', '\x15']);
    expect(deliveries()).toEqual([NOT_DELIVERED]);
  });

  it('presses nothing and returns the notes when the stop came before any write', async () => {
    const { send, terminal, deliveries } = stoppedSend(TRAY_PARTS, '');
    const shown = terminal.screenFor;
    /* The stop key lands while the screen is read before typing. */
    terminal.screenFor = (written) => {
      if (terminal.screenReads.length === 2) terminal.coworkStop();
      return shown(written);
    };
    expect(await send(REQUEST)).toEqual({ ...returned('not_delivered'), ...STOPPED });
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([NOT_DELIVERED]);
  });

  it.each<[string, string, { mode?: EditorMode; keyAtPress?: number }, number]>([
    ["words that aren't only Cowork's", 'my draft Notes on the intro (ts_1):', {}, 0],
    ['a vim launch, where Ctrl+U is not known to delete', 'Notes on the intro (ts_1):', { mode: 'vim' }, 0],
    ["the user's key between presses", 'Notes on the intro (ts_1):\nsecond line', { keyAtPress: 1 }, 1],
  ])('leaves the words and says so for %s', async (_name, box, options, presses) => {
    const parts: TraySendAnswer['parts'] = [{ kind: 'typed', text: 'Notes on the intro (ts_1):\nsecond line' }, { kind: 'pasted', text: 'the intro' }];
    const { send, terminal, deliveries } = stoppedSend(parts, box, options);
    expect(await send(REQUEST)).toEqual(leftover({ ...returned('input_not_clear'), ...STOPPED }));
    expect(terminal.written.filter((data) => data === '\x15')).toHaveLength(presses);
    expect(deliveries()).toEqual([KEPT_WORDS]);
  });

  /* Send anyway types after the user's draft on the draft's line, where
     Ctrl+U would take the draft with Cowork's words, whatever the draft
     shows: a paste's placeholder, marks with no letter or digit, or words. */
  it.each(['[Pasted text #1 +3 lines]', '... ', '👍 ', 'why '])(
    "presses nothing over the user's draft %j that Send anyway typed after, and says Cowork's words may be left",
    async (draft) => {
      let at = 0;
      const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
      const terminal = new FakeTerminal();
      terminal.prompt = { kind: 'draft' };
      let shown = `${draft}Notes on the intro (ts_1):`;
      terminal.afterWrite = (count) => {
        if (count === 1) terminal.coworkStop();
        if (terminal.written.at(-1) === '\x15') shown = afterCtrlU(shown);
      };
      terminal.screenFor = (written) => transcriptScreen([], written.length === 0 ? draft : shown, 60);
      const parts: TraySendAnswer['parts'] = [{ kind: 'typed', text: 'Notes on the intro (ts_1):\nsecond line' }, { kind: 'pasted', text: 'the intro' }];
      const { send, deliveries } = sidecar({ terminal, clock, send: () => json(200, answer({ parts })) });
      expect(await send({ ...REQUEST, sendAnyway: true, confirmedSessionId: SESSION })).toEqual(leftover({ ...returned('input_not_clear'), ...STOPPED }));
      expect(terminal.written).toEqual(['Notes on the intro (ts_1):\nsecond line']);
      expect(shown).toBe(`${draft}Notes on the intro (ts_1):`);
      expect(deliveries()).toEqual([KEPT_WORDS]);
    },
  );

  /* Each line Cowork wrote takes a press for each row it takes in the box,
     since Ctrl+U deletes only the row the cursor is on, and one for its line
     break, the last line's being a press to spare: TRAY_PARTS' first part,
     'Notes on the intro (ts_1):\n', holds two lines of one row, and
     WRAPPED_LINE wraps over four rows of the box at 60 columns, where a row
     holds 50 and FULL_ROW fills one exactly. Claude Code wraps at spaces,
     so a line of long words takes more rows than its width alone says: the
     304 characters of FIVE_URLS would fill three rows of 110 at 120
     columns, but each 60-character URL takes a row of its own, and at 60
     columns each is cut once, so they take ten rows. PATH_ROWS take five
     rows at 120 columns, one path a row, in 318 characters. */
  const WRAPPED_LINE = 'Read the notes on the intro and the notes on the middle, then tell me in one line each what they ask for and where the passage they point at starts and ends.';
  const FULL_ROW = 'Notes on the intro, the middle and the end, please';
  const FIVE_URLS = [1, 2, 3, 4, 5].map((n) => `https://docs.example.com/cowork/releases/2026-12/note-${n}.html`);
  const PATH_ROWS = [
    'Read /home/dev/projects/cowork/src/main/factory/tray-send.test.ts,', '/home/dev/projects/cowork/src/main/factory/redirects.test.ts,',
    '/home/dev/projects/cowork/src/main/factory/agent-stop.test.ts,', '/home/dev/projects/cowork/src/main/factory/launcher.test.ts and',
    '/home/dev/projects/cowork/src/main/factory/send-queue.test.ts.',
  ];
  it.each<[string, TraySendAnswer['parts'], string, number, number]>([
    ['two lines of one row', TRAY_PARTS, 'Notes on the intro (ts_1):', 60, 4],
    ['one line over four rows', [{ kind: 'typed', text: WRAPPED_LINE }], 'Read the notes on the intro and the notes on the', 60, 5],
    ['one line exactly as wide as a row', [{ kind: 'typed', text: FULL_ROW }], FULL_ROW, 60, 2],
    ['five URLs, one a row at 120 columns', [{ kind: 'typed', text: FIVE_URLS.join(' ') }], FIVE_URLS[0], 120, 6],
    ['five URLs, each cut once at 60 columns', [{ kind: 'typed', text: FIVE_URLS.join(' ') }], FIVE_URLS[0].slice(0, 50), 60, 11],
    ['five paths, one a row at 120 columns', [{ kind: 'typed', text: PATH_ROWS.join(' ') }], PATH_ROWS[0], 120, 6],
  ])('stops after the presses the words could need when the box never empties: %s', async (_name, parts, box, cols, presses) => {
    const { send, terminal } = stoppedSend(parts, box, { cols });
    terminal.afterWrite = (count) => { if (count === 1) terminal.coworkStop(); };
    expect(await send(REQUEST)).toEqual(leftover({ ...returned('input_not_clear'), ...STOPPED }));
    expect(terminal.written.filter((data) => data === '\x15')).toHaveLength(presses);
  });

  /* A stop right after Cowork's first write, whose box shows `early` until
     `changeAt` ms after the stop and `late` from then on, as Claude Code
     drew the stopped turn's prompt back up to 1.6 s late in round 10's
     recordings, often after an empty box. */
  function lateRedraw(changeAt: number, early: string, late: string) {
    let at = 0;
    let stopAt: number | null = null;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    let box = early;
    let redrawn = false;
    terminal.afterWrite = (count) => {
      if (count === 1) {
        terminal.coworkStop();
        stopAt = at;
      }
      if (terminal.written.at(-1) === '\x15') box = afterCtrlU(box);
    };
    terminal.screenFor = () => {
      if (!redrawn && stopAt !== null && at - stopAt >= changeAt) {
        box = late;
        redrawn = true;
      }
      return transcriptScreen([], box, 60);
    };
    return { ...sidecar({ terminal, clock, send: () => json(200, answer({ parts: TRAY_PARTS })) }), terminal };
  }

  it.each([300, 700, 1_600])('reads the box until it stays unchanged, so words put back %i ms after the stop are taken out too', async (changeAt) => {
    const { send, terminal, deliveries } = lateRedraw(changeAt, '', 'Notes on the intro (ts_1):\n');
    expect(await send(REQUEST)).toEqual({ ...returned('not_delivered'), ...STOPPED });
    expect(terminal.written.slice(1)).toEqual(['\x15', '\x15']);
    expect(deliveries()).toEqual([NOT_DELIVERED]);
  });

  it('stops reading 300 ms after the stop once the stopped turn showed output, after which Claude Code puts nothing back', async () => {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    let stopAt: number | null = null;
    const reads: number[] = [];
    terminal.afterWrite = (count) => {
      if (count === 1) {
        terminal.coworkStop();
        stopAt = at;
      }
    };
    terminal.screenFor = () => {
      if (stopAt !== null) reads.push(at - stopAt);
      return transcriptScreen(['⏺ The turn streamed its reply.'], '', 60);
    };
    const { send } = sidecar({ terminal, clock, send: () => json(200, answer({ parts: TRAY_PARTS })) });
    expect(await send(REQUEST)).toEqual({ ...returned('not_delivered'), ...STOPPED });
    expect(Math.max(...reads)).toBeLessThan(500);
  });

  it('presses nothing and says the words may be left when the box still changes in the last 300 ms of the 2 s read', async () => {
    const { send, terminal, deliveries } = lateRedraw(1_850, '', 'Notes on the intro (ts_1):\n');
    expect(await send(REQUEST)).toEqual(leftover({ ...returned('input_not_clear'), ...STOPPED }));
    expect(terminal.written).not.toContain('\x15');
    expect(deliveries()).toEqual([KEPT_WORDS]);
  });

  it("reads the user's own key during the typing as theirs, and presses nothing", async () => {
    const { send, terminal } = stoppedSend(TRAY_PARTS, 'Notes on the intro (ts_1):');
    terminal.afterWrite = (count) => { if (count === 1) terminal.userKey(); };
    expect(await send(REQUEST)).toEqual(leftover(returned('input_not_clear')));
    expect(terminal.written).not.toContain('\x15');
  });
});

describe('a typed send a dialog with no hook holds', () => {
  const WRITTEN: TrayDelivery = { result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null };
  /* The effort nudge in the box's place, holding the message. */
  const NUDGE: ScreenSnapshot = {
    cols: 60,
    rows: ['❯ go on', '', '⏺ Done.', '─'.repeat(60), '  High effort uses more tokens per task than medium.', '  Sends when this closes: Notes on the intro', '  ❯ Apply (all models)']
      .map((text) => [{ text, dim: false }]),
  };

  /* An idle writer's send, typed, whose screen after Enter shows `after`
     for the count of writtens posted so far. */
  function held(after: (writtens: number) => ScreenSnapshot, state: (writtens: number) => TraySendState = () => 'typed') {
    let at = 0;
    let writtens = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    terminal.screenFor = (written) => (written.at(-1) === '\r' ? after(writtens) : inputScreen(boxText(written)));
    const harness = sidecar({
      terminal, clock, send: () => json(200, answer({ parts: TRAY_PARTS })),
      delivery: (delivery) => {
        if (delivery.result === 'written') writtens += 1;
        return json(200, { state: state(writtens) });
      },
    });
    return { ...harness, terminal, at: () => at };
  }

  /* Each repeat moves the sidecar's submit check of the typed send before
     it falls due, with room for the screen read and the post. */
  it("repeats written at most half the sidecar's submit check", () => {
    expect(WRITTEN_REPEAT_MS).toBeLessThanOrEqual(TRAY_SUBMIT_CHECK_SECONDS * 1_000 / 2);
  });

  it('posts the same written again every 15 s while the dialog holds the message, and stops once the message shows', async () => {
    const { send, deliveries, at } = held((writtens) => (writtens < 4 ? NUDGE : transcriptScreen([...ENTRY, '', '✻ Whirlpooling…'])));
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, WRITTEN, WRITTEN, WRITTEN]));
    await vi.waitFor(() => expect(at()).toBeGreaterThanOrEqual(4 * WRITTEN_REPEAT_MS));
    await new Promise((done) => setTimeout(done, 20));
    expect(deliveries()).toHaveLength(4);
  });

  it('stops once the sidecar answers the send other than typed', async () => {
    const { send, deliveries } = held(() => NUDGE, (writtens) => (writtens < 2 ? 'typed' : 'read'));
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, WRITTEN]));
    await new Promise((done) => setTimeout(done, 20));
    expect(deliveries()).toHaveLength(2);
  });

  it('posts at most 120 more, 30 minutes in all', async () => {
    const { send, deliveries } = held(() => NUDGE);
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    await vi.waitFor(() => expect(deliveries()).toHaveLength(121));
    await new Promise((done) => setTimeout(done, 20));
    expect(deliveries()).toHaveLength(121);
  });

  it('never posts again for a next_step send, a screen with no dialog, or a tab that ended', async () => {
    const working = held(() => NUDGE, () => 'next_step');
    expect(await working.send(REQUEST)).toEqual(typedAs('next_step'));
    const plain = held(() => inputScreen(''));
    expect(await plain.send(REQUEST)).toEqual(typedAs('typed'));
    const ended = held(() => NUDGE);
    ended.terminal.afterWrite = () => { if (ended.terminal.written.at(-1) === '\r') ended.terminal.live = false; };
    expect(await ended.send(REQUEST)).toEqual(typedAs('typed'));
    await new Promise((done) => setTimeout(done, 20));
    for (const each of [working, plain, ended]) expect(each.deliveries()).toEqual([WRITTEN]);
  });
});

/* A tray-shaped message: the send's lead line, a pasted passage and a
   note, and how the screen shows it. */
const TRAY_PARTS: TraySendAnswer['parts'] = [
  { kind: 'typed', text: 'Notes on the intro (ts_1):\n' },
  { kind: 'pasted', text: 'the intro' },
  { kind: 'typed', text: '\nMy note: tighten the opening line.' },
];
const LEAD = '❯ Notes on the intro (ts_1):';
const ENTRY = [LEAD, '  the intro', '  My note: tighten the opening line.'];
/* An empty input box under another prompt: the message is out of the box,
   and the screen shows nothing of it. */
const OUT = transcriptScreen(['❯ go on', '', '✻ Whirlpooling…'], '');

describe('the take-back reports', () => {
  const KEY_AT = new Date('2026-12-05T15:00:07.250Z');
  const RESTORED_AT = new Date('2026-12-05T15:00:07.410Z');
  const report = (evidence: TrayDelivery['evidence'], at = KEY_AT): TrayDelivery => (
    { result: 'taken_back', reason: null, at: at.toISOString(), entered_at: null, evidence }
  );
  const WRITTEN: TrayDelivery = { result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null };
  /* What the sidecar answers each report while the send stays open. */
  const OPEN = () => json(200, { state: 'next_step' });

  /* A send typed into a working writer; `onWritten` runs as the written
     delivery posts. */
  async function typed(parts: TraySendAnswer['parts'] = TRAY_PARTS, options: Partial<SidecarOptions> & { onWritten?: (terminal: FakeTerminal) => void } = {}) {
    let at = 0;
    const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; } };
    const terminal = new FakeTerminal();
    const { onWritten, ...rest } = options;
    const delivery = rest.delivery
      ?? ((posted: TrayDelivery) => json(200, posted.result === 'written' ? { state: 'next_step' } : { state: 'returned', reason: 'taken_back' }));
    const harness = sidecar({
      terminal, clock,
      send: () => json(200, answer({ parts, writer_state: 'working' })),
      ...rest,
      delivery: (posted, sendId) => {
        if (posted.result === 'written') onWritten?.(terminal);
        return delivery(posted, sendId);
      },
    });
    expect(await harness.send(REQUEST)).toEqual(typedAs('next_step'));
    return { ...harness, terminal };
  }

  it("arms the pty host's restore watch with the message as the screen check reads it, before Cowork's first write", async () => {
    const terminal = new FakeTerminal();
    let armed: { arm: RestoreArm; writes: number } | undefined;
    terminal.afterWrite = () => { armed ??= terminal.restoreWatches.get('ts_1'); };
    const harness = sidecar({ terminal, send: () => json(200, answer({ writer_state: 'working' })) });
    expect(await harness.send(REQUEST)).toEqual(typedAs('typed'));
    expect(armed).toEqual(expect.objectContaining({
      arm: { id: 'ts_1', message: screenMessage(writtenParts(answer().parts, 'claude_code', 'empty')) }, writes: 0,
    }));
  });

  /* Over an empty box the message's leading line breaks go nowhere
     (terminal-typing.ts), so the watch reads the message from its first
     words. */
  it("arms the restore watch with the message's first words after the line breaks it never types", async () => {
    const terminal = new FakeTerminal();
    let armed: { arm: RestoreArm; writes: number } | undefined;
    terminal.afterWrite = () => { armed ??= terminal.restoreWatches.get('ts_1'); };
    const parts: TraySendAnswer['parts'] = [{ kind: 'typed', text: '\r\n\nNotes on the intro (ts_1):' }, { kind: 'pasted', text: 'the intro' }];
    const harness = sidecar({ terminal, send: () => json(200, answer({ writer_state: 'working', parts })) });
    expect(await harness.send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal.written[0]).toBe('Notes on the intro (ts_1):');
    expect(armed?.arm.message).toEqual(screenMessage([{ kind: 'typed', text: 'Notes on the intro (ts_1):' }, { kind: 'pasted', text: 'the intro' }]));
  });

  it("reports each restore the host's watch sees, at the time its mirror drew it, after the written answer", async () => {
    const { terminal, deliveries } = await typed(TRAY_PARTS, { delivery: OPEN, onWritten: (fake) => fake.restore('ts_1', RESTORED_AT) });
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report('restored', RESTORED_AT)]));
    terminal.restore('ts_1', new Date('2026-12-05T15:00:09.000Z'));
    await vi.waitFor(() => expect(deliveries()).toEqual([
      WRITTEN, report('restored', RESTORED_AT), report('restored', new Date('2026-12-05T15:00:09.000Z')),
    ]));
  });

  it('keeps both watches through a returned answer, reports the next restore of the returned send, and ends them once a report answers it closed', async () => {
    const later = new Date('2026-12-05T15:00:09.000Z');
    let resolved = false;
    const { terminal, deliveries } = await typed(TRAY_PARTS, {
      delivery: (posted) => json(200, posted.result === 'written' ? { state: 'next_step' }
        : resolved ? { state: 'resolved' } : { state: 'returned', reason: 'taken_back' }),
    });
    terminal.restore('ts_1', RESTORED_AT);
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report('restored', RESTORED_AT)]));
    await new Promise((done) => setTimeout(done, 20));
    expect(terminal.takeBackWatches.size).toBe(1);
    /* The user's Enter on the restored message, and a hook that blocks it again. */
    terminal.restore('ts_1', later);
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report('restored', RESTORED_AT), report('restored', later)]));
    resolved = true;
    terminal.takeBackKey(KEY_AT, 'stop', OUT);
    await vi.waitFor(() => expect(terminal.stoppedRestores).toEqual(['ts_1']));
    expect(terminal.takeBackWatches.size).toBe(0);
    terminal.restore('ts_1', later);
    await new Promise((done) => setTimeout(done, 20));
    expect(deliveries()).toHaveLength(4);
  });

  it("reports the host's stop row under the message with evidence stopped", async () => {
    const { terminal, deliveries } = await typed(TRAY_PARTS, { delivery: OPEN });
    terminal.restore('ts_1', RESTORED_AT, 'stopped');
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report('stopped', RESTORED_AT)]));
  });

  it.each<[string, TakeBackKey['kind'], ScreenSnapshot | null, TrayDelivery['evidence']]>([
    ['Up on the message queued', 'up', transcriptScreen(['❯ go on', '', '⏺ Bash(ls)', '', ...ENTRY, '  ⎿  Queued · ctrl+x ctrl+s to send now']), 'queued'],
    ['Up on a screen with no queued row', 'up', transcriptScreen([...ENTRY, '', '✻ Whirlpooling…']), null],
    ["a stop key on the message's turn that showed nothing", 'stop', transcriptScreen([...ENTRY, '', '✻ Whirlpooling…', '  ⎿  Tip: Use /btw to ask a side question']), 'fresh'],
    ['a stop key on a screen that shows another prompt', 'stop', OUT, null],
    ['a stop key on the message queued, which Claude Code then sends', 'stop', transcriptScreen(['❯ go on', '', ...ENTRY, '  ⎿  Queued · ctrl+x ctrl+s to send now']), null],
    ['a stop key whose screen read gave nothing', 'stop', null, null],
  ])('reports %s with the evidence of the screen before it: %s', async (_name, kind, before, evidence) => {
    const { terminal, deliveries } = await typed(TRAY_PARTS, { delivery: OPEN });
    terminal.takeBackKey(KEY_AT, kind, before);
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report(evidence)]));
    await new Promise((done) => setTimeout(done, 20));
    expect(terminal.takeBackWatches.size).toBe(1);
  });

  it('reports no key of no take-back kind, and reads no box after any key', async () => {
    const { terminal, deliveries } = await typed(TRAY_PARTS, { delivery: OPEN });
    const reads = terminal.screenReads.length;
    terminal.takeBackKey(KEY_AT, 'other');
    terminal.takeBackKey(KEY_AT, 'up', OUT);
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report(null)]));
    expect(terminal.screenReads.length).toBe(reads);
  });

  it("stops the key reports, and keeps the restores, once a key's screen shows the message's turn showed something with nothing queued, until a restore", async () => {
    const { terminal, deliveries } = await typed(TRAY_PARTS, { delivery: OPEN });
    const later = new Date('2026-12-05T15:00:09.000Z');
    const last = new Date('2026-12-05T15:00:10.000Z');
    terminal.takeBackKey(KEY_AT, 'stop', transcriptScreen([...ENTRY, '', '⏺ The intro reads well.']));
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report(null)]));
    terminal.takeBackKey(later, 'up', OUT);
    terminal.restore('ts_1', later);
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report(null), report('restored', later)]));
    /* The box holds the message again, so a key can take it back again. */
    terminal.takeBackKey(last, 'up', OUT);
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report(null), report('restored', later), report(null, last)]));
  });

  it("arms no restore watch, and reports each up or stop key with no evidence, for a message the screen can't find", async () => {
    const { terminal, deliveries } = await typed([{ kind: 'pasted', text: '---' }], { delivery: OPEN });
    expect(terminal.restoreWatches.size).toBe(0);
    terminal.takeBackKey(KEY_AT, 'other');
    terminal.takeBackKey(KEY_AT, 'stop', transcriptScreen([LEAD, '', '✻ Whirlpooling…']));
    await vi.waitFor(() => expect(deliveries()).toEqual([WRITTEN, report(null)]));
  });

  it("ends the watches of a send the page's open sends no longer list, or whose terminal stopped", async () => {
    let open = ['ts_1'];
    const { terminal, reads } = await typed(TRAY_PARTS, {
      delivery: OPEN, openSendsPollMs: 5, sends: () => json(200, { sends: open.map((send_id) => ({ send_id })) }),
    });
    await vi.waitFor(() => expect(reads.filter((read) => read.path.startsWith(`${FACTORY_TRAY_SENDS_PATH}?`)).length).toBeGreaterThan(1));
    expect(reads.find((read) => read.path.startsWith(FACTORY_TRAY_SENDS_PATH))?.path).toBe(`${FACTORY_TRAY_SENDS_PATH}?page_id=pg_1&open=true`);
    expect(terminal.restoreWatches.size).toBe(1);
    open = [];
    await vi.waitFor(() => expect(terminal.stoppedRestores).toEqual(['ts_1']));
    expect(terminal.takeBackWatches.size).toBe(0);
    const polls = reads.length;
    await new Promise((done) => setTimeout(done, 30));
    expect(reads.length).toBe(polls);
    const second = await typed(TRAY_PARTS, { delivery: OPEN, openSendsPollMs: 5, sends: () => json(200, { sends: [{ send_id: 'ts_1' }] }) });
    second.terminal.live = false;
    await vi.waitFor(() => expect(second.terminal.stoppedRestores).toEqual(['ts_1']));
  });

  it.each<[string, () => Response]>([
    ['a 503', () => json(503, {})],
    ['a 404 with no refusal code', () => json(404, {})],
    ['a list it cannot read', () => json(200, { sends: [{ send_id: 'ts_1' }] })],
  ])('keeps the watches while the open sends list cannot be read: %s', async (_name, sends) => {
    const { terminal, reads } = await typed(TRAY_PARTS, { delivery: OPEN, openSendsPollMs: 5, sends });
    await vi.waitFor(() => expect(reads.filter((read) => read.path.startsWith(FACTORY_TRAY_SENDS_PATH)).length).toBeGreaterThan(2));
    expect(terminal.restoreWatches.size).toBe(1);
    expect(terminal.takeBackWatches.size).toBe(1);
  });

  /* The sidecar answers a purged page's list with its not_found refusal. */
  it("ends the watches of a page whose open sends list answers not_found, as a purged page's does", async () => {
    const { terminal } = await typed(TRAY_PARTS, { delivery: OPEN, openSendsPollMs: 5, sends: () => json(404, { detail: 'not_found' }) });
    await vi.waitFor(() => expect(terminal.stoppedRestores).toEqual(['ts_1']));
    expect(terminal.takeBackWatches.size).toBe(0);
  });

  /* The sidecar fails the report with 503 each time, so only the watch's
     end stops it: the sidecar closed the send for good, as the open sends
     poll says, or the watch ended, as when its terminal stopped running. */
  it.each<[string, (follow: { open: boolean; readonly terminal: FakeTerminal }) => void]>([
    ["the page's open sends no longer list its send", (follow) => { follow.open = false; }],
    ['its terminal stopped running, which ends its watch', (follow) => { follow.terminal.live = false; }],
  ])('stops posting a report again once %s', async (_name, stopFollowing) => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let at = 0;
      /* Each sleep yields to timers, so the open sends poll runs while the
         report posts again. */
      const clock: TypingClock = { now: () => at, sleep: async (ms) => { at += ms; await new Promise((done) => setTimeout(done, 0)); } };
      const follow = { open: true, terminal: new FakeTerminal() };
      const { terminal } = follow;
      const harness = sidecar({
        terminal, clock, openSendsPollMs: 5,
        send: () => json(200, answer({ parts: TRAY_PARTS, writer_state: 'working' })),
        delivery: (posted) => (posted.result === 'written' ? json(200, { state: 'next_step' }) : json(503, {})),
        sends: () => json(200, { sends: follow.open ? [{ send_id: 'ts_1', state: 'next_step' }] : [] }),
      });
      expect(await harness.send(REQUEST)).toEqual(typedAs('next_step'));
      terminal.takeBackKey(KEY_AT, 'up', OUT);
      await vi.waitFor(() => expect(harness.deliveries().length).toBeGreaterThan(3));
      /* While the list names the send, the report still posts again. */
      expect(terminal.takeBackWatches.size).toBe(1);
      stopFollowing(follow);
      await vi.waitFor(() => expect(terminal.stoppedRestores).toEqual(['ts_1']));
      await new Promise((done) => setTimeout(done, 10));
      const posts = harness.deliveries().length;
      await new Promise((done) => setTimeout(done, 30));
      expect(harness.deliveries()).toHaveLength(posts);
    } finally {
      log.mockRestore();
    }
  });
});

/* Round 10's keys, each reported through a send of its recorded message,
   with the screen right before the key. A key's truth is what the input box
   held 2.5 s after it; null where a second key came 150 ms later. The
   restores themselves are the pty host's watch's to report
   (restore-watch-replay.test.ts), so a key's own evidence never says
   `restored`, and a restoring key with no queued row or fresh turn before it
   reports no evidence. */
describe("the take-back evidence on round 10's recorded keys", () => {
  const KEY_AT = new Date('2026-12-05T15:00:07.250Z');

  it('never reports evidence a key that put nothing back: 18 of 34 restoring keys carry evidence, none of 14 others', async () => {
    const rows: Array<{ readonly label: string; readonly truth: string | null; readonly evidence: TrayDelivery['evidence'] }> = [];
    for (const key of await takeBackKeyScreens()) {
      const terminal = new FakeTerminal();
      const kind = key.key === 'up' || key.key === 'ctrl_p' ? 'up' : 'stop';
      const harness = sidecar({
        terminal,
        send: () => json(200, answer({ parts: [...key.message], writer_state: 'working' })),
        /* The key comes while the written delivery posts, as 250 ms after
           Enter it would. */
        delivery: (delivery) => {
          if (delivery.result !== 'written') return json(200, { state: 'returned', reason: 'taken_back' });
          terminal.takeBackKey(KEY_AT, kind, key.before);
          return json(200, { state: 'next_step' });
        },
      });
      expect(await harness.send(REQUEST)).toEqual(typedAs('next_step'));
      await vi.waitFor(() => expect(harness.deliveries()).toHaveLength(2));
      rows.push({ label: key.label, truth: key.truth, evidence: (harness.deliveries()[1] as TrayDelivery).evidence });
    }
    const tally = (truth: string | null, given: boolean) => rows.filter((row) => row.truth === truth && (row.evidence !== null) === given).length;
    expect(rows.filter((row) => row.evidence !== null && row.truth === 'not_restored')).toEqual([]);
    expect({ restoredWith: tally('restored', true), restoredWithout: tally('restored', false), notRestored: tally('not_restored', false) })
      .toEqual({ restoredWith: 18, restoredWithout: 16, notRestored: 14 });
    /* Two first Escs of Esc Esc on a turn that showed nothing, whose second
       Esc put the message back. */
    expect(rows.filter((row) => row.truth === null && row.evidence !== null).map((row) => [row.label, row.evidence])).toEqual([
      ['r10-120x32-3-escesc-first-esc', 'fresh'], ['r10-120x32-5-escesc-first-esc', 'fresh'],
    ]);
  }, 60_000);
});

describe('a writer factory-m0 paused', () => {
  const PAUSED: TrayDelivery = { result: 'queued', reason: 'writer_paused', at: null, entered_at: null, evidence: null };

  it("holds the send as input_not_clear, not writer_paused, while keys the user typed still wait to reach the tab", async () => {
    const terminal = new FakeTerminal();
    terminal.held = 'keys_waiting';
    const harness = sidecar({ terminal });
    expect(await harness.send(REQUEST)).toEqual(held('input_not_clear'));
    expect(harness.deliveries()).toEqual([{ ...PAUSED, reason: 'input_not_clear' }]);
    expect(terminal.written).toEqual([]);
  });

  it("holds as input_not_clear when keys wait to reach the tab after Cowork's first write failed", async () => {
    const terminal = new FakeTerminal();
    terminal.write = async () => {
      terminal.held = 'keys_waiting';
      return false;
    };
    const harness = sidecar({ terminal });
    expect(await harness.send(REQUEST)).toEqual(held('input_not_clear'));
    expect(harness.deliveries()).toEqual([{ ...PAUSED, reason: 'input_not_clear' }]);
  });

  it('holds the send with writer_paused and types nothing while factory-m0 holds the writer\'s input', async () => {
    const terminal = new FakeTerminal();
    terminal.held = 'writer_paused';
    const harness = sidecar({ terminal });
    expect(await harness.send(REQUEST)).toEqual(held('writer_paused'));
    expect(harness.deliveries()).toEqual([PAUSED]);
    expect(terminal.written).toEqual([]);
    expect(terminal.heldAsks).toEqual([0]);
  });

  /* A freeze that comes between the check and Cowork's first write. */
  it.each<[string, boolean, TraySendOutcome]>([
    ['holds with writer_paused', true, held('writer_paused')],
    ['answers not_delivered as before', false, returned('not_delivered')],
  ])("%s when Cowork's first write fails and factory-m0 holds the input: %s", async (_name, held, outcome) => {
    const terminal = new FakeTerminal();
    const write = terminal.write.bind(terminal);
    terminal.write = async (data) => {
      terminal.held = held ? 'writer_paused' : null;
      return terminal.held || terminal.written.length === 0 ? false : write(data);
    };
    const harness = sidecar({ terminal });
    expect(await harness.send(REQUEST)).toEqual(outcome);
    expect(terminal.written).toEqual([]);
  });

  it("names the leftover when factory-m0 holds the input after Cowork's first write", async () => {
    const terminal = new FakeTerminal();
    terminal.afterWrite = (count) => { if (count === 1) terminal.held = 'writer_paused'; };
    const write = terminal.write.bind(terminal);
    terminal.write = async (data) => (terminal.held ? false : write(data));
    const harness = sidecar({ terminal });
    expect(await harness.send(REQUEST)).toEqual(leftover(returned('input_not_clear')));
    /* Cowork's first key went in, so the box may hold its words: the hold
       names input_not_clear with `after_keys`, which returns the send. */
    expect(harness.deliveries()).toEqual([{ ...PAUSED, reason: 'input_not_clear', after_keys: true }]);
    expect(harness.joined).toEqual([]);
  });
});

describe('a writer factory-m0 froze and thawed', () => {
  /* A writer whose prompt the real counter reads, frozen once, whose screen
     shows an empty box under a turn the user stopped, over `footer`. */
  function thawed(footer: readonly string[], mode: EditorMode, writerState: TraySendAnswer['writer_state']) {
    const counter = createRedirectCounter({
      fetch: vi.fn(async () => Response.json({ recorded: true })),
      origin: () => ORIGIN, headers: () => ({}), now: () => new Date(AT), timeoutMs: 1_000,
    });
    counter.pause(SESSION);
    const terminal = new FakeTerminal();
    terminal.mode = mode;
    terminal.promptInput = (context) => counter.promptInput(SESSION, { ...context, permissionMode: null });
    terminal.screenFor = (written) => interruptedScreen(footer, boxText(written));
    const harness = sidecar({ terminal, send: () => json(200, answer({ writer_state: writerState })) });
    return { ...harness, terminal };
  }

  it.each(NO_IDLE_SIGN_FOOTERS)('types after an interrupted turn under %s once the box reads clear and the sidecar answers the writer idle', async (_name, footer, mode) => {
    const { send, terminal } = thawed(footer, mode, 'idle');
    expect(await send(REQUEST)).toEqual(typedAs('typed'));
    expect(terminal.written).toEqual(['Notes on the intro (ts_1):', '\x1b[200~the intro\x1b[201~', '\r']);
  });

  it.each(NO_IDLE_SIGN_FOOTERS)("holds as input_not_clear after an interrupted turn under %s while the sidecar answers the writer working", async (_name, footer, mode) => {
    const { send, terminal, deliveries } = thawed(footer, mode, 'working');
    expect(await send(REQUEST)).toEqual(held('input_not_clear', 'ts_1', 'paused', 'writer_busy'));
    expect(terminal.written).toEqual([]);
    expect(deliveries()).toEqual([{ result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }]);
  });
});

describe('the open-send cap', () => {
  const LIMITED: TrayDelivery = { result: 'queued', reason: 'open_sends_limit', at: null, entered_at: null, evidence: null };
  const OTHER = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
  const OPEN_MAX = RESTORE_WATCHES_MAX - TRAY_REOPENABLE_KEPT;
  const LATER = new Date('2026-12-05T15:00:09.000Z');

  /* A tab whose sidecar answers each report by the send: `returned` sends
     come back taken_back, which a resubmit may still read, and `closed`
     ones resolved. */
  function capped() {
    let sent = 0;
    const returned = new Set<string>();
    const closed = new Set<string>();
    const terminal = new FakeTerminal();
    const harness = sidecar({
      terminal,
      send: () => json(200, answer({ send_id: `ts_${++sent}` })),
      delivery: (delivery, sendId) => json(200, delivery.result === 'written' ? { state: 'typed' }
        : delivery.result !== 'taken_back' ? { state: 'returned', reason: delivery.reason }
          : closed.has(sendId) ? { state: 'resolved' } : returned.has(sendId) ? { state: 'returned', reason: 'taken_back' } : { state: 'typed' }),
    });
    return { ...harness, terminal, returned, closed, sentSoFar: () => sent };
  }

  it(`holds a send that would take a tab past ${OPEN_MAX} open sends with open_sends_limit, and types again once one closes`, async () => {
    const harness = capped();
    const { terminal } = harness;
    for (let i = 1; i <= OPEN_MAX; i += 1) expect(await harness.send(REQUEST)).toEqual(typedAs('typed', `ts_${i}`));
    const writes = terminal.written.length;
    expect(await harness.send(REQUEST)).toEqual(returned('open_sends_limit', `ts_${OPEN_MAX + 1}`));
    expect(harness.deliveries().at(-1)).toEqual(LIMITED);
    expect(terminal.written).toHaveLength(writes);
    /* Another tab's sends count apart. */
    const other = sidecar({ terminal, sessionId: OTHER, send: () => json(200, answer({ send_id: 'ts_other', session_id: OTHER })) });
    expect(await other.send(REQUEST)).toEqual(typedAs('typed', 'ts_other'));
    /* A report answered closed, once the message left the box and the
       queue, ends one watch, which makes room. */
    harness.closed.add('ts_1');
    terminal.restore('ts_1', LATER);
    await vi.waitFor(() => expect(terminal.stoppedRestores).toContain('ts_1'));
    expect(await harness.send(REQUEST)).toEqual(typedAs('typed', `ts_${OPEN_MAX + 2}`));
  });

  it(`counts no returned send a resubmit may still read, and ends the oldest turn-only watch to keep a tab at ${RESTORE_WATCHES_MAX} watches`, async () => {
    const harness = capped();
    const { terminal } = harness;
    for (let i = 1; i <= OPEN_MAX; i += 1) await harness.send(REQUEST);
    /* TRAY_REOPENABLE_KEPT sends come back taken_back: none of them counts as open. */
    for (let i = 1; i <= TRAY_REOPENABLE_KEPT; i += 1) {
      harness.returned.add(`ts_${i}`);
      terminal.restore(`ts_${i}`, LATER);
    }
    await vi.waitFor(() => expect(harness.deliveries().filter((delivery) => (delivery as TrayDelivery).result === 'taken_back')).toHaveLength(TRAY_REOPENABLE_KEPT));
    for (let i = 1; i <= TRAY_REOPENABLE_KEPT; i += 1) expect(await harness.send(REQUEST)).toEqual(typedAs('typed', `ts_${OPEN_MAX + i}`));
    expect(terminal.restoreWatches.size).toBe(RESTORE_WATCHES_MAX);
    expect(await harness.send(REQUEST)).toEqual(returned('open_sends_limit', `ts_${RESTORE_WATCHES_MAX + 1}`));
    /* The sidecar closes an open send while its message still sits in the
       box: its watch keeps reporting for the turns alone, and still takes
       its place. */
    const box = terminal.screenFor;
    terminal.screenFor = () => inputScreen('Notes on the intro (ts_1):the intro');
    harness.closed.add(`ts_${OPEN_MAX}`);
    terminal.restore(`ts_${OPEN_MAX}`, LATER);
    await vi.waitFor(() => expect(harness.deliveries().filter((delivery) => (delivery as TrayDelivery).result === 'taken_back')).toHaveLength(TRAY_REOPENABLE_KEPT + 1));
    await new Promise((done) => setTimeout(done, 20));
    expect(terminal.restoreWatches.has(`ts_${OPEN_MAX}`)).toBe(true);
    terminal.restore(`ts_${OPEN_MAX}`, new Date('2026-12-05T15:00:10.000Z'));
    await vi.waitFor(() => expect(harness.deliveries().filter((delivery) => (delivery as TrayDelivery).result === 'taken_back')).toHaveLength(TRAY_REOPENABLE_KEPT + 2));
    /* One open send fewer, so the next send types, and ends that turn-only
       watch to keep the tab at RESTORE_WATCHES_MAX. */
    terminal.screenFor = box;
    expect(await harness.send(REQUEST)).toEqual(typedAs('typed', `ts_${RESTORE_WATCHES_MAX + 2}`));
    expect(terminal.stoppedRestores).toContain(`ts_${OPEN_MAX}`);
    expect(terminal.restoreWatches.size).toBe(RESTORE_WATCHES_MAX);
  });
});

describe('a take-back key evidence from the screen before it', () => {
  it.each<[TakeBackKey['kind'] & ('up' | 'stop'), boolean, 'nothing' | 'output' | null, TrayDelivery['evidence']]>([
    ['up', true, null, 'queued'],
    ['up', false, 'output', null],
    ['up', false, 'nothing', null],
    ['stop', true, null, null],
    ['stop', true, 'nothing', null],
    ['stop', false, 'output', null],
    ['stop', false, 'nothing', 'fresh'],
    ['stop', false, null, null],
  ])('%s, queued %s, after %s', (kind, queued, after, expected) => {
    expect(takeBackEvidence(kind, { queued, after })).toEqual(expected);
  });

  it('reads the message as Cowork types it: typed words as their keys and pasted text as the paste holds it', () => {
    expect(writtenParts([{ kind: 'typed', text: 'ts_1: notes\x07 on a.md.\n' }, { kind: 'pasted', text: 'x\x1by' }], 'claude_code', 'empty'))
      .toEqual([{ kind: 'typed', text: 'ts_1: notes on a.md.\n' }, { kind: 'pasted', text: 'xy' }]);
    expect(readTakeBackScreen(transcriptScreen([LEAD, '', '✻ Whirlpooling…']), screenMessage(writtenParts(TRAY_PARTS.slice(0, 1), 'claude_code', 'empty'))))
      .toEqual({ queued: false, after: 'nothing' });
  });
});

describe("the agent list's hold", () => {
  const CLEAR: ScreenVerdict = { kind: 'clear' };
  const DIALOG: ScreenVerdict = { kind: 'blocked', blocker: 'dialog' };
  const MENU: ScreenVerdict = { kind: 'blocked', blocker: 'menu' };
  const TEXT: ScreenVerdict = { kind: 'text', glyphShown: true };
  /* The list holds only where the screen shows something over the box. */
  it.each<[string, Partial<ClaudeAgentRead> | null, 'idle' | 'working', 'idle' | 'working' | null, ScreenVerdict, string | null]>([
    ['no read', null, 'idle', null, MENU, null],
    ['a row that waits on the user, over a dialog', { waitingFor: 'permission prompt' }, 'idle', 'idle', DIALOG, 'needs_you'],
    ['a row that waits on the user, over a menu', { waitingFor: 'permission prompt' }, 'idle', null, MENU, 'needs_you'],
    ['a row that waits on the user, over text in the box', { waitingFor: 'permission prompt' }, 'idle', null, TEXT, null],
    ['a busy row the sidecar answered idle, screen working, over text in the box', { status: 'busy' }, 'idle', 'working', TEXT, null],
    ['a row that waits on the user, over a clear box', { waitingFor: 'permission prompt' }, 'idle', 'idle', CLEAR, null],
    ['a busy row that waits on the user, over a clear box with the turn working', { status: 'busy', waitingFor: 'permission prompt' }, 'working', 'working', CLEAR, null],
    ['a busy row the sidecar answered idle, screen working, over a menu', { status: 'busy' }, 'idle', 'working', MENU, 'no_input_state'],
    ["a busy row the sidecar answered idle, screen can't tell, over a menu", { status: 'busy' }, 'idle', null, MENU, 'no_input_state'],
    ['a busy row the sidecar answered idle, screen working, over a clear box', { status: 'busy' }, 'idle', 'working', CLEAR, null],
    ["a busy row the sidecar answered idle, screen can't tell, over a clear box", { status: 'busy' }, 'idle', null, CLEAR, null],
    ['a busy row the sidecar answered idle, screen idle', { status: 'busy' }, 'idle', 'idle', MENU, null],
    ['a busy row the sidecar answered working', { status: 'busy' }, 'working', 'working', MENU, null],
    ['an idle row', {}, 'idle', null, MENU, null],
  ])('%s', (_name, read, writerState, screenTurn, verdict, hold) => {
    expect(agentListHold(read && agentRead(read), writerState, screenTurn, verdict)).toBe(hold);
  });
});

describe('what desktop main reports', () => {
  /* The part a stopped typing wrote, or may have, before it stopped. */
  const SOME_WRITTEN = [{ kind: 'typed', text: 'Notes on the intro (ts_1):' }] as const;

  it.each([
    ['a confirmed Enter', { kind: 'submitted', confirmed: true, enteredAt: ENTERED }, false, { result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }],
    ['an Enter whose receipt was lost, on a live terminal', { kind: 'submitted', confirmed: false, enteredAt: ENTERED }, true, { result: 'written', reason: null, at: null, entered_at: ENTERED, evidence: null }],
    ['an Enter whose receipt was lost, on an ended terminal', { kind: 'submitted', confirmed: false, enteredAt: ENTERED }, false, { result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null }],
    ['a refused message', { kind: 'refused', reason: 'command' }, true, { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }],
    ['a stop after the process ended', { kind: 'stopped', cause: 'write_failed', wrote: true, written: SOME_WRITTEN }, false, { result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null }],
    ["a stop for the user's keys before any write", { kind: 'stopped', cause: 'user_input', wrote: false, written: [] }, true, { result: 'queued', reason: 'unsent_text', at: null, entered_at: null, evidence: null }],
    ["a stop for the user's keys after part of the message", { kind: 'stopped', cause: 'user_input', wrote: true, written: SOME_WRITTEN }, true, { result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }],
    ['a failed write after part of the message', { kind: 'stopped', cause: 'write_failed', wrote: true, written: SOME_WRITTEN }, true, { result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }],
    ['a failed first write', { kind: 'stopped', cause: 'write_failed', wrote: false, written: [] }, true, { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null }],
    ['a stop for the screen after part of the message', { kind: 'stopped', cause: 'screen', wrote: true, written: SOME_WRITTEN }, true, { result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }],
    ['a stop for the screen before any write', { kind: 'stopped', cause: 'screen', wrote: false, written: [] }, true, { result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null }],
    ['a stop for the screen after the process ended', { kind: 'stopped', cause: 'screen', wrote: true, written: SOME_WRITTEN }, false, { result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null }],
  ] as const)('%s', (_name, result, running, delivery) => {
    expect(deliveryFor(result, running)).toEqual(delivery);
  });
});

describe("the window's request", () => {
  it('reads a well-formed request', () => {
    expect(readTraySendRequest(REQUEST)).toEqual(REQUEST);
  });

  it('reads a note on the last line a send names', () => {
    const request = { ...REQUEST, notes: [{ note_id: 'tn_1', resolved_version: 1, line: TRAY_LINE_MAX, number: 1 }] };
    expect(readTraySendRequest(request)).toEqual(request);
  });

  it.each([
    ['no page', { ...REQUEST, pageId: '' }],
    ['no notes', { ...REQUEST, notes: [] }],
    ['too many notes', { ...REQUEST, notes: Array.from({ length: 201 }, (_, i) => ({ note_id: `tn_${i}`, resolved_version: 1, line: 1 })) }],
    ['a note with no id', { ...REQUEST, notes: [{ resolved_version: 1, line: 1 }] }],
    ['a note on version 0', { ...REQUEST, notes: [{ note_id: 'tn_1', resolved_version: 0, line: 1 }] }],
    ['a note on a fractional line', { ...REQUEST, notes: [{ note_id: 'tn_1', resolved_version: 1, line: 1.5 }] }],
    ['a note past the last line a send names', { ...REQUEST, notes: [{ note_id: 'tn_1', resolved_version: 1, line: TRAY_LINE_MAX + 1, number: 1 }] }],
    ['a note with no tray number', { ...REQUEST, notes: [{ note_id: 'tn_1', resolved_version: 1, line: 1 }] }],
    ['a note numbered 0', { ...REQUEST, notes: [{ note_id: 'tn_1', resolved_version: 1, line: 1, number: 0 }] }],
    ['a sendAnyway that is not a boolean', { ...REQUEST, sendAnyway: 'yes' }],
    ['no object', 'pg_1'],
  ])('refuses %s', (_name, request) => {
    expect(readTraySendRequest(request)).toBeNull();
  });

  it('keeps only the fields the contract names', () => {
    expect(parseTraySendAnswer({ ...answer(), extra: 'x' })).toEqual(answer());
  });

  it("reads a Retry's request, and refuses one with a field out of type", () => {
    expect(readTrayRetryRequest({ ...RETRY, extra: 1 })).toEqual(RETRY);
    for (const bad of [{ ...RETRY, sendId: '' }, { ...RETRY, sessionId: 'tab-1' }, { ...RETRY, pageId: 7 }, { ...RETRY, noteCount: 0 }, { ...RETRY, noteCount: 201 },
      { ...RETRY, notes: undefined }, { ...RETRY, notes: [{ note_id: 'tn_1', resolved_version: 0, line: 7 }] },
      { ...RETRY, notes: [{ note_id: 'tn_1', resolved_version: 4, line: 0 }] }]) {
      expect(readTrayRetryRequest(bad)).toBeNull();
    }
  });
});

const RETRY = { sendId: 'ts_1', sessionId: SESSION, pageId: 'pg_1', noteCount: 2, notes: [{ note_id: 'tn_1', resolved_version: 4, line: 7 }] };

describe('Retry and Ask again', () => {
  it('makes attempt ids the release pattern takes', () => {
    expect(newReleaseAttemptId()).toMatch(TRAY_RELEASE_ATTEMPT_ID_PATTERN);
  });

  it("posts the retry route once with an attempt id and the writer's screen, and types a to_type answer as a send's", async () => {
    const { calls, typing, terminal, deliveries } = sidecar();
    expect(await typing.retry(RETRY)).toEqual(typedAs('typed'));
    const posts = calls.filter((call) => RETRY_PATH.test(call.path));
    expect(posts).toEqual([expect.objectContaining({
      method: 'POST', path: '/api/v1/factory/library/tray/sends/ts_1/retry',
      body: {
        screen: { session_id: SESSION, turn: 'idle', box: 'clear' }, attempt_id: `ra_${'1'.padStart(32, '0')}`,
        notes: [{ note_id: 'tn_1', resolved_version: 4, line: 7 }],
      },
    })]);
    expect(posts[0].headers).toMatchObject({ 'x-cowork-app-secret': 'secret-1' });
    expect(terminal?.written.join('')).toContain('Notes on the intro (ts_1):');
    expect(deliveries()).toEqual([expect.objectContaining({ result: 'written' })]);
  });

  it('joins the writer\'s queue for a queued answer, with the note count the window gave', async () => {
    const { typing, joined, terminal } = sidecar({ retry: () => json(200, answer({ delivered: 'queued', reason: 'needs_you', writer_state: null, parts: [] })) });
    expect(await typing.retry(RETRY)).toEqual(held('needs_you'));
    expect(joined).toEqual([expect.objectContaining({ sendId: 'ts_1', pageId: 'pg_1', noteCount: 2, reason: 'needs_you' })]);
    expect(terminal?.written).toEqual([]);
  });

  it('gives the notes back for a held answer and a stale_passage refusal, under the send id', async () => {
    const heldBack = sidecar({ retry: () => json(200, answer({ delivered: 'held', reason: 'tab_gone', writer_state: null, parts: [] })) });
    expect(await heldBack.typing.retry(RETRY)).toEqual(returned('tab_gone'));
    const stale = sidecar({ retry: () => json(422, { detail: { notes: ['tn_2'] } }, { 'X-Cowork-Reason': 'stale_passage' }) });
    expect(await stale.typing.retry(RETRY))
      .toEqual({ kind: 'returned', sendId: 'ts_1', agentName: null, reason: 'stale_passage', staleNoteIds: ['tn_2'] });
    expect(stale.terminal?.written).toEqual([]);
  });

  it.each([
    ['send_not_retryable', 409],
    ['not_found', 404],
  ] as const)('answers not_retryable for a %s refusal and types nothing', async (detail, status) => {
    const { typing, terminal } = sidecar({ retry: () => json(status, { detail }) });
    expect(await typing.retry(RETRY)).toEqual({ kind: 'not_retryable' });
    expect(terminal?.written).toEqual([]);
  });

  it('names the same attempt again after an answer that never came, and a new one after an answer', async () => {
    const answers = [() => { throw new Error('timeout'); }, () => json(502, {}), () => json(200, answer()), () => json(200, answer())];
    const bodies: unknown[] = [];
    const { typing } = sidecar({ retry: (body) => { bodies.push(body); return answers[bodies.length - 1](); } });
    expect(await typing.retry(RETRY)).toEqual(UNAVAILABLE);
    expect(await typing.retry(RETRY)).toEqual(UNAVAILABLE);
    expect(await typing.retry(RETRY)).toEqual(typedAs('typed'));
    await typing.retry(RETRY);
    const ids = bodies.map((body) => (body as { attempt_id: string }).attempt_id);
    expect(ids).toEqual([ids[0], ids[0], ids[0], `ra_${'2'.padStart(32, '0')}`]);
  });

  it('types nothing for an answer that names another send', async () => {
    const { typing, terminal } = sidecar({ retry: () => json(200, answer({ send_id: 'ts_2' })) });
    expect(await typing.retry(RETRY)).toEqual(UNAVAILABLE);
    expect(terminal?.written).toEqual([]);
  });
});

/* A send to an ended writer, Proposed until the user's go reopens it. */
const REOPEN = { ask_id: 'ask_reopen_1', opened_seq: 4, go: 'open' } as const;
const REOPEN_SEND = { sendId: 'ts_1', sessionId: SESSION, pageId: 'pg_1', noteCount: 2, notes: [{ note_id: 'tn_1', resolved_version: 4, line: 7 }] };

function proposedAnswer(harness: 'claude_code' | 'codex_tab' | 'codex_engine' | 'anton') {
  return {
    ...answer(), harness, delivered: 'proposed', reason: null, writer_state: null, parts: [], reopen: REOPEN,
    ...(harness === 'anton' && { conversation_id: SESSION, project_id: 'project-1', anton_attempt_id: null }),
  };
}

describe('a Proposed send', () => {
  it.each(['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const)(
    'answers proposed, with its reopen, for a send to an ended %s writer, and types and queues nothing',
    async (harness) => {
      const h = sidecar({ send: () => json(200, proposedAnswer(harness)) });
      expect(await h.send(REQUEST)).toEqual({ kind: 'proposed', sendId: 'ts_1', agentName: 'start-work-12', harness, reopen: REOPEN });
      expect(h.terminal?.written).toEqual([]);
      expect(h.joined).toEqual([]);
      expect(h.deliveries()).toEqual([]);
    },
  );

  it.each([
    ['no reopen', { reopen: undefined }],
    ['a reason', { reason: 'tab_gone' }],
    ['a writer state', { writer_state: 'idle' }],
    ['a reopen with no ask', { reopen: { ...REOPEN, ask_id: '' } }],
    ['a reopen with a go out of the list', { reopen: { ...REOPEN, go: 'maybe' } }],
    ['a reopen off for a reason out of the list', { reopen: { ...REOPEN, off: 'gone' } }],
  ])('is unavailable for a proposed answer with %s, for every harness', async (_name, change) => {
    for (const harness of ['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const) {
      const h = sidecar({ send: () => json(200, { ...proposedAnswer(harness), ...change }) });
      expect(await h.send(REQUEST)).toEqual(UNAVAILABLE);
      expect(h.terminal?.written).toEqual([]);
    }
  });

  it('refuses a reopen on an answer that is not proposed', () => {
    expect(parseTraySendAnswer({ ...answer(), reopen: REOPEN })).toBeNull();
    expect(parseTraySendAnswer(proposedAnswer('claude_code'))).toEqual({ ...answer(), delivered: 'proposed', reason: null, writer_state: null, parts: [], reopen: REOPEN });
  });

  it("reads a reopen's go and its off reason", () => {
    expect(readTrayReopen({ ...REOPEN, go: 'used', off: 'transcript_missing' })).toEqual({ ...REOPEN, go: 'used', off: 'transcript_missing' });
    expect(readTrayReopen({ ...REOPEN, opened_seq: 0 })).toBeNull();
  });

  it.each(TRAY_REOPEN_OFFS)('reads a reopen that is off for %s', (off) => {
    expect(readTrayReopen({ ...REOPEN, go: 'recorded', off, held_by: null })).toEqual({ ...REOPEN, go: 'recorded', off });
  });

  it("reads who holds the writer's branch, and refuses a holder that is not a name", () => {
    expect(readTrayReopen({ ...REOPEN, go: 'recorded', off: 'branch_held', held_by: 'Review' }))
      .toEqual({ ...REOPEN, go: 'recorded', off: 'branch_held', held_by: 'Review' });
    expect(readTrayReopen({ ...REOPEN, go: 'recorded', off: 'branch_held' })).toEqual({ ...REOPEN, go: 'recorded', off: 'branch_held' });
    expect(readTrayReopen({ ...REOPEN, off: null, held_by: null })).toEqual(REOPEN);
    expect(readTrayReopen({ ...REOPEN, go: 'recorded', off: 'branch_held', held_by: '' })).toBeNull();
    expect(readTrayReopen({ ...REOPEN, go: 'recorded', off: 'branch_held', held_by: ['Review'] })).toBeNull();
  });

  it("reads the composer's reopen send request with the notes the reader found again, and refuses a harness out of the list or a note that doesn't read", () => {
    expect(readTrayReopenSendRequest({ ...REOPEN_SEND, harness: 'anton', extra: 1 })).toEqual({ ...REOPEN_SEND, harness: 'anton' });
    expect(readTrayReopenSendRequest({ ...REOPEN_SEND, harness: 'terminal' })).toBeNull();
    expect(readTrayReopenSendRequest({ ...REOPEN_SEND, noteCount: 0 })).toBeNull();
    expect(readTrayReopenSendRequest({ ...REOPEN_SEND, notes: [{ note_id: 'tn_1' }] })).toBeNull();
    expect(readTrayReopenSendRequest({ ...REOPEN_SEND, notes: undefined })).toBeNull();
  });
});

describe("the reopen send route", () => {
  const native = { ...answer(), harness: 'codex_engine', writer_state: null, parts: [], recent_prompts: [], asked_since_prompt: false };

  it('posts the reopen route with the notes the reader found again and an attempt id, and types a to_type answer for a live writer as a retry\'s', async () => {
    const { calls, typing, terminal, deliveries } = sidecar();
    expect(await typing.reopenSend({ ...REOPEN_SEND, harness: 'claude_code' })).toEqual(typedAs('typed'));
    expect(calls.filter((call) => RETRY_PATH.test(call.path))).toEqual([expect.objectContaining({
      method: 'POST', path: '/api/v1/factory/library/tray/sends/ts_1/reopen',
      body: { screen: { session_id: SESSION, turn: 'idle', box: 'clear' }, attempt_id: `ra_${'1'.padStart(32, '0')}`, notes: REOPEN_SEND.notes },
    })]);
    expect(terminal?.written.join('')).toContain('Notes on the intro (ts_1):');
    expect(deliveries()).toEqual([expect.objectContaining({ result: 'written' })]);
  });

  it.each([['queued', 'next_step'], ['started', 'read']])('shows a Codex · MindsHub writer\'s %s answer without terminal input', async (delivered, state) => {
    const h = sidecar({ retry: () => json(200, { ...native, delivered }) });
    expect(await h.typing.reopenSend({ ...REOPEN_SEND, harness: 'codex_engine' })).toMatchObject({ kind: 'typed', state });
    expect(h.terminal?.written).toEqual([]);
  });

  it("hands an Anton writer's queued answer to the window's chat", async () => {
    const anton = { ...native, harness: 'anton', anton_attempt_id: 'ra_' + 'a'.repeat(32), conversation_id: SESSION, project_id: 'project-1',
      delivered: 'queued', parts: [{ kind: 'typed', text: 'Notes on the plan' }] };
    const h = sidecar({ retry: () => json(200, anton) });
    expect(await h.typing.reopenSend({ ...REOPEN_SEND, harness: 'anton' }))
      .toMatchObject({ kind: 'anton', conversationId: SESSION, projectId: 'project-1', text: 'Notes on the plan' });
    expect(h.terminal?.written).toEqual([]);
  });

  it.each(['reopen_unavailable', 'go_used', 'branch_not_held', 'skill_unavailable', 'team_sources_unreadable', 'checkout_unavailable'] as const)(
    'answers reopen_refused for a 409 %s, and types nothing',
    async (detail) => {
      const h = sidecar({ retry: () => json(409, { detail }) });
      expect(await h.typing.reopenSend({ ...REOPEN_SEND, harness: 'codex_engine' })).toEqual({ kind: 'reopen_refused', reason: detail });
      expect(h.terminal?.written).toEqual([]);
    },
  );

  it('keeps a reopen refusal out of Retry and Send to the coordinator, which never take one', async () => {
    const h = sidecar({ retry: () => json(409, { detail: 'go_used' }) });
    expect(await h.typing.retry(RETRY)).toEqual(UNAVAILABLE);
    expect(await h.typing.transfer({ sendId: 'ts_1', pageId: 'pg_1', noteCount: 1, notes: [] })).toEqual(UNAVAILABLE);
  });

});
