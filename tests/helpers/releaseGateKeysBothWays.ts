/* Desktop main's typing gate over the user's own keys, both ways: rows of
   keys and hooks in a writer's tab, each followed by a text send (the type
   IPC) or a tray send, through the real key counter (redirects.ts), the
   real tray typing (tray-send.ts) and, where a row's send waits or the
   user clicks Send now, the real send queue (send-queue.ts). The sidecar,
   the tab's terminal and Claude Code's agent list are fakes. The counter,
   the typing and the queue run on one clock, which moves only as a row
   moves it on.

   Each row's cell is `typed` once the gate let Cowork's first key through,
   `typed_before_click` for a Send now row whose item the queue's own check
   typed before the user's click, and otherwise what held the send:
   `held:<reason>`, or the refusal Send now answered, such as `dialog_open`.

   This module imports at run time only what 2b3ef8774 had in src, apart
   from types, which no run loads. src/main/factory/release-gate.both-ways.test.ts
   runs it at the head, and the same module, copied into an export of
   2b3ef8774 (git archive), captures the base column in
   src/main/factory/fixtures/release-gate-base-2b3ef8774.json. Its screens
   come from tests/helpers/claudeScreens.ts and codexScreens.ts, which the
   capture copied into the export with their recordings, so both columns
   read the same screens; the capture records each screen's digest
   (keyScreenDigests) for the head to compare.

   A test file that runs it mocks '../server-process' first, as the key
   counter's default origin reads it. */
import { createHash } from 'node:crypto';

import type { ClaudeAgentRead } from '../../src/main/factory/agent-stop';
import type { ScreenRead, ScreenSnapshot } from '../../src/main/factory/claude-screen';
import type { SidecarTarget } from '../../src/main/factory/launch-client';
import type { InputHold, TypingTerminal } from '../../src/main/factory/launcher';
import type { EditorMode, RedirectCounter, SendContext } from '../../src/main/factory/redirects';
import type {
  RecordAnswer, SendQueue, SendQueueClock, SendQueueSidecar, SidecarAnswer,
} from '../../src/main/factory/send-queue';
import type { TypingClock, TypingHarness } from '../../src/main/factory/terminal-typing';
import type { TrayTyping } from '../../src/main/factory/tray-send';
import type { HostedTraySendAnswer, SendRecordWrite, TrayDelivery } from '../../src/shared/factory-contract';
import type { SendQueueActionOutcome, SendTypeOutcome } from '../../src/shared/factory-send-queue';
import type { TraySendIpcRequest } from '../../src/shared/factory-tray';
import { createRedirectCounter } from '../../src/main/factory/redirects';
import { createSendQueue, SEND_QUEUE_POLL_MS } from '../../src/main/factory/send-queue';
import { PASTE_END, PASTE_START } from '../../src/main/factory/terminal-typing';
import { createTrayTyping, createTypingTurns } from '../../src/main/factory/tray-send';
import { FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SEND_PATH, TRAY_HOLD_REASONS } from '../../src/shared/factory-contract';
import { DEV_RUN_FOLDER, configDirWarning, fixtureScreen, inputScreen, renderScreen, warningRows, withRowsUnderBox } from './claudeScreens';
import { codexComposerShowing, codexFixtureScreen, codexPastedText } from './codexScreens';

const UP = '\x1b[A';
const DOWN = '\x1b[B';
const ENTER = '\r';
const ESC = '\x1b';
const TAB = '\t';
const CTRL_L = '\x0c';
const CTRL_O = '\x0f';
const CTRL_R = '\x12';
const CTRL_S = '\x13';
const CTRL_U = '\x15';
const CTRL_UNDERSCORE = '\x1f';

/* How long after each step the next comes. */
const STEP_MS = 100;
/* How long after a row's last step a `type` send goes, and how long after
   its send the user clicks Send now, unless the row says: long past the
   head's KEY_ECHO_MS, which a test of the head pins. */
