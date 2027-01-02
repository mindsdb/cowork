import { applyAddonEvent } from './addons';
import { trackArtifactBuilt as _trackArtifactBuilt, trackTokenCapHit as _trackTokenCapHit } from './analytics';
import { artifactIdentity } from './artifactIdentity';
import { browserStep, withBrowserStep } from './browserSession';
import { BROWSER_ACTION_BADGE, BROWSER_TOOL, browserActionLabel, browserActionStep } from './browserSteps';
import { parseFigureSources } from './figureSources';
import { parseServedModels } from './servedModels';
import { addStepSources, isStepSourcesEvent, parseStepSources, parseWebSources } from './webSources';
import { GENERATE_IMAGE_TOOL, generatedImagesFromEvent } from './generatedImage';
import i18n from '../../lib/i18n';

/* User-facing copy, translated when the event is reduced (never at import). */
const tr = (key, vars) => i18n.t(`messages.responseStream.${key}`, { ns: 'projects', ...vars });

/* The turn-failure codes that count as a paywall impression (token_cap_hit);
   see the `response.failed` branch for why each is in or out. */
const TOKEN_CAP_CODES = new Set([
  'token_limit',
  'included_allowance_exhausted',
  'model_access_denied',
  'window_allowance_exhausted',
  'model_not_in_tier',
]);

// Anton /v1/responses → ThinkingStep adapter.
//
// Anton's SSE stream emits one of three top-level event types:
//
//   response.created            — initial; carries response.id + conversation_id
//   response.in_progress        — wraps everything during work; the
//                                 actual sub-event is in `thought_role`:
//                                   thought.scratchpad.start
//                                   thought.scratchpad.end       (cell input)
//                                   thought.progress             (phase markers)
//                                   thought.scratchpad.result    (cell output)
//   response.output_text.delta  — body text streaming, `delta` field
//   response.answer_reset       — a forced continuation supersedes the
//                                 answer so far; the next delta replaces it
//   response.answer_restore     — that continuation handed back instead of
//                                 replacing; carries the set-aside answer
//   response.first_take.delta   — the instant first take: a short
//                                 placeholder reply on a fast model, shown
//                                 until the final answer starts, Anton asks
//                                 the user, or the turn ends. `.done` ends
//                                 it, `.cleared` takes it off screen. Never
//                                 persisted, so only a live turn has one.
//   response.browser_session_opened — the agent opened the person's
//                                 browser; carries `session_id` and, when the
//                                 agent asks to open the pane, `show` → one
//                                 Browser step per session
//   response.artifact_created   — an artifact this turn produced (any type);
//                                 carries an `artifact` payload → one card
//   response.figure_sources     — where each figure in the final answer came
//                                 from; sent once, before response.completed
//   response.web_sources        — the web search the answer rests on (query,
//                                 timing, route, numbered sources the answer
//                                 cites as [n]); sent once, before the answer.
//                                 With origin "agent_step": the sources one of
//                                 the agent's steps found, added to the turn
//   thought.tool_call.result    — (under response.in_progress) a tool's own
//                                 result, today only generate_image's: the
//                                 image it wrote → one inline `Image` step
//   response.artifact_check     — the agent asks the open preview to check an
//                                 artifact; answered by lib/artifactCheck,
//                                 never a step
//   response.completed | failed — terminal
//
// We collapse each scratchpad cell (start → end → progress → result) into
// a single ThinkingStep. response.artifact_created produces a separate
// "Artifact" step (card) — the single, deterministic source of artifact
// cards for every type, emitted by the harness at turn end and replayed
// identically on reload.
//
// Usage:
//
//   let state = initialStreamState();
//   for await (const event of stream) {
//     state = reduceStream(state, event);
//   }
//
// The reducer is pure — same input = same output, no side effects, no
// time reads. Callers pass `now` (defaults to Date.now) so tests can
// inject a clock.

/** A first take that has left the screen. Kept as a marker rather than null,
 *  so a take frame that arrives after it (late, or replayed on reconnect)
 *  can't bring it back. */
const CLEARED_TAKE = Object.freeze({ text: '', done: true, cleared: true });

/** The first take to show, or null. */
export function visibleFirstTake(firstTake) {
  return firstTake && !firstTake.cleared && firstTake.text ? firstTake : null;
}

/**
 * When a turn that ran on screen ended, for its finished "Worked for" time.
 * The live counter ticks on this machine's clock until the terminal event
 * arrives, so the finished time runs at least that long: ending at the
 * server's stamp alone would come out shorter by however late the event
 * arrived, and the time would visibly drop as the turn finished.
 *
 * An event much later than its stamp means the stream dropped, as when a
 * server restart cut a run, and reached this screen only on reconnecting.
 * The local clock then measured the outage, so the server's stamp wins.
 */
const LATE_END_MS = 10_000;

export function liveTurnEndedAt(endedAt, now = Date.now()) {
  if (endedAt == null) return now;
  return now - endedAt > LATE_END_MS ? endedAt : Math.max(endedAt, now);
}

export function initialStreamState() {
  return {
    responseId: null,
    conversationId: null,
    /** 'pending' | 'thinking' | 'streaming' | 'done' | 'error' */
    status: 'pending',
    startedAt: null,
    /** When the turn finished, off its terminal event; null while it runs. */
    endedAt: null,
    /** ThinkingStep[] in order */
    steps: [],
    /** Live "train of thought" text that isn't part of the final answer
     *  (extended-thinking / reasoning deltas). A single ephemeral burst —
     *  NOT a step, so it never accumulates into the persisted steps list.
     *  `{ text, startedAt, kind? } | null`. `kind: 'model_wait'` marks the server's
     *  still-working status while a model call is silent; any other
     *  event clears it, an ask_user question included. Cleared whenever
     *  body text starts streaming or the turn finishes. */
    currentThought: null,
    /** Streaming/finished body text (markdown): the current round's text.
     *  Shown as the answer only once `bodyIsAnswer` (see `answerBody`);
     *  until then it is the live Note step (ENG-3554). */
    bodyText: '',
    /** Whether `bodyText` is the final answer rather than narration. Set
     *  once it looks like an answer, the gate wrote it, or the turn
     *  completed; a tool starting after it turns it back into a Note. */
    bodyIsAnswer: false,
    /** The first take that the answer replaced, kept until the round ends so
     *  a wrong guess (a tool starts after the text) can bring it back. */
    takeBeforeAnswer: null,
    /** Retained ranges into the server's answer, including text hidden at
     *  tool starts in sourceLength. Reset replaces that source; restore
     *  prepends to it. This keeps the live offsets exact even when its body
     *  is no longer a suffix of the saved answer.
     *  @type {import('./figureSources').BodyTextMap} */
    bodyTextMap: { sourceLength: 0, ranges: [] },
    /** The instant first take: what the user reads until the final answer,
     *  a question, or the turn's end takes its place.
     *  `{ text, done } | null`. Never part of the answer. */
    firstTake: null,
    /** Harness/agent ID from `response.created` (e.g. 'anton'). */
    harness: null,
    /** Surfaced for diagnostics if a failure event arrives. */
    error: null,
    /** Stable failure code from `response.failed` (e.g. 'token_limit'). */
    errorCode: null,
    /** Persisted assistant Message's id, off `response.completed`/
     *  `response.failed`'s root (same placement as conversation_id/harness
     *  on `response.created` — see _inject_created/_inject_completion_id
     *  server-side). Null when the turn persisted nothing (an empty turn,
     *  or a probe turn that never reached the point of saving one). */
    assistantMessageId: null,
    /** Persisted user Message's id, off `response.created`'s root. The
     *  client appends the user's row optimistically on send, so this is the
     *  only thing that gives that row a real id during its own turn. Null on
     *  a producer that persists no user row (the probe path). */
    userMessageId: null,
    /** Why a finished turn stopped early, off `response.completed`'s
     *  `incomplete_details.reason` (e.g. 'spend_ceiling'). Null when it finished. */
    incompleteReason: null,
    /** Where each figure in the final answer came from and the steps it
     *  names, off `response.figure_sources` (lib/figureSources), as sent: its
     *  offsets index `answerText`. Null when the turn sent none: an answer
     *  with no figure, or a server that predates the event. */
    figureSources: null,
    /** Which model answered a reply on a router, off `response.served_models`
     *  (lib/servedModels). Null when the turn sent none. */
    servedModels: null,
    /** The web search the turn's answer rests on, off `response.web_sources`
     *  (lib/webSources): `{ query, searchMs, route, sources }`. The answer
     *  cites a source as [n]; which ones it has cited is read from the answer
     *  text (citedSourceNumbers). Null when the turn sent none: no search, or
     *  a server that predates the event. */
    webSources: null,
    /** The server is still searching the web for this turn: its searching
     *  step (`thought.progress`, phase `web_search`), `{ query, startedAt }`.
     *  The evidence panel shows it as its searching line. Cleared when the
     *  sources arrive, when the answer starts without them, or at the end. */
    webSearching: null,
    /** The sources the agent's steps found, off `response.web_sources`
     *  updates with `origin: "agent_step"` (lib/webSources StepSources):
     *  numbered turn-wide, each listed under the step that found it. Null
     *  when no step searched. */
    stepSources: null,
    /** The answer the server saved, off `response.completed`: every round's
     *  text, narration before a tool call included, where `bodyText` keeps
     *  only what came after the last tool call plus any restored answer.
     *  Null until the turn completes, or when the event carries no text. */
    answerText: null,
  };
}

