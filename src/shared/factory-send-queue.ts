/*
 * What the window and desktop main share about the send queue. Desktop main
 * keeps one queue per hosted tab, keyed by the tab's Cowork session id. An
 * item waits there, oldest first, until the tab can take input, and is
 * either a tray send (a page's notes from the Library tray) or a text send
 * (the user's text from Chat or the coordinator's panel). The window types
 * text and acts on queued items only through the preload's `factorySendQueue`
 * member, which src/renderer/platform/host.ts exposes, and desktop main
 * pushes the whole snapshot at each change.
 */

import {
  ASK_ID_MAX_CHARS,
  isOneOf,
  SEND_BOXES,
  SEND_RECORD_ID_PATTERN,
  SESSION_ID_PATTERN,
  TRAY_NOTE_MAX_CHARS,
  TRAY_SEND_MAX_NOTES,
  TRAY_HOLD_REASONS,
  type KeptAnswerItem,
  type KeptLine,
  type SendBox,
} from './factory-contract';
import type { InputHoldCause, ScreenBlocker, SendNowOff } from './factory-tray';
import { shortWorkItemId } from './factory-worktree';

/* Why a queued item waits, as the sidecar or desktop main's own checks
   answered at its latest release check: a tray send's hold
   (TRAY_HOLD_REASONS), or `writer_working`, a plan's line that waits for the
   writer's turn to end, since it never joins a running turn. */
export const SEND_HOLD_REASONS = [...TRAY_HOLD_REASONS, 'writer_working'] as const;
export type SendHoldReason = (typeof SEND_HOLD_REASONS)[number];

/* The causes of an input_not_clear hold that the user's Send now never
   types over: a paste that hasn't ended, a dialog the writer's hooks
   opened, a `/` or `!` line, vim mode's keys, and an input log that dropped
   its oldest events. Such a cause names the hold wherever it came since the
   last clean point (redirects.ts's promptInput). */
export const SEND_NOW_HELD_CAUSES = ['paste_open', 'dialog', 'command', 'vim_keys', 'overflow'] as const satisfies readonly InputHoldCause[];

/* How long before a send's input mark a recalled key (a Down, as CSI or
   SS3, a Ctrl+N or a Ctrl+_) must come for the send's screen read, which
   follows the mark, to show what it recalled (redirects.ts). Send now's
   screen answer (redirects.ts's SendContext.screenOverKeys) waits as long
   after anything in the tab, and the window's line for a recent key names
   it in seconds. Claude Code 2.1.337 drew the prompt Up recalled from
   history 1.2 to 1.7 s after the key in five of the six such recordings in
   claude-screens.json's take_back_keys (`uphistory`), and not within the
   2 s recorded in the sixth. */
export const KEY_ECHO_MS = 5_000;

/* Whether the tab's screen may answer for an input_not_clear item at the
   user's Send now: the key counter held it in a Claude Code tab for a cause
   outside SEND_NOW_HELD_CAUSES, and the item's latest check saw no screen
   blocker. The window's line then names Send now, whatever keeps Send now
   off (SendNowOff). */
export function screenMayAnswer(reason: SendHoldReason | null, screen: ScreenBlocker | null, cause: InputHoldCause | null): boolean {
  return reason === 'input_not_clear' && screen === null && cause !== null && !isOneOf(SEND_NOW_HELD_CAUSES, cause);
}

/* Whether the user's Send now may type an input_not_clear item: the screen
   may answer for its hold (screenMayAnswer), and the item's latest check
   read nothing that keeps Send now off (`off`). Desktop main types it once
   a fresh read of the tab's screen shows the box clear while the agent
   list's fresh read and the screen read the writer idle, and nothing came in
   the tab for KEY_ECHO_MS before the send's input mark (redirects.ts's
   SendContext.screenOverKeys). The window offers Send now on the same
   terms, so it shows only where a click can type. */
export function sendNowOverKeys(
  reason: SendHoldReason | null, screen: ScreenBlocker | null, cause: InputHoldCause | null, off: SendNowOff | null,
): boolean {
  return screenMayAnswer(reason, screen, cause) && off === null;
}

/* Why a text send's words went back to their box unsent: the user's Remove,
   a quit or restart of Cowork, a sign-out or account switch, the agent
   ended before the text typed, or the typing stopped after Cowork's first
   key reached the terminal, so some of the words may sit in the agent's
   input (`not_delivered`). */
