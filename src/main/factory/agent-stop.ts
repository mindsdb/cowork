import { diagnostic } from '../../shared/diagnostics';
import {
  STOP_ALL_NOW_PATH, STOP_HARNESSES, STOP_HOWS, STOP_NOW_PATH, STOP_OBSERVATION_PATH, STOP_READY_PATH, STOP_SESSION_ID_MAX_CHARS, STOP_STEPS,
  FACTORY_COORDINATOR_LIFECYCLE_PATH, type CoordinatorLifecycleAction, WRAP_UP_TEXT, type StopAllRequest, type StopHarness, type StopHow, type StopObservation, type StopObservationOutcome,
  type StopRequest, type StopStep, type TrayPrompt, isOneOf,
} from '../../shared/factory-contract';
import { checkTypedBox, readScreenTurn, readScreenVerdict, screenOf, showsVimInsert, vimNormalBox } from './claude-screen';
import { CODEX_STOP_COMMAND } from './codex-args';
import { checkCodexComposer, codexComposerHolds, codexIdleScreen, codexTookCommand, readCodexTurn, readCodexVerdict } from './codex-screen';
import type { EndAgentResult } from '../../shared/factory-launch';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import { launchHeaders, type SidecarTarget } from './launch-client';
import type { TypingTerminal } from './launcher';
import { ownWordsIn } from './terminal-hold';
import type { EditorMode, NotClearCause, SendContext } from './redirects';
import {
  clearOnceBoxShows, clearCoworkWordsNow, readRecentPrompts, recentPromptsOf, type TurnSlot, type TypingTurns,
} from './tray-send';
import {
  typeMessage, type ScreenAnswer, type TerminalWriteReceipt, type TypingClock, type TypingHarness, type TypingStep, type WrittenPart,
} from './terminal-typing';

interface StopCommand {
  session_id: string;
  attempt_id: string;
  harness: StopHarness;
  how: StopHow;
  /* A wrap-up's step: "interrupt" sends Stop's key to its running turn, and
     "note" types WRAP_UP_TEXT once after it. A wrap-up with none is a note.
     A Stop has none. */
  step?: StopStep | null;
  turn_index: number | null;
  harness_session_id: string | null;
  engine_turn_id: string | null;
  force: boolean;
  /* A Claude Code wrap-up's prompt context, as a tray send's answer carries it: a dialog answered in the tab since
     the latest prompt, and the writer's recent prompts, so neither reads as the user's draft in the box. */
  asked_since_prompt: boolean;
  recent_prompts: TrayPrompt[];
}

/* What a receipt names of the stop it is for. */
type StopIdentity = Pick<StopCommand, 'session_id' | 'attempt_id' | 'step'>;

interface StopWatch extends StopCommand {
  sent_at: string;
  force_offered: boolean;
}

/** A closed work item's grant to park this particular stopped writer for checkout cleanup. */
export interface CleanupHolder {
  session_id: string;
  work_item_id: string;
  launch_seq: number;
  stopped_since: string;
  harness: StopHarness;
}

/* A closed work item's agent whose end is due (cowork-server's
   work_item_close_ends.ClosingAgent). */
export interface ClosingAgent {
  session_id: string;
  work_item_id: string;
  launch_seq: number;
}

/* A Claude Code coordinator that stopped while its process runs
   (cowork-server's stop_commands.StoppedCoordinator). Its row reads Stopped
   once `process_settled` is reported for `attempt_id`. */
export interface StoppedCoordinator {
  session_id: string;
  attempt_id: string;
  launch_seq: number;
}

/* What became of a stopped coordinator's process: `ended`, `gone` when this
   app runs none for that launch, `kept` for the user's unsent text, or
   `later` when it can't end yet. */
export type StoppedProcessEnd = 'ended' | 'gone' | 'kept' | 'later';

interface StopBatch {
  commands: StopCommand[];
  cleanup_holders?: CleanupHolder[];
  ending_agents?: ClosingAgent[];
  stopped_coordinators?: StoppedCoordinator[];
  /** The session ids of deleted projects' coordinators that haven't ended (cowork-server's deleted_projects). */
  ending_coordinators?: string[];
  watches?: StopWatch[];
  pending: boolean;
}

export interface ClaudeAgentRead {
  /** Sequence, timestamp and turn identity of the completed agent-list poll. */
  seq: number;
  at: string;
  turnIndex: number | null;
  harnessSessionId: string | null;
  status: 'busy' | 'idle';
  waitingFor: string | null;
}

export type StopKeyReceipt = TerminalWriteReceipt;

/* What the prompt reader knows beyond the keys, from the stop command, as for
   a tray send. Resume, and a Pause's note after its own stop key, also set
   `screenOverKeys`, as the queue's Send now does: the user asked for the
   typing, so an empty box on screen answers for an old key, such as that stop
   key (redirects.ts). Resume alone sets `screenOverLines`, for a command the
   user sent there. `ownTexts` are prompts Cowork itself gave the agent: a stop
   before the agent answered makes Claude Code put the interrupted prompt back
   in the box, and a box that holds exactly one of these holds nothing of the
   user's. `screenIdle` types only once the agent's screen shows no turn
   running: always for a Codex tab (codexIdleScreen), which no agent list
   covers, and for the note after a Pause's own key in a Claude Code tab,
   whose agent list row also reads busy while a command the stopped turn left
   in the background runs. */
export type StopPromptContext = Pick<SendContext, 'askedSincePrompt' | 'recentPrompts' | 'screenOverKeys' | 'screenOverLines' | 'listedIdle'>
  & { readonly ownTexts?: readonly string[]; readonly screenIdle?: boolean };

/*
 * What a stop's prompt typing left in the agent's box (typeStopPrompt):
 * - `entered`: every word went in, then Enter, at `writtenAt`, or null when
 *   Enter's receipt never came;
 * - `not_typed`: none of the text sits in the box, and `draft` says the
 *   user's own input there refused the typing or stopped it. `unclear` marks
 *   a refusal where nothing showed text and Cowork couldn't tell what the
 *   prompt holds: `passing` when that ends by itself or with what the
 *   Terminal shows, as with a dialog, a recent key or one that stopped the
 *   typing, and `lasting` when only
 *   a prompt the user sends ends it, as with vim's keys (LASTING_CAUSES).
 *   `ownCommand` marks a Codex composer that holds exactly the stop command
 *   Cowork left there with no Enter (endCodexCommands), which is unsent text
 *   and not the user's;
 * - `typed_not_sent`: some of the text may sit in the box with no Enter, and
 *   pressing it back out left the box holding something.
 */
export type StopPromptResult =
  | { readonly kind: 'entered'; readonly writtenAt: string | null }
  | { readonly kind: 'not_typed'; readonly draft: boolean; readonly unclear?: 'passing' | 'lasting'; readonly ownCommand?: true }
  | { readonly kind: 'typed_not_sent' };

