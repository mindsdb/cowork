import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import {
  DEV_RUN_FOLDER, configDirWarning, fixtureScreen348, inputScreen, warningRows, withRowsUnderBox,
} from '../../../tests/helpers/claudeScreens';
import { SESSION, START, createRig, typedWithin, type Rig } from '../../../tests/helpers/sendQueueRig';
import { IDLE_WRITER, type WriterRow } from '../../../tests/helpers/writerAnswers';
import { KEY_ECHO_MS, coordinatorLine, sendNowOverKeys, type SendHoldReason, type SendTypeRequest } from '../../shared/factory-send-queue';
import type { SendNowOff } from '../../shared/factory-tray';
import type { ClaudeAgentRead } from './agent-stop';
import { readInputArea, readScreenVerdict, type ScreenSnapshot } from './claude-screen';
import { SEND_QUEUE_INPUT_RECHECK_MS, SEND_QUEUE_POLL_MS } from './send-queue';

/*
 * Start's prepare line and a Chat message to a coordinator that Claude Code
 * 2.1.348 opened on its folder trust dialog, through the real prompt log
 * (redirects.ts), which times each key on the queue's clock and logs
 * Cowork's own writes as desktop main's does, the real tray typing and the
 * real send queue (tests/helpers/sendQueueRig.ts), over the
 * recorded 2.1.348 screens (claude-screens-2.1.348.json): auto mode at
 * 100x30 and manual mode at 120x32. The dialog starts on "No, exit", so the
 * user answers it with Down, then Enter, which trusts the folder and starts
 * the coordinator's first turn. The prompt log counts that Down as a
 * recalled key. With the warm hook relay, the writer's SessionStart after
 * the dialog lets a send's read of a clear box with the writer idle skip
 * every key before it. With the cold hook command the log holds no start,
 * and the Down holds nothing once it is KEY_ECHO_MS old on such a read. A
 * MindsHub tab draws the CLAUDE_CONFIG_DIR warning over the footer of each
 * screen with a box, which the screen check leaves out of the footer's
 * rows; a tab on the user's sign-in draws none.
 */

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ENTER = '\r';
const ESC = '\x1b';
const CTRL_C = '\x03';
const CTRL_R = '\x12';
const CTRL_U = '\x15';
const CTRL_UNDERSCORE = '\x1f';
/* The keys the cases press that the prompt log reads as recalled and holds
   until a send's screen shows the box clear while the writer is idle and
   the key is KEY_ECHO_MS old (redirects.ts): Down and Ctrl+_. */
const RECALLED_KEYS: ReadonlySet<string> = new Set([DOWN, CTRL_UNDERSCORE]);
const PASTE = '\x1b[200~pasted line one\rpasted line two\x1b[201~';
const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
const SECOND_WORK_ITEM = '8c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const CHAT = 'What is left on the login fix?';

/* When each step comes, in milliseconds from the rig's start. Start queues
   its prepare line while the trust dialog shows. The user presses Down,
   then Enter more than a check later, which starts the first turn, and a
   Chat message goes while the turn runs. A click comes just after the
   Enter, once a check read the turn running. The turn ends within
   KEY_ECHO_MS of the Down, and the keys a case presses after the turn come
   before the first check on the idle screen. A click after the turn comes
   once each send's first check on the idle screen read it, within
   KEY_ECHO_MS of the Enter. Checks come every SEND_QUEUE_POLL_MS from a
   send's queuing: the prepare line's at 1.5 s, 2.5 s and on, the Chat
   message's at 3.6 s and on. So with the cold relay, a check falls after
   the Down is KEY_ECHO_MS old and before the Enter is, and a send that
   types at that check typed once the Down was old enough on its own. */
const PREPARE_AT = 500;
const DOWN_AT = 1_000;
const ENTER_AT = 2_200;
const CHAT_AT = 2_600;
const CLICK_AT = 2_700;
const IDLE_AT = 3_200;
const AFTER_IDLE_AT = 3_300;
const IDLE_CLICK_AT = 3_700;
/* The first turn's end in the live run that found the hold, about two
   minutes after the Enter. */
