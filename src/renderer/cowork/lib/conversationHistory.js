// Pure conversation / stream-history helpers. They operate purely on their
// arguments plus module imports and `localStorage` — closing over nothing in
// component scope — so they live beside the other pure adapters
// (`responseStreamAdapter`, `settingsTransform`) and are unit-tested directly.
//
// Their side-effecting counterparts stay in App.jsx: `openStreamedForm`
// (dispatches to the data-vault store) and `loadSessionMessagesWithRetry`
// (async, hits the API) — the latter just calls `applySessionMessages` here.
import { withQuickEditGroup } from './quickEditGroup';
import { planFailureFields } from './subscriptionPlan';
import { answerBody, initialStreamState, reduceStream } from './responseStreamAdapter';
import { foldAddonMessages } from './addons';
import { rebaseFigureSources } from './figureSources';
import { isAntonConfigError, normalizeAntonError } from './antonErrors';

import i18n from '../../lib/i18n';

/* User-facing copy, translated when it is read (never at import). */
const tr = (key, vars) => i18n.t(`messages.conversationHistory.${key}`, { ns: 'projects', ...vars });
const thinkingPlaceholder = () => tr('thinkingDots');

export function stripStreaming(messages) {
  return messages.filter((m) => m.role !== '_streaming');
}

// Status values the stream reducer leaves behind for IN-FLIGHT step
// activity. A clean turn closes everything to 'completed' / 'done' /
// 'error' / 'cancelled'. Anything else is "this step was running
// when the stream died" — we'll mark them done on reload so the rail
// stops claiming work is still happening.
const RUNNING_STEP_STATUSES = new Set([
  'pending', 'thinking', 'streaming', 'in_progress', 'running',
]);

// The latest time an assistant turn recorded, including a step's execution
// boundaries when Stop left its lifecycle unfinished. Null when none exist.
function lastRecordedTime(message) {
  let latest = Number.isFinite(message.endedAt) ? message.endedAt : null;
  for (const s of message.steps) {
    for (const t of [s?.startedAt, s?.completedAt, s?.executionStartedAt, s?.executionCompletedAt]) {
      if (Number.isFinite(t) && (latest == null || t > latest)) latest = t;
    }
  }
  return latest;
}

// Reconcile a task's stored streaming/running state against whether
// a real SSE stream is alive for it RIGHT NOW. Called when the user
// navigates into a task:
//   1. Drop `_streaming` / activity placeholders when not live.
//   2. Collapse in-progress steps to `completed` when not tailing.
export function reconcileTaskMessages(messages, isLive, isServerInFlight = false) {
  if (!Array.isArray(messages)) return messages;
  if (isLive) return messages; // legitimate in-flight (local), leave alone
  // If the server says this conversation's producer is still running,
  // we're about to (re)attach via tailInFlight — DON'T inject the
  // "things stopped before I wrapped up" continuation prompt. The
  // live stream will materialize within ~50ms via the reconnect
  // path; showing the stopped message first would be both wrong
  // AND flicker.
  //
  // Step-cleanup (RUNNING_STEP_STATUSES → completed) is also skipped
  // here: those steps may still be progressing under the live tail
  // and we don't want to prematurely flag them done.
  if (isServerInFlight) {
    // If the conversation is in-flight but has no visible content yet
    // (e.g. a scheduled task that just started), show a thinking
    // placeholder so the user sees activity instead of a blank chat.
    const hasContent = messages.length > 0 && messages.some(
      (m) => m && (m.role === 'assistant' || m.role === '_streaming'),
    );
    if (!hasContent) return withThinkingPlaceholder(messages, { label: tr('runningTask') });
    return messages;
  }
  const cleaned = messages
    .filter((m) => m && m.role !== '_streaming' && m.role !== 'activity')
    .map((m) => {
      if (m.role !== 'assistant') return m;
      if (!Array.isArray(m.steps) || m.steps.length === 0) return m;
      // A step still running here ended when the turn did, for example on a
      // Stop, which saves no terminal event. End it at the last time the turn
      // recorded, never at the moment the task was opened: that time would
      // grow on every visit (ENG-4345).
      const endedAt = lastRecordedTime(m);
      let dirty = false;
      const nextSteps = m.steps.map((s) => {
        if (s && RUNNING_STEP_STATUSES.has(s.status)) {
          dirty = true;
          return { ...s, status: 'completed', completedAt: s.completedAt || endedAt };
        }
        return s;
      });
      // Also shake out a top-level message-level streamStatus if any
      // (the live stream sets it to 'streaming' / 'tool' / etc.).
      const streamStatusFix = m.streamStatus && m.streamStatus !== 'done'
        ? { streamStatus: 'done' }
        : null;
      if (!dirty && !streamStatusFix) return m;
      return { ...m, ...(dirty ? { steps: nextSteps } : {}), ...(streamStatusFix || {}) };
    });

  return cleaned;
}

