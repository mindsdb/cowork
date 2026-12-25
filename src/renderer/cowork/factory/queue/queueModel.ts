/*
 * What a queued item offers and says, by why it waits. Desktop main keeps
 * the queue (src/shared/factory-send-queue.ts) and decides each action; the
 * window offers only the actions that fit the item's hold reason and words
 * each outcome.
 */
import { isOneOf, TRAY_HOLD_REASONS, type TrayHoldReason, type TrayReason, type TraySendRowNote } from '../../../../shared/factory-contract';
import type { ResumeHold } from '../../../../shared/factory-resume';
import type { InputHoldCause, ScreenBlocker, SendNowOff } from '../../../../shared/factory-tray';
import {
  screenMayAnswer, SEND_NOW_HELD_CAUSES, sendNowOverKeys, type SendHoldReason, type SendRefusal, type SendReturnCause, type SendTypeOutcome,
} from '../../../../shared/factory-send-queue';
import type { WatchCause } from '../inbox/inboxModel';

/* Send now's state on an item: offered, offered but off, or not offered. */
export type SendNowState = 'on' | 'off' | null;

export interface QueueActions {
  sendNow: SendNowState;
  /* Send anyway types after the user's own draft. */
  sendAnyway: boolean;
  copy: boolean;
}

/* The actions each hold reason offers beside Edit and Remove, which every
   item offers, by the reason the item reads by (shownReason). Send now is
   off where the writer waits on the user's answer, on Resume, or on
   Factory, and a plan's line that waits for the writer's turn to end never
   joins that turn. On an input_not_clear item it is off unless the key
   counter held the item for a cause a clear screen can answer for, and its
   latest check saw nothing that keeps Send now off (queueActions). Send
   anyway is offered for the user's own draft alone, and Copy as Markdown
   wherever the input may not take Cowork's words. */
const ACTIONS: Readonly<Record<SendHoldReason, QueueActions>> = {
  needs_you: { sendNow: 'off', sendAnyway: false, copy: false },
  no_input_state: { sendNow: 'on', sendAnyway: false, copy: false },
  stopped: { sendNow: 'off', sendAnyway: false, copy: false },
  writer_paused: { sendNow: 'off', sendAnyway: false, copy: false },
  writer_working: { sendNow: 'off', sendAnyway: false, copy: false },
  unsent_text: { sendNow: null, sendAnyway: true, copy: true },
  input_not_clear: { sendNow: 'off', sendAnyway: false, copy: true },
};

/* An item with no hold reason, as a queued tray send the sidecar lists with
   none, offers Edit and Remove alone. */
const NO_REASON: QueueActions = { sendNow: null, sendAnyway: false, copy: false };

/* An input_not_clear item that Send now can type (sendNowOverKeys), which
   desktop main types once the tab's screen shows the box clear while the
   writer is idle, and nothing came in the tab for a moment before. */
const INPUT_NOT_CLEAR_SEND_NOW: QueueActions = { sendNow: 'on', sendAnyway: false, copy: true };

/* The reason an item reads and acts by. An item held with needs_you or
   no_input_state whose screen check saw something over the box, or no box
   it could read, types once the box shows clear, with the ask still open
   and the watch still below full. So it waits for what the screen shows,
   and reads as an input_not_clear item with that blocker. `unread`, a
   screen read that timed out, says nothing of the box, so the reason
   stands. */
function shownReason<Reason extends SendHoldReason | null>(reason: Reason, screen: ScreenBlocker | null): Reason | 'input_not_clear' {
  const seen = screen !== null && screen !== 'unread';
  return seen && (reason === 'needs_you' || reason === 'no_input_state') ? 'input_not_clear' : reason;
}

/* The item's actions, by the reason it reads by (shownReason), and for an
   input_not_clear item the key counter's cause and what keeps Send now
   off. */