const LONG_IDLE_AT = 120_000;
/* How long after each key the user presses after the first turn the next
   comes. */
const KEY_GAP_MS = 50;

type Relay = 'warm' | 'cold';
type Mode = 'auto' | 'manual';
type Account = 'sign_in' | 'mindshub';
interface Case {
  readonly relay: Relay;
  readonly mode: Mode;
  readonly account: Account;
  readonly box: 'coordinator_prepare' | 'chat_view';
}

const CASES: readonly Case[] = (['warm', 'cold'] as const).flatMap((relay) => (['auto', 'manual'] as const).flatMap((mode) =>
  (['sign_in', 'mindshub'] as const).flatMap((account) =>
    (['coordinator_prepare', 'chat_view'] as const).map((box) => ({ relay, mode, account, box })))));

/* The recorded launch of each mode, whose states' labels start with its
   prefix. */
const LAUNCH: Readonly<Record<Mode, string>> = { auto: 'v348', manual: 'v348m' };

/* When the send types, from the rig's start, at the first check at or
   after it: with the warm relay, the first check on the idle screen; with
   the cold relay, the first check KEY_ECHO_MS after the Down. */
const TYPES_FROM: Readonly<Record<Relay, number>> = { warm: IDLE_AT, cold: DOWN_AT + KEY_ECHO_MS };

/* Claude Code's agent list's row for the coordinator while a turn runs, and
   once it ended. */
const BUSY: ClaudeAgentRead = { seq: 1, at: '2026-12-16T15:00:02.200Z', turnIndex: 1, harnessSessionId: 'h-1', status: 'busy', waitingFor: null };
const IDLE: ClaudeAgentRead = { ...BUSY, seq: 2, at: '2026-12-16T15:00:03.200Z', status: 'idle' };

/* The recorded 2.1.348 state `label` as the case's tab draws it: a MindsHub
   tab draws the CLAUDE_CONFIG_DIR warning, for a named dev run's config
   folder, over the footer of a screen with a box. A dialog or a view that
   takes the box's place draws no footer. */
async function recorded(c: Case, label: string): Promise<ScreenSnapshot> {
  const { screen } = await fixtureScreen348(label);
  if (c.account === 'sign_in' || !readInputArea(screen)) return screen;
  return withRowsUnderBox(screen, warningRows(configDirWarning(DEV_RUN_FOLDER), screen.cols), 'over');
}

/* The tab shows `state` of the case's recorded launch, or of the recorded
   launch whose labels start with `prefix`. */
async function shows(r: Rig, c: Case, state: string, prefix = LAUNCH[c.mode]): Promise<void> {
  r.tab.shown = await recorded(c, `${prefix}-${state}`);
}

/* The coordinator's Agents row while its trust dialog shows. */
const AT_TRUST: WriterRow = { ...IDLE_WRITER, state: 'waiting_on_trust', watch_level: 'agent_list' };

/* The coordinator's launch on the trust dialog, before any hook. */
async function launch(c: Case): Promise<Rig> {
  const r = createRig(await recorded(c, `${LAUNCH[c.mode]}-trust-dialog`), { monotonic: true, coworkWrites: true });
  r.sidecar.agent = AT_TRUST;
  return r;
}

/* Moves the rig's clock on to `at` milliseconds from its start. */
async function until(r: Rig, at: number): Promise<void> {
  await r.clock.advance(START + at - r.clock.at);
}

/* Start's prepare line for a work item, as the window's type IPC hands it
   to the queue. */
function prepareLine(workItemId: string): SendTypeRequest {
  return { sessionId: SESSION, box: 'coordinator_prepare', workItemId, text: coordinatorLine('coordinator_prepare', workItemId) };
}

const CHAT_SEND: SendTypeRequest = { sessionId: SESSION, box: 'chat_view', text: CHAT };

/* The case's send. */
function sendOf(c: Case): SendTypeRequest {
  return c.box === 'coordinator_prepare' ? prepareLine(WORK_ITEM) : CHAT_SEND;
}

