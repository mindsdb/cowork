import { randomBytes } from 'node:crypto';
import { diagnostic } from '../../shared/diagnostics';
import {
  FACTORY_QUEUED_SENDS_PATH,
  SEND_BOXES,
  SEND_RECORD_ID_PATTERN,
  SEND_RECORD_REASONS,
  SEND_RECORD_STATES,
  SEND_RECORD_TEXT_MAX_CHARS,
  SESSION_ID_PATTERN,
  TRAY_HOLD_REASONS,
  TRAY_REFUSALS,
  TRAY_SEND_STATES,
  SEND_RECORD_REFUSALS,
  sendRecordPath,
  trayDeliveryPath,
  trayReleasePath,
  traySendNotesPath,
  type SendBox,
  type SendRecordReason,
  type SendRecordState,
  type SendRecordWrite,
  type TrayDelivery,
  type TrayHoldReason,
  type TrayNotesEdit,
  type TrayPart,
  type TrayPrompt,
  type TrayRelease,
  type TrayScreenRead,
  type TraySendAnswer,
  type TraySendState,
} from '../../shared/factory-contract';
import type {
  QueuedItem, ReturnedText, SendHoldReason, SendQueueAction, SendQueueActionOutcome, SendQueueSnapshot, SendRefusal, SendReturnCause,
  SendTypeOutcome, SendTypeRequest,
} from '../../shared/factory-send-queue';
import type { ScreenBlocker } from '../../shared/factory-tray';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { ClaudeAgentRead } from './agent-stop';
import { callSidecar, readJson, type SidecarTarget } from './launch-client';
import type { TypingTerminal } from './launcher';
import { messageRefusal } from './terminal-typing';
import { parseTraySendAnswer, readRecentPrompts, type TabScreen, type TrayTyping } from './tray-send';

/*
 * Desktop main's send queue: one FIFO queue per hosted tab, keyed by the
 * tab's Cowork session id. An item is a tray send (a page's notes, whose id
 * is the sidecar's send_id) or a text send (the user's text from Chat or the
 * coordinator's panel, whose id is a send record id desktop main makes). The
 * sidecar keeps each item's record: a `queued` tray send with its parts, or
 * a `queued` send record with its text. This module imports nothing from
 * Electron; launch-wiring.ts builds it and registers its IPC.
 *
 * How an item joins. A tray send joins when the sidecar answers it `queued`
 * or desktop main's checks hold it before Cowork's first key (tray-send.ts).
 * A text send joins through the window's type IPC (`type`), which refuses a
 * command (text whose first non-blank character is `/` or `!`), an empty
 * text, one over SEND_RECORD_TEXT_MAX_CHARS and a session with no hosted tab
 * up front, then writes the record `queued` and types it at once when the
 * sidecar answers `to_type` and no older item waits. A new item never types
 * ahead of an older one.
 *
 * The release. While a tab's queue holds items, its head item gets a release
 * check every SEND_QUEUE_POLL_MS, one sidecar call per tab, and one at once
 * after each action. A tab whose terminal process is gone gets no check, so
 * the sidecar, which answers a closed hosted tab `tab_gone`, never drops the
 * items a resumable exit kept; the checks go on once Resume runs a terminal
 * for the tab again. A Cowork tab the user closed keeps its process, so its
 * head item still gets its checks and types. A check reads the tab's screen for the writer's turn,
 * then asks the sidecar: the release route for a tray send, a `queued`
 * record write for a text send. The answer keeps the item with its new hold
 * reason (TRAY_HOLD_REASONS), or releases it (`to_type`), and the item types
 * through tray-send.ts's typing, which runs desktop main's own checks: the
 * screen, the agent list and promptInput. An `idle` answer takes a fresh
 * agent-list read before the typing, and a `working` one uses the list's
 * last poll, so the text goes at once. A check the sidecar answers with
 * `not_found`, `send_not_queued` or `send_record_closed` drops the item. A
 * tray send whose terminal is gone comes back `held`, and a text send's
 * record moves to `tab_gone`; either leaves the queue, and a text send's
 * words go back to their box (the returned list). A typing that stops after
 * Cowork's first key reached the terminal never queues the item again: a
 * tray send returns, and a text send's record becomes `removed` with
 * `not_delivered` and its words go back to their box with that cause, since
 * some of them may sit in the agent's input. The type IPC's own typing
 * closes the record the same way and answers `failed` with `not_delivered`,
 * and the box keeps the text.
 *
 * The actions, one at a time per tab with the release checks (section 1.2 of
 * the build spec):
 * - Send now types a `no_input_state` item at once, whatever the writer's
 *   state. It answers `dialog_open` when the agent list's last poll shows
 *   the writer waiting on the user, the screen shows a dialog, or the
 *   sidecar answers `needs_you`, and leaves the item as it is for every other
 *   reason, which keeps Send now off. Desktop main's own checks still run, so
 *   a draft or a menu holds the item. Its `written` report carries
 *   `send_now`.
 * - Send anyway types an `unsent_text` item after the user's draft.
 * - Edit changes a text send's text, or a tray send's notes, before they go.
 * - Remove takes the item out: a tray send goes back to the tray with
 *   `removed_by_user`, and a text send's words go back to their box, both in
 *   the answer and in the returned list, so a document that reloads before
 *   the answer still gets them.
 * - take_returned clears returned words once their box took them, and
 *   answers `taken` for words the list no longer holds.
 *
 * The drains. End agent and an exit that can't resume drain the tab's queue:
 * a tray send reports `tab_gone`, and a text send's record becomes
 * `tab_gone` with its words back in their box. A resumable exit keeps the
 * queue, each item held as `stopped`, with no release check until Resume.
 * Sign-out and an account switch drain
 * every queue with `switched_accounts`. Quit (stop) ends the release checks
 * and reports nothing. At the first sidecar ready of an app run (startRead),
 * desktop main reads the queued sends a quit or a crash left: each tray send
 * reports `removed` with `restarted`, and each text send's record becomes
 * `removed` with `restarted`, its words back in their box. Nothing types on
 * its own then.
 *
 * Returned words belong to the store whose sidecar returned them, so the
 * snapshot shows only the current store's. Each change to a queue, or to
 * the returned list, pushes the whole snapshot.
 */