/** The answer text a `response.completed` event carries, or null. */
function completedAnswerText(event) {
  const text = event.response?.output?.[0]?.content?.[0]?.text;
  return typeof text === 'string' ? text : null;
}

/** Replace (immutably) the trailing scratchpad step regardless of its
 *  status. The .result event arrives *after* scratchpad_done in some
 *  flows, so requiring in_progress here would silently drop the output.
 *
 *  Use this only as a fallback. When the upstream event carries a
 *  `tool_use_id`, prefer `patchScratchpadStepById` — multi-cell turns
 *  (LLM emits start/end for cells A,B,C upfront then anton dispatches
 *  them sequentially) need result events correlated to their source by
 *  id, otherwise A's result patches step C and the cells appear mixed.
 */
function patchLastScratchpadStep(steps, patch) {
  if (steps.length === 0) return steps;
  const idx = steps.length - 1;
  const last = steps[idx];
  if (!last._isScratchpad) return steps;
  const next = steps.slice();
  next[idx] = { ...last, ...patch };
  return next;
}

/** Patch the scratchpad step whose `_toolUseId` matches the given id.
 *  Returns the original list if no match. Used when the upstream
 *  event carries an explicit tool_use_id (modern server) so multi-
 *  cell turns no longer cross-attribute output between cells. */
function patchScratchpadStepById(steps, toolUseId, patch) {
  if (!toolUseId) return null;
  const idx = steps.findIndex(
    (s) => s && s._isScratchpad && s._toolUseId === toolUseId
  );
  if (idx === -1) return null;
  const next = steps.slice();
  next[idx] = { ...steps[idx], ...patch };
  return next;
}

/** Close any still-open inspectable step on terminal stream events
 *  (`response.completed` / `response.failed`). Keep this scoped to step
 *  types whose lifetime is owned by this adapter — scratchpad cells, tool
 *  calls and their ToolProgress rows — so future progress/artifact step
 *  types can define their own terminal behavior. */
function closeOpenInspectableSteps(steps, completedAt) {
  return closeOpenSteps(
    steps,
    completedAt,
    (step) => step._isScratchpad || step._isToolCall || step.badge === 'ToolProgress' || step.badge === BROWSER_ACTION_BADGE || step.badge === 'Memory',
  );
}

/** First line of `text`, cut to 70 characters, for a step label. */
function labelPreview(text) {
  const first = String(text || '').trim().split('\n')[0];
  return first.length > 70 ? first.slice(0, 67) + '…' : first;
}

/** Row label for a memory tool call (memorize, recall, recall_skill). `args`
 *  is the tool's input, null until thought.*.end delivers it. */
function memoryStepLabel(toolName, args) {
  if (toolName === 'recall_skill') {
    const label = labelPreview(args?.label);
    return label ? tr('memory.loadingSkill', { label }) : tr('memory.loadingASkill');
  }
  if (toolName.includes('recall')) {
    const query = labelPreview(args?.query);
    return query ? tr('memory.searchingFor', { query }) : tr('memory.searching');
  }
  const entries = Array.isArray(args?.entries) ? args.entries : [];
  if (entries.length > 1) return tr('memory.savingNotes', { count: entries.length });
  const text = labelPreview(entries[0]?.text);
  return text ? tr('memory.savingText', { text }) : tr('memory.saving');
}

/** Close open ToolProgress rows — only the given tool's when `toolUseId`
 *  is set, else every tool's. A row is one step line a running tool
 *  announced (`thought.tool_call.progress`); it ends when that tool
 *  announces the next line, asks the user, or finishes. `patch` adds
 *  fields to the closed row (e.g. the tool's failure verdict). */
function closeOpenToolProgress(steps, completedAt, toolUseId = null, patch = null) {
  return closeOpenSteps(
    steps,
    completedAt,
    (step) => step.badge === 'ToolProgress' && (!toolUseId || step._scratchpadTabId === toolUseId),
    patch,
  );
}

/** Mark every `in_progress` step that matches `predicate` completed at
 *  `completedAt`, merging `patch` into it. Returns the original array when
 *  nothing matched, so callers keep reference equality for no-ops. */
function closeOpenSteps(steps, completedAt, predicate, patch = null) {
  let changed = false;
  const next = steps.map((step) => {
    if (step?.status !== 'in_progress' || !predicate(step)) return step;
    changed = true;
    return { ...step, status: 'completed', completedAt, ...patch };
  });
  return changed ? next : steps;
}

/** Same but only acts on the trailing in-progress scratchpad — used
 *  by scratchpad_done progress markers before the result event may
 *  have arrived. */
function closeOpenScratchpadStep(steps, completedAt) {
  if (steps.length === 0) return steps;
  const idx = steps.length - 1;
  const last = steps[idx];
  if (!last._isScratchpad || last.status !== 'in_progress') return steps;
  const next = steps.slice();
  next[idx] = { ...last, status: 'completed', completedAt };
  return next;
}

/** Build a descriptive label for a tool-call step from the
 *  tool name and its arguments dict. Shows a preview of the actual
 *  command/code so the user can see what's running at a glance. */
function toolCallLabel(name, args) {
  const preview =
    args.command || args.code || args.path || args.pattern ||
    args.query || args.url || args.content || '';
  if (!preview) return name;
  // First line only, truncated.
  const first = String(preview).split('\n')[0];
  const short = first.length > 70 ? first.slice(0, 67) + '…' : first;
  return `${name}: ${short}`;
}

/** Truncate accumulated thought/reasoning text to its last meaningful
 *  line, for display as a single live "current thought" line. */
export function truncateLabel(text) {
  if (!text) return tr('reasoning');
  // Take the last meaningful line (reasoning streams append).
  const lines = text.trim().split('\n').filter(Boolean);
  const last = lines[lines.length - 1] || '';
  return last.length > 80 ? last.slice(0, 77) + '…' : last || tr('reasoning');
}

// ── Narration vs answer (ENG-3554) ─────────────────────────────────
// Anton writes text in every round: a line before a tool call ("Let me
// check X first…") and, in the last round, the answer. While a round's text
// streams we can't yet know which it is, so it starts as a live Note step and
// becomes the answer once it plainly is one. That way the answer area changes
// once, from the first take to the answer, instead of filling with narration,
// emptying at the tool call, and filling again.

/** Past this, a round's text reads as an answer, not a one-line note. */
const ANSWER_MIN_CHARS = 280;
/** Structure narration never has: a list, a heading, a table, a quote or a
 *  code fence. */