export function queueActions(
  reason: SendHoldReason | null, screen: ScreenBlocker | null, cause: InputHoldCause | null, sendNowOff: SendNowOff | null,
): QueueActions {
  if (sendNowOverKeys(reason, screen, cause, sendNowOff)) return INPUT_NOT_CLEAR_SEND_NOW;
  const shown = shownReason(reason, screen);
  return shown ? ACTIONS[shown] : NO_REASON;
}

/* Whether Send now stays off for a dialog that shows in the writer's tab:
   desktop main's screen check saw a dialog, or found no input box while the
   writer waits on the user's answer, since an ordinary Claude Code
   permission prompt takes the box's place. Its button then says why. An
   input_not_clear item the key counter held for `dialog` where the screen
   check saw no dialog keeps Send now off with its own line
   (sendNowOffLine). */
export function dialogHolds(reason: SendHoldReason | null, screen: ScreenBlocker | null): boolean {
  return screen === 'dialog' || (reason === 'needs_you' && screen === 'unrecognized');
}

export function isHoldReason(reason: TrayReason | null): reason is TrayHoldReason {
  return reason !== null && (TRAY_HOLD_REASONS as readonly TrayReason[]).includes(reason);
}

/* The key of each hold reason's line, with the agent's name. */
export const REASON_LINES: Readonly<Record<SendHoldReason, string>> = {
  needs_you: 'sendQueue.reasons.needs_you',
  no_input_state: 'sendQueue.reasons.no_input_state',
  stopped: 'sendQueue.reasons.stopped',
  writer_paused: 'sendQueue.reasons.writer_paused',
  writer_working: 'sendQueue.reasons.writer_working',
  unsent_text: 'sendQueue.reasons.unsent_text',
  input_not_clear: 'sendQueue.reasons.input_not_clear',
};

/* The key of the line of an input_not_clear item whose hold the tab's
   screen may answer for at Send now (screenMayAnswer), which names Send
   now whether or not something keeps it off for now. */
export const INPUT_NOT_CLEAR_SEND_NOW_LINE = 'sendQueue.reasons.input_not_clear_send_now';

/* The key of the line of an input_not_clear item the key counter held for a
   cause in SEND_NOW_HELD_CAUSES. An empty box doesn't release such an item.
   It waits until the counter follows the input again: a prompt the user
   sends in the tab clears every such cause (redirects.ts's submitted), and
   so does a relaunch, which forgets the tab's input. A hook's dialog, a
   paste and a `/` line the counter still follows also clear when they
   end. */
export const INPUT_NOT_CLEAR_HELD_LINE = 'sendQueue.reasons.input_not_clear_held';

/* The key of such an item's off line, which says what keeps its Send now
   off, with the agent's name, and for a recent key KEY_ECHO_MS in
   seconds. */
export const SEND_NOW_OFF_LINES: Readonly<Record<SendNowOff, string>> = {
  box_text: 'sendQueue.sendNowOffReasons.box_text',
  writer_busy: 'sendQueue.sendNowOffReasons.writer_busy',
  recent_key: 'sendQueue.sendNowOffReasons.recent_key',
};

/* The key of an input_not_clear item's off line while the key counter
   holds it for `dialog` and the screen check saw no dialog.
   The cause comes from a dialog the writer's hooks opened, which holds
   `dialog` only while it is open: once a hook closes it, any cause
   underneath takes the hold, such as a Tab's `menu`, after which Send now
   can come back on. The cause also comes from a key the counter couldn't
   follow inside a dialog, which holds until the user sends a message in
   the tab. */
export const SEND_NOW_OFF_DIALOG_CAUSE_LINE = 'sendQueue.sendNowOffDialogCause';

/* The key of an item's off line, which says why its Send now stays
   off, with the agent's name, or null where nothing the window knows keeps
   it off, or the item's own line says why: a dialog that shows in the
   writer's tab (dialogHolds), the key counter's `dialog` cause with no
   dialog on the screen (SEND_NOW_OFF_DIALOG_CAUSE_LINE), or what the
   latest check of an input_not_clear item whose hold the screen may answer
   for read (SEND_NOW_OFF_LINES). */
