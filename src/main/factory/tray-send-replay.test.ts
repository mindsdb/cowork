import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import {
  fixtureScreen, fixtureScreens, takeBackKeyScreens, type TakeBackKeyName, type TakeBackKeyScreens,
} from '../../../tests/helpers/claudeScreens';
import { codexComposerShowing, codexFixtureScreen, codexPastedText } from '../../../tests/helpers/codexScreens';
import { readCodexTurn } from './codex-screen';
import { promptDigest } from '../../shared/claude-submit-text';
import {
  FACTORY_TRAY_NOTES_PATH,
  FACTORY_TRAY_SEND_PATH,
  TRAY_DRAIN_MARGIN_SECONDS,
  TRAY_HOLD_REASONS,
  TRAY_PART_KINDS,
  TRAY_REASONS,
  TRAY_RECENT_PROMPTS,
  trayDeliveryPath,
  type TrayDelivery,
  type TrayPart,
  type TrayReason,
  type TrayPrompt,
  type TrayScreenTurn,
  type TrayTakeBackEvidence,
  type HostedTraySendAnswer as TraySendAnswer,
  type TraySendRequest,
} from '../../shared/factory-contract';
import type { TraySendOutcome } from '../../shared/factory-tray';
import {
  findInputBox, readInputArea, readScreenTurn, rowText, snapshotBoxFrame, snapshotHistoryKeyRecalls, snapshotHistoryKeyTakesQueued, type ScreenRead, type ScreenRow,
  type ScreenSnapshot,
} from './claude-screen';
import type { ClaudeHookSeen } from './cowork-hook';
import type { InputHold, TypingTerminal } from './launcher';
import { createRestoreWatch, type RestoreArm, type RestoreReportKind } from './restore-watch';
import {
  createRedirectCounter, mayTakeBack, type EditorMode, type PromptInput, type RedirectCounter, type SendContext, type TakeBackKey,
} from './redirects';
import { PASTE_END, PASTE_START, type TerminalWriteReceipt, type TypingClock, type TypingHarness } from './terminal-typing';
import { createTrayTyping, createTypingTurns } from './tray-send';

/*
 * The both-ways replay of a tray send. Each case scripts what the user sent the
 * writer's tab before the send, the hooks the writer's Claude Code ran, the
 * prompts it submitted, what the sidecar answers, and what the user sends
 * while desktop main types. The user's chunks and Cowork's writes go through
 * the real redirect counter, as the launcher hands them over: the user's as
 * the user's own, and each of Cowork's writes, its Enter included, marked as
 * Cowork's when it is written. Hooks reach the counter as the hook relay hands
 * them over. Each chunk and hook comes CHUNK_MS after the one before, and the
 * user clicks Send SEND_AFTER_MS after the last. The send goes through the
 * real tray client and typing module against a fake sidecar.
 *
 * The fake sidecar answers as the merged sidecar can: recent_prompts holds
 * only the prompts a case scripts right after the Enter that submitted them,
 * each reaching the sidecar HOOK_MS after that Enter, or later where the case
 * says, and only those that reached it before the send. Each prompt's place
 * against the turns follows the sidecar's LaunchTurns (tray_turns.py), which
 * FakeTurns ports for the writer's own hooks: a working writer has a turn
 * running from the case's start and each prompt starts one; a prompt that
 * comes while a turn runs, or that carries a prompt_id an earlier prompt or
 * turn end carried, is queued, and one of the latter with no turn running is
 * an orphan. The main agent's PostToolUse or PostToolUseFailure folds the
 * queue into the running turn, since desktop main registers no PostToolBatch
 * hook (session-settings.ts). A Stop, StopFailure or Interrupt of the writer's own
 * ends the running turns and drains what no step folded into the drained
 * turn, which runs until the next such hook; an end with a prompt_id no hook
 * carried while a prompt is queued, as Ctrl+X Ctrl+S makes, or any end but
 * the orphan's own while an orphan waits, ends the drained turn at once. A
 * queued prompt's drained_at is the end that drained it or ended the turn it
 * was folded into, or null. When the send's screen read names the writer's
 * session and reads idle, the send
 * first ends as a phantom a drained turn or orphan that no hook of its own
 * confirmed and that opened more than TRAY_DRAIN_MARGIN_SECONDS before it
 * (tray_phantoms.py), and the writer then reads idle. Most cases name no
 * prompt_id, and an end that names none ends and drains by time alone.
 * asked_since_prompt is true only when a hook opened a dialog after the
 * latest of those prompts and a later hook closed it, as an ask the user
 * answered in the tab. A case may name the launch's permission mode, which
 * the launcher hands the counter with the send's context.
 *
 * Each prompt's UserPromptSubmit reaches the counter's hook tap when it
 * reaches the sidecar. Before the case starts, the tap has seen the writer
 * idle, a Stop, or for a working writer a turn that ran a tool step, its
 * UserPromptSubmit and a PostToolUse, as a writer that wrote the page has. A
 * case at a fresh launch starts with no hook seen.
 *
 * Two tables, each read the same way:
 * - `cases`: the 48 sends, four to a group, six groups that must hold and six
 *   that must stay free.
 * - `prompt_cases`: the prompt states the tray reads beside the user's draft:
 *   open and closed menus, a menu a later prompt closed, two Escs by the time
 *   between them, `/` and `!` drafts, shell mode, recalled and undone lines,
 *   words a stopped send left, vim mode, prompts queued before a menu or still
 *   queued at an Esc, lines Ctrl+S put aside, dialogs the writer's hooks
 *   opened and the hooks that close them, a digit that answered a dialog,
 *   keys typed while a tool the user allowed runs, the transcript view,
 *   Shift+Tab and Ctrl+T, Esc while the writer's turn still runs and after an
 *   Esc stopped it, and a StopFailure, each with cases that must hold and
 *   cases that must stay free.
 *
 * - hold: the notes must come back to the tray with the case's reason. Nothing
 *   is written, except in a case with keys or hooks during the typing, which
 *   stop it before Enter.
 * - free: the send must type and press Enter. A free case that holds is a
 *   false hold, and the test prints the false holds per 100 sends for each
 *   table. The cases stay as the ticket's table has them, so each false hold
 *   the prompt rules cost is named, with why, in the table's rule false holds,
 *   and a hold case whose reason the rules change in its rule hold reasons.
 */

/* Keys by name, with the bytes xterm.js sends for each. Claude Code documents
   each key's use: Enter submits, and answers a dialog's confirm:yes; Esc
   interrupts the writer, answers confirm:no and closes a menu; Esc twice
   clears the draft, or on an empty input opens the rewind list; Ctrl+C clears
   the input or interrupts the writer; Up recalls history, or takes back the
   queued messages; Down moves a dialog's selection (select:next); Ctrl+J adds
   a new line; Ctrl+R searches history, and Esc or Tab keeps its match;
   Backspace deletes a character, Ctrl+W the word before the cursor and Ctrl+U
   back to the line's start; in vim mode Esc leaves insert mode. A dialog's
   digit is typed on its own into the empty input. Claude Code 2.1.337's own
   bindings add: Ctrl+P and Ctrl+N as Up and Down, Ctrl+_ undoes, Ctrl+Y puts
   back what a delete took, Ctrl+L only redraws, Ctrl+S puts a draft aside,
   Home moves to the line's start, and Delete removes the character after the
   cursor; a leading `!` turns on shell mode, which Backspace, Delete, Ctrl+U
   or Esc on the empty input turn off; `?` on the empty input opens the
   shortcuts help; Shift+Tab cycles the permission mode, Ctrl+T shows or hides
   the todo list, and Ctrl+O opens the transcript view. FocusIn, FocusOut,
   ColorReply and CursorReport are the terminal's own reports. */
const KEYS = {
  Enter: '\r',
  Esc: '\x1b',
  Up: '\x1b[A',
  Down: '\x1b[B',
  Left: '\x1b[D',
  Right: '\x1b[C',
  'Ctrl+C': '\x03',
  'Ctrl+J': '\n',
  'Ctrl+L': '\x0c',
  'Ctrl+N': '\x0e',
  'Ctrl+O': '\x0f',
  'Ctrl+P': '\x10',
  'Ctrl+R': '\x12',
  'Ctrl+S': '\x13',
  'Ctrl+T': '\x14',
  'Ctrl+U': '\x15',
  'Ctrl+W': '\x17',
  'Ctrl+Y': '\x19',
  'Ctrl+_': '\x1f',
  Backspace: '\x7f',
  Delete: '\x1b[3~',
  Home: '\x1b[H',
  Tab: '\t',
  'Shift+Tab': '\x1b[Z',
  FocusIn: '\x1b[I',
  FocusOut: '\x1b[O',
  ColorReply: '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\',
  CursorReport: '\x1b[12;40R',
} as const;
type KeyName = keyof typeof KEYS;

/* One piece of a chunk: a named key, literal text, or one bracketed paste. */
type ChunkPiece = { readonly key: KeyName } | { readonly text: string } | { readonly paste: string };
/* What the user sends: a piece as its own chunk, pieces joined into one chunk
   (as the renderer joins keys while a write is in flight), words typed one
   key per chunk, or one key pressed a number of times, a chunk each. `cowork`
   is words or an Enter an earlier tray send wrote, which reach the counter as
   Cowork's, and `refused` is the pty's answer that it never took Cowork's
   latest Enter. `hook` is a hook the writer's Claude Code ran, with a
   Notification's type, an Interrupt's source, reason and via, the tool a
   PermissionRequest asks for, the subagent or teammate whose hook it is, or
   the prompt_id a turn end carried (`id`). `prompt` is the prompt the Enter
   just before submitted, whose hook reaches the sidecar `late_ms` after it
   (HOOK_MS when absent), with the prompt_id it carried when the case names
   one. `wait` lets time pass. `shows` names the recorded screen
   (tests/helpers/claudeScreens.ts) that the launcher reads right before
   each later key of the user's that may take a message back; before any,
   that read gives nothing. */
type ReplayChunk =
  | ChunkPiece
  | { readonly joined: readonly ChunkPiece[] }
  | { readonly keys: string }
  | { readonly press: KeyName; readonly times: number }
  | { readonly cowork: string }
  | { readonly refused: true }
  | {
    readonly hook: string; readonly notification?: string; readonly source?: string; readonly reason?: string;
    readonly via?: string; readonly tool?: string; readonly agent?: string; readonly id?: string;
  }
  | { readonly prompt: string; readonly late_ms?: number; readonly id?: string }
  | { readonly wait: number }
  | { readonly shows: string };

type ReplaySidecar =
  | { readonly answer: 'to_type'; readonly writer_state: 'idle' | 'working' }
  | { readonly answer: 'held'; readonly reason: TrayReason }
  | { readonly answer: 'refused'; readonly reason: 'stale_passage'; readonly stale_notes: readonly string[]; readonly under_detail: boolean };

interface ReplayGroups {
  readonly hold: readonly string[];
  readonly free: readonly string[];
}

const GROUPS: ReplayGroups = {
  hold: ['unsent_text', 'typed_during', 'needs_you', 'stopped', 'stale_passage', 'watch_below_full'],
  free: ['after_submit', 'after_esc_clear', 'after_clear', 'after_digit', 'working', 'page_text'],
};
const PROMPT_GROUPS: ReplayGroups = {
  hold: [
    'menu_open', 'command_draft', 'shell_mode', 'recalled', 'cowork_words', 'vim_keys', 'queued_prompt', 'stash', 'dialog_open',
    'transcript_open', 'turn_running', 'screen_only',
  ],
  free: [
    'free_command', 'menu_closed', 'menu_after_prompt', 'shell_left', 'cowork_cleared', 'vim_clear', 'draft_send_anyway',
    'queue_drained', 'mode_toggle', 'dialog_closed', 'tool_running', 'turn_stopped', 'draft_cleared',
  ],
};

/* A send the prompt rules bring back other than the ticket's table says: the
   reason it comes back with, and why the counter can't tell it apart from a
   send that must hold. */
interface RuleReason {
  readonly reason: TrayReason;
  readonly why: string;
}

/* The 48 sends' false holds. */
const RULE_FALSE_HOLDS: Readonly<Record<string, RuleReason>> = {
  A4: {
    reason: 'input_not_clear',
    why: 'Up recalls a line the counter never saw, so the Enter that sends it has no run to match the writer\'s prompt by',
  },
  E3: {
    reason: 'input_not_clear',
    why: 'Up recalls a line the counter never saw, with its entry\'s mode, which a double Esc may leave on',
  },
  G3: {
    reason: 'input_not_clear',
    why: 'while the hooks say a dialog is open, a key other than a lone digit, Enter or Esc may have reached the input instead, since no hook says when the answer came; Down there moves the dialog\'s selection or steps through history',
  },
};

