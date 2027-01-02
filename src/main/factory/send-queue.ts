import { randomBytes } from 'node:crypto';
import { diagnostic } from '../../shared/diagnostics';
import {
  FACTORY_QUEUED_SENDS_PATH,
  FACTORY_SEND_RECORDS_PATH,
  SEND_BOXES,
  SIDECAR_LINE_BOXES,
  SEND_QUEUE_ROUTES,
  SEND_RECORD_ID_PATTERN,
  SEND_RECORD_REASONS,
  SEND_RECORD_REFUSALS,
  SEND_RECORD_RETRY_STATES,
  SEND_RECORD_STATES,
  SEND_RECORD_TEXT_MAX_CHARS,
  SEND_RECORD_TEXT_STATES,
  SESSION_ID_PATTERN,
  TRAY_REFUSALS,
  TRAY_SEND_STATES,
  isOneOf,
  sendRecordPath,
  sendRecordResolvePath,
  sendRecordTakenPath,
  trayDeliveryPath,
  trayReleasePath,
  traySendNotesPath,
  type SendBox,
  type SendRecordReason,
  type SendRecordRefusal,
  type SendRecordState,
  type SendRecordWrite,
  type TrayDelivery,
  type TrayNotesEdit,
  type TrayPrompt,
  type TrayRefusal,
  type TrayRelease,
  type TrayScreenRead,
  type HostedTraySendAnswer as TraySendAnswer,
  type TraySendState,
  type TrayWriterHarness,
} from '../../shared/factory-contract';
import {
  FIXED_LINE_BOXES,
  KEY_ECHO_MS,
  SEND_HOLD_REASONS,
  SEND_QUEUE_EDIT_HOLD_MS,
  sendNowOverKeys,
  type QueuedItem, type ReturnedText, type SendHoldReason, type SendQueueAction, type SendQueueActionOutcome, type SendQueueSnapshot,
  type SendBoxFields, type SendQueueView, type SendRefusal, type SendReturnCause, type SendTypeOutcome, type SendTypeRequest,
} from '../../shared/factory-send-queue';
import type { InputHoldCause, ScreenBlocker, SendNowOff } from '../../shared/factory-tray';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { ClaudeAgentRead } from './agent-stop';
import type { ScreenUnread } from './claude-screen';
import { callSidecar, readJson, type SidecarTarget } from './launch-client';
import type { TypingTerminal } from './launcher';
import { fromFirstKey, messageRefusal } from './terminal-typing';
import {
  heldOnScreen, holdReasonOf, isRecord, listedIdle, parseTraySendAnswer, readRecentPrompts,
  type TabScreen, type TextTypingResult, type TrayHold, type TrayTyping,
} from './tray-send';

/*
 * Desktop main's send queue: one FIFO queue per hosted tab, keyed by the
 * tab's Cowork session id. An item is a tray send (a page's notes, whose id
 * is the sidecar's send_id) or a text send (the user's text from Chat or the
 * coordinator's panel, whose id is a send record id desktop main makes). The
 * sidecar keeps each item's record: a `queued` tray send with its parts, or
 * a `queued` send record with its text. This module imports nothing from
 * Electron; launch-wiring.ts builds it and registers its IPC.
 *
 * Each item belongs to the Factory store it joined in (its scope): the
 * snapshot shows only the current store's items and returned words, and
 * every report or closing write for an item goes to the sidecar while it
 * serves that store (storeSidecar), whatever the account record names by
 * then.
 *
 * How an item joins. A tray send joins when the sidecar answers it `queued`
 * or desktop main's checks hold it before Cowork's first key (tray-send.ts).
 * A text send joins through the window's type IPC (`type`), which refuses a
 * command (text whose first non-blank character is `/` or `!`), an empty
 * text, one over SEND_RECORD_TEXT_MAX_CHARS and a session with no hosted tab
 * up front: a tab whose process exited and that offers Resume still takes
 * the text, which the sidecar holds as `stopped`. It then writes the record
 * `queued` and types it at once when the sidecar answers `to_type` and no
 * older item waits. A new item never types ahead of an older one. A send
 * that started before a switch drain, or before End agent or an exit that
 * can't resume ended its writer, never joins (the join fence): a tray send
 * reports `removed` with `switched_accounts`, or `tab_gone`, and a text
 * send's record closes the same way.
 *
 * The release. While a tab's queue holds items, its head item gets a release
 * check every SEND_QUEUE_POLL_MS, one sidecar call per tab, and one at once
 * after each action. A tab whose terminal process is gone gets no check, so
 * the items a resumable exit kept wait for Resume; the checks go on once
 * Resume runs a terminal for the tab again. A Codex tab at its trust step
 * takes messages into its queue and gets its checks, whose screen read shows
 * a dialog (tray-send.ts's tabScreen): the sidecar holds each item until the
 * step's Start or Resume runs the agent. A Cowork tab the user closed
 * keeps its process, so its head item still gets its checks and types. A tab
 * any of whose items an open Edit box holds (`edit_begin`, until `edit_end`
 * or SEND_QUEUE_EDIT_HOLD_MS) gets no check either. A check reads the tab's
 * screen for the writer's turn and whether its box reads clear. For a head
 * held by desktop main's own checks (`unsent_text`, `input_not_clear`,
 * `writer_paused`), it first runs those checks itself, with no sidecar
 * call: factory-m0's hold on the input, and the screen, which must read
 * clear, with the prompt's draft naming the reason, and which holds the head
 * while the tool call that held Cowork's last Enter in the tab still waits
 * (TabScreen.toolWaits). It asks the sidecar once
 * they pass, or after a key in the tab and then every
 * SEND_QUEUE_INPUT_RECHECK_MS where only the sidecar's recent prompts can
 * tell a draft (localHold), so a draft the user leaves in the input doesn't
 * move the send between `queued` and `sending` at each check.
 * Every other head, one held with `needs_you` or `no_input_state` included,
 * goes to the sidecar at each check with the screen read as it is then
 * (tray-send.ts's screenReadOf). A read whose box shows with nothing over it
 * carries `box: 'clear'` for an empty box and `box: 'text'` for one with
 * text, and then neither an open ask nor the agent's watch level holds the
 * head at the sidecar, but for a Claude Code tab whose hooks aren't known to
 * reach Cowork, which holds it while its turn runs (tray-send.ts, step 4). So the
 * head types once its box reads clear, and over the user's draft it waits as
 * `unsent_text`, which offers Send anyway.
 * The check asks the sidecar: the release route for a tray send, a `queued`
 * record write for a text send. A tray send's release names an attempt id,
 * kept on the item while no answer came and posted again at the next check,
 * so the sidecar answers a release whose answer was lost again. The answer
 * keeps the item with its new hold reason (TRAY_HOLD_REASONS), or releases
 * it (`to_type`), and the item types through tray-send.ts's typing, which
 * runs desktop main's own checks: the screen, the agent list, which holds
 * only where the screen shows something over the box, and promptInput. A
 * `needs_you` or `no_input_state` hold keeps the blocker the screen showed
 * (heldOnScreen), so the window can name what covers the box. Every
 * item behind a held head waits for what the head waits for, so each takes
 * the head's reason, blocker, cause and what keeps Send now off, a new item
 * as it joins. A check the sidecar
 * answers with `not_found`, `send_not_queued` or `send_record_closed` drops
 * the item, and a text send's words go back to their box with
 * `not_delivered`, since desktop main may hold the only copy. A tray send
 * the sidecar returned (a release answered `held`, or a typing whose report
 * the sidecar answered `returned`) leaves, since its notes are back in the
 * tray. A text send whose record the sidecar answers `tab_gone`, or whose
 * typing finds the terminal gone before Cowork's first key, waits as
 * `stopped` while no terminal runs for the tab, and the agentEnded call that
 * follows the exit decides; with a terminal still running, its words go back
 * to their box (the returned list). A typing that stops after Cowork's first
 * key reached the terminal, or whose Enter may have gone in before the
 * terminal ended, never queues the item again, unless a dialog stopped it,
 * or a waiting tool call held its Enter past the bound, and Cowork emptied
 * the box again (tray-send.ts, step 5): a tray send returns, and a text
 * send's record becomes `removed` with `not_delivered` and its words go back
 * to their box with that cause, since some of them may sit in the agent's
 * input. The type IPC's own typing closes the record the same way
 * and answers `failed` with `not_delivered`, and the box keeps the text.
 * While a release types an item, the snapshot marks it `typing`.
 *
 * The actions, one at a time per tab with the release checks (section 1.2 of
 * the build spec):
 * - Send now types a `no_input_state` item at once, whatever the writer's
 *   state, in both harnesses. It reads the screen afresh and answers
 *   `dialog_open` when that shows a dialog (TabScreen.dialog): in Claude
 *   Code no input box, other than under its rewind list, which the user
 *   opened, or a dialog under the box; in Codex an approval or a question
 *   over the composer. The item's stored blocker refuses nothing there. An
 *   open ask, the agent list's waitingFor or the sidecar's `needs_you` with
 *   no dialog on the screen leaves the item queued with its reason, and the
 *   release checks type it once the box reads clear. Desktop main's own
 *   checks still run, so a draft or a menu holds the item. Its `written`
 *   report carries `send_now`.
 * - Send now on an `input_not_clear` item the key counter held in a Claude
 *   Code tab, for a cause outside SEND_NOW_HELD_CAUSES, whose latest check
 *   saw no screen blocker and nothing that keeps Send now off
 *   (sendNowOverKeys and SendNowOff, which the window reads too), types it
 *   once this check reads the same: the screen shows the box clear with no
 *   turn working, the agent list's last poll reads the writer idle, and
 *   nothing came in the tab for KEY_ECHO_MS (the terminal's keyAgeMs). The
 *   typing's own checks then read the list, the screen and the key log
 *   again, and the screen answers for the key log's cause only while the
 *   list's fresh read shows the writer idle and nothing came in the tab
 *   for KEY_ECHO_MS before the typing's input mark (redirects.ts's
 *   SendContext.screenOverKeys). An item whose last check saw the `dialog`
 *   blocker answers `dialog_open`, and so does one with the key counter's
 *   `dialog` cause while the screen shows a dialog; once none shows, that
 *   cause alone leaves the item queued.
 *   Anything else leaves the item queued, with what the screen showed and
 *   what keeps Send now off. Its release and `written` report carry no
 *   `send_now`, so the sidecar counts no redirect and holds the item while
 *   it can't tell the writer's state.
 * - Send now leaves the item as it is for every other reason, which keeps
 *   it off.
 * - Send anyway types an `unsent_text` item after the user's draft.
 * - Edit changes a text send's text, or a tray send's notes, before they go.
 *   A text's write posts the screen read as a release check does, and an
 *   answer that holds it gives the item its reason and blocker.
 *   A `stopped` item keeps its reason. `edit_begin` and `edit_end` hold the
 *   tab's release checks while the Edit box is open.
 * - Remove takes the item out: a tray send goes back to the tray with
 *   `removed_by_user`, and a text send's words go back to their box, both in
 *   the answer and in the returned list, so a document that reloads before
 *   the answer still gets them. Remove of a tray send the queue doesn't hold
 *   still posts `removed`, so a send whose join never landed leaves the
 *   sidecar's queue.
 * - take_returned clears returned words once their box took them, and
 *   answers `taken` for words the list no longer holds. It posts the record's
 *   taken mark, which drops the record's text.
 *
 * After the typing. A text send's record keeps its text in desktop main from
 * its `written` write until the record is `answered` or `resolved`
 * (SEND_RECORD_TEXT_STATES), as recordChanged hears of it or a Resolve or
 * Retry answers it, so the user's Retry on a `needs_attention` record, or
 * Ask again on a `finished_unanswered` one (`retry_record`), writes the
 * record `queued` again with the same text under the same record id. That
 * write goes on as a new text send's does: it types, or joins the queue,
 * and a typing that goes in writes `written` again. A sidecar that refuses
 * the write as closed answers `not_open` and keeps the text, since a record
 * in `read` may still stall. A Retry whose agent is gone, or whose typing
 * stopped after Cowork's first key, gives the words back to their box, which
 * holds no copy of them then. Resolve (`resolve_record`) posts the record's
 * resolve route and drops the text. The copy lives in memory only, for the store the record
 * belongs to, so a restart of Cowork, or a Retry in another store, answers
 * `not_open`.
 *
 * Returned words. A record that leaves the queue unsent keeps its text in
 * the sidecar until a box takes it (the taken route), so words in the
 * returned list survive a quit or a crash: the store's next start read
 * lists them again. Words join the returned list once their record's
 * closing write is answered.
 *
 * The drains. End agent and an exit that can't resume drain the tab's queue,
 * after any check that types: a tray send reports `tab_gone`, and a text
 * send's record becomes `tab_gone` with its words back in their box. A
 * resumable exit, or a Codex trust step's own, keeps the queue, each item
 * held as `stopped`, with no release check until Resume or Start. Sign-out and an account switch drain every
 * queue at once with `switched_accounts`, in the store each item belongs
 * to: a tray send reports `removed`, and a text send's record becomes
 * `removed` and keeps its words, which the store's next start read gives
 * back, since the switch replaces the window that would show them. An item
 * a release types when a drain comes is the release's to settle: the drain
 * marks it and cancels its typing, which then presses no Enter, and the
 * release settles it once, by its outcome. Quit (stop) ends the release
 * checks and reports nothing; an item whose typing the quit cut short stays
 * `queued` for the restart return.
 *
 * Closing writes, `written` writes and the drains' reports post again while
 * no sidecar answers, RETRY_FIRST_MS after the first try and twice as long
 * each time after, up to RETRY_MAX_MS, across a sidecar's restart, until a
 * sidecar answers or refuses them or Cowork quits. Nothing waits for the
 * retries.
 *
 * The restart return (startRead), at the first sidecar ready of each store
 * in an app run, and again after a switch drain handed that store records,
 * at that store's next sidecar ready or once the switch failed and the
 * store stayed: desktop main reads the queued sends a quit, a crash or a
 * switch left. Each tray send reports `removed` with `restarted`. Each
 * `queued` record becomes `removed` with `restarted` and keeps its words,
 * which go back to their box. Each closed record whose words no box took
 * goes back to its box with the cause its state names (returnCauseOf).
 * Records this run made, and words the returned list already holds, are
 * this run's own and stay as they are. Nothing types on its own then.
 *
 * Each change to a queue, or to the returned list, pushes the whole
 * snapshot.
 */