const ANSWER_STRUCTURE = /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|```)/;
const PARAGRAPH_BREAK = /\n\s*\n/;
/** Before any tool has run, Anton's opening narration can run to a couple of
 *  sentences or two short paragraphs ("I'll build you X — …\n\nLet me start
 *  by…"), so length alone needs to be far longer there. */
const OPENING_ANSWER_MIN_CHARS = 800;

/** Whether a round's text so far is plainly the answer. In the opening round
 *  (no tool has run yet) only structure or real length counts; after a tool,
 *  narration is a line, so a paragraph or a few sentences already reads as
 *  the answer. */
export function looksLikeAnswer(text, { opening = false } = {}) {
  const t = (text || '').trim();
  if (ANSWER_STRUCTURE.test(t)) return true;
  if (opening) return t.length >= OPENING_ANSWER_MIN_CHARS;
  return t.length >= ANSWER_MIN_CHARS || PARAGRAPH_BREAK.test(t);
}

/** Whether no tool has run yet this turn: every step so far is a Note. */
function inOpeningRound(steps) {
  return steps.every((step) => step.badge === NOTE_BADGE);
}

/** The text to show as the answer: none while it is still narration. */
export function answerBody(state) {
  return state?.bodyIsAnswer ? state.bodyText : '';
}

// Anton's opening line says what it is about to do, which is what the first
// take on screen has just said. While the take shows, that opening Note reads
// as one of these instead, so the turn doesn't say the same thing twice. Each
// is generic on purpose: it must never claim progress that hasn't happened.
// Live only: the take is never saved, so a reloaded turn shows Anton's own
// line, which is then the only acknowledgement there is (ENG-3554).
export const STAND_IN_PHRASES = Object.freeze([
  'Getting started…',
  'Working on it…',
  'On it…',
  'Getting things ready…',
  'Setting things up…',
  'Gathering what I need…',
  'Lining up the first steps…',
  'Planning the approach…',
  'Sorting out the details…',
  'Laying the groundwork…',
  'Thinking it through…',
  'Mapping out the steps…',
  'Getting the pieces together…',
  'Starting on the first part…',
  'Taking a first pass…',
  'Working through it…',
  'Rolling up my sleeves…',
  'Warming up…',
  'Getting oriented…',
  'First things first…',
]);

/** One phrase per turn, chosen from its id: random to the reader, stable for
 *  the turn (the reducer stays pure, and the phrase never flickers). */
export function standInPhrase(seed) {
  const text = String(seed ?? '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  const index = hash % STAND_IN_PHRASES.length;
  return tr(`standIn.${index}`, { defaultValue: STAND_IN_PHRASES[index] });
}

/** What a step shows: a Note's stand-in phrase when it has one, else its label. */
export function stepDisplayLabel(step) {
  return step?.standIn || step?.label || '';
}

const NOTE_BADGE = 'Note';
const isLiveNote = (step) => step?.badge === NOTE_BADGE && step.status === 'in_progress';

/** Steps with the round's narration as the trailing live Note. The turn's
 *  opening Note, written while the first take is on screen, carries a
 *  stand-in phrase to show instead (see STAND_IN_PHRASES). */
function withLiveNote(state, text, eventTs) {
  const { steps } = state;
  const last = steps.at(-1);
  if (isLiveNote(last)) return [...steps.slice(0, -1), { ...last, label: text.trim() }];
  const opening = steps.length === 0 && visibleFirstTake(state.firstTake) !== null;
  return [...steps, {
    id: `note-${steps.length + 1}`,
    label: text.trim(),
    badge: NOTE_BADGE,
    icon: 'note',
    status: 'in_progress',
    startedAt: eventTs,
    completedAt: null,
    ...(opening ? { standIn: standInPhrase(state.responseId || state.conversationId || state.startedAt) } : {}),
  }];
}

/** Steps without the round's live Note (its text became the answer). */
function withoutLiveNote(steps) {
  return isLiveNote(steps.at(-1)) ? steps.slice(0, -1) : steps;
}

/** The round's text becomes the answer: its Note goes, the first take
 *  steps aside. The one switch the answer area makes. The take is kept
 *  aside, so a guess that turns out wrong (a tool starts after the text) can
 *  give it back. */
function promoteToAnswer(state) {
  if (state.bodyIsAnswer || !state.bodyText.trim()) return state;
  const shown = visibleFirstTake(state.firstTake);
  return {
    ...state,
    bodyIsAnswer: true,
    steps: withoutLiveNote(state.steps),
    // An answer that starts without sources has no search left to show.
    webSearching: null,
    firstTake: CLEARED_TAKE,
    takeBeforeAnswer: shown ? state.firstTake : null,
  };
}

/** The round's text while it is still a Note, for the live row to carry: if
 *  the stream is cut off there, it becomes the turn's partial answer. */
export function roundText(state) {
  return state?.bodyIsAnswer ? '' : (state?.bodyText || '');
}

/** A live row whose stream ended without the reducer seeing the end (a
 *  dropped connection): the text it was still writing is the partial answer,
 *  not a Note. Drops the carried `_roundText` either way. */
export function settleStreamingRow(row) {
  const { _roundText: text, ...rest } = row;
  if (rest.content || !text?.trim()) return rest;
  return { ...rest, content: text, steps: withoutLiveNote(rest.steps || []) };
}

/** The turn is over, however it ended (completed, failed, or the stream cut
 *  off): text still being written is all the answer there is, so it shows as
 *  the answer rather than staying a Note. */
export function settleRound(state) {
  return promoteToAnswer(state);
}

/** Whether a progress marker announces a tool starting: the `tool_start` /
 *  `scratchpad_start` phases, or the tool's own announcement carrying its
 *  tool_use_id. */
function startsTool(event) {
  if (event.phase === 'tool_start' || event.phase === 'scratchpad_start') return true;
  return !event.phase && !event.subtype && typeof event.tool_use_id === 'string' && event.tool_use_id !== '';
}

/** A tool call is starting mid-turn — compute the steps/bodyText patch for it.
 *
 *  Any text that streamed before this tool call was narration ("let me check
 *  X first…"), NOT the final answer: the model is about to act on a tool
 *  result and keep going (see anton's tool loop). It stays in the steps as a
 *  finished Note, in order before the tool's own step, and bodyText resets so
 *  only the FINAL round's text (the one with no tool call after it) ends up as
 *  the answer. Text that had already been taken for the answer (a long
 *  narration) goes back to being a Note the same way.
 *
 *  The tool call also seals the current reasoning burst: currentThought is
 *  reset to null so a burst that resumes after the tool starts fresh rather
 *  than appending to the pre-tool one (ENG-1108). */
function sealRoundOnToolStart(state, eventTs) {
  const narration = (state.bodyText || '').trim();
  if (!narration) return { currentThought: null, bodyIsAnswer: false, takeBeforeAnswer: null };
  // Text taken for the answer was narration after all: the first take it
  // replaced comes back, and the line reads as a step like any other.
  const restored = state.bodyIsAnswer && state.takeBeforeAnswer ? state.takeBeforeAnswer : null;
  const steps = withoutLiveNote(state.steps);
  const live = state.steps.at(-1);
  const opening = steps.length === 0 && (restored !== null || (isLiveNote(live) && live.standIn));
  const standIn = isLiveNote(live) && live.standIn
    ? live.standIn
    : opening ? standInPhrase(state.responseId || state.conversationId || state.startedAt) : null;
  const note = isLiveNote(live)
    ? { ...live, label: narration, status: 'completed', completedAt: eventTs }
    : { id: `note-${state.steps.length + 1}`, label: narration, badge: NOTE_BADGE, icon: 'note', status: 'completed', startedAt: eventTs, completedAt: eventTs };
  return {
    steps: [...steps, standIn ? { ...note, standIn } : note],
    currentThought: null,
    bodyText: '',
    bodyIsAnswer: false,
    bodyTextMap: { ...state.bodyTextMap, ranges: [] },
    takeBeforeAnswer: null,
    ...(restored ? { firstTake: restored } : {}),
  };
}

function safeJsonParse(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Extract a single string-typed field from a possibly-truncated JSON
 *  blob. The server clips `content` at ~2KB, so JSON.parse fails for
 *  long scratchpad cells; we still want the leading metadata. */
function extractJsonString(text, field) {
  if (typeof text !== 'string') return null;
  // Match "field": "<chars-with-escapes-up-to-next-unescaped-quote>"
  const re = new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`);
  const m = text.match(re);
  if (!m) return null;
  // Unescape standard JSON escapes.
  try { return JSON.parse('"' + m[1] + '"'); } catch { return m[1]; }
}

/** Extract a top-level field from a possibly-truncated JSON blob.
 *  Falls back to a regex pull when full parse fails. */
function bestEffortField(text, field) {
  const parsed = safeJsonParse(text);
  if (parsed && typeof parsed[field] === 'string') return parsed[field];
  if (parsed && parsed[field] != null) return parsed[field];
  return extractJsonString(text, field);
}

/** Classify a finished cell as 'ok' | 'timeout' | 'error'. Prefer the
 *  server-provided `cell_status` (cowork-server derives it from the cell's
 *  structured error field); fall back to deriving from the parsed cell so
 *  older servers still distinguish a killed cell from a clean one. */
function deriveCellStatus(serverStatus, parsedCell) {
  if (serverStatus === 'ok' || serverStatus === 'timeout' || serverStatus === 'error') {
    return serverStatus;
  }
  const err = parsedCell && typeof parsedCell.error === 'string' ? parsedCell.error : '';
  if (!err) return 'ok';
  const low = err.toLowerCase();
  if (low.includes('timed out') || low.includes('of inactivity') || low.includes('cell killed')) {
    return 'timeout';
  }
  return 'error';
}

/**
 * Reduce one parsed SSE event onto the running state.
 *
 * @param {object} state    — previous state (treat as immutable)
 * @param {object} event    — { type, ...data } where data is the parsed JSON
 *                            from the SSE `data:` line
 * @param {() => number} [now] — clock injection for tests
 * @returns {object} new state
 */