/* The prompt states' false holds. */
const PROMPT_RULE_FALSE_HOLDS: Readonly<Record<string, RuleReason>> = {
  F3: {
    reason: 'input_not_clear',
    why: 'a / command\'s picker may take Esc as a pick, a step back or a close, which the counter can\'t see, and a command reports no prompt',
  },
  F4: {
    reason: 'input_not_clear',
    why: 'the rewind list Esc Esc opens may put an earlier prompt back in the input, and the counter can\'t see whether the third Esc closed it',
  },
  F5: {
    reason: 'input_not_clear',
    why: 'history search shows a match the counter never saw, and Ctrl+C may keep it or the line before the search',
  },
  F14: {
    reason: 'input_not_clear',
    why: 'the counter doesn\'t follow shell mode, which a leading ! turns on and Backspace on the empty input turns off',
  },
  F15: {
    reason: 'input_not_clear',
    why: 'the counter doesn\'t follow shell mode, nor Ctrl+W, whose word delete stops at punctuation',
  },
  F7: {
    reason: 'input_not_clear',
    why: 'Claude Code\'s word delete stops at punctuation, which the counter doesn\'t follow, so after Ctrl+W it can\'t tell what the line holds',
  },
  W4: {
    reason: 'input_not_clear',
    why: 'two Escs 400 ms to 1 s apart may be Claude Code\'s Esc Esc, whose 800 ms window the counter times only by when each chunk reached desktop main, so on an empty line the rewind list may be open',
  },
  TR5: {
    reason: 'unsent_text',
    why: 'Claude Code draws a dialog some time after its hook and puts the keys typed before that in the prompt, so a digit alone may sit in the input until a hook says the dialog closed, which for an allowed tool is its PostToolUse',
  },
  I9b: {
    reason: 'input_not_clear',
    why: 'until the tap sees a turn end the writer\'s turn is unknown, and Esc Esc there may only have stopped a turn, so the draft may stay',
  },
  I9c: {
    reason: 'input_not_clear',
    why: 'Ctrl+C on an empty line may only interrupt, and the counter doesn\'t follow that Claude Code submits the queue at the stop, as it does for Esc',
  },
  I9d: {
    reason: 'unsent_text',
    why: 'the counter pairs two Escs on a line with text only with no key between them, so it reads the letter and the two Escs as a draft that stays',
  },
  I9e: {
    reason: 'input_not_clear',
    why: 'a large paste reaches the prompt hook in a pasted_content wrapper, so the Enter that submitted it never matches a recent prompt and the hold before it stays',
  },
};

/* The prompt states whose hold reason the rules change. */
const PROMPT_RULE_HOLD_REASONS: Readonly<Record<string, RuleReason>> = {
  O2: {
    reason: 'unsent_text',
    why: 'the Esc after the one that answered the dialog stops the writer\'s turn and is spent, as Claude Code 2.1.337 does, so the draft stays in the input',
  },
};

interface ReplayCase {
  readonly id: string;
  readonly expect: 'hold' | 'free';
  readonly group: string;
  readonly note: string;
  readonly harness: TypingHarness;
  readonly before: readonly ReplayChunk[];
  readonly sidecar: ReplaySidecar;
  /* The parts the sidecar answers; DEFAULT_PARTS when absent. */
  readonly parts?: readonly TrayPart[];
  /* What the user sends, or the hooks the writer runs, right after Cowork's
     write number `after_write`. */
  readonly during?: { readonly after_write: number; readonly chunks: readonly ReplayChunk[] };
  /* The user picked Send anyway. */
  readonly send_anyway?: boolean;
  /* The editor mode in the writer's Claude Code config; normal when absent. */
  readonly editor_mode?: EditorMode;
  /* The permission mode the writer's launch set; none when absent. */
  readonly permission_mode?: string;
  /* The tap has seen no hook of the writer's before the case starts, as at a
     fresh launch. */
  readonly fresh_launch?: boolean;
  /* The recorded Claude Code screen (tests/helpers/claudeScreens.ts) the
     writer's tab shows at the send, and once Cowork's words are in its
     input. When absent: an empty input (vim's insert mode for a vim launch,
     under a running turn for a working writer), and the typed words. */
  readonly screen?: string;
  readonly screen_typed?: string;
  /* The reason a hold case comes back with, and `screen` when the screen
     check holds it rather than the counter. */
  readonly reason?: TrayReason;
  readonly detail?: 'screen';
}

/* The time from one chunk or hook a case scripts to the next, from the last
   one to the user's Send, and from an Enter to its prompt's hook reaching the
   sidecar when the case names no other. */
const CHUNK_MS = 150;
const SEND_AFTER_MS = 1_000;
const HOOK_MS = 40;
const START_MS = Date.parse('2026-12-05T15:00:00.000Z');

/* A hook of the writer's own with nothing beside its event. */
function writerHook(event: string): ClaudeHookSeen {
  return {
    event, notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null, startedAt: 0,
    promptHead: null,
  };
}

/* The hook Claude Code runs for each prompt it submits, and those that end a
   turn. */
const PROMPT_HOOK = writerHook('UserPromptSubmit');
const TURN_END_HOOKS = new Set(['Stop', 'StopFailure', 'Interrupt']);
/* The hooks the sidecar stores as a tool step (tool.used). */
const TOOL_STEP_HOOKS: ReadonlySet<string> = new Set(['PostToolUse', 'PostToolUseFailure']);
/* What the tap saw of the writer before the case starts: an idle writer's
   last turn end, or a working writer's turn that ran a tool step. */
const IDLE_START: readonly ClaudeHookSeen[] = [writerHook('Stop')];
const WORKING_START: readonly ClaudeHookSeen[] = [PROMPT_HOOK, writerHook('PostToolUse')];
/* The hooks that open an ask the sidecar records from the writer's hooks, and
   those that close it as answered in the tab. SessionEnd withdraws it. */
