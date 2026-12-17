import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { fixtureScreens, inputScreen, type FixtureScreen } from '../../../tests/helpers/claudeScreens';
import {
  FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SEND_PATH, TRAY_HOLD_REASONS, type SendRecordWrite, type TrayHoldReason, type TrayDelivery, type HostedTraySendAnswer as TraySendAnswer,
} from '../../shared/factory-contract';
import type { SendQueueActionOutcome, SendTypeOutcome } from '../../shared/factory-send-queue';
import type { TraySendIpcRequest } from '../../shared/factory-tray';
import type { ClaudeAgentRead } from './agent-stop';
import { dialogShows, readScreenTurn, readScreenVerdict, type ScreenRead, type ScreenSnapshot, type ScreenVerdict } from './claude-screen';
import type { SidecarTarget } from './launch-client';
import type { InputHold, TypingTerminal } from './launcher';
import type { EditorMode, PromptInput } from './redirects';
import {
  createSendQueue, SEND_QUEUE_POLL_MS, type RecordAnswer, type SendQueue, type SendQueueClock, type SendQueueSidecar, type SidecarAnswer,
} from './send-queue';
import { PASTE_END, PASTE_START, type TypingClock } from './terminal-typing';
import { agentListHold, createTrayTyping, createTypingTurns, screenAllowsStart, type TabScreen, type TrayTyping } from './tray-send';

/*
 * Desktop main's typing gate, both ways: the checks it runs before it types
 * a tray send or a text send (the input hold, agentListHold, the prompt
 * input, the screen verdict, and Send now's dialog check). The base column
 * is the same checks' run at f8d1bb394 (factory-m0 before the send queue),
 * in fixtures/release-gate-base-f8d1bb394.json, captured from that commit's
 * own createTraySender, agentListHold and screen check by a throwaway copy
 * of this grid in a checkout of it. The screen rows of the later
 * pickers-2.1.349.ansi recording came the same way, from that commit's
 * screen check over the recording's bytes. The head runs its own functions over the
 * same grid, and its composite rows run the real tray typing and the real
 * send queue. Every changed cell must have its reason in EXPLAINED, and no
 * row the base held for a dialog may type at the head.
 * RELEASE_GATE_TABLE=<file> writes the changed cells' table for the PR body.
 */

/* ---- The grid (the same as the base capture's) ---- */

function agentRead(status: 'busy' | 'idle', waitingFor: string | null): ClaudeAgentRead {
  return { seq: 1, at: '2026-12-09T15:00:00.000Z', turnIndex: 1, harnessSessionId: null, status, waitingFor };
}
const AGENT_READS = {
  none: null,
  waiting: agentRead('busy', 'permission prompt'),
  busy: agentRead('busy', null),
  idle: agentRead('idle', null),
} as const satisfies Record<string, ClaudeAgentRead | null>;
type AgentKey = keyof typeof AGENT_READS;
const AGENT_KEYS = Object.keys(AGENT_READS) as AgentKey[];
const WRITER_STATES = ['idle', 'working', null] as const;
type WriterState = (typeof WRITER_STATES)[number];
const SCREEN_TURNS = ['idle', 'working', null] as const;
const PROMPTS = {
  clear: { kind: 'clear' },
  draft: { kind: 'draft' },
  not_clear: { kind: 'not_clear', cause: 'menu' },
} as const satisfies Record<string, PromptInput>;
type PromptKey = keyof typeof PROMPTS;
const PROMPT_KEYS = Object.keys(PROMPTS) as PromptKey[];
const INPUT_HOLDS = [null, 'writer_paused', 'keys_waiting'] as const satisfies readonly (InputHold | null)[];
const GATE_SCREENS = [
  'idle-empty', 'running-empty', 'draft', 'bash-dialog', 'ask-dialog', 'trust-dialog', 'auto-teach-dialog',
  'dialog-over-typed', 'slash-menu', 'unread',
] as const;
type GateScreen = (typeof GATE_SCREENS)[number];

interface GateInputs {
  readonly hold: InputHold | null;
  readonly prompt: PromptKey;
  readonly agent: AgentKey;
  readonly writer: WriterState;
  readonly screen: GateScreen;
}