export function sendNowOffLine(
  reason: SendHoldReason | null, screen: ScreenBlocker | null, cause: InputHoldCause | null, sendNowOff: SendNowOff | null,
): string | null {
  if (dialogHolds(reason, screen)) return 'sendQueue.sendNowOff';
  if (reason === 'input_not_clear' && cause === 'dialog') return SEND_NOW_OFF_DIALOG_CAUSE_LINE;
  return sendNowOff !== null && screenMayAnswer(reason, screen, cause) ? SEND_NOW_OFF_LINES[sendNowOff] : null;
}

/* The key of the line an item that reads as input_not_clear (shownReason)
   shows for what desktop main's screen check saw, with the agent's name, or
   null where the reason's own line fits: a menu, an Esc hint, a prompt's
   hooks, a screen read that timed out, or Enter that would stop a turn all
   clear without a restart.
   A tab with no screen copy, a dropped copy or a gone terminal host waits
   until the agent restarts, and the others wait on a step in the tab that
   the line names. */
export const SCREEN_LINES: Readonly<Record<ScreenBlocker, string | null>> = {
  no_mirror: 'sendQueue.screen.no_mirror',
  mirror_dropped: 'sendQueue.screen.mirror_dropped',
  host_gone: 'sendQueue.screen.host_gone',
  insert_unseen: 'sendQueue.screen.insert_unseen',
  mode: 'sendQueue.screen.mode',
  unrecognized: 'sendQueue.screen.unrecognized',
  dialog: 'sendQueue.screen.dialog',
  tool_waits: 'sendQueue.screen.tool_waits',
  menu: null,
  esc_hint: null,
  prompt_hooks: null,
  unread: null,
  interrupting_enter: null,
};

/* The key of an item's line, with the agent's name and, for a watch line,
   `cause`, the words the agent's Agents row shows for `watchCause`. An item
   held with no_input_state while Cowork watches its agent below full for a
   named cause (writerWatchCause) waits on that watch. After a sidecar
   restart it types once the agent's tab reads idle with no dialog. With any
   other cause, one whose screen read timed out (`unread`) can't tell when
   the agent takes input, so its line says why, and that a fix and a restart
   or Send now lets it through. One whose screen shows nothing over the box
   waits only for the agent's turn to end, since no hook would hold Cowork's
   Enter off a dialog the turn opens. An
   input_not_clear item takes, in this order: the line of what desktop
   main's screen check saw (SCREEN_LINES), when it has one; the held line
   for a cause in SEND_NOW_HELD_CAUSES (INPUT_NOT_CLEAR_HELD_LINE); the
   line that names Send now where the screen may answer for the hold,
   whatever keeps Send now off for now (sendNowOffLine says what); and
   otherwise the reason's own line, as for no cause, a Codex tab's hold or
   a blocker with no line of its own. A needs_you or no_input_state item
   whose screen check saw something takes the same lines (shownReason).
   Every other item takes its reason's own line. */
export function reasonLine(
  reason: SendHoldReason, watchCause: WatchCause | null, screen: ScreenBlocker | null = null, cause: InputHoldCause | null = null,
): string {
  const shown = shownReason(reason, screen);
  if (shown === 'input_not_clear') {
    const screenLine = screen && SCREEN_LINES[screen];
    if (screenLine) return screenLine;
    if (isOneOf(SEND_NOW_HELD_CAUSES, cause)) return INPUT_NOT_CLEAR_HELD_LINE;
    return screenMayAnswer(shown, screen, cause) ? INPUT_NOT_CLEAR_SEND_NOW_LINE : REASON_LINES.input_not_clear;
  }
  if (shown !== 'no_input_state' || watchCause === null) return REASON_LINES[shown];
  if (watchCause === 'sidecar_restarted') return 'sendQueue.watch.restarted';
  return screen === 'unread' ? 'sendQueue.watch.hooks' : REASON_LINES.writer_working;
}