export function reduceStream(state, event, now = Date.now, { replay = false } = {}) {
  if (!event || typeof event !== 'object') return state;
  const type = event.type;

  // Wall-clock timestamp the server stamped on this event. Live
  // streams: equals (≈) Date.now() at arrival. Historical replays:
  // the original moment the event was yielded. Without this, replay
  // collapses every `now()` to the same JS-tick value and reasoning
  // / execution durations all read as 0ms. Falls back to the live
  // clock when an event lacks `at_ms` (older persisted streams).
  // A preview check the agent asked for (ENG-4207) is answered by
  // lib/artifactCheck, never shown: it is not a step, and it is not news
  // about the turn either, so it leaves even a model-wait line in place.
  if (type === 'response.artifact_check') return state;

  const eventTs = (typeof event.at_ms === 'number' && Number.isFinite(event.at_ms))
    ? event.at_ms
    : now();

  /* A model-wait line says only that a silent model call is still open. Any
   * other event is newer news, so it drops the line before it is handled: a
   * tool or scratchpad frame leaves no stale status behind, a question shows
   * without a model-wait line over it, and a reasoning delta starts a fresh
   * burst instead of appending to the status. */
  if (state.currentThought?.kind === 'model_wait'
    // A message the person added is not news from the model.
    && type !== 'response.addon'
    && !(type === 'response.in_progress'
      && event.thought_role === 'thought.progress'
      && event.phase === 'model_wait')) {
    state = { ...state, currentThought: null };
  }

  // ── Lifecycle ─────────────────────────────────────────────────────
  if (type === 'response.created') {
    return {
      ...state,
      responseId: event.response?.id ?? state.responseId,
      conversationId: event.conversation_id ?? state.conversationId,
      harness: event.harness ?? state.harness,
      userMessageId: event.user_message_id ?? state.userMessageId,
      // The event's own stamp, so a replayed turn keeps the time it ran,
      // not the moment the chat was reopened.
      startedAt: state.startedAt ?? eventTs,
      status: 'thinking',
    };
  }

  if (type === 'response.completed') {
    // The last round's text is the answer, however short.
    state = promoteToAnswer(state);
    return {
      ...state,
      steps: closeOpenInspectableSteps(state.steps, eventTs),
      status: 'done',
      endedAt: eventTs,
      currentThought: null,
      firstTake: CLEARED_TAKE,
      assistantMessageId: event.assistant_message_id ?? state.assistantMessageId,
      webSearching: null,
      incompleteReason: event.response?.status === 'incomplete'
        ? (event.response.incomplete_details?.reason || null)
        : null,
      answerText: completedAnswerText(event) ?? state.answerText,
    };
  }

  if (type === 'response.cancelled') {
    // Someone pressed Stop. The live stream ends this way, and the server saves
    // the same event with the turn, so a reload reads it as stopped too and
    // ends its time at the Stop (ENG-4345). What it wrote so far is its answer.
    state = promoteToAnswer(state);
    return {
      ...state,
      steps: closeOpenInspectableSteps(state.steps, eventTs),
      status: 'done',
      endedAt: eventTs,
      currentThought: null,
      firstTake: CLEARED_TAKE,
      webSearching: null,
      incompleteReason: 'user_stopped',
    };
  }

  if (type === 'response.failed') {
    // Key upgrade-intent signal: the turn was blocked on credits. Fire once
    // here, on receipt — not in the render path (ChatView), which re-runs every
    // paint.
    //
    // All THREE out-of-credits codes count, because each one is a paywall
    // impression and they are simply different ways of being out of credits:
    //   token_limit                   a drained wallet mid-turn (the original
    //                                 ENG-385 signal)
    //   included_allowance_exhausted  the free allowance is spent, not
    //                                 the wallet (ENG-1537). Splitting it out
    //                                 into its own code would otherwise have
    //                                 silently dropped it from this metric —
    //                                 and a never-topped-up org is precisely
    //                                 the cohort this exists to measure, since
    //                                 `_enabled_aware_default` steers it onto
    //                                 the free-bucket model.
    //   model_access_denied           legacy per-model credit denial (ENG-1533).
    //                                 It renders its own "needs credits" card,
    //                                 so it was a paywall impression with no
    //                                 impression event at all.
    //
    // Five codes are deliberately NOT counted. `model_disabled` — an admin
    // turned the model off, and credits do not unlock it, so it is not upgrade
    // intent. `rate_limited` — a velocity limit was never upgrade intent, and
    // counting it would inflate the signal with users who already pay.
    // `free_serving_paused`: a fleet-wide pause of free Air, not this user's cap.
    // `model_restricted`: an org admin's model rule, which credits do not lift.
    // `budget_exceeded`: a spent budget, which credits do not lift either.
    //
    // ENG-4186 adds the two paid-plan stops, each a paywall impression too:
    //   window_allowance_exhausted    a Plus or Pro window is used up and the
    //                                 wallet cannot carry the task past it
    //   model_not_in_tier             the plan does not cover the model and
    //                                 the wallet cannot pay for it
    //
    // One event carrying `reason` rather than three events, so the impression
    // stays a single series and keeps this once-per-receipt guarantee.
    // A failed turn keeps the text it got as its (partial) answer.
    state = promoteToAnswer(state);
    if (!replay && TOKEN_CAP_CODES.has(event.code)) {
      try { _trackTokenCapHit(event.code); }
      catch { /* analytics must never break streaming */ }
    }
    return {
      ...state,
      steps: closeOpenInspectableSteps(state.steps, eventTs),
      status: 'error',
      endedAt: eventTs,
      error: event.error || event.message || tr('responseFailed'),
      // Stable wire code (e.g. 'token_limit') so the renderer can show a
      // richer affordance — the out-of-credits card — instead of plain text.
      errorCode: event.code || null,
      webSearching: null,
      currentThought: null,
      firstTake: CLEARED_TAKE,
      // Present only when a partial assistant row was persisted before the
      // failure — absent otherwise, not null-vs-unset here since
      // the wire frame itself omits the field in that case.
      assistantMessageId: event.assistant_message_id ?? state.assistantMessageId,
    };
  }

  if (type === 'response.output_text.delta') {
    const delta = typeof event.delta === 'string' ? event.delta : '';
    if (!delta) return state;
    const { sourceLength, ranges } = state.bodyTextMap;
    const end = sourceLength + delta.length;
    const last = ranges.at(-1);
    // Consecutive deltas belong to one retained segment, regardless of how
    // the transport chunks them. Hidden narration leaves a gap instead.
    const nextRanges = last?.[1] === sourceLength
      ? [...ranges.slice(0, -1), [last[0], end]]
      : [...ranges, [sourceLength, end]];
    // The model has moved from thinking to writing — end the current
    // thought burst. Until the text is plainly the answer it is a live Note
    // step and the first take stays; the gate's own reply is always the
    // answer (ENG-3554).
    const next = {
      ...state, status: 'streaming', bodyText: state.bodyText + delta, currentThought: null,
      bodyTextMap: { sourceLength: end, ranges: nextRanges },
    };
    if (next.bodyIsAnswer || state.harness === 'cowork-direct'
      || looksLikeAnswer(next.bodyText, { opening: inOpeningRound(state.steps) })) {
      return promoteToAnswer(next);
    }
    if (!next.bodyText.trim()) return next;
    return { ...next, steps: withLiveNote(state, next.bodyText, eventTs) };
  }

  // The instant first take. Once Anton has spoken, asked the user, or the
  // turn has ended, a late frame is ignored rather than putting a
  // placeholder back.
  if (type === 'response.first_take.delta') {
    const delta = typeof event.delta === 'string' ? event.delta : '';
    if (!delta || state.firstTake?.cleared || state.firstTake?.ended || state.status === 'done' || state.status === 'error') return state;
    return { ...state, firstTake: { text: (state.firstTake?.text || '') + delta, done: false } };
  }
  if (type === 'response.first_take.done') {
    if (!state.firstTake || state.firstTake.cleared) return state;
    return { ...state, firstTake: { ...state.firstTake, done: true } };
  }
  // The server has stopped writing the take. It does not decide when the take
  // leaves the screen: that is the answer starting, a question, or the turn's
  // end, all handled here. An older server sends this on Anton's first
  // narration, which must not take the take away with it (ENG-3554), so it
  // only ends the text: no later frame can add to it.
  if (type === 'response.first_take.cleared') {
    if (!state.firstTake || state.firstTake.cleared) return state;
    return { ...state, firstTake: { ...state.firstTake, done: true, ended: true } };
  }

  // Anton's completion verifier forced a continuation, so the text that
  // follows replaces the answer streamed so far instead of continuing it.
  // Appending both is what lets one message contradict itself with no way to
  // tell which half is current. `steps` deliberately survive: the superseded
  // attempt's tool calls really did happen. The server only sends this
  // immediately before the replacement text, so the bubble is never left
  // empty, and a continuation that never speaks sends nothing at all.
  if (type === 'response.answer_reset') {
    // The replacement is an answer too: it streams straight into the answer.
    return { ...state, bodyText: '', bodyIsAnswer: true, bodyTextMap: { sourceLength: 0, ranges: [] }, currentThought: null };
  }

  // The continuation never delivered the replacement the boundary promised —
  // it handed back and explained instead — so the answer that was set aside
  // comes back in front of whatever has streamed since. The server carries the
  // text because this side threw it away.
  if (type === 'response.answer_restore') {
    const text = typeof event.text === 'string' ? event.text : '';
    if (!text) return state;
    const { sourceLength, ranges } = state.bodyTextMap;
    const restoredRanges = ranges.map(([start, end]) => [start + text.length, end + text.length]);
    if (restoredRanges[0]?.[0] === text.length) restoredRanges[0][0] = 0;
    else restoredRanges.unshift([0, text.length]);
    // The set-aside answer is back, so it is the answer, not narration.
    return promoteToAnswer({
      ...state, bodyText: text + state.bodyText, bodyIsAnswer: false,
      bodyTextMap: { sourceLength: sourceLength + text.length, ranges: restoredRanges },
    });
  }

  /* The agent opened the person's shared browser: a Browser step that names
     the session, which the chat's pane can show and a click reopens. */
  if (type === 'response.browser_session_opened') {
    const step = browserStep(event, eventTs);
    if (!step) return state;
    return { ...state, steps: withBrowserStep(state.steps, step) };
  }

  // Inline artifact card. The harness emits one of these at turn end for
  // every artifact the turn produced (any type — HTML, dataset, doc,
  // image…), detected via the artifacts-dir diff, and replays them
  // identically on reload. This is the single, deterministic source of
  // artifact cards. Deduped by slug/path so a replay can't double a card.
  if (type === 'response.artifact_created') {
    const art = (event.artifact && typeof event.artifact === 'object') ? event.artifact : {};
    const key = art.slug || art.file_path || art.path || '';
    if (key && state.steps.some((s) => s.badge === 'Artifact' && s._artifactKey === key)) {
      return state;
    }
    const filePath = art.file_path || art.path || '';
    const step = {
      id: `artifact-${art.slug || state.steps.length + 1}`,
      label: art.title || art.slug || tr('artifact'),
      badge: 'Artifact',
      // The artifact card's own glyph, so the row and the card match.
      icon: 'doc',
      status: 'completed',
      startedAt: eventTs,
      completedAt: eventTs,
      data: {
        // Keep the server card intact. Artifact capabilities and addressing
        // evolve together (id, draftUrl, artifactKey, access policy,
        // and future fields); copying a hand-maintained subset here made a
        // just-created artifact lose edit/review support until the panel was
        // reloaded from the artifacts endpoint.
        ...art,
        title: art.title || art.slug || 'Artifact',
        file_path: filePath,
        path: filePath,
        ext: art.ext || '',
        action: art.type || 'artifact',
        // Preserve the stable legacy shape for consumers that use truthiness.
        id: art.id || '',
        slug: art.slug || '',
        publishedUrl: art.publishedUrl || '',
        projectId: art.projectId || '',
        projectName: art.projectName || '',
        // Needed to render an inline thumbnail / in-app preview for image
        // artifacts (ENG-1998) — without it the card has no URL to fetch
        // bytes from until the artifact is reopened from the persisted list.
        serveUrl: art.serveUrl || '',
      },
      output: null,
      result: null,
      _artifactKey: key,
      _isScratchpad: false,
      _scratchpadTabId: null,
    };
    if (!replay) {
      try { _trackArtifactBuilt(art.type || 'unknown', artifactIdentity(art) || art.id || ''); }
      catch { /* analytics must never break streaming */ }
    }
    return { ...state, steps: [...state.steps, step] };
  }

  // Inline skill-draft card. The harness emits this at turn end for a skill the
  // agent BUILT this turn (via skill-creator), detected via the skill-drafts
  // dir diff. A skill is NOT an artifact and is NOT auto-saved — this card lets
  // the user Save or Download it. Self-contained payload (full SKILL.md +
  // sibling files) so it renders + downloads identically on reload.
  //
  // Deduped by slug WITHIN a turn so a replay can't double a card. Across turns
  // a refined skill re-emits (server diffs SKILL.md content); the chat renderer
  // shows only the latest turn's card per slug (see latestSkillCardIndexByKey).
  if (type === 'response.skill_created') {
    const sk = (event.skill && typeof event.skill === 'object') ? event.skill : {};
    const key = sk.slug || sk.label || sk.name || '';
    if (key && state.steps.some((s) => s.badge === 'Skill' && s._skillKey === key)) {
      return state;
    }
    const step = {
      id: `skill-${sk.slug || state.steps.length + 1}`,
      label: sk.name || sk.slug || tr('skill'),
      badge: 'Skill',
      icon: 'cube',
      status: 'completed',
      startedAt: eventTs,
      completedAt: eventTs,
      data: {
        slug: sk.slug || '',
        label: sk.label || sk.slug || '',
        name: sk.name || sk.slug || 'Skill',
        description: sk.description || '',
        instructions: sk.instructions || '',
        skill_md: sk.skill_md || '',
        files: Array.isArray(sk.files) ? sk.files : [],
        projects: Array.isArray(sk.projects) ? sk.projects : undefined,
      },
      output: null,
      result: null,
      _skillKey: key,
      _isScratchpad: false,
      _scratchpadTabId: null,
    };
    return { ...state, steps: [...state.steps, step] };
  }

  // Inline connector template card. A cloud turn built the template for an API
  // connector; the server checked it again and stored nothing. The member saves
  // it from the card. Deduped by connector id within a turn so a replay can't
  // double a card.
  if (type === 'response.connector_drafted') {
    const c = (event.connector && typeof event.connector === 'object') ? event.connector : null;
    const key = typeof c?.connector_id === 'string' ? c.connector_id : '';
    if (!key) return state;
    if (state.steps.some((s) => s.badge === 'Connector' && s._connectorKey === key)) {
      return state;
    }
    const step = {
      id: `connector-${key}`,
      label: typeof c.label === 'string' ? c.label : key,
      badge: 'Connector',
      icon: 'link',
      status: 'completed',
      startedAt: eventTs,
      completedAt: eventTs,
      data: c,
      output: null,
      result: null,
      _connectorKey: key,
      _isScratchpad: false,
      _scratchpadTabId: null,
    };
    return { ...state, steps: [...state.steps, step] };
  }

  // Inline ask_user card. The harness pauses mid-turn to ask the user a
  // multiple-choice question; the payload is self-contained so the card
  // renders from this event alone, including on replay. Deduped by
  // question_id so a /tail replay from seq 0 can't double the card.
  if (type === 'response.ask_user') {
    const key = event.question_id || '';
    // No id, no card. Everything that retires a question matches on
    // question_id: the dedupe guard below, the `ask_user_answered` branch, and
    // App.jsx's composer interception. An id-less question would be both
    // un-dedupable and un-retirable — stuck at `answer: null` forever, so
    // `pendingQuestionFor` keeps returning it and the composer stays hijacked
    // for the life of the live-steps entry. The server always sends an id, so
    // this is defence in depth; it earns its place because it is the one
    // malformed payload whose failure mode is permanent rather than cosmetic.
    if (!key) return state;
    // Idempotent: /tail replays from seq 0, so the same question arrives
    // again on every reconnect.
    if (state.steps.some((s) => s.badge === 'AskUser' && s._questionKey === key)) {
      return state;
    }
    // A question is Anton speaking: the first take steps aside.
    state = { ...state, firstTake: CLEARED_TAKE };
    const step = {
      id: `question-${key}`,
      // Fixed text, not the prompt: the prompt can be a long markdown brief,
      // and this label is the collapsed ThinkingBlock header while the
      // question is open. The card renders the full prompt from data.prompt.
      label: tr('questionForYou'),
      badge: 'AskUser',
      icon: 'question',
      status: 'in_progress',
      startedAt: eventTs,
      completedAt: null,
      data: {
        question_id: key,
        prompt: event.prompt || '',
        options: Array.isArray(event.options) ? event.options : [],
        select: event.select === 'many' ? 'many' : 'one',
        allow_custom: event.allow_custom !== false,
        timeout_s: event.timeout_s ?? null,
        // When the server held it (its clock, also on a replay), or null for
        // an event without one: the app approves a held browser step for the
        // person only if it was held after they turned approvals off
        // (lib/browserPrefs.js), never by this tab's clock.
        held_at_ms: Number.isFinite(event.at_ms) ? event.at_ms : null,
        answer: null,
      },
      output: null,
      result: null,
      _questionKey: key,
      _isScratchpad: false,
      _scratchpadTabId: null,
    };
    // The step that led to the question ("Preparing a short brief for you")
    // ends when the question is shown: the tool now waits on the user, so the
    // row must stop animating over the pending card, and the segment's
    // "Worked for …" must not include the time the user spends reading.
    // After the guards above, so an ignored event changes nothing.
    // The event carries no tool_use_id, so every open row closes, not only
    // the asking tool's. That is exact today: anton dispatches tool calls one
    // at a time, so the asking tool is the only one running. If tools ever
    // run concurrently, a sibling tool's row would show as finished here.
    return { ...state, steps: [...closeOpenToolProgress(state.steps, eventTs), step] };
  }

  // Retires a published ask_user question once the user answers, cancels,
  // or the server times it out. Never sent for a question that wasn't
  // published, so an unknown question_id is ignored rather than throwing.
  if (type === 'response.ask_user_answered') {
    const key = event.question_id || '';
    if (!key) return state;
    let found = false;
    const steps = state.steps.map((s) => {
      if (s.badge !== 'AskUser' || s._questionKey !== key) return s;
      found = true;
      return {
        ...s,
        status: 'completed',
        completedAt: eventTs,
        data: {
          ...s.data,
          answer: {
            status: event.status || 'answered',
            values: Array.isArray(event.values) ? event.values : [],
            text: event.text || '',
          },
        },
      };
    });
    return found ? { ...state, steps } : state;
  }

  /* A message the person sent while this turn ran (ENG-4194): added to the
     running task, read by Anton, or handed back unread at turn end. The app
     injects the same event for its own request (`sending`, then `added`), so
     the row shows the moment Enter is pressed. Every add-on the server
     relays shows, live or replayed (ENG-4208); only acting on one is limited
     to this client's own. See lib/addons.js. */
  if (type === 'response.addon') {
    const steps = applyAddonEvent(state.steps, event, eventTs);
    return steps === state.steps ? state : { ...state, steps };
  }

  /* The figures of the final answer and the steps they came from. Sent once,
     just before response.completed, and replayed from the saved events on
     reload; the chat marks each figure once the answer is finished. */
  if (type === 'response.figure_sources') {
    const figureSources = parseFigureSources(event);
    return figureSources ? { ...state, figureSources } : state;
  }

  /* Which model answered, for a router reply's label (ENG-5543). */
  if (type === 'response.served_models') {
    const servedModels = parseServedModels(event);
    return servedModels ? { ...state, servedModels } : state;
  }

  /* The web search the answer rests on (ENG-6076), shown as evidence above
     it. Sent once the turn is routed; a later one (the direct answer handed
     the turn to the agent) replaces it. Replayed from the saved events. */
  if (type === 'response.web_sources' && isStepSourcesEvent(event)) {
    const update = parseStepSources(event);
    if (!update) return state;
    // A null tool_use_id belongs to the latest running step.
    let key = update.toolUseId ? `tool:${update.toolUseId}` : null;
    if (!key) {
      const running = [...state.steps].reverse().find((step) => step.status === 'in_progress') || state.steps.at(-1);
      key = running ? `step:${running.id}` : 'turn';
    }
    return { ...state, stepSources: addStepSources(state.stepSources, update, key) };
  }
  if (type === 'response.web_sources') {
    const parsed = parseWebSources(event);
    if (!parsed) return state;
    // A resend (the icons arrived, or the route changed) replaces the sources
    // but keeps the turn's key, so the panel keeps what the person chose.
    const webSources = { ...parsed, turnKey: state.webSources?.turnKey ?? {} };
    return { ...state, webSources, webSearching: null };
  }

  // ── thought.* sub-events live under response.in_progress ──────────
  if (type !== 'response.in_progress') return state;

  const role = event.thought_role;

  // A tool's message to the user (generate_artifact's brief when the agent
  // acts first). Rendered as an agent message between the steps, so it is a
  // step of its own and never body text.
  if (role === 'thought.tool_call.message') {
    const markdown = typeof event.content === 'string' ? event.content : '';
    if (!markdown.trim()) return state;
    const toolUseId = event.tool_use_id || null;
    // The progress row that produced the message is done once it shows.
    const closed = toolUseId ? closeOpenToolProgress(state.steps, eventTs, toolUseId) : state.steps;
    return {
      ...state,
      steps: [...closed, {
        id: `step-${closed.length + 1}`,
        label: '',
        badge: 'Message',
        status: 'completed',
        startedAt: eventTs,
        completedAt: eventTs,
        // The tool that wrote it: generate_artifact's is the build plan,
        // which the chat shows as a card that folds once the answer is done.
        data: { markdown, toolName: typeof event.tool_name === 'string' ? event.tool_name : '' },
      }],
    };
  }

  // Images Anton's generate_image tool wrote (ENG-4024). The result carries
  // file paths, never bytes; the chat shows each file inline where the tool
  // finished, like a tool's message, one step per image (see
  // generatedImagesFromEvent for which path each is read by). Its own role
  // (`thought.tool_call.result`), and also accepted on the scratchpad result's
  // role, which is where a server with no branch for this tool relays a tool
  // result: matched by tool name ahead of the scratchpad handlers below, so an
  // image is never filed into the last scratchpad cell. Deduped by
  // tool_use_id + path so a replayed event can't double a picture.
  if ((role === 'thought.tool_call.result' || role === 'thought.scratchpad.result')
    && event.tool_name === GENERATE_IMAGE_TOOL) {
    const toolUseId = event.tool_use_id || null;
    const shown = (path) => state.steps.some((s) => s.badge === 'Image' && s._toolUseId === toolUseId && s.data?.path === path);
    const images = generatedImagesFromEvent(event).filter((image) => !shown(image.path));
    if (images.length === 0) return state;
    // The tool's progress row is done once its pictures show. A copy either
    // way: closeOpenToolProgress hands back the state's own array when it
    // closed nothing.
    const steps = [...(toolUseId ? closeOpenToolProgress(state.steps, eventTs, toolUseId) : state.steps)];
    for (const image of images) {
      steps.push({
        id: `step-${steps.length + 1}`,
        label: image.name,
        badge: 'Image',
        icon: 'image',
        status: 'completed',
        startedAt: eventTs,
        completedAt: eventTs,
        data: image,
        output: null,
        result: null,
        _isScratchpad: false,
        _isToolCall: false,
        _toolUseId: toolUseId,
      });
    }
    return { ...state, steps };
  }

  // ── Memory tools and context compaction ──────────────────────────
  // memorize, recall and recall_skill get their own start/end roles from the
  // server (stream_formatter.py) and finish with a scratchpad.result carrying
  // their tool_use_id. Each call is one plain row: nothing to inspect, so it
  // never joins ScratchpadModal's tabs.
  if (role === 'thought.memorize.start' || role === 'thought.recall.start') {
    const toolUseId = event.tool_use_id || null;
    if (toolUseId && state.steps.some((s) => s.badge === 'Memory' && s._toolUseId === toolUseId)) return state;
    const toolName = event.content || (role === 'thought.memorize.start' ? 'memorize' : 'recall');
    const step = {
      id: `step-${state.steps.length + 1}`,
      label: memoryStepLabel(toolName, null),
      badge: 'Memory',
      icon: toolName === 'recall_skill' ? 'cube' : 'memory',
      status: 'in_progress',
      startedAt: eventTs,
      completedAt: null,
      data: { tool_name: toolName },
      output: null,
      result: null,
      _isScratchpad: false,
      _isToolCall: false,
      _scratchpadTabId: null,
      _toolUseId: toolUseId,
    };
    return { ...state, steps: [...state.steps, step] };
  }

  if (role === 'thought.memorize.end' || role === 'thought.recall.end') {
    const toolUseId = event.tool_use_id || null;
    const idx = state.steps.findIndex((s) => s.badge === 'Memory' && s._toolUseId === toolUseId);
    if (idx === -1) return state;
    const args = safeJsonParse(event.content);
    if (!args || typeof args !== 'object') return state;
    const steps = state.steps.slice();
    const prev = steps[idx];
    steps[idx] = { ...prev, label: memoryStepLabel(prev.data?.tool_name || '', args), data: { ...prev.data, args } };
    return { ...state, steps };
  }

  if (role === 'thought.scratchpad.result' && event.tool_use_id) {
    const idx = state.steps.findIndex((s) => s.badge === 'Memory' && s._toolUseId === event.tool_use_id);
    if (idx !== -1) {
      const steps = state.steps.slice();
      steps[idx] = {
        ...steps[idx],
        status: 'completed',
        cellStatus: deriveCellStatus(event.cell_status, safeJsonParse(event.content)),
        completedAt: eventTs,
      };
      return { ...state, steps };
    }
  }

  // anton summarized or cut older history to fit the context window. One
  // finished row, so a turn that suddenly forgets earlier detail says why.
  if (role === 'thought.context_compacted') {
    const step = {
      id: `step-${state.steps.length + 1}`,
      label: labelPreview(event.content) || tr('contextCompacted'),
      badge: 'Compaction',
      icon: 'compact',
      status: 'completed',
      startedAt: eventTs,
      completedAt: eventTs,
      data: null,
      output: null,
      result: null,
      _isScratchpad: false,
      _isToolCall: false,
      _scratchpadTabId: null,
    };
    return { ...state, steps: [...state.steps, step] };
  }

  // New scratchpad cell starts. We push a placeholder step now so the
  // UI sees activity even before the .end event delivers the input.
  // Reasoning starts here — it's the time anton spends deciding *what*
  // code to run, before the runtime actually executes anything.
  // `tool_use_id` (when the server includes it) is captured on the
  // step so subsequent end / progress / result events can be
  // correlated to THIS specific cell. Without that correlation,
  // multi-cell turns where the LLM queues several scratchpad calls
  // before any of them runs would patch the wrong step on result.
  if (role === 'thought.scratchpad.start') {
    const id = `step-${state.steps.length + 1}`;
    const step = {
      id,
      label: tr('runningCode'),
      badge: 'Script',
      icon: 'code',
      status: 'in_progress',
      startedAt: eventTs,
      completedAt: null,
      reasoningStartedAt: eventTs,
      executionStartedAt: null,
      executionCompletedAt: null,
      // Server-measured execution duration (ms). Set when the
      // `scratchpad_done` progress event arrives carrying its
      // `eta_seconds` field — that's the actual elapsed time
      // anton's runtime reports, which is more accurate than
      // diffing event arrival timestamps.
      executionDurationMs: null,
      data: null,
      output: null,
      result: null,
      _isScratchpad: true,
      _scratchpadTabId: null,
      _toolUseId: event.tool_use_id || null,
    };
    // Any text before this tool call was narration → a Note step before
    // the tool's; only the final round's text becomes the answer.
    const sealed = { ...state, ...sealRoundOnToolStart(state, eventTs) };
    return { ...sealed, steps: [...sealed.steps, step] };
  }

  // Scratchpad input — the JSON contains action, name, code,
  // one_line_description, etc. Use one_line_description as the visible
  // label and `name` as the tab id so multiple cells under the same
  // scratchpad name group together.
  if (role === 'thought.scratchpad.end') {
    const parsed = safeJsonParse(event.content);
    const oneLiner = parsed?.one_line_description ?? extractJsonString(event.content, 'one_line_description');
    const name     = parsed?.name                  ?? extractJsonString(event.content, 'name');
    const code     = parsed?.code                  ?? extractJsonString(event.content, 'code');
    if (!oneLiner && !name && !code) return state;
    const toolUseId = event.tool_use_id || null;
    // Find the step the .start event created for this id. Fall back
    // to the trailing scratchpad step for legacy/replayed streams
    // that don't carry tool_use_id.
    const target = toolUseId
      ? state.steps.find((s) => s._isScratchpad && s._toolUseId === toolUseId)
      : state.steps[state.steps.length - 1];
    const executionStartedAt = target?._isScratchpad
      ? (target.executionStartedAt || eventTs)
      : eventTs;
    const patch = {
      label: oneLiner || name || tr('runningCode'),
      data: parsed || { one_line_description: oneLiner, name, code, _truncated: true },
      _scratchpadTabId: name || null,
      executionStartedAt,
    };
    const byId = patchScratchpadStepById(state.steps, toolUseId, patch);
    return { ...state, steps: byId || patchLastScratchpadStep(state.steps, patch) };
  }

  // Scratchpad output — JSON of { code, stdout, stderr, ... }. The
  // result event is the canonical "this cell finished" signal.
  // Correlated to its step by tool_use_id; falls back to "last
  // scratchpad" only for legacy events that lack the id.
  if (role === 'thought.scratchpad.result') {
    const stdout = bestEffortField(event.content, 'stdout');
    const stderr = bestEffortField(event.content, 'stderr');
    const parsed = safeJsonParse(event.content);
    const toolUseId = event.tool_use_id || null;
    const target = toolUseId
      ? state.steps.find((s) => s._isScratchpad && s._toolUseId === toolUseId)
      : state.steps[state.steps.length - 1];
    const executionCompletedAt = target?._isScratchpad
      ? (target.executionCompletedAt || eventTs)
      : eventTs;
    const patch = {
      output: typeof stdout === 'string' ? stdout : null,
      result: parsed || { stdout, stderr, _truncated: true },
      status: 'completed',
      // Lifecycle stays 'completed' (so the timeline's aggregate-done logic
      // isn't broken), but cellStatus carries whether the cell was killed /
      // errored so the renderer can mark it distinctly instead of showing a
      // dead cell as a clean finish.
      cellStatus: deriveCellStatus(event.cell_status, parsed),
      completedAt: eventTs,
      executionCompletedAt,
      ...(typeof stderr === 'string' && stderr ? { stderr } : null),
    };
    const byId = patchScratchpadStepById(state.steps, toolUseId, patch);
    return { ...state, steps: byId || patchLastScratchpadStep(state.steps, patch) };
  }

  // ── Generic tool-call events ─────────────────────────────────────
  // Tool-call start/end outside anton's scratchpad model. Creates steps so the
  // ThinkingBlock shows tool activity.
  if (role === 'thought.tool_call.start') {
    const id = `step-${state.steps.length + 1}`;
    const toolName = event.content || tr('toolCall');
    const args = event.args || {};
    const label = toolCallLabel(toolName, args);
    const step = {
      id,
      label,
      badge: 'Tool',
      icon: 'code',
      status: 'in_progress',
      startedAt: eventTs,
      completedAt: null,
      data: args,
      output: null,
      result: null,
      _isScratchpad: false,
      _isToolCall: true,
      // Unlike scratchpad (where the SAME name deliberately groups
      // multiple cells into one continuing notebook), each tool call is
      // its own independent invocation — never a "step" of another one.
      // Keying by tool_use_id gives every call its own pad in
      // ScratchpadModal instead of collapsing unrelated calls into one
      // synthetic "Untitled" pad with a misleading "step 1/3" counter.
      _scratchpadTabId: event.tool_use_id || null,
      _toolUseId: event.tool_use_id || null,
    };
    // Any text before this tool call was narration → a Note step before
    // the tool's; only the final round's text becomes the answer.
    const sealed = { ...state, ...sealRoundOnToolStart(state, eventTs) };
    return { ...sealed, steps: [...sealed.steps, step] };
  }

  if (role === 'thought.tool_call.end') {
    // Narrowed from the old "patch the last in-progress step" fallback:
    // without a matching _isToolCall step for this exact tool_use_id, this
    // must be a no-op. A blind fallback could close an unrelated step
    // (e.g. a scratchpad cell still running in the same turn) if this
    // tool call's only progress event was ever lost to a race.
    const toolUseId = event.tool_use_id || null;
    if (!toolUseId) return state;
    const idx = state.steps.findIndex((s) => s._isToolCall && s._toolUseId === toolUseId);
    if (idx === -1) return state;
    const etaSeconds = typeof event.eta_seconds === 'number' && Number.isFinite(event.eta_seconds)
      ? event.eta_seconds
      : null;
    const steps = state.steps.slice();
    steps[idx] = {
      ...steps[idx],
      status: 'completed',
      completedAt: eventTs,
      output: typeof event.content === 'string' ? event.content.slice(0, 2048) : null,
      ...(etaSeconds != null ? { executionDurationMs: Math.max(0, Math.round(etaSeconds * 1000)) } : null),
      // Tool's own verdict (anton ToolOutcome.ok, ENG-1276) — reuses the
      // same cellStatus/'error' convention ThinkingStep.jsx already
      // renders for a failed scratchpad cell, rather than inventing a
      // second failure indicator. undefined/true stay unmarked (rendered
      // as success) — only an explicit false marks the step failed.
      // Without this, tool_done firing (unconditional by design, even on
      // a handler exception) rendered as success everywhere (PR #304
      // review, anton repo).
      ...(event.ok === false ? { cellStatus: 'error' } : null),
    };
    // The tool's last announced line ends with the tool, carrying the same
    // verdict so a failed run is visible on the row the user last saw.
    return {
      ...state,
      steps: closeOpenToolProgress(steps, eventTs, toolUseId, event.ok === false ? { cellStatus: 'error' } : null),
    };
  }

  if (role === 'thought.tool_call.progress') {
    const toolUseId = event.tool_use_id || null;
    const text = event.content || '';
    if (!toolUseId || !text) return state;

    // Parent tool step. Tools like generate_artifact get no tool_call.start,
    // so the first progress line seeds it — same idiom as the
    // scratchpad_start seed-if-missing case above.
    let base = state;
    let idx = base.steps.findIndex((s) => s._isToolCall && s._toolUseId === toolUseId);
    if (idx === -1) {
      base = reduceStream(base, {
        type: 'response.in_progress',
        thought_role: 'thought.tool_call.start',
        tool_use_id: toolUseId,
        content: event.tool_name || 'Tool',
        at_ms: eventTs,
      }, now);
      // tool_call.start appends the new step.
      idx = base.steps.length - 1;
    }
    const parent = base.steps[idx];

    // The rail (PhaseProgress) and ScratchpadModal read the latest line
    // from the parent.
    const withParent = base.steps.slice();
    withParent[idx] = { ...parent, data: { ...parent.data, one_line_description: text } };

    // Each line is its own row, kept in event order like the CLI prints it
    // (ENG-2981); the previous line of this tool ends where this one starts.
    // No dedupe: the server does not repeat events, and the same line after
    // a question ("Updating the brief…" twice) is a real second step.
    const steps = closeOpenToolProgress(withParent, eventTs, toolUseId);
    const row = {
      id: `step-${steps.length + 1}`,
      label: text,
      badge: 'ToolProgress',
      icon: parent.icon,
      status: 'in_progress',
      startedAt: eventTs,
      completedAt: null,
      data: null,
      output: null,
      result: null,
      _isScratchpad: false,
      _isToolCall: false,
      // The parent tool's tab id (its tool_use_id). ScratchpadModal opens a
      // clicked step's tab by this field and builds tabs only from
      // scratchpad/tool-call steps, so clicking a row opens its tool's pad.
      // Also how closeOpenToolProgress finds this tool's rows.
      _scratchpadTabId: toolUseId,
    };
    return { ...base, steps: [...steps, row] };
  }

  // ── Reasoning/thinking ───────────────────────────────────────────
  // Streaming reasoning text from the model's extended thinking. This is
  // NOT part of the final answer, so it never becomes a step (ENG-1108) —
  // it accumulates into the ephemeral `currentThought` burst instead,
  // which the UI renders as a single live line and drops entirely once
  // the burst ends or the turn completes.
  if (role === 'thought.progress' && (event.subtype === 'reasoning' || event.subtype === 'thinking')) {
    const text = event.content || '';
    if (!text) return state;
    const prevText = state.currentThought?.text || '';
    const startedAt = state.currentThought?.startedAt || eventTs;
    return { ...state, currentThought: { text: prevText + text, startedAt } };
  }

  // Progress markers
  if (role === 'thought.progress') {
    const phase = event.phase;

    // A tool announced through a progress marker rather than a tool-call or
    // scratchpad event (the in-process stream does this for create_artifact
    // and other non-scratchpad tools). It ends the round just the same: the
    // text before it was narration, so it is filed as a Note now, before the
    // next round's text is appended to it and the paragraph break between
    // the two rounds makes it look like an answer (ENG-3554).
    if (startsTool(event) && state.bodyText.trim()) {
      state = { ...state, ...sealRoundOnToolStart(state, eventTs) };
    }

    /* The agent's browser tool (lib/browserSteps.js): each call is a step.
       Its start names the tool, the next line for the same call carries its
       arguments, which label it (the arguments themselves are not kept: a
       step can type a password), and its tool_done ends it. */
    const browserCallId = event.tool_use_id || '';
    if (browserCallId) {
      const idx = state.steps.findIndex((s) => s.badge === BROWSER_ACTION_BADGE && s._toolUseId === browserCallId);
      if (!phase && !event.subtype && idx === -1 && event.content === BROWSER_TOOL) {
        // A call whose tool_done never came (an older sidecar could throttle it away) ends where the next starts.
        // A cut turn's calls end with the turn. In a reply with two browser calls this closes the first early,
        // and its own tool_done then stamps its real end.
        const steps = closeOpenSteps(state.steps, eventTs, (s) => s.badge === BROWSER_ACTION_BADGE);
        return { ...state, steps: [...steps, browserActionStep({ id: `step-${steps.length + 1}`, toolUseId: browserCallId, at: eventTs })] };
      }
      if (idx !== -1 && (phase === 'tool_done' || (!phase && !event.subtype))) {
        const steps = state.steps.slice();
        if (phase === 'tool_done') {
          steps[idx] = { ...steps[idx], status: 'completed', completedAt: eventTs };
        } else {
          const args = safeJsonParse(event.content || '');
          if (args && typeof args === 'object') steps[idx] = { ...steps[idx], label: browserActionLabel(args) };
        }
        return { ...state, steps };
      }
    }

    /* The server is searching the web before the answer (ENG-6076): the
       evidence panel's searching line, until the sources arrive. Not a step:
       the panel stands for the search. */
    if (phase === 'web_search') {
      if (state.webSources || state.bodyIsAnswer || state.status === 'done' || state.status === 'error') return state;
      const query = typeof event.query === 'string' ? event.query.trim() : '';
      return { ...state, webSearching: { query, startedAt: state.webSearching?.startedAt ?? eventTs } };
    }

    // anton is deliberately idle, waiting out a velocity rate-limit before
    // resuming the same step (ENG-1537). Surfaced as an ephemeral live line —
    // the turn is NOT failing, so it must not look like an error, and it must
    // not be dropped: a silent 90s pause is indistinguishable from a hang, and
    // that is how a correct wait gets reported as a freeze. Reuses
    // `currentThought` rather than adding UI, so the existing working state
    // carries it and the user never has to type "continue".
    //
    // Every other ad-hoc phase falls through to the `return state` at the
    // bottom of this block and is discarded as noise — which is exactly why
    // this needs an explicit branch.
    if (phase === 'rate_limited') {
      const text = event.message || event.content || tr('rateLimitedWaiting');
      // A fresh burst, not an append: this interrupts whatever the model was
      // narrating, and the next real reasoning delta should replace it.
      return { ...state, currentThought: { text, startedAt: eventTs } };
    }

    /* The server's keep-alive while a model call sends nothing (the model is
     * thinking, or writing a tool call's arguments). The frame is not saved
     * with the turn, so it is never a step: it only replaces the live line,
     * which also shows in the collapsed header. Each tick carries the call's
     * elapsed time in its message, so it replaces rather than appends. */
    if (phase === 'model_wait') {
      return {
        ...state,
        currentThought: { text: event.message || tr('waitingForModel'), startedAt: eventTs, kind: 'model_wait' },
      };
    }

    // Cell finished — flip the trailing in-progress scratchpad to
    // completed if the .result hasn't arrived yet. (When .result does
    // come in, it'll carry the same status flip plus the output.)
    // Either way, this is when execution wraps.
    if (phase === 'scratchpad_done') {
      const toolUseId = event.tool_use_id || null;
      // Server-measured elapsed for this cell. anton sets it from
      // `time.monotonic()` deltas on the actual `pad.execute_streaming`
      // run, so it's the canonical execution duration we should
      // display — independent of stream / replay timing.
      const etaSeconds = (typeof event.eta_seconds === 'number'
        && Number.isFinite(event.eta_seconds))
        ? event.eta_seconds
        : null;
      const executionDurationMs = etaSeconds != null
        ? Math.max(0, Math.round(etaSeconds * 1000))
        : null;

      // Status flip: when the event carries a tool_use_id, find the
      // exact step by id and close ONLY that one. Otherwise fall
      // back to the trailing in-progress scratchpad (legacy stream).
      let stepsClosed;
      if (toolUseId) {
        const idx = state.steps.findIndex(
          (s) => s && s._isScratchpad && s._toolUseId === toolUseId,
        );
        if (idx !== -1 && state.steps[idx].status === 'in_progress') {
          stepsClosed = state.steps.slice();
          stepsClosed[idx] = { ...state.steps[idx], status: 'completed', completedAt: eventTs };
        } else {
          stepsClosed = state.steps;
        }
      } else {
        stepsClosed = closeOpenScratchpadStep(state.steps, eventTs);
      }
      const patch = {
        executionCompletedAt: eventTs,
        ...(executionDurationMs != null ? { executionDurationMs } : null),
      };
      const byId = patchScratchpadStepById(stepsClosed, toolUseId, patch);
      const stepsTimed = byId || patchLastScratchpadStep(stepsClosed, patch);
      return { ...state, steps: stepsTimed };
    }

    // Cell starting — already marked in_progress in .start, but if
    // somehow we missed .start (out-of-order), upsert a step now.
    // Either way, mark execution start (reasoning is over). When the
    // event carries a tool_use_id, target the matching step
    // explicitly so multi-cell turns don't time the wrong step.
    if (phase === 'scratchpad_start') {
      const toolUseId = event.tool_use_id || null;
      const patch = { executionStartedAt: eventTs };
      if (toolUseId) {
        const byId = patchScratchpadStepById(state.steps, toolUseId, patch);
        if (byId) return { ...state, steps: byId };
        // No step yet for this id — seed one and re-apply.
        const seeded = reduceStream(state, {
          type: 'response.in_progress',
          thought_role: 'thought.scratchpad.start',
          tool_use_id: toolUseId,
          at_ms: eventTs,
        }, now);
        const seededById = patchScratchpadStepById(seeded.steps, toolUseId, patch);
        return { ...seeded, steps: seededById || seeded.steps };
      }
      // Legacy / no id — preserve previous behaviour.
      const last = state.steps[state.steps.length - 1];
      if (!last || last.status !== 'in_progress') {
        const seeded = reduceStream(state, {
          type: 'response.in_progress',
          thought_role: 'thought.scratchpad.start',
          at_ms: eventTs,
        }, now);
        return { ...seeded, steps: patchLastScratchpadStep(seeded.steps, patch) };
      }
      return { ...state, steps: patchLastScratchpadStep(state.steps, patch) };
    }

    // Artifact cards no longer come from the publish_or_preview marker
    // (HTML-only, and dependent on the agent calling that tool). They now
    // arrive as `response.artifact_created` events at turn end for every
    // artifact type — handled near the top of this reducer.

    // 'reasoning_done' and other ad-hoc messages are noise; the live
    // step state is enough.
    return state;
  }

  return state;
}