function gateInputs(): GateInputs[] {
  const rows: GateInputs[] = [];
  for (const hold of INPUT_HOLDS) {
    for (const prompt of hold === null ? PROMPT_KEYS : (['clear'] as const)) {
      for (const agent of AGENT_KEYS) {
        for (const writer of WRITER_STATES) {
          for (const screen of GATE_SCREENS) rows.push({ hold, prompt, agent, writer, screen });
        }
      }
    }
  }
  return rows;
}

function gateKey(row: GateInputs): string {
  return `hold=${row.hold}|prompt=${row.prompt}|agent=${row.agent}|writer=${row.writer}|screen=${row.screen}`;
}

function verdictText(verdict: ScreenVerdict): string {
  if (verdict.kind === 'blocked') return `blocked:${verdict.blocker}`;
  return verdict.kind === 'text' ? `text:${verdict.glyphShown ? 'glyph' : 'no_glyph'}` : 'clear';
}

/* ---- The base capture ---- */

interface BaseCapture {
  readonly commit: string;
  readonly agentListHold: readonly { readonly agent: AgentKey; readonly writer: WriterState; readonly turn: (typeof SCREEN_TURNS)[number]; readonly hold: string | null }[];
  readonly screens: readonly {
    readonly label: string; readonly category: string | null; readonly editorMode: EditorMode; readonly verdict: string;
    readonly allowsStart: boolean; readonly allowsStartAnyway: boolean; readonly dialogShows: boolean; readonly turn: string | null;
  }[];
  readonly gate: readonly { readonly mode: 'tray' | 'tray_anyway'; readonly key: string; readonly cell: string }[];
}

/* ---- The head's typing, driven through createTrayTyping and createSendQueue ---- */

/* What the agent list's last poll reads, beside the fresh read the grid's
   `agent` names: the same; one that shows the writer waiting on the user, or
   idle, while the fresh read says otherwise; or none, as for a poll older
   than its 15 s. The base read the list fresh before every typing, so its
   column has no poll. */
const POLLS = ['same', 'waiting', 'idle', 'none'] as const;
type Poll = (typeof POLLS)[number];

/* How the head types: a new tray send; a new text send (the type IPC); a
   queued tray send or text send that the release check releases; and the
   user's Send now and Send anyway on a queued item. Each compares with the
   base's tray send, which typed after the user's draft for Send anyway. */
const HEAD_MODES = [
  'tray', 'text', 'release_tray', 'release_text', 'send_now_tray', 'send_now_text', 'send_anyway_tray', 'send_anyway_text',
] as const;
type HeadMode = (typeof HEAD_MODES)[number];
const BASE_MODE_OF: Record<HeadMode, 'tray' | 'tray_anyway'> = {
  tray: 'tray', text: 'tray', release_tray: 'tray', release_text: 'tray', send_now_tray: 'tray', send_now_text: 'tray',
  send_anyway_tray: 'tray_anyway', send_anyway_text: 'tray_anyway',
};

interface HeadRow extends GateInputs {
  readonly mode: HeadMode;
  readonly poll: Poll;
}

/* The agent read the row's last poll gives. */
function lastPollOf(row: { readonly agent?: string; readonly poll?: string }): AgentKey {
  return (row.poll === undefined || row.poll === 'same' ? row.agent : row.poll) as AgentKey;
}

/* The composite rows' screens that show a dialog at the base (dialogShows,
   or a `dialog` blocker): permission, question and trust dialogs. */
const DIALOG_SCREENS: readonly GateScreen[] = ['bash-dialog', 'ask-dialog', 'trust-dialog', 'auto-teach-dialog', 'dialog-over-typed'];

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const TARGET: SidecarTarget = { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer b-1' }, generation: 'gen-1' };
const ENTERED = '2026-12-09T15:00:01.000Z';
const WALL = '2026-12-09T15:00:00.000Z';
const SCOPE = 'account:org';
const RECORD_ID = `rec_${'1'.padStart(32, '0')}`;
const NOTES_LIST = { notes: [], writer: { session_id: SESSION, agent_name: 'build-7', harness: 'claude_code' }, returned: null };
const DELIVERY_PATH = /^\/api\/v1\/factory\/library\/tray\/sends\/([^/]+)\/delivery$/;
const REQUEST: TraySendIpcRequest = { pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], sendAnyway: false };
const PARTS: TraySendAnswer['parts'] = [{ kind: 'typed', text: 'Notes on the intro (ts_1):' }, { kind: 'pasted', text: 'the intro' }];
const TEXT = 'run the tests again';