type PromptNotTyped = Extract<StopPromptResult, { kind: 'not_typed' }>;

export const STOP_PROMPT_NOT_TYPED: PromptNotTyped = { kind: 'not_typed', draft: false };
const STOP_PROMPT_DRAFT: PromptNotTyped = { kind: 'not_typed', draft: true };
/* The key log's causes that hold every later typing too, until a prompt the user sends. */
const LASTING_CAUSES = ['command', 'vim_keys', 'overflow'] as const satisfies readonly NotClearCause[];

/* `insert` is vim's `a`, which only a Pause's key uses (stopTurnForNote). */
export type StopKey = 'escape' | 'interrupt' | 'insert';

export interface StopTerminal {
  harness: 'claude_code' | 'codex_tab';
  /** Rechecks that the original PTY is still the current tab before writing. */
  writeKey(key: StopKey): boolean | Promise<StopKeyReceipt>;
  /** Stops the running turn for a Pause (stopTurnForNote). */
  stopTurn(): Promise<boolean | StopKeyReceipt>;
  /** The texts Cowork itself gave the agent (StopPromptContext.ownTexts). */
  readonly ownTexts: readonly string[];
  /** Waits until the terminal's last key had time to show on its screen, while `wanted` answers true
      (terminal-hold.ts's waitOutLastKey). */
  waitOutLastKey(wanted: () => boolean): Promise<void>;
  /** Types `text` as the user's input, then Enter (typeStopPrompt). */
  typePrompt(text: string, prompt: StopPromptContext): Promise<StopPromptResult>;
  /** Ends the commands a Codex tab's stopped turn left running (endCodexCommands). */
  endCommands(): Promise<StopPromptResult>;
}

export interface StopConnection extends SidecarTarget {
  /** Identifies the persistent owner, organization and store for delivery receipts across a same-store reload. */
  readonly storeKey?: string;
  current(): boolean;
}

interface StopDependencies {
  connect(): StopConnection | null;
  terminal(sessionId: string): StopTerminal | null;
  /** A fresh read waits for a completed poll. Missing, stale and failed reads have no row. */
  claudeRow(sessionId: string, fresh?: boolean): ClaudeAgentRead | null | Promise<ClaudeAgentRead | null>;
  /** Each terminal's typings in turn, which tray send takes too (tray-send.ts's createTypingTurns). */
  typingTurns: TypingTurns;
  fetch: typeof fetch;
  releaseStoppedWriter(holder: CleanupHolder, release: () => Promise<boolean>): Promise<boolean>;
  /** Ends a closed work item's agent through End agent's path (launcher.ts's end), with the close's body. */
  endClosedAgent(agent: ClosingAgent): Promise<unknown>;
  /** Ends a stopped coordinator's process and keeps its conversation for a Resume (launcher.ts's endStopped). */
  endStopped(coordinator: StoppedCoordinator): Promise<StoppedProcessEnd>;
  /** Ends a deleted project's coordinator through End agent's path (launcher.ts's end). */
  endCoordinator(sessionId: string): Promise<EndAgentResult>;
}

export function validStopSessionId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= STOP_SESSION_ID_MAX_CHARS
    && id !== '.' && id !== '..';
}

function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function optionalId(value: unknown) {
  return value === null || (typeof value === 'string' && value.length > 0);
}

/* Whether a command's step is readable. Only a wrap-up has one, and cowork-server's from before the steps sends none. */
function stopStep(v: Record<string, unknown>) {
  return v.step === undefined || v.step === null || (v.how === 'wrap_up' && STOP_STEPS.some(step => step === v.step));
}

function command(v: unknown): v is StopCommand {
  return record(v) && validStopSessionId(v.session_id)
    && typeof v.attempt_id === 'string' && v.attempt_id.length > 0
    && STOP_HARNESSES.some(harness => harness === v.harness)
    && (v.turn_index === null || (typeof v.turn_index === 'number' && Number.isSafeInteger(v.turn_index) && v.turn_index >= 0))
    && optionalId(v.harness_session_id) && optionalId(v.engine_turn_id)
    && typeof v.force === 'boolean' && (!v.force || v.harness === 'claude_code')
    && STOP_HOWS.some(how => how === v.how) && !(v.how === 'wrap_up' && v.force) && stopStep(v)
    && typeof v.asked_since_prompt === 'boolean' && readRecentPrompts(v.recent_prompts) !== null;
}

function watch(v: unknown): v is StopWatch {
  return record(v) && command(v) && v.harness === 'claude_code'
    && typeof v.sent_at === 'string' && Number.isFinite(Date.parse(v.sent_at)) && typeof v.force_offered === 'boolean';
}

function cleanupHolder(value: unknown): value is CleanupHolder {
  return record(value) && validStopSessionId(value.session_id) && validStopSessionId(value.work_item_id)
    && typeof value.launch_seq === 'number' && Number.isSafeInteger(value.launch_seq) && value.launch_seq > 0
    && typeof value.stopped_since === 'string' && Number.isFinite(Date.parse(value.stopped_since))
    && STOP_HARNESSES.some(harness => harness === value.harness);
}

function closingAgent(value: unknown): value is ClosingAgent {
  return record(value) && validStopSessionId(value.session_id) && validStopSessionId(value.work_item_id)
    && typeof value.launch_seq === 'number' && Number.isSafeInteger(value.launch_seq) && value.launch_seq > 0;
}

function stoppedCoordinator(value: unknown): value is StoppedCoordinator {
  return record(value) && validStopSessionId(value.session_id)
    && typeof value.attempt_id === 'string' && value.attempt_id.length > 0
    && typeof value.launch_seq === 'number' && Number.isSafeInteger(value.launch_seq) && value.launch_seq > 0;
}

function batch(v: unknown): v is StopBatch {
  return record(v) && typeof v.pending === 'boolean' && Array.isArray(v.commands)
    && v.commands.every(command) && new Set(v.commands.map(c => c.session_id)).size === v.commands.length
    && (v.watches === undefined || (Array.isArray(v.watches) && v.watches.every(watch)))
    && (v.cleanup_holders === undefined || (Array.isArray(v.cleanup_holders) && v.cleanup_holders.every(cleanupHolder)))
    && (v.ending_agents === undefined || (Array.isArray(v.ending_agents) && v.ending_agents.every(closingAgent)))
    && (v.stopped_coordinators === undefined
      || (Array.isArray(v.stopped_coordinators) && v.stopped_coordinators.every(stoppedCoordinator)))
    && (v.ending_coordinators === undefined
      || (Array.isArray(v.ending_coordinators) && v.ending_coordinators.every(validStopSessionId)));
}

/* cancel_response in cowork-server's cowork/api/v1/endpoints/responses.py,
   which cancels a conversation's running turn only while that turn's run is
   `expected_run_id` (its CancelRequest), so a stop never reaches a later turn. */
const ANTON_CANCEL_PATH = '/api/v1/responses/cancel';