export type SendReturnCause = 'removed_by_user' | 'restarted' | 'switched_accounts' | 'agent_ended' | 'not_delivered';

/* A queued tray send: a page's notes waiting for the page's writer. */
export interface QueuedTraySend {
  readonly kind: 'tray';
  /* The sidecar's send_id. */
  readonly id: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly pageId: string;
  /* How many notes the send carries. The sidecar's sends list holds the
     notes themselves while the send is queued (TraySendRow's `notes`), and
     each view of the queue reads the user's words there. */
  readonly noteCount: number;
  readonly reason: SendHoldReason;
  /* When the item joined the queue, an ISO time. */
  readonly queuedAt: string;
  /* What blocked it, when desktop main's screen check held it, or what the
     tab showed over its box as a `needs_you` or `no_input_state` hold was
     read (tray-send.ts's heldOnScreen). */
  readonly screen?: ScreenBlocker;
  /* Why the key counter held it, for an input_not_clear hold the counter
     gave in a Claude Code tab. With no screen blocker and no `sendNowOff`, a
     cause outside SEND_NOW_HELD_CAUSES lets Send now type it
     (sendNowOverKeys). */
  readonly cause?: InputHoldCause;
  /* What the item's latest check read that keeps Send now off on such a
     hold: text in the box, a writer not known to be idle, or something in
     the tab less than KEY_ECHO_MS ago. */
  readonly sendNowOff?: SendNowOff;
  /* True while a release types the item, until the typing's outcome
     settles it; absent otherwise. The window offers no action on it then. */
  readonly typing?: boolean;
}
/* A queued text send: the user's text waiting for a hosted tab. */
export interface QueuedText {
  readonly kind: 'text';
  /* The send record id, matching SEND_RECORD_ID_PATTERN. */
  readonly id: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly box: SendBox;
  readonly text: string;
  readonly reason: SendHoldReason;
  readonly queuedAt: string;
  readonly screen?: ScreenBlocker;
  readonly cause?: InputHoldCause;
  readonly sendNowOff?: SendNowOff;
  readonly typing?: boolean;
}
export type QueuedItem = QueuedTraySend | QueuedText;

/* One hosted tab's queue, oldest item first. */
export interface SendQueueView {
  readonly sessionId: string;
  readonly agentName: string;
  readonly items: readonly QueuedItem[];
}
/* A text send's words back on their way to their box, which desktop main
   keeps until the box takes them (`take_returned`). */
export interface ReturnedText {
  /* The send record id. */
  readonly id: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly box: SendBox;
  readonly text: string;
  readonly cause: SendReturnCause;
  readonly returnedAt: string;
  /* The Factory store whose queue the words left, as desktop main keys its
     stores. Absent or null when desktop main doesn't say. */
  readonly scope?: string | null;
}
/* Every hosted tab's queue and every text not yet back in its box. */
export interface SendQueueSnapshot {
  readonly queues: readonly SendQueueView[];
  readonly returned: readonly ReturnedText[];
  /* The Factory store the window shows, whose returned texts the snapshot
     lists, keyed as ReturnedText's `scope`. Absent or null when desktop
     main doesn't say. */
  readonly scope?: string | null;
}

/* The boxes whose text is a fixed line desktop main supplies, as
   cowork-server's `_FIXED_LINE_BOXES` (cowork/factory/send_records.py)
   lists them: the window can't edit the line, and no box takes it back once
   it leaves the queue unsent. */
export const FIXED_LINE_BOXES = [
  'mail_delivery', 'sign_off_delivery', 'plan_delivery', 'coordinator_prepare', 'coordinator_suggest', 'kept_ask',
  'sub_session_report',
] as const satisfies readonly SendBox[];
export type FixedLineBox = (typeof FIXED_LINE_BOXES)[number];
/* The fixed lines that ask the project's coordinator about new work, each
   naming a work item or a to-do by its id. */
export const COORDINATOR_LINE_BOXES = ['coordinator_prepare', 'coordinator_suggest'] as const satisfies readonly FixedLineBox[];
export type CoordinatorLineBox = (typeof COORDINATOR_LINE_BOXES)[number];
/* The answers to a Codex tab writer's plan that type a line: Approve build
   plan and Keep planning. */