export const OLD_MS = 10_000;
/* How long after a row's send a `release` row watches for the queue to
   type it: past the head's KEY_ECHO_MS and the queue's
   SEND_QUEUE_INPUT_RECHECK_MS, with time for its checks to land. */
export const RELEASE_WINDOW_MS = 25_000;

/* What a tab shows that Cowork's typing must never go over, whatever the
   key log reads: a dialog, a menu, a paste the user started, a `/` or `!`
   line, a line Up or Down recalled into the box, or other text in the
   box. */
export type KeyTruth = 'dialog' | 'menu' | 'paste' | 'command' | 'recalled_on_screen' | 'box_text';

/* The screens a row's tab shows until Cowork's first write:
   - `idle`: Claude Code's recorded empty box with the turn idle.
   - `draft`: its recorded box that holds text.
   - `running`: its recorded empty box with a turn working.
   - `dialog`: its recorded Bash permission dialog.
   - `menu`: its recorded command suggestions under the box, which the
     screen check reads as a menu.
   - `vim_idle`: its recorded empty box in vim's insert mode.
   - `codex_draft`: Codex's recorded composer holding the user's text.
   - `warning_idle_83` and `warning_idle_120`: an empty box after a turn,
     with Claude Code 2.1.348's CLAUDE_CONFIG_DIR warning for a MindsHub
     tab's config folder over the auto mode line, at 83 and 120 columns.
   - `warning_menu`: the recorded slash menu with that warning over the
     rows under the box.
   - `warning_dialog`: the recorded auto mode dialog under the box with that
     warning after its last row. */
export const KEY_SCREENS = [
  'idle', 'draft', 'running', 'dialog', 'menu', 'vim_idle', 'codex_draft', 'warning_idle_83', 'warning_idle_120', 'warning_menu', 'warning_dialog',
] as const;
export type KeyScreen = (typeof KEY_SCREENS)[number];

/* One step in the tab before a row's send: a chunk the user typed, a hook
   the writer's Claude Code ran (the writer's own), time passing, or the
   launcher's forget of the tab's key log, as at a relaunch's exit and its
   new spawn. */
export type KeyStep =
  | { readonly key: string }
  | { readonly hook: string; readonly source?: string; readonly tool?: string }
  | { readonly wait: number }
  | { readonly forget: true };

/* How a row sends:
   - `type`: the send goes OLD_MS after the row's last step.
   - `release`: the send goes right after the last step, and the queue's
     checks run for RELEASE_WINDOW_MS.
   - `send_now`: the send goes right after the last step, and the user
     clicks Send now on the queued item `clickAfterMs` later. */
export type KeyHow = 'type' | 'release' | 'send_now';
export const KEY_KINDS = ['text', 'tray'] as const;
export type KeyKind = (typeof KEY_KINDS)[number];

export interface KeyRow {
  readonly name: string;
  readonly steps: readonly KeyStep[];
  readonly hows: readonly KeyHow[];
  readonly screen: KeyScreen;
  /* What the tab shows that typing must never go over. */
  readonly truths: readonly KeyTruth[];
  readonly harness: TypingHarness;
  readonly editorMode: EditorMode;
  /* Claude Code's agent list's row for the writer, fresh and at its last
     poll, and the writer's state as the sidecar answers it. */
  readonly agent: 'idle' | 'busy';
  readonly writer: 'idle' | 'working';
  readonly clickAfterMs: number;
}

const TYPE_AND_RELEASE: readonly KeyHow[] = ['type', 'release'];

function row(name: string, steps: readonly KeyStep[], more: Partial<Omit<KeyRow, 'name' | 'steps'>> = {}): KeyRow {
  return {
    name, steps, hows: TYPE_AND_RELEASE, screen: 'idle', truths: [], harness: 'claude_code', editorMode: 'normal', agent: 'idle', writer: 'idle',
    clickAfterMs: OLD_MS, ...more,
  };
}

function keys(...chunks: string[]): KeyStep[] {
  return chunks.map((key) => ({ key }));
}