export interface AntonCancelRequest {
  conversation_id: string;
  expected_run_id: string;
}

/* cancel_response's answer on a 200: whether it cancelled the run. */
interface AntonCancelResponse {
  cancelled: boolean;
  conversation_id: string;
}

function antonCancelResponse(v: unknown): v is AntonCancelResponse {
  return record(v) && typeof v.cancelled === 'boolean' && typeof v.conversation_id === 'string';
}

/*
 * What an Anton cancel's answer says of the stop. A 200 that cancelled the run
 * waits for the turn's end. A 200 that cancelled nothing, or any 4xx, stopped
 * nothing. A lost answer, a 5xx or a 200 whose body can't be read may follow
 * a cancel that took, so those wait for the turn's end too, as an engine
 * cancel's do.
 */
async function antonCancelOutcome(response: Response | null): Promise<StopObservationOutcome> {
  if (!response) return 'awaiting_confirmation';
  if (response.status >= 400 && response.status < 500) return 'unconfirmed';
  if (!response.ok) return 'awaiting_confirmation';
  const answer: unknown = await response.json().catch(() => null);
  return antonCancelResponse(answer) && !answer.cancelled ? 'unconfirmed' : 'awaiting_confirmation';
}

function sameTurn(cmd: StopCommand, row: ClaudeAgentRead) {
  return cmd.turn_index !== null && cmd.harness_session_id !== null
    && row.turnIndex === cmd.turn_index && row.harnessSessionId === cmd.harness_session_id;
}

/* Whether a command stops a turn for a Pause, which sends Stop's key and then
   waits for the note's own command. */
function stopsForNote(cmd: StopCommand) {
  return cmd.how === 'wrap_up' && cmd.step === 'interrupt';
}

/* Whether the agent list's row is the conversation, at the turn, that a
   wrap-up's command names. An agent restored after a quit has had no turn
   since, so its command names no turn: the sidecar builds the command and the
   row's turn from one projection (stop_turn_index in cowork-server's
   cowork/factory/session_state.py), so no turn on both sides is the same
   moment of the same conversation. A key never takes this, since it needs a
   named turn to interrupt (sameTurn). */
function wrapUpTarget(cmd: StopCommand, row: ClaudeAgentRead) {
  if (cmd.turn_index !== null) return sameTurn(cmd, row);
  return cmd.harness_session_id !== null && row.turnIndex === null && row.harnessSessionId === cmd.harness_session_id;
}

const LOGGER = 'main.factory.agent-stop';

/* The parts of an agent's typing terminal (launcher.ts's TypingTerminal) a stop's prompt reads and writes. */
export type StopPromptTerminal = Pick<TypingTerminal,
  'running' | 'inputHold' | 'submitHeld' | 'editorMode' | 'screen' | 'promptInput' | 'inputMark' | 'typedSince' | 'toolPending' | 'write'
  | 'coworkWordsPressedOut'>;

/* How long Enter may hold while a tool may still open a permission dialog. */
const PROMPT_ENTER_HOLD_MS = 5_000;

/* typeMessage's screen question for a Claude Code tab's empty box, as tray-send.ts asks it (checkTypedBox). */
function promptScreenStep(terminal: StopPromptTerminal, editorMode: EditorMode, clock: TypingClock) {
  return async (step: TypingStep, written: readonly WrittenPart[]): Promise<ScreenAnswer> => (await checkTypedBox(async () => {
    const screen = screenOf(await terminal.screen());
    return { screen, verdict: readScreenVerdict(screen, editorMode) };
  }, step, '', written, clock)).answer;
}

/*
 * Types a stop's prompt into the agent's terminal as the user's own words,
 * then Enter, through terminal-typing.ts as a tray send types. It types
 * nothing while factory-m0 holds the input, while the window may hold an
 * Enter of the user's, or while the prompt holds anything of the user's
 * (redirects.ts's promptInput); in a Claude Code tab, only into an empty box
 * that nothing blocks, and in a Codex tab only into an empty composer that
 * nothing covers, whose Enter waits for the composer to show the line
 * (codex-screen.ts). A box that shows text, a prompt that isn't clear and
 * a key of the user's during the typing read as the user's draft; a hold, a
 * held Enter or a box something else blocks don't. When the typing stopped
 * with some of the text written, Cowork presses its words back out of a
 * Claude Code box as a tray send does (tray-send.ts, step 5), and the box
 * that then reads empty counts as typed nothing. A box that holds exactly one
 * of the caller's `ownTexts` is pressed out the same way before the typing.
 * `ownCommand` lets a command of Cowork's own into a Codex tab (typeMessage).
 */