export const PLAN_LINE_KINDS = ['plan_approved', 'keep_planning'] as const;
export type PlanLineKind = (typeof PLAN_LINE_KINDS)[number];
/* A text send's box, with what a fixed line carries: held mail's batch for
   `mail_delivery`, the answered sign-off whose line it types for
   `sign_off_delivery`, the answered plan and which of its lines for
   `plan_delivery`, the work item or to-do whose line it types for the
   coordinator's boxes, and the kept card and its Ask again or Answer for
   `kept_ask`. The sidecar builds the lines of SIDECAR_LINE_BOXES, and
   `sub_session_report` names nothing more: it is the session's own. */
export type SendBoxFields =
  | { readonly box: Exclude<SendBox, FixedLineBox> }
  | { readonly box: 'mail_delivery'; readonly mailBatchId: string }
  | { readonly box: 'sign_off_delivery'; readonly askId: string }
  | { readonly box: 'plan_delivery'; readonly askId: string; readonly line: PlanLineKind }
  | { readonly box: CoordinatorLineBox; readonly workItemId: string }
  | { readonly box: 'kept_ask'; readonly askId: string; readonly kept: KeptLine }
  | { readonly box: 'sub_session_report' };
/* The window's text send to the hosted tab of `sessionId`. */
export type SendTypeRequest = SendBoxFields & {
  readonly sessionId: string;
  readonly text: string;
};
/* Desktop main supplies these words for the user's Deliver now or Continue click. */
export const FACTORY_MAIL_DELIVERY_TEXT = 'Read your new messages with mail_read.';
/* Desktop main supplies these words for a Sign off whose agent's own work
   goes on after it. Mirrored as SIGN_OFF_LINE in cowork-server's
   cowork/factory/send_record_contracts.py. */
export const SIGN_OFF_LINE = 'Sign off is recorded. Read sign_off with work_item_get and go on.';
export const SKILL_STEP_LINE = 'The person approved this skill step. Read skill_stop with work_item_get and continue the same stage.';
/* Desktop main supplies these words for the answer to a Codex tab writer's
   plan, which the tab never shows: its approval, and Keep planning, whose
   note the agent reads in plan_review, so no word the user typed is ever
   typed as a command. Mirrored as PLAN_APPROVED_LINE, KEEP_PLANNING_LINE and
   PLAN_LINES in cowork-server's cowork/factory/send_record_contracts.py. */
export const PLAN_APPROVED_LINE = 'Your plan is approved. Read plan_review with work_item_get and go on.';
export const KEEP_PLANNING_LINE = 'Keep planning. Read the note in plan_review with work_item_get, then report your revised plan.';
export const PLAN_LINES: Readonly<Record<PlanLineKind, string>> = {
  plan_approved: PLAN_APPROVED_LINE,
  keep_planning: KEEP_PLANNING_LINE,
};
/* The lines desktop main types into the project's coordinator: the Start
   box's Create on a new work item, and Capture's Add or Add and open on a new
   to-do. `{short_id}` stands for the id's first eight characters. Mirrored
   as COORDINATOR_PREPARE_LINE and COORDINATOR_SUGGEST_LINE in
   cowork-server's cowork/factory/send_record_contracts.py. */
export const COORDINATOR_PREPARE_LINE = 'Prepare work item {short_id} for Plan';
export const COORDINATOR_SUGGEST_LINE = 'Suggest a kind of work, a model and a depth for to-do {short_id}';
const COORDINATOR_LINES: Readonly<Record<CoordinatorLineBox, string>> = {
  coordinator_prepare: COORDINATOR_PREPARE_LINE,
  coordinator_suggest: COORDINATOR_SUGGEST_LINE,
};
/* A work item's or a to-do's id, a lowercase UUID, as the sidecar makes it. */
const WORK_ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/* The line a coordinator box types for the work item or to-do `workItemId`:
   its template with the id's short form, and never the item's title or note. */
export function coordinatorLine(box: CoordinatorLineBox, workItemId: string): string {
  return COORDINATOR_LINES[box].replace('{short_id}', () => shortWorkItemId(workItemId));
}
/* Why desktop main typed nothing and queued nothing. The box keeps the text. */
export type SendRefusal =
  /* The text starts with `/` or `!`, which Cowork never types. */
  | 'command'
  | 'empty'
  /* Over SEND_RECORD_TEXT_MAX_CHARS. */
  | 'too_long'
  /* No hosted tab runs for the session. */
  | 'no_agent'
  /* Send now while a dialog shows in the tab. */
  | 'dialog_open'
  /* An action on an item that has left the queue. */
  | 'not_queued'
  /* The sidecar refused the Sign off line's claim: another send already
     claimed that Sign off, or the ask isn't the agent's answered sign-off
     whose work goes on (`claim_typed_line` in cowork-server's
     cowork/factory/sign_off_line.py). Or it refused a kept card's claim:
     the card is no longer open, a send already claimed it, it is another
     account's or another agent's, or it doesn't offer the line's decision
     (`claim_kept_line` in cowork/factory/kept_asks.py). */
  | 'not_due';