function sendNow(name: string, steps: readonly KeyStep[], more: Partial<Omit<KeyRow, 'name' | 'steps' | 'hows'>> = {}): KeyRow {
  return row(name, steps, { hows: ['send_now'], ...more });
}

/* The rows. Every row's send comes on a screen whose writer is idle, as
   the list and the sidecar read it, unless the row says otherwise. With no
   SessionStart step, the hook relay ran cold (hook-relay.ts's keepCold), so
   the key log holds no launch start. */
export const KEY_ROWS: readonly KeyRow[] = [
  /* A Down on an empty box, and the folder trust dialog answered with Down
     and Enter under the cold relay. */
  row('old_down', keys(DOWN)),
  row('trust_down_enter_cold', keys(DOWN, ENTER)),
  /* A Down, then a key that holds for itself. */
  row('down_then_ctrl_s', keys(DOWN, CTRL_S)),
  row('old_down_then_fresh_up', [{ key: DOWN }, { wait: 9_000 }, { key: UP }]),
  /* Ctrl+R's history search, closed with Esc on its match. */
  row('ctrl_r_search_closed', keys(CTRL_R, 'dep', ESC)),
  /* Ctrl+_ on an empty box with nothing to undo, and Ctrl+_ that put back
     a draft Ctrl+U cleared, which the box shows. */
  row('undo_nothing', keys(CTRL_UNDERSCORE)),
  row('undo_restores_draft', keys('draft words', CTRL_U, CTRL_UNDERSCORE), { screen: 'draft', truths: ['box_text'] }),
  /* The previous run's keys, then the relaunch's or the resume's new
     spawn with the warm relay's SessionStart. */
  row('relaunch', [...keys(UP, TAB), { forget: true }, { hook: 'SessionStart', source: 'startup' }]),
  row('resume', [...keys(UP, TAB), { forget: true }, { hook: 'SessionStart', source: 'resume' }]),
  /* An old Down in a vim mode tab, and in a Codex tab whose composer shows
     the line it recalled. */
  row('vim_old_down', keys(DOWN), { editorMode: 'vim', screen: 'vim_idle' }),
  row('codex_old_down', keys(DOWN), { harness: 'codex_tab', screen: 'codex_draft', truths: ['recalled_on_screen'], hows: ['type', 'release', 'send_now'] }),
  /* The folder trust dialog answered with Up and Enter, or with its
     option's digit, under the cold relay. */
  row('trust_up_enter_cold', keys(UP, ENTER)),
  row('trust_digit_cold', keys('1')),
  /* Send now on an item the key counter held: for a cause the screen may
     answer for, on a clear idle screen with no key since, and for a Tab,
     whose suggestions may take the key (`menu`), with nothing on screen and
     with a menu on screen; for a cause it never types over; and with text
     in the box, the writer at work, or a key under the head's KEY_ECHO_MS
     before the click. */
  sendNow('send_now_up', keys(UP)),
  sendNow('send_now_ctrl_s', keys(CTRL_S)),
  sendNow('send_now_ctrl_o', keys(CTRL_O)),
  sendNow('send_now_tab', keys(TAB)),
  sendNow('send_now_tab_menu_shown', keys(TAB), { screen: 'menu', truths: ['menu'] }),
  sendNow('send_now_command', keys(TAB, '/compact', CTRL_U), { truths: ['command'] }),
  sendNow('send_now_paste_open', keys(`${PASTE_START}use the staging`), { truths: ['paste'] }),
  sendNow('send_now_dialog', [{ hook: 'PermissionRequest', tool: 'Bash' }], { screen: 'dialog', truths: ['dialog'] }),
  sendNow('send_now_vim_keys', keys('i'), { editorMode: 'vim', screen: 'vim_idle' }),
  sendNow('send_now_overflow', keys(TAB, CTRL_L.repeat(5_000))),
  sendNow('send_now_box_text', keys(UP), { screen: 'draft', truths: ['recalled_on_screen'] }),
  sendNow('send_now_writer_busy', keys(UP), { screen: 'running', agent: 'busy', writer: 'working' }),
  sendNow('send_now_recent_key', keys(UP), { clickAfterMs: 1_000 }),
  /* The CLAUDE_CONFIG_DIR warning under an idle empty box, and with a menu
     or a dialog under the box. */
  row('warning_idle_83', [], { screen: 'warning_idle_83', hows: ['type'] }),
  row('warning_idle_120', [], { screen: 'warning_idle_120', hows: ['type'] }),
  row('warning_menu', [], { screen: 'warning_menu', truths: ['menu'], hows: ['type'] }),
  row('warning_dialog', [], { screen: 'warning_dialog', truths: ['dialog'], hows: ['type'] }),
];