const ASK_HOOKS = new Set(['PermissionRequest', 'Elicitation']);
const ASK_NOTIFICATIONS = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog']);
const ASK_ANSWERED_HOOKS = new Set(['PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'Interrupt']);

/* What a scripted hook may name beside its event, each as text. */
const HOOK_FIELDS = new Set(['notification', 'source', 'reason', 'via', 'tool', 'agent', 'id']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPiece(value: unknown): value is ChunkPiece {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false;
  if ('key' in value) return typeof value.key === 'string' && value.key in KEYS;
  if ('text' in value) return typeof value.text === 'string' && value.text.length > 0;
  return 'paste' in value && typeof value.paste === 'string';
}

function isChunk(value: unknown): value is ReplayChunk {
  if (isPiece(value)) return true;
  if (!isRecord(value)) return false;
  const size = Object.keys(value).length;
  if ('press' in value) {
    return size === 2 && typeof value.press === 'string' && value.press in KEYS
      && Number.isSafeInteger(value.times) && (value.times as number) >= 1;
  }
  if ('hook' in value) {
    const named = Object.entries(value).filter(([key]) => key !== 'hook');
    return typeof value.hook === 'string' && value.hook.length > 0
      && named.every(([key, field]) => HOOK_FIELDS.has(key) && typeof field === 'string' && field.length > 0);
  }
  if ('prompt' in value) {
    const fields = Object.keys(value).filter((key) => key !== 'prompt');
    return typeof value.prompt === 'string' && value.prompt.length > 0
      && fields.every((key) => (key === 'late_ms' ? Number.isSafeInteger(value.late_ms) && (value.late_ms as number) >= 0
        : key === 'id' && typeof value.id === 'string' && value.id.length > 0));
  }
  if (size !== 1) return false;
  if ('keys' in value) return typeof value.keys === 'string' && value.keys.length > 0;
  if ('cowork' in value) return typeof value.cowork === 'string' && value.cowork.length > 0;
  if ('refused' in value) return value.refused === true;
  if ('wait' in value) return Number.isSafeInteger(value.wait) && (value.wait as number) > 0;
  if ('shows' in value) return typeof value.shows === 'string' && SCREEN_LABELS.has(value.shows);
  return 'joined' in value && Array.isArray(value.joined) && value.joined.length > 1 && value.joined.every(isPiece);
}

/* Whether each prompt comes right after the user's or Cowork's Enter that
   submitted it, and each refusal right after Cowork's Enter. */
function inOrder(chunks: readonly ReplayChunk[]): boolean {
  return chunks.every((chunk, index) => {
    if (!('prompt' in chunk) && !('refused' in chunk)) return true;
    const last = index > 0 ? chunksOf(chunks[index - 1]).at(-1) : undefined;
    const coworkEnter = last !== undefined && 'cowork' in last && last.cowork.endsWith(KEYS.Enter);
    if ('prompt' in chunk) return coworkEnter || (last !== undefined && 'user' in last && last.user.endsWith(KEYS.Enter));
    return coworkEnter;
  });
}

/* A sidecar answer as a case scripts it. A to_type answer names only the
   writer's state: the replay works out its prompts and asks. */
function isSidecar(value: unknown): value is ReplaySidecar {
  if (!isRecord(value)) return false;
  if (value.answer === 'to_type') {
    return Object.keys(value).length === 2 && (value.writer_state === 'idle' || value.writer_state === 'working');
  }
  if (value.answer === 'held') return (TRAY_REASONS as readonly unknown[]).includes(value.reason);
  return value.answer === 'refused' && value.reason === 'stale_passage' && typeof value.under_detail === 'boolean'
    && Array.isArray(value.stale_notes) && value.stale_notes.length > 0 && value.stale_notes.every((note) => typeof note === 'string');
}

function isPart(value: unknown): value is TrayPart {
  return isRecord(value) && (TRAY_PART_KINDS as readonly unknown[]).includes(value.kind) && typeof value.text === 'string';
}

/* What happens during the typing: no prompt and no waiting, which the typing
   module's clock sets. */
function isDuring(value: unknown): value is NonNullable<ReplayCase['during']> {
  return isRecord(value) && Number.isSafeInteger(value.after_write) && (value.after_write as number) >= 1
    && Array.isArray(value.chunks) && value.chunks.length > 0
    && value.chunks.every((chunk) => isChunk(chunk) && !('prompt' in chunk) && !('wait' in chunk))
    && inOrder(value.chunks as ReplayChunk[]);
}

function isReplayCase(value: unknown, table: ReplayGroups): value is ReplayCase {
  if (!isRecord(value)) return false;
  const groups: readonly string[] = value.expect === 'hold' ? table.hold : value.expect === 'free' ? table.free : [];
  return typeof value.id === 'string' && typeof value.note === 'string' && typeof value.group === 'string' && groups.includes(value.group)
    && (value.harness === 'claude_code' || value.harness === 'codex_tab')
    && Array.isArray(value.before) && value.before.every(isChunk) && inOrder(value.before as ReplayChunk[])
    && isSidecar(value.sidecar)
    && (value.parts === undefined || (Array.isArray(value.parts) && value.parts.length > 0 && value.parts.every(isPart)))
    && (value.during === undefined || isDuring(value.during))
    && (value.send_anyway === undefined || typeof value.send_anyway === 'boolean')
    && (value.editor_mode === undefined || value.editor_mode === 'normal' || value.editor_mode === 'vim' || value.editor_mode === 'unknown')
    && (value.permission_mode === undefined || (typeof value.permission_mode === 'string' && value.permission_mode.length > 0))
    && (value.fresh_launch === undefined || value.fresh_launch === true)
    && (value.screen === undefined || SCREEN_LABELS.has(value.screen as string))
    && (value.screen_typed === undefined || SCREEN_LABELS.has(value.screen_typed as string))
    && (value.expect === 'hold' ? (TRAY_REASONS as readonly unknown[]).includes(value.reason) : value.reason === undefined)
    && (value.detail === undefined || (value.expect === 'hold' && value.detail === 'screen'));
}

/* The recorded screens a case may name. */
const SCREENS: ReadonlyMap<string, ScreenSnapshot> = new Map((await fixtureScreens()).map((screen) => [screen.label, screen.screen]));

const SCREEN_LABELS: ReadonlySet<string> = new Set(SCREENS.keys());

const FIXTURE = join(__dirname, '__fixtures__', 'tray-send-replay.json');
const PARSED: unknown = JSON.parse(readFileSync(FIXTURE, 'utf8'));

/* Reads one table of the fixture. Throws when a case is not a ReplayCase, an
   id repeats, or a group has fewer cases than it needs (exactly `perGroup`, or
   at least one when null), so a bad file fails instead of running less. */
function loadTable(key: 'cases' | 'prompt_cases', table: ReplayGroups, perGroup: number | null): ReplayCase[] {
  const cases = isRecord(PARSED) ? PARSED[key] : undefined;
  if (!Array.isArray(cases) || !cases.every((replay) => isReplayCase(replay, table))) {
    throw new Error(`${FIXTURE} needs a ${key} list whose entries match ReplayCase`);
  }
  if (new Set(cases.map((replay) => replay.id)).size !== cases.length) throw new Error(`${FIXTURE} repeats an id in ${key}`);
  for (const group of [...table.hold, ...table.free]) {
    const count = cases.filter((replay) => replay.group === group).length;
    if (perGroup === null ? count === 0 : count !== perGroup) throw new Error(`${FIXTURE} needs ${perGroup ?? 'a'} ${group} case in ${key}`);
  }
  return cases;
}

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const RECEIPT: TerminalWriteReceipt = { writtenAt: '2026-12-05T15:00:00.000Z' };
const DEFAULT_PARTS: readonly TrayPart[] = [
  { kind: 'typed', text: 'Notes on Release plan (ts_1):\n1. Line 12: ' },
  { kind: 'pasted', text: 'We ship the beta on Friday.' },
  { kind: 'typed', text: '\nMove this to Monday.' },
];

function piece(chunk: ChunkPiece): string {
  if ('key' in chunk) return KEYS[chunk.key];
  if ('text' in chunk) return chunk.text;
  return `${PASTE_START}${chunk.paste}${PASTE_END}`;
}

/* What reaches the counter for a scripted chunk: the chunks xterm.js hands
   main, Cowork's writes, the pty's answer that it never took Cowork's Enter,
   or a hook the hook relay hands over. */
type CounterChunk =
  | { readonly user: string }
  | { readonly cowork: string }
  | { readonly refused: true }
  | { readonly hook: ClaudeHookSeen }
  | { readonly shows: string };

function chunksOf(chunk: ReplayChunk): CounterChunk[] {
  if ('prompt' in chunk || 'wait' in chunk) return [];
  if ('shows' in chunk) return [{ shows: chunk.shows }];
  if ('refused' in chunk) return [{ refused: true }];
  if ('hook' in chunk) {
    return [{
      hook: {
        event: chunk.hook, notificationType: chunk.notification ?? null, source: chunk.source ?? null, reason: chunk.reason ?? null,
        via: chunk.via ?? null, toolName: chunk.tool ?? null, toolUseId: null, toolCall: null, agentId: chunk.agent ?? null, startedAt: 0,
        promptHead: null,
      },
    }];
  }
  if ('cowork' in chunk) return [{ cowork: chunk.cowork }];
  if ('press' in chunk) return Array.from({ length: chunk.times }, () => ({ user: KEYS[chunk.press] }));
  if ('keys' in chunk) return [...chunk.keys].map((key) => ({ user: key }));
  if ('joined' in chunk) return [{ user: chunk.joined.map(piece).join('') }];
  return [{ user: piece(chunk) }];
}

/* A prompt the writer submitted, at the time its hook reached the sidecar,
   with the prompt_id it carried when the case names one. */
interface SubmittedPrompt {
  readonly at: number;
  readonly text: string;
  readonly id: string | null;
}

/* A chunk for the counter at its time on the case's clock, with the
   prompt_id a hook carried when the case names one. */
interface TimedChunk {
  readonly at: number;
  readonly chunk: CounterChunk;
  readonly promptId: string | null;
}

/* What reached the counter and the sidecar before the send, in time order, and
   when the user clicks Send. Each prompt's UserPromptSubmit hook reaches both
   at once, so a prompt whose hook comes after the send reaches neither. */
interface BeforeTheSend {
  readonly chunks: readonly TimedChunk[];
  readonly prompts: readonly SubmittedPrompt[];
  readonly sendAt: number;
}

function beforeTheSend(chunks: readonly ReplayChunk[]): BeforeTheSend {
  const timed: TimedChunk[] = [];
  const prompts: SubmittedPrompt[] = [];
  let at = START_MS;
  for (const chunk of chunks) {
    if ('wait' in chunk) at += chunk.wait;
    if ('prompt' in chunk) {
      const reached = at + (chunk.late_ms ?? HOOK_MS);
      prompts.push({ at: reached, text: chunk.prompt, id: chunk.id ?? null });
      timed.push({ at: reached, chunk: { hook: PROMPT_HOOK }, promptId: chunk.id ?? null });
    }
    for (const counted of chunksOf(chunk)) {
      /* A screen comes with the key after it, so it takes no time. */
      if (!('shows' in counted)) at += CHUNK_MS;
      timed.push({ at, chunk: counted, promptId: 'hook' in chunk ? chunk.id ?? null : null });
    }
  }
  const sendAt = at + SEND_AFTER_MS;
  return {
    chunks: timed.filter((step) => step.at <= sendAt).sort((a, b) => a.at - b.at),
    prompts: prompts.filter((prompt) => prompt.at <= sendAt),
    sendAt,
  };
}

/* What reached the sidecar of the writer's own turns, in time order: a
   prompt, a turn end, a main-agent tool step that folds the queue, or any
   other hook, with the prompt_id each carried when the case names one. */
type TurnStep =
  | { readonly at: number; readonly kind: 'prompt'; readonly prompt: SubmittedPrompt; readonly id: string | null }
  | { readonly at: number; readonly kind: 'end' | 'fold' | 'hook'; readonly id: string | null };

/* The steps before the send. The main agent's tool steps fold the queue
   (tray_turns.py's _main_steps), as a launch with no PostToolBatch hook
   reports no tool batch. A subagent's or a teammate's step folds none, and
   only the writer's own hooks end a turn. */
function turnSteps(before: BeforeTheSend): TurnStep[] {
  const hooks = before.chunks.filter((step): step is TimedChunk & { readonly chunk: { readonly hook: ClaudeHookSeen } } =>
    'hook' in step.chunk && step.chunk.hook.event !== PROMPT_HOOK.event);
  const kindOf = ({ event, agentId }: ClaudeHookSeen): 'end' | 'fold' | 'hook' => {
    if (agentId !== null) return 'hook';
    return TURN_END_HOOKS.has(event) ? 'end' : TOOL_STEP_HOOKS.has(event) ? 'fold' : 'hook';
  };
  return [
    ...before.prompts.map((prompt): TurnStep => ({ at: prompt.at, kind: 'prompt', prompt, id: prompt.id })),
    ...hooks.map(({ at, chunk, promptId }): TurnStep => ({ at, kind: kindOf(chunk.hook), id: promptId })),
  ].sort((a, b) => a.at - b.at);
}

/* A turn as the sidecar's LaunchTurns tracks it (tray_turns.py's _Turn): one
   prompt's, or a working writer's turn from before the case. `pending`
   while it waits in Claude Code's queue; `drained` is the turn end that ran
   it in the drained turn, and `drainedTurn` whether it runs in that turn
   rather than on its own; `stop` is the end that ended it. */
interface FakeTurn {
  readonly index: number;
  readonly start: number;
  readonly prompt: SubmittedPrompt | null;
  readonly promptId: string | null;
  readonly queued: boolean;
  readonly shared: boolean;
  readonly orphan: boolean;
  pending: boolean;
  drained: number | null;
  drainedTurn: boolean;
  stop: number | null;
}

/* The sidecar's turn model, ported from tray_turns.py's LaunchTurns for the
   writer's own hooks: no Cowork Stop and no tray take-back reaches it, as no
   case sends to the writer before the send it plays. With the writer's
   screen `idle` at the send, the send first ends a phantom turn
   (tray_phantoms.py). A hook the case gives no prompt_id carries an id the
   sidecar hasn't seen when it comes after a drained turn opened, as every
   hook of a running drained turn carries its new id. */
class FakeTurns {
  private readonly turns: FakeTurn[] = [];
  private readonly ids = new Set<string>();

  constructor(private readonly steps: readonly TurnStep[], working: boolean) {
    if (working) this.open({ start: -Infinity, prompt: null, promptId: null, queued: false, shared: false, orphan: false });
    for (const step of steps) {
      if (step.kind === 'prompt') this.start(step.prompt);
      else if (step.kind === 'end') this.end(step.at, step.id);
    }
  }

  private get running(): FakeTurn[] {
    return this.turns.filter((turn) => turn.stop === null);
  }

  private open(turn: Omit<FakeTurn, 'index' | 'pending' | 'drained' | 'drainedTurn' | 'stop'>): void {
    this.turns.push({ ...turn, index: this.turns.length, pending: turn.queued, drained: null, drainedTurn: false, stop: null });
  }

  private start(prompt: SubmittedPrompt): void {
    const running = this.running;
    /* A prompt at an idle writer gets a new prompt id, so one that carries
       an earlier turn's id came while a turn no hook reported ran. */
    const reused = prompt.id !== null && this.ids.has(prompt.id);
    const queued = running.length > 0 || reused;
    /* A pending orphan drains into a turn no prompt hook names, so a prompt
       with a new id queued under that turn carries its id. */
    const unseen = running.some((turn) => turn.drainedTurn || (turn.orphan && turn.pending));
    this.open({
      start: prompt.at, prompt, promptId: prompt.id, queued,
      shared: queued && (prompt.id === null || reused || unseen),
      orphan: reused && !running.some((turn) => !turn.pending),
    });
    if (prompt.id !== null) this.ids.add(prompt.id);
  }

  private close(turn: FakeTurn, at: number): void {
    turn.pending = false;
    turn.stop = at;
  }

  private drain(turn: FakeTurn, at: number): void {
    turn.pending = false;
    turn.drained = at;
    turn.drainedTurn = turn.shared;
  }

  /* The main agent's last tool step before `at` after the first queued
     prompt, which folded every queued prompt before it into the running
     turn; null when none came. */
  private lastStep(at: number): number | null {
    const pending = this.running.filter((turn) => turn.pending).map((turn) => turn.start);
    const step = this.steps.filter((one) => one.kind === 'fold' && one.at < at).at(-1);
    return pending.length > 0 && step && Math.min(...pending) < step.at ? step.at : null;
  }

  /* The turn an end with an id the running turns don't carry names: the
     newest whose prompt carried it, or with none, the newest turn when its
     prompt carried no id (claude_hook_adapter.py's _prompt_turn). */
  private namedBy(id: string): number | null {
    const carrying = this.turns.filter((turn) => turn.promptId === id).at(-1);
    if (carrying) return carrying.index;
    const newest = this.turns.at(-1);
    return newest && newest.promptId === null ? newest.index : null;
  }

  private end(at: number, id: string | null): void {
    const running = this.running;
    const carried = running.some((turn) => turn.promptId === id);
    const draining = running.some((turn) => turn.drainedTurn);
    const pending = running.some((turn) => turn.pending);
    /* An id no prompt or turn end carried is a drained turn's. */
    const fresh = id !== null && !carried && !this.ids.has(id);
    if (id !== null && !carried && !(fresh && (draining || pending))) {
      /* An end older than the running turns ends those up to the turn it
         names and drains nothing. With none running it ends a turn a
         take-back closed, which no case has. */
      const named = this.namedBy(id);
      for (const turn of running) if (!turn.pending && named !== null && turn.index <= named) this.close(turn, at);
    } else {
      const step = this.lastStep(at);
      for (const turn of running) {
        const own = !turn.shared && turn.promptId !== null && turn.promptId === id;
        if (turn.pending && !own && (fresh || (turn.orphan && turn.promptId !== id))) {
          /* Its queue drained with no end in view: the Stop hooks of the
             turn it queued under returned, or the user's Ctrl+X Ctrl+S ran
             it at once under a new id. This end ends the drained turn that
             ran it. */
          this.drain(turn, at);
          this.close(turn, at);
        } else if (turn.pending && !own && !(step !== null && turn.start < step)) {
          this.drain(turn, at);
        } else {
          this.close(turn, at);
        }
      }
    }
    if (id !== null) this.ids.add(id);
  }

  /* Whether a hook after `opened` carried a prompt_id no hook carried by
     then (tray_turns.py's _heard_since). */
  private heardSince(opened: number): boolean {
    const known = new Set(this.steps.filter((step) => step.at <= opened && step.id !== null).map((step) => step.id));
    return this.steps.some((step) => step.at > opened && (step.id === null || !known.has(step.id)));
  }

  /* End as a phantom, at the send, the drained turn or orphan that runs
     only by the sidecar's reading, with no hook of its own since it opened
     more than TRAY_DRAIN_MARGIN_SECONDS before (tray_turns.py's phantom and
     tray_phantoms.py). None ends while a turn of a prompt hook runs.
     Whether one ended. */
  endPhantom(at: number): boolean {
    const running = this.running;
    const unconfirmed = (turn: FakeTurn) => (turn.drainedTurn && turn.drained !== null) || (turn.orphan && turn.pending);
    const phantoms = running.filter(unconfirmed);
    if (phantoms.length === 0 || running.some((turn) => !turn.pending && !unconfirmed(turn))) return false;
    const opened = Math.max(...phantoms.map((turn) => turn.drained ?? turn.start));
    if (at - opened <= TRAY_DRAIN_MARGIN_SECONDS * 1_000 || this.heardSince(opened)) return false;
    for (const turn of running) {
      if (turn.pending) this.drain(turn, at);
      this.close(turn, at);
    }
    return true;
  }

  /* Whether a turn still runs, as the writer's projection reads it. */
  working(): boolean {
    return this.running.length > 0;
  }

  /* Each prompt's place against the turns (tray_turns.py's place): queued,
     and drained at the end that drained its queue or ended the turn a tool
     step folded it into. */
  places(): Map<SubmittedPrompt, PromptQueue> {
    return new Map(this.turns.flatMap((turn): [SubmittedPrompt, PromptQueue][] => (turn.prompt === null ? [] : [[
      turn.prompt, { queued: turn.queued, drainedAt: turn.queued ? turn.drained ?? turn.stop : null },
    ]])));
  }
}

/* Where a prompt sits against the turns: whether it was queued, and when
   its queue drained, or null. */
interface PromptQueue {
  readonly queued: boolean;
  readonly drainedAt: number | null;
}

/* The writer's prompts as the sidecar lists them: newest first, at most
   TRAY_RECENT_PROMPTS, each with its place against the turns. */
function recentPrompts(before: BeforeTheSend, turns: FakeTurns): TrayPrompt[] {
  const places = turns.places();
  return [...before.prompts].sort((a, b) => b.at - a.at).slice(0, TRAY_RECENT_PROMPTS)
    .map((prompt) => {
      const place = places.get(prompt) ?? { queued: false, drainedAt: null };
      return {
        at: new Date(prompt.at).toISOString(),
        digest: promptDigest(prompt.text),
        queued: place.queued,
        drained_at: place.drainedAt === null ? null : new Date(place.drainedAt).toISOString(),
      };
    });
}

/* The fake sidecar's turns before the send, with a phantom end at the send
   when the screen read idle. */
function sidecarTurns(before: BeforeTheSend, working: boolean, screenTurn: TrayScreenTurn | null = null): FakeTurns {
  const turns = new FakeTurns(turnSteps(before), working);
  if (screenTurn === 'idle') turns.endPhantom(before.sendAt);
  return turns;
}

/* Whether a hook opened an ask after the writer's latest prompt and a later
   hook closed it as answered in the tab, as the sidecar's hook asks read it. */
function askedSincePrompt(before: BeforeTheSend): boolean {
  const latest = Math.max(-Infinity, ...before.prompts.map((prompt) => prompt.at));
  let open = false;
  for (const { at, chunk } of before.chunks) {
    if (!('hook' in chunk)) continue;
    const { event, notificationType } = chunk.hook;
    if (ASK_HOOKS.has(event) || (event === 'Notification' && ASK_NOTIFICATIONS.has(notificationType ?? ''))) open = at > latest;
    else if (open && ASK_ANSWERED_HOOKS.has(event)) return true;
    else if (event === 'SessionEnd') open = false;
  }
  return false;
}

/* The longest sleep the case's clock runs at once. A longer one, the
   sender's repeat of `written` while a dialog holds the message
   (WRITTEN_REPEAT_MS in tray-send.ts), outlasts every case after its send,
   so it never ends and never moves the clock under the case's later keys. */
const LONGEST_SLEEP_MS = 10_000;

/* The case's clock, which the counter and the typing module share. */
class ReplayClock implements TypingClock {
  constructor(private at: number) {}
  now(): number { return this.at; }
  sleep(ms: number): Promise<void> {
    if (ms > LONGEST_SLEEP_MS) return new Promise(() => undefined);
    this.at += ms;
    return Promise.resolve();
  }
  moveTo(at: number): void { this.at = at; }
}

/* What the writer's tab shows: before Cowork types, and once its words are
   in the input. */
interface ReplayScreens {
  readonly before: ScreenSnapshot;
  readonly typed: ScreenSnapshot;
}

/* `typed` with its input box drawn again as Claude Code draws Cowork's
   typing, which the screen check reads before each later write and Enter
   (claude-screen.ts's readBoxWritten): what the box held before Cowork
   typed, then Cowork's writes since its last Enter, each paste as its
   placeholder, each line from the glyph row on, wrapped at the box's width. */
function typedScreen(typed: ScreenSnapshot, before: ScreenSnapshot, writes: readonly string[]): ScreenSnapshot {
  const texts = typed.rows.map((row) => rowText(row.map((run) => run.text).join('')));
  const box = findInputBox(texts, typed.cols);
  if (!box || box.glyph === null) return typed;
  let pastes = 0;
  const written = writes.map((data) => {
    if (!data.startsWith(PASTE_START)) return data;
    const breaks = data.slice(PASTE_START.length, -PASTE_END.length).split('\n').length - 1;
    pastes += 1;
    return `[Pasted text #${pastes}${breaks > 0 ? ` +${breaks} lines` : ''}]`;
  }).join('');
  const draft = readInputArea(before)?.text ?? '';
  const width = typed.cols - 2;
  const rows: ScreenRow[] = [];
  for (const line of `${draft}${written}`.split('\n')) {
    for (let at = 0; at === 0 || at < line.length; at += width) {
      rows.push([{ text: `${rows.length === 0 ? `${box.glyph} ` : '  '}${line.slice(at, at + width)}`, dim: false }]);
    }
  }
  return { ...typed, rows: [...typed.rows.slice(0, box.first), ...rows, ...typed.rows.slice(box.bottom)] };
}

async function screensFor(replay: ReplayCase): Promise<ReplayScreens> {
  const vim = replay.editor_mode === 'vim';
  const working = replay.sidecar.answer === 'to_type' && replay.sidecar.writer_state === 'working';
  /* A Codex case's tab shows Codex 0.178.0's recorded empty composer, idle
     or in a turn, until Cowork's paste, and then that composer with the
     paste in it (ReplayTerminal's screen). */
  if (replay.harness === 'codex_tab') {
    const empty = (await codexFixtureScreen(working ? 'main-120x40.ansi#working-empty' : 'main-120x40.ansi#idle-empty')).screen;
    return { before: empty, typed: empty };
  }
  const before = replay.screen ?? (vim ? 'vim-insert-empty' : working ? 'running-empty' : 'idle-empty');
  const typed = replay.screen_typed ?? (vim ? 'vim-insert-draft' : 'typed-message');
  return { before: (await fixtureScreen(before)).screen, typed: (await fixtureScreen(typed)).screen };
}

/* The screens a take-back key meets: the one right before it, or null when
   that read failed, and one every KEY_SCREEN_STEP_MS after it, as round 10
   recorded them (tests/helpers/claudeScreens.ts's takeBackKeyScreens). */
interface KeyScreens {
  readonly before: ScreenSnapshot | null;
  readonly after: readonly ScreenSnapshot[];
}
const KEY_SCREEN_STEP_MS = 100;

/* The writer's tab: the launcher's typing terminal over the real counter. */
class ReplayTerminal implements TypingTerminal {
  readonly written: string[] = [];
  /* The screen the launcher reads right before a key of the user's that may
     take a message back, from the case's latest `shows` or recorded key. */
  private shown: ScreenSnapshot | null = null;
  /* A recorded key's screens after it, and the time of the latest key of
     the user's that may take a message back, on the case's clock. */
  private afterKey: readonly ScreenSnapshot[] = [];
  private keyAt: number | null = null;
  constructor(
    /* The case's harness: a Codex case's tab is a Codex tab, which shows
       Codex's recorded screens (screensFor). */
    readonly harness: TypingHarness,
    private readonly counter: RedirectCounter,
    private readonly during: ReplayCase['during'],
    private readonly mode: EditorMode,
    private readonly permissionMode: string | null,
    private readonly screens: ReplayScreens,
    private readonly clock: TypingClock,
  ) {}

  /* Shows a recorded key's screens at the next key of the user's that may
     take a message back. */
  recordedKey(screens: KeyScreens): void {
    this.shown = screens.before;
    this.afterKey = screens.after;
  }

  /* After a recorded key, its screen by the time since the key, the last
     one from then on. Else the typed words' screen once Cowork wrote after
     its last Enter, or the screen before. */
  async screen(): Promise<ScreenRead> {
    const steps = this.keyAt === null ? 0 : Math.floor((this.clock.now() - this.keyAt) / KEY_SCREEN_STEP_MS);
    if (this.afterKey.length > 0 && steps >= 1) return { kind: 'read', screen: this.afterKey[Math.min(steps, this.afterKey.length) - 1] };
    const sinceEnter = this.written.slice(this.written.lastIndexOf(KEYS.Enter) + 1);
    if (this.harness === 'codex_tab') {
      const pasted = codexPastedText(this.written);
      return { kind: 'read', screen: pasted ? codexComposerShowing(this.screens.before, pasted) : this.screens.before };
    }
    return { kind: 'read', screen: sinceEnter.length > 0 ? typedScreen(this.screens.typed, this.screens.before, sinceEnter) : this.screens.before };
  }

  async write(data: string): Promise<TerminalWriteReceipt> {
    this.written.push(data);
    this.restores.key(data, () => false, () => false);
    if (data.includes(KEYS.Enter)) this.restores.enter(this.clock.now());
    void this.counter.input(SESSION, data, { typedByCowork: true });
    if (this.during?.after_write === this.written.length) {
      for (const chunk of this.during.chunks.flatMap(chunksOf)) await this.send(chunk);
    }
    return RECEIPT;
  }
  async send(chunk: CounterChunk): Promise<void> {
    if ('shows' in chunk) this.shown = SCREENS.get(chunk.shows) ?? null;
    else if ('user' in chunk) {
      const takesBack = mayTakeBack(chunk.user);
      if (takesBack) this.keyAt = this.clock.now();
      const before = this.shown;
      this.restores.key(chunk.user, () => before !== null && snapshotHistoryKeyRecalls(before), () => before !== null && snapshotHistoryKeyTakesQueued(before));
      await this.counter.input(SESSION, chunk.user, { typedByCowork: false, keyScreen: takesBack ? Promise.resolve(this.shown) : undefined });
      const keyAt = this.keyAt;
      if (takesBack && keyAt !== null && this.afterKey.length > 0) {
        this.frames([[keyAt - 1, this.shown], ...this.afterKey.map((screen, step) => [keyAt + (step + 1) * KEY_SCREEN_STEP_MS, screen] as const)]);
      }
    }
    else if ('cowork' in chunk) await this.counter.input(SESSION, chunk.cowork, { typedByCowork: true });
    else if ('refused' in chunk) this.counter.coworkEnterRefused(SESSION);
    else this.counter.claudeHook(SESSION, chunk.hook);
  }
  promptInput(context: SendContext): PromptInput { return this.counter.promptInput(SESSION, { ...context, permissionMode: this.permissionMode }); }
  watchTakeBack(onKey: (key: TakeBackKey) => void): () => void { return this.counter.watchTakeBack(SESSION, onKey); }
  submitHeld(): boolean { return this.counter.submitHeld(SESSION); }
  async editorMode(): Promise<EditorMode> { return this.mode; }
  inputMark(): number { return this.counter.inputMark(); }
  typedSince(mark: number): boolean { return this.counter.keysSince(SESSION, mark); }
  stoppedSince(mark: number): boolean { return this.counter.stopKeysSince(SESSION, mark); }
  toolPending(): boolean { return this.counter.toolPending(SESSION); }
  running(): boolean { return true; }
  async inputHold(): Promise<InputHold | null> { return null; }

  /* The pty host's restore watch, fed the screen before a recorded key and
     each screen after it, KEY_SCREEN_STEP_MS apart, as frames, and each
     write as the host feeds it. */
  private readonly restores = createRestoreWatch();
  private readonly restored = new Map<string, (at: Date, kind: RestoreReportKind) => void>();
  /* Whether the watch of each send is still armed, for the cases that check
     desktop main ended it. */
  readonly watching = new Set<string>();
  watchRestore(arm: RestoreArm, onReport: (at: Date, kind: RestoreReportKind) => void): () => void {
    this.restores.arm(arm);
    this.restored.set(arm.id, onReport);
    this.watching.add(arm.id);
    return () => {
      this.restores.disarm(arm.id);
      this.restored.delete(arm.id);
      this.watching.delete(arm.id);
    };
  }
  private frames(screens: ReadonlyArray<readonly [number, ScreenSnapshot | null]>): void {
    for (const [at, screen] of screens) {
      for (const report of this.restores.frame(() => screen && snapshotBoxFrame(screen), at)) {
        this.restored.get(report.id)?.(new Date(report.at), report.kind);
      }
    }
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

/* A send's state on the fake sidecar. */
type FakeSendState = 'typed' | 'next_step' | 'read' | 'answered' | 'returned' | 'queued';

/* The states a take-back with each kind of the screen's evidence returns
   (tray.py's _EVIDENCE_RETURNS): only what the mirror drew, Cowork's message
   back in the input box or the user's hook's stop row under it, returns an
   answered send. */
const EVIDENCE_RETURNS: Readonly<Record<TrayTakeBackEvidence, ReadonlySet<FakeSendState>>> = {
  queued: new Set(['typed', 'next_step', 'read']),
  fresh: new Set(['typed', 'next_step', 'read']),
  restored: new Set(['typed', 'next_step', 'read', 'answered']),
  stopped: new Set(['typed', 'next_step', 'read', 'answered']),
};
/* The evidence that the key put the prompt back in the input (tray_joins.py's
   _PUT_BACK). */
const PUT_BACK: ReadonlySet<TrayTakeBackEvidence> = new Set(['fresh', 'restored', 'stopped']);
/* The evidence the mirror drew, which moves a returned send's take-back
   time (tray_joins.py's DRAWN_EVIDENCE). */
const DRAWN: ReadonlySet<TrayTakeBackEvidence> = new Set(['restored', 'stopped']);
/* The states a prompt that holds the message reads (tray_joins.py's
   UNREAD_STATES). */
const UNREAD_STATES: ReadonlySet<FakeSendState> = new Set(['typed', 'next_step', 'returned']);

/* The fake sidecar of one play: it answers the send as the case scripts
   it, with the prompts and the asks that reached it before the send, and
   the delivery and the message's prompt as the merged sidecar does. */
class FakeSidecar {
  /* The writer's state the send answered, once it answered one to type. */
  writerState: 'idle' | 'working' | null = null;
  /* The send's state, the deliveries posted, and the turn a take-back
     ended: the send's reading turn, or the orphan that held its prompt. */
  state: FakeSendState = 'typed';
  readonly deliveries: TrayDelivery[] = [];
  ended: 'turn' | 'orphan' | null = null;
  /* Cowork's Enter, as the written delivery reports it; the key that
     returned the send, with its evidence; a key with no evidence kept for
     the read of a typed send no prompt holds yet; when the hook of the
     prompt that read the send started; and whether that prompt's turn still
     runs, which no case ends. Times are on the case's clock. */
  private enteredAt: number | null = null;
  private takenBack: { readonly at: number; readonly evidence: TrayTakeBackEvidence | null } | null = null;
  /* Why a returned send returned, and whether the user's Back to tray
     closed it for good (tray.py's take_back_send). */
  private reason: TrayReason | null = null;
  /* The send waits for its first delivery report, as a `sending` send. */
  private sending = false;
  private closed = false;
  private keptKey: number | null = null;
  private readStartedAt: number | null = null;
  private readingTurnRuns = false;

  constructor(private readonly replay: ReplayCase, private readonly before: BeforeTheSend, private readonly orphan = false) {}

  /* The prompt that holds the send's whole message, whose hook started at
     `startedAt` (the hook's started_at), reached the sidecar at `at`
     (tray_joins.py's _read). A prompt whose hook started before the key
     that returned the send is the prompt that key took back: the send stays
     returned, and with `fresh` or `restored` evidence the prompt's turn ends
     as it lands unless Claude Code queued it (restored_prompt_end). A key
     kept between Cowork's Enter and this read returns the send
     (taken_back_before_relay). Any other prompt reads the send: next_step
     while it waits queued under the working writer's turn, else read. */
  readSend(startedAt: number, at: number): void {
    const queued = this.writerState === 'working';
    if (this.closed) return;
    if (this.state === 'returned' && this.takenBack !== null && startedAt < this.takenBack.at) {
      if (this.takenBack.evidence !== null && PUT_BACK.has(this.takenBack.evidence) && !queued) this.ended = 'turn';
      return;
    }
    if (!UNREAD_STATES.has(this.state)) return;
    if (this.state !== 'returned' && this.keptKey !== null && this.enteredAt !== null && this.enteredAt <= this.keptKey && this.keptKey < at) {
      this.returnSend(this.keptKey, null);
      return;
    }
    this.readStartedAt = startedAt;
    this.readingTurnRuns = true;
    this.state = queued ? 'next_step' : 'read';
  }

  /* An outside edit answered the read send (library.py), which no hook
     reports, so its reading turn still runs. */
  answerByEdit(): void {
    if (this.state === 'read') this.state = 'answered';
  }

  private returnSend(at: number, evidence: TrayTakeBackEvidence | null): Response {
    this.state = 'returned';
    this.reason = evidence === 'stopped' ? 'stopped_by_hook' : 'taken_back';
    this.takenBack = { at, evidence };
    return this.row();
  }

  /* The send as the sidecar answers it (TraySendRow): its state, its
     reason, and whether it is closed for good. */
  private row(): Response {
    return json(200, { state: this.state, reason: this.state === 'returned' || this.state === 'queued' ? this.reason : null, closed: this.closed });
  }

  /* Back to tray (tray.py's take_back_send): the window posts it, and the
     sidecar returns the send's notes and closes it for good. */
  takeBackByUser(): void {
    this.state = 'returned';
    this.reason = 'taken_back_by_user';
    this.closed = true;
  }

  /* The send's answer. A screen that read idle first ends a phantom turn
     (tray_phantoms.py), and the writer then reads idle. */
  send(request: TraySendRequest): Response {
    const { sidecar } = this.replay;
    if (sidecar.answer === 'refused') {
      const stale = { notes: sidecar.stale_notes };
      return json(422, sidecar.under_detail ? { detail: stale } : stale, { 'X-Cowork-Reason': sidecar.reason });
    }
    const toType = sidecar.answer === 'to_type';
    /* The sidecar ignores a read of another session than the writer's. */
    const screenTurn = request.screen?.session_id === SESSION ? request.screen.turn : null;
    const turns = sidecarTurns(this.before, toType && sidecar.writer_state === 'working', screenTurn);
    this.writerState = !toType ? null : sidecar.writer_state === 'working' && turns.working() ? 'working' : 'idle';
    this.state = this.writerState === 'working' ? 'next_step' : 'typed';
    this.sending = toType;
    /* The sidecar queues a send it holds for a hold reason, with its parts,
       and answers `held` only for a writer whose tab is gone. */
    const queued = sidecar.answer === 'held' && isHoldReason(sidecar.reason);
    if (queued) {
      this.state = 'queued';
      this.reason = sidecar.reason;
    }
    const answer: TraySendAnswer = {
      send_id: 'ts_1', session_id: SESSION, agent_name: 'start-work-12', harness: this.replay.harness,
      delivered: queued ? 'queued' : sidecar.answer, reason: sidecar.answer === 'held' ? sidecar.reason : null,
      writer_state: this.writerState ?? 'idle',
      parts: toType || queued ? this.replay.parts ?? DEFAULT_PARTS : [], inline: true,
      asked_since_prompt: toType && askedSincePrompt(this.before),
      recent_prompts: toType ? recentPrompts(this.before, turns) : [],
    };
    return json(200, answer);
  }

  /* The delivery's answer (tray.py's deliver and _take_back): a written send
     is typed, or next_step for a working writer. A take-back with the
     screen's evidence returns a send in a state that evidence returns
     (EVIDENCE_RETURNS), unless the key came before the hook of the prompt
     that read the send started, which took back an earlier prompt; `fresh`
     or `restored` on a send whose reading turn still runs, with its prompt
     no longer queued, also ends that turn (end_restored_turn), which closes
     the orphan when one held its prompt (S2's restore). Without evidence, the key returns a next_step
     send, or a typed send no prompt holds while the writer works (S6); on a
     typed send for an idle writer it is kept for the prompt's read, and a
     read or answered send stands: the sidecar's later Interrupt rules, which
     no case scripts, may still return a read one. Every other result
     returns the notes. */
  deliver(delivery: TrayDelivery): Response {
    this.deliveries.push(delivery);
    const sending = this.sending;
    this.sending = false;
    const working = this.writerState === 'working';
    if (delivery.result === 'written') {
      this.enteredAt = Date.parse(delivery.entered_at ?? '');
      this.state = working ? 'next_step' : 'typed';
      return this.row();
    }
    if (delivery.result === 'taken_back') {
      const at = Date.parse(delivery.at ?? '');
      const { evidence } = delivery;
      /* A report on a send closed for good changes nothing. */
      if (this.closed) return this.row();
      /* What the mirror drew after the take-back that returned the send
         moves its time, so a prompt whose hook started before the draw is
         the one it put back (S30). */
      if (evidence !== null && DRAWN.has(evidence) && this.state === 'returned' && this.takenBack !== null && this.takenBack.at < at) {
        this.takenBack = { at, evidence };
        return this.row();
      }
      if (evidence !== null && EVIDENCE_RETURNS[evidence].has(this.state)) {
        if (this.readStartedAt !== null && at < this.readStartedAt) return this.row();
        if (PUT_BACK.has(evidence) && this.readingTurnRuns && this.state !== 'next_step') this.ended = this.orphan ? 'orphan' : 'turn';
        return this.returnSend(at, evidence);
      }
      if (this.state === 'next_step' || (this.state === 'typed' && working)) return this.returnSend(at, null);
      if (this.state === 'typed' && this.enteredAt !== null && this.enteredAt <= at) this.keptKey = at;
      return this.row();
    }
    /* A hold reported for a `sending` send queues it, unless it came after
       Cowork's first key. */
    if (sending && delivery.result === 'queued' && isHoldReason(delivery.reason) && !delivery.after_keys) {
      this.state = 'queued';
      this.reason = delivery.reason;
      return this.row();
    }
    this.state = 'returned';
    this.reason = delivery.reason ?? 'tab_gone';
    this.closed = true;
    return this.row();
  }

  /* The page's notes list, which names the writer the screen check reads. */
  notes(): Response {
    return json(200, { notes: [], writer: { session_id: SESSION, agent_name: 'start-work-12', harness: this.replay.harness }, returned: null });
  }
}

interface Played {
  readonly outcome: TraySendOutcome;
  readonly terminal: ReplayTerminal;
  readonly sidecar: FakeSidecar;
  readonly request: TraySendRequest | null;
}

/* A step after the send's Enter: a chunk, an outside edit that answers the
   read send with no hook (`edit`), the user's Back to tray in the window
   (`back_to_tray`), or the message's prompt hook started right after the
   latest key (`after_key`), as when Claude Code took the Enter and its key
   in one write. */
type AfterStep =
  | ReplayChunk
  | { readonly edit: 'answered' }
  | { readonly back_to_tray: true }
  | { readonly prompt: string; readonly after_key: true };

/* What comes after the send's Enter: the user's keys, the writer's hooks,
   outside edits, and the message's own prompt hook (`prompt`) reaching the
   sidecar, which started at the latest Enter: the user's after the send,
   else Cowork's. `orphan` says the prompt that holds the message is an
   orphan the sidecar opened, and `key_screens` gives the screens of a
   recorded key the user presses. */
interface AfterTheSend {
  readonly chunks: readonly AfterStep[];
  readonly orphan?: boolean;
  readonly key_screens?: KeyScreens;
}

/* Lets a key's box reads, which wait on the case's clock, and its report
   finish. */
function settle(): Promise<void> {
  return new Promise((done) => setTimeout(done, 20));
}

async function play(replay: ReplayCase, after?: AfterTheSend): Promise<Played> {
  const before = beforeTheSend(replay.before);
  const clock = new ReplayClock(START_MS);
  const counter = createRedirectCounter({
    fetch: async () => json(200, { recorded: true }),
    origin: () => 'http://127.0.0.1:26866',
    headers: () => ({ Authorization: 'Bearer token', 'X-Cowork-Window-Proof': 'proof' }),
    now: () => new Date(clock.now()),
    timeoutMs: 1_000,
  });
  const terminal = new ReplayTerminal(
    replay.harness, counter, replay.during, replay.editor_mode ?? 'normal', replay.permission_mode ?? null, await screensFor(replay), clock,
  );
  const working = replay.sidecar.answer === 'to_type' && replay.sidecar.writer_state === 'working';
  const start = replay.fresh_launch ? [] : working ? WORKING_START : IDLE_START;
  for (const hook of start) counter.claudeHook(SESSION, hook);
  for (const { at, chunk } of before.chunks) {
    clock.moveTo(at);
    await terminal.send(chunk);
  }
  clock.moveTo(before.sendAt);
  const sidecar = new FakeSidecar(replay, before, after?.orphan);
  let request: TraySendRequest | null = null;
  const send = createTrayTyping({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === FACTORY_TRAY_NOTES_PATH && (init?.method ?? 'GET') === 'GET') return sidecar.notes();
      if (path === FACTORY_TRAY_SEND_PATH) {
        request = JSON.parse(String(init?.body)) as TraySendRequest;
        return sidecar.send(request);
      }
      if (path === trayDeliveryPath('ts_1')) return sidecar.deliver(JSON.parse(String(init?.body)) as TrayDelivery);
      return json(404, {});
    }) as typeof fetch,
    sidecar: () => ({ origin: 'http://127.0.0.1:47311', headers: {}, generation: 'gen-1' }),
    terminal: () => terminal,
    readAgent: async () => null,
    typingTurns: createTypingTurns(),
    clock,
    wallClock: () => new Date(clock.now()),
    queue: { waiting: () => null, fence: () => ({ scope: null, switches: 0, ends: 0 }), join: () => {} },
  }).send;
  const outcome = await send({
    pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }],
    sendAnyway: replay.send_anyway ?? false, ...(replay.send_anyway && { confirmedSessionId: SESSION }),
  });
  if (outcome.kind === 'anton') throw new Error('A hosted terminal replay received an Anton handoff');
  if (after?.key_screens) terminal.recordedKey(after.key_screens);
  const written = sidecar.deliveries.find((delivery) => delivery.result === 'written');
  let lastEnter = written?.entered_at ? Date.parse(written.entered_at) : clock.now();
  let lastKey = lastEnter;
  for (const chunk of after?.chunks ?? []) {
    if ('edit' in chunk) {
      sidecar.answerByEdit();
      continue;
    }
    if ('back_to_tray' in chunk) {
      sidecar.takeBackByUser();
      continue;
    }
    /* The prompt's hook reaches the sidecar a chunk's time after the step
       before it. */
    if ('prompt' in chunk) {
      clock.moveTo(clock.now() + CHUNK_MS);
      sidecar.readSend('after_key' in chunk ? lastKey + 1 : lastEnter, clock.now());
      await terminal.send({ hook: PROMPT_HOOK });
      if ('after_key' in chunk) continue;
    }
    for (const counted of chunksOf(chunk)) {
      if (!('shows' in counted)) clock.moveTo(clock.now() + CHUNK_MS);
      if ('user' in counted && counted.user.includes(KEYS.Enter)) lastEnter = clock.now();
      if ('user' in counted && mayTakeBack(counted.user)) lastKey = clock.now();
      await terminal.send(counted);
      if ('user' in counted) await settle();
    }
  }
  /* A take-back report posts once the key's box reads settle. */
  await settle();
  return { outcome, terminal, sidecar, request };
}

