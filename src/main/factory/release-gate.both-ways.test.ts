import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { fixtureScreens, inputScreen, type FixtureScreen } from '../../../tests/helpers/claudeScreens';
import {
  KEY_KINDS, KEY_ROWS, ManualClock, OLD_MS, RELEASE_WINDOW_MS, actionCell, boxText, json, keyCells, keyMode, keyScreenDigests, settle, typeCell,
  type KeyCell,
} from '../../../tests/helpers/releaseGateKeysBothWays';
import {
  FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SEND_PATH, TRAY_HOLD_REASONS, type SendRecordWrite, type TrayHoldReason, type TrayDelivery, type HostedTraySendAnswer as TraySendAnswer,
} from '../../shared/factory-contract';
import { KEY_ECHO_MS } from '../../shared/factory-send-queue';
import type { TraySendIpcRequest } from '../../shared/factory-tray';
import type { ClaudeAgentRead } from './agent-stop';
import { dialogShows, readScreenTurn, readScreenVerdict, type ScreenRead, type ScreenSnapshot, type ScreenVerdict } from './claude-screen';
import type { SidecarTarget } from './launch-client';
import type { InputHold, TypingTerminal } from './launcher';
import type { EditorMode, PromptInput } from './redirects';
import {
  createSendQueue, SEND_QUEUE_INPUT_RECHECK_MS, SEND_QUEUE_POLL_MS, type RecordAnswer, type SendQueue, type SendQueueSidecar, type SidecarAnswer,
} from './send-queue';
import type { TypingClock } from './terminal-typing';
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
 * send queue.
 *
 * The key rows (tests/helpers/releaseGateKeysBothWays.ts) play the user's
 * keys and the writer's hooks through the real key counter before a text
 * or tray send, which the real tray typing and, where a row waits or
 * clicks Send now, the real send queue handle. Their base column is the
 * same module's run at 2b3ef8774 (factory-m0 before the old Down's rule,
 * Send now's screen answer and the CLAUDE_CONFIG_DIR warning's rows), in
 * fixtures/release-gate-base-2b3ef8774.json.
 *
 * Every changed cell must have its reason in EXPLAINED, and every key row
 * that holds both ways its reason, cause and screen blocker in KEPT. No row
 * the base held for a dialog its tab shows may type at the head, nor any key
 * row the base held for a menu, a paste, a command, a recalled line on
 * screen or text in the box. The agent list's waitingFor counts as a dialog
 * only where the screen doesn't read the box clear: a box that shows, is
 * empty and nothing covers takes the message whatever the list says.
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

/* The key rows' base capture: each screen's digest (keyScreenDigests), and
   each row's cell by the head's mode names. Its commit's queue gave no
   cause, so the capture keeps no cause, nor the screen blocker that KEPT
   pins at the head. */