async function queueSend(r: Rig, c: Case, reason: SendHoldReason = 'input_not_clear'): Promise<void> {
  expect(await r.queue.type(sendOf(c))).toMatchObject({ kind: 'queued', reason });
}

/* A turn of the coordinator's starts: with the warm relay its hook reports
   the turn's prompt, the screen shows the turn running, and the agent list
   and the sidecar read the writer busy. */
async function startTurn(r: Rig, c: Case): Promise<void> {
  if (c.relay === 'warm') r.hook('UserPromptSubmit');
  await shows(r, c, 'running-shell');
  r.tab.listed = BUSY;
  r.sidecar.agent = { ...IDLE_WRITER, state: 'working' };
}

/* The user answers the trust dialog with Down and Enter, which starts the
   first turn. With the warm relay, the writer's hooks report its start and
   the turn's prompt. */
async function answerTrust(r: Rig, c: Case): Promise<void> {
  await until(r, DOWN_AT);
  await r.key(DOWN);
  await shows(r, c, 'trust-yes');
  await until(r, ENTER_AT);
  await r.key(ENTER);
  if (c.relay === 'warm') r.hook('SessionStart', { source: 'startup' });
  await startTurn(r, c);
}

/* From the launch until the first turn runs: the prepare line queues while
   the trust dialog shows, the user answers the dialog, and the Chat message
   goes while the turn runs. */
async function intoFirstTurn(r: Rig, c: Case): Promise<void> {
  if (c.box === 'coordinator_prepare') {
    await until(r, PREPARE_AT);
    await queueSend(r, c, 'needs_you');
  }
  await answerTrust(r, c);
  if (c.box === 'chat_view') {
    await until(r, CHAT_AT);
    await queueSend(r, c);
  }
}

/* A turn ends at `at`, the first turn unless the test says: the box shows
   empty under the finished turn, and the agent list and the sidecar read
   the writer idle. */
async function endTurn(r: Rig, c: Case, at = IDLE_AT): Promise<void> {
  await until(r, at);
  if (c.relay === 'warm') r.hook('Stop');
  await shows(r, c, 'idle-shell');
  r.tab.listed = IDLE;
  r.sidecar.agent = IDLE_WRITER;
}

/* Keys the user presses in the tab, each with the recorded state it
   draws. */
type Keys = ReadonlyArray<readonly [key: string, state: string]>;

/* When a run of keys came, in milliseconds from the rig's start: its last
   key, and its last recalled key (RECALLED_KEYS), or null for a run with
   none. */
interface Pressed {
  readonly last: number;
  readonly recalled: number | null;
}

/* The user presses each key KEY_GAP_MS after the one before it, and the tab
   shows the recorded state it drew, from the case's launch or from the
   launch whose labels start with `prefix`. */
async function press(r: Rig, c: Case, keys: Keys, prefix?: string): Promise<Pressed> {
  let last = r.clock.at - START;
  let recalled: number | null = null;
  for (const [key, state] of keys) {
    last = r.clock.at - START;
    if (RECALLED_KEYS.has(key)) recalled = last;
    await r.key(key);
    await shows(r, c, state, prefix);
    await r.clock.advance(KEY_GAP_MS);
  }
  return { last, recalled };
}

/* Cowork's write at index `write`, the first unless the test says, came
   at the first check at or after `from`, in milliseconds from the rig's
   start: checks come SEND_QUEUE_POLL_MS apart, so one check falls in
   [from, from + SEND_QUEUE_POLL_MS). */
function typedAtFirstCheckFrom(r: Rig, from: number, write = 0): void {
  expect(r.tab.writtenAt.length).toBeGreaterThan(write);
  const at = r.tab.writtenAt[write] - START;
  expect(at).toBeGreaterThanOrEqual(from);
  expect(at).toBeLessThan(from + SEND_QUEUE_POLL_MS);
}

/* The send typed once, with one Enter, and left the queue, and nothing
   typed again by SEND_QUEUE_INPUT_RECHECK_MS later. */
async function typedOnce(r: Rig, c: Case): Promise<void> {
  await r.clock.advance(SEND_QUEUE_INPUT_RECHECK_MS);
  expect(r.tab.written).toEqual([sendOf(c).text, ENTER]);
  expect(r.item()).toBeUndefined();
}

