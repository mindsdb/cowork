import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import {
  DEV_RUN_FOLDER, configDirWarning, fixtureScreen348, warningRows, withRowsUnderBox,
} from '../../../tests/helpers/claudeScreens';
import { SESSION, START, createRig, typedWithin, type Rig } from '../../../tests/helpers/sendQueueRig';
import { KEY_ECHO_MS, coordinatorLine, type SendTypeRequest } from '../../shared/factory-send-queue';
import type { SendNowOff } from '../../shared/factory-tray';
import type { ClaudeAgentRead } from './agent-stop';
import { readInputArea, readScreenVerdict, type ScreenSnapshot } from './claude-screen';
import { SEND_QUEUE_INPUT_RECHECK_MS, SEND_QUEUE_POLL_MS } from './send-queue';

/*
 * Start's prepare line and a Chat message to a coordinator that Claude Code
 * 2.1.348 opened on its folder trust dialog, through the real prompt log
 * (redirects.ts), which times each key on the queue's clock, the real tray
 * typing and the real send queue (tests/helpers/sendQueueRig.ts), over the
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
const CTRL_R = '\x12';
const CTRL_U = '\x15';
const CTRL_UNDERSCORE = '\x1f';
const PASTE = '\x1b[200~pasted line one\rpasted line two\x1b[201~';
const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
const CHAT = 'What is left on the login fix?';

/* When each step comes, in milliseconds from the rig's start. Start queues
   its prepare line while the trust dialog shows. The user presses Down,
   then Enter, which starts the first turn, and a Chat message goes while
   the turn runs. A click comes just after the Enter, once a check read the
   turn running. The turn ends within KEY_ECHO_MS of the Down, and the keys
   a case presses after the turn come before the first check on the idle
   screen. A click after the turn comes once each send's first check on
   the idle screen read it, within KEY_ECHO_MS of the Enter. Checks come
   every SEND_QUEUE_POLL_MS from a send's queuing: the prepare line's at
   1.5 s, 2.5 s and on, the Chat message's at 3.6 s and on. */
const PREPARE_AT = 500;
const DOWN_AT = 1_800;
const ENTER_AT = 2_200;
const CHAT_AT = 2_600;
const CLICK_AT = 2_700;
const IDLE_AT = 3_200;
const AFTER_IDLE_AT = 3_300;
const IDLE_CLICK_AT = 3_700;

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

/* Claude Code's agent list's row for the coordinator while its first turn
   runs, and once it ended. */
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

/* The coordinator's launch on the trust dialog, before any hook. */
async function launch(c: Case): Promise<Rig> {
  const r = createRig(await recorded(c, `${LAUNCH[c.mode]}-trust-dialog`), { monotonic: true });
  r.sidecar.writerState = null;
  return r;
}

/* Moves the rig's clock on to `at` milliseconds from its start. */
async function until(r: Rig, at: number): Promise<void> {
  await r.clock.advance(START + at - r.clock.at);
}

/* The case's send, as the window's type IPC hands it to the queue. */
function sendOf(c: Case): SendTypeRequest {
  return c.box === 'coordinator_prepare'
    ? { sessionId: SESSION, box: 'coordinator_prepare', workItemId: WORK_ITEM, text: coordinatorLine('coordinator_prepare', WORK_ITEM) }
    : { sessionId: SESSION, box: 'chat_view', text: CHAT };
}

async function queueSend(r: Rig, c: Case): Promise<void> {
  expect(await r.queue.type(sendOf(c))).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
}

/* From the launch until the first turn runs: the prepare line queues while
   the trust dialog shows, the user answers the dialog with Down and Enter,
   and the Chat message goes while the turn runs. With the warm relay, the
   writer's hooks report its start and the turn's prompt. */
async function intoFirstTurn(r: Rig, c: Case): Promise<void> {
  if (c.box === 'coordinator_prepare') {
    await until(r, PREPARE_AT);
    await queueSend(r, c);
  }
  await until(r, DOWN_AT);
  await r.key(DOWN);
  await shows(r, c, 'trust-yes');
  await until(r, ENTER_AT);
  await r.key(ENTER);
  if (c.relay === 'warm') {
    r.hook('SessionStart', { source: 'startup' });
    r.hook('UserPromptSubmit');
  }
  await shows(r, c, 'running-shell');
  r.tab.listed = BUSY;
  r.sidecar.writerState = 'working';
  if (c.box === 'chat_view') {
    await until(r, CHAT_AT);
    await queueSend(r, c);
  }
}

/* The first turn ends: the box shows empty under the finished turn, and
   the agent list and the sidecar read the writer idle. */
