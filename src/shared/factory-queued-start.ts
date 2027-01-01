/*
 * A queued Start: the user's Start of a next agent whose folder another agent
 * still works in. The sidecar keeps the click on the open next-agent ask, and
 * desktop main starts the agent once the folder is free
 * (src/main/factory/queued-start.ts). The go is recorded only then, by the
 * stored click sent back with its `queued_at`, so a Cancel before it starts
 * nothing. Mirrors cowork-server's cowork/factory/queued_starts.py.
 */
import { isOneOf, type FactoryStartPick, type FlowAgent, type WorkKind } from './factory-contract';
import type { CodexCheckout, LaunchAnswer, LaunchRefusal } from './factory-launch';
import type { LaunchCheck, LaunchCheckContext } from './factory-launch-checks';

/* The Factory API marker of a sidecar that keeps a queued Start. Without it, a
   busy folder keeps a card's Start off. */
export const QUEUED_START_MARKER = 'queued-start';

export const QUEUED_START_PATH = '/api/v1/factory/asks/{ask_id}/queued-start';
export const QUEUED_START_HOLD_PATH = QUEUED_START_PATH + '/hold';
export const QUEUED_STARTS_PATH = '/api/v1/factory/queued-starts';

/* What a queued Start waits on, read from the folder's live holder:
   - `turn`: the holder runs a turn or is about to, waits for the user, or is
     at a usage limit.
   - `ready`: the folder is free, and desktop main starts the agent.
   - `background`: the holder's turn ended, and a task or cron of its own
     still runs.
   - `cut`: the holder was paused, stopped, failed or cut partway.
   - `end_agent`: the holder is a Codex tab whose turns Cowork can't see, so
     only its End agent frees the folder (HOLDER_REASONS).
   - `other_agent`: another agent than the one at the click holds the folder. */
export const QUEUED_START_WAITS = ['turn', 'ready', 'background', 'cut', 'end_agent', 'other_agent'] as const;
export type QueuedStartWait = (typeof QUEUED_START_WAITS)[number];

/* Why desktop main started no agent for a queued Start, from before its go:
   the launcher's own refusal, with the checks of a `checks` refusal. */
export interface QueuedStartHold {
  readonly code: LaunchRefusal['code'];
  readonly go: string | null;
  readonly reason: string | null;
  readonly checks: readonly LaunchCheck[];
}

/* What the queued click chose, which the ask's card shows, after a reload of
   the window too, and a Start from the queue's row sends again. */
export interface QueuedStartClick {
  readonly pick: FactoryStartPick;
  /* The start line the click carried, or null where it took the ask's own. */
  readonly start_line: string | null;
  /* The warnings the user went past at the click. */
  readonly warnings: readonly LaunchCheck[];
}

/* The queue as the open ask's snapshot row carries it. `needs_you` is the one
   rule for the Needs you group, the count, the Dock's dot, a banner, the A key
   and Auto: a queued ask waits on the user only while it is true. */
export interface QueuedStart {
  readonly queued_at: string;
  readonly click: QueuedStartClick;
  readonly waits_on: QueuedStartWait;
  /* The agent that holds the folder now: its flow agent and its name. Null
     when none does. */
  readonly holder: { readonly session_id: string; readonly flow_agent: FlowAgent; readonly name: string } | null;
  /* With `background`: the task's command or its description, when Claude Code
     named one. */
  readonly task: string | null;
  readonly hold: QueuedStartHold | null;
  readonly needs_you: boolean;
}

/* What the click accepted, which the launch carries as LaunchOptions'
   acknowledgedWarnings, skillWarningRevision, codexCheckouts and
   checkContext. */
export interface QueuedStartAccepted {
  readonly acknowledged_warnings: readonly LaunchCheck[];
  readonly skill_warning_revision: string | null;
  readonly codex_checkouts: readonly CodexCheckout[];
  readonly check_context: LaunchCheckContext | null;
}

/* The PUT's body: the click as a Start sends it, never marked by Auto or a
   Send back, and the holder its card showed. A new click replaces a queue that
   waits on the user (`needs_you`), and one that waits by itself refuses it. */
export interface QueueStartRequest {
  readonly answer: LaunchAnswer;
  readonly holder_session_id: string;
  readonly accepted: QueuedStartAccepted;
  /* The branch name the card's branch line held, or null for the proposed
     one. */
  readonly branch_name: string | null;
  readonly ui_locale: string | null;
}

export const QUEUE_START_REFUSALS = [
  'ask_closed', 'ask_reopened', 'go_changed', 'not_open', 'sign_off_required', 'linear_ticket_due', 'code_worktree_unavailable',
  'already_queued', 'not_queueable',
] as const;
export type QueueStartRefusal = (typeof QUEUE_START_REFUSALS)[number];

/* Why the answer route takes no go for a stored click, with its `queued_at`:
   `queue_changed`, the queue was canceled, replaced or held, or its ask moved
   on; `queue_waits`, the queue stands and its folder isn't free, so a later
   pass tries again. The branch route names only the second, and answers the
   first with `ask_changed`. */
export const QUEUED_GO_REFUSALS = ['queue_changed', 'queue_waits'] as const;
export type QueuedGoRefusal = (typeof QUEUED_GO_REFUSALS)[number];

/* A queued Start whose folder is free. `expected_holder` is the idle agent the
   start takes the folder from, read with the list, or null when none holds
   it. */
export interface ReadyQueuedStart {
  readonly ask_id: string;
  readonly queued_at: string;
  readonly project_id: string;
  readonly work_item_id: string;
  readonly work_kind: WorkKind | null;
  readonly flow_agent: FlowAgent;
  readonly part_label: string | null;
  readonly answer: LaunchAnswer;
  readonly accepted: QueuedStartAccepted;
  readonly branch_name: string | null;
  readonly ui_locale: string | null;
  readonly expected_holder: string | null;
}

export interface QueuedStarts {
  readonly ready: readonly ReadyQueuedStart[];
  /* How many queued Starts still wait by themselves. */
  readonly waiting: number;
}

/* Cancel's outcome. `began`: the go is recorded, so the start goes on and the
   agent's own page ends it. `failed`: no answer, so the queue may stand. */
export type CancelQueuedStartResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'began' | 'failed' };

/* A queued start that desktop main began or ended, pushed to the window. */
export interface QueuedStartChange {
  readonly askId: string;
  readonly phase: 'began' | 'ended';
  /* With `ended`, the refusal of a start that recorded its go and then started
     no agent; null for one that started its agent. */
  readonly refusal: LaunchRefusal | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The queue an open ask's row carries, or null when it holds none or one this
 * window can't read, which leaves the ask waiting on the user. */
export function parseQueuedStart(value: unknown): QueuedStart | null {
  if (!isRecord(value) || typeof value.queued_at !== 'string' || !isRecord(value.click) || !isRecord(value.click.pick)
    || !Array.isArray(value.click.warnings) || !isOneOf(QUEUED_START_WAITS, value.waits_on)
    || typeof value.needs_you !== 'boolean') return null;
  return value as unknown as QueuedStart;
}

/** Whether an open ask waits by itself for its folder, so nothing asks the
 * user for it. */
export function waitsInQueue(ask: { readonly queued_start?: QueuedStart | null }): boolean {
  return ask.queued_start != null && !ask.queued_start.needs_you;
}