export function removeThinkingPlaceholder(messages) {
  return messages.filter((m) => !(m.role === 'activity' && m.placeholder));
}

export function withThinkingPlaceholder(messages, opts = {}) {
  // Caller-supplied label so the new-task path can read "Creating
  // task…" while a reply uses the generic "Thinking…". Both the
  // activity placeholder (fallback render in ChatView) and the
  // `_streaming` stub (primary render via the existing streaming
  // branch) carry the same string, so whichever lands in the
  // viewport reads consistently.
  const label = opts.label || tr('thinking');
  // Two rows:
  //   1. The activity placeholder — kept so any code path that
  //      consumes it (rail Progress card today, future surfaces) sees
  //      the "user just sent" signal.
  //   2. A `_streaming` stub — picked up by ChatView's existing
  //      streaming render block (`!streamingMsg.steps?.length &&
  //      !streamingMsg.content` branch), which renders an animated
  //      cursor + label inline below the user's message. Without
  //      this, the chat scroll is silent between send and the first
  //      SSE event — fine on a warm session (~sub-second) but
  //      painful on a brand-new task where anton's bootstrap can
  //      take 20-30s. The stub gets stripped + replaced by the real
  //      streaming row on the first `flushStreamingMessage` call,
  //      at which point `_placeholderLabel` is gone and the label
  //      naturally falls back to the default "Thinking…".
  return [
    ...removeThinkingPlaceholder(stripStreaming(messages)),
    {
      role: 'activity',
      content: label,
      kind: 'placeholder',
      phase: 'reasoning',
      state: 'running',
      placeholder: true,
      _label: label,
    },
    {
      role: '_streaming',
      content: '',
      steps: [],
      startedAt: Date.now(),
      // 'thinking' (not 'starting') so PhaseProgress treats the turn
      // as `isInFlight` and renders the Thinking phase row in the
      // rail — otherwise the card falls into its "Steps appear here
      // while Anton works" placeholder branch, which contradicts
      // the inline cursor in the chat scroll.
      streamStatus: 'thinking',
      _placeholderLabel: label,
    },
  ];
}

export function markActivityDone(messages) {
  return messages.map((m) => (
    m.role === 'activity' && m.state === 'running'
      ? { ...m, state: 'done' }
      : m
  ));
}