/* The prompts the fake sidecar lists for the chunks before a send. */
function listed(chunks: readonly ReplayChunk[], working: boolean, screenTurn: TrayScreenTurn | null = null): TrayPrompt[] {
  const before = beforeTheSend(chunks);
  return recentPrompts(before, sidecarTurns(before, working, screenTurn));
}

describe('the replay\'s fake sidecar', () => {
  /* Each listed prompt's queued flag and drained_at in ms from the case's
     start, newest first. */
  const queue = (chunks: ReplayChunk[], working: boolean, screenTurn: TrayScreenTurn | null = null) => listed(chunks, working, screenTurn)
    .map((prompt) => [prompt.queued, prompt.drained_at && Date.parse(prompt.drained_at) - START_MS]);
  /* A prompt the user submits with the prompt_id its hook carries. */
  const submit = (text: string, id?: string): ReplayChunk[] => [{ keys: text }, { key: 'Enter' }, id ? { prompt: text, id } : { prompt: text }];

  it('lists the prompts whose hooks came before the send, newest first, at most TRAY_RECENT_PROMPTS', () => {
    const many = Array.from({ length: TRAY_RECENT_PROMPTS + 2 }, (_, index): ReplayChunk[] => [
      { keys: `p${index}` }, { key: 'Enter' }, { prompt: `p${index}` },
    ]).flat();
    const all = listed(many, false);
    expect(all).toHaveLength(TRAY_RECENT_PROMPTS);
    expect(all[0].digest).toBe(promptDigest(`p${TRAY_RECENT_PROMPTS + 1}`));
    expect(all.map((prompt) => prompt.at)).toEqual(all.map((prompt) => prompt.at).sort().reverse());

    const late: ReplayChunk[] = [{ keys: 'go' }, { key: 'Enter' }, { prompt: 'go', late_ms: SEND_AFTER_MS + 1 }];
    expect(listed(late, false)).toEqual([]);
    expect(beforeTheSend(late).chunks.map(({ chunk }) => chunk)).not.toContainEqual({ hook: PROMPT_HOOK });
    const inTime = beforeTheSend([{ keys: 'go' }, { key: 'Enter' }, { prompt: 'go', late_ms: SEND_AFTER_MS }]);
    expect(recentPrompts(inTime, sidecarTurns(inTime, false))).toEqual([
      { at: new Date(inTime.sendAt).toISOString(), digest: promptDigest('go'), queued: false, drained_at: null },
    ]);
  });

  it('marks a prompt queued when it came while a turn was open, and drained at the first turn end after it', () => {
    const queued = submit('use pnpm');
    /* The prompt reaches the sidecar at 9 chunks and HOOK_MS, and the turn end
       a chunk after the Enter. */
    expect(queue(queued, true)).toEqual([[true, null]]);
    expect(queue(queued, false)).toEqual([[false, null]]);
    expect(queue([...queued, { hook: 'Stop' }], true)).toEqual([[true, 10 * CHUNK_MS]]);
    expect(queue([...queued, { hook: 'StopFailure' }, { hook: 'Stop' }], true)).toEqual([[true, 10 * CHUNK_MS]]);
    expect(queue([...queued, { hook: 'Interrupt', source: 'user', reason: 'stop', via: 'terminal' }], true)).toEqual([[true, 10 * CHUNK_MS]]);
    expect(queue([...queued, { hook: 'Stop', agent: 'a1' }], true)).toEqual([[true, null]]);
    expect(queue([...queued, { hook: 'PostToolUse' }], true)).toEqual([[true, null]]);
    /* A Stop before the first prompt ends the turn open from the start, so the
       first prompt starts its own turn and the second waits under it. */
    expect(queue([{ hook: 'Stop' }, ...queued, ...submit('go on')], true)).toEqual([[true, null], [false, null]]);
    /* A turn end that drains a queued prompt no tool step folded starts the
       drained turn, so a prompt after it waits under that turn (S1). */
    expect(queue([...queued, { hook: 'Stop' }, ...submit('go on')], true)).toEqual([[true, null], [true, 10 * CHUNK_MS]]);
    /* The drained turn ends at the next turn end, so a prompt after that
       starts its own. */
    expect(queue([...queued, { hook: 'Stop' }, { hook: 'Stop' }, ...submit('go on')], true))
      .toEqual([[false, null], [true, 10 * CHUNK_MS]]);
    /* A main-agent tool step folds the queued prompt into the running turn,
       so the turn end drains nothing and a prompt after it starts its own. */
    expect(queue([...queued, { hook: 'PostToolUse' }, { hook: 'Stop' }, ...submit('go on')], true))
      .toEqual([[false, null], [true, 11 * CHUNK_MS]]);
    expect(queue([...queued, { hook: 'PostToolUseFailure' }, { hook: 'Stop' }, ...submit('go on')], true))
      .toEqual([[false, null], [true, 11 * CHUNK_MS]]);
    /* A subagent's or a teammate's tool step folds nothing. */
    expect(queue([...queued, { hook: 'PostToolUse', agent: 'a1' }, { hook: 'Stop' }, ...submit('go on')], true))
      .toEqual([[true, null], [true, 11 * CHUNK_MS]]);
  });

  it('queues an orphan, a prompt with an earlier id while no turn runs, and drains it as the sidecar does', () => {
    /* Each key is a chunk: the first prompt runs and its Stop ends it at 7
       chunks; the second carries its id with no turn running, and the end
       after it comes at 15 chunks. */
    const orphan = [...submit('first', 'p1'), { hook: 'Stop', id: 'p1' }, ...submit('second', 'p1')] satisfies ReplayChunk[];
    expect(queue(orphan, false)).toEqual([[true, null], [false, null]]);
    /* The end of the lead turn it queued under carries its own id and drains
       it into the drained turn, which runs on, so the next prompt queues. */
    expect(queue([...orphan, { hook: 'Stop', id: 'p1' }, ...submit('third', 'p2')], false))
      .toEqual([[true, null], [true, 15 * CHUNK_MS], [false, null]]);
    /* Any other end, with a new id or none, ends the drained turn that ran it
       and drains it there, so the next prompt starts its own turn. */
    for (const end of [{ hook: 'Stop', id: 'p9' }, { hook: 'Stop' }] satisfies ReplayChunk[]) {
      expect(queue([...orphan, end, ...submit('third', 'p2')], false))
        .toEqual([[false, null], [true, 15 * CHUNK_MS], [false, null]]);
    }
    /* A new-id prompt queued while the orphan waits shares its drained turn
       and queues under it. */
    expect(queue([...orphan, ...submit('third', 'p5')], false)).toEqual([[true, null], [true, null], [false, null]]);
  });

  it('ends the drained turn at an end with a new id while a prompt is queued, as Ctrl+X Ctrl+S runs the queue', () => {
    /* The second prompt queues under the first, and the end after it comes
       at 14 chunks. */
    const queued = [...submit('first', 'p1'), ...submit('second', 'p1')] satisfies ReplayChunk[];
    expect(queue([...queued, { hook: 'Stop', id: 'p9' }, ...submit('third', 'p2')], false))
      .toEqual([[false, null], [true, 14 * CHUNK_MS], [false, null]]);
    /* The running turn's own end drains it instead, and the drained turn
       runs on. */
    expect(queue([...queued, { hook: 'Stop', id: 'p1' }, ...submit('third', 'p2')], false))
      .toEqual([[true, null], [true, 14 * CHUNK_MS], [false, null]]);
  });

  it('ends a drained turn or an orphan with no hook of its own as a phantom when the screen reads idle', () => {
    const drained = [...submit('use pnpm'), { hook: 'Stop' }] satisfies ReplayChunk[];
    /* The send comes SEND_AFTER_MS after the Stop, so a wait puts the drained
       turn's opening past the margin. */
    const late = [...drained, { wait: TRAY_DRAIN_MARGIN_SECONDS * 1_000 }] satisfies ReplayChunk[];
    expect(queue(late, true, 'idle')).toEqual([[true, 10 * CHUNK_MS]]);
    expect(sidecarTurns(beforeTheSend(late), true, 'idle').working()).toBe(false);
    for (const kept of [
      sidecarTurns(beforeTheSend(late), true, 'working'),
      sidecarTurns(beforeTheSend(late), true, null),
      sidecarTurns(beforeTheSend(drained), true, 'idle'),
      sidecarTurns(beforeTheSend([...drained, { hook: 'PostToolUse' }, { wait: TRAY_DRAIN_MARGIN_SECONDS * 1_000 }]), true, 'idle'),
      sidecarTurns(beforeTheSend([...submit('mine'), { wait: TRAY_DRAIN_MARGIN_SECONDS * 1_000 }]), false, 'idle'),
    ]) expect(kept.working()).toBe(true);
    /* An orphan's queue drains at the phantom end. */
    const orphan = [...submit('first', 'p1'), { hook: 'Stop', id: 'p1' }, ...submit('second', 'p1'), { wait: TRAY_DRAIN_MARGIN_SECONDS * 1_000 }] satisfies ReplayChunk[];
    const before = beforeTheSend(orphan);
    expect(listed(orphan, false, 'idle')[0]).toMatchObject({ queued: true, drained_at: new Date(before.sendAt).toISOString() });
  });

  it('answers the send idle once a phantom ended the turn the case reads as working', async () => {
    const replay: ReplayCase = {
      id: 'T', expect: 'free', group: 'working', note: '', harness: 'claude_code',
      before: [...submit('use pnpm'), { hook: 'Stop' }, { wait: TRAY_DRAIN_MARGIN_SECONDS * 1_000 }],
      sidecar: { answer: 'to_type', writer_state: 'working' },
    };
    const request = (screen: TraySendRequest['screen']): TraySendRequest => ({
      page_id: 'pg_1', to: 'writer', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], screen,
    });
    const read = async (turn: TrayScreenTurn, session = SESSION) => {
      const sidecar = new FakeSidecar(replay, beforeTheSend(replay.before));
      return ((await sidecar.send(request({ session_id: session, turn })).json()) as TraySendAnswer).writer_state;
    };
    await expect(read('idle')).resolves.toBe('idle');
    await expect(read('working')).resolves.toBe('working');
    await expect(read('idle', '3b2f6a9e-1c44-4d5e-9e8a-000000000002')).resolves.toBe('working');
  });

  /* A fake sidecar that answered a send to type and took Cowork's Enter at
     START_MS. */
  const typedSend = (writer_state: 'idle' | 'working'): FakeSidecar => {
    const sidecar = new FakeSidecar({
      id: 'T', expect: 'free', group: 'working', note: '', harness: 'claude_code', before: [], sidecar: { answer: 'to_type', writer_state },
    }, beforeTheSend([]));
    sidecar.send({ page_id: 'pg_1', to: 'writer', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], screen: null });
    sidecar.deliver({ result: 'written', reason: null, at: null, entered_at: new Date(START_MS).toISOString(), evidence: null });
    return sidecar;
  };
  /* A take-back report of a key `ms` after Cowork's Enter. */
  const keyAt = (ms: number, evidence: TrayTakeBackEvidence | null): TrayDelivery => ({
    result: 'taken_back', reason: null, at: new Date(START_MS + ms).toISOString(), entered_at: null, evidence,
  });
  const answer = async (sidecar: FakeSidecar, delivery: TrayDelivery) => sidecar.deliver(delivery).json();

  it("answers a take-back key as the sidecar does for a send no prompt holds: returned while the writer works, as it stands for an idle writer", async () => {
    await expect(answer(typedSend('working'), keyAt(300, null))).resolves.toEqual({ state: 'returned', reason: 'taken_back', closed: false });
    await expect(answer(typedSend('idle'), keyAt(300, null))).resolves.toEqual({ state: 'typed', reason: null, closed: false });
    await expect(answer(typedSend('idle'), { result: 'queued', reason: 'unsent_text', at: null, entered_at: null, evidence: null }))
      .resolves.toEqual({ state: 'returned', reason: 'unsent_text', closed: true });
    /* The idle writer's key is kept, and returns the send when the prompt
       that holds it lands after the key. */
    const kept = typedSend('idle');
    await answer(kept, keyAt(300, null));
    kept.readSend(START_MS, START_MS + 400);
    expect(kept.state).toBe('returned');
  });

  it('returns an answered send only for restored evidence, and no send for a key before the hook of the prompt that read it started', async () => {
    for (const [evidence, state] of [['fresh', 'answered'], ['queued', 'answered'], ['restored', 'returned']] as const) {
      const sidecar = typedSend('idle');
      sidecar.readSend(START_MS, START_MS + 100);
      sidecar.answerByEdit();
      expect(sidecar.state).toBe('answered');
      await expect(answer(sidecar, keyAt(500, evidence)), evidence).resolves.toMatchObject({ state });
      expect(sidecar.ended, evidence).toBe(evidence === 'restored' ? 'turn' : null);
    }
    const resubmitted = typedSend('idle');
    resubmitted.readSend(START_MS + 600, START_MS + 700);
    await expect(answer(resubmitted, keyAt(500, 'fresh'))).resolves.toEqual({ state: 'read', reason: null, closed: false });
    await expect(answer(resubmitted, keyAt(800, 'fresh'))).resolves.toEqual({ state: 'returned', reason: 'taken_back', closed: false });
    expect(resubmitted.ended).toBe('turn');
  });

  it("moves a returned send's take-back time to a later draw, so a prompt whose hook started between the two never reads it (S30)", async () => {
    for (const evidence of ['restored', 'stopped'] as const) {
      const sidecar = typedSend('idle');
      await answer(sidecar, keyAt(300, 'fresh'));
      await expect(answer(sidecar, keyAt(600, evidence)), evidence).resolves.toEqual({ state: 'returned', reason: 'taken_back', closed: false });
      sidecar.readSend(START_MS + 450, START_MS + 700);
      expect(sidecar.state, evidence).toBe('returned');
    }
    /* With no later draw, that prompt reads the returned send again. */
    const undrawn = typedSend('idle');
    await answer(undrawn, keyAt(300, 'fresh'));
    undrawn.readSend(START_MS + 450, START_MS + 700);
    expect(undrawn.state).toBe('read');
  });

  it("returns a send the user's hook stopped with stopped_by_hook, from any open state", async () => {
    const sidecar = typedSend('idle');
    sidecar.readSend(START_MS, START_MS + 100);
    sidecar.answerByEdit();
    await expect(answer(sidecar, keyAt(500, 'stopped'))).resolves.toEqual({ state: 'returned', reason: 'stopped_by_hook', closed: false });
    expect(sidecar.ended).toBe('turn');
  });

  it('closes a send for good at Back to tray: no later report or prompt changes it (C14)', async () => {
    const sidecar = typedSend('idle');
    sidecar.readSend(START_MS, START_MS + 100);
    sidecar.takeBackByUser();
    await expect(answer(sidecar, keyAt(500, 'restored'))).resolves.toEqual({ state: 'returned', reason: 'taken_back_by_user', closed: true });
    sidecar.readSend(START_MS + 600, START_MS + 700);
    expect(sidecar.state).toBe('returned');
  });

  it('keeps a returned send for a prompt whose hook started before the key, and reads it for one that started at or after', async () => {
    const late = typedSend('idle');
    await answer(late, keyAt(300, 'fresh'));
    late.readSend(START_MS, START_MS + 400);
    expect([late.state, late.ended]).toEqual(['returned', 'turn']);
    const queued = typedSend('working');
    await answer(queued, keyAt(300, 'restored'));
    queued.readSend(START_MS, START_MS + 400);
    expect([queued.state, queued.ended]).toEqual(['returned', null]);
    const noEvidence = typedSend('working');
    await answer(noEvidence, keyAt(300, null));
    noEvidence.readSend(START_MS, START_MS + 400);
    expect([noEvidence.state, noEvidence.ended]).toEqual(['returned', null]);
    for (const started of [300, 350]) {
      const again = typedSend('idle');
      await answer(again, keyAt(300, 'fresh'));
      again.readSend(START_MS + started, START_MS + 400);
      expect([again.state, again.ended], String(started)).toEqual(['read', null]);
    }
  });

  it('says asked only for an ask opened after the latest prompt and answered in the tab', () => {
    const asked = (chunks: ReplayChunk[]) => askedSincePrompt(beforeTheSend(chunks));
    expect(asked([{ hook: 'PermissionRequest' }, { text: '1' }, { hook: 'PostToolUse' }])).toBe(true);
    expect(asked([{ hook: 'Notification', notification: 'permission_prompt' }, { text: '1' }, { hook: 'Stop' }])).toBe(true);
    expect(asked([{ hook: 'PermissionRequest' }, { key: 'Esc' }, { hook: 'Interrupt', source: 'user', reason: 'permission_denied', via: 'terminal' }])).toBe(true);
    expect(asked([{ hook: 'PermissionRequest' }, { text: '1' }])).toBe(false);
    expect(asked([{ hook: 'PermissionRequest' }, { hook: 'SessionEnd' }, { hook: 'Stop' }])).toBe(false);
    expect(asked([{ hook: 'Notification', notification: 'idle_prompt' }, { hook: 'Stop' }])).toBe(false);
    expect(asked([
      { hook: 'PermissionRequest' }, { hook: 'PostToolUse' }, { keys: 'go' }, { key: 'Enter' }, { prompt: 'go' },
    ])).toBe(false);
  });

  it('reads a scripted prompt id and a recorded screen', () => {
    expect(isChunk({ hook: 'Stop', final: true })).toBe(false);
    expect(isChunk({ shows: 'tb-text-before-esc' })).toBe(true);
    expect(isChunk({ shows: 'no-such-screen' })).toBe(false);
    expect(isChunk({ hook: 'Stop', id: 'p1' })).toBe(true);
    expect(isChunk({ prompt: 'go', id: 'p1', late_ms: 10 })).toBe(true);
    expect(isChunk({ prompt: 'go', id: '' })).toBe(false);
    expect(isChunk({ prompt: 'go', other: 'x' })).toBe(false);
    expect(chunksOf({ shows: 'tb-text-before-esc' })).toEqual([{ shows: 'tb-text-before-esc' }]);
    expect(beforeTheSend([{ key: 'Esc' }, { shows: 'tb-text-before-esc' }, { key: 'Esc' }]).chunks.map(({ at }) => at - START_MS))
      .toEqual([CHUNK_MS, CHUNK_MS, 2 * CHUNK_MS]);
  });
});