/**
 * Convenience: fold an entire stream of events into final state.
 * Mostly useful for tests with a fixed event log.
 */
export function reduceAll(events, initial = initialStreamState(), now = Date.now) {
  return events.reduce((s, e) => reduceStream(s, e, now), initial);
}

/**
 * Parse a chunk of text from an SSE response body into discrete events.
 *
 * Returns { events, remainder } — `remainder` is the trailing partial
 * frame (no blank line yet) that the caller should prepend to the next
 * chunk. Each event has the JSON `data:` line already parsed.
 */
export function parseSSEChunk(buffer) {
  const events = [];
  let cursor = 0;
  while (true) {
    const sep = buffer.indexOf('\n\n', cursor);
    if (sep === -1) break;
    const frame = buffer.slice(cursor, sep);
    cursor = sep + 2;

    let eventName = null;
    const dataLines = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    const dataText = dataLines.join('\n');
    const parsed = safeJsonParse(dataText);
    if (parsed) {
      // The parsed `data` object usually has a `type` field already; if
      // not, fall back to the `event:` line.
      if (!parsed.type && eventName) parsed.type = eventName;
      events.push(parsed);
    }
  }
  return { events, remainder: buffer.slice(cursor) };
}

/**
 * Async generator over an SSE Response body. Yields parsed events.
 * Caller is responsible for fetching with the right headers.
 */
export async function* iterateSSE(response) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, remainder } = parseSSEChunk(buffer);
      buffer = remainder;
      for (const event of events) yield event;
    }
    // Flush any trailing frame
    if (buffer.trim()) {
      const { events } = parseSSEChunk(buffer + '\n\n');
      for (const event of events) yield event;
    }
  } finally {
    reader.releaseLock();
  }
}