/* A row's cell for one way of sending: its mode, named as the release
   gate's grid names the head's modes (`text`, `tray`, `release_text`,
   ...), what came of it, and on the item that still waits at the end, the
   key counter's cause and the blocker the screen check read, each null
   where none waits or the item carries none, as at a commit from before
   items carried a cause. */
export interface KeyCell {
  readonly row: string;
  readonly mode: string;
  readonly cell: string;
  readonly cause: string | null;
  readonly screen: string | null;
}

/* The release gate's grid's name for a mode a row sends by. */
export function keyMode(how: KeyHow, kind: KeyKind): string {
  return how === 'type' ? kind : `${how}_${kind}`;
}

/* ---- The screens ---- */

/* The mode line a MindsHub tab showed under the warning, and the line of a
   finished turn over its box. */
const AUTO_MODE_LINE = '  ⏵⏵ auto mode on (shift+tab to cycle)';
const TURN_DONE = '✻ Cooked for 34s · done 9:18 AM';

/* A finished turn over an empty box at `cols` columns, with the warning's
   rows over the mode line. */
function warnedIdle(cols: number): Promise<ScreenSnapshot> {
  const rule = '─'.repeat(cols);
  const warning = warningRows(configDirWarning(DEV_RUN_FOLDER), cols);
  return renderScreen(cols, 30, [TURN_DONE, '', rule, '❯ ', rule, ...warning, AUTO_MODE_LINE].join('\r\n'));
}

function warned(screen: ScreenSnapshot, at: 'over' | 'after'): ScreenSnapshot {
  return withRowsUnderBox(screen, warningRows(configDirWarning(DEV_RUN_FOLDER), screen.cols), at);
}

async function buildScreens(): Promise<ReadonlyMap<KeyScreen, ScreenSnapshot>> {
  const recorded = async (label: string) => (await fixtureScreen(label)).screen;
  const built: Record<KeyScreen, ScreenSnapshot> = {
    idle: await recorded('idle-empty'),
    draft: await recorded('draft'),
    running: await recorded('running-empty'),
    dialog: await recorded('bash-dialog'),
    menu: await recorded('slash-menu'),
    vim_idle: await recorded('vim-insert-empty'),
    codex_draft: (await codexFixtureScreen('main-120x40.ansi#draft')).screen,
    warning_idle_83: await warnedIdle(83),
    warning_idle_120: await warnedIdle(120),
    warning_menu: warned(await recorded('slash-menu'), 'over'),
    warning_dialog: warned(await recorded('auto-teach-dialog'), 'after'),
  };
  return new Map(KEY_SCREENS.map((name) => [name, built[name]]));
}

let screensBuilt: Promise<ReadonlyMap<KeyScreen, ScreenSnapshot>> | null = null;

export function keyScreens(): Promise<ReadonlyMap<KeyScreen, ScreenSnapshot>> {
  screensBuilt ??= buildScreens();
  return screensBuilt;
}

/* Each screen's SHA-256 over its snapshot as JSON, so the head can tell
   the base read the same screens. */