/* How often a tab's head item gets a release check while its queue holds
   items. */
export const SEND_QUEUE_POLL_MS = 1_000;
const LOGGER = 'main.factory.send-queue';
const CALL_TIMEOUT_MS = 10_000;
/* A written record's posts in all, and the wait between two: the record
   must not stay `queued`, or the next app run's start read would give the
   typed words back. */
const WRITTEN_ATTEMPTS = 3;
const WRITTEN_RETRY_MS = 1_000;

/* A tray send as it joins its writer's queue (tray-send.ts). */
export interface TrayJoin {
  readonly sendId: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly pageId: string;
  readonly noteCount: number;
  /* The message the sidecar keeps for the send. */
  readonly parts: readonly TrayPart[];
  readonly reason: SendHoldReason;
  readonly screen?: ScreenBlocker;
}

/* A sidecar call's answer: the body read into its model, with the sidecar
   that answered; a refusal, with its status and its `detail` code when it
   names one; or no answer, no sidecar this app proved, a 5xx or a body that
   doesn't read. */
export type SidecarAnswer<T> =
  | { readonly kind: 'answered'; readonly value: T; readonly target: SidecarTarget }
  | { readonly kind: 'refused'; readonly status: number; readonly refusal: string | null }
  | { readonly kind: 'unavailable' };

/* A send record write's answer (SendRecordAnswer), as desktop main reads it. */
export interface RecordAnswer {
  readonly state: SendRecordState;
  readonly reason: SendRecordReason | null;
  readonly agentName: string;
  readonly delivered: 'to_type' | 'queued' | null;
  readonly harness: 'claude_code' | 'codex_tab';
  readonly writerState: 'idle' | 'working' | null;
  readonly askedSincePrompt: boolean;
  readonly recentPrompts: readonly TrayPrompt[];
}

/* A queued send record the start read lists. */
export interface QueuedRecord {
  readonly recordId: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly box: SendBox;
  readonly text: string;
}

/* The start read's answer (QueuedSends), as desktop main reads it: the
   queued tray sends' ids and the queued send records. */
export interface QueuedAtStart {
  readonly traySendIds: readonly string[];
  readonly records: readonly QueuedRecord[];
}

/* The sidecar routes the queue calls, each through the sidecar this app
   spawned and proved, with the window's proof and the launch's app secret,
   as the tray sender's calls go (launch-client.ts's callSidecar). */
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
  /* FACTORY_QUEUED_SENDS_PATH: the start read. */
  queuedSends(): Promise<SidecarAnswer<QueuedAtStart>>;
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
  readonly sidecar: SendQueueSidecar;
  /* The typing tray-send.ts runs: the tab's screen for a release check, and
     a released item's typing. */
  readonly typing: Pick<TrayTyping, 'screen' | 'typeTray' | 'typeText'>;
  /* The session's terminal, or null when none runs (launcher.typingTerminal). */
  readonly terminal: (sessionId: string) => TypingTerminal | null;
  /* The agent list's last poll of the session (agent-list.ts), for Send
     now's dialog check. The typing takes its own fresh read. */
  readonly agentLastPoll: (sessionId: string) => Promise<ClaudeAgentRead | null>;
  readonly clock: SendQueueClock;
  /* The Factory store the app serves now, or null when none is signed in
     (launch-wiring.ts's factoryScopeKey). */
  readonly scope: () => string | null;
  /* A new send record id: `rec_` and 32 lowercase hex digits. */
  readonly newRecordId: () => string;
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
  waiting(sessionId: string): SendHoldReason | null;
  join(send: TrayJoin): void;
  /* The launcher's agentEnded: a resumable end keeps the tab's queue as
     `stopped`, any other drains it. */
  agentEnded(sessionId: string, resumable: boolean): Promise<void>;
  /* Sign-out and the account and organization switches: every queue
     drains with `switched_accounts`. */
  drainForSwitch(): Promise<void>;
  /* The restart return, at the first sidecar ready of an app run. */
  startRead(): Promise<void>;
  /* Quit: no more release checks, actions or reports. */
  stop(): void;
}