/* How often a tab's head item gets a release check while its queue holds
   items. */
export const SEND_QUEUE_POLL_MS = 1_000;
const LOGGER = 'main.factory.send-queue';
const CALL_TIMEOUT_MS = 10_000;
/* The wait before a closing write, a `written` write, a drain's report or a
   taken mark posts again while no sidecar answers, doubled each time up to
   the most, as tray-send.ts's take-back reports wait. */
const RETRY_FIRST_MS = 500;
const RETRY_MAX_MS = 30_000;
/* The hold reasons desktop main's own checks give, which a release check
   reads again itself before it asks the sidecar. */
const LOCAL_HOLD_REASONS: readonly SendHoldReason[] = ['unsent_text', 'input_not_clear', 'writer_paused'];
/* Whether a hold comes from the user's own input as the prompt log reads
   it (unsent text, or a menu, a command or a paste with no screen blocker),
   which only a key in the tab clears, or the close of a dialog, whose hook
   counts as a key (redirects.ts's claudeHook), or for input_not_clear a
   recalled key that grew old enough to show on the screen (localHold). A
   screen blocker a later check sees ends the trust (localHold). */
function heldByInput(reason: SendHoldReason, screen: ScreenBlocker | null): boolean {
  return reason === 'unsent_text' || (reason === 'input_not_clear' && screen === null);
}
/* How long a check trusts an unchanged input before it asks the sidecar
   again, so a key the mark missed still clears the hold. A prompt log that
   reads clear on the check's screen ends the trust sooner (localHold). */
export const SEND_QUEUE_INPUT_RECHECK_MS = 15_000;

/* A tray send as it joins its writer's queue (tray-send.ts). */
export interface TrayJoin {
  readonly sendId: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly pageId: string;
  readonly noteCount: number;
  readonly reason: SendHoldReason;
  readonly screen?: ScreenBlocker;
  readonly cause?: InputHoldCause;
  readonly sendNowOff?: SendNowOff;
}

/* What a send that joins after its awaits must still match, read as it
   starts: the store it started in, and how many switch drains and agent
   ends (End agent, or an exit that can't resume) came before it. */
export interface JoinFence {
  readonly scope: string | null;
  readonly switches: number;
  readonly ends: number;
}

/* A sidecar call's answer: the body read into its model, with the sidecar
   that answered; a refusal, with its status and its `detail` code when it
   names one; or no answer, no sidecar this app proved, a 5xx or a body that
   doesn't read. */
export type SidecarAnswer<T> =
  | { readonly kind: 'answered'; readonly value: T; readonly target: SidecarTarget }
  | { readonly kind: 'refused'; readonly status: number; readonly refusal: TrayRefusal | SendRecordRefusal | null }
  | { readonly kind: 'unavailable' };

/* A send record write's answer (SendRecordAnswer), as desktop main reads it.
   `text` is the record's text, which a kept card's record gets from the
   sidecar's claim: the line desktop main types for it. */
export interface RecordAnswer {
  readonly state: SendRecordState;
  readonly reason: SendRecordReason | null;
  readonly agentName: string;
  readonly text: string | null;
  readonly delivered: 'to_type' | 'queued' | null;
  readonly harness: TrayWriterHarness;
  readonly writerState: 'idle' | 'working' | null;
  readonly askedSincePrompt: boolean;
  readonly recentPrompts: readonly TrayPrompt[];
}

/* A send record the start read lists, with its text. */
export interface QueuedRecord {
  readonly recordId: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly box: SendBox;
  readonly text: string;
}

/* A closed record whose words no box took, with the cause they come back
   with. */
export interface ReturnedRecord extends QueuedRecord {
  readonly cause: SendReturnCause;
}

/* The start read's answer (QueuedSends), as desktop main reads it: the
   queued tray sends' ids, the queued send records, and the closed records
   whose words no box took. */
export interface QueuedAtStart {
  readonly traySends: ReadonlyArray<{ readonly id: string; readonly sessionId: string }>;
  readonly records: readonly QueuedRecord[];
  readonly returned: readonly ReturnedRecord[];
}

/* The sidecar routes the queue calls (SEND_QUEUE_ROUTES), each through the
   sidecar this app spawned and proved, with the window's proof and the
   launch's app secret, as the tray sender's calls go (launch-client.ts's
   callSidecar). */
export interface SendQueueSidecar {
  /* FACTORY_TRAY_RELEASE_PATH: a queued tray send's release check. */
  release(sendId: string, body: TrayRelease): Promise<SidecarAnswer<TraySendAnswer>>;
  /* FACTORY_TRAY_DELIVERY_PATH: a `removed` or `tab_gone` report, answered
     with the send's new state. */
  deliver(sendId: string, delivery: TrayDelivery): Promise<SidecarAnswer<TraySendState>>;
  /* FACTORY_TRAY_SEND_NOTES_PATH: the user's Edit of a queued tray send's
     notes, answered with the send's state. */
  editNotes(sendId: string, body: TrayNotesEdit): Promise<SidecarAnswer<TraySendState>>;
  /* FACTORY_SEND_RECORD_PATH: a send record write. */
  writeRecord(recordId: string, body: SendRecordWrite): Promise<SidecarAnswer<RecordAnswer>>;
  /* FACTORY_SEND_RECORD_TAKEN_PATH: a box took a closed record's words,
     answered with the record's state. */
  takeRecord(recordId: string): Promise<SidecarAnswer<SendRecordState>>;
  /* FACTORY_SEND_RECORD_RESOLVE_PATH: the user's Resolve of a record,
     answered with the record's state. */
  resolveRecord(recordId: string): Promise<SidecarAnswer<SendRecordState>>;
  /* FACTORY_QUEUED_SENDS_PATH: the start read. */
  queuedSends(): Promise<SidecarAnswer<QueuedAtStart>>;
  /* FACTORY_SEND_RECORDS_PATH: the words of one of the session's records
     after its typing, or null when the sidecar holds none for it. */
  recordWords(sessionId: string, recordId: string): Promise<SidecarAnswer<RecordWords | null>>;
}

/* The words of a record the sidecar still holds (SEND_RECORD_TEXT_STATES),
   which a Retry after a restart of Cowork types again. */
export interface RecordWords {
  readonly agentName: string;
  readonly box: SendBox;
  readonly text: string;
}

/* The queue's clock: the typing's monotonic reading, a timer, and the wall
   time items and returned words carry. */
export interface SendQueueClock {
  now(): number;
  /* Runs `run` once after `ms`, and answers the call that cancels it. */
  after(ms: number, run: () => void): () => void;
  wall(): Date;
}

export interface SendQueueDeps {
  /* The sidecar of the store the app serves now: releases, edits, the
     records a text send queues, Remove and the start read. */
  readonly sidecar: SendQueueSidecar;
  /* The running sidecar while it serves the store `scope` names, whatever
     the account record names now: the reports and closing writes that
     settle an item of that store, its `written` write and its taken mark. */
  readonly storeSidecar: (scope: string | null) => SendQueueSidecar;
  /* The typing tray-send.ts runs: the tab's screen for a release check, and
     a released item's typing. */
  readonly typing: Pick<TrayTyping, 'screen' | 'typeTray' | 'typeText'>;
  /* The session's terminal, or null when none runs (launcher.typingTerminal). */
  readonly terminal: (sessionId: string) => TypingTerminal | null;
  /* Tells the launcher that the queue types `text`, a fixed line with no
     word of the user's, into the session's tab next (launcher.typesFixedLine). */
  readonly typesFixedLine: (sessionId: string, text: string) => void;
  /* Whether the session's agent comes back to its tab, so a message waits
     in the queue while `terminal` gives none: the tab exited and offers
     Resume, or it is at Codex's trust step, whose Start or Resume runs the
     agent. */
  readonly comesBack: (sessionId: string) => boolean;
  /* Whether the session's tab runs Codex's trust step now, into which Cowork
     types nothing (launcher.typingTerminal gives none). */
  readonly trustStep: (sessionId: string) => boolean;
  /* The agent list's last poll of the session (agent-list.ts), which says
     whether the writer is idle where a check's screen can't tell its turn
     (clearOnScreen), and before a Send now on the key log's hold
     (sendNowOffAt). The typing takes its own fresh read. */
  readonly readAgent: (sessionId: string) => Promise<ClaudeAgentRead | null>;
  readonly clock: SendQueueClock;
  /* The Factory store the app serves now, or null when none is signed in
     (launch-wiring.ts's factoryScopeKey). */
  readonly scope: () => string | null;
  /* A new send record id: `rec_` and 32 lowercase hex digits. */
  readonly newRecordId: () => string;
  /* A new release attempt id (TRAY_RELEASE_ATTEMPT_ID_PATTERN). */
  readonly newAttemptId: () => string;
  /* Hands the window the whole snapshot at each change. */
  readonly push: (snapshot: SendQueueSnapshot) => void;
}

export interface SendQueue {
  /* The window's text send (the type IPC). */
  type(request: SendTypeRequest): Promise<SendTypeOutcome>;
  /* The window's action on a queued item or on returned words. */
  act(action: SendQueueAction): Promise<SendQueueActionOutcome>;
  snapshot(): SendQueueSnapshot;
  /* tray-send.ts's TraySendQueue. */
  waiting(sessionId: string): TrayHold | null;
  fence(): JoinFence;
  join(send: TrayJoin, fence: JoinFence): void;
  /* The launcher's agentEnded: an agent that comes back keeps the tab's queue as
     `stopped`, any other drains it. */
  agentEnded(sessionId: string, comesBack: boolean): Promise<void>;
  /* Sign-out and the account and organization switches: every queue
     drains with `switched_accounts`. */
  drainForSwitch(): Promise<void>;
  /* The restart return, at the first sidecar ready of each store in an app
     run, and after a switch that drained the queues and then didn't
     happen. */
  startRead(): Promise<void>;
  /* A record's new state, from a `send_record.changed` event: a record
     that left SEND_RECORD_TEXT_STATES (`answered`, `resolved`) drops the
     text desktop main kept for its Retry. */
  recordChanged(recordId: string, state: SendRecordState): void;
  /* Quit: no more release checks, actions, reports or retries. */
  stop(): void;
}

/* A new send record id. */
export function newSendRecordId(): string {
  return `rec_${randomBytes(16).toString('hex')}`;
}

/* A new release attempt id, as a Retry's (tray-send.ts). */
export { newReleaseAttemptId } from './tray-send';

/* The refusal code under FastAPI's `detail`, when the tray's or the send
   records' refusals name it, or null. */
function refusalOf(body: unknown): TrayRefusal | SendRecordRefusal | null {
  const detail = isRecord(body) ? body.detail : undefined;
  return isOneOf(TRAY_REFUSALS, detail) || isOneOf(SEND_RECORD_REFUSALS, detail) ? detail : null;
}

/* A send record write's answer, only when every field desktop main reads
   has the contract's type. */