export async function typeStopPrompt(
  terminal: StopPromptTerminal, harness: TypingHarness, text: string, clock: TypingClock, prompt: StopPromptContext, ownCommand = false,
): Promise<StopPromptResult> {
  if (!terminal.running() || terminal.submitHeld() || await terminal.inputHold()) return STOP_PROMPT_NOT_TYPED;
  const editorMode = await terminal.editorMode();
  /* The mark comes before the screen read, so a key during the read stops the
     typing before its first write, and a key before the mark had at least
     the mark's age to show on that read (SendContext.sinceMarkMs). */
  const mark = terminal.inputMark();
  const markedAt = clock.now();
  const claude = harness === 'claude_code';
  const { ownTexts = [], screenIdle = false, ...context } = prompt;
  const screenNow = async () => screenOf(await terminal.screen());
  const screen = await (!claude && screenIdle ? codexIdleScreen(screenNow, clock) : screenNow());
  if (claude && screenIdle && readScreenTurn(screen, editorMode) === 'working') return STOP_PROMPT_NOT_TYPED;
  const verdict = claude ? readScreenVerdict(screen, editorMode) : readCodexVerdict(screen);
  const ownText = claude && verdict.kind === 'text' ? ownWordsIn(screen, ownTexts) : undefined;
  /* Vim's normal mode takes letters as commands. The Esc that left the box
     there counts as one of vim's keys, so going back to insert mode doesn't
     end the hold. A box that shows text of the user's there holds their
     draft, as in insert mode. */
  if (verdict.kind === 'blocked' && verdict.blocker === 'insert_unseen') {
    return vimNormalBox(screen) === 'text' && !ownWordsIn(screen, ownTexts) ? STOP_PROMPT_DRAFT : { kind: 'not_typed', draft: false, unclear: 'lasting' };
  }
  if (verdict.kind === 'text' && !claude && codexComposerHolds(screen, CODEX_STOP_COMMAND)) return { ...STOP_PROMPT_DRAFT, ownCommand: true };
  if (verdict.kind !== 'clear' && !ownText) return verdict.kind === 'text' ? STOP_PROMPT_DRAFT : STOP_PROMPT_NOT_TYPED;
  /* A Codex tab's composer, which read empty, stands for its prompt
     (tray-send.ts, step 4). The callers type only once the writer reads
     idle: the wrap-up after a fresh read of the agent list (idleClaude) or
     of the agent's screen (`screenIdle`), Continue once the relaunched writer's
     hooks are ready (agent-resume.ts). A Claude Code screen that shows a turn running says
     the writer no longer is. */
  const input = claude ? terminal.promptInput({
    ...context, editorMode, screenIdleClear: readScreenTurn(screen, editorMode) !== 'working', screenGated: true, sinceMarkMs: clock.now() - markedAt,
  }) : null;
  if (input && input.kind !== 'clear') {
    /* Logged at the default level, so a stop prompt the key log keeps
       holding names its cause. */
    if (input.kind === 'draft') return STOP_PROMPT_DRAFT;
    diagnostic(LOGGER, 'WARNING', `factory_stop_prompt_input_not_clear_${input.cause}`);
    return { kind: 'not_typed', draft: true, unclear: isOneOf(LASTING_CAUSES, input.cause) ? 'lasting' : 'passing' };
  }
  const holdEnterUntil = clock.now() + PROMPT_ENTER_HOLD_MS;
  if (ownText && !await clearCoworkWordsNow(terminal, clock, editorMode, mark, '', ownText, holdEnterUntil)) return STOP_PROMPT_DRAFT;
  /* The box or composer is empty before the typing. */
  const result = await typeMessage({
    parts: [{ kind: 'typed', text }], harness, boxBefore: 'empty', target: terminal, clock, mark,
    screenAllows: claude ? promptScreenStep(terminal, editorMode, clock) : async () => (await checkCodexComposer(async () => readCodexVerdict(await screenNow()), clock)).answer,
    holdEnterUntil, ownCommand,
  });
  if (result.kind === 'submitted') return { kind: 'entered', writtenAt: result.confirmed ? result.enteredAt : null };
  const draft = result.kind === 'stopped' && result.cause === 'user_input' ? STOP_PROMPT_DRAFT : STOP_PROMPT_NOT_TYPED;
  if (result.kind === 'refused' || !result.wrote) return draft;
  /* The box was empty before the typing, so its start is ''. */
  const emptied = claude && (result.cause === 'enter_refused'
    ? (await clearOnceBoxShows(terminal, clock, editorMode, mark, '', result.written, holdEnterUntil)).cleared
    : await clearCoworkWordsNow(terminal, clock, editorMode, mark, '', result.written, holdEnterUntil));
  if (!emptied) return { kind: 'typed_not_sent' };
  /* The box holds nothing after the key of the user's that stopped the typing. */
  return draft.kind === 'not_typed' && draft.draft ? { ...draft, unclear: 'passing' } : draft;
}

/*
 * Types Codex's own `/stop`, which ends the commands its stopped turn left
 * running in the background, and waits until Codex took it, so the note that
 * follows finds the composer empty. Codex 0.180.0's Esc ends the turn and no
 * command. It types under typeStopPrompt's rules, so text of the user's in
 * the composer holds it, as it holds the note. A command that Codex didn't
 * take, and a key since, such as a Stop's, keep the note from following it.
 */
export async function endCodexCommands(terminal: StopPromptTerminal, clock: TypingClock): Promise<StopPromptResult> {
  const mark = terminal.inputMark();
  const typed = await typeStopPrompt(
    terminal, 'codex_tab', CODEX_STOP_COMMAND, clock, { askedSincePrompt: false, recentPrompts: [], screenIdle: true }, true,
  );
  if (typed.kind !== 'entered') return typed;
  const took = await codexTookCommand(async () => screenOf(await terminal.screen()), clock);
  return took && !terminal.typedSince(mark) ? typed : STOP_PROMPT_NOT_TYPED;
}

/* What a Pause's key reads and presses in the agent's terminal. */
export type PauseKeyTerminal = Pick<TypingTerminal, 'harness' | 'screen' | 'inputMark' | 'typedSince'> & Pick<StopTerminal, 'writeKey'>;

/* How long Claude Code may take to show that Esc left vim's insert mode, and how often its screen is read meanwhile. */
const VIM_LEAVES_INSERT_MS = 1_000;
const VIM_READ_MS = 100;

/*
 * Presses the key that stops the agent's running turn for a Pause: one Esc,
 * as Stop does. It answers false, with no key pressed, for a Codex tab whose
 * screen shows no turn running: no agent list says that the turn ended
 * (usableClaude), and its end can still be on its way to the sidecar. A
 * screen that can't be read says nothing of the turn, so the key goes.
 *
 * In vim's insert mode Claude Code takes that Esc as vim's own and works on,
 * so a second one follows once the screen shows a box with the mode left and
 * the turn still running. Vim's `a` after it brings insert mode back, since
 * the note types only there (typeStopPrompt). Vim's Esc moved the cursor back
 * one place and `a` moves it forward again, where an `i` would put the user's
 * next letters before the last one of their text. With no box on the screen,
 * as when a dialog takes its place, neither key goes. A key of the user's in
 * between ends the sequence. Claude Code 2.1.358 took the second Esc 200 ms
 * after the first.
 */
export async function stopTurnForNote(terminal: PauseKeyTerminal, clock: TypingClock): Promise<boolean | StopKeyReceipt> {
  const read = async () => screenOf(await terminal.screen());
  const before = await read();
  if (terminal.harness === 'codex_tab' && readCodexTurn(before) === 'idle') return false;
  const vimInsert = terminal.harness === 'claude_code' && showsVimInsert(before);
  const first = await terminal.writeKey('escape');
  if (!vimInsert || first === false || first === 'unknown') return first;
  let mark = terminal.inputMark();
  const until = clock.now() + VIM_LEAVES_INSERT_MS;
  let screen = await read();
  while (showsVimInsert(screen) && clock.now() < until) {
    await clock.sleep(VIM_READ_MS);
    screen = await read();
  }
  if (!screen || showsVimInsert(screen) || terminal.typedSince(mark)) return first;
  let stopped: boolean | StopKeyReceipt = first;
  if (readScreenTurn(screen, 'vim') === 'working') {
    const second = await terminal.writeKey('escape');
    if (second === false || second === 'unknown') return second;
    stopped = second;
    mark = terminal.inputMark();
    await clock.sleep(VIM_READ_MS);
    screen = await read();
    if (terminal.typedSince(mark)) return stopped;
  }
  if (vimNormalBox(screen) !== null) await terminal.writeKey('insert');
  return stopped;
}

interface BoundConnection extends StopConnection {
  readonly lifecycle: number;
}

/* A receipt's fields beyond its outcome and time. */
type ReceiptFields = Pick<StopObservation, 'watching' | 'reason'>;

interface ReportOptions extends ReceiptFields {
  settled?(result: 'accepted' | 'stale', current: BoundConnection): void;
}

interface ActiveWatch {
  command: StopWatch;
  connection: BoundConnection;
  timer?: NodeJS.Timeout;
}