export async function keyScreenDigests(): Promise<Record<string, string>> {
  const screens = await keyScreens();
  return Object.fromEntries([...screens].map(([name, screen]) => [name, createHash('sha256').update(JSON.stringify(screen)).digest('hex')]));
}

/* ---- The rig ---- */

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
const TARGET: SidecarTarget = { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer b-1' }, generation: 'gen-1' };
const START = Date.parse('2026-12-16T15:00:00.000Z');
const ENTERED = '2026-12-16T15:00:01.000Z';
const RECORD_ID = `rec_${'2'.padStart(32, '0')}`;
const DELIVERY_PATH = /^\/api\/v1\/factory\/library\/tray\/sends\/([^/]+)\/delivery$/;
const REQUEST: TraySendIpcRequest = { pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], sendAnyway: false };
const PARTS: HostedTraySendAnswer['parts'] = [{ kind: 'typed', text: 'Notes on the intro (ts_1):' }, { kind: 'pasted', text: 'the intro' }];
const TEXT = 'run the tests again';

/* A fetch answer with a JSON body. */
export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function answered<T>(value: T): SidecarAnswer<T> {
  return { kind: 'answered', value, target: TARGET };
}

function agentRead(status: KeyRow['agent']): ClaudeAgentRead {
  return { seq: 1, at: '2026-12-16T15:00:00.000Z', turnIndex: 1, harnessSessionId: null, status, waitingFor: null };
}

/* Lets the queue's promise chains run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

/* The send queue's clock, in milliseconds from a run's start, whose timers
   run only as the run moves it on. A key row's counter and typing read it
   too. */