/* A new send record id. */
export function newSendRecordId(): string {
  return `rec_${randomBytes(16).toString('hex')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function holdReasonOf(reason: unknown): TrayHoldReason | null {
  return oneOf(TRAY_HOLD_REASONS, reason) ? reason : null;
}

/* The refusal code under FastAPI's `detail`, or null. */
function detailOf(body: unknown): string | null {
  const detail = isRecord(body) ? body.detail : undefined;
  return typeof detail === 'string' ? detail : null;
}

/* A send record write's answer, only when every field desktop main reads
   has the contract's type. */
export function parseRecordAnswer(body: unknown): RecordAnswer | null {
  const record = isRecord(body) ? body.record : null;
  const recentPrompts = isRecord(body) ? readRecentPrompts(body.recent_prompts) : null;
  if (!isRecord(body) || !isRecord(record) || !oneOf(SEND_RECORD_STATES, record.state)
    || !(record.reason === null || oneOf(SEND_RECORD_REASONS, record.reason)) || typeof record.agent_name !== 'string'
    || !(body.delivered === null || body.delivered === 'to_type' || body.delivered === 'queued')
    || (body.harness !== 'claude_code' && body.harness !== 'codex_tab')
    || !(body.writer_state === null || body.writer_state === 'idle' || body.writer_state === 'working')
    || typeof body.asked_since_prompt !== 'boolean' || !recentPrompts) return null;
  return {
    state: record.state, reason: record.reason, agentName: record.agent_name, delivered: body.delivered, harness: body.harness,
    writerState: body.writer_state, askedSincePrompt: body.asked_since_prompt, recentPrompts,
  };
}

/* The start read's answer, only when every send id and record has its
   type. A record's text must be there, since it is queued. */
export function parseQueuedSends(body: unknown): QueuedAtStart | null {
  if (!isRecord(body) || !Array.isArray(body.tray) || !Array.isArray(body.records)) return null;
  const traySendIds: string[] = [];
  for (const send of body.tray) {
    if (!isRecord(send) || typeof send.send_id !== 'string' || send.send_id === '') return null;
    traySendIds.push(send.send_id);
  }
  const records: QueuedRecord[] = [];
  for (const row of body.records) {
    if (!isRecord(row) || typeof row.record_id !== 'string' || !SEND_RECORD_ID_PATTERN.test(row.record_id)
      || typeof row.session_id !== 'string' || !SESSION_ID_PATTERN.test(row.session_id) || typeof row.agent_name !== 'string'
      || !oneOf(SEND_BOXES, row.box) || typeof row.text !== 'string' || row.text === '') return null;
    records.push({ recordId: row.record_id, sessionId: row.session_id, agentName: row.agent_name, box: row.box, text: row.text });
  }
  return { traySendIds, records };
}

/* A tray route's answer that carries a TraySendRow: the send's state. */
function parseRowState(body: unknown): TraySendState | null {
  return isRecord(body) && oneOf(TRAY_SEND_STATES, body.state) ? body.state : null;
}

/* The queue's sidecar calls through the sidecar this app spawned and
   proved. A 4xx answers `refused` with its code when the tray's or the send
   records' refusals name it. */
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
    const detail = detailOf(json);
    const known = oneOf(TRAY_REFUSALS, detail) || oneOf(SEND_RECORD_REFUSALS, detail);
    return { kind: 'refused', status: sent.response.status, refusal: known ? detail : null };
  }
  return {
    release: (sendId, body) => call('POST', trayReleasePath(sendId), body, parseTraySendAnswer),
    deliver: (sendId, delivery) => call('POST', trayDeliveryPath(sendId), delivery, parseRowState),
    editNotes: (sendId, body) => call('POST', traySendNotesPath(sendId), body, parseRowState),
    writeRecord: (recordId, body) => call('PUT', sendRecordPath(recordId), body, parseRecordAnswer),
    queuedSends: () => call('GET', FACTORY_QUEUED_SENDS_PATH, undefined, parseQueuedSends),
  };
}

/* One queued item as desktop main keeps it. `reason`, `screen` and the
   words change as release checks and edits answer. */
interface TrayEntry {
  readonly kind: 'tray';
  readonly id: string;
  readonly sessionId: string;
  agentName: string;
  readonly pageId: string;
  readonly noteCount: number;
  parts: readonly TrayPart[];
  reason: SendHoldReason;
  screen: ScreenBlocker | null;
  readonly queuedAt: string;
}
interface TextEntry {
  readonly kind: 'text';
  readonly id: string;
  readonly sessionId: string;
  agentName: string;
  readonly box: SendBox;
  text: string;
  reason: SendHoldReason;
  screen: ScreenBlocker | null;
  readonly queuedAt: string;
}
type Entry = TrayEntry | TextEntry;
/* What a text send's record write and its returned words need. */
type TextRecord = Pick<TextEntry, 'id' | 'sessionId' | 'agentName' | 'box' | 'text'>;

/* Returned words, with the store whose sidecar returned them. */
interface Returned {
  readonly scope: string | null;
  readonly text: ReturnedText;
}

/* How a release check came out:
   - `typed`: Enter went in, and the item left the queue.
   - `held`: the item waits, with its reason and blocker.
   - `left`: the item left the queue unsent (its terminal is gone, the
     typing stopped after Cowork's first key, or the sidecar no longer holds
     it queued).
   - `dialog`: Send now typed nothing while a dialog shows.
   - `unavailable`: no sidecar answered, and the item waits as it was. */
type Released =
  | { readonly kind: 'typed'; readonly state: 'typed' | 'next_step' }
  | { readonly kind: 'held'; readonly reason: SendHoldReason; readonly screen: ScreenBlocker | null }
  | { readonly kind: 'left' }
  | { readonly kind: 'dialog' }
  | { readonly kind: 'unavailable' };

/* Which action released the item: the head's release check, or the user's
   Send now or Send anyway on the item it names. */
type ReleaseMode = 'check' | 'send_now' | 'send_anyway';

const LEFT: Released = { kind: 'left' };
const DIALOG: Released = { kind: 'dialog' };
const UNAVAILABLE: Released = { kind: 'unavailable' };
const TYPE_UNAVAILABLE: SendTypeOutcome = { kind: 'failed', failure: 'unavailable' };
const ACT_UNAVAILABLE: SendQueueActionOutcome = { kind: 'failed', failure: 'unavailable' };
const NOT_QUEUED: SendQueueActionOutcome = { kind: 'refused', refusal: 'not_queued' };

/* Whether a release check's refusal says the sidecar no longer holds the
   item queued, which drops it: the send or record is unknown, a tray send
   is no longer `queued`, or a record is closed. */
function dropsItem(answer: Extract<SidecarAnswer<unknown>, { kind: 'refused' }>): boolean {
  return (answer.status === 404 && answer.refusal === 'not_found')
    || (answer.status === 409 && (answer.refusal === 'send_not_queued' || answer.refusal === 'send_record_closed'));
}

/* A text send's refusal before anything is recorded, or null. */
function textRefusal(text: string): Extract<SendRefusal, 'command' | 'empty' | 'too_long'> | null {
  const refused = messageRefusal(text);
  if (refused) return refused;
  return Array.from(text).length > SEND_RECORD_TEXT_MAX_CHARS ? 'too_long' : null;
}

/* The first line of a message's first typed part. */
function summaryOf(parts: readonly TrayPart[]): string {
  return parts.find((part) => part.kind === 'typed')?.text.split('\n')[0] ?? '';
}

/* Send now's dialog: the sidecar's `needs_you`, or the screen check's
   `dialog` blocker. */
function showsDialog(reason: SendHoldReason, screen: ScreenBlocker | null): boolean {
  return reason === 'needs_you' || screen === 'dialog';
}

export function createSendQueue(deps: SendQueueDeps): SendQueue {
  /* Each session's items, oldest first. A session with none has no key. */
  const queues = new Map<string, Entry[]>();
  const returned: Returned[] = [];
  /* The action or release check each session runs now, and those waiting
     behind it. */
  const locks = new Map<string, Promise<void>>();
  let cancelTimer: (() => void) | null = null;
  let stopped = false;
  let startReadDone = false;

  function snapshot(): SendQueueSnapshot {
    const scope = deps.scope();
    return {
      queues: [...queues].map(([sessionId, entries]) => ({
        sessionId, agentName: entries[entries.length - 1].agentName, items: entries.map(viewOf),
      })),
      returned: returned.filter((entry) => entry.scope === scope).map((entry) => entry.text),
    };
  }

  function viewOf(entry: Entry): QueuedItem {
    const screen = entry.screen === null ? {} : { screen: entry.screen };
    return entry.kind === 'tray'
      ? {
        kind: 'tray', id: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, pageId: entry.pageId,
        noteCount: entry.noteCount, summary: summaryOf(entry.parts), reason: entry.reason, queuedAt: entry.queuedAt, ...screen,
      }
      : {
        kind: 'text', id: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, box: entry.box, text: entry.text,
        reason: entry.reason, queuedAt: entry.queuedAt, ...screen,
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

  /* Gives the entry its newest hold reason, blocker and words, and pushes
     only a change. */
  function update(entry: Entry, reason: SendHoldReason, screen: ScreenBlocker | null, parts?: readonly TrayPart[]): void {
    const newParts = entry.kind === 'tray' && parts !== undefined && summaryOf(parts) !== summaryOf(entry.parts);
    if (entry.reason === reason && entry.screen === screen && !newParts) return;
    entry.reason = reason;
    entry.screen = screen;
    if (entry.kind === 'tray' && parts !== undefined) entry.parts = parts;
    if (holds(entry)) changed();
  }

  /* Puts a text send's words back on their way to their box. */
  function giveBack(entry: TextRecord, cause: SendReturnCause): void {
    returned.push({
      scope: deps.scope(),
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

  /* The head item's release check, in the session's turn. A tab whose
     process is gone gets none (module header). */
  function checkHead(sessionId: string): void {
    void exclusive(sessionId, async () => {
      const head = queues.get(sessionId)?.[0];
      if (head && !stopped && deps.terminal(sessionId)) await release(head, 'check');
    }).catch(() => diagnostic(LOGGER, 'WARNING', 'factory_send_queue_check_failed'));
  }

  /* The body of a `queued` record write: the first write, a release check
     or an Edit. */
  function queuedWrite(entry: TextRecord, screen: TrayScreenRead | null, sendNow: boolean): SendRecordWrite {
    return {
      state: 'queued', session_id: entry.sessionId, box: entry.box, text: entry.text, reason: null, screen, send_now: sendNow, entered_at: null,
    };
  }

  /* A record write that closes the record, or marks it written. */
  function closingWrite(
    entry: TextRecord, state: 'written' | 'tab_gone' | 'removed', reason: SendRecordReason | null, enteredAt: string | null, sendNow: boolean,
  ): SendRecordWrite {
    return { state, session_id: entry.sessionId, box: entry.box, text: null, reason, screen: null, send_now: sendNow, entered_at: enteredAt };
  }

  /* Writes the record `written`, again while no answer comes. */
  async function recordWritten(entry: TextEntry, enteredAt: string, sendNow: boolean): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const answer = await deps.sidecar.writeRecord(entry.id, closingWrite(entry, 'written', null, enteredAt, sendNow));
      if (answer.kind !== 'unavailable') {
        if (answer.kind === 'refused') diagnostic(LOGGER, 'WARNING', 'factory_send_record_written_refused', { status: answer.status });
        return;
      }
      if (attempt >= WRITTEN_ATTEMPTS) {
        diagnostic(LOGGER, 'WARNING', 'factory_send_record_written_not_recorded');
        return;
      }
      await new Promise<void>((resolve) => { deps.clock.after(WRITTEN_RETRY_MS, resolve); });
    }
  }

  /* Closes a record that left the queue unsent, and logs a write no
     sidecar recorded. */
  async function closeRecord(entry: TextRecord, state: 'tab_gone' | 'removed', reason: SendRecordReason | null): Promise<boolean> {
    const answer = await deps.sidecar.writeRecord(entry.id, closingWrite(entry, state, reason, null, false));
    if (answer.kind !== 'answered') diagnostic(LOGGER, 'WARNING', `factory_send_record_${state}_not_recorded`);
    return answer.kind === 'answered';
  }

  /* Reports a tray send that left the queue unsent, and logs a report no
     sidecar recorded. */
  async function reportTray(entry: TrayEntry, delivery: TrayDelivery): Promise<boolean> {
    const answer = await deps.sidecar.deliver(entry.id, delivery);
    if (answer.kind !== 'answered') diagnostic(LOGGER, 'WARNING', `factory_send_queue_${delivery.result}_not_recorded`);
    return answer.kind === 'answered';
  }

  /* Whether the agent list's last poll shows the writer waiting on the
     user. */
  async function waitsOnUser(sessionId: string): Promise<boolean> {
    const read = await deps.agentLastPoll(sessionId);
    return read !== null && read.waitingFor !== null;
  }

  /* An item's release check under the module header's rules. */
  async function release(entry: Entry, mode: ReleaseMode): Promise<Released> {
    if (!holds(entry)) return LEFT;
    const sendNow = mode === 'send_now';
    const screen: TabScreen = await deps.typing.screen(entry.sessionId);
    /* Send now never types while a dialog shows. */
    if (sendNow && (screen.dialog || await waitsOnUser(entry.sessionId))) return DIALOG;
    if (!holds(entry)) return LEFT;
    return entry.kind === 'tray' ? releaseTray(entry, mode, screen.turn) : releaseText(entry, mode, screen.turn);
  }

  async function releaseTray(entry: TrayEntry, mode: ReleaseMode, turn: TrayScreenRead | null): Promise<Released> {
    const sendNow = mode === 'send_now';
    const postedAt = deps.clock.now();
    const answered = await deps.sidecar.release(entry.id, { screen: turn, send_now: sendNow });
    if (answered.kind === 'unavailable') return UNAVAILABLE;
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
      if (answer.delivered === 'to_type') {
        await reportTray(entry, { result: 'queued', reason: 'not_delivered', at: null, entered_at: null, evidence: null });
      }
      return LEFT;
    }
    /* The release computes the send's own session's writer, so an answer
       for another tab types nothing. */
    if (answer.session_id !== entry.sessionId || answer.send_id !== entry.id) {
      diagnostic(LOGGER, 'WARNING', 'factory_send_queue_release_names_another_send');
      return UNAVAILABLE;
    }
    entry.agentName = answer.agent_name;
    /* The terminal is gone: the sidecar returned the notes. */
    if (answer.delivered === 'held') {
      leave(entry);
      return LEFT;
    }
    if (answer.delivered === 'queued') {
      const reason = holdReasonOf(answer.reason) ?? entry.reason;
      update(entry, reason, null, answer.parts);
      return sendNow && reason === 'needs_you' ? DIALOG : { kind: 'held', reason, screen: null };
    }
    const outcome = await deps.typing.typeTray({
      answer, target: answered.target, pageId: entry.pageId, sendAnyway: mode === 'send_anyway', sendNow, postedAt,
    });
    switch (outcome.kind) {
      case 'typed':
        leave(entry);
        return { kind: 'typed', state: outcome.state };
      case 'queued': {
        const screen = outcome.screen ?? null;
        update(entry, outcome.reason, screen, answer.parts);
        return sendNow && showsDialog(outcome.reason, screen) ? DIALOG : { kind: 'held', reason: outcome.reason, screen };
      }
      case 'returned':
        leave(entry);
        return LEFT;
      case 'failed':
        return UNAVAILABLE;
    }
  }

  async function releaseText(entry: TextEntry, mode: ReleaseMode, turn: TrayScreenRead | null): Promise<Released> {
    const sendNow = mode === 'send_now';
    const postedAt = deps.clock.now();
    const answered = await deps.sidecar.writeRecord(entry.id, queuedWrite(entry, turn, sendNow));
    if (answered.kind === 'unavailable') return UNAVAILABLE;
    if (answered.kind === 'refused') {
      if (!dropsItem(answered)) return UNAVAILABLE;
      leave(entry);
      return LEFT;
    }
    const answer = answered.value;
    /* A quit or a drain came while the sidecar answered: type nothing. The
       drain closes the record. */
    if (stopped) return UNAVAILABLE;
    if (!holds(entry)) return LEFT;
    entry.agentName = answer.agentName;
    if (answer.delivered === null) {
      /* The writer's terminal is gone, or the record closed elsewhere. */
      leave(entry);
      if (answer.state === 'tab_gone') giveBack(entry, 'agent_ended');
      return LEFT;
    }
    if (answer.delivered === 'queued') {
      const reason = holdReasonOf(answer.reason) ?? entry.reason;
      update(entry, reason, null);
      return sendNow && reason === 'needs_you' ? DIALOG : { kind: 'held', reason, screen: null };
    }
    const result = await typeText(entry, answer, answered.target, mode === 'send_anyway', postedAt);
    switch (result.kind) {
      case 'typed':
        leave(entry);
        await recordWritten(entry, result.enteredAt, sendNow);
        return { kind: 'typed', state: result.state };
      case 'held': {
        const screen = result.screen ?? null;
        update(entry, result.reason, screen);
        return sendNow && showsDialog(result.reason, screen) ? DIALOG : { kind: 'held', reason: result.reason, screen };
      }
      case 'not_typed':
        return { kind: 'held', reason: entry.reason, screen: entry.screen };
      case 'tab_gone':
        leave(entry);
        giveBack(entry, 'agent_ended');
        await closeRecord(entry, 'tab_gone', null);
        return LEFT;
      case 'stopped':
        leave(entry);
        diagnostic(LOGGER, 'INFO', 'factory_send_queue_text_stopped_after_keys', { leftover: result.leftover });
        giveBack(entry, 'not_delivered');
        await closeRecord(entry, 'removed', 'not_delivered');
        return LEFT;
    }
  }

  function typeText(entry: TextEntry, answer: RecordAnswer, target: SidecarTarget, sendAnyway: boolean, postedAt: number) {
    return deps.typing.typeText({
      recordId: entry.id, sessionId: entry.sessionId, agentName: entry.agentName, text: entry.text, harness: answer.harness,
      writerState: answer.writerState, askedSincePrompt: answer.askedSincePrompt, recentPrompts: answer.recentPrompts,
      sendAnyway, target, postedAt,
    });
  }

  function actionOutcome(released: Released): SendQueueActionOutcome {
    switch (released.kind) {
      case 'typed': return { kind: 'typed', state: released.state };
      case 'held': return released.screen === null ? { kind: 'queued', reason: released.reason } : { kind: 'queued', reason: released.reason, screen: released.screen };
      case 'left': return NOT_QUEUED;
      case 'dialog': return { kind: 'refused', refusal: 'dialog_open' };
      case 'unavailable': return ACT_UNAVAILABLE;
    }
  }

  /* The item as it waits, for an action that types nothing. */
  function stillQueued(entry: Entry): SendQueueActionOutcome {
    return actionOutcome({ kind: 'held', reason: entry.reason, screen: entry.screen });
  }

  /* The window's text send, in the session's turn. */
  async function typeNew(request: SendTypeRequest, id: string): Promise<SendTypeOutcome> {
    const { turn } = await deps.typing.screen(request.sessionId);
    const entry: TextEntry = {
      kind: 'text', id, sessionId: request.sessionId, agentName: '', box: request.box, text: request.text,
      reason: 'no_input_state', screen: null, queuedAt: deps.clock.wall().toISOString(),
    };
    const postedAt = deps.clock.now();
    const answered = await deps.sidecar.writeRecord(id, queuedWrite(entry, turn, false));
    if (answered.kind === 'unavailable') return TYPE_UNAVAILABLE;
    if (answered.kind === 'refused') {
      const gone = (answered.status === 404 && answered.refusal === 'not_found') || answered.refusal === 'harness_not_supported';
      return gone ? { kind: 'refused', refusal: 'no_agent' } : TYPE_UNAVAILABLE;
    }
    const answer = answered.value;
    entry.agentName = answer.agentName;
    const named = { id, agentName: answer.agentName };
    /* The writer's terminal is gone, so the box keeps the text. */
    if (answer.delivered === null) return { kind: 'refused', refusal: 'no_agent' };
    /* A new item never types ahead of an older one: it waits for what the
       head waits for. */
    const ahead = queues.get(request.sessionId)?.[0];
    if (answer.delivered === 'queued' || ahead) {
      entry.reason = answer.delivered === 'queued' ? holdReasonOf(answer.reason) ?? entry.reason : ahead?.reason ?? entry.reason;
      add(entry);
      return { kind: 'queued', ...named, reason: entry.reason };
    }
    const result = await typeText(entry, answer, answered.target, false, postedAt);
    switch (result.kind) {
      case 'typed':
        await recordWritten(entry, result.enteredAt, false);
        return { kind: 'typed', ...named, state: result.state };
      case 'held':
      case 'not_typed':
        if (result.kind === 'held') {
          entry.reason = result.reason;
          entry.screen = result.screen ?? null;
        }
        add(entry);
        return entry.screen === null ? { kind: 'queued', ...named, reason: entry.reason } : { kind: 'queued', ...named, reason: entry.reason, screen: entry.screen };
      case 'tab_gone':
        await closeRecord(entry, 'tab_gone', null);
        return { kind: 'refused', refusal: 'no_agent' };
      case 'stopped':
        /* The box still holds the text, since this answer neither typed nor
           queued it, so the returned list doesn't. */
        diagnostic(LOGGER, 'INFO', 'factory_send_queue_text_stopped_after_keys', { leftover: result.leftover });
        await closeRecord(entry, 'removed', 'not_delivered');
        return { kind: 'failed', failure: 'not_delivered' };
    }
  }

  /* One action on a queued item, in its session's turn. */
  async function actOn(entry: Entry, action: Exclude<SendQueueAction, { action: 'take_returned' }>): Promise<SendQueueActionOutcome> {
    if (!holds(entry)) return NOT_QUEUED;
    switch (action.action) {
      case 'send_now':
        if (entry.reason === 'needs_you') return { kind: 'refused', refusal: 'dialog_open' };
        /* Send now is off for every other reason but `no_input_state`, and
           types nothing into a tab whose terminal is gone. */
        if (entry.reason !== 'no_input_state' || !deps.terminal(entry.sessionId)) return stillQueued(entry);
        return actionOutcome(await release(entry, 'send_now'));
      case 'send_anyway':
        if (entry.reason !== 'unsent_text') return stillQueued(entry);
        return actionOutcome(await release(entry, 'send_anyway'));
      case 'edit_text':
        return entry.kind === 'text' ? editText(entry, action.text) : NOT_QUEUED;
      case 'edit_notes':
        return entry.kind === 'tray' ? editNotes(entry, action.notes) : NOT_QUEUED;
      case 'remove':
        return remove(entry);
    }
  }

  async function editText(entry: TextEntry, text: string): Promise<SendQueueActionOutcome> {
    const refusal = textRefusal(text);
    if (refusal) return { kind: 'refused', refusal };
    const answered = await deps.sidecar.writeRecord(entry.id, queuedWrite({ ...entry, text }, null, false));
    if (answered.kind === 'unavailable') return ACT_UNAVAILABLE;
    if (answered.kind === 'refused') {
      if (!dropsItem(answered)) return ACT_UNAVAILABLE;
      leave(entry);
      return NOT_QUEUED;
    }
    entry.text = text;
    const answer = answered.value;
    if (answer.delivered === null) {
      leave(entry);
      if (answer.state === 'tab_gone') giveBack(entry, 'agent_ended');
      return NOT_QUEUED;
    }
    const reason = answer.delivered === 'queued' ? holdReasonOf(answer.reason) ?? entry.reason : entry.reason;
    entry.reason = reason;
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
      const answered = await deps.sidecar.deliver(entry.id, {
        result: 'removed', reason: 'removed_by_user', at: null, entered_at: null, evidence: null,
      });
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
    return { kind: 'removed', text: entry.text };
  }

  /* Drains a session's queue: types nothing more, reports each tray send
     and closes each record, and gives each text send's words back. */
  async function drain(sessionId: string, cause: 'agent_ended' | 'switched_accounts'): Promise<void> {
    const entries = queues.get(sessionId) ?? [];
    if (entries.length === 0) return;
    queues.delete(sessionId);
    changed();
    const switched = cause === 'switched_accounts';
    await Promise.allSettled(entries.map((entry) => {
      if (entry.kind === 'tray') {
        return reportTray(entry, switched
          ? { result: 'removed', reason: 'switched_accounts', at: null, entered_at: null, evidence: null }
          : { result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null });
      }
      giveBack(entry, cause);
      return switched ? closeRecord(entry, 'removed', 'switched_accounts') : closeRecord(entry, 'tab_gone', null);
    }));
  }

  return {
    async type(request) {
      if (stopped) return TYPE_UNAVAILABLE;
      const refusal = textRefusal(request.text);
      if (refusal) return { kind: 'refused', refusal };
      if (!deps.terminal(request.sessionId)) return { kind: 'refused', refusal: 'no_agent' };
      const id = deps.newRecordId();
      return exclusive(request.sessionId, () => typeNew(request, id));
    },

    async act(action) {
      /* The box took the words, from the snapshot or from Remove's answer,
         so this answers `taken` whether the list still holds them or not,
         after a quit too. */
      if (action.action === 'take_returned') {
        const scope = deps.scope();
        const index = returned.findIndex((entry) => entry.text.id === action.id && entry.scope === scope);
        if (index >= 0) {
          returned.splice(index, 1);
          changed();
        }
        return { kind: 'taken' };
      }
      if (stopped) return ACT_UNAVAILABLE;
      const entry = find(action.id);
      if (!entry) return NOT_QUEUED;
      const outcome = await exclusive(entry.sessionId, () => actOn(entry, action));
      /* A release check at once, as after each action. */
      if (queues.has(entry.sessionId) && !stopped) checkHead(entry.sessionId);
      return outcome;
    },

    snapshot,

    waiting(sessionId) {
      return queues.get(sessionId)?.[0]?.reason ?? null;
    },

    join(send) {
      if (stopped) return;
      const known = find(send.sendId);
      if (known) {
        update(known, send.reason, send.screen ?? null, send.parts);
        return;
      }
      add({
        kind: 'tray', id: send.sendId, sessionId: send.sessionId, agentName: send.agentName, pageId: send.pageId,
        noteCount: send.noteCount, parts: send.parts, reason: send.reason, screen: send.screen ?? null,
        queuedAt: deps.clock.wall().toISOString(),
      });
    },

    agentEnded(sessionId, resumable) {
      if (stopped || !queues.has(sessionId)) return Promise.resolve();
      return exclusive(sessionId, async () => {
        if (!resumable) return drain(sessionId, 'agent_ended');
        for (const entry of queues.get(sessionId) ?? []) update(entry, 'stopped', null);
      });
    },

    /* Drains at once, without waiting for a check that still types, so a
       sign-out never waits on an Enter a pending tool holds. */
    async drainForSwitch() {
      if (stopped) return;
      await Promise.allSettled([...queues.keys()].map((sessionId) => drain(sessionId, 'switched_accounts')));
    },

    async startRead() {
      if (startReadDone || stopped) return;
      const answered = await deps.sidecar.queuedSends();
      /* No answer: the next sidecar ready of this run reads again. */
      if (answered.kind !== 'answered' || startReadDone) return;
      startReadDone = true;
      /* An item this run already queues is its own, not one a quit left. */
      const { traySendIds, records } = answered.value;
      await Promise.allSettled([
        ...traySendIds.filter((sendId) => !find(sendId)).map(async (sendId) => {
          const reported = await deps.sidecar.deliver(sendId, {
            result: 'removed', reason: 'restarted', at: null, entered_at: null, evidence: null,
          });
          if (reported.kind !== 'answered') diagnostic(LOGGER, 'WARNING', 'factory_send_queue_restart_return_not_recorded');
        }),
        ...records.filter((record) => !find(record.recordId)).map(async (record) => {
          const entry: TextRecord = {
            id: record.recordId, sessionId: record.sessionId, agentName: record.agentName, box: record.box, text: record.text,
          };
          /* A record the sidecar didn't close comes back at the next run's
             start read, so its words return only once. */
          if (await closeRecord(entry, 'removed', 'restarted')) giveBack(entry, 'restarted');
        }),
      ]);
    },

    stop() {
      stopped = true;
      cancelTimer?.();
      cancelTimer = null;
    },
  };
}