/* The user's Send now on the queued send, whose latest check read what
   keeps Send now off (`off`), types nothing and leaves the send as it
   was. */
async function sendNowTypesNothing(r: Rig, off: SendNowOff): Promise<void> {
  const held = { reason: 'input_not_clear', cause: 'recalled', sendNowOff: off };
  const item = r.item();
  expect(item).toMatchObject(held);
  expect(item?.screen).toBeUndefined();
  expect(await r.queue.act({ action: 'send_now', id: item!.id })).toEqual({ kind: 'queued', reason: 'input_not_clear' });
  expect(r.tab.written).toEqual([]);
  expect(r.item()).toMatchObject(held);
}

describe("a MindsHub coordinator's footer after the trust dialog", () => {
  /* The warning takes three rows at 100 and 120 columns, so with the mode
     line it passes the footer's three rows (claude-screen.ts's
     FOOTER_ROWS_MAX), and only the screen check's rule for the warning reads
     these boxes clear. */
  it.each(['auto', 'manual'] as const)('draws the warning over the %s mode footer, and the box still reads clear', async (mode) => {
    for (const state of ['running-shell', 'idle-shell', 'pill-focused']) {
      const screen = await recorded({ relay: 'cold', mode, account: 'mindshub', box: 'chat_view' }, `${LAUNCH[mode]}-${state}`);
      expect(readInputArea(screen)?.below.length, state).toBeGreaterThanOrEqual(4);
      expect(readScreenVerdict(screen, 'normal'), state).toEqual({ kind: 'clear' });
    }
  });
});