export function humanizeToken(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function describeActivity(event, agentName = 'Anton') {
  if (event?.type === 'tool_result') {
    const action = humanizeToken(event.action || 'used');
    const name = humanizeToken(event.name || 'tool');
    return `${action.charAt(0).toUpperCase()}${action.slice(1)} ${name}`.trim();
  }

  const message = humanizeToken(event?.message);
  if (message) return message;

  const phase = humanizeToken(event?.phase);
  const normalizedPhase = phase.toLowerCase();
  if (normalizedPhase === 'reasoning') return thinkingPlaceholder();
  if (normalizedPhase === 'reasoning done') return tr('finishedReasoning');
  if (normalizedPhase === 'context') return tr('updatedContext');

  return phase ? tr('agentPhase', { agent: agentName, phase }) : tr('agentWorking', { agent: agentName });
}

// ─── Per-turn step persistence ───────────────────────────────────────────
//
// Anton's history file (the canonical conversation record) only stores
// {role, content}. The streaming adapter builds richer step data —
// scratchpad cells, artifacts, reasoning timing — but those are dropped
// on persistence and would be lost on conversation reload, leaving the
// chat with no Thinking block, no inline artifact cards, and an empty
// Scratchpad modal.
//
// We sidecar the full step list in localStorage keyed by conversation
// id → assistant message id. Persistence is local to this install
// (fine for a desktop app); promote to a server-side sidecar later if
// cross-device sync matters.
//
// Schema (per turn):
//   { steps: ThinkingStep[], startedAt: number }
//
// ThinkingStep shape mirrors `responseStreamAdapter`'s output, including
// the `_isScratchpad` / `_scratchpadTabId` markers the ScratchpadModal
// keys off so tabs reattach when the conversation is reopened.
const CONV_TURNS_KEY = (cid) => `anton:conv-turns:${cid}`;
const LEGACY_ARTIFACTS_KEY = (cid) => `anton:conv-artifacts:${cid}`;

export function readConvTurns(cid) {
  if (!cid) return null;
  try {
    const raw = localStorage.getItem(CONV_TURNS_KEY(cid));
    if (!raw) return null;
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function writeConvTurns(cid, data) {
  if (!cid) return;
  try { localStorage.setItem(CONV_TURNS_KEY(cid), JSON.stringify(data)); }
  catch {} // private mode / quota — fail silently
}

// Drops the sidecar entries for message ids removed by a turn delete —
// hygiene, not correctness: an id key can't collide with a
// surviving turn's entry the way a counted position could, so leaving a
// stale entry behind would only ever be inert, never wrong. `removedIds`
// may be an array or a Set.
export function removeConvTurnsFor(cid, removedIds) {
  if (!cid) return;
  const ids = removedIds instanceof Set ? removedIds : new Set(removedIds || []);
  if (ids.size === 0) return;
  const map = readConvTurns(cid);
  if (!map) return;
  let changed = false;
  for (const id of ids) {
    if (id in map) { delete map[id]; changed = true; }
  }
  if (changed) writeConvTurns(cid, map);
}

// Both sidecars predating the id rekey were keyed by assistant TURN INDEX.
// Nothing can read those entries any more, and they cannot be translated:
// recovering the message id an index meant needs the conversation's full
// message list, which a lazily-paginated client no longer has — guessing
// from a partial list is what attached one turn's steps to another turn in
// the first place. So they are dropped rather than migrated: a turn loses a
// restored Thinking block until it is streamed again, which is cosmetic,
// where a wrong id would silently show the wrong turn's work.
//
// Runs on every hydration (mergeConvTurns), so the dead keys are cleared out
// on first open instead of accumulating forever.
const _isTurnIndexKey = (key) => /^\d+$/.test(key);

export function dropLegacyIndexKeyedSidecar(cid) {
  if (!cid) return;
  try {
    localStorage.removeItem(LEGACY_ARTIFACTS_KEY(cid));
    const map = readConvTurns(cid);
    if (!map) return;
    const stale = Object.keys(map).filter(_isTurnIndexKey);
    if (stale.length === 0) return;
    for (const key of stale) delete map[key];
    writeConvTurns(cid, map);
  } catch {}
}

// Replay the server-persisted event log for one assistant turn
// through the same reducer the live stream uses. The resulting
// `steps`, `startedAt` and `figureSources` are identical to what the
// client would have built during a fresh stream — no parity drift.
export function reduceServerEvents(events, fallbackStartedAt, savedAt = null) {
  if (!Array.isArray(events) || events.length === 0) return null;
  let state = initialStreamState();
  for (const ev of events) {
    // A shutdown failure can lack at_ms. The server saved the partial
    // assistant message at shutdown, and can serialize its UTC time without an offset.
    let event = ev;
    if (ev?.type === 'response.failed' && !Number.isFinite(ev.at_ms) && typeof savedAt === 'string') {
      const iso = /(?:Z|[+-]\d{2}:\d{2})$/i.test(savedAt) ? savedAt : savedAt + 'Z';
      const at = Date.parse(iso);
      if (Number.isFinite(at)) event = { ...ev, at_ms: at };
    }
    try { state = reduceStream(state, event, Date.now, { replay: true }); } catch {}
  }
  return {
    steps: state.steps || [],
    startedAt: state.startedAt || fallbackStartedAt || null,
    endedAt: state.endedAt || null,
    figureSources: state.figureSources,
    servedModels: state.servedModels,
    // 'done' once the persisted events carried response.completed,
    // 'error' on response.failed — the authoritative "this turn
    // finished" signal from the detached stream buffer.
    status: state.status,
    // The turn's response id, which a saved add-on names (ENG-4194).
    responseId: state.responseId || null,
    incompleteReason: state.incompleteReason,
    // What the live turn showed as its answer: the last round's text, with
    // earlier rounds' narration in the steps as Notes (ENG-3554). The saved
    // content joins every round's text, so a reload would otherwise show the
    // narration twice: once as Notes, once at the top of the answer.
    answer: answerBody(state),
    answerFigureSources: state.figureSources
      ? rebaseFigureSources(state.figureSources, state.answerText, answerBody(state), state.bodyTextMap)
      : null,
  };
}

/**
 * The answer a finished turn showed live, to put in place of its saved
 * content: `{ content, figureSources }`, or null to keep the saved content.
 *
 * The saved content joins every round's text, so a turn that narrated before
 * its tool calls ("I'll pull the prices…") would otherwise show that
 * narration at the top of its answer as well as in its Notes (ENG-3554,
 * ENG-4194). Only when the replay produced an answer: an older event log
 * without the text keeps the saved content. Every path that replays saved
 * events (a conversation's first page, a refetch after a turn ends, an older
 * page) must apply it, or the same turn reads differently depending on how it
 * was loaded.
 */
export function replayedAnswer(reduced, content) {
  if (!reduced || (reduced.status !== 'done' && reduced.status !== 'error')) return null;
  if (typeof content !== 'string' || !reduced.answer?.trim() || reduced.answer === content) return null;
  return { content: reduced.answer, figureSources: reduced.answerFigureSources };
}

export function failedEventMeta(events) {
  if (!Array.isArray(events)) return null;
  const ev = [...events].reverse().find((e) => e?.type === 'response.failed');
  if (!ev) return null;
  return {
    code: ev.code || null,
    message: ev.error || ev.message || '',
    reconnectable: ev.reconnectable ?? null,
    providerLabel: ev.provider_label ?? null,
    // model-403 (model_access_denied / model_disabled / model_restricted):
    // which model the gateway rejected, so the card can name it.
    // `failedModel` locally — "model" is too overloaded in message objects.
    failedModel: ev.model ?? null,
    // rate_limited: the gateway's own Retry-After, in seconds, so the card can
    // time-gate its Retry. Null when the gateway sent no hint — the
    // card then offers an ungated Retry rather than inventing an interval.
    retryAfter: typeof ev.retry_after === 'number' ? ev.retry_after : null,
    /* included_allowance_exhausted and free_serving_paused: when the free
       allowance refills or the fuse lifts, as the gate's opaque ISO string,
       on a desktop or a hosted turn. A cowork-server that predates it on
       hosted failures sends none, and the card falls back. Formatted at
       render time: the server deliberately doesn't parse it, since only the
       client knows the viewer's timezone. */
    resetAt: typeof ev.reset_at === 'string' ? ev.reset_at : null,
    // window_allowance_exhausted / model_not_in_tier (ENG-4186): which plan
    // window filled, and which tier covers the model.
    ...planFailureFields(ev),
    // budget_exceeded: whose budget is spent (org, workspace, api_key); absent from an older server.
    budgetScope: typeof ev.budget_scope === 'string' ? ev.budget_scope : null,
    budgetPeriod: typeof ev.budget_period === 'string' ? ev.budget_period : null,
    budgetModel: typeof ev.budget_model === 'string' && ev.budget_model ? ev.budget_model : null,
    // Absolute instant to gate Retry against. The message's own created_at
    // is NOT a substitute: the server serialises it offset-less, so JS reads
    // it as local time — the gate would last hours west of UTC and no-op east
    // of it, invisible to a TZ=UTC suite.
    retryAt: typeof ev.retry_at === 'string' ? ev.retry_at : null,
    // The remote turn's own correlation id (cowork-server), present on every
    // remote-backend failure regardless of code — the one thing a generic
    // anton_error bubble can still offer for a support lookup.
    requestId: typeof ev.request_id === 'string' ? ev.request_id : null,
  };
}

// Walk a messages payload from the server and, for any assistant
// turn that carries an `events` array (the new sidecar), derive
// `steps`/`startedAt`/`figureSources` via the live reducer. A terminal
// `response.failed` becomes a client-side error bubble after the
// partial assistant turn. Drops the raw `events` array.
export function hydrateMessagesFromServerEvents(messages) {
  if (!Array.isArray(messages)) return messages;
  const out = [];
  for (const m of messages) {
    if (!m || m.role !== 'assistant' || !Array.isArray(m.events) || m.events.length === 0) {
      out.push(m);
      continue;
    }
    // A quick-edit group (ENG-4227) is a card, not a turn to replay.
    const group = withQuickEditGroup(m);
    if (group) {
      out.push(group);
      continue;
    }
    const reduced = reduceServerEvents(m.events, m.startedAt, m.created_at);
    const { events: _drop, ...rest } = m;
    if (!reduced) {
      out.push(rest);
      continue;
    }
    const turnComplete = reduced.status === 'done' || reduced.status === 'error';
    const completeFlag = turnComplete ? { _turnComplete: true } : {};
    const liveAnswer = replayedAnswer(reduced, rest.content);
    out.push({
      ...rest,
      ...(reduced.responseId ? { _responseId: reduced.responseId } : {}),
      ...completeFlag,
      ...(reduced.incompleteReason ? { incompleteReason: reduced.incompleteReason } : {}),
      ...(reduced.steps.length > 0
        ? { steps: reduced.steps, startedAt: rest.startedAt || reduced.startedAt, endedAt: rest.endedAt || reduced.endedAt }
        : {}),
      ...(reduced.figureSources ? { figureSources: reduced.figureSources } : {}),
      ...(reduced.servedModels ? { servedModels: reduced.servedModels } : {}),
      ...(liveAnswer || {}),
    });
    if (reduced.status === 'error') {
      const failed = failedEventMeta(m.events);
      const code = failed?.code || null;
      const errText = failed?.message || tr('unexpectedError');
      if (isAntonConfigError(errText, { code })) {
        out.push({ role: 'provider_required' });
      } else {
        out.push({
          role: 'error',
          content: normalizeAntonError(errText, { code }),
          code,
          reconnectable: failed?.reconnectable ?? null,
          providerLabel: failed?.providerLabel ?? null,
          failedModel: failed?.failedModel ?? null,
          retryAfter: failed?.retryAfter ?? null,
          resetAt: failed?.resetAt ?? null,
          // Plan stop fields, so a reloaded stop renders the live card.
          allowanceWindow: failed?.allowanceWindow ?? null,
          requiredTier: failed?.requiredTier ?? null,
          balanceUse: failed?.balanceUse ?? null,
          budgetScope: failed?.budgetScope ?? null,
          budgetPeriod: failed?.budgetPeriod ?? null,
          budgetModel: failed?.budgetModel ?? null,
          retryAt: failed?.retryAt ?? null,
          requestId: failed?.requestId ?? null,
        });
      }
    }
  }
  // Messages added to a running turn (ENG-4194) render inside that turn.
  return foldAddonMessages(out);
}

export function applySessionMessages(
  cid,
  rawMessages,
  { isLive = false, isServerInFlight = false, skipLocalSidecar = false } = {},
) {
  const hydrated = hydrateMessagesFromServerEvents(rawMessages);
  const merged = skipLocalSidecar ? hydrated : mergeConvTurns(cid, hydrated);
  return reconcileTaskMessages(merged, isLive, isServerInFlight);
}

// Persist the full step set for one assistant turn so reload restores
// the Thinking block, scratchpad tabs, and inline artifact cards.
// `messageId` is the assistant message's own persisted id —
// previously a counted position among assistant messages, which broke
// once a conversation could be lazily/partially loaded (the same write
// could land under a DIFFERENT turn's key depending on how much history
// happened to be in memory, silently overwriting it). An id-keyed write
// can't collide with another turn's entry regardless of what's loaded.
export function persistTurnState(cid, messageId, steps, startedAt) {
  if (!cid || !messageId || !Array.isArray(steps) || steps.length === 0) return;
  const map = readConvTurns(cid) || {};
  // Strip any non-serialisable fields (refs, functions). The step
  // shape is plain data otherwise.
  const sanitized = steps.map((s) => ({
    id: s.id,
    label: s.label || null,
    badge: s.badge || null,
    icon: s.icon || null,
    status: s.status || 'completed',
    startedAt: s.startedAt ?? null,
    completedAt: s.completedAt ?? null,
    reasoningStartedAt: s.reasoningStartedAt ?? null,
    executionStartedAt: s.executionStartedAt ?? null,
    executionCompletedAt: s.executionCompletedAt ?? null,
    // Distinct from `status` — a failed tool/killed cell is still
    // status:'completed' (the lifecycle finished), with cellStatus
    // carrying the actual verdict ('error'/'timeout'). Without these two,
    // a failed step renders as a plain success after reload: `status`
    // alone survives, but the reducer's cellStatus:'error' (tool_call.end
    // with ok:false, or a killed scratchpad_done) and the measured
    // executionDurationMs both got silently dropped by this whitelist.
    cellStatus: s.cellStatus || null,
    executionDurationMs: s.executionDurationMs ?? null,
    data: s.data || null,
    output: typeof s.output === 'string' ? s.output : null,
    result: s.result || null,
    stderr: s.stderr || null,
    _isScratchpad: !!s._isScratchpad,
    _isToolCall: !!s._isToolCall,
    _scratchpadTabId: s._scratchpadTabId || null,
  }));
  map[messageId] = { steps: sanitized, startedAt: startedAt ?? null };
  writeConvTurns(cid, map);
}

// Merge persisted step + timing data onto assistant messages by id
// (previously a counted position, see persistTurnState).
// Idempotent — if a message already has steps from a fresh stream we
// don't overwrite (the live data is more accurate). A message with no id
// yet (a live/local-only row still in flight) has nothing to look up and
// is left as-is; old position-keyed entries from before this change
// simply stop matching, which only means those specific turns render
// without their restored Thinking block until re-run — never a
// wrong-turn attachment, which is the bug this replaces.
export function mergeConvTurns(cid, messages) {
  if (!cid || !messages) return messages;
  dropLegacyIndexKeyedSidecar(cid);
  const map = readConvTurns(cid);
  if (!map) return messages;
  return messages.map((m) => {
    if (m.role !== 'assistant') return m;
    if (m._turnComplete) return m;
    if (!m.id) return m;
    const saved = map[m.id];
    if (!saved || !Array.isArray(saved.steps) || saved.steps.length === 0) return m;
    const hasLiveSteps = Array.isArray(m.steps) && m.steps.length > 0;
    if (hasLiveSteps) return m;
    return {
      ...m,
      steps: saved.steps,
      startedAt: m.startedAt || saved.startedAt || null,
    };
  });
}

export function appendActivity(messages, event) {
  const content = describeActivity(event);
  const cleaned = removeThinkingPlaceholder(messages);
  const previous = cleaned[cleaned.length - 1];
  if (previous?.role === 'activity' && previous.content === content) {
    return [...cleaned.slice(0, -1), { ...previous, state: 'running' }];
  }
  return [
    ...cleaned,
    {
      role: 'activity',
      content,
      kind: event?.type || 'progress',
      phase: event?.phase || null,
      state: 'running',
    },
  ];
}