export function parseRecordAnswer(body: unknown): RecordAnswer | null {
  const record = isRecord(body) ? body.record : null;
  const recentPrompts = isRecord(body) ? readRecentPrompts(body.recent_prompts) : null;
  if (!isRecord(body) || !isRecord(record) || !isOneOf(SEND_RECORD_STATES, record.state)
    || !(record.reason === null || isOneOf(SEND_RECORD_REASONS, record.reason)) || typeof record.agent_name !== 'string'
    || !(record.text === null || typeof record.text === 'string')
    || !(body.delivered === null || body.delivered === 'to_type' || body.delivered === 'queued')
    || (body.harness !== 'claude_code' && body.harness !== 'codex_tab')
    || !(body.writer_state === null || body.writer_state === 'idle' || body.writer_state === 'working')
    || typeof body.asked_since_prompt !== 'boolean' || !recentPrompts) return null;
  return {
    state: record.state, reason: record.reason, agentName: record.agent_name, text: record.text, delivered: body.delivered, harness: body.harness,
    writerState: body.writer_state, askedSincePrompt: body.asked_since_prompt, recentPrompts,
  };
}

/* The cause a closed record's words come back to their box with: `tab_gone`
   is the agent's end, and a `removed` record's reason names its own cause.
   Null for a record no box gets back. */
export function returnCauseOf(state: SendRecordState, reason: SendRecordReason | null): SendReturnCause | null {
  if (state === 'tab_gone') return 'agent_ended';
  if (state !== 'removed') return null;
  return reason === 'removed_by_user' || reason === 'restarted' || reason === 'switched_accounts' || reason === 'not_delivered' ? reason : null;
}

/* A start read's record row with its text, state and reason, only when
   each has its type and the text is there. */
function readTextRow(row: unknown): { readonly record: QueuedRecord; readonly state: SendRecordState; readonly reason: SendRecordReason | null } | null {
  if (!isRecord(row) || typeof row.record_id !== 'string' || !SEND_RECORD_ID_PATTERN.test(row.record_id)
    || typeof row.session_id !== 'string' || !SESSION_ID_PATTERN.test(row.session_id) || typeof row.agent_name !== 'string'
    || !isOneOf(SEND_BOXES, row.box) || typeof row.text !== 'string' || row.text === ''
    || !isOneOf(SEND_RECORD_STATES, row.state) || !(row.reason === null || isOneOf(SEND_RECORD_REASONS, row.reason))) return null;
  return {
    record: { recordId: row.record_id, sessionId: row.session_id, agentName: row.agent_name, box: row.box, text: row.text },
    state: row.state, reason: row.reason,
  };
}

/* The start read's answer, only when every send id and record has its
   type. A listed record's text must be there. A closed record whose state
   gives its words no cause back (returnCauseOf) is left out. */
export function parseQueuedSends(body: unknown): QueuedAtStart | null {
  if (!isRecord(body) || !Array.isArray(body.tray) || !Array.isArray(body.records) || !Array.isArray(body.returned)) return null;
  const traySends: Array<{ id: string; sessionId: string }> = [];
  for (const send of body.tray) {
    if (!isRecord(send) || typeof send.send_id !== 'string' || send.send_id === ''
      || typeof send.session_id !== 'string' || !SESSION_ID_PATTERN.test(send.session_id)) return null;
    traySends.push({ id: send.send_id, sessionId: send.session_id });
  }
  const records: QueuedRecord[] = [];
  for (const row of body.records) {
    const read = readTextRow(row);
    if (!read) return null;
    records.push(read.record);
  }
  const returned: ReturnedRecord[] = [];
  for (const row of body.returned) {
    const read = readTextRow(row);
    if (!read) return null;
    const cause = returnCauseOf(read.state, read.reason);
    if (cause) returned.push({ ...read.record, cause });
  }
  return { traySends, records, returned };
}

/* A tray route's answer that carries a TraySendRow: the send's state. */
function parseRowState(body: unknown): TraySendState | null {
  return isRecord(body) && isOneOf(TRAY_SEND_STATES, body.state) ? body.state : null;
}

/* A `send_record.changed` event's record id and new state
   (SendRecordChangedData), or null for any other event. */
export function changedSendRecord(event: { kind: string; data: Record<string, unknown> }):
  { recordId: string; state: SendRecordState } | null {
  const { record_id: recordId, state } = event.data;
  if (event.kind !== 'send_record.changed' || typeof recordId !== 'string' || !SEND_RECORD_ID_PATTERN.test(recordId)
    || !isOneOf(SEND_RECORD_STATES, state)) return null;
  return { recordId, state };
}

/* The records list's row for `recordId` in `sessionId`, with its words, or
   null when the list holds no such row or the row holds no words. Only the
   fields a Retry types from are read. */
export function parseRecordWords(body: unknown, sessionId: string, recordId: string): RecordWords | null | undefined {
  if (!isRecord(body) || !Array.isArray(body.records)) return undefined;
  const row: unknown = body.records.find(item => isRecord(item) && item.record_id === recordId);
  if (!isRecord(row) || row.session_id !== sessionId || typeof row.agent_name !== 'string' || !isOneOf(SEND_BOXES, row.box)
    || typeof row.text !== 'string' || row.text === '') return null;
  return { agentName: row.agent_name, box: row.box, text: row.text };
}

/* The taken and resolve routes' answer, a SendRecordRow: the record's state. */
function parseRecordState(body: unknown): SendRecordState | null {
  return isRecord(body) && isOneOf(SEND_RECORD_STATES, body.state) ? body.state : null;
}

/* The queue's sidecar calls through the sidecar `sidecar` names. A 4xx
   answers `refused` with its code when the tray's or the send records'
   refusals name it. */
export function createSendQueueSidecar(
  deps: { readonly fetch: typeof fetch; readonly sidecar: () => SidecarTarget | null; readonly callTimeoutMs?: number },
): SendQueueSidecar {
  const timeoutMs = deps.callTimeoutMs ?? CALL_TIMEOUT_MS;
  async function call<T>(
    method: 'GET' | 'POST' | 'PUT', path: string, body: unknown, parse: (body: unknown) => T | null,
  ): Promise<SidecarAnswer<T>> {
    const sent = await callSidecar(deps, {
      method, path, ...(body !== undefined && { body }), headers: { [FACTORY_SIGNED_IN_HEADER]: '1' }, timeoutMs,
    });
    if (sent.kind !== 'response') return { kind: 'unavailable' };
    const json = await readJson(sent.response);
    if (sent.response.ok) {
      const value = parse(json);
      return value === null ? { kind: 'unavailable' } : { kind: 'answered', value, target: sent.target };
    }
    if (sent.response.status >= 500) return { kind: 'unavailable' };
    return { kind: 'refused', status: sent.response.status, refusal: refusalOf(json) };
  }
  const routes = SEND_QUEUE_ROUTES;
  return {
    release: (sendId, body) => call(routes.release.method, trayReleasePath(sendId), body, parseTraySendAnswer),
    deliver: (sendId, delivery) => call(routes.deliver.method, trayDeliveryPath(sendId), delivery, parseRowState),
    editNotes: (sendId, body) => call(routes.editNotes.method, traySendNotesPath(sendId), body, parseRowState),
    writeRecord: (recordId, body) => call(routes.writeRecord.method, sendRecordPath(recordId), body, parseRecordAnswer),
    takeRecord: (recordId) => call(routes.takeRecord.method, sendRecordTakenPath(recordId), undefined, parseRecordState),
    resolveRecord: (recordId) => call(routes.resolveRecord.method, sendRecordResolvePath(recordId), undefined, parseRecordState),
    queuedSends: () => call(routes.queuedSends.method, FACTORY_QUEUED_SENDS_PATH, undefined, parseQueuedSends),
    recordWords: (sessionId, recordId) => call(
      routes.records.method, `${FACTORY_SEND_RECORDS_PATH}?${new URLSearchParams({ session_id: sessionId })}`, undefined,
      body => parseRecordWords(body, sessionId, recordId) ?? null,
    ),
  };
}

/* One queued item as desktop main keeps it. `reason`, `screen`, `cause`,
   `sendNowOff` and the words change as release checks and edits answer. */
interface EntryBase {
  readonly id: string;
  readonly sessionId: string;
  agentName: string;
  reason: SendHoldReason;
  screen: ScreenBlocker | null;
  /* The key counter's cause, for an input_not_clear hold it gave in a
     Claude Code tab. */
  cause: InputHoldCause | null;
  /* What the latest check read that keeps Send now off on such a hold
     (SendNowOff). */
  sendNowOff: SendNowOff | null;
  readonly queuedAt: string;
  /* The store the item joined in. */
  readonly scope: string | null;
  /* Until when an open Edit box holds the tab's release checks, on the
     queue's clock, or null. */
  editUntil: number | null;
  /* The unread screens already logged for the item, by reason. */
  readonly unreadLogged: Set<ScreenUnread>;
  /* The key counter's causes already logged for the item (logCause). */
  readonly causesLogged: Set<InputHoldCause>;
  /* The user's input mark taken before the typing that last held the item
     for its own input (unsent text, a menu, a command or a paste), and when,
     on the queue's clock; or null. While no key went in since, the input
     still holds, so a check holds the item without a release. */
  heldInput: { readonly mark: number; readonly at: number } | null;
  /* A release types the item now (QueuedItem's `typing`). */
  typing: boolean;
}
interface TrayEntry extends EntryBase {
  readonly kind: 'tray';
  readonly pageId: string;
  readonly noteCount: number;
  /* The release attempt whose answer never came, posted again at the next
     check, or null. */
  attemptId: string | null;
}
/* A text send, with what its box carries (SendBoxFields). */
type TextEntry = EntryBase & SendBoxFields & {
  readonly kind: 'text';
  text: string;
};
type Entry = TrayEntry | TextEntry;

/* Whether the entry's text holds no word of the user's. A kept card's Answer
   line carries the user's answer. */
function isCoworksLine(entry: TextEntry): boolean {
  return entry.box === 'kept_ask' ? entry.kept.decision === 'ask_again' : isOneOf(FIXED_LINE_BOXES, entry.box);
}

/* What a record write that closes a text send, and its returned words, need. */
type TextRecord = Pick<TextEntry, 'id' | 'sessionId' | 'agentName' | 'box' | 'text' | 'scope'>;
/* What a tray report needs: the send and the store it belongs to. */
type TraySend = Pick<TrayEntry, 'id' | 'scope' | 'sessionId'>;

/* Returned words, with the store whose sidecar returned them. */
interface Returned {
  readonly scope: string | null;
  readonly text: ReturnedText;
}

/* Why a drain took a tab's items. */
type DrainCause = 'agent_ended' | 'switched_accounts';

/* The item a session's release types now. `cancelled`: a drain or the
   agent's end came, so the typing presses no Enter. `drained`: the switch
   drain took the item while it typed, so the release settles it by its
   outcome. */
interface Typing {
  readonly entry: Entry;
  cancelled: boolean;
  drained: DrainCause | null;
}

/* How a release check came out:
   - `typed`: Enter went in, and the item left the queue.
   - `held`: the item waits, with its reason, blocker, the key counter's
     cause and what keeps Send now off.
   - `left`: the item left the queue unsent (its terminal is gone, the
     typing stopped after Cowork's first key, or the sidecar no longer holds
     it queued).
   - `dialog`: Send now typed nothing while a dialog shows.
   - `unavailable`: no sidecar answered, and the item waits as it was. */
type Released =
  | { readonly kind: 'typed'; readonly state: 'typed' | 'next_step' }
  | {
    readonly kind: 'held'; readonly reason: SendHoldReason; readonly screen: ScreenBlocker | null; readonly cause: InputHoldCause | null;
    readonly sendNowOff: SendNowOff | null;
  }
  | { readonly kind: 'left' }
  | { readonly kind: 'dialog' }
  | { readonly kind: 'unavailable' };

/* Which action released the item: the head's release check, or the user's
   Send now on a no_input_state item (`send_now`) or on an input_not_clear
   item the key counter held (`send_now_over_keys`), or Send anyway, on the
   item it names. */
type ReleaseMode = 'check' | 'send_now' | 'send_now_over_keys' | 'send_anyway';

/* The user's Send now, which never types while a dialog shows. */
function sendsNow(mode: ReleaseMode): boolean {
  return mode === 'send_now' || mode === 'send_now_over_keys';
}

const LEFT: Released = { kind: 'left' };
const DIALOG: Released = { kind: 'dialog' };
const UNAVAILABLE: Released = { kind: 'unavailable' };
const TYPE_UNAVAILABLE: SendTypeOutcome = { kind: 'failed', failure: 'unavailable' };
const NO_AGENT: SendTypeOutcome = { kind: 'refused', refusal: 'no_agent' };
const NOT_DUE: SendTypeOutcome = { kind: 'refused', refusal: 'not_due' };

/* The hold a send record's `queued` answer names, or null: a tray send's
   hold, or `writer_working`, a plan's line that waits for the writer's turn
   to end (`plan_line` in cowork-server). */
function recordHoldOf(reason: unknown): SendHoldReason | null {
  return isOneOf(SEND_HOLD_REASONS, reason) ? reason : null;
}
const ACT_UNAVAILABLE: SendQueueActionOutcome = { kind: 'failed', failure: 'unavailable' };
const NOT_QUEUED: SendQueueActionOutcome = { kind: 'refused', refusal: 'not_queued' };
const DIALOG_OPEN: SendQueueActionOutcome = { kind: 'refused', refusal: 'dialog_open' };
const EDIT_HELD: SendQueueActionOutcome = { kind: 'edit_held' };
const TAKEN: SendQueueActionOutcome = { kind: 'taken' };
const RESOLVED: SendQueueActionOutcome = { kind: 'resolved' };
const NOT_OPEN: SendQueueActionOutcome = { kind: 'not_open' };
const TAB_GONE: TrayDelivery = { result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null };