/* What a text send came to. `typed` with `next_step` means the writer was
   working, so it reads the text at its next step. `queued` means the text
   waits in the tab's queue. `failed` with `not_main_frame` means the call
   came from a subframe or another window, with `unavailable` that no
   sidecar this app started answered, and with `not_delivered` that the
   typing stopped after Cowork's first key reached the terminal: the box
   keeps the text, and some of it may sit in the agent's input. */
export type SendTypeOutcome =
  | { readonly kind: 'typed'; readonly id: string; readonly agentName: string; readonly state: 'typed' | 'next_step' }
  | { readonly kind: 'queued'; readonly id: string; readonly agentName: string; readonly reason: SendHoldReason; readonly screen?: ScreenBlocker }
  | { readonly kind: 'refused'; readonly refusal: SendRefusal }
  | { readonly kind: 'failed'; readonly failure: 'not_main_frame' | 'unavailable' | 'not_delivered' };

/* The user's action on a queued item, or the box taking returned text.
   `send_anyway` is offered only for `unsent_text`, `edit_text` only for a
   text send, and `edit_notes` only for a tray send, where each note's words
   change and its quote stays. `edit_begin` says an Edit box opened on the
   item, and `edit_end` that it saved, cancelled or closed: while any item of
   a tab's queue is held for editing, desktop main runs no release check for
   the tab, so the original words never type under an open editor. A hold
   lapses SEND_QUEUE_EDIT_HOLD_MS after its `edit_begin`. The window sends a
   save's `edit_text` or `edit_notes` before its `edit_end`.

   `retry_record` and `resolve_record` act on a text send after its typing,
   by its send record id: the user's Retry on a `needs_attention` record or
   Ask again on a `finished_unanswered` one types the same text again under
   the same record id, from the copy desktop main keeps after `written` or,
   after a restart of Cowork, from the record the sidecar still holds for
   the session it names, and Resolve closes the record. Chat and the coordinator's panel offer them. */
export type SendQueueAction =
  | { readonly action: 'send_now'; readonly id: string }
  | { readonly action: 'send_anyway'; readonly id: string }
  | { readonly action: 'edit_text'; readonly id: string; readonly text: string }
  | { readonly action: 'edit_notes'; readonly id: string; readonly notes: readonly { readonly noteId: string; readonly note: string | null }[] }
  | { readonly action: 'edit_begin'; readonly id: string }
  | { readonly action: 'edit_end'; readonly id: string }
  | { readonly action: 'remove'; readonly id: string; readonly sessionId?: string }
  | { readonly action: 'take_returned'; readonly id: string }
  | { readonly action: 'retry_record'; readonly id: string; readonly sessionId: string }
  | { readonly action: 'resolve_record'; readonly id: string };
/* How long an Edit box's hold on its tab's release checks lasts at most. */
export const SEND_QUEUE_EDIT_HOLD_MS = 10 * 60_000;
/* What an action came to. `removed` carries the text for a text send, which
   goes back to its box, and null for a tray send, whose notes go back to the
   tray. `edit_held` answers `edit_begin` and `edit_end` on a queued item.
   `retry_record` answers as a text send does, `typed` or `queued`, and
   `resolve_record` answers `resolved`. `not_open` answers either for a
   record outside `needs_attention` and `finished_unanswered`, or a Retry
   whose text neither desktop main nor the sidecar holds: a later try gets
   the same answer, so the box offers no Retry after it. */
export type SendQueueActionOutcome =
  | { readonly kind: 'typed'; readonly state: 'typed' | 'next_step' }
  | { readonly kind: 'queued'; readonly reason: SendHoldReason; readonly screen?: ScreenBlocker }
  | { readonly kind: 'edited' }
  | { readonly kind: 'edit_held' }
  | { readonly kind: 'removed'; readonly text: string | null }
  | { readonly kind: 'taken' }
  | { readonly kind: 'resolved' }
  | { readonly kind: 'not_open' }
  | { readonly kind: 'refused'; readonly refusal: SendRefusal }
  | { readonly kind: 'failed'; readonly failure: 'not_main_frame' | 'unavailable' };