describe("a coordinator's send after its trust dialog, answered with Down and Enter", () => {
  /* The first turn ends before the Down is KEY_ECHO_MS old, and the Enter
     comes more than a check after the Down, so the check that types a cold
     relay's send falls before the Enter is KEY_ECHO_MS old: the Down ages
     out on its own, whatever came in the tab after it. */
  it('times the trust dialog keys a check apart', () => {
    expect(IDLE_AT).toBeLessThan(DOWN_AT + KEY_ECHO_MS);
    expect(ENTER_AT - DOWN_AT).toBeGreaterThan(SEND_QUEUE_POLL_MS);
  });

  /* The send types by itself at TYPES_FROM's check: with the cold relay in
     [DOWN_AT + KEY_ECHO_MS, DOWN_AT + KEY_ECHO_MS + SEND_QUEUE_POLL_MS),
     which ends before ENTER_AT + KEY_ECHO_MS, with the warm relay in
     [IDLE_AT, IDLE_AT + SEND_QUEUE_POLL_MS), before the Down is KEY_ECHO_MS
     old. */
  it.each(CASES)('types the $box send once, by itself, after the first turn ($relay relay, $mode mode, $account)', async (c) => {
    const r = await launch(c);
    try {
      await intoFirstTurn(r, c);
      await endTurn(r, c);
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
      typedAtFirstCheckFrom(r, TYPES_FROM[c.relay]);
      await typedOnce(r, c);
    } finally {
      r.queue.stop();
    }
  });

  /* A first turn as long as the live run's, which ends long after the Down
     and the Enter are KEY_ECHO_MS old: the send types at the first check on
     the idle screen, in [LONG_IDLE_AT, LONG_IDLE_AT + SEND_QUEUE_POLL_MS),
     whatever the relay. */
  it.each(CASES)('types the $box send once at the first check after a first turn of two minutes ($relay relay, $mode mode, $account)', async (c) => {
    const r = await launch(c);
    try {
      await intoFirstTurn(r, c);
      await endTurn(r, c, LONG_IDLE_AT);
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
      typedAtFirstCheckFrom(r, LONG_IDLE_AT);
      await typedOnce(r, c);
    } finally {
      r.queue.stop();
    }
  });

  /* Send now right after the Enter, while the turn runs, types nothing: the
     writer is busy for Send now. With the warm relay, the send then types
     by itself at the first check on the idle screen. */
  it.each(CASES.filter((c) => c.relay === 'warm'))(
    'types nothing at Send now while the first turn runs, then types the $box send by itself ($mode mode, $account)',
    async (c) => {
      const r = await launch(c);
      try {
        await intoFirstTurn(r, c);
        await until(r, CLICK_AT);
        await sendNowTypesNothing(r, 'writer_busy');
        await endTurn(r, c);
        expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
        typedAtFirstCheckFrom(r, TYPES_FROM.warm);
        await typedOnce(r, c);
      } finally {
        r.queue.stop();
      }
    },
  );

  /* With the cold relay, Send now while the turn runs types nothing, and
     neither does Send now once a check read the writer idle, since the
     Enter came less than KEY_ECHO_MS before. The send then types by itself
     at the first check KEY_ECHO_MS after the Down. */
  it.each(CASES.filter((c) => c.relay === 'cold'))(
    'types nothing at Send now while the first turn runs or just after it, then types the $box send by itself ($mode mode, $account)',
    async (c) => {
      const r = await launch(c);
      try {
        await intoFirstTurn(r, c);
        await until(r, CLICK_AT);
        await sendNowTypesNothing(r, 'writer_busy');
        await endTurn(r, c);
        await until(r, IDLE_CLICK_AT);
        await sendNowTypesNothing(r, 'recent_key');
        expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
        typedAtFirstCheckFrom(r, TYPES_FROM.cold);
        await typedOnce(r, c);
      } finally {
        r.queue.stop();
      }
    },
  );

  /* A second Down right after the turn, which focuses the footer's pill for
     the turn's background shell, holds the send until a check KEY_ECHO_MS
     after it, whatever the relay: the send types at the first check in
     [AFTER_IDLE_AT + KEY_ECHO_MS, AFTER_IDLE_AT + KEY_ECHO_MS +
     SEND_QUEUE_POLL_MS). */
  it.each(CASES)('waits KEY_ECHO_MS after a second Down, then types the $box send ($relay relay, $mode mode, $account)', async (c) => {
    const r = await launch(c);
    try {
      await intoFirstTurn(r, c);
      await endTurn(r, c);
      await until(r, AFTER_IDLE_AT);
      await r.key(DOWN);
      await shows(r, c, 'pill-focused');
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
      typedAtFirstCheckFrom(r, AFTER_IDLE_AT + KEY_ECHO_MS);
      await typedOnce(r, c);
    } finally {
      r.queue.stop();
    }
  });
});

/* Keys that close what a leftover left, from the same launch's recordings,
   and what the send does after them: it `types` by itself once the
   leftover's recalled key, and any a closing key adds, is KEY_ECHO_MS old
   and the box reads clear, or it waits for the user's `send_now`, which
   types it. */
interface Closing {
  readonly name: string;
  readonly keys: Keys;
  readonly then: 'types' | 'send_now';
}

/* What the user leaves in the tab right after the first turn: each key and
   the recorded state it draws, the modes with a recording of it, the
   launch the states come from when it isn't the mode's own, what the send
   then waits with, and the keys that close it. */
interface Leftover {
  readonly name: string;
  readonly modes: readonly Mode[];
  readonly launch?: string;
  readonly keys: Keys;
  readonly held: Readonly<Record<string, string>>;
  readonly closings: readonly Closing[];
}