async function endFirstTurn(r: Rig, c: Case): Promise<void> {
  await until(r, IDLE_AT);
  if (c.relay === 'warm') r.hook('Stop');
  await shows(r, c, 'idle-shell');
  r.tab.listed = IDLE;
  r.sidecar.writerState = 'idle';
}

/* The first write came at the first check at or after `from`, in
   milliseconds from the rig's start: checks come SEND_QUEUE_POLL_MS apart,
   so one check falls in [from, from + SEND_QUEUE_POLL_MS). */
function typedAtFirstCheckFrom(r: Rig, from: number): void {
  expect(r.tab.writtenAt.length).toBeGreaterThan(0);
  const at = r.tab.writtenAt[0] - START;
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
  /* The send types by itself at TYPES_FROM's check: with the cold relay in
     [DOWN_AT + KEY_ECHO_MS, DOWN_AT + KEY_ECHO_MS + SEND_QUEUE_POLL_MS),
     with the warm relay in [IDLE_AT, IDLE_AT + SEND_QUEUE_POLL_MS), before
     the Down is KEY_ECHO_MS old. */
  it.each(CASES)('types the $box send once, by itself, after the first turn ($relay relay, $mode mode, $account)', async (c) => {
    const r = await launch(c);
    try {
      await intoFirstTurn(r, c);
      await endFirstTurn(r, c);
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS)).not.toBeNull();
      typedAtFirstCheckFrom(r, TYPES_FROM[c.relay]);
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
        await endFirstTurn(r, c);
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
        await endFirstTurn(r, c);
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
      await endFirstTurn(r, c);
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

/* What the user leaves in the tab right after the first turn: each key and
   the recorded state it draws, the modes with a recording of it, the
   launch the states come from when it isn't the mode's own, and what the
   send then waits with. */
interface Leftover {
  readonly name: string;
  readonly modes: readonly Mode[];
  readonly launch?: string;
  readonly keys: ReadonlyArray<readonly [key: string, state: string]>;
  readonly held: Readonly<Record<string, string>>;
}

const LEFTOVERS: readonly Leftover[] = [
  { name: 'the history search Ctrl+R opened', modes: ['auto', 'manual'], keys: [[CTRL_R, 'history-search']], held: { reason: 'input_not_clear', screen: 'menu' } },
  {
    name: "the shell's view, which Down on the footer's pill and Enter opened", modes: ['auto', 'manual'],
    keys: [[DOWN, 'pill-focused'], [ENTER, 'task-view']], held: { reason: 'input_not_clear', screen: 'unrecognized' },
  },
  /* Only an auto mode launch at 100x30 recorded a paste in the box, in a
     launch of its own (c348-pill-focus-100x30.ansi). */
  {
    name: 'a two-line paste in the box', modes: ['auto'], launch: 'v348p', keys: [[PASTE, 'pill-pasted']],
    held: { reason: 'input_not_clear', sendNowOff: 'box_text' },
  },
  {
    name: 'the draft Ctrl+_ put back after Ctrl+U cleared it', modes: ['auto', 'manual'],
    keys: [['undo probe words', 'undo-draft'], [CTRL_U, 'undo-cleared'], [CTRL_UNDERSCORE, 'undo-restored']],
    held: { reason: 'input_not_clear', sendNowOff: 'box_text' },
  },
  { name: 'the prompt Up recalled', modes: ['auto', 'manual'], keys: [[UP, 'history-recall']], held: { reason: 'input_not_clear', sendNowOff: 'box_text' } },
];

const LEFTOVER_CASES = LEFTOVERS.flatMap((leftover) => CASES.filter((c) => leftover.modes.includes(c.mode)).map((c) => ({ ...c, leftover })));

describe("a coordinator's send after its trust dialog, with something left in the tab", () => {
  /* Each key comes 50 ms after the one before it, all before the first
     check on the idle screen. Nothing types for KEY_ECHO_MS +
     SEND_QUEUE_INPUT_RECHECK_MS + 5 s after the last key, and the user's
     Send now then types nothing either. */
  it.each(LEFTOVER_CASES)(
    'never types the $box send while $leftover.name shows ($relay relay, $mode mode, $account)',
    async ({ leftover, ...c }) => {
      const r = await launch(c);
      try {
        await intoFirstTurn(r, c);
        await endFirstTurn(r, c);
        await until(r, AFTER_IDLE_AT);
        for (const [key, state] of leftover.keys) {
          await r.key(key);
          await shows(r, c, state, leftover.launch);
          await r.clock.advance(50);
        }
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
});