function trayAnswer(writer: WriterState): TraySendAnswer {
  return {
    send_id: 'ts_1', session_id: SESSION, agent_name: 'build-7', harness: 'claude_code', delivered: 'to_type', reason: null,
    writer_state: writer, parts: PARTS, inline: true, asked_since_prompt: false, recent_prompts: [],
  };
}

function recordAnswer(overrides: Partial<RecordAnswer>): RecordAnswer {
  return {
    state: 'queued', reason: null, agentName: 'build-7', text: null, delivered: 'to_type', harness: 'claude_code', writerState: 'idle',
    askedSincePrompt: false, recentPrompts: [], ...overrides,
  };
}

function answered<T>(value: T): SidecarAnswer<T> {
  return { kind: 'answered', value, target: TARGET };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function boxText(written: readonly string[]): string {
  let pastes = 0;
  return written.slice(written.lastIndexOf('\r') + 1).map((data) => {
    if (!data.startsWith(PASTE_START)) return data;
    const breaks = data.slice(PASTE_START.length, -PASTE_END.length).split('\n').length - 1;
    pastes += 1;
    return `[Pasted text #${pastes}${breaks > 0 ? ` +${breaks} lines` : ''}]`;
  }).join('');
}

/* A writer's tab whose screen shows the row's screen until Cowork's first
   write, then Cowork's words in an empty box. */
class GridTerminal implements TypingTerminal {
  readonly harness = 'claude_code' as const;
  readonly written: string[] = [];
  constructor(
    private readonly first: ScreenSnapshot | null, private readonly mode: EditorMode,
    private readonly held: InputHold | null, private readonly prompt: PromptInput,
  ) {}
  async write(data: string) { this.written.push(data); return { writtenAt: ENTERED } as const; }
  async screen(): Promise<ScreenRead> {
    if (this.written.length > 0) return { kind: 'read', screen: inputScreen(boxText(this.written)) };
    return this.first ? { kind: 'read', screen: this.first } : { kind: 'unread', reason: 'timeout' };
  }
  promptInput(): PromptInput { return this.prompt; }
  watchTakeBack() { return () => {}; }
  watchRestore() { return () => {}; }
  submitHeld() { return false; }
  async editorMode() { return this.mode; }
  running() { return true; }
  planGoCommand() { return null; }
  planGoTyped() {}
  inputMark() { return 0; }
  typedSince() { return false; }
  stoppedSince() { return false; }
  userKeysSince() { return false; }
  toolPending() { return false; }
  async inputHold() { return this.held; }
}

function typingClock(): TypingClock {
  let at = 0;
  return { now: () => at, sleep: async (ms) => { at += ms; } };
}

/* Lets the queue's promise chains run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

/* The send queue's clock, whose timers run only as the run moves it on. */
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

/* The queue's sidecar: a release or a `queued` record write answers
   `to_type` with the row's writer state once `releases` is set, and holds
   the item for `holdFor` before. */
class GridSidecar implements SendQueueSidecar {
  calls = 0;
  releases = false;
  constructor(private readonly writer: WriterState, readonly holdFor: TrayHoldReason) {}
  async release() {
    this.calls += 1;
    return answered(this.releases ? trayAnswer(this.writer) : { ...trayAnswer(null), delivered: 'queued' as const, reason: this.holdFor });
  }
  async deliver() { this.calls += 1; return answered('returned' as const); }
  async editNotes() { this.calls += 1; return answered('queued' as const); }
  async writeRecord(_id: string, body: SendRecordWrite) {
    this.calls += 1;
    if (body.state !== 'queued') return answered(recordAnswer({ state: body.state, reason: body.reason, delivered: null, writerState: null }));
    return answered(this.releases
      ? recordAnswer({ writerState: this.writer })
      : recordAnswer({ delivered: 'queued', reason: this.holdFor, writerState: null }));
  }
  async takeRecord() { this.calls += 1; return answered('removed' as const); }
  async resolveRecord() { this.calls += 1; return answered('resolved' as const); }
  async recordWords() { this.calls += 1; return answered(null); }
  async queuedSends() { this.calls += 1; return answered({ traySends: [], records: [], returned: [] }); }
}

interface Rig {
  readonly terminal: GridTerminal;
  readonly typing: TrayTyping;
  readonly deliveries: TrayDelivery[];
  readonly queue: SendQueue;
  readonly sidecar: GridSidecar;
  readonly clock: ManualClock;
}

function rig(row: HeadRow, screens: ReadonlyMap<string, FixtureScreen>, holdFor: TrayHoldReason): Rig {
  const fixture = row.screen === 'unread' ? null : screens.get(row.screen)!;
  const terminal = new GridTerminal(fixture?.screen ?? null, fixture?.editorMode ?? 'normal', row.hold, PROMPTS[row.prompt]);
  const fresh = AGENT_READS[row.agent];
  const lastPoll = AGENT_READS[lastPollOf(row)];
  const deliveries: TrayDelivery[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    if ((init?.method ?? 'GET') === 'GET') {
      return url.pathname === FACTORY_TRAY_NOTES_PATH ? json(200, NOTES_LIST) : json(404, { detail: 'not_found' });
    }
    if (url.pathname === FACTORY_TRAY_SEND_PATH) return json(200, trayAnswer(row.writer));
    if (DELIVERY_PATH.test(url.pathname)) {
      const delivery = body as TrayDelivery;
      deliveries.push(delivery);
      const held = delivery.result === 'queued' && (TRAY_HOLD_REASONS as readonly unknown[]).includes(delivery.reason) && !delivery.after_keys;
      return json(200, { state: delivery.result === 'written' ? 'typed' : held ? 'queued' : 'returned', reason: delivery.reason, closed: false });
    }
    return json(404, {});
  };
  const clock = new ManualClock();
  const sidecar = new GridSidecar(row.writer, holdFor);
  let queue: SendQueue | null = null;
  const typing = createTrayTyping({
    fetch: fetch as unknown as typeof globalThis.fetch,
    sidecar: () => TARGET,
    terminal: () => terminal,
    readAgent: async (_sessionId, isFresh) => (isFresh ? fresh : lastPoll),
    typingTurns: createTypingTurns(),
    clock: typingClock(),
    wallClock: () => new Date(ENTERED),
    queue: {
      waiting: (sessionId) => queue!.waiting(sessionId),
      fence: () => queue!.fence(),
      join: (send, since) => queue!.join(send, since),
    },
  });
  queue = createSendQueue({
    sidecar,
    storeSidecar: () => sidecar,
    typing,
    terminal: () => terminal,
    resumable: () => false,
    readAgent: async (_sessionId, isFresh) => (isFresh ? fresh : lastPoll),
    clock,
    scope: () => SCOPE,
    newRecordId: () => RECORD_ID,
    newAttemptId: () => `ra_${'1'.padStart(32, '0')}`,
    push: () => {},
  });
  return { terminal, typing, deliveries, queue, sidecar, clock };
}

/* Queues one item of the kind, held for the rig's `holdFor`, and answers its
   id. */
async function queueItem(r: Rig, kind: 'tray' | 'text'): Promise<string> {
  if (kind === 'tray') {
    r.queue.join({
      sendId: 'ts_1', sessionId: SESSION, agentName: 'build-7', pageId: 'pg_1', noteCount: 1,
      reason: r.sidecar.holdFor,
    }, r.queue.fence());
    return 'ts_1';
  }
  const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
  if (outcome.kind !== 'queued') throw new Error(`the text didn't queue: ${outcome.kind}`);
  return outcome.id;
}

/* Runs the queue's work until nothing changes for two rounds. */
async function quiesce(r: Rig): Promise<void> {
  let last = '';
  for (let round = 0, still = 0; round < 50 && still < 2; round += 1) {
    await settle();
    const now = `${r.terminal.written.length}|${r.sidecar.calls}|${r.deliveries.length}`;
    still = now === last ? still + 1 : 0;
    last = now;
  }
}

function heldOf(r: Rig): string {
  const item = r.queue.snapshot().queues.flatMap((queue) => queue.items)[0];
  return item ? `held:${item.reason}` : 'left';
}

function actionCell(outcome: SendQueueActionOutcome): string {
  if (outcome.kind === 'queued') return `held:${outcome.reason}`;
  if (outcome.kind === 'refused') return outcome.refusal;
  return outcome.kind;
}

function typeCell(outcome: SendTypeOutcome): string {
  if (outcome.kind === 'queued') return `held:${outcome.reason}`;
  if (outcome.kind === 'refused') return outcome.refusal;
  if (outcome.kind === 'failed') return `failed:${outcome.failure}`;
  return outcome.kind;
}

/* `typed` once the gate let Cowork's first key through, else what held it:
   `held:<reason>`, or Send now's `dialog_open`. */
async function runHead(row: HeadRow, screens: ReadonlyMap<string, FixtureScreen>): Promise<string> {
  const kind = row.mode.endsWith('_text') || row.mode === 'text' ? 'text' : 'tray';
  const holdFor: TrayHoldReason = row.mode.startsWith('send_anyway') ? 'unsent_text' : 'no_input_state';
  const r = rig(row, screens, holdFor);
  try {
    if (row.mode === 'tray') {
      await r.typing.send(REQUEST);
      if (r.terminal.written.length > 0) return 'typed';
      const first = r.deliveries[0];
      return first ? `held:${first.reason ?? first.result}` : 'no_report';
    }
    if (row.mode === 'text') {
      r.sidecar.releases = true;
      const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
      return r.terminal.written.length > 0 ? 'typed' : typeCell(outcome);
    }
    const id = await queueItem(r, kind);
    r.sidecar.releases = true;
    if (row.mode.startsWith('release_')) {
      const before = r.sidecar.calls;
      await r.clock.advance(SEND_QUEUE_POLL_MS);
      await quiesce(r);
      /* Every row's check asks the sidecar, since `no_input_state` isn't
         one of desktop main's own hold reasons. */
      if (r.sidecar.calls === before) throw new Error(`no release check ran for ${gateKey(row)}`);
      return r.terminal.written.length > 0 ? 'typed' : heldOf(r);
    }
    const outcome = await r.queue.act({ action: row.mode.startsWith('send_now') ? 'send_now' : 'send_anyway', id });
    return r.terminal.written.length > 0 ? 'typed' : actionCell(outcome);
  } finally {
    r.queue.stop();
  }
}

/* What the head's release check reads of a tab's screen (tabScreen), for a
   tab that shows `screen`. */
async function tabScreenOf(fixture: FixtureScreen): Promise<TabScreen> {
  const r = rig(
    { mode: 'send_now_tray', poll: 'same', hold: null, prompt: 'clear', agent: 'none', writer: 'idle', screen: 'idle-empty' },
    new Map([['idle-empty', fixture]]), 'no_input_state',
  );
  try {
    return await r.typing.screen(SESSION);
  } finally {
    r.queue.stop();
  }
}

/* ---- The comparison ---- */

type Layer = 'agentListHold' | 'screen' | 'gate';

/* A cell's grid inputs as text: the agent read, writer state and screen
   turn of an agentListHold row; the fixture of a screen row; and the input
   hold, prompt, agent read, writer state, screen and last poll of a gate
   row. */
interface CellInputs {
  readonly agent?: string;
  readonly writer?: string;
  readonly turn?: string;
  readonly label?: string;
  readonly category?: string;
  readonly hold?: string;
  readonly prompt?: string;
  readonly screen?: string;
  readonly poll?: string;
}

interface Cell {
  readonly layer: Layer;
  /* The head's check or mode the cell runs. */
  readonly mode: string;
  readonly key: string;
  readonly base: string;
  readonly head: string;
  /* The base held the row for a dialog: the agent list's waitingFor, or a
     screen that shows a dialog (dialogShows) or a `dialog` blocker. */
  readonly baseHeldForDialog: boolean;
  readonly inputs: CellInputs;
}

/* A class of changed cells and why they changed. A cell matches when its
   layer and mode are among the entry's, its base and head values are among
   the entry's, and `matches` holds for its inputs. */
interface Explained {
  readonly layer: Layer;
  readonly modes: readonly string[];
  readonly bases: readonly string[];
  readonly heads: readonly string[];
  readonly when: string;
  readonly matches: (inputs: CellInputs) => boolean;
  readonly reason: string;
}

const SEND_NOW_MODES: readonly HeadMode[] = ['send_now_tray', 'send_now_text'];
const HELD = ['held:input_not_clear', 'held:needs_you', 'held:no_input_state', 'held:unsent_text', 'held:writer_paused'];

function onDialogScreen(inputs: CellInputs): boolean {
  return (DIALOG_SCREENS as readonly (string | undefined)[]).includes(inputs.screen);
}

const EXPLAINED: readonly Explained[] = [
  {
    layer: 'agentListHold', modes: ['send_now'], bases: ['no_input_state'], heads: ['null'],
    when: 'list reads busy, writer idle, screen turn not idle',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && i.turn !== 'idle',
    reason: "Send now passes `working` as the writer state, so the list's busy read holds nothing. Its waitingFor still holds.",
  },
  {
    layer: 'gate', modes: SEND_NOW_MODES, bases: ['held:no_input_state'], heads: ['typed'],
    when: 'list reads busy, writer idle, screen reads the turn working, no dialog on screen or in the last poll, prompt clear',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && lastPollOf(i) !== 'waiting' && !onDialogScreen(i),
    reason: "Send now types whatever the writer's turn. The base held this row only for the list's busy read, and every other check passes.",
  },
  {
    layer: 'gate', modes: SEND_NOW_MODES, bases: ['held:no_input_state'], heads: ['held:input_not_clear', 'held:unsent_text'],
    when: 'list reads busy, writer idle, no dialog on screen or in the last poll',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && lastPollOf(i) !== 'waiting' && !onDialogScreen(i),
    reason: 'The busy read no longer holds a Send now, so the prompt or screen check, which the base never reached, holds it. Nothing types.',
  },
  {
    layer: 'gate', modes: SEND_NOW_MODES, bases: HELD, heads: ['dialog_open'],
    when: 'the screen shows a dialog, the last poll shows the writer waiting, or the fresh read before the typing finds it waiting',
    matches: (i) => onDialogScreen(i) || lastPollOf(i) === 'waiting' || i.agent === 'waiting',
    reason: "Send now's dialog check runs before the typing's checks and refuses with `dialog_open` on tabScreen's dialog flag or the last poll's waitingFor, and Send now answers a `needs_you` hold from the typing's own fresh read the same way. The base held the same row with the first check it met. Nothing types.",
  },
  {
    layer: 'gate', modes: SEND_NOW_MODES, bases: ['typed'], heads: ['dialog_open'],
    when: 'the last poll shows the writer waiting, the fresh read does not, no dialog on screen',
    matches: (i) => i.poll === 'waiting' && i.agent !== 'waiting' && !onDialogScreen(i),
    reason: "New hold. Send now's dialog check trusts the last poll's waitingFor, up to 15 s old, and takes no fresh read, while the typing reads the list again. After the user answers a dialog, Send now answers `dialog_open` until the next poll lands.",
  },
];

/* Whether a cell's value lets the typing go on: no agent-list hold, a
   screen that allows the start or shows no dialog, or a first key typed. */
function lets(layer: Layer, mode: string, value: string): boolean {
  if (layer === 'agentListHold') return value === 'null';
  if (layer === 'gate') return value === 'typed';
  switch (mode) {
    case 'verdict': return value === 'clear' || value.startsWith('text:');
    case 'allowsStart': case 'allowsStartAnyway': case 'tabScreen.clear': return value === 'true';
    case 'dialogShows': case 'tabScreen.dialog': return value === 'false';
    case 'tabScreen.blocker': return value === 'null';
    default: return false;
  }
}

/* A row the base held for a dialog that the head lets through. */
function lostCatch(cell: Cell): boolean {
  return cell.baseHeldForDialog && !lets(cell.layer, cell.mode, cell.base) && lets(cell.layer, cell.mode, cell.head);
}

/* A row the base let through that the head holds. */
function newHold(cell: Cell): boolean {
  return lets(cell.layer, cell.mode, cell.base) && !lets(cell.layer, cell.mode, cell.head);
}

function explanationsOf(cell: Cell): Explained[] {
  return EXPLAINED.filter((entry) => entry.layer === cell.layer && entry.modes.includes(cell.mode)
    && entry.bases.includes(cell.base) && entry.heads.includes(cell.head) && entry.matches(cell.inputs));
}

/* What an entry's cells do: lose a catch, hold what the base typed, type
   what the base held for no dialog, or hold with another reason. */
function effectOf(matched: readonly Cell[]): string {
  const effects = new Set(matched.map((cell) => {
    if (lostCatch(cell)) return 'lost catch';
    if (newHold(cell)) return 'new hold';
    if (lets(cell.layer, cell.mode, cell.head)) return 'types now';
    return 'held, other reason';
  }));
  return [...effects].join(', ');
}

function cellText(cell: Cell): string {
  return `${cell.layer} ${cell.mode} ${cell.key}: ${cell.base} -> ${cell.head}`;
}

function inputsOf(row: { readonly [name in keyof CellInputs]: unknown }): CellInputs {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name, String(value)]));
}