const LEFTOVERS: readonly Leftover[] = [
  /* Esc may keep the search's match in the box, so its key holds at any
     age, and only Send now's read of the empty box types the send. */
  {
    name: 'the history search Ctrl+R opened', modes: ['auto', 'manual'], keys: [[CTRL_R, 'history-search']],
    held: { reason: 'input_not_clear', screen: 'menu' },
    closings: [{ name: 'Esc', keys: [[ESC, 'history-search-closed']], then: 'send_now' }],
  },
  /* Only an auto mode launch at 100x30 recorded the history search opened
     on the footer's focused pill, in a launch of its own
     (c348-pill-focus-100x30.ansi), where an Esc left the search open and
     Ctrl+C closed it. The prompt log reads that Esc as the search's close,
     which may keep its match. */
  {
    name: "the history search Ctrl+R opened on the footer's pill, which an Esc left open", modes: ['auto'], launch: 'v348p',
    keys: [[DOWN, 'pill-focused'], [CTRL_R, 'pill-ctrl-r'], [ESC, 'pill-ctrl-r']], held: { reason: 'input_not_clear', screen: 'menu' },
    closings: [{ name: 'Ctrl+C', keys: [[CTRL_C, 'search-closed-ctrl-c']], then: 'send_now' }],
  },
  {
    name: "the shell's view, which Down on the footer's pill and Enter opened", modes: ['auto', 'manual'],
    keys: [[DOWN, 'pill-focused'], [ENTER, 'task-view']], held: { reason: 'input_not_clear', screen: 'unrecognized' },
    closings: [
      { name: 'Esc', keys: [[ESC, 'task-view-closed']], then: 'types' },
      {
        name: 'Esc, then Down that focused the pill and Esc that gave focus back to the box',
        keys: [[ESC, 'task-view-closed'], [DOWN, 'pill-focused-3'], [ESC, 'pill-left']], then: 'types',
      },
    ],
  },
  /* Only an auto mode launch at 100x30 recorded a paste in the box, in a
     launch of its own (c348-pill-focus-100x30.ansi), which recorded no key
     that cleared it. */
  {
    name: 'a two-line paste in the box', modes: ['auto'], launch: 'v348p', keys: [[PASTE, 'pill-pasted']],
    held: { reason: 'input_not_clear', sendNowOff: 'box_text' }, closings: [],
  },
  {
    name: 'the draft Ctrl+_ put back after Ctrl+U cleared it', modes: ['auto', 'manual'],
    keys: [['undo probe words', 'undo-draft'], [CTRL_U, 'undo-cleared'], [CTRL_UNDERSCORE, 'undo-restored']],
    held: { reason: 'input_not_clear', sendNowOff: 'box_text' },
    closings: [{ name: 'Ctrl+U', keys: [[CTRL_U, 'undo-cleared']], then: 'types' }],
  },
  /* Up may take a queued prompt back, so it holds at any age, and only Send
     now's read of the empty box types the send. */
  {
    name: 'the prompt Up recalled', modes: ['auto', 'manual'], keys: [[UP, 'history-recall']], held: { reason: 'input_not_clear', sendNowOff: 'box_text' },
    closings: [{ name: 'Down back to the empty box', keys: [[DOWN, 'history-forward']], then: 'send_now' }],
  },
];

const LEFTOVER_CASES = LEFTOVERS.flatMap((leftover) => CASES.filter((c) => leftover.modes.includes(c.mode)).map((c) => ({ ...c, leftover })));

/* Each leftover's closings that `then` the same way, over the cases of its
   modes. */
function closingCases(then: Closing['then']) {
  return LEFTOVERS.flatMap((leftover) => leftover.closings.filter((closing) => closing.then === then).flatMap((closing) => CASES
    .filter((c) => leftover.modes.includes(c.mode))
    .map((c) => ({ ...c, leftover, closing }))));
}

/* From the launch until the user left `leftover` in the tab right after
   the first turn. Answers when its keys came. */
async function intoLeftover(r: Rig, c: Case, leftover: Leftover): Promise<Pressed> {
  await intoFirstTurn(r, c);
  await endTurn(r, c);
  await until(r, AFTER_IDLE_AT);
  return press(r, c, leftover.keys, leftover.launch);
}

/* How long after a leftover's last key the user presses the keys that
   close it, more than a check later: while the leftover's recalled key is
   less than KEY_ECHO_MS old, and once it is older. */
const CLOSE_AFTER_MS = [SEND_QUEUE_POLL_MS + 500, KEY_ECHO_MS + SEND_QUEUE_POLL_MS + 500] as const;