/* Where a take-back case's message and screens come from: a recorded state,
   whose message Cowork typed and whose screen the tab shows right before
   `key` (none with `unread`, as when that read failed), or round 10's
   recorded key, whose message Cowork typed and whose screens the tab shows
   right before the key and every 100 ms after it. */
type TakeBackSource =
  | { readonly state: string; readonly key: KeyName; readonly unread?: true }
  | { readonly recorded: string };

/* What comes after Cowork's Enter, in order: the message's prompt hook
   reaching the sidecar (`prompt`), or one whose hook started right after
   the key (`prompt_after_key`), an outside edit that answers the read send
   (`edit`), the key with the screen right before it (`key`), the user's
   Enter that submits the message the key put back (`resubmit`), and the
   user's Back to tray (`back_to_tray`). */
/* `resubmit_key` is the user's Enter on the restored message and the case's
   key again, in one chunk, as the renderer joins keys while a write is in
   flight. */
type TakeBackStep = 'prompt' | 'prompt_after_key' | 'edit' | 'key' | 'resubmit' | 'resubmit_key' | 'back_to_tray';

/* A key the user presses after a send's Enter. The sender posts taken_back
   with the evidence its reads give (`evidence`, one entry a report), and
   the fake sidecar answers as tray.py's _take_back and tray_joins.py's
   _read do. */