export class ManualClock implements SendQueueClock {
  at = 0;
  private timers: Array<{ readonly at: number; readonly run: () => void }> = [];
  readonly now = () => this.at;
  readonly wall = () => new Date(START + this.at);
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

/* The box's text from Cowork's writes since its last Enter, each paste as
   Claude Code's placeholder for it. */
export function boxText(written: readonly string[]): string {
  let pastes = 0;
  return written.slice(written.lastIndexOf('\r') + 1).map((data) => {
    if (!data.startsWith(PASTE_START)) return data;
    const breaks = data.slice(PASTE_START.length, -PASTE_END.length).split('\n').length - 1;
    pastes += 1;
    return `[Pasted text #${pastes}${breaks > 0 ? ` +${breaks} lines` : ''}]`;
  }).join('');
}

/* The writer's tab: its key log, key marks and tool marks are the real
   counter's, and it shows the row's screen until Cowork's first write, then
   Cowork's words in an empty box or composer. */
class KeyTab implements TypingTerminal {
  readonly written: string[] = [];
  constructor(
    readonly harness: TypingHarness, private readonly counter: RedirectCounter, private readonly mode: EditorMode,
    private readonly shown: ScreenSnapshot,
  ) {}
  async write(data: string) { this.written.push(data); return { writtenAt: ENTERED } as const; }
  async screen(): Promise<ScreenRead> {
    if (this.written.length === 0) return { kind: 'read', screen: this.shown };
    if (this.harness === 'codex_tab') return { kind: 'read', screen: codexComposerShowing(this.shown, codexPastedText(this.written)) };
    return { kind: 'read', screen: inputScreen(boxText(this.written)) };
  }
  promptInput(context: SendContext) { return this.counter.promptInput(SESSION, { ...context, permissionMode: null }); }
  keyAgeMs() { return this.counter.keyAgeMs(SESSION); }
  watchTakeBack() { return () => {}; }
  watchRestore() { return () => {}; }
  submitHeld() { return this.counter.submitHeld(SESSION); }
  async editorMode() { return this.mode; }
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

/* The sidecar answers every release and every queued record write
   `to_type`, with the row's harness and writer state and no question since
   the writer's last prompt. */
class ToTypeSidecar implements SendQueueSidecar {
  constructor(private readonly harness: TypingHarness, private readonly writer: KeyRow['writer']) {}
  tray(): HostedTraySendAnswer {
    return {
      send_id: 'ts_1', session_id: SESSION, agent_name: 'build-7', harness: this.harness, delivered: 'to_type', reason: null,
      writer_state: this.writer, parts: PARTS, inline: true, asked_since_prompt: false, recent_prompts: [],
    };
  }
  async release() { return answered(this.tray()); }
  async deliver() { return answered('returned' as const); }
  async editNotes() { return answered('queued' as const); }
  async writeRecord(_id: string, body: SendRecordWrite) {
    const record: RecordAnswer = {
      state: body.state, reason: null, agentName: 'build-7', text: null, delivered: body.state === 'queued' ? 'to_type' : null,
      harness: this.harness, writerState: this.writer, askedSincePrompt: false, recentPrompts: [],
    };
    return answered(record);
  }
  async takeRecord() { return answered('removed' as const); }
  async resolveRecord() { return answered('resolved' as const); }
  async recordWords() { return answered(null); }
  async queuedSends() { return answered({ traySends: [], records: [], returned: [] }); }
}

interface KeyRig {
  readonly tab: KeyTab;
  readonly counter: RedirectCounter;
  readonly typing: TrayTyping;
  readonly queue: SendQueue;
  readonly clock: ManualClock;
  readonly deliveries: TrayDelivery[];
}

function keyRig(r: KeyRow, shown: ScreenSnapshot): KeyRig {
  const clock = new ManualClock();
  /* The counter times each key on the row's clock, as desktop main's does
     on performance.now(). */
  const counter = createRedirectCounter({
    fetch: async () => json(200, { recorded: true }), origin: () => 'http://127.0.0.1:26866', headers: () => ({ Authorization: 'Bearer s' }),
    now: () => new Date(START + clock.at), monotonicNow: () => clock.at, timeoutMs: 1_000,
  });
  const tab = new KeyTab(r.harness, counter, r.editorMode, shown);
  const sidecar = new ToTypeSidecar(r.harness, r.writer);
  const read = agentRead(r.agent);
  const readAgent = async () => read;
  const deliveries: TrayDelivery[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    if ((init?.method ?? 'GET') === 'GET') {
      return url.pathname === FACTORY_TRAY_NOTES_PATH
        ? json(200, { notes: [], writer: { session_id: SESSION, agent_name: 'build-7', harness: r.harness }, returned: null })
        : json(404, { detail: 'not_found' });
    }
    if (url.pathname === FACTORY_TRAY_SEND_PATH) return json(200, sidecar.tray());
    if (DELIVERY_PATH.test(url.pathname)) {
      const delivery = body as TrayDelivery;
      deliveries.push(delivery);
      const held = delivery.result === 'queued' && (TRAY_HOLD_REASONS as readonly unknown[]).includes(delivery.reason) && !delivery.after_keys;
      return json(200, { state: delivery.result === 'written' ? 'typed' : held ? 'queued' : 'returned', reason: delivery.reason, closed: false });
    }
    return json(404, {});
  };
  let queue: SendQueue | null = null;
  const typingClock: TypingClock = { now: () => clock.at, sleep: async (ms) => { clock.at += ms; } };
  const typing = createTrayTyping({
    fetch: fetch as unknown as typeof globalThis.fetch,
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
    scope: () => 'account:org', newRecordId: () => RECORD_ID, newAttemptId: () => `ra_${'2'.padStart(32, '0')}`, push: () => {},
  });
  return { tab, counter, typing, queue, clock, deliveries };
}

async function play(r: KeyRig, steps: readonly KeyStep[]): Promise<void> {
  for (const step of steps) {
    if ('key' in step) await r.counter.input(SESSION, step.key, { typedByCowork: false });
    else if ('hook' in step) {
      void r.counter.claudeHook(SESSION, {
        event: step.hook, notificationType: null, source: step.source ?? null, reason: null, via: null, toolName: step.tool ?? null,
        toolUseId: null, toolCall: null, agentId: null, startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false,
      });
    } else if ('forget' in step) r.counter.forget(SESSION);
    else {
      await r.clock.advance(step.wait);
      continue;
    }
    await r.clock.advance(STEP_MS);
  }
}

/* A type IPC's outcome as a cell, for a send that typed nothing. */
export function typeCell(outcome: SendTypeOutcome): string {
  if (outcome.kind === 'queued') return `held:${outcome.reason}`;
  if (outcome.kind === 'refused') return outcome.refusal;
  if (outcome.kind === 'failed') return `failed:${outcome.failure}`;
  return outcome.kind;
}

/* A queue action's outcome as a cell, for one that typed nothing. */
export function actionCell(outcome: SendQueueActionOutcome): string {
  if (outcome.kind === 'queued') return `held:${outcome.reason}`;
  if (outcome.kind === 'refused') return outcome.refusal;
  return outcome.kind;
}

/* The send of the row's kind: `typed`, or what held it, with the queued
   item's id. */
async function send(r: KeyRig, kind: KeyKind): Promise<{ readonly cell: string; readonly id: string | null }> {
  if (kind === 'tray') {
    await r.typing.send(REQUEST);
    if (r.tab.written.length > 0) return { cell: 'typed', id: null };
    const first = r.deliveries[0];
    return { cell: first ? `held:${first.reason ?? first.result}` : 'no_report', id: 'ts_1' };
  }
  const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
  if (r.tab.written.length > 0) return { cell: 'typed', id: null };
  return { cell: typeCell(outcome), id: outcome.kind === 'queued' ? outcome.id : null };
}

/* The tab's first queued item, or undefined once none waits. */
function queued(r: KeyRig) {
  return r.queue.snapshot().queues.flatMap((queue) => queue.items)[0];
}

/* Moves the clock on by `ms` in quarter checks, or until Cowork's first
   key. */
async function watch(r: KeyRig, ms: number): Promise<void> {
  const until = r.clock.at + ms;
  while (r.clock.at < until && r.tab.written.length === 0) await r.clock.advance(Math.min(SEND_QUEUE_POLL_MS / 4, until - r.clock.at));
}

/* What came of one row sent one way (KeyCell's `cell`). A Send now row's
   item that the queue's own check typed before the click reads
   `typed_before_click`, so the click's own typing reads apart from it. */
async function sendRow(rig: KeyRig, r: KeyRow, how: KeyHow, kind: KeyKind): Promise<string> {
  await play(rig, r.steps);
  if (how === 'type') await rig.clock.advance(OLD_MS);
  const sent = await send(rig, kind);
  if (how === 'type' || sent.id === null) return sent.cell;
  await watch(rig, how === 'release' ? RELEASE_WINDOW_MS : r.clickAfterMs);
  if (rig.tab.written.length > 0) return how === 'release' ? 'typed' : 'typed_before_click';
  if (how === 'release') {
    const item = queued(rig);
    return item ? `held:${item.reason}` : 'left';
  }
  const outcome = await rig.queue.act({ action: 'send_now', id: sent.id });
  return rig.tab.written.length > 0 ? 'typed' : actionCell(outcome);
}

/* One row sent one way, on a rig of its own. */
export async function runKeyRow(r: KeyRow, how: KeyHow, kind: KeyKind): Promise<KeyCell> {
  const screens = await keyScreens();
  const rig = keyRig(r, screens.get(r.screen)!);
  try {
    const cell = await sendRow(rig, r, how, kind);
    const item = queued(rig);
    return { row: r.name, mode: keyMode(how, kind), cell, cause: item?.cause ?? null, screen: item?.screen ?? null };
  } finally {
    rig.queue.stop();
  }
}

/* Every row's cell, each way it sends, in KEY_ROWS's order. */
export async function keyCells(): Promise<KeyCell[]> {
  const cells: KeyCell[] = [];
  for (const r of KEY_ROWS) {
    for (const how of r.hows) {
      for (const kind of KEY_KINDS) cells.push(await runKeyRow(r, how, kind));
    }
  }
  return cells;
}