describe("a coordinator's send after its trust dialog, with something left in the tab", () => {
  /* Each key comes KEY_GAP_MS after the one before it, all before the first
     check on the idle screen. Nothing types for KEY_ECHO_MS +
     SEND_QUEUE_INPUT_RECHECK_MS + 5 s after the last key, and the user's
     Send now then types nothing either. */
  it.each(LEFTOVER_CASES)(
    'never types the $box send while $leftover.name shows ($relay relay, $mode mode, $account)',
    async ({ leftover, ...c }) => {
      const r = await launch(c);
      try {
        await intoLeftover(r, c, leftover);
        await r.clock.advance(KEY_ECHO_MS + SEND_QUEUE_INPUT_RECHECK_MS + 5_000);
        expect(r.tab.written).toEqual([]);
        expect(r.item()).toMatchObject(leftover.held);
        expect(await r.queue.act({ action: 'send_now', id: r.item()!.id })).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
        expect(r.tab.written).toEqual([]);
      } finally {
        r.queue.stop();
      }
    },
  );

  /* The user presses the closing keys CLOSE_AFTER_MS after the leftover's
     last key. The send waits until the leftover's recalled key, and any a
     closing key adds, is KEY_ECHO_MS old and the box reads clear, which it
     does from the closing's last key on. So it types by itself at the
     first check from the later of the two, in [from, from +
     SEND_QUEUE_POLL_MS), and only once. */
  it.each(closingCases('types').flatMap((row) => CLOSE_AFTER_MS.map((after) => ({ ...row, after }))))(
    'types the $box send once after $closing.name closed $leftover.name $after ms later ($relay relay, $mode mode, $account)',
    async ({ leftover, closing, after, ...c }) => {
      const r = await launch(c);
      try {
        const left = await intoLeftover(r, c, leftover);
        await until(r, left.last + after);
        const closed = await press(r, c, closing.keys, leftover.launch);
        const recalled = Math.max(left.recalled ?? -Infinity, closed.recalled ?? -Infinity);
        expect(await typedWithin(r, KEY_ECHO_MS + SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
        typedAtFirstCheckFrom(r, Math.max(recalled + KEY_ECHO_MS, closed.last));
        await typedOnce(r, c);
      } finally {
        r.queue.stop();
      }
    },
  );

  /* The closing keys leave the box empty, but a key before them holds at
     any age, so nothing types by itself for KEY_ECHO_MS +
     SEND_QUEUE_INPUT_RECHECK_MS after the last key. The item's latest check
     then offers Send now (sendNowOverKeys, as the window reads it), and one
     Send now types the send once. */
  it.each(closingCases('send_now'))(
    'waits after $closing.name closed $leftover.name, and one Send now types the $box send once ($relay relay, $mode mode, $account)',
    async ({ leftover, closing, ...c }) => {
      const r = await launch(c);
      try {
        await intoLeftover(r, c, leftover);
        await press(r, c, closing.keys, leftover.launch);
        await r.clock.advance(KEY_ECHO_MS + SEND_QUEUE_INPUT_RECHECK_MS);
        expect(r.tab.written).toEqual([]);
        const item = r.item()!;
        expect(sendNowOverKeys(item.reason, item.screen ?? null, item.cause ?? null, item.sendNowOff ?? null)).toBe(true);
        expect(await r.queue.act({ action: 'send_now', id: item.id })).toMatchObject({ kind: 'typed' });
        expect(r.tab.written).toEqual([sendOf(c).text, ENTER]);
        expect(r.item()).toBeUndefined();
        await typedOnce(r, c);
      } finally {
        r.queue.stop();
      }
    },
  );
});

/* The coordinator's tab once Cowork typed into it: the box shows Cowork's
   words since its latest Enter, and after the Enter the recorded state the
   test shows. */
function drawAfterEnter(r: Rig): void {
  r.tab.drawn = (written) => {
    const box = written.slice(written.lastIndexOf(ENTER) + 1).join('');
    return box === '' ? r.tab.shown : inputScreen(box);
  };
}

/* When each later step comes, in milliseconds from the rig's start. A
   Chat message that is the first send goes after the first turn, once the
   Down is KEY_ECHO_MS old and while the Enter is not. Start's prepare line
   types after the first turn and starts its own turn, Start sends a second
   work item's prepare line while that turn runs, and the turn ends. */
const FIRST_CHAT_AT = DOWN_AT + KEY_ECHO_MS;
const SECOND_PREPARE_AT = 8_000;
const PREPARED_DONE_AT = 10_000;

describe("later sends to a coordinator whose trust dialog Down and Enter answered", () => {
  it('times the later sends', () => {
    expect(FIRST_CHAT_AT).toBeGreaterThan(IDLE_AT);
    expect(FIRST_CHAT_AT).toBeLessThan(ENTER_AT + KEY_ECHO_MS);
    expect(SECOND_PREPARE_AT).toBeGreaterThan(TYPES_FROM.cold + SEND_QUEUE_POLL_MS);
    expect(PREPARED_DONE_AT).toBeGreaterThan(SECOND_PREPARE_AT);
  });

  /* No write of Cowork's came before the Chat message, so the prompt log
     still holds the trust dialog's keys. The Chat message types at once,
     with no queue, and only once. With the cold relay, the box the send's
     screen shows clear while the writer is idle shows that the Down,
     KEY_ECHO_MS old, left nothing there. With the warm relay, two reasons
     hold: the writer's start skips every key before it, and the Down is
     KEY_ECHO_MS old here too, so the screen shows it left nothing. These
     warm rows pass on either reason alone. The warm rows above that type
     the send by itself after the first turn, with or without a Send now
     while it runs, pin the start skip: they type at IDLE_AT, before the
     Down is KEY_ECHO_MS old. The Enter, less than KEY_ECHO_MS old, holds
     nothing, as a recalled key alone waits for its echo. */
  it.each(CASES.filter((c) => c.box === 'chat_view'))(
    'types a Chat message sent first after the first turn at once ($relay relay, $mode mode, $account)',
    async (c) => {
      const r = await launch(c);
      drawAfterEnter(r);
      try {
        await answerTrust(r, c);
        await endTurn(r, c);
        await until(r, FIRST_CHAT_AT);
        expect(await r.queue.type(CHAT_SEND)).toMatchObject({ kind: 'typed', state: 'typed' });
        expect(r.tab.written).toEqual([CHAT, ENTER]);
        expect(r.tab.writtenAt[0] - START).toBe(FIRST_CHAT_AT);
        expect(r.item()).toBeUndefined();
        await typedOnce(r, c);
      } finally {
        r.queue.stop();
      }
    },
  );

  /* The case's send is Start's prepare line, which types after the first
     turn and starts its own. Cowork's Enter right after its words is a
     clean point of the prompt log, so the trust dialog's keys hold nothing
     after it, though no screen of a running turn shows the box clear while
     the writer is idle. A second work item's prepare line sent while that
     turn runs types at once, with no queue, as a message for the turn's
     next step: the sidecar answers `to_type` while the writer works.
     Nothing types again once the turn ends. */
  it.each(CASES.filter((c) => c.box === 'coordinator_prepare'))(
    "types a second work item's prepare line at once while the first one's turn runs ($relay relay, $mode mode, $account)",
    async (c) => {
      const r = await launch(c);
      drawAfterEnter(r);
      const first = prepareLine(WORK_ITEM).text;
      const second = prepareLine(SECOND_WORK_ITEM);
      try {
        await intoFirstTurn(r, c);
        await endTurn(r, c);
        expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
        expect(r.tab.written).toEqual([first, ENTER]);
        await startTurn(r, c);
        await until(r, SECOND_PREPARE_AT);
        expect(await r.queue.type(second)).toMatchObject({ kind: 'typed', state: 'next_step' });
        expect(r.tab.written).toEqual([first, ENTER, second.text, ENTER]);
        expect(r.tab.writtenAt[2] - START).toBe(SECOND_PREPARE_AT);
        expect(r.item()).toBeUndefined();
        await endTurn(r, c, PREPARED_DONE_AT);
        await r.clock.advance(SEND_QUEUE_INPUT_RECHECK_MS);
        expect(r.tab.written).toEqual([first, ENTER, second.text, ENTER]);
        expect(r.item()).toBeUndefined();
      } finally {
        r.queue.stop();
      }
    },
  );
});