interface KeyBaseCapture {
  readonly commit: string;
  readonly screens: Readonly<Record<string, string>>;
  readonly keys: readonly Omit<KeyCell, 'cause' | 'screen'>[];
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
/* The composite rows' screens whose verdict reads the box clear, over
   which the agent list holds nothing. */
const CLEAR_SCREENS: readonly GateScreen[] = ['idle-empty', 'running-empty'];
/* The composite rows' screens whose verdict reads text in the box, over
   which the agent list holds nothing either: the prompt check decides. */
const TEXT_SCREENS: readonly GateScreen[] = ['draft'];

/* The verdicts the agentListHold rows run under: one that doesn't read the
   box clear, where the list holds as the base's did, and a clear box. */
const OVER_DIALOG: ScreenVerdict = { kind: 'blocked', blocker: 'dialog' };
const BOX_CLEAR: ScreenVerdict = { kind: 'clear' };

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const TARGET: SidecarTarget = { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer b-1' }, generation: 'gen-1' };
const ENTERED = '2026-12-09T15:00:01.000Z';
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
  keyAgeMs() { return Infinity; }
  watchTakeBack() { return () => {}; }
  watchRestore() { return () => {}; }
  submitHeld() { return false; }
  async editorMode() { return this.mode; }
  running() { return true; }
  planGoCommand() { return null; }
  planGoTyped() {}
  readFolders(): readonly string[] { return []; }
  inputMark() { return 0; }
  typedSince() { return false; }
  stoppedSince() { return false; }
  userKeysSince() { return false; }
  coworkWordsPressedOut() {}
  toolPending() { return false; }
  pendingTools() { return { waiting: () => false, writerTurnEnded: () => {} }; }
  hooksSeen() { return true; }
  async inputHold() { return this.held; }
}

function typingClock(): TypingClock {
  let at = 0;
  return { now: () => at, sleep: async (ms) => { at += ms; } };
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
    trustStep: () => false,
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
    typesFixedLine: () => {},
    comesBack: () => false,
    trustStep: () => false,
    readAgent: async () => lastPoll,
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

type Layer = 'agentListHold' | 'screen' | 'gate' | 'keys';

/* A cell's grid inputs as text: the agent read, writer state and screen
   turn of an agentListHold row; the fixture of a screen row; the input
   hold, prompt, agent read, writer state, screen and last poll of a gate
   row; and the name of a key row. */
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
  readonly row?: string;
}

interface Cell {
  readonly layer: Layer;
  /* The head's check or mode the cell runs. */
  readonly mode: string;
  readonly key: string;
  readonly base: string;
  readonly head: string;
  /* The base held the row for what its tab shows that typing must never
     go over: for the grid's rows, a dialog (a screen that shows a dialog,
     as dialogShows reads it, or a `dialog` blocker, or the agent list's
     waitingFor where the screen shows something over the box); for a key row,
     any of the row's truths (KeyTruth). */
  readonly baseHeldForShown: boolean;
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

/* The fixtures that show Claude Code's rewind list, which takes the box's
   place as a dialog does. */
const REWIND_LISTS: readonly string[] = ['rewind-list', 'p349-rewind-list'];

function onDialogScreen(inputs: CellInputs): boolean {
  return (DIALOG_SCREENS as readonly (string | undefined)[]).includes(inputs.screen);
}

function onClearScreen(inputs: CellInputs): boolean {
  return (CLEAR_SCREENS as readonly (string | undefined)[]).includes(inputs.screen);
}

function onTextScreen(inputs: CellInputs): boolean {
  return (TEXT_SCREENS as readonly (string | undefined)[]).includes(inputs.screen);
}

/* The key rows' modes for a send that goes at once, and for one that goes
   at once or that the queue's checks release. */
const TYPE_MODES = KEY_KINDS.map((kind) => keyMode('type', kind));
const SENDS = [...TYPE_MODES, ...KEY_KINDS.map((kind) => keyMode('release', kind))];

function keyRowIn(inputs: CellInputs, rows: readonly string[]): boolean {
  return inputs.row !== undefined && rows.includes(inputs.row);
}

const EXPLAINED: readonly Explained[] = [
  {
    layer: 'screen', modes: ['tabScreen.dialog'], bases: ['true'], heads: ['false'],
    when: "the screen shows Claude Code's rewind list",
    matches: (i) => i.label !== undefined && REWIND_LISTS.includes(i.label),
    reason: "The user opened the list, and no agent waits on it, so Send now doesn't answer `dialog_open` there. The box still doesn't read clear and its blocker is still `unrecognized`, so nothing types.",
  },
  {
    layer: 'agentListHold', modes: ['send_now'], bases: ['no_input_state'], heads: ['null'],
    when: 'list reads busy, writer idle, screen turn not idle',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && i.turn !== 'idle',
    reason: "Send now passes `working` as the writer state, so the list's busy read holds nothing. Its waitingFor still holds.",
  },
  {
    layer: 'agentListHold', modes: ['box_clear'], bases: ['needs_you', 'no_input_state'], heads: ['null'],
    when: 'the screen reads the box clear',
    matches: () => true,
    reason: "A box that shows, is empty and nothing covers takes the message whether or not a turn runs, so neither the list's waitingFor nor its busy read holds it. The Enter hold for a pending tool call, Responsive mode's interrupting Enter and the pty host's dialog check still guard Cowork's Enter.",
  },
  {
    layer: 'gate', modes: SEND_NOW_MODES, bases: ['held:no_input_state'], heads: ['typed'],
    when: 'list reads busy, writer idle, screen reads the turn working, no dialog on screen, prompt clear',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && !onDialogScreen(i),
    reason: "Send now types whatever the writer's turn. The base held this row only for the list's busy read, and every other check passes.",
  },
  {
    layer: 'gate', modes: SEND_NOW_MODES, bases: ['held:no_input_state'], heads: ['held:input_not_clear', 'held:unsent_text'],
    when: 'list reads busy, writer idle, no dialog on screen',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && !onDialogScreen(i),
    reason: 'The busy read no longer holds a Send now, so the prompt or screen check, which the base never reached, holds it. Nothing types.',
  },
  {
    layer: 'gate', modes: SEND_NOW_MODES, bases: HELD, heads: ['dialog_open'],
    when: 'the screen shows a dialog',
    matches: (i) => onDialogScreen(i),
    reason: "Send now's dialog check runs before the typing's checks and refuses with `dialog_open` on tabScreen's dialog flag, and Send now answers the screen check's `dialog` blocker the same way. The base held the same row with the first check it met. Nothing types.",
  },
  {
    layer: 'gate', modes: HEAD_MODES, bases: ['held:needs_you'], heads: ['typed', 'held:input_not_clear', 'held:unsent_text'],
    when: "the fresh list read waits on the user, the screen reads the box clear",
    matches: (i) => i.agent === 'waiting' && onClearScreen(i),
    reason: "The list's waitingFor holds only where the screen doesn't read the box clear, so the prompt check, which the base never reached, decides: a clear prompt types, a draft holds unless Send anyway, and input Cowork can't follow holds.",
  },
  {
    layer: 'gate', modes: HEAD_MODES, bases: ['held:needs_you'], heads: ['typed', 'held:input_not_clear', 'held:unsent_text'],
    when: 'the fresh list read waits on the user, the screen shows text in the box',
    matches: (i) => i.agent === 'waiting' && onTextScreen(i),
    reason: "The list's waitingFor holds only where the screen shows something over the box. Text in the box is the prompt check's to hold, which the base never reached: a draft holds as `unsent_text`, so the queue offers Send anyway; Send anyway types after the draft, as it does with no ask; and text Cowork can't follow holds. Nothing covers the box, so Cowork's Enter submits the box and answers no ask.",
  },
  {
    layer: 'gate', modes: HEAD_MODES.filter((mode) => !SEND_NOW_MODES.includes(mode)), bases: ['held:no_input_state'],
    heads: ['typed', 'held:input_not_clear', 'held:unsent_text'],
    when: 'list reads busy, writer idle, the screen shows text in the box',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && onTextScreen(i),
    reason: "A busy list over the sidecar's idle answer holds only where the screen shows something over the box, so the prompt check, which the base never reached, decides the text in the box as it does for the ask's row above.",
  },
  {
    layer: 'gate', modes: HEAD_MODES.filter((mode) => !SEND_NOW_MODES.includes(mode)), bases: ['held:no_input_state'],
    heads: ['typed', 'held:input_not_clear', 'held:unsent_text'],
    when: 'list reads busy, writer idle, the screen reads the turn working and the box clear',
    matches: (i) => i.agent === 'busy' && i.writer === 'idle' && onClearScreen(i),
    reason: "A busy list over the sidecar's idle answer holds nothing over a clear box: the send types as a writer that works, and the prompt check, which the base never reached, decides.",
  },
  {
    layer: 'keys', modes: SENDS, bases: ['held:input_not_clear'], heads: ['typed'],
    when: 'an old Down, the trust dialog answered with Down and Enter under the cold relay, or Ctrl+_ with nothing to undo, on an empty box with the writer idle',
    matches: (i) => keyRowIn(i, ['old_down', 'trust_down_enter_cold', 'undo_nothing']),
    reason: "A Down, Ctrl+N or Ctrl+_ that came KEY_ECHO_MS or more before the send's input mark holds nothing once the send's screen shows the box clear while the writer is idle, since the box would show what the key recalled by then. Each key reads on its own. The base held such a key until a confirmed submit, so under the cold relay, which logs no launch start, the trust dialog's Down held every send to the new tab.",
  },
  {
    layer: 'keys', modes: SEND_NOW_MODES, bases: ['held:input_not_clear'], heads: ['typed'],
    when: "Send now on a hold for Up, Ctrl+S, Ctrl+O or Tab, KEY_ECHO_MS after the key, on an empty box with the writer idle",
    matches: (i) => keyRowIn(i, ['send_now_up', 'send_now_ctrl_s', 'send_now_ctrl_o', 'send_now_tab']),
    reason: "Send now on an input_not_clear hold lets the screen answer for a cause outside SEND_NOW_HELD_CAUSES (here `recalled`, `stash`, `edit` and `menu`): it types once the screen shows the box clear, the agent list and the screen read the writer idle, and nothing came in the tab for KEY_ECHO_MS before the typing's input mark. The base kept Send now off for every hold but `no_input_state`.",
  },
  {
    layer: 'keys', modes: SEND_NOW_MODES, bases: ['held:input_not_clear'], heads: ['dialog_open'],
    when: "Send now on a hold for a dialog the writer's hooks opened, which the screen shows",
    matches: (i) => keyRowIn(i, ['send_now_dialog']),
    reason: "Send now on a hold with the key counter's `dialog` cause reads the screen, and answers `dialog_open` while it shows a dialog. The base answered with the item as it waited. Nothing types either way.",
  },
  {
    layer: 'keys', modes: TYPE_MODES, bases: ['held:input_not_clear'], heads: ['typed'],
    when: "the CLAUDE_CONFIG_DIR warning over the mode line under an empty box with the writer idle, at 83 and 120 columns",
    matches: (i) => keyRowIn(i, ['warning_idle_83', 'warning_idle_120']),
    reason: "The screen check leaves the warning's rows out of the footer's rows, so a MindsHub tab's idle empty box reads clear. The base counted the warning's rows with the mode line past FOOTER_ROWS_MAX and read the footer as a menu.",
  },
];

/* The key rows that hold both ways, each with why the hold stays. Each row
   names the cause the head's key counter gives its queued items (null for
   an item it gave none) and, where the screen check held them, the blocker
   they carry; every other row's items carry none. Every cell of each row
   holds both ways. */
interface Kept {
  readonly causes: Readonly<Record<string, string | null>>;
  readonly screens?: Readonly<Record<string, string>>;
  readonly reason: string;
}

const KEPT: readonly Kept[] = [
  {
    causes: { down_then_ctrl_s: 'stash' },
    reason: 'Ctrl+S may put a line aside or bring one back, which the old Down before it says nothing about. Each key reads on its own.',
  },
  {
    causes: { old_down_then_fresh_up: 'recalled' },
    reason: "Up may take a queued prompt back, so it holds at any age. Send now's screen answer may type over it.",
  },
  {
    causes: { ctrl_r_search_closed: 'recalled' },
    reason: "Ctrl+R's history search reads under its own rule, which holds the match a closed search may have left in the box, whatever its age.",
  },
  {
    causes: { undo_restores_draft: 'recalled' },
    reason: 'The box shows the draft Ctrl+_ put back, so the screen never reads the box clear, and the key holds.',
  },
  {
    causes: { vim_old_down: 'vim_keys', send_now_vim_keys: 'vim_keys' },
    reason: 'In vim mode any key since the last clean point holds (`vim_keys`), and Send now never types over it.',
  },
  {
    causes: { codex_old_down: null },
    reason: "A Codex tab's composer stands for its prompt, so the key counter gives no cause there, and the line in the composer holds the send as the user's draft. Send now types no `unsent_text` item.",
  },
  {
    causes: { trust_up_enter_cold: 'recalled' },
    reason: 'Under the cold relay no SessionStart marks the launch, so the Up that answered the trust dialog reads as a recalled Up, which holds at any age. A follow-up covers it.',
  },
  {
    causes: { trust_digit_cold: null },
    reason: "Under the cold relay no SessionStart marks the launch, so the digit that answered the trust dialog reads as the user's draft (`unsent_text`). A follow-up covers it.",
  },
  {
    causes: { send_now_tab_menu_shown: 'menu' }, screens: { send_now_tab_menu_shown: 'menu' },
    reason: "Send now's screen answer needs the screen to read the box clear, which a menu under the box never does, so the item waits with the screen's `menu` blocker.",
  },
  {
    causes: { send_now_command: 'command', send_now_paste_open: 'paste_open', send_now_overflow: 'overflow' },
    reason: "Send now never types over a cause in SEND_NOW_HELD_CAUSES: a `/` or `!` line, a paste that hasn't ended, or a log that dropped keys that may have left anything in the box.",
  },
  {
    causes: { send_now_box_text: 'recalled' },
    reason: 'The box shows the line Up recalled (`box_text`), which Send now never types over.',
  },
  {
    causes: { send_now_writer_busy: 'recalled' },
    reason: "Send now's screen answer needs the agent list and the screen to read the writer idle (`writer_busy`).",
  },
  {
    causes: { send_now_recent_key: 'recalled' },
    reason: 'Send now waits KEY_ECHO_MS after the last thing in the tab (`recent_key`), which the box may not show yet.',
  },
  {
    causes: { warning_menu: null, warning_dialog: null }, screens: { warning_menu: 'menu', warning_dialog: 'dialog' },
    reason: 'The screen check reads the menu and the dialog under the box, with or without the warning.',
  },
];

/* Whether a cell's value lets the typing go on: no agent-list hold, a
   screen that allows the start or shows no dialog, or a first key typed,
   at the click or before it. */
function lets(layer: Layer, mode: string, value: string): boolean {
  if (layer === 'agentListHold') return value === 'null';
  if (layer === 'gate') return value === 'typed';
  if (layer === 'keys') return value === 'typed' || value === 'typed_before_click';
  switch (mode) {
    case 'verdict': return value === 'clear' || value.startsWith('text:');
    case 'allowsStart': case 'allowsStartAnyway': case 'tabScreen.clear': return value === 'true';
    case 'dialogShows': case 'tabScreen.dialog': return value === 'false';
    case 'tabScreen.blocker': return value === 'null';
    default: return false;
  }
}

/* A row the base held for what its tab shows (Cell.baseHeldForShown) that
   the head lets through. */
function lostCatch(cell: Cell): boolean {
  return cell.baseHeldForShown && !lets(cell.layer, cell.mode, cell.base) && lets(cell.layer, cell.mode, cell.head);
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

/* The key rows' cells as a table with a column per mode: the cell where
   the base and the head agree, else the base's, then the head's. */
function keyRowsTable(keyCellsOf: readonly Cell[]): string[] {
  const modes = (['type', 'release', 'send_now'] as const).flatMap((how) => KEY_KINDS.map((kind) => keyMode(how, kind)));
  const text = (cell: Cell | undefined) => {
    if (!cell) return '';
    return cell.base === cell.head ? `\`${cell.head}\`` : `\`${cell.base}\` → \`${cell.head}\``;
  };
  return [
    `| Key row | ${modes.join(' | ')} |`,
    `| --- | ${modes.map(() => '---').join(' | ')} |`,
    ...KEY_ROWS.map((row) => `| ${row.name} | ${modes.map((mode) => text(keyCellsOf.find((cell) => cell.key === row.name && cell.mode === mode))).join(' | ')} |`),
  ];
}

function inputsOf(row: { readonly [name in keyof CellInputs]: unknown }): CellInputs {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name, String(value)]));
}