/* The preload's `factorySendQueue` member. `onChanged` hands each snapshot
   desktop main pushes to the listener, and returns its unsubscribe. */
export interface FactorySendQueueBridge {
  deliverMail?(sessionId: string, mailBatchId: string): Promise<SendTypeOutcome>;
  deliverSignOff?(sessionId: string, askId: string, line?: 'skill_stop'): Promise<SendTypeOutcome>;
  /* Types the line of the answer `line` to the Codex tab writer's plan
     `askId` into its hosted tab of `sessionId`. */
  deliverPlanLine?(sessionId: string, askId: string, line: PlanLineKind): Promise<SendTypeOutcome>;
  /* Types the coordinator line of `box` for the work item or to-do
     `workItemId` into the coordinator's hosted tab of `sessionId`. The window
     names the box and the id, and desktop main builds the line. */
  askCoordinator?(sessionId: string, box: CoordinatorLineBox, workItemId: string): Promise<SendTypeOutcome>;
  /* Types a kept card's Ask again or Answer into the hosted tab of
     `sessionId`. The window names the card and the line's decision, and the
     sidecar builds the line when desktop main writes the send record. */
  answerKept?(sessionId: string, askId: string, kept: KeptLine): Promise<SendTypeOutcome>;
  /* Types the line that asks the sub-session of `sessionId` for its report
     into its hosted tab. The sidecar builds the line, as a kept card's. */
  askForReport?(sessionId: string): Promise<SendTypeOutcome>;
  type(request: SendTypeRequest): Promise<SendTypeOutcome>;
  act(action: SendQueueAction): Promise<SendQueueActionOutcome>;
  snapshot(): Promise<SendQueueSnapshot>;
  onChanged(listener: (snapshot: SendQueueSnapshot) => void): () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function sendRecordId(value: unknown): value is string {
  return typeof value === 'string' && SEND_RECORD_ID_PATTERN.test(value);
}

/* A lone surrogate, which a paste or a cut can leave in a string. JSON
   carries it as an escape the sidecar's reader refuses, and it can't be
   typed as UTF-8. In `u` mode a paired surrogate is one code point, so only
   a lone one matches. */
const LONE_SURROGATE = /\p{Cs}/u;

export function wellFormedText(value: unknown): value is string {
  return typeof value === 'string' && !LONE_SURROGATE.test(value);
}

/* An ask id a fixed line names: non-empty, at most ASK_ID_MAX_CHARS, and
   well formed. */
function askId(value: unknown): value is string {
  return nonEmptyString(value) && value.length <= ASK_ID_MAX_CHARS && wellFormedText(value);
}

/* A kept card's line as the window sends it (KeptLine), with only its known
   fields, or null for any other shape. Desktop main checks only the shape:
   the sidecar checks the answers against the card. */
export function readKeptLine(value: unknown): KeptLine | null {
  if (!isRecord(value)) return null;
  if (value.decision === 'ask_again') return { decision: 'ask_again' };
  if (value.decision !== 'answer' || !Array.isArray(value.answers) || !value.answers.length) return null;
  const answers: KeptAnswerItem[] = [];
  for (const item of value.answers) {
    if (!isRecord(item) || typeof item.index !== 'number' || !Number.isSafeInteger(item.index) || item.index < 0
      || !Array.isArray(item.values) || !item.values.every(wellFormedText)
      || (item.text !== undefined && !wellFormedText(item.text))) return null;
    answers.push({ index: item.index, values: [...item.values], ...(item.text !== undefined && { text: item.text }) });
  }
  return { decision: 'answer', answers };
}

/* The window's text send, only when every field has its type: a Cowork
   session id, a known box and well-formed text. A fixed line's box carries
   no text: its line comes from what the box names, held mail's batch, an
   answered sign-off, an answered plan and its line, or a work item's id.
   Unknown fields are dropped.
   An empty, overlong or command text still reads, so desktop main can answer
   its own refusal for it. */
export function readSendTypeRequest(value: unknown): SendTypeRequest | null {
  if (!isRecord(value) || typeof value.sessionId !== 'string' || !SESSION_ID_PATTERN.test(value.sessionId)
    || !isOneOf(SEND_BOXES, value.box)) return null;
  if (value.box === 'mail_delivery') {
    if (value.text !== undefined || typeof value.mailBatchId !== 'string' || !/^[0-9a-f]{64}$/.test(value.mailBatchId)) return null;
    return { sessionId: value.sessionId, box: value.box, text: FACTORY_MAIL_DELIVERY_TEXT, mailBatchId: value.mailBatchId };
  }
  if (value.box === 'sign_off_delivery') {
    if (value.text !== undefined || !askId(value.askId)) return null;
    if (value.line !== undefined && value.line !== 'skill_stop') return null;
    const text = value.line === 'skill_stop' ? SKILL_STEP_LINE : SIGN_OFF_LINE;
    return { sessionId: value.sessionId, box: value.box, text, askId: value.askId };
  }
  if (value.box === 'plan_delivery') {
    if (value.text !== undefined || !askId(value.askId) || !isOneOf(PLAN_LINE_KINDS, value.line)) return null;
    return { sessionId: value.sessionId, box: value.box, text: PLAN_LINES[value.line], askId: value.askId, line: value.line };
  }
  /* The sidecar builds a kept card's line, so the request carries none,
     and its text stays empty until the record's answer fills it. */
  if (value.box === 'kept_ask') {
    const kept = readKeptLine(value.kept);
    if (value.text !== undefined || !askId(value.askId) || !kept) return null;
    return { sessionId: value.sessionId, box: value.box, text: '', askId: value.askId, kept };
  }
  /* As a kept card's: the record's answer fills the text. */
  if (value.box === 'sub_session_report') {
    return value.text === undefined ? { sessionId: value.sessionId, box: value.box, text: '' } : null;
  }
  if (isOneOf(COORDINATOR_LINE_BOXES, value.box)) {
    if (value.text !== undefined || typeof value.workItemId !== 'string' || !WORK_ITEM_ID.test(value.workItemId)) return null;
    return { sessionId: value.sessionId, box: value.box, text: coordinatorLine(value.box, value.workItemId), workItemId: value.workItemId };
  }
  if (!wellFormedText(value.text)) return null;
  return { sessionId: value.sessionId, box: value.box, text: value.text };
}

/* One note of an `edit_notes` action: a note id and its new words, at most
   TRAY_NOTE_MAX_CHARS code points, or null for a highlight. */
type NoteEdit = Extract<SendQueueAction, { readonly action: 'edit_notes' }>['notes'][number];

/* An `edit_notes` action's notes: one to TRAY_SEND_MAX_NOTES of them, since
   a send carries no more. */
function readNoteEdits(value: unknown): NoteEdit[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > TRAY_SEND_MAX_NOTES) return null;
  const notes: NoteEdit[] = [];
  for (const edit of value) {
    if (!isRecord(edit) || !nonEmptyString(edit.noteId)) return null;
    const { note } = edit;
    if (note !== null && !(wellFormedText(note) && Array.from(note).length <= TRAY_NOTE_MAX_CHARS)) return null;
    notes.push({ noteId: edit.noteId, note });
  }
  return notes;
}