/* A `removed` report with its reason. */
function removedFor(reason: 'removed_by_user' | 'restarted' | 'switched_accounts'): TrayDelivery {
  return { result: 'removed', reason, at: null, entered_at: null, evidence: null };
}

/* Whether a release check's refusal says the sidecar no longer holds the
   item queued, which drops it: the send or record is unknown, a tray send
   is no longer `queued`, or a record is closed. */
function dropsItem(answer: Extract<SidecarAnswer<unknown>, { kind: 'refused' }>): boolean {
  return (answer.status === 404 && answer.refusal === 'not_found')
    || (answer.status === 409 && (answer.refusal === 'send_not_queued' || answer.refusal === 'send_record_closed'));
}

/* A text send's refusal before anything is recorded, or null. */
export function textRefusal(text: string): Extract<SendRefusal, 'command' | 'empty' | 'too_long'> | null {
  const refused = messageRefusal(text);
  if (refused) return refused;
  return Array.from(text).length > SEND_RECORD_TEXT_MAX_CHARS ? 'too_long' : null;
}

/* Whether the user's own click releases the item into a writer whose state
   says it can't take text, such as a running turn of a Claude Code tab whose
   hooks don't reach Cowork: Send now, and Send anyway over a draft there.
   The sidecar would hold any other release of it with `no_input_state`. */
function overWriterState(mode: ReleaseMode): boolean {
  return mode === 'send_now' || mode === 'send_anyway';
}

/* Whether a Send now's typing met a dialog: the screen check's `dialog`
   blocker. The key counter's `dialog` cause alone is none: it lasts past the
   dialog after a key the counter couldn't follow inside it (redirects.ts's
   readDialogKey), until Cowork can follow the input again, as after the user
   sends a message in the tab. */
function metDialog(mode: ReleaseMode, screen: ScreenBlocker | null): boolean {
  return sendsNow(mode) && screen === 'dialog';
}