describe('the release gate, both ways', () => {
  const base = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'release-gate-base-f8d1bb394.json'), 'utf8')) as BaseCapture;
  const cells: Cell[] = [];

  it('reads the base capture of f8d1bb394 over the same grid', () => {
    expect(base.commit).toBe('f8d1bb394');
    expect(base.agentListHold.map((row) => `${row.agent}|${row.writer}|${row.turn}`)).toEqual(
      AGENT_KEYS.flatMap((agent) => WRITER_STATES.flatMap((writer) => SCREEN_TURNS.map((turn) => `${agent}|${writer}|${turn}`))),
    );
    expect(base.gate.map((row) => `${row.mode}|${row.key}`)).toEqual(
      (['tray', 'tray_anyway'] as const).flatMap((mode) => gateInputs().map((row) => `${mode}|${gateKey(row)}`)),
    );
    expect(base.screens.filter((row) => (GATE_SCREENS as readonly string[]).includes(row.label) && (row.dialogShows || row.verdict === 'blocked:dialog'))
      .map((row) => row.label).sort()).toEqual([...DIALOG_SCREENS].sort());
  });

  it('runs agentListHold over the grid, and with the writer state Send now passes', () => {
    for (const row of base.agentListHold) {
      const read = AGENT_READS[row.agent];
      const inputs = inputsOf({ agent: row.agent, writer: row.writer, turn: row.turn });
      const key = `${row.agent}|${row.writer}|${row.turn}`;
      const baseHeldForDialog = row.hold === 'needs_you';
      cells.push({ layer: 'agentListHold', mode: 'check', key, base: String(row.hold), head: String(agentListHold(read, row.writer, row.turn)), baseHeldForDialog, inputs });
      /* Send now passes `working` whatever the writer's state. */
      cells.push({ layer: 'agentListHold', mode: 'send_now', key, base: String(row.hold), head: String(agentListHold(read, 'working', row.turn)), baseHeldForDialog, inputs });
    }
  });

  it('runs the screen verdict over every Claude Code screen fixture, and the release check\'s tab screen', async () => {
    const replayed = await fixtureScreens();
    expect(replayed.map((fixture) => fixture.label)).toEqual(base.screens.map((row) => row.label));
    for (const fixture of replayed) {
      const atBase = base.screens.find((row) => row.label === fixture.label)!;
      const verdict = readScreenVerdict(fixture.screen, fixture.editorMode);
      const baseHeldForDialog = atBase.dialogShows || atBase.verdict === 'blocked:dialog';
      const inputs = inputsOf({ label: fixture.label, category: atBase.category });
      const head = {
        verdict: verdictText(verdict), allowsStart: String(screenAllowsStart(verdict, false)),
        allowsStartAnyway: String(screenAllowsStart(verdict, true)), dialogShows: String(dialogShows(fixture.screen)),
        turn: String(readScreenTurn(fixture.screen, fixture.editorMode)),
      };
      for (const [check, value] of Object.entries(head)) {
        cells.push({ layer: 'screen', mode: check, key: fixture.label, base: String(atBase[check as keyof typeof atBase]), head: value, baseHeldForDialog, inputs });
      }
      /* The head's release check reads the tab through tabScreen: Send now
         refuses on its dialog flag, and the check holds unless it reads
         clear. The base column is the same reading of the base's own
         screen check: dialogShows, and the verdict. */
      const tab = await tabScreenOf(fixture);
      cells.push({ layer: 'screen', mode: 'tabScreen.dialog', key: fixture.label, base: String(atBase.dialogShows), head: String(tab.dialog), baseHeldForDialog, inputs });
      cells.push({ layer: 'screen', mode: 'tabScreen.clear', key: fixture.label, base: String(atBase.verdict === 'clear'), head: String(tab.clear), baseHeldForDialog, inputs });
      cells.push({
        layer: 'screen', mode: 'tabScreen.blocker', key: fixture.label,
        base: atBase.verdict.startsWith('blocked:') ? atBase.verdict.slice('blocked:'.length) : 'null', head: String(tab.blocker), baseHeldForDialog, inputs,
      });
    }
  });

  it.each(HEAD_MODES.map((mode) => [mode]))('runs the composite gate as %s', async (mode) => {
    const replayed = await fixtureScreens();
    const screens = new Map(replayed.map((screen) => [screen.label, screen]));
    const atBase = new Map(base.gate.filter((row) => row.mode === BASE_MODE_OF[mode]).map((row) => [row.key, row.cell]));
    for (const inputs of gateInputs()) {
      for (const poll of POLLS) {
        const row: HeadRow = { ...inputs, mode, poll };
        const baseCell = atBase.get(gateKey(inputs))!;
        const baseHeldForDialog = baseCell.startsWith('held:') && (baseCell === 'held:needs_you' || DIALOG_SCREENS.includes(inputs.screen));
        cells.push({
          layer: 'gate', mode, key: `${gateKey(inputs)}|poll=${poll}`, base: baseCell, head: await runHead(row, screens), baseHeldForDialog,
          inputs: inputsOf({ ...inputs, poll }),
        });
      }
    }
  }, 600_000);

  it('explains every changed cell', () => {
    const changed = cells.filter((cell) => cell.base !== cell.head);
    const unexplained = changed.filter((cell) => explanationsOf(cell).length !== 1);
    const matched = new Map<Explained, Cell[]>();
    for (const cell of changed) for (const entry of explanationsOf(cell)) matched.set(entry, [...(matched.get(entry) ?? []), cell]);
    if (process.env.RELEASE_GATE_TABLE) {
      const layers: Layer[] = ['agentListHold', 'screen', 'gate'];
      const count = (pick: (cell: Cell) => boolean) => layers.map((layer) => `${layer} ${cells.filter((cell) => cell.layer === layer && pick(cell)).length}`).join(', ');
      writeFileSync(process.env.RELEASE_GATE_TABLE, [
        '| Layer | Check or mode | Base | Head | When | Cells | Effect | Reason |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...EXPLAINED.map((entry) => {
          const cellsOf = matched.get(entry) ?? [];
          return `| ${entry.layer} | ${entry.modes.join(', ')} | ${entry.bases.map((value) => `\`${value}\``).join(', ')} | ${entry.heads.map((value) => `\`${value}\``).join(', ')} | ${entry.when} | ${cellsOf.length} | ${effectOf(cellsOf)} | ${entry.reason} |`;
        }),
        '',
        `Cells: ${cells.length} (${count(() => true)}).`,
        `Changed: ${changed.length} (${count((cell) => cell.base !== cell.head)}). Unexplained: ${unexplained.length}.`,
        `New holds: ${cells.filter(newHold).length}. Lost catches: ${cells.filter(lostCatch).length}.`,
        '',
      ].join('\n'));
    }
    expect(unexplained.map(cellText)).toEqual([]);
    expect(EXPLAINED.filter((entry) => !matched.has(entry)).map((entry) => `${entry.layer} ${entry.when}`)).toEqual([]);
  });

  it('types no row the base held for a dialog', () => {
    expect(cells.filter(lostCatch).map(cellText)).toEqual([]);
  });
});

/* A head the sidecar held with `needs_you` gets a fresh read of the agent
   list at its release check when its screen shows no dialog and the last
   poll shows the writer waiting (send-queue.ts's release). The sidecar then
   releases it here whatever the read, so only the typing's own checks stand
   between the release and Cowork's first key. */
describe('the needs_you release check over the grid', () => {
  it.each([['release_tray'], ['release_text']] as const)('types as %s only into a clear input whose fresh read waits on nothing', async (mode) => {
    const screens = new Map((await fixtureScreens()).map((screen) => [screen.label, screen]));
    const typed: GateInputs[] = [];
    for (const inputs of gateInputs()) {
      for (const poll of POLLS) {
        const r = rig({ ...inputs, mode, poll }, screens, 'needs_you');
        try {
          await queueItem(r, mode === 'release_text' ? 'text' : 'tray');
          r.sidecar.releases = true;
          await r.clock.advance(SEND_QUEUE_POLL_MS);
          await quiesce(r);
          if (r.terminal.written.length > 0) typed.push(inputs);
        } finally {
          r.queue.stop();
        }
      }
    }
    expect(typed.length).toBeGreaterThan(0);
    expect(typed.filter((row) => !['idle-empty', 'running-empty'].includes(row.screen) || row.agent === 'waiting'
      || row.prompt !== 'clear' || row.hold !== null).map(gateKey)).toEqual([]);
  }, 600_000);
});