interface TakeBackCase {
  readonly id: string;
  readonly note: string;
  readonly writer_state: 'idle' | 'working';
  readonly source: TakeBackSource;
  readonly steps: readonly TakeBackStep[];
  readonly orphan?: boolean;
  readonly evidence: readonly (TrayTakeBackEvidence | null)[];
  readonly state: FakeSendState;
  readonly ended?: FakeSidecar['ended'];
  /* Whether desktop main still watches the send at the end; true unless
     given. */
  readonly watched?: boolean;
}

const TAKE_BACK_CASES: readonly TakeBackCase[] = [
  {
    id: 'TB1', note: "Esc on a read send's turn that showed nothing puts the prompt back, and the sidecar ends the turn (S2's restore)",
    writer_state: 'idle', source: { state: 'tb-fresh-before-esc', key: 'Esc' }, steps: ['prompt', 'key'],
    evidence: ['fresh'], state: 'returned', ended: 'turn',
  },
  {
    id: 'TB2', note: 'Esc on a drained prompt that showed nothing, whose turn is an orphan the sidecar opened: the take-back closes the orphan',
    writer_state: 'idle', source: { state: 'tbq-drained-before-esc', key: 'Esc' }, steps: ['prompt', 'key'], orphan: true,
    evidence: ['fresh'], state: 'returned', ended: 'orphan',
  },
  {
    id: 'TB3', note: "Ctrl+C on a read send's turn that showed nothing",
    writer_state: 'idle', source: { state: 'tb-ctrlc-before', key: 'Ctrl+C' }, steps: ['prompt', 'key'],
    evidence: ['fresh'], state: 'returned', ended: 'turn',
  },
  {
    id: 'TB4', note: 'Esc during a slow prompt hook, whose prompt lands after the key with the hook started at Cowork\'s Enter: '
      + 'the evidence returns the typed send, and the prompt ends its own turn as it lands',
    writer_state: 'idle', source: { state: 'tb-slowhook-before-esc', key: 'Esc' }, steps: ['key', 'prompt'],
    evidence: ['fresh'], state: 'returned', ended: 'turn',
  },
  {
    id: 'TB4b', note: 'Esc during a slow prompt hook, then the user\'s Enter submits the message again: '
      + 'that prompt\'s hook started after the key, so it reads the returned send again',
    writer_state: 'idle', source: { state: 'tb-slowhook-before-esc', key: 'Esc' }, steps: ['key', 'resubmit', 'prompt'],
    evidence: ['fresh'], state: 'read', ended: null,
  },
  {
    id: 'TB4c', note: 'The resubmit loop end to end: Esc during the slow hook, the user\'s Enter on the message it put back, Esc again '
      + 'during that submit\'s hook, and Enter again, whose prompt reads the returned send: each Esc reports fresh evidence',
    writer_state: 'idle', source: { state: 'tb-slowhook-before-esc', key: 'Esc' }, steps: ['key', 'resubmit', 'key', 'resubmit', 'prompt'],
    evidence: ['fresh', 'fresh'], state: 'read', ended: null,
  },
  {
    id: 'TB4d', note: 'The resubmit loop with the user\'s Enter and the next Esc merged in one chunk, then Enter again: '
      + 'the counter reads the merged chunk\'s Esc as a take-back key, so both Escs report fresh evidence',
    writer_state: 'idle', source: { state: 'tb-slowhook-before-esc', key: 'Esc' }, steps: ['key', 'resubmit_key', 'resubmit', 'prompt'],
    evidence: ['fresh', 'fresh'], state: 'read', ended: null,
  },
  {
    id: 'TB5', note: 'Esc once the turn streamed text, which leaves the input empty: a report with no evidence, which leaves the read send',
    writer_state: 'idle', source: { state: 'tb-text-before-esc', key: 'Esc' }, steps: ['prompt', 'key'],
    evidence: [null], state: 'read', ended: null,
  },
  {
    id: 'TB6', note: "Esc once the turn's tool row showed: a report with no evidence, which leaves the read send",
    writer_state: 'idle', source: { state: 'tb-tool-before-esc', key: 'Esc' }, steps: ['prompt', 'key'],
    evidence: [null], state: 'read', ended: null,
  },
  {
    id: 'TB7', note: 'Up on a tray-shaped message Claude Code queued under a slow Stop hook puts it back in the box: '
      + 'the key\'s queued evidence returns it, and the restore the watch sees still reports and moves its take-back time (S30)',
    writer_state: 'working', source: { recorded: 'r10-120x32-3-upstop' }, steps: ['prompt', 'key'],
    evidence: ['queued', 'restored'], state: 'returned', ended: null,
  },
  {
    id: 'TB8', note: 'Esc on the queued message, which Claude Code then runs as a turn of its own: the counter reads the Esc as `other`, '
      + 'and its reads never find the message back, so no report, and the send waits next_step for its queue to drain',
    writer_state: 'working', source: { state: 'tbq-queued-before-esc', key: 'Esc' }, steps: ['prompt', 'key'],
    evidence: [], state: 'next_step', ended: null,
  },
  {
    id: 'TB9', note: "Esc right after the Enter on a screen that couldn't be read: a report with no evidence, which leaves an idle writer's typed send",
    writer_state: 'idle', source: { state: 'tb-fresh-before-esc', key: 'Esc', unread: true }, steps: ['key'],
    evidence: [null], state: 'typed', ended: null,
  },
  {
    id: 'TB9b', note: "Esc right after the Enter on a screen that couldn't be read, before the prompt's hook lands: "
      + 'the sidecar keeps the key, and the prompt\'s read returns the send',
    writer_state: 'idle', source: { state: 'tb-fresh-before-esc', key: 'Esc', unread: true }, steps: ['key', 'prompt'],
    evidence: [null], state: 'returned', ended: null,
  },
  {
    id: 'TB10', note: 'Ctrl+C that put a tray-shaped message back in the box of a send an outside edit had answered: '
      + 'the key reports with no evidence, which leaves it answered, then the restore the watch sees returns it and ends its reading turn',
    writer_state: 'idle', source: { recorded: 'r10-120x32-1-ctrlc' }, steps: ['prompt', 'edit', 'key'],
    evidence: [null, 'restored'], state: 'returned', ended: 'turn',
  },
  {
    id: 'TB12', note: 'Esc in the same write as the Enter, before the prompt\'s hook started: the fresh key report returns the send, '
      + 'the restore the watch draws later still reports and moves its take-back time (S30), so the prompt whose hook started '
      + 'after the key and before the draw is the one the key put back: it never reads the send, and its turn ends as it lands (D40)',
    writer_state: 'idle', source: { recorded: 'r10-120x32-1-hookesc' }, steps: ['key', 'prompt_after_key'],
    evidence: ['fresh', 'restored'], state: 'returned', ended: 'turn',
  },
  {
    id: 'TB13', note: 'Back to tray in the window closes the send for good: the next report answers it closed, '
      + 'and desktop main ends the watch (C14)',
    writer_state: 'idle', source: { recorded: 'r10-120x32-3-hookesc' }, steps: ['prompt', 'back_to_tray', 'key'],
    evidence: ['fresh', 'restored'], state: 'returned', ended: null, watched: false,
  },
  {
    id: 'TB11', note: 'Esc on a send an outside edit had answered, whose turn showed nothing: fresh evidence leaves it answered',
    writer_state: 'idle', source: { state: 'tb-fresh-before-esc', key: 'Esc' }, steps: ['prompt', 'edit', 'key'],
    evidence: ['fresh'], state: 'answered', ended: null,
  },
];