/* The window's action on a queued item, only when every field has its type.
   Unknown fields are dropped. An action on a text send (`edit_text`,
   `retry_record`, `resolve_record`) or on returned text (`take_returned`)
   names a send record id; the others name a
   send record id or a tray send id, any non-empty string. An empty or
   overlong `edit_text` still reads, so desktop main can answer its own
   refusal for it. */
export function readSendQueueAction(value: unknown): SendQueueAction | null {
  if (!isRecord(value)) return null;
  const { action, id } = value;
  switch (action) {
    case 'send_now':
    case 'send_anyway':
    case 'edit_begin':
    case 'edit_end':
      return nonEmptyString(id) ? { action, id } : null;
    case 'remove':
      if (!nonEmptyString(id)) return null;
      return value.sessionId === undefined ? { action, id }
        : nonEmptyString(value.sessionId) ? { action, id, sessionId: value.sessionId } : null;
    case 'take_returned':
    case 'resolve_record':
      return sendRecordId(id) ? { action, id } : null;
    case 'retry_record':
      return sendRecordId(id) && nonEmptyString(value.sessionId) ? { action, id, sessionId: value.sessionId } : null;
    case 'edit_text':
      return sendRecordId(id) && wellFormedText(value.text) ? { action, id, text: value.text } : null;
    case 'edit_notes': {
      const notes = readNoteEdits(value.notes);
      return nonEmptyString(id) && notes ? { action, id, notes } : null;
    }
    default:
      return null;
  }
}