describe('the release gate, both ways', () => {
  const base = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'release-gate-base-f8d1bb394.json'), 'utf8')) as BaseCapture;
  const keyBase = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'release-gate-base-2b3ef8774.json'), 'utf8')) as KeyBaseCapture;
  const cells: Cell[] = [];
  /* The head's key cells, with the causes and screen blockers the base
     capture has none of. */
  const keyHead: KeyCell[] = [];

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

  it('runs agentListHold over the grid, with the writer state Send now passes, and over a clear box', () => {
    for (const row of base.agentListHold) {
      const read = AGENT_READS[row.agent];
      const inputs = inputsOf({ agent: row.agent, writer: row.writer, turn: row.turn });
      const key = `${row.agent}|${row.writer}|${row.turn}`;
      const baseHeldForDialog = row.hold === 'needs_you';
      cells.push({
        layer: 'agentListHold', mode: 'check', key, base: String(row.hold), head: String(agentListHold(read, row.writer, row.turn, OVER_DIALOG)),
        baseHeldForShown: baseHeldForDialog, inputs,
      });
      /* Send now passes `working` whatever the writer's state. */
      cells.push({
        layer: 'agentListHold', mode: 'send_now', key, base: String(row.hold), head: String(agentListHold(read, 'working', row.turn, OVER_DIALOG)),
        baseHeldForShown: baseHeldForDialog, inputs,
      });
      /* A clear box shows no dialog, so the list's waitingFor there is no
         catch. */
      cells.push({
        layer: 'agentListHold', mode: 'box_clear', key, base: String(row.hold), head: String(agentListHold(read, row.writer, row.turn, BOX_CLEAR)),
        baseHeldForShown: false, inputs,
      });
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
        cells.push({ layer: 'screen', mode: check, key: fixture.label, base: String(atBase[check as keyof typeof atBase]), head: value, baseHeldForShown: baseHeldForDialog, inputs });
      }
      /* The head's release check reads the tab through tabScreen: Send now
         refuses on its dialog flag, and the check holds unless it reads
         clear. The base column is the same reading of the base's own
         screen check: dialogShows, and the verdict. The rewind list is no
         dialog an agent waits on, so its flag is no catch there. */
      const tab = await tabScreenOf(fixture);
      cells.push({
        layer: 'screen', mode: 'tabScreen.dialog', key: fixture.label, base: String(atBase.dialogShows), head: String(tab.dialog),
        baseHeldForShown: baseHeldForDialog && !REWIND_LISTS.includes(fixture.label), inputs,
      });
      cells.push({ layer: 'screen', mode: 'tabScreen.clear', key: fixture.label, base: String(atBase.verdict === 'clear'), head: String(tab.clear), baseHeldForShown: baseHeldForDialog, inputs });
      cells.push({
        layer: 'screen', mode: 'tabScreen.blocker', key: fixture.label,
        base: atBase.verdict.startsWith('blocked:') ? atBase.verdict.slice('blocked:'.length) : 'null', head: String(tab.blocker), baseHeldForShown: baseHeldForDialog, inputs,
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
        const baseHeldForDialog = baseCell.startsWith('held:')
          && ((baseCell === 'held:needs_you' && !CLEAR_SCREENS.includes(inputs.screen) && !TEXT_SCREENS.includes(inputs.screen))
            || DIALOG_SCREENS.includes(inputs.screen));
        cells.push({
          layer: 'gate', mode, key: `${gateKey(inputs)}|poll=${poll}`, base: baseCell, head: await runHead(row, screens), baseHeldForShown: baseHeldForDialog,
          inputs: inputsOf({ ...inputs, poll }),
        });
      }
    }
  }, 600_000);

  it('reads the base capture of 2b3ef8774 over the same key rows and screens', async () => {
    expect(keyBase.commit).toBe('2b3ef8774');
    expect(keyBase.keys.map((cell) => `${cell.row}|${cell.mode}`)).toEqual(
      KEY_ROWS.flatMap((row) => row.hows.flatMap((how) => KEY_KINDS.map((kind) => `${row.name}|${keyMode(how, kind)}`))),
    );
    expect(keyBase.screens).toEqual(await keyScreenDigests());
  });

  /* A `type` send and a Send now click come OLD_MS after the key, by when
     the queue's checks read it KEY_ECHO_MS old; a release row watches past
     the queue's input recheck; and only the recent key's click comes under
     KEY_ECHO_MS. */
  it('times the key rows against KEY_ECHO_MS', () => {
    expect(OLD_MS).toBeGreaterThanOrEqual(KEY_ECHO_MS + 2 * SEND_QUEUE_POLL_MS);
    expect(RELEASE_WINDOW_MS).toBeGreaterThanOrEqual(KEY_ECHO_MS + SEND_QUEUE_INPUT_RECHECK_MS + 2 * SEND_QUEUE_POLL_MS);
    expect(KEY_ROWS.filter((row) => row.clickAfterMs < KEY_ECHO_MS).map((row) => row.name)).toEqual(['send_now_recent_key']);
  });

  it('runs the key rows through the real key counter, tray typing and send queue', async () => {
    keyHead.push(...await keyCells());
    const atBase = new Map(keyBase.keys.map((cell) => [`${cell.row}|${cell.mode}`, cell.cell]));
    for (const cell of keyHead) {
      const { truths } = KEY_ROWS.find((row) => row.name === cell.row)!;
      const baseCell = atBase.get(`${cell.row}|${cell.mode}`)!;
      cells.push({
        layer: 'keys', mode: cell.mode, key: cell.row, base: baseCell, head: cell.cell,
        baseHeldForShown: !lets('keys', cell.mode, baseCell) && truths.length > 0, inputs: { row: cell.row },
      });
    }
  }, 120_000);

  it('gives each key row that holds both ways its reason, and the cause and screen blocker the head holds it for', () => {
    const keys = cells.filter((cell) => cell.layer === 'keys');
    const heldBothWays = (cell: Cell) => !lets(cell.layer, cell.mode, cell.base) && !lets(cell.layer, cell.mode, cell.head);
    const kept = KEPT.flatMap((entry) => Object.keys(entry.causes));
    expect(keys.filter((cell) => cell.base === cell.head && heldBothWays(cell) && !kept.includes(cell.key)).map(cellText)).toEqual([]);
    for (const entry of KEPT) {
      const names = Object.keys(entry.causes);
      const rows = keys.filter((cell) => names.includes(cell.key));
      expect(rows.map((cell) => cell.key).filter((name, index, all) => all.indexOf(name) === index)).toEqual(names);
      expect(rows.filter((cell) => !heldBothWays(cell)).map(cellText)).toEqual([]);
      const held = keyHead.filter((cell) => names.includes(cell.row));
      expect(held.map((cell) => `${cell.row} ${cell.mode}: ${cell.cause} ${cell.screen}`)).toEqual(
        held.map((cell) => `${cell.row} ${cell.mode}: ${entry.causes[cell.row]} ${entry.screens?.[cell.row] ?? null}`),
      );
    }
  });

  /* A Send now row whose item the queue's own check typed before the
     click typed all the same, so it lets the typing go on wherever a cell
     reads it. */
  it("reads a Send now row's typing before the click as typing", () => {
    expect(lets('keys', keyMode('send_now', 'text'), 'typed_before_click')).toBe(true);
  });

  it('explains every changed cell', () => {
    const changed = cells.filter((cell) => cell.base !== cell.head);
    const unexplained = changed.filter((cell) => explanationsOf(cell).length !== 1);
    const matched = new Map<Explained, Cell[]>();
    for (const cell of changed) for (const entry of explanationsOf(cell)) matched.set(entry, [...(matched.get(entry) ?? []), cell]);
    if (process.env.RELEASE_GATE_TABLE) {
      const layers: Layer[] = ['agentListHold', 'screen', 'gate', 'keys'];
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
        'Key rows that hold both ways:',
        '',
        '| Key rows | Head cause | Head screen blocker | Cells | Reason |',
        '| --- | --- | --- | --- | --- |',
        ...KEPT.map((entry) => {
          const names = Object.keys(entry.causes);
          const of = cells.filter((cell) => cell.layer === 'keys' && names.includes(cell.key)).length;
          const shown = (value: string | null | undefined) => (value === null || value === undefined ? 'none' : `\`${value}\``);
          return `| ${names.join(', ')} | ${names.map((name) => shown(entry.causes[name])).join(', ')} | ${names.map((name) => shown(entry.screens?.[name])).join(', ')} | ${of} | ${entry.reason} |`;
        }),
        '',
        ...keyRowsTable(cells.filter((cell) => cell.layer === 'keys')),
        '',
      ].join('\n'));
    }
    expect(unexplained.map(cellText)).toEqual([]);
    expect(EXPLAINED.filter((entry) => !matched.has(entry)).map((entry) => `${entry.layer} ${entry.when}`)).toEqual([]);
  });

  it('types no row the base held for what its tab shows', () => {
    expect(cells.filter(lostCatch).map(cellText)).toEqual([]);
  });

  it('types no key row over what its tab shows', () => {
    const shown = new Set(KEY_ROWS.filter((row) => row.truths.length > 0).map((row) => row.name));
    expect(keyHead.filter((cell) => shown.has(cell.row) && lets('keys', cell.mode, cell.cell))).toEqual([]);
  });
});

/* A head the sidecar held with `needs_you` goes to the sidecar at each
   release check with the screen read (send-queue.ts's release). The sidecar
   releases it here whatever the read, so only the typing's own checks stand
   between the release and Cowork's first key, and the agent list's
   waitingFor holds nothing over a box the screen reads clear. */
describe('the needs_you release check over the grid', () => {
  it.each([['release_tray'], ['release_text']] as const)('types as %s only into a clear input, whatever the fresh list read', async (mode) => {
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
    expect(typed.some((row) => row.agent === 'waiting')).toBe(true);
    expect(typed.filter((row) => !CLEAR_SCREENS.includes(row.screen) || row.prompt !== 'clear' || row.hold !== null).map(gateKey)).toEqual([]);
  }, 600_000);
});