/* Round 10's recorded take-back keys, and the key each names. */
const RECORDED_KEYS: ReadonlyMap<string, TakeBackKeyScreens> = new Map((await takeBackKeyScreens()).map((key) => [key.label, key]));
const RECORDED_KEY_NAMES: Readonly<Record<TakeBackKeyName, KeyName>> = { esc: 'Esc', ctrl_c: 'Ctrl+C', up: 'Up', ctrl_p: 'Ctrl+P' };

/* A take-back case's message as Cowork's parts, its key, the recorded state
   the tab shows right before the key, and a recorded key's screens. */
interface TakeBackSetup {
  readonly parts: readonly TrayPart[];
  readonly key: KeyName;
  readonly shows: string | null;
  readonly screens?: KeyScreens;
}

async function takeBackSetup(source: TakeBackSource): Promise<TakeBackSetup> {
  if ('recorded' in source) {
    const recorded = RECORDED_KEYS.get(source.recorded);
    if (!recorded) throw new Error(`no recorded take-back key ${source.recorded}`);
    return {
      parts: recorded.message, key: RECORDED_KEY_NAMES[recorded.key], shows: null,
      screens: { before: recorded.before, after: recorded.after },
    };
  }
  const { message } = await fixtureScreen(source.state);
  if (!message) throw new Error(`the recorded state ${source.state} names no message`);
  return { parts: message, key: source.key, shows: source.unread ? null : source.state };
}