/* The key of each refusal's line, with the agent's name. */
export const REFUSAL_LINES: Readonly<Record<SendRefusal, string>> = {
  command: 'sendQueue.refusals.command',
  empty: 'sendQueue.refusals.empty',
  too_long: 'sendQueue.refusals.too_long',
  no_agent: 'sendQueue.refusals.no_agent',
  dialog_open: 'sendQueue.sendNowOff',
  not_queued: 'sendQueue.refusals.not_queued',
  /* Only the fixed lines get `not_due`. The window logs the Sign off
     line's and a plan's line's (sendLine in useFactoryAsks.ts), and a kept
     card shows its own. */
  not_due: 'sendQueue.refusals.not_due',
};

/* Why a text send or an action failed: the type IPC's failures, which hold
   the actions' own. */
export type SendFailure = Extract<SendTypeOutcome, { kind: 'failed' }>['failure'];

/* The key of each failure's line, with the agent's name. */
export const FAILURE_LINES: Readonly<Record<SendFailure, string>> = {
  not_main_frame: 'sendQueue.failures.not_main_frame',
  unavailable: 'sendQueue.failures.unavailable',
  not_delivered: 'sendQueue.failures.not_delivered',
};

/* The key of the line a box shows beside text that came back to it, with
   the agent's name. */
export const RETURN_LINES: Readonly<Record<SendReturnCause, string>> = {
  removed_by_user: 'sendQueue.returned.removed_by_user',
  restarted: 'sendQueue.returned.restarted',
  switched_accounts: 'sendQueue.returned.switched_accounts',
  agent_ended: 'sendQueue.returned.agent_ended',
  not_delivered: 'sendQueue.returned.not_delivered',
};

/* The line under a box that sends through the queue: what its last send
   came to, or why text came back into the box. */
export type SendFootLine =
  | { readonly kind: 'typed'; readonly state: 'typed' | 'next_step' }
  | { readonly kind: 'refused'; readonly refusal: SendRefusal }
  | { readonly kind: 'failed'; readonly failure: SendFailure }
  | { readonly kind: 'returned'; readonly cause: SendReturnCause }
  /* A message that resumes a stopped coordinator typed nothing. */
  | { readonly kind: 'held'; readonly hold: ResumeHold };

export function sendFootText(t: (key: string, vars?: Record<string, unknown>) => string, line: SendFootLine, agent: string): string {
  switch (line.kind) {
    case 'typed': return t('tray.sent.states.' + line.state, { agent });
    case 'refused': return t(REFUSAL_LINES[line.refusal], { agent });
    case 'failed': return t(FAILURE_LINES[line.failure], { agent });
    case 'returned': return t(RETURN_LINES[line.cause], { agent });
    case 'held': return t('resumeNote.held.' + line.hold, { ns: 'factoryAgents', agent });
  }
}

/* Whether the box's draft already holds `words` on lines of their own, as
   when the box kept the text of a send a quit cut short and the restart
   gives the same words back. */
export function draftHolds(draft: string, words: string): boolean {
  return `\n${draft.trim()}\n`.includes(`\n${words.trim()}\n`);
}

/* What a queued tray send's row quotes, in the send's note order: the words
   of each note that has some, as the user wrote them, or, for a send of
   highlights alone, each highlight's passage, as Edit quotes it. The
   message the agent gets opens with the send id and the page's file
   instead, so the row never shows it. */
export function queuedWords(notes: readonly TraySendRowNote[]): string[] {
  const words = notes.flatMap(note => (note.note?.trim() ? [note.note.trim()] : []));
  if (words.length > 0) return words;
  return notes.map(({ anchor }) => (anchor.end_quote === null ? anchor.quote : `${anchor.quote}…${anchor.end_quote}`));
}