/** Desktop main writes keys. The sidecar reserves each delivery and retains its turn until a matching observation. */
export function createAgentStops(deps: StopDependencies) {
  const pollMs = 5_000;
  const watching = new Map<string, ActiveWatch>();
  const reports = new Set<NodeJS.Timeout>();
  /* The wrap-up attempts whose typing may have left some of the text in the
     agent's box, or sent it, which never type again, and the attempts that
     type now, so a second ready poll that hands one over meanwhile types
     nothing. An attempt the sidecar hands over again after a typing that
     left nothing in the box types again. */
  const wrapUpsTyped = new Set<string>();
  const wrapUpsInFlight = new Map<string, Promise<void>>();
  /* The Pause attempts whose stop key went to the agent's terminal, whose note
     then types after a key of Cowork's own and not of the user's. The value
     says whether a key may have reached the agent: false when the terminal
     refused every one, or none was pressed (stopTurnForNote). */
  const wrapUpsAfterKey = new Map<string, boolean>();
  /* Those of them whose Codex tab took the command that ends what the stopped
     turn left running (endCodexCommands), which goes in once. */
  const codexCommandsEnded = new Set<string>();
  /* The closed items' agents and the deleted projects' coordinators whose end
     is underway, so a ready poll meanwhile ends each one once. */
  const endsUnderway = new Set<string>();
  /* The coordinators whose end failed, so the retries log one diagnostic each. */
  const failedCoordinatorEnds = new Set<string>();
  /* The stopped coordinators whose process ends now, by attempt, for the same
     reason. */
  const stoppedEndsUnderway = new Set<string>();
  let readyTimer: NodeJS.Timeout | undefined;
  let holderRetryMs = pollMs;
  let generation = 0;

  function bind(target: StopConnection, lifecycle = generation): BoundConnection {
    return { ...target, lifecycle, current: () => lifecycle === generation && target.current() };
  }

  async function post(connection: StopConnection, path: string, body?: unknown, launchSeq?: number): Promise<Response | null> {
    if (!connection.current()) return null;
    try {
      const response = await deps.fetch(connection.origin + path, {
        method: 'POST',
        headers: { ...connection.headers, ...launchHeaders(launchSeq),
          ...(path === FACTORY_COORDINATOR_LIFECYCLE_PATH && { [FACTORY_SIGNED_IN_HEADER]: '1' }), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      return connection.current() ? response : null;
    } catch {
      return null;
    }
  }

  function forget(sessionId: string) {
    clearTimeout(watching.get(sessionId)?.timer);
    watching.delete(sessionId);
  }

  async function readClaude(sessionId: string, fresh = false): Promise<ClaudeAgentRead | null> {
    try {
      return await deps.claudeRow(sessionId, fresh);
    } catch {
      return null;
    }
  }

  function later(callback: () => void, delay = pollMs) {
    const timer = setTimeout(() => {
      reports.delete(timer);
      callback();
    }, delay);
    reports.add(timer);
    timer.unref();
  }

  async function observe(
    connection: StopConnection, cmd: StopIdentity, outcome: StopObservationOutcome, at = new Date().toISOString(),
    fields: ReceiptFields = {},
  ) {
    const body: StopObservation = {
      session_id: cmd.session_id, attempt_id: cmd.attempt_id, ...(cmd.step && { step: cmd.step }), outcome, at,
      ...(fields.watching && { watching: true }), ...(fields.reason && { reason: fields.reason }),
    };
    const response = await post(connection, STOP_OBSERVATION_PATH, body);
    if (response?.status === 204) return 'accepted';
    if (!connection.current() || (response && response.status < 500)) return 'stale';
    return 'retry';
  }

  /* Retry only the receipt, retaining the time of the original action. A lost grant
     must be released without typing. A lost delivery receipt must never resend the input. */
  async function report(
    connection: BoundConnection, cmd: StopIdentity, outcome: StopObservationOutcome, at = new Date().toISOString(),
    options: ReportOptions = {},
  ) {
    if (connection.lifecycle !== generation) return;
    const retry = () => later(() => { void report(connection, cmd, outcome, at, options); });
    let target = connection;
    if (!target.current()) {
      if (!connection.storeKey) return;
      const replacement = deps.connect();
      if (!replacement) { retry(); return; }
      if (replacement.storeKey !== connection.storeKey) return;
      if (!replacement.current()) { retry(); return; }
      target = bind(replacement, connection.lifecycle);
    }
    const result = await observe(target, cmd, outcome, at, { watching: options.watching, reason: options.reason });
    if (connection.lifecycle !== generation) return;
    if (result === 'retry' || !target.current()) { retry(); return; }
    options.settled?.(result, target);
  }

  function watchClaude(connection: BoundConnection, cmd: StopWatch, lastSeq?: number) {
    const sessionId = cmd.session_id;
    const previous = watching.get(sessionId);
    if (previous?.connection.current() && previous.command.attempt_id === cmd.attempt_id && previous.command.force === cmd.force) {
      if (lastSeq === undefined) previous.command.force_offered = cmd.force_offered;
      return;
    }
    forget(sessionId);
    const observer: ActiveWatch = { command: { ...cmd }, connection };
    watching.set(sessionId, observer);
    let busyReads = 0;
    let gap: 'no_row' | 'dialog' | undefined;
    function current() {
      return watching.get(sessionId) === observer && connection.current();
    }
    function schedule() {
      observer.timer = setTimeout(() => { void poll(); }, pollMs);
      observer.timer.unref();
    }
    async function poll(early = false) {
      if (!current()) return;
      const row = await readClaude(sessionId, early);
      if (!current()) return;
      if (early && (row?.status !== 'idle' || row.waitingFor)) return;
      if (row && !sameTurn(cmd, row)) {
        forget(sessionId);
        return;
      }
      let outcome: StopObservationOutcome | undefined;
      let at: string | undefined;
      if (!row || row.waitingFor) {
        const reason = row ? 'dialog' : 'no_row';
        if (reason !== gap) outcome = reason;
        gap = reason;
        observer.command.force_offered = false;
        busyReads = 0;
      } else if ((lastSeq === undefined || row.seq > lastSeq) && Date.parse(row.at) >= Date.parse(cmd.sent_at)) {
        lastSeq = row.seq;
        gap = undefined;
        at = row.at;
        if (row.status === 'idle') {
          forget(sessionId);
          await report(connection, cmd, 'stopped', at, { watching: true });
          return;
        }
        if (++busyReads >= 2 && !cmd.force && !observer.command.force_offered) outcome = 'force_offered';
      }
      if (outcome) {
        const result = await observe(connection, cmd, outcome, at, { watching: true });
        if (!current()) return;
        if (result === 'stale') { forget(sessionId); return; }
        if (result === 'retry') gap = undefined;
        if (result === 'accepted' && outcome === 'force_offered') observer.command.force_offered = true;
      }
      if (!early && current()) schedule();
    }
    // The regular poll starts five seconds after delivery. Check for a confirmed idle turn sooner
    // after our own Esc, without counting another busy read toward Force Stop or repeating the key.
    if (lastSeq !== undefined && !cmd.force) later(() => { void poll(true); }, 2_000);
    schedule();
  }

  async function authorize(connection: BoundConnection, cmd: StopCommand) {
    const result = await observe(connection, cmd, cmd.force ? 'force_authorized' : 'authorized');
    if (result === 'retry' || !connection.current()) await report(connection, cmd, 'unconfirmed');
    return result === 'accepted';
  }

  async function usableClaude(connection: BoundConnection, cmd: StopCommand, fresh: boolean) {
    let row = await readClaude(cmd.session_id, fresh);
    /* The kept reading can be from before the turn the key is for, so only a
       new one refuses the stop. */
    if (!fresh && (!row || !sameTurn(cmd, row) || row.waitingFor || row.status === 'idle')) {
      row = await readClaude(cmd.session_id, true);
    }
    if (!connection.current()) { await report(connection, cmd, 'unconfirmed'); return null; }
    if (!row) { await report(connection, cmd, 'no_row'); return null; }
    if (!sameTurn(cmd, row)) { await report(connection, cmd, 'unconfirmed'); return null; }
    if (row.waitingFor) { await report(connection, cmd, 'dialog'); return null; }
    if (row.status === 'idle') {
      await report(connection, cmd, cmd.force ? 'stopped' : 'unconfirmed', cmd.force ? row.at : undefined);
      return null;
    }
    return row;
  }

  /* A Claude Code agent takes the wrap-up text only once its turn ended: the
     row the command names (wrapUpTarget) reads idle with no dialog open. After
     a Pause's own key a busy row holds nothing by itself: the sidecar gives
     the note out once the turn the key was for ended, and Claude Code 2.1.358
     lists an agent busy for as long as a command it left in the background
     runs. The screen then says whether a turn runs (`screenIdle`). A missing
     row and an open dialog report as themselves, as for a key, so
     the sidecar can say what keeps the text once its limit passed
     (WRAP_UP_LIMIT in cowork-server's cowork/factory/session_wrap_up.py). */
  async function idleClaude(connection: BoundConnection, cmd: StopCommand) {
    const row = await readClaude(cmd.session_id, true);
    if (!connection.current()) { await report(connection, cmd, 'unconfirmed'); return false; }
    if (!row) { await report(connection, cmd, 'no_row'); return false; }
    if (!wrapUpTarget(cmd, row)) { await report(connection, cmd, 'unconfirmed'); return false; }
    if (row.waitingFor) { await report(connection, cmd, 'dialog'); return false; }
    if (row.status !== 'idle' && !wrapUpsAfterKey.has(cmd.attempt_id)) { await report(connection, cmd, 'unconfirmed'); return false; }
    return true;
  }

  /* Types WRAP_UP_TEXT into the agent's terminal after its turn ended, in the
     terminal's turn with tray sends (TypingTurns), and never again once some
     of it may sit in the box or went in. The sidecar queues an engine agent's
     text itself (engine_wrap_up.py). It sends an Anton agent's wrap-up into
     its chat itself and strips the command from the batch it hands desktop
     main (cowork-server's deliver_anton_wrap_ups, in
     cowork/factory/anton_wrap_up.py). A command for either reports
     unconfirmed, types nothing and takes no typing turn. The sidecar follows
     the wrap-up turn through hooks, so no watch follows the receipt. In a
     Claude Code tab, a note after Cowork's own stop key first waits until the
     screen shows what that key left in the box, before it takes the
     terminal's turn, so a tray send doesn't wait behind it. A Codex tab
     waits for none of that: its composer's own text says what is there. The
     command that ends what the stopped turn left running goes in at once,
     and the note after it. */
  async function wrapUp(connection: BoundConnection, cmd: StopCommand) {
    if (cmd.harness === 'codex_engine' || cmd.harness === 'anton') { await report(connection, cmd, 'unconfirmed'); return; }
    const id = cmd.attempt_id;
    /* A turn that started after the sidecar gave the note out takes the note
       back, and its end gives it out again while the first may still wait. */
    const before = wrapUpsInFlight.get(id);
    const slot: TurnSlot = { afterEnter: false, entered: false };
    const typing = (async () => {
      await before?.catch(() => undefined);
      if (wrapUpsTyped.has(id)) return;
      if (wrapUpsAfterKey.has(id) && cmd.harness === 'claude_code') {
        await deps.terminal(cmd.session_id)?.waitOutLastKey(connection.current);
      }
      await deps.typingTurns.take(cmd.session_id, slot, () => typeWrapUp(connection, cmd, slot));
    })();
    wrapUpsInFlight.set(id, typing);
    try {
      await typing;
    } finally {
      if (wrapUpsInFlight.get(id) === typing) wrapUpsInFlight.delete(id);
    }
  }

  async function typeWrapUp(connection: BoundConnection, cmd: StopCommand, slot: TurnSlot) {
    /* An Enter from a typing this one waited behind may have started a turn. */
    if (slot.afterEnter) { await report(connection, cmd, 'unconfirmed'); return; }
    const terminal = deps.terminal(cmd.session_id);
    const claude = cmd.harness === 'claude_code';
    if (claude && !await idleClaude(connection, cmd)) return;
    if (!terminal) { await report(connection, cmd, 'no_row'); return; }
    if (terminal.harness !== cmd.harness) { await report(connection, cmd, 'unconfirmed'); return; }
    if (!await authorize(connection, cmd)) return;
    if (claude && !await idleClaude(connection, cmd)) return;
    if (!connection.current()) { await report(connection, cmd, 'unconfirmed'); return; }
    const afterKey = wrapUpsAfterKey.has(cmd.attempt_id);
    /* An unclear prompt may hold nothing, so only a box that holds text names the user's draft. */
    const notTyped = (result: PromptNotTyped) => (
      report(connection, cmd, 'unconfirmed', undefined, result.draft && !result.unclear && !result.ownCommand ? { reason: 'draft' } : {})
    );
    /* A turn that no key of Cowork's stopped keeps what it runs in the background. */
    if (wrapUpsAfterKey.get(cmd.attempt_id) && !claude && !codexCommandsEnded.has(cmd.attempt_id)) {
      const ended = await terminal.endCommands();
      if (ended.kind === 'not_typed') { await notTyped(ended); return; }
      /* A command that sits in the composer with no Enter holds the note as
         the user's own text does, and the next hand-over reads it there. It
         is Cowork's own, so no receipt calls it the user's draft. */
      if (ended.kind === 'typed_not_sent') { await notTyped(STOP_PROMPT_NOT_TYPED); return; }
      codexCommandsEnded.add(cmd.attempt_id);
      if (!connection.current()) { await report(connection, cmd, 'unconfirmed'); return; }
    }
    const typing = await terminal.typePrompt(WRAP_UP_TEXT, {
      askedSincePrompt: cmd.asked_since_prompt, recentPrompts: recentPromptsOf(cmd.recent_prompts), listedIdle: claude,
      ...((afterKey || !claude) && { screenIdle: true }),
      ...(afterKey && { screenOverKeys: true, ownTexts: terminal.ownTexts }),
    });
    if (typing.kind === 'not_typed') { await notTyped(typing); return; }
    wrapUpsTyped.add(cmd.attempt_id);
    slot.entered = typing.kind === 'entered';
    if (typing.kind === 'typed_not_sent') { await report(connection, cmd, 'typed_not_sent'); return; }
    /* Enter may have gone in with no receipt: no report, and never typed again. */
    if (typing.writtenAt === null) return;
    await report(connection, cmd, 'dispatched', typing.writtenAt);
  }

  /* Sends a Stop's key, or a Pause's to the turn it stops first, which is the
     same key by the same path and never Ctrl+C. After a Pause's key the
     sidecar moves the attempt to its note once the turn ends, so nothing here
     watches for that end, reports `stopped` or offers Force Stop: the ready
     poll hands over the note. The end often reaches the sidecar before the
     key's own receipt, which it then refuses as stale, so a stale receipt asks
     the ready path at once. A Stop can take the Pause's key over while it is
     on its way, and gets no command of its own, so an accepted receipt does
     what a Stop's does: it fetches a Claude Code tab's watch, and says later
     that Codex hasn't confirmed, which the sidecar refuses for a Pause. */
  async function dispatch(connection: BoundConnection, cmd: StopCommand) {
    const forNote = stopsForNote(cmd);
    if (cmd.how === 'wrap_up' && !forNote) { await wrapUp(connection, cmd); return; }
    const askForNote = (result: 'accepted' | 'stale', current: BoundConnection) => {
      if (forNote && result === 'stale') void request(current, STOP_READY_PATH, {});
    };
    if (cmd.harness === 'codex_engine') {
      if (!cmd.engine_turn_id) { await report(connection, cmd, 'unconfirmed'); return; }
      if (!await authorize(connection, cmd)) return;
      const sentAt = new Date().toISOString();
      const response = await post(connection, '/api/v1/coding/sessions/' + encodeURIComponent(cmd.session_id) + '/cancel',
        { expected_turn_id: cmd.engine_turn_id });
      /* These local route failures happen before delivery. A lost response or server
         failure can follow an accepted cancellation and still belongs to this turn. */
      const refused = response && [400, 401, 403, 404, 409, 422].includes(response.status);
      await report(connection, cmd, refused ? 'unconfirmed' : 'awaiting_confirmation', sentAt, { settled: askForNote });
      return;
    }

    if (cmd.harness === 'anton') {
      /* Without the claimed run, a cancel could stop whatever turn the
         conversation runs now, so none goes out. */
      if (!cmd.harness_session_id || !cmd.engine_turn_id) { await report(connection, cmd, 'unconfirmed'); return; }
      if (!await authorize(connection, cmd)) return;
      const sentAt = new Date().toISOString();
      const body: AntonCancelRequest = { conversation_id: cmd.harness_session_id, expected_run_id: cmd.engine_turn_id };
      const response = await post(connection, ANTON_CANCEL_PATH, body);
      await report(connection, cmd, await antonCancelOutcome(response), sentAt, { settled: askForNote });
      return;
    }

    const terminal = deps.terminal(cmd.session_id);
    const claude = cmd.harness === 'claude_code';
    if (claude && !await usableClaude(connection, cmd, cmd.force)) return;
    if (!terminal && forNote) { await report(connection, cmd, 'no_row'); return; }
    if (!terminal || terminal.harness !== cmd.harness) { await report(connection, cmd, 'unconfirmed'); return; }
    if (!await authorize(connection, cmd)) return;
    const final = claude ? await usableClaude(connection, cmd, true) : null;
    if (claude && !final) return;
    if (!connection.current()) { await report(connection, cmd, 'unconfirmed'); return; }
    /* The key log takes the key even when the pty then refuses it, and the
       note can come before the key's receipt. */
    const earlierKey = wrapUpsAfterKey.get(cmd.attempt_id) ?? false;
    if (forNote) wrapUpsAfterKey.set(cmd.attempt_id, true);
    const delivery = await (forNote ? terminal.stopTurn() : terminal.writeKey(cmd.force ? 'interrupt' : 'escape'));
    if (delivery === false) {
      if (forNote) wrapUpsAfterKey.set(cmd.attempt_id, earlierKey);
      await report(connection, cmd, 'unconfirmed');
      return;
    }
    /* The host may have written the byte before its receipt was lost. Keep the
       authorization bound to this turn and never send another key on that guess. */
    if (delivery === 'unknown') return;
    const sentAt = delivery === true ? new Date().toISOString() : delivery.writtenAt;
    function settleReceipt(result: 'accepted' | 'stale', current: BoundConnection) {
      if (result === 'stale') {
        /* A delivery receipt may have committed before its response got lost.
           Recover the sidecar's watch without resending the key. */
        if (claude || forNote) void request(current, STOP_READY_PATH, {});
      } else if (claude && forNote) {
        pollReady(current);
      } else if (claude) {
        watchClaude(current, { ...cmd, sent_at: sentAt, force_offered: false }, final?.seq);
      } else {
        later(() => { void report(current, cmd, 'awaiting_confirmation'); }, 2 * pollMs);
      }
    }
    await report(connection, cmd, cmd.force ? 'forced' : 'dispatched', sentAt, { settled: settleReceipt });
  }

  /* The sidecar lists the agent until its end commits, and the poll that
     follows decides again after a refusal or a failure. */
  function endOnce(sessionId: string, end: () => Promise<unknown>) {
    if (endsUnderway.has(sessionId)) return;
    endsUnderway.add(sessionId);
    void end().catch(() => undefined).finally(() => { endsUnderway.delete(sessionId); });
  }

  /* Ends a stopped coordinator's process in its terminal's turn with tray
     sends and wrap-ups, so none is half typed as it goes, and reports only
     once the process is gone, since the row reads Stopped from then on. The
     sidecar lists the coordinator until that receipt, so the poll that
     follows asks again after `later`. */
  async function endStopped(connection: BoundConnection, coordinator: StoppedCoordinator) {
    const { session_id: sessionId, attempt_id: attemptId } = coordinator;
    if (stoppedEndsUnderway.has(attemptId)) return;
    stoppedEndsUnderway.add(attemptId);
    const slot: TurnSlot = { afterEnter: false, entered: false };
    try {
      /* The typing this end waited behind pressed Enter, so a turn starts. */
      const end = await deps.typingTurns.take(sessionId, slot, async () => (slot.afterEnter ? 'later' : deps.endStopped(coordinator)));
      if (end === 'later') return;
      if (end === 'kept') diagnostic('main.factory.agent-stop', 'INFO', 'factory_stopped_coordinator_kept', { session_id: sessionId, reason: 'unsent_text' });
      await report(connection, coordinator, 'process_settled');
    } catch (error) {
      diagnostic('main.factory.agent-stop', 'WARNING', 'factory_stopped_coordinator_end_failed', { session_id: sessionId }, error);
    } finally {
      stoppedEndsUnderway.delete(attemptId);
    }
  }

  async function endCoordinator(sessionId: string) {
    const result = await deps.endCoordinator(sessionId).catch((): EndAgentResult => ({ ok: false, reason: 'failed' }));
    if (result.ok) {
      failedCoordinatorEnds.delete(sessionId);
    } else if (!failedCoordinatorEnds.has(sessionId)) {
      failedCoordinatorEnds.add(sessionId);
      diagnostic('main.factory.agent-stop', 'WARNING', 'factory_deleted_project_coordinator_end_failed',
        { session_id: sessionId, reason: result.reason });
    }
  }

  /* `forHolder` polls again for a stopped writer that still holds its branch.
     Only that poll doubles the wait: every new snapshot polls too, and a burst
     of them would otherwise take the wait to its limit within moments. */
  function pollReady(connection: StopConnection, forHolder = false) {
    clearTimeout(readyTimer);
    readyTimer = setTimeout(() => {
      if (!connection.current()) return;
      if (forHolder) holderRetryMs = Math.min(holderRetryMs * 2, 60_000);
      void request(connection, STOP_READY_PATH, {});
    }, forHolder ? holderRetryMs : pollMs);
    readyTimer.unref();
  }

  async function releaseHolder(connection: BoundConnection, holder: CleanupHolder): Promise<boolean> {
    const release = async () => {
      const response = await post(connection, '/api/v1/factory/worktrees/release', {
        session_id: holder.session_id, closed_work_item_id: holder.work_item_id, stopped_since: holder.stopped_since,
      }, holder.launch_seq);
      // The grant can go stale during a Reopen, relaunch, or another release.
      return Boolean(response && (response.ok || response.status < 500));
    };
    if (holder.harness === 'codex_engine') return release(); // The sidecar parks its own engine.
    if (holder.harness === 'anton' || !connection.current()) return true;
    return deps.releaseStoppedWriter(holder, release);
  }

  /* The ready poll posts an empty body, as the Stop in Pause all's dialog does. */
  async function request(target: StopConnection | null, path: string, body: StopRequest | StopAllRequest | CoordinatorLifecycleAction, launchSeq?: number) {
    if (!target) return false;
    const connection = bind(target);
    const existingWatches = path === STOP_READY_PATH ? new Map(watching) : undefined;
    const response = await post(connection, path, body, launchSeq);
    if (!response?.ok) {
      if (connection.current() && (!response || response.status >= 500)) pollReady(target);
      return false;
    }
    const reply: unknown = await response.json().catch(() => null);
    if (!connection.current()) return false;
    if (!batch(reply)) {
      if (reply === null) pollReady(target);
      return false;
    }
    if ('action' in body) {
      if (reply.commands.some(c => body.action !== 'replace' || c.session_id !== body.session_id || c.force || c.how !== 'wrap_up')
        || reply.cleanup_holders?.length) return false;
    } else if (path === STOP_NOW_PATH && 'session_id' in body) {
      const how = body.how ?? 'now';
      if (reply.commands.some(c => c.session_id !== body.session_id || c.force !== body.force || c.how !== how)) return false;
    } else if (reply.commands.some(c => c.force)) return false;
    if (existingWatches && reply.watches) {
      const active = new Set(reply.watches.map(w => w.attempt_id));
      for (const previous of existingWatches.values()) {
        const id = previous.command.session_id;
        if (watching.get(id) === previous && !active.has(previous.command.attempt_id)) forget(id);
      }
      for (const cmd of reply.watches) {
        /* A receipt may have installed a newer observer while this snapshot was in flight. */
        if (watching.get(cmd.session_id) === existingWatches.get(cmd.session_id)) watchClaude(connection, cmd);
      }
    }
    const dispatched = Promise.allSettled(reply.commands.map(c => dispatch(connection, c)));
    for (const agent of reply.ending_agents ?? []) endOnce(agent.session_id, () => deps.endClosedAgent(agent));
    for (const sessionId of reply.ending_coordinators ?? []) endOnce(sessionId, () => endCoordinator(sessionId));
    for (const coordinator of reply.stopped_coordinators ?? []) void endStopped(connection, coordinator);
    let retryHolder = false;
    for (const holder of reply.cleanup_holders ?? []) {
      if (!await releaseHolder(connection, holder)) retryHolder = true;
    }
    if (connection.current()) {
      if (!retryHolder) holderRetryMs = pollMs;
      if (reply.pending || reply.watches?.length) pollReady(target);
      else if (retryHolder) pollReady(target, true);
    }
    const results = await dispatched;
    return connection.current() && results.every(result => result.status === 'fulfilled');
  }

  return {
    coordinatorLifecycle: (action: CoordinatorLifecycleAction) => request(deps.connect(), FACTORY_COORDINATOR_LIFECYCLE_PATH, action),
    stopNow: (sessionId: string, force: boolean, interruptPending = false, launchSeq?: number, closeWorkItemId?: string, closeOperationId?: string) =>
      request(deps.connect(), STOP_NOW_PATH, { session_id: sessionId, force, interrupt_pending: interruptPending,
        close_work_item_id: closeWorkItemId, close_operation_id: closeOperationId } satisfies StopRequest, launchSeq),
    stopAllNow: () => request(deps.connect(), STOP_ALL_NOW_PATH, {}),
    /* Pause: Cowork stops the agent's running turn, then the agent writes its resume card. */
    stop: (sessionId: string, launchSeq?: number, closeWorkItemId?: string, closeOperationId?: string) =>
      request(deps.connect(), STOP_NOW_PATH, { session_id: sessionId, how: 'wrap_up', force: false, interrupt_pending: false,
        close_work_item_id: closeWorkItemId, close_operation_id: closeOperationId } satisfies StopRequest, launchSeq),
    stopAll: () => request(deps.connect(), STOP_ALL_NOW_PATH, { how: 'wrap_up' } satisfies StopAllRequest),
    ready: () => request(deps.connect(), STOP_READY_PATH, {}),
    clear() {
      generation++;
      holderRetryMs = pollMs;
      clearTimeout(readyTimer);
      for (const timer of reports) clearTimeout(timer);
      reports.clear();
      for (const sessionId of watching.keys()) forget(sessionId);
      wrapUpsTyped.clear();
      wrapUpsInFlight.clear();
      wrapUpsAfterKey.clear();
      codexCommandsEnded.clear();
    },
  };
}

export type AgentStops = ReturnType<typeof createAgentStops>;