/* The message's own prompt hook, which play() reads as the sidecar's read of
   the send. */
const MESSAGE_PROMPT: ReplayChunk = { prompt: 'the send\'s message' };

describe('a take-back key after the send', () => {
  it.each(TAKE_BACK_CASES.map((replay) => [`${replay.id}: ${replay.note}`, replay] as const))('%s', async (_name, tb) => {
    const setup = await takeBackSetup(tb.source);
    const replay: ReplayCase = {
      id: tb.id, expect: 'free', group: 'working', note: tb.note, harness: 'claude_code', before: [],
      sidecar: { answer: 'to_type', writer_state: tb.writer_state }, parts: setup.parts,
    };
    const chunks = tb.steps.flatMap((step): AfterStep[] => {
      if (step === 'prompt') return [MESSAGE_PROMPT];
      if (step === 'prompt_after_key') return [{ ...MESSAGE_PROMPT, after_key: true }];
      if (step === 'edit') return [{ edit: 'answered' }];
      if (step === 'resubmit') return [{ key: 'Enter' }];
      if (step === 'resubmit_key') return [{ joined: [{ key: 'Enter' }, { key: setup.key }] }];
      if (step === 'back_to_tray') return [{ back_to_tray: true }];
      return setup.shows ? [{ shows: setup.shows }, { key: setup.key }] : [{ key: setup.key }];
    });
    const { outcome, sidecar, terminal } = await play(replay, { chunks, orphan: tb.orphan, key_screens: setup.screens });
    expect(outcome).toMatchObject({ kind: 'typed' });
    const reports = sidecar.deliveries.filter((delivery) => delivery.result === 'taken_back');
    expect(reports.map((delivery) => delivery.evidence)).toEqual(tb.evidence);
    expect(sidecar.state).toBe(tb.state);
    expect(sidecar.ended).toBe(tb.ended ?? null);
    expect(terminal.watching.has('ts_1')).toBe(tb.watched ?? true);
  });
});

function isHoldReason(reason: unknown): boolean {
  return (TRAY_HOLD_REASONS as readonly unknown[]).includes(reason);
}

/* How the window hears of a held send: a hold reason before Cowork's first
   key queues it, and any other reason, or a hold after that key, returns
   it. */
function heldKind(reason: TrayReason | undefined, terminal: { readonly written: readonly string[] }): 'queued' | 'returned' {
  return terminal.written.length === 0 && isHoldReason(reason) ? 'queued' : 'returned';
}

/* A send the replay held rather than typed. */
function isHeld(outcome: TraySendOutcome): boolean {
  return outcome.kind === 'returned' || outcome.kind === 'queued';
}

const TABLES = [
  {
    name: 'the tray send both-ways replay', cases: loadTable('cases', GROUPS, 4),
    ruleFalseHolds: RULE_FALSE_HOLDS, ruleHoldReasons: {},
  },
  {
    name: 'the prompt states both-ways replay', cases: loadTable('prompt_cases', PROMPT_GROUPS, null),
    ruleFalseHolds: PROMPT_RULE_FALSE_HOLDS, ruleHoldReasons: PROMPT_RULE_HOLD_REASONS,
  },
] as const;

for (const { name, cases, ruleFalseHolds, ruleHoldReasons } of TABLES) {
  const ruleHold = (replay: ReplayCase): RuleReason | undefined => (ruleFalseHolds as Record<string, RuleReason>)[replay.id];
  const holdReason = (replay: ReplayCase): TrayReason | undefined =>
    (ruleHoldReasons as Record<string, RuleReason>)[replay.id]?.reason ?? replay.reason;
  describe(name, () => {
    it('names only its own cases in its rule tables', () => {
      for (const id of Object.keys(ruleFalseHolds)) expect(cases.find((replay) => replay.id === id)?.expect, id).toBe('free');
      for (const id of Object.keys(ruleHoldReasons)) expect(cases.find((replay) => replay.id === id)?.expect, id).toBe('hold');
    });

    it.each(cases.filter((replay) => replay.expect === 'hold').map((replay) => [`${replay.id} ${replay.group}: ${replay.note}`, replay] as const))(
      'holds %s',
      async (_name, replay) => {
        const { outcome, terminal } = await play(replay);
        const reason = holdReason(replay);
        expect(outcome).toMatchObject({ kind: heldKind(reason, terminal), reason });
        expect(outcome.kind === 'returned' || outcome.kind === 'queued' ? outcome.detail : undefined).toBe(replay.detail);
        if (replay.during) expect(terminal.written).not.toContain(KEYS.Enter);
        else expect(terminal.written).toEqual([]);
      },
    );

    it.each(cases.filter((replay) => replay.expect === 'free').map((replay) => [`${replay.id} ${replay.group}: ${replay.note}`, replay] as const))(
      'types %s',
      async (_name, replay) => {
        const { outcome, terminal, sidecar, request } = await play(replay);
        const mode = replay.editor_mode ?? 'normal';
        const { before: screen } = await screensFor(replay);
        const rule = ruleHold(replay);
        if (rule) {
          expect(outcome).toMatchObject({ kind: heldKind(rule.reason, terminal), reason: rule.reason });
          return;
        }
        expect(outcome).toMatchObject({ kind: 'typed', state: sidecar.writerState === 'working' ? 'next_step' : 'typed' });
        const turn = replay.harness === 'claude_code' ? readScreenTurn(screen, mode) : readCodexTurn(screen);
        expect(request?.screen).toEqual(turn && { session_id: SESSION, turn });
        expect(terminal.written.at(-1)).toBe(KEYS.Enter);
        for (const write of terminal.written.filter((data) => data.startsWith(PASTE_START))) {
          expect(write.split('\x1b')).toHaveLength(3);
          expect(write.endsWith(PASTE_END)).toBe(true);
        }
      },
    );

    /* Plays each free case itself, so it holds on its own under -t or a
       shard. The rate over all sends counts the table's must-hold cases,
       a mix the test chose and no user meets, so the rate over its free
       sends, what a send that should type pays, prints beside it. */
    it('prints the false holds per 100 sends and per 100 free sends', async () => {
      const free = cases.filter((replay) => replay.expect === 'free');
      const falseHolds: string[] = [];
      for (const replay of free) if (isHeld((await play(replay)).outcome)) falseHolds.push(replay.id);
      const per100 = (falseHolds.length * 100) / cases.length;
      const perFree100 = (falseHolds.length * 100) / free.length;
      console.log(`${name}: ${cases.length} sends, ${falseHolds.length} false holds of ${free.length} free sends `
        + `(${per100.toFixed(1)} per 100 sends, ${perFree100.toFixed(1)} per 100 free sends): ${falseHolds.join(', ') || 'none'}`);
      expect(falseHolds).toEqual(free.filter((replay) => ruleHold(replay)).map((replay) => replay.id));
    }, 60_000);
  });
}