export function createSendQueue(deps: SendQueueDeps): SendQueue {
  /* Each session's items, oldest first. A session with none has no key. */
  const queues = new Map<string, Entry[]>();
  const returned: Returned[] = [];
  /* The action or release check each session runs now, and those waiting
     behind it. */
  const locks = new Map<string, Promise<void>>();
  /* The item each session's release types now. */
  const typingNow = new Map<string, Typing>();
  /* The record ids this run made. The start read leaves them to this run,
     except those a switch drain closed, which it hands to their store's
     next start read. */
  const ownRecords = new Set<string>();
  const lastMailDelivery = new Map<string, { scope: string | null; batch: string; result: Extract<SendTypeOutcome, { kind: 'typed' }> }>();
  /* The stores whose start read this run did. */
  const readScopes = new Set<string>();
  /* Each typed record's text, by record id, from its `written` write until
     the record is `answered` or `resolved` (the module header's after the
     typing). */
  const kept = new Map<string, TextRecord>();
  /* The switch drains and agent ends so far, and the count of ends at each
     ended session's latest end (the join fence). */
  let switches = 0;
  let ends = 0;
  const endedAt = new Map<string, number>();
  /* Cancels the retries that wait their turn. */
  const retries = new Set<() => void>();
  let cancelTimer: (() => void) | null = null;
  let stopped = false;

  function snapshot(): SendQueueSnapshot {
    const scope = deps.scope();
    const views: SendQueueView[] = [];
    for (const [sessionId, entries] of queues) {
      const shown = entries.filter((entry) => entry.scope === scope);
      if (shown.length > 0) views.push({ sessionId, agentName: shown[shown.length - 1].agentName, items: shown.map(viewOf) });
    }
    return {
      queues: views, returned: returned.filter((entry) => entry.scope === scope).map((entry) => ({ ...entry.text, scope: entry.scope })), scope,
    };
  }

  function viewOf(entry: Entry): QueuedItem {
    const screen = entry.screen === null ? {} : { screen: entry.screen };
    const cause = entry.cause === null ? {} : { cause: entry.cause };
    const off = entry.sendNowOff === null ? {} : { sendNowOff: entry.sendNowOff };
    const typing = entry.typing ? { typing: true } : {};
    return entry.kind === 'tray'
      ? {
        kind: 'tray', id: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, pageId: entry.pageId,
        noteCount: entry.noteCount, reason: entry.reason, queuedAt: entry.queuedAt, ...screen, ...cause, ...off, ...typing,
      }
      : {
        kind: 'text', id: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, box: entry.box, text: entry.text,
        reason: entry.reason, queuedAt: entry.queuedAt, ...screen, ...cause, ...off, ...typing,
      };
  }

  function changed(): void {
    try {
      deps.push(snapshot());
    } catch {
      diagnostic(LOGGER, 'WARNING', 'factory_send_queue_push_failed');
    }
  }

  function find(id: string): Entry | null {
    for (const entries of queues.values()) {
      const entry = entries.find((queued) => queued.id === id);
      if (entry) return entry;
    }
    return null;
  }

  /* Whether the entry is still in its session's queue. */
  function holds(entry: Entry): boolean {
    return queues.get(entry.sessionId)?.includes(entry) ?? false;
  }

  function add(entry: Entry): void {
    const entries = queues.get(entry.sessionId) ?? [];
    entries.push(entry);
    queues.set(entry.sessionId, entries);
    logCause(entry);
    changed();
    schedule();
  }

  /* Takes the entry out of its queue. */
  function leave(entry: Entry): void {
    const entries = queues.get(entry.sessionId);
    const index = entries?.indexOf(entry) ?? -1;
    if (!entries || index < 0) return;
    entries.splice(index, 1);
    if (entries.length === 0) queues.delete(entry.sessionId);
    changed();
  }

  /* Gives the entry its newest hold reason, blocker, key counter's cause and
     what keeps Send now off, and pushes only a change. */
  function update(
    entry: Entry, reason: SendHoldReason, screen: ScreenBlocker | null, cause: InputHoldCause | null, off: SendNowOff | null,
  ): void {
    if (entry.reason === reason && entry.screen === screen && entry.cause === cause && entry.sendNowOff === off) return;
    entry.reason = reason;
    entry.screen = screen;
    entry.cause = cause;
    entry.sendNowOff = off;
    logCause(entry);
    if (holds(entry)) changed();
  }

  /* Logs the key counter's cause of an input_not_clear hold, once per item
     and cause, so a hold that stays names its cause at the default level. */
  function logCause(entry: Entry): void {
    if (entry.reason !== 'input_not_clear' || entry.cause === null || entry.causesLogged.has(entry.cause)) return;
    entry.causesLogged.add(entry.cause);
    diagnostic(LOGGER, 'WARNING', `factory_send_queue_input_not_clear_${entry.cause}`, { session_id: entry.sessionId });
  }

  /* Puts a text send's words back on their way to their box, in the store
     the item belongs to, once. */
  function giveBack(entry: TextRecord, cause: SendReturnCause): void {
    if (isOneOf(FIXED_LINE_BOXES, entry.box)) return;
    if (returned.some((back) => back.text.id === entry.id)) return;
    returned.push({
      scope: entry.scope,
      text: {
        id: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, box: entry.box, text: entry.text, cause,
        returnedAt: deps.clock.wall().toISOString(),
      },
    });
    changed();
  }

  /* Runs `run` once the session's action or release check before it is
     done, so one runs at a time per tab. */
  function exclusive<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const before = locks.get(sessionId) ?? Promise.resolve();
    const mine = before.then(run);
    const settled = mine.then(() => {}, () => {});
    locks.set(sessionId, settled);
    void settled.then(() => {
      if (locks.get(sessionId) === settled) locks.delete(sessionId);
    });
    return mine;
  }

  /* The join fence now (JoinFence). */
  function fence(): JoinFence {
    return { scope: deps.scope(), switches, ends };
  }

  /* How the store or the writer changed since `since`: a switch drained the
     queues, or the session's agent ended for good. */
  function broken(since: JoinFence, sessionId: string): 'switched' | 'ended' | null {
    if (since.switches !== switches || since.scope !== deps.scope()) return 'switched';
    return (endedAt.get(sessionId) ?? 0) > since.ends ? 'ended' : null;
  }

  /* Starts the release checks' timer while any queue holds items. */
  function schedule(): void {
    if (cancelTimer || stopped || queues.size === 0) return;
    cancelTimer = deps.clock.after(SEND_QUEUE_POLL_MS, () => {
      cancelTimer = null;
      for (const sessionId of [...queues.keys()]) {
        /* A tab whose action or check still runs gets its next check at the
           next tick. */
        if (!locks.has(sessionId)) checkHead(sessionId);
      }
      schedule();
    });
  }

  /* Whether an open Edit box holds one of the entries. */
  function editHeld(entries: readonly Entry[]): boolean {
    const now = deps.clock.now();
    return entries.some((entry) => entry.editUntil !== null && now < entry.editUntil);
  }

  /* The head item's release check, in the session's turn, under the module
     header's rules. A held head's reason, blocker, cause and what keeps
     Send now off go to every item behind it. */
  function checkHead(sessionId: string): void {
    void exclusive(sessionId, async () => {
      const entries = queues.get(sessionId);
      const head = entries?.[0];
      if (!entries || !head || stopped || head.scope !== deps.scope() || editHeld(entries)) return;
      if (!deps.terminal(sessionId) && !deps.trustStep(sessionId)) return;
      const released = await release(head, 'check');
      if (released.kind !== 'held') return;
      for (const entry of (queues.get(sessionId) ?? []).slice(1)) {
        update(entry, released.reason, released.screen, released.cause, released.sendNowOff);
      }
    }).catch(() => diagnostic(LOGGER, 'WARNING', 'factory_send_queue_check_failed'));
  }

  /* Posts once, and while no sidecar answers, again RETRY_FIRST_MS later and
     twice as long each time after, up to RETRY_MAX_MS, until a sidecar
     answers or refuses it or the queue stops. Answers the first try, so no
     drain or typing waits on the retries; `settled` runs with the answer
     that ended the tries. Logs the first try no sidecar answered, and a
     refusal, with no text. */
  async function persist<T>(
    name: string, post: () => Promise<SidecarAnswer<T>>, settled?: (answer: SidecarAnswer<T>) => void,
  ): Promise<SidecarAnswer<T>> {
    const next = (answer: SidecarAnswer<T>, wait: number): void => {
      if (answer.kind !== 'unavailable') {
        if (answer.kind === 'refused') diagnostic(LOGGER, 'WARNING', `factory_send_queue_${name}_refused`, { status: answer.status });
        settled?.(answer);
        return;
      }
      if (wait === RETRY_FIRST_MS) diagnostic(LOGGER, 'WARNING', `factory_send_queue_${name}_not_recorded`);
      if (stopped) return;
      const cancel = deps.clock.after(wait, () => {
        retries.delete(cancel);
        if (stopped) return;
        post().then((again) => next(again, Math.min(wait * 2, RETRY_MAX_MS)), () => {
          diagnostic(LOGGER, 'WARNING', `factory_send_queue_${name}_failed`);
        });
      });
      retries.add(cancel);
    };
    const first = await post();
    next(first, RETRY_FIRST_MS);
    return first;
  }

  /* The body of a `queued` record write: the first write, a release check
     or an Edit. The record keeps the text from its first key over an empty
     box (terminal-typing.ts's fromFirstKey), since the sidecar finds it at
     the end of the prompt that carried it, and over an empty box no white
     space before that key reaches that prompt. That first key is neither
     white space nor a control character: a leading format character such
     as U+200B goes in as a key, so the record keeps it. A kept card's
     record carries the card and its line's decision instead of text: the
     sidecar builds the line. */
  function queuedWrite(entry: TextEntry, screen: TrayScreenRead | null, sendNow: boolean, retry = false): SendRecordWrite {
    return {
      state: 'queued', session_id: entry.sessionId, box: entry.box, text: isOneOf(SIDECAR_LINE_BOXES, entry.box) ? null : fromFirstKey(entry.text), reason: null, screen,
      send_now: sendNow, entered_at: null, retry,
      ...(entry.box === 'mail_delivery' ? { mail_batch_id: entry.mailBatchId } : {}),
      ...(entry.box === 'sign_off_delivery' || entry.box === 'plan_delivery' ? { ask_id: entry.askId } : {}),
      ...(entry.box === 'kept_ask' ? { ask_id: entry.askId, kept: entry.kept } : {}),
      ...(entry.box === 'coordinator_prepare' || entry.box === 'coordinator_suggest' ? { work_item_id: entry.workItemId } : {}),
    };
  }

  /* Takes the line the sidecar built (SIDECAR_LINE_BOXES) from the record's
     answer, and answers whether the entry has a line to type. Any other
     box's entry carries its own text. */
  function takesSidecarLine(entry: TextEntry, answer: RecordAnswer): boolean {
    if (!isOneOf(SIDECAR_LINE_BOXES, entry.box)) return true;
    if (answer.text !== null) entry.text = answer.text;
    return entry.text !== '';
  }

  /* A record write that closes the record, or marks it written. */
  function closingWrite(
    entry: TextRecord, state: 'written' | 'tab_gone' | 'removed', reason: SendRecordReason | null, enteredAt: string | null, sendNow: boolean,
  ): SendRecordWrite {
    return { state, session_id: entry.sessionId, box: entry.box, text: null, reason, screen: null, send_now: sendNow, entered_at: enteredAt, retry: false };
  }

  /* Keeps a record's words for the user's Retry, until the record is
     `answered` or `resolved` (recordChanged). */
  function keep(entry: TextRecord): void {
    kept.set(entry.id, { id: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, box: entry.box, text: entry.text, scope: entry.scope });
  }

  /* Writes a typed record `written` in its store, under persist's rules: a
     record that stays `queued` would give its typed words back at the
     store's next start read. */
  async function recordWritten(entry: TextEntry, typed: Extract<TextTypingResult, { kind: 'typed' }>, sendNow: boolean): Promise<void> {
    if (entry.box === 'mail_delivery' && deps.scope() === entry.scope) {
      const result = { kind: 'typed', id: entry.id, agentName: entry.agentName, state: typed.state } as const;
      lastMailDelivery.set(entry.sessionId, { scope: entry.scope, batch: entry.mailBatchId, result });
    }
    /* A fixed line, a mail delivery's nudge, a Sign off's line or a line to
       the coordinator about new work, offers no Retry. */
    if (!isOneOf(FIXED_LINE_BOXES, entry.box)) keep(entry);
    const write: SendRecordWrite = {
      ...closingWrite(entry, 'written', null, typed.enteredAt, sendNow), ...(typed.writerState && { writer_state: typed.writerState }),
    };
    await persist('record_written', () => deps.storeSidecar(entry.scope).writeRecord(entry.id, write));
  }

  /* Closes a record that left the queue unsent, in its store, under
     persist's rules. `settled` runs once a sidecar answered or refused the
     close: the words may then go back to their box, which takes them from
     the closed record. */
  async function closeRecord(
    entry: TextRecord, state: 'tab_gone' | 'removed', reason: SendRecordReason | null, settled?: () => void,
  ): Promise<void> {
    await persist(`record_${state}`, () => deps.storeSidecar(entry.scope).writeRecord(entry.id, closingWrite(entry, state, reason, null, false)), settled);
  }

  /* Closes a record whose words the window's box keeps, and marks them
     taken once the close is answered, so no start read gives them back. */
  function closeKept(entry: TextRecord, state: 'tab_gone' | 'removed', reason: SendRecordReason | null): Promise<void> {
    return closeRecord(entry, state, reason, () => { takeRecord(entry.id, entry.scope); });
  }

  /* Marks a closed record's words taken in its store, under persist's
     rules, until the sidecar answers 2xx or refuses it (404, 409). */
  function takeRecord(recordId: string, scope: string | null): void {
    void persist('record_taken', () => deps.storeSidecar(scope).takeRecord(recordId));
  }

  /* Reports a tray send that left the queue unsent, in its store, under
     persist's rules. */
  async function reportTray(send: TraySend, delivery: TrayDelivery): Promise<void> {
    await persist(delivery.result, () => deps.storeSidecar(send.scope).deliver(send.id, { ...delivery, recipient_session_id: send.sessionId }));
  }

  /* Settles an item a drain took: End agent's drain reports a tray send
     `tab_gone`, and closes a text send's record `tab_gone` with its words
     back in their box; a switch's reports a tray send `removed`, and closes
     a text send's record `removed`, both with `switched_accounts`, and gives
     no words back in memory: the switch replaces the window that would show
     them, so the record keeps them for its store's next start read. */
  async function settleDrained(entry: Entry, cause: DrainCause): Promise<void> {
    const switched = cause === 'switched_accounts';
    if (entry.kind === 'tray') return reportTray(entry, switched ? removedFor('switched_accounts') : TAB_GONE);
    if (!switched) return closeRecord(entry, 'tab_gone', null, () => { giveBack(entry, 'agent_ended'); });
    handToStore(entry);
    return closeRecord(entry, 'removed', 'switched_accounts');
  }

  /* Leaves a record a switch closed to its store's next start read. */
  function handToStore(entry: TextRecord): void {
    ownRecords.delete(entry.id);
    if (entry.scope !== null) readScopes.delete(entry.scope);
  }

  /* Logs a screen the release check couldn't read, once per item and
     reason. */
  function logUnread(entry: Entry, unread: ScreenUnread | null): void {
    if (unread === null || entry.unreadLogged.has(unread)) return;
    entry.unreadLogged.add(unread);
    diagnostic(LOGGER, 'WARNING', `factory_send_queue_screen_unread_${unread}`);
  }

  /* Whether the prompt log reads clear on a check's screen, which was read
     after `readFrom` on the queue's clock, with the box clear while the
     writer is idle: the screen reads the turn idle, or can't tell while the
     agent list's last poll reads the writer idle, as under auto mode's
     footer, which shows no idle sign (tray-send.ts's typeInto reads the
     sidecar's answer there). A recalled key that held the item as
     input_not_clear clears it once it is old enough to show on such a
     screen (KEY_ECHO_MS), with no key in the tab to mark it. */
  async function clearOnScreen(entry: Entry, terminal: TypingTerminal, screen: TabScreen, readFrom: number): Promise<boolean> {
    if (!screen.clear) return false;
    const turn = screen.turn?.turn ?? null;
    const listed = await deps.readAgent(entry.sessionId);
    if (turn === null ? listed?.status !== 'idle' : turn !== 'idle') return false;
    /* A Codex tab's composer stands for its prompt (localHold). */
    if (terminal.harness === 'codex_tab') return true;
    const input = terminal.promptInput({
      askedSincePrompt: false, editorMode: await terminal.editorMode(), screenIdleClear: true, screenGated: true,
      sinceMarkMs: deps.clock.now() - readFrom, recentPrompts: [], listedIdle: listedIdle(listed),
    });
    return input.kind === 'clear';
  }

  /* What a check read that keeps Send now off on an input_not_clear hold,
     on the terms the typing lets the screen answer for it (tray-send.ts's
     typeInto): text in the box; a writer not known to be idle, unless the
     agent list's last poll reads it idle and the screen doesn't read its
     turn working, since the typing needs the list's fresh read idle; or
     something in the tab less than KEY_ECHO_MS ago, which the typing's read
     of the key log holds. A check that comes KEY_ECHO_MS after that turns
     Send now back on. Where the screen can't tell the turn, the typing also
     needs the sidecar's answer to read the writer idle, which no check
     reads, so a click there can still hold the item with writer_busy until
     the next check turns Send now back on. */
  async function sendNowOffAt(entry: Entry, screen: TabScreen, terminal: TypingTerminal): Promise<SendNowOff | null> {
    if (screen.boxText) return 'box_text';
    const idle = screen.turn?.turn !== 'working' && (await deps.readAgent(entry.sessionId))?.status === 'idle';
    if (!idle) return 'writer_busy';
    return terminal.keyAgeMs() < KEY_ECHO_MS ? 'recent_key' : null;
  }

  /* Desktop main's own checks for a head they held, with no sidecar call:
     factory-m0's hold on the input, then the screen, which must read clear.
     The prompt's draft names the reason the screen holds it for. A clear
     box holds too while the tool call that held Cowork's Enter waits. Null
     once they pass, or where only the sidecar's recent prompts can tell a
     draft (below). A hold on the user's input stands with no key since, until
     SEND_QUEUE_INPUT_RECHECK_MS, or for input_not_clear until the prompt log
     reads clear on the screen read after `readFrom`; an input_not_clear
     hold takes that read's blocker and, for a hold the key counter gave a
     cause, what keeps Send now off, so Send now goes off under a menu that
     opened since. A Codex tab's composer stands for its prompt, so only a
     Claude Code tab's hold carries the key counter's cause here. */
  async function localHold(entry: Entry, screen: TabScreen, readFrom: number): Promise<Extract<Released, { kind: 'held' }> | null> {
    const terminal = deps.terminal(entry.sessionId);
    if (!terminal) return null;
    const inputHold = await terminal.inputHold();
    if (inputHold) {
      return { kind: 'held', reason: inputHold === 'writer_paused' ? 'writer_paused' : 'input_not_clear', screen: null, cause: null, sendNowOff: null };
    }
    const held = entry.heldInput;
    if (held && heldByInput(entry.reason, entry.screen) && !terminal.typedSince(held.mark)
      && deps.clock.now() - held.at < SEND_QUEUE_INPUT_RECHECK_MS
      && !(entry.reason === 'input_not_clear' && await clearOnScreen(entry, terminal, screen, readFrom))) {
      if (entry.reason !== 'input_not_clear') return { kind: 'held', reason: entry.reason, screen: entry.screen, cause: entry.cause, sendNowOff: null };
      const sendNowOff = entry.cause === null ? null : await sendNowOffAt(entry, screen, terminal);
      return { kind: 'held', reason: entry.reason, screen: screen.blocker, cause: entry.cause, sendNowOff };
    }
    /* The tool call that held Cowork's Enter still waits, so typing again
       would only press the words out again (tray-send.ts, step 5). */
    if (screen.clear && screen.toolWaits) return { kind: 'held', reason: 'input_not_clear', screen: 'tool_waits', cause: null, sendNowOff: null };
    if (screen.clear) return null;
    /* A Codex tab's composer stands for its prompt: a screen that reads
       neither clear nor blocked shows the user's text (tray-send.ts, step 4). */
    if (terminal.harness === 'codex_tab') {
      return screen.blocker === null
        ? { kind: 'held', reason: 'unsent_text', screen: null, cause: null, sendNowOff: null }
        : { kind: 'held', reason: 'input_not_clear', screen: screen.blocker, cause: null, sendNowOff: null };
    }
    const input = terminal.promptInput({
      askedSincePrompt: false, editorMode: await terminal.editorMode(), screenIdleClear: false, screenGated: true, sinceMarkMs: null,
      recentPrompts: [],
    });
    if (input.kind === 'draft') return { kind: 'held', reason: 'unsent_text', screen: null, cause: null, sendNowOff: null };
    /* The writer's recent prompts may confirm the Enter before this text and
       make it a draft (redirects.ts's `taken_back`), and only the sidecar
       gives them, so the release reads it. What it answers holds the item
       until a key or SEND_QUEUE_INPUT_RECHECK_MS (heldInput). */
    if (input.kind === 'not_clear' && input.cause === 'taken_back' && screen.boxText) return null;
    if (input.kind !== 'not_clear') return { kind: 'held', reason: 'input_not_clear', screen: screen.blocker, cause: null, sendNowOff: null };
    return { kind: 'held', reason: 'input_not_clear', screen: screen.blocker, cause: input.cause, sendNowOff: await sendNowOffAt(entry, screen, terminal) };
  }

  /* Send now on an input_not_clear hold types only where this check reads
     nothing that keeps Send now off (sendNowOffAt) and the screen reads
     the box clear. Otherwise the item waits with the blocker the screen
     shows and what keeps Send now off, which turns the window's Send now
     off. Null once the checks pass, and the typing reads the list, the
     screen and the key log again (tray-send.ts's typeInto), or for a gone
     terminal, which the release answers. */
  async function overKeysHold(entry: Entry, screen: TabScreen): Promise<Extract<Released, { kind: 'held' }> | null> {
    const terminal = deps.terminal(entry.sessionId);
    if (!terminal) return null;
    const off = await sendNowOffAt(entry, screen, terminal);
    if (screen.clear && off === null) return null;
    return { kind: 'held', reason: 'input_not_clear', screen: screen.blocker, cause: entry.cause, sendNowOff: off };
  }

  /* An item's release check under the module header's rules. */
  async function release(entry: Entry, mode: ReleaseMode): Promise<Released> {
    if (!holds(entry)) return LEFT;
    /* Before the screen read, so a key's age on that read counts from here
       (localHold). */
    const readFrom = deps.clock.now();
    const screen = await deps.typing.screen(entry.sessionId);
    logUnread(entry, screen.unread);
    /* Send now never types while the screen shows a dialog. The agent
       list's waitingFor and the sidecar's needs_you alone refuse nothing:
       the screen read the release posts decides. */
    if (sendsNow(mode) && screen.dialog) return DIALOG;
    if (!holds(entry)) return LEFT;
    if (mode === 'send_now_over_keys') {
      const held = await overKeysHold(entry, screen);
      if (!holds(entry)) return LEFT;
      if (held) {
        update(entry, held.reason, held.screen, held.cause, held.sendNowOff);
        return held;
      }
    }
    if (mode === 'check' && LOCAL_HOLD_REASONS.includes(entry.reason)) {
      const held = await localHold(entry, screen, readFrom);
      if (!holds(entry)) return LEFT;
      if (held) {
        update(entry, held.reason, held.screen, held.cause, held.sendNowOff);
        return held;
      }
    }
    const mark = deps.terminal(entry.sessionId)?.inputMark() ?? null;
    const startedAt = deps.clock.now();
    let released: Released;
    try {
      released = entry.kind === 'tray' ? await releaseTray(entry, mode, screen) : await releaseText(entry, mode, screen);
    } finally {
      /* The release settled its typing, or threw: an item it kept no longer
         shows as typing. */
      if (entry.typing) {
        entry.typing = false;
        if (holds(entry)) changed();
      }
    }
    if (holds(entry)) {
      entry.heldInput = released.kind === 'held' && heldByInput(released.reason, released.screen) && mark !== null
        ? { mark, at: startedAt } : null;
    }
    return released;
  }

  /* Runs an item's typing as the session's typing now, so a drain that
     comes meanwhile marks it instead of settling it, and cancels its
     Enter. The snapshot marks the item `typing` from its first write, once
     the typing's own checks passed, until its release settles it (release). */
  async function typeAs<T>(
    entry: Entry, run: (cancelled: () => boolean, writing: () => void) => Promise<T>,
  ): Promise<{ readonly result: T; readonly typing: Typing }> {
    const typing: Typing = { entry, cancelled: false, drained: null };
    typingNow.set(entry.sessionId, typing);
    const writing = () => {
      if (entry.typing) return;
      entry.typing = true;
      if (holds(entry)) changed();
    };
    try {
      return { result: await run(() => typing.cancelled, writing), typing };
    } finally {
      if (typingNow.get(entry.sessionId) === typing) typingNow.delete(entry.sessionId);
    }
  }

  /* The sidecar or the typing says a text send's terminal is gone, before
     Cowork's first key. While no terminal runs for the tab, the item waits
     as `stopped`, and the agentEnded call that follows the exit decides.
     With a terminal running, the item leaves, and its words go back to
     their box once its record is closed (`recordClosed` says the sidecar
     closed it already). */
  async function terminalGone(entry: TextEntry, recordClosed: boolean): Promise<Released> {
    /* The sidecar closes a record `tab_gone` only for a writer that offers no
       Resume; one that offers Resume keeps it `queued` as `stopped`. So only a
       typing that found no terminal, with the record still open, keeps the
       item for agentEnded to decide. */
    if (!recordClosed && !deps.terminal(entry.sessionId)) {
      update(entry, 'stopped', null, null, null);
      return { kind: 'held', reason: 'stopped', screen: null, cause: null, sendNowOff: null };
    }
    leave(entry);
    if (recordClosed) giveBack(entry, 'agent_ended');
    else await closeRecord(entry, 'tab_gone', null, () => { giveBack(entry, 'agent_ended'); });
    return LEFT;
  }

  async function releaseTray(entry: TrayEntry, mode: ReleaseMode, screen: TabScreen): Promise<Released> {
    const screenRead = screen.turn;
    const sendNow = mode === 'send_now';
    const postedAt = deps.clock.now();
    entry.attemptId ??= deps.newAttemptId();
    const answered = await deps.sidecar.release(entry.id, {
      recipient_session_id: entry.sessionId, screen: screenRead, send_now: overWriterState(mode), attempt_id: entry.attemptId,
    });
    /* No answer: the attempt may have released the send, so the next check
       names it again. */
    if (answered.kind === 'unavailable') return UNAVAILABLE;
    entry.attemptId = null;
    if (answered.kind === 'refused') {
      if (!dropsItem(answered)) return UNAVAILABLE;
      leave(entry);
      return LEFT;
    }
    const answer = answered.value;
    /* A quit or a drain came while the sidecar answered: type nothing. A
       drain's `removed` report can't return a send the release moved to
       `sending`, so this returns it. */
    if (stopped) return UNAVAILABLE;
    if (!holds(entry)) {
      if (answer.delivered === 'to_type') await reportTray(entry, { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null });
      return LEFT;
    }
    /* The release computes the send's own session's writer, so an answer
       for another tab types nothing. */
    if (answer.session_id !== entry.sessionId || answer.send_id !== entry.id) {
      diagnostic(LOGGER, 'WARNING', 'factory_send_queue_release_names_another_send');
      return UNAVAILABLE;
    }
    entry.agentName = answer.agent_name;
    /* The writer's terminal is gone. The sidecar moved the send to
       `needs_attention`, with `writer_ended` or `tab_gone`, or it returned
       the notes to the tray, or it waits Proposed on the user's go to
       reopen an ended writer. Either way the item leaves the queue,
       whatever the terminal reads now. */
    if (answer.delivered === 'held' || answer.delivered === 'proposed') {
      leave(entry);
      return LEFT;
    }
    if (answer.delivered === 'queued') {
      const reason = holdReasonOf(answer.reason) ?? entry.reason;
      const blocker = heldOnScreen(reason, screen.blocker);
      update(entry, reason, blocker, null, null);
      /* A `needs_you` answer keeps the item held with its reason, for Send
         now too, which already refused on a dialog the screen showed
         (release). */
      return { kind: 'held', reason, screen: blocker, cause: null, sendNowOff: null };
    }
    const { result: outcome, typing } = await typeAs(entry, (cancelled, writing) => deps.typing.typeTray({
      answer, target: answered.target, pageId: entry.pageId, sendAnyway: mode === 'send_anyway', sendNow,
      screenOverKeys: mode === 'send_now_over_keys', postedAt, cancelled, writing,
    }));
    if (outcome.kind === 'typed') {
      if (outcome.state === 'read') return UNAVAILABLE;
      leave(entry);
      return { kind: 'typed', state: outcome.state };
    }
    /* A quit cut the typing short: the sidecar's quit receipt returns the
       send. */
    if (stopped) return UNAVAILABLE;
    if (typing.drained) {
      await settleDrained(entry, typing.drained);
      return LEFT;
    }
    switch (outcome.kind) {
      case 'queued': {
        const screen = outcome.screen ?? null;
        const cause = outcome.cause ?? null;
        const sendNowOff = outcome.sendNowOff ?? null;
        update(entry, outcome.reason, screen, cause, sendNowOff);
        return metDialog(mode, screen)
          ? DIALOG : { kind: 'held', reason: outcome.reason, screen, cause, sendNowOff };
      }
      /* The sidecar returned the notes to the tray, as for a terminal
         gone before Cowork's first key: the item leaves. */
      case 'returned':
        leave(entry);
        return LEFT;
      /* The sidecar flagged the send, as for a terminal gone while Cowork
         typed: it leaves the queue, and the Sent row offers Retry. A send
         that waits on the user's go to reopen its writer leaves it too. */
      case 'attention':
      case 'proposed':
      case 'already_dispatched':
        leave(entry);
        return LEFT;
      case 'failed':
        return UNAVAILABLE;
    }
  }

  async function releaseText(entry: TextEntry, mode: ReleaseMode, screen: TabScreen): Promise<Released> {
    const screenRead = screen.turn;
    if (entry.scope !== deps.scope()) return UNAVAILABLE;
    const sendNow = mode === 'send_now';
    const postedAt = deps.clock.now();
    const answered = await deps.sidecar.writeRecord(entry.id, queuedWrite(entry, screenRead, overWriterState(mode)));
    if (answered.kind === 'unavailable') return UNAVAILABLE;
    if (answered.kind === 'refused') {
      const claimedElsewhere = entry.box === 'mail_delivery' && answered.status === 409 && answered.refusal === 'send_record_queued';
      if (!dropsItem(answered) && !claimedElsewhere) return UNAVAILABLE;
      if (!holds(entry)) return LEFT;
      /* The record closed elsewhere, as at a records delete: desktop main
         may hold the only copy of the words. */
      leave(entry);
      giveBack(entry, 'not_delivered');
      return LEFT;
    }
    const answer = answered.value;
    /* A quit or a drain came while the sidecar answered: type nothing. The
       drain closes the record. */
    if (stopped || entry.scope !== deps.scope()) return UNAVAILABLE;
    if (!holds(entry)) return LEFT;
    entry.agentName = answer.agentName;
    const lined = takesSidecarLine(entry, answer);
    if (answer.delivered === null) {
      /* The writer's terminal is gone, and the record moved to `tab_gone`,
         or the record closed elsewhere. A record the sidecar flagged while
         it waited (`queued_too_long`) leaves the queue, and its words stay
         kept for the user's Retry from the record's row. */
      if (answer.state === 'tab_gone') return terminalGone(entry, true);
      if (isOneOf(SEND_RECORD_RETRY_STATES, answer.state)) {
        keep(entry);
      }
      leave(entry);
      return LEFT;
    }
    if (answer.delivered === 'queued') {
      const reason = recordHoldOf(answer.reason) ?? entry.reason;
      const blocker = heldOnScreen(reason, screen.blocker);
      update(entry, reason, blocker, null, null);
      /* A `needs_you` answer keeps the item held with its reason, for Send
         now too, which already refused on a dialog the screen showed
         (release). */
      return { kind: 'held', reason, screen: blocker, cause: null, sendNowOff: null };
    }
    /* A kept card's record answered with no line to type: nothing types,
       and the record closes, so the card takes another click. */
    if (!lined) {
      leave(entry);
      await closeRecord(entry, 'removed', 'not_delivered');
      return LEFT;
    }
    const { result, typing } = await typeAs(entry, (cancelled, writing) => typeText(
      entry, answer, answered.target,
      { sendAnyway: mode === 'send_anyway', sendNow, screenOverKeys: mode === 'send_now_over_keys', cancelled, writing }, postedAt,
    ));
    if (result.kind === 'typed') {
      leave(entry);
      await recordWritten(entry, result, sendNow);
      return { kind: 'typed', state: result.state };
    }
    /* A quit cut the typing short: the record stays `queued` for the
       restart return. */
    if (stopped) return UNAVAILABLE;
    if (typing.drained) {
      await settleDrained(entry, typing.drained);
      return LEFT;
    }
    switch (result.kind) {
      case 'held': {
        const screen = result.screen ?? null;
        const cause = result.cause ?? null;
        const sendNowOff = result.sendNowOff ?? null;
        update(entry, result.reason, screen, cause, sendNowOff);
        return metDialog(mode, screen)
          ? DIALOG : { kind: 'held', reason: result.reason, screen, cause, sendNowOff };
      }
      case 'not_typed':
        return { kind: 'held', reason: entry.reason, screen: entry.screen, cause: entry.cause, sendNowOff: entry.sendNowOff };
      case 'tab_gone':
        return terminalGone(entry, false);
      case 'stopped':
        leave(entry);
        diagnostic(LOGGER, 'INFO', 'factory_send_queue_text_stopped_after_keys', { leftover: result.leftover });
        await closeRecord(entry, 'removed', 'not_delivered', () => { giveBack(entry, 'not_delivered'); });
        return LEFT;
    }
  }

  function typeText(
    entry: TextEntry, answer: RecordAnswer, target: SidecarTarget,
    how: {
      readonly sendAnyway: boolean; readonly sendNow: boolean; readonly screenOverKeys: boolean; readonly cancelled: () => boolean;
      readonly writing?: () => void;
    },
    postedAt: number,
  ) {
    if (isCoworksLine(entry)) deps.typesFixedLine(entry.sessionId, entry.text);
    return deps.typing.typeText({
      recordId: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, text: entry.text, harness: answer.harness,
      writerState: answer.writerState, askedSincePrompt: answer.askedSincePrompt, recentPrompts: answer.recentPrompts,
      sendAnyway: how.sendAnyway, sendNow: how.sendNow, screenOverKeys: how.screenOverKeys, target, postedAt, cancelled: how.cancelled,
      writing: how.writing,
      ...(entry.box === 'plan_delivery' && entry.line === 'plan_approved' && { planGo: true }),
      ...(entry.box === 'chat_view' && { pastesImagePaths: true }),
    });
  }

  function actionOutcome(released: Released): SendQueueActionOutcome {
    switch (released.kind) {
      case 'typed': return { kind: 'typed', state: released.state };
      case 'held': return released.screen === null ? { kind: 'queued', reason: released.reason } : { kind: 'queued', reason: released.reason, screen: released.screen };
      case 'left': return NOT_QUEUED;
      case 'dialog': return DIALOG_OPEN;
      case 'unavailable': return ACT_UNAVAILABLE;
    }
  }

  /* The item as it waits, for an action that types nothing. */
  function stillQueued(entry: Entry): SendQueueActionOutcome {
    return actionOutcome({ kind: 'held', reason: entry.reason, screen: entry.screen, cause: entry.cause, sendNowOff: entry.sendNowOff });
  }

  /* The window's answer for a text send that waits in the queue as `entry`
     does. */
  function textWaits(entry: Entry): SendTypeOutcome {
    return {
      kind: 'queued', id: entry.id, agentName: entry.agentName, reason: entry.reason, ...(entry.screen !== null && { screen: entry.screen }),
    };
  }

  /* A text send the store or the writer changed under (the join fence):
     after a switch its record closes `removed` with `switched_accounts` and
     keeps its words for the store's next start read; after the agent's end
     it closes `tab_gone`, and the box keeps the words. */
  async function fencedOut(entry: TextEntry, why: 'switched' | 'ended', recordClosed: boolean): Promise<SendTypeOutcome> {
    if (why === 'switched') {
      handToStore(entry);
      await closeRecord(entry, 'removed', 'switched_accounts');
      return TYPE_UNAVAILABLE;
    }
    if (recordClosed) takeRecord(entry.id, entry.scope);
    else await closeKept(entry, 'tab_gone', null);
    return NO_AGENT;
  }

  /* Whether the session's tab runs nothing now and its agent comes back at a
     Resume or a Start, which a new item waits for as the queue's older ones
     do (agentEnded). The sidecar can't say so of a relaunch that opened no
     process: its new launch has no tab yet. A running trust step keeps the
     sidecar's reason. */
  const waitsToComeBack = (sessionId: string): boolean =>
    !deps.terminal(sessionId) && !deps.trustStep(sessionId) && deps.comesBack(sessionId);

  /* The window's text send, in the session's turn, and a Retry or Ask
     again of a typed record under its own id. `closed` runs when the
     sidecar refuses the record write as closed, which only a Retry meets. */
  async function typeNew(request: SendTypeRequest, id: string, since: JoinFence, closed?: () => void): Promise<SendTypeOutcome> {
    if (request.box === 'mail_delivery') {
      const last = lastMailDelivery.get(request.sessionId);
      if (last && last.scope === since.scope && last.batch === request.mailBatchId) {
        ownRecords.delete(id);
        return last.result;
      }
      const existing = queues.get(request.sessionId)?.find(entry => entry.kind === 'text' && entry.box === 'mail_delivery' && entry.scope === since.scope);
      if (existing) {
        ownRecords.delete(id);
        return textWaits(existing);
      }
    }
    const screen = await deps.typing.screen(request.sessionId);
    if (screen.unread) diagnostic(LOGGER, 'WARNING', `factory_send_queue_screen_unread_${screen.unread}`);
    /* The request's session, box and text, with what its box carries. */
    const entry: TextEntry = {
      ...request, kind: 'text', id, agentName: '',
      reason: 'no_input_state', screen: null, cause: null, sendNowOff: null, queuedAt: deps.clock.wall().toISOString(), scope: since.scope,
      editUntil: null, unreadLogged: new Set(), causesLogged: new Set(), heldInput: null, typing: false,
    };
    const postedAt = deps.clock.now();
    if (isOneOf(FIXED_LINE_BOXES, entry.box) && (stopped || broken(since, entry.sessionId))) return TYPE_UNAVAILABLE;
    /* Only a Retry passes `closed`, so only a Retry writes `retry`. */
    const answered = await deps.sidecar.writeRecord(id, queuedWrite(entry, screen.turn, false, closed !== undefined));
    if (answered.kind === 'unavailable') {
      if (!isOneOf(FIXED_LINE_BOXES, entry.box) || stopped) return TYPE_UNAVAILABLE;
      const fenced = broken(since, entry.sessionId);
      if (fenced) return fencedOut(entry, fenced, false);
      // The claim may already be durable. Release checks retry this ID, and its batch or sign-off, before typing.
      entry.agentName = entry.sessionId;
      add(entry);
      return textWaits(entry);
    }
    if (answered.kind === 'refused') {
      if (answered.status === 409 && answered.refusal === 'send_record_closed') closed?.();
      const gone = (answered.status === 404 && answered.refusal === 'not_found') || answered.refusal === 'harness_not_supported';
      if (gone) return NO_AGENT;
      /* A new Sign off or plan record's claim refused: the line already
         went, or isn't due (`claim_typed_line` in cowork-server's
         cowork/factory/sign_off_line.py, `claim_plan_line` in
         cowork/factory/plan_line.py). So is a kept card's claim: the card
         is no longer open or already sent, or doesn't offer the line
         (`claim_kept_line` in cowork/factory/kept_asks.py). */
      const claimRefused = (entry.box === 'sign_off_delivery' || entry.box === 'plan_delivery' || entry.box === 'kept_ask')
        && answered.refusal === 'send_record_closed';
      return claimRefused ? NOT_DUE : TYPE_UNAVAILABLE;
    }
    const answer = answered.value;
    entry.agentName = answer.agentName;
    const named = { id, agentName: answer.agentName };
    const lined = takesSidecarLine(entry, answer);
    /* The writer's terminal is gone, and the record closed `tab_gone`: the
       box keeps the text. */
    if (answer.delivered === null) {
      if (answer.state === 'tab_gone') takeRecord(id, entry.scope);
      return NO_AGENT;
    }
    const fenced = broken(since, request.sessionId);
    if (fenced) return fencedOut(entry, fenced, false);
    /* A new item never types ahead of an older one: it waits for what the
       head waits for, blocker and cause included. With none ahead, it waits
       for the sidecar's reason, with what the screen showed as it answered. */
    const ahead = queues.get(request.sessionId)?.[0];
    if (answer.delivered === 'queued' || ahead) {
      if (ahead) {
        update(entry, ahead.reason, ahead.screen, ahead.cause, ahead.sendNowOff);
      } else {
        const waits = waitsToComeBack(entry.sessionId);
        const reason = waits ? 'stopped' : recordHoldOf(answer.reason) ?? entry.reason;
        update(entry, reason, waits ? null : heldOnScreen(reason, screen.blocker), null, null);
      }
      add(entry);
      return textWaits(entry);
    }
    /* A kept card's record answered with no line to type: nothing types,
       and the record closes, so the card takes another click. */
    if (!lined) {
      await closeRecord(entry, 'removed', 'not_delivered');
      return TYPE_UNAVAILABLE;
    }
    const result = await typeText(entry, answer, answered.target, {
      sendAnyway: false, sendNow: false, screenOverKeys: false, cancelled: () => broken(since, request.sessionId) !== null,
    }, postedAt);
    if (result.kind === 'typed') {
      await recordWritten(entry, result, false);
      return { kind: 'typed', ...named, state: result.state };
    }
    /* A quit cut the typing short: the record stays `queued` for the
       restart return. */
    if (stopped) return TYPE_UNAVAILABLE;
    const after = broken(since, request.sessionId);
    if (after && result.kind !== 'stopped') return fencedOut(entry, after, false);
    switch (result.kind) {
      case 'held':
      case 'not_typed':
        if (result.kind === 'held') {
          entry.reason = result.reason;
          entry.screen = result.screen ?? null;
          entry.cause = result.cause ?? null;
          entry.sendNowOff = result.sendNowOff ?? null;
        }
        add(entry);
        return textWaits(entry);
      case 'tab_gone':
        /* A tab whose agent comes back keeps the text for its Resume or Start. */
        if (!deps.terminal(request.sessionId) && deps.comesBack(request.sessionId)) {
          entry.reason = 'stopped';
          add(entry);
          return textWaits(entry);
        }
        await closeKept(entry, 'tab_gone', null);
        return NO_AGENT;
      case 'stopped':
        /* The box still holds the text, since this answer neither typed nor
           queued it, so the returned list doesn't. */
        diagnostic(LOGGER, 'INFO', 'factory_send_queue_text_stopped_after_keys', { leftover: result.leftover });
        await closeKept(entry, 'removed', 'not_delivered');
        return { kind: 'failed', failure: 'not_delivered' };
    }
  }

  /* One action on a queued item, in its session's turn. */
  async function actOn(
    entry: Entry, action: Exclude<SendQueueAction, { action: 'take_returned' | 'edit_begin' | 'edit_end' | 'retry_record' | 'resolve_record' }>,
  ): Promise<SendQueueActionOutcome> {
    if (!holds(entry) || entry.scope !== deps.scope()) return NOT_QUEUED;
    switch (action.action) {
      case 'send_now': {
        /* Send now types nothing into a tab whose terminal is gone. */
        const terminal = deps.terminal(entry.sessionId);
        if (!terminal) return stillQueued(entry);
        /* The release reads the screen afresh, so a dialog that closed since
           the last check refuses nothing. */
        if (entry.reason === 'no_input_state') return actionOutcome(await release(entry, 'send_now'));
        if (entry.screen === 'dialog') return DIALOG_OPEN;
        /* The key counter's `dialog` cause can outlast its dialog, so the
           screen says whether one still shows. */
        if (entry.cause === 'dialog' && (await deps.typing.screen(entry.sessionId)).dialog) return DIALOG_OPEN;
        /* Send now is off for every other reason but an input_not_clear hold
           the screen can answer for, which only a Claude Code tab's key
           counter gives; a Codex tab's composer stands for its prompt. */
        if (!sendNowOverKeys(entry.reason, entry.screen, entry.cause, entry.sendNowOff) || terminal.harness !== 'claude_code') {
          return stillQueued(entry);
        }
        return actionOutcome(await release(entry, 'send_now_over_keys'));
      }
      case 'send_anyway':
        if (entry.reason !== 'unsent_text') return stillQueued(entry);
        return actionOutcome(await release(entry, 'send_anyway'));
      case 'edit_text':
        return entry.kind === 'text' && !isOneOf(FIXED_LINE_BOXES, entry.box) ? editText(entry, action.text) : NOT_QUEUED;
      case 'edit_notes':
        return entry.kind === 'tray' ? editNotes(entry, action.notes) : NOT_QUEUED;
      case 'remove':
        return remove(entry);
    }
  }

  async function editText(entry: TextEntry, text: string): Promise<SendQueueActionOutcome> {
    const refusal = textRefusal(text);
    if (refusal) return { kind: 'refused', refusal };
    const screen = await deps.typing.screen(entry.sessionId);
    logUnread(entry, screen.unread);
    /* A drain may have taken the item as the screen was read. */
    if (!holds(entry)) return NOT_QUEUED;
    const answered = await deps.sidecar.writeRecord(entry.id, queuedWrite({ ...entry, text }, screen.turn, false));
    if (answered.kind === 'unavailable') return ACT_UNAVAILABLE;
    if (answered.kind === 'refused') {
      if (!dropsItem(answered)) return ACT_UNAVAILABLE;
      if (!holds(entry)) return NOT_QUEUED;
      /* The record closed elsewhere: desktop main may hold the only copy of
         the words. */
      leave(entry);
      giveBack(entry, 'not_delivered');
      return NOT_QUEUED;
    }
    entry.text = text;
    const answer = answered.value;
    if (answer.delivered === null) {
      if (answer.state !== 'tab_gone') {
        leave(entry);
        return NOT_QUEUED;
      }
      return (await terminalGone(entry, true)).kind === 'held' ? { kind: 'edited' } : NOT_QUEUED;
    }
    /* A `stopped` item waits for Resume whatever the sidecar answers, and an
       item it would release waits as it did until its next check. */
    if (answer.delivered === 'queued' && entry.reason !== 'stopped') {
      const reason = recordHoldOf(answer.reason) ?? entry.reason;
      update(entry, reason, heldOnScreen(reason, screen.blocker), null, null);
    }
    changed();
    return { kind: 'edited' };
  }

  async function editNotes(entry: TrayEntry, notes: Extract<SendQueueAction, { action: 'edit_notes' }>['notes']): Promise<SendQueueActionOutcome> {
    const answered = await deps.sidecar.editNotes(entry.id, { notes: notes.map((edit) => ({ note_id: edit.noteId, note: edit.note })) });
    if (answered.kind === 'unavailable') return ACT_UNAVAILABLE;
    if (answered.kind === 'refused') {
      if (!dropsItem(answered)) return ACT_UNAVAILABLE;
      leave(entry);
      return NOT_QUEUED;
    }
    /* The sidecar rebuilt the message; the next release check reads it. */
    return { kind: 'edited' };
  }

  async function remove(entry: Entry): Promise<SendQueueActionOutcome> {
    if (entry.kind === 'tray') {
      const answered = await deps.sidecar.deliver(entry.id, { ...removedFor('removed_by_user'), recipient_session_id: entry.sessionId });
      /* A send the sidecar no longer holds queued answers `removed` with
         delivery_conflict. */
      const gone = answered.kind === 'refused' && (dropsItem(answered) || answered.refusal === 'delivery_conflict');
      if (answered.kind !== 'answered' && !gone) return ACT_UNAVAILABLE;
      leave(entry);
      return answered.kind === 'answered' ? { kind: 'removed', text: null } : NOT_QUEUED;
    }
    const answered = await deps.sidecar.writeRecord(entry.id, closingWrite(entry, 'removed', 'removed_by_user', null, false));
    if (answered.kind === 'unavailable' || (answered.kind === 'refused' && !dropsItem(answered))) return ACT_UNAVAILABLE;
    /* The words go back to their box even when the record closed
       elsewhere, since desktop main holds the only copy. */
    leave(entry);
    giveBack(entry, 'removed_by_user');
    return { kind: 'removed', text: isOneOf(FIXED_LINE_BOXES, entry.box) ? null : entry.text };
  }

  /* Remove of a tray send the queue doesn't hold, as one whose join never
     landed: the sidecar returns it with `removed_by_user` while it holds it
     queued, and refuses any other. */
  async function removeUnheld(sendId: string, sessionId?: string): Promise<SendQueueActionOutcome> {
    const answered = await deps.sidecar.deliver(sendId, { ...removedFor('removed_by_user'), recipient_session_id: sessionId });
    if (answered.kind === 'answered') return { kind: 'removed', text: null };
    return answered.kind === 'refused' ? NOT_QUEUED : ACT_UNAVAILABLE;
  }

  /* An Edit box opened or closed on the item. Its close lets the tab's head
     get its check at once. */
  function editHold(entry: Entry, opened: boolean): SendQueueActionOutcome {
    entry.editUntil = opened ? deps.clock.now() + SEND_QUEUE_EDIT_HOLD_MS : null;
    if (!opened && queues.has(entry.sessionId)) checkHead(entry.sessionId);
    return EDIT_HELD;
  }

  /* The user's Retry or Ask again of a typed record, in its session's turn,
     under the module header's after the typing: the record's kept text goes
     as a new text send's does, under the record's own id. A writer with no
     terminal that doesn't come back (comesBack) takes nothing, and the text
     stays kept. Unlike a new text send's box, the box holds no copy of the words,
     so a record the write or the typing closed gives its words back to
     their box: one whose agent ended (`no_agent`), and one whose typing
     stopped after Cowork's first key (`not_delivered`), which answers
     `not_open` since the record left the retry states. */
  /* The record's words for a Retry: the copy kept since `written`, or
     after a restart of Cowork the words the sidecar still holds. */
  async function wordsFor(recordId: string, sessionId: string): Promise<TextRecord | 'unavailable' | null> {
    const record = kept.get(recordId);
    if (record) return record.scope === deps.scope() ? record : null;
    const answered = await deps.sidecar.recordWords(sessionId, recordId);
    if (answered.kind === 'unavailable') return 'unavailable';
    if (answered.kind !== 'answered' || answered.value === null) return null;
    const read: TextRecord = { id: recordId, sessionId, ...answered.value, scope: deps.scope() };
    kept.set(recordId, read);
    return read;
  }

  async function retryRecord(recordId: string, sessionId: string): Promise<SendQueueActionOutcome> {
    const record = await wordsFor(recordId, sessionId);
    if (record === 'unavailable') return ACT_UNAVAILABLE;
    if (!record) return NOT_OPEN;
    const queued = find(recordId);
    if (queued) return stillQueued(queued);
    if (!deps.terminal(record.sessionId) && !deps.comesBack(record.sessionId)) return { kind: 'refused', refusal: 'no_agent' };
    /* A fixed line offers no Retry (recordWritten keeps none). */
    const { box } = record;
    if (isOneOf(FIXED_LINE_BOXES, box)) return NOT_OPEN;
    const request: SendTypeRequest = { box, sessionId: record.sessionId, text: record.text };
    const since = fence();
    let closed = false;
    const outcome = await exclusive(record.sessionId, () => typeNew(request, recordId, since, () => { closed = true; }));
    /* The record is outside the retry states. The text stays kept while
       the record may still come to one, as from `read`. */
    if (closed) return NOT_OPEN;
    switch (outcome.kind) {
      case 'typed':
        return { kind: 'typed', state: outcome.state };
      case 'queued':
        return outcome.screen ? { kind: 'queued', reason: outcome.reason, screen: outcome.screen } : { kind: 'queued', reason: outcome.reason };
      case 'refused':
        if (outcome.refusal === 'no_agent') {
          kept.delete(recordId);
          giveBack(record, 'agent_ended');
        }
        return { kind: 'refused', refusal: outcome.refusal };
      case 'failed':
        if (outcome.failure !== 'not_delivered') return { kind: 'failed', failure: outcome.failure };
        kept.delete(recordId);
        giveBack(record, 'not_delivered');
        return NOT_OPEN;
    }
  }

  /* The user's Resolve of a record. The sidecar refuses a record outside
     its retry states with send_record_not_open, which keeps the text while
     the record may still come to one, and a record it doesn't know with
     not_found, which drops it. */
  async function resolveRecord(recordId: string): Promise<SendQueueActionOutcome> {
    const answered = await deps.sidecar.resolveRecord(recordId);
    if (answered.kind === 'unavailable') return ACT_UNAVAILABLE;
    if (answered.kind === 'refused') {
      if (answered.status === 404 && answered.refusal === 'not_found') {
        kept.delete(recordId);
        return NOT_OPEN;
      }
      return answered.status === 409 && answered.refusal === 'send_record_not_open' ? NOT_OPEN : ACT_UNAVAILABLE;
    }
    dropText(recordId, answered.value);
    return RESOLVED;
  }

  /* Drops a record's kept text once the record left SEND_RECORD_TEXT_STATES. */
  function dropText(recordId: string, state: SendRecordState): void {
    if (!(SEND_RECORD_TEXT_STATES as readonly SendRecordState[]).includes(state)) kept.delete(recordId);
  }

  /* Drains a session's queue: types nothing more, and settles each item
     (settleDrained). An item a release types now is the release's to
     settle, by its outcome. */
  async function drain(sessionId: string, cause: DrainCause): Promise<void> {
    const entries = queues.get(sessionId) ?? [];
    if (entries.length === 0) return;
    queues.delete(sessionId);
    changed();
    const typing = typingNow.get(sessionId);
    await Promise.allSettled(entries.map((entry) => {
      if (typing?.entry !== entry) return settleDrained(entry, cause);
      typing.cancelled = true;
      typing.drained = cause;
      return Promise.resolve();
    }));
  }

  return {
    async type(request) {
      if (stopped) return TYPE_UNAVAILABLE;
      /* The sidecar builds and bounds these boxes' lines, so the request
         carries no text to refuse. */
      const refusal = isOneOf(SIDECAR_LINE_BOXES, request.box) ? null : textRefusal(request.text);
      if (refusal) return { kind: 'refused', refusal };
      /* A tab whose agent comes back takes the text into its queue. */
      if (!deps.terminal(request.sessionId) && !deps.comesBack(request.sessionId)) return NO_AGENT;
      const since = fence();
      const id = deps.newRecordId();
      ownRecords.add(id);
      return exclusive(request.sessionId, () => typeNew(request, id, since));
    },

    async act(action) {
      /* The box took the words, from the snapshot or from Remove's answer,
         so this answers `taken` whether the list still holds them or not,
         after a quit too. */
      if (action.action === 'take_returned') {
        const scope = deps.scope();
        const index = returned.findIndex((entry) => entry.text.id === action.id && entry.scope === scope);
        if (index >= 0) {
          const [taken] = returned.splice(index, 1);
          changed();
          takeRecord(taken.text.id, taken.scope);
        }
        return TAKEN;
      }
      if (stopped) return ACT_UNAVAILABLE;
      if (action.action === 'retry_record') return retryRecord(action.id, action.sessionId);
      if (action.action === 'resolve_record') return resolveRecord(action.id);
      const entry = find(action.id);
      if (!entry) return action.action === 'remove' && !SEND_RECORD_ID_PATTERN.test(action.id) ? removeUnheld(action.id, action.sessionId) : NOT_QUEUED;
      if (action.action === 'remove' && action.sessionId && entry.sessionId !== action.sessionId) return NOT_QUEUED;
      if (action.action === 'edit_begin' || action.action === 'edit_end') {
        return entry.kind === 'text' && isOneOf(FIXED_LINE_BOXES, entry.box) ? NOT_QUEUED : editHold(entry, action.action === 'edit_begin');
      }
      const outcome = await exclusive(entry.sessionId, () => actOn(entry, action));
      /* A release check at once, as after each action. */
      if (queues.has(entry.sessionId) && !stopped) checkHead(entry.sessionId);
      return outcome;
    },

    snapshot,

    /* A plan's line that waits for the writer's turn to end holds a tray
       send behind it as a writer that takes no text yet. */
    waiting(sessionId) {
      const head = queues.get(sessionId)?.[0];
      if (!head) return null;
      return {
        reason: head.reason === 'writer_working' ? 'no_input_state' : head.reason, ...(head.screen !== null && { screen: head.screen }),
        ...(head.cause !== null && { cause: head.cause }), ...(head.sendNowOff !== null && { sendNowOff: head.sendNowOff }),
      };
    },

    fence,

    join(send, since) {
      if (stopped) return;
      const known = find(send.sendId);
      if (known) {
        update(known, send.reason, send.screen ?? null, send.cause ?? null, send.sendNowOff ?? null);
        return;
      }
      const entry: TrayEntry = {
        kind: 'tray', id: send.sendId, sessionId: send.sessionId, agentName: send.agentName, pageId: send.pageId,
        noteCount: send.noteCount, reason: send.reason, screen: send.screen ?? null, cause: send.cause ?? null,
        sendNowOff: send.sendNowOff ?? null, queuedAt: deps.clock.wall().toISOString(), scope: since.scope, editUntil: null, unreadLogged: new Set(), causesLogged: new Set(),
        heldInput: null, attemptId: null, typing: false,
      };
      /* The store moved or the writer ended while the send was on its way:
         it never joins, and the sidecar returns it. */
      const fenced = broken(since, send.sessionId);
      if (fenced) {
        void reportTray(entry, fenced === 'switched' ? removedFor('switched_accounts') : TAB_GONE);
        return;
      }
      if (waitsToComeBack(send.sessionId)) update(entry, 'stopped', null, null, null);
      add(entry);
    },

    agentEnded(sessionId, comesBack) {
      if (stopped) return Promise.resolve();
      if (!comesBack) {
        lastMailDelivery.delete(sessionId);
        ends += 1;
        endedAt.set(sessionId, ends);
        /* A typing in flight presses no Enter into the ending agent. */
        const typing = typingNow.get(sessionId);
        if (typing) typing.cancelled = true;
      }
      /* In the session's turn, so a send in flight joins first and drains
         with the rest. */
      return exclusive(sessionId, async () => {
        if (!comesBack) return drain(sessionId, 'agent_ended');
        for (const entry of queues.get(sessionId) ?? []) update(entry, 'stopped', null, null, null);
      });
    },

    /* Drains at once, without waiting for a check that still types, so a
       sign-out never waits on an Enter a pending tool holds. */
    async drainForSwitch() {
      if (stopped) return;
      lastMailDelivery.clear();
      switches += 1;
      for (const typing of typingNow.values()) typing.cancelled = true;
      await Promise.allSettled([...queues.keys()].map((sessionId) => drain(sessionId, 'switched_accounts')));
    },

    async startRead() {
      /* A typing a switch drain took settles its item first, so its record
         is closed and left to its store's start read, as this one. */
      await Promise.allSettled([...typingNow].filter(([, typing]) => typing.drained !== null).map(([sessionId]) => locks.get(sessionId)));
      const scope = deps.scope();
      if (stopped || scope === null || readScopes.has(scope)) return;
      const answered = await deps.sidecar.queuedSends();
      /* No answer, or the store moved meanwhile: the store's next sidecar
         ready reads again. */
      if (answered.kind !== 'answered' || stopped || deps.scope() !== scope || readScopes.has(scope)) return;
      readScopes.add(scope);
      const { traySends, records, returned: back } = answered.value;
      /* An item this run queues, a record it made and words it already
         gives back are this run's own, not what a quit, a crash or a switch
         left. */
      const left = (recordId: string) => !find(recordId) && !ownRecords.has(recordId) && !returned.some((entry) => entry.text.id === recordId);
      const textOf = (record: QueuedRecord): TextRecord => ({
        id: record.recordId, sessionId: record.sessionId, agentName: record.agentName, box: record.box, text: record.text, scope,
      });
      for (const record of back) if (left(record.recordId)) giveBack(textOf(record), record.cause);
      await Promise.allSettled([
        ...traySends.filter((send) => !find(send.id)).map((send) => reportTray({ ...send, scope }, removedFor('restarted'))),
        /* The words come back once the record is closed, which keeps them
           until their box takes them. */
        ...records.filter((record) => left(record.recordId)).map((record) => {
          const entry = textOf(record);
          return closeRecord(entry, 'removed', 'restarted', () => { giveBack(entry, 'restarted'); });
        }),
      ]);
    },

    recordChanged(recordId, state) {
      dropText(recordId, state);
    },

    stop() {
      stopped = true;
      kept.clear();
      cancelTimer?.();
      cancelTimer = null;
      for (const cancel of retries) cancel();
      retries.clear();
    },
  };
}
