/*
 * What a queued item offers and says, by why it waits. Desktop main keeps
 * the queue (src/shared/factory-send-queue.ts) and decides each action; the
 * window offers only the actions that fit the item's hold reason and words
 * each outcome.
 */
import { TRAY_HOLD_REASONS, type TrayReason } from '../../../../shared/factory-contract';
import type { ScreenBlocker } from '../../../../shared/factory-tray';
import type { SendHoldReason, SendRefusal, SendReturnCause, SendTypeOutcome } from '../../../../shared/factory-send-queue';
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
   item offers. Send now types whatever the writer's state, except while a
   dialog shows, so it is off where the writer waits on the user's answer,
   on Resume, or on Factory, and where its input holds a menu, a command or
   a paste. Send anyway is offered for the user's own draft alone, and Copy
   as Markdown wherever the input may not take Cowork's words. */
const ACTIONS: Readonly<Record<SendHoldReason, QueueActions>> = {
  needs_you: { sendNow: 'off', sendAnyway: false, copy: false },
  no_input_state: { sendNow: 'on', sendAnyway: false, copy: false },
  stopped: { sendNow: 'off', sendAnyway: false, copy: false },
  writer_paused: { sendNow: 'off', sendAnyway: false, copy: false },
  unsent_text: { sendNow: null, sendAnyway: true, copy: true },
  input_not_clear: { sendNow: 'off', sendAnyway: false, copy: true },
};

/* An item with no hold reason, as a queued tray send the sidecar lists with
   none, offers Edit and Remove alone. */
const NO_REASON: QueueActions = { sendNow: null, sendAnyway: false, copy: false };

export function queueActions(reason: SendHoldReason | null): QueueActions {
  return reason ? ACTIONS[reason] : NO_REASON;
}

/* Whether Send now stays off for a dialog in the writer's tab: the writer
   waits on the user's answer, or desktop main's screen check saw a dialog.
   Its button then says why. */
export function dialogHolds(reason: SendHoldReason | null, screen: ScreenBlocker | undefined): boolean {
  return reason === 'needs_you' || screen === 'dialog';
}

export function isHoldReason(reason: TrayReason | null): reason is SendHoldReason {
  return reason !== null && (TRAY_HOLD_REASONS as readonly TrayReason[]).includes(reason);
}

/* The key of each hold reason's line, with the agent's name. */
export const REASON_LINES: Readonly<Record<SendHoldReason, string>> = {
  needs_you: 'sendQueue.reasons.needs_you',
  no_input_state: 'sendQueue.reasons.no_input_state',
  stopped: 'sendQueue.reasons.stopped',
  writer_paused: 'sendQueue.reasons.writer_paused',
  unsent_text: 'sendQueue.reasons.unsent_text',
  input_not_clear: 'sendQueue.reasons.input_not_clear',
};

/* The key of an item's line, with the agent's name and, for a watch line,
   `cause`, the words the agent's Agents row shows for `watchCause`. An item
   held with no_input_state while Cowork watches its agent below full for a
   named cause (writerWatchCause) may wait until the user acts, so its line
   says why, as the tray's words for a returned send did. After a sidecar
   restart it types once the agent's tab reads idle with no dialog. Any
   other cause keeps Cowork from telling when the agent takes input until
   the user fixes it and restarts the agent, or presses Send now. Every
   other item takes its reason's own line. */
export function reasonLine(reason: SendHoldReason, watchCause: WatchCause | null): string {
  if (reason !== 'no_input_state' || watchCause === null) return REASON_LINES[reason];
  return watchCause === 'sidecar_restarted' ? 'sendQueue.watch.restarted' : 'sendQueue.watch.hooks';
}

/* The key of each refusal's line, with the agent's name. */
export const REFUSAL_LINES: Readonly<Record<SendRefusal, string>> = {
  command: 'sendQueue.refusals.command',
  empty: 'sendQueue.refusals.empty',
  too_long: 'sendQueue.refusals.too_long',
  no_agent: 'sendQueue.refusals.no_agent',
  dialog_open: 'sendQueue.sendNowOff',
  not_queued: 'sendQueue.refusals.not_queued',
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
