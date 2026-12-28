import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { HostedHarness } from '../../shared/factory-contract';
import { KEY_ECHO_MS } from '../../shared/factory-send-queue';
import { RESUME_INPUTS, SESSION_RESUME_PATH, SESSION_RESUME_SIGNAL_PATH, SESSION_RESUME_CONFIRM_PATH, SESSION_RESUME_RECEIPT_PATH, type ContinueResult, type CoordinatorReplacement, isResumePreview, isResumeSignal, type ResumeEdit, type ResumeHold, type ResumePreview, type ResumeSignal, type ResumeTarget } from '../../shared/factory-resume';
import { textRefusal } from './send-queue';
import { typedKeys } from './terminal-typing';
import { type StopConnection, type StopPromptContext, type StopPromptResult, typeStopPrompt, validStopSessionId } from './agent-stop';
import type { ResumeDispatch } from './resume-nonterminal';
import { type FactoryLauncher, TYPING_CLOCK, type TypingTerminal } from './launcher';
import { HELD_GO_HOOK_WAIT_MS } from './plan-restart';
import { isRecord, readRecentPrompts, recentPromptsOf, type TypingTurns } from './tray-send';

const STALE: ContinueResult = { ok: false, reason: 'stale' };
const UNAVAILABLE: ContinueResult = { ok: false, reason: 'unavailable' };
const OK: ContinueResult = { ok: true };
const CALL_TIMEOUT_MS = 5_000;
const SIGNAL_WAIT_MS = 20_000;
const SIGNAL_POLL_MS = 150;
const CUT_OFF_READ_MS = 1_000;

export interface ResumeDependencies {
  readonly launcher: Pick<FactoryLauncher, 'resumeProcess' | 'relaunch' | 'typingTerminal' | 'endStopped'>;
  readonly connect: () => StopConnection | null;
  readonly fetch: typeof fetch;
  readonly turns: TypingTurns;
  readonly missingTranscript: (target: ResumeTarget) => Promise<boolean>;
  readonly stopPrevious: (target: ResumeTarget, harness: HostedHarness, current: () => boolean) => Promise<boolean>;
  readonly deliverNonterminal: (connection: StopConnection, target: ResumeTarget) => Promise<ResumeDispatch | null>;
  readonly launchContinuation: (connection: StopConnection, target: ResumeTarget, preview: ResumePreview, startLine?: string, replacement?: CoordinatorReplacement) => Promise<ContinuationResult>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

interface Submission {
  readonly sessionId: string;
  readonly launchSeq: number;
  readonly turnSeq: number;
  readonly nativeTurnId?: string;
  observedTurnSeq?: number;
}

export type ContinuationResult = Submission | Exclude<ContinueResult, { ok: true }> | null;

/* What the reopen's resume preview read came to: the writer's target, the
   sidecar's 409 refusal of the preview (`refused`), or no answer to read
   (`failed`): no connection, a lost call, another status, or a body that
   isn't a preview of the writer. */
export type ReopenTargetRead =
  | { readonly kind: 'target'; readonly target: ResumeTarget }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed' };

interface PendingReceipt {
  coordinatorPrompt?: string;
  sourceLaunch: number;
  sourceTurn: number;
  point: Submission;
  uncertain: boolean;
  result?: ContinueResult;
  inFlight?: Promise<ContinueResult>;
  retry?: ReturnType<typeof setTimeout>;
}

/* One call to the sidecar's session resume routes for `id`, or null when
   the connection stopped being current, the id is out of shape, or the call
   failed. */
async function sessionCall(fetcher: typeof fetch, connection: StopConnection, id: string, path: string, body?: unknown): Promise<Response | null> {
  if (!connection.current() || !validStopSessionId(id)) return null;
  try {
    const response = await fetcher(connection.origin + path.replace('{session_id}', encodeURIComponent(id)), {
      method: body === undefined ? 'GET' : 'POST', headers: { ...connection.headers, [FACTORY_SIGNED_IN_HEADER]: '1', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    return connection.current() ? response : null;
  } catch { return null; }
}

/* The sidecar's resume signal for `id`, or null when the call failed, the
   connection stopped being current, or the answer is out of shape. With
   `typing`, the signal also carries the prompt's context that a typed
   prompt checks, and an answer without it reads as null. */
async function readResumeSignal(fetcher: typeof fetch, connection: StopConnection, id: string,
  typing = false): Promise<(ResumeSignal & { prompt?: StopPromptContext }) | null> {
  const response = await sessionCall(fetcher, connection, id, SESSION_RESUME_SIGNAL_PATH + (typing ? '?typing=true' : ''));
  if (!response?.ok) return null;
  const result: unknown = await response.json();
  if (!connection.current() || !isResumeSignal(result)) return null;
  if (!typing) return result;
  if (!isRecord(result) || typeof result.asked_since_prompt !== 'boolean') return null;
  const prompts = readRecentPrompts(result.recent_prompts);
  return prompts && { ...result, prompt: { askedSincePrompt: result.asked_since_prompt, recentPrompts: recentPromptsOf(prompts) } };
}

/* The launch whose hooks a wait watches, and the turn it started at, when
   a turn since means the wait no longer holds. */
export interface HookReadyPoint {
  readonly sessionId: string;
  readonly launchSeq: number;
  readonly turnSeq?: number;
}

export interface HookReadyDeps {
  readonly fetch: typeof fetch;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

/* Polls the sidecar's resume signal until the hooks of `point`'s launch
   report ready, and answers that signal. Null when another launch or turn
   took over, the connection stopped being current, the signal can't be
   read, or `waitMs` passed first. */
export async function waitForHookReady(deps: HookReadyDeps, connection: StopConnection, point: HookReadyPoint,
  waitMs = SIGNAL_WAIT_MS): Promise<ResumeSignal | null> {
  const deadline = deps.now() + waitMs;
  do {
    const seen = await readResumeSignal(deps.fetch, connection, point.sessionId);
    if (!seen) return null;
    if (seen.launch_seq !== point.launchSeq || (point.turnSeq !== undefined && seen.turn_seq !== point.turnSeq)) return null;
    if (seen.hook_ready) return seen;
    await deps.sleep(SIGNAL_POLL_MS);
  } while (connection.current() && deps.now() < deadline);
  return null;
}

export function createAgentResume(deps: ResumeDependencies) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? TYPING_CLOCK.sleep;
  let offer: { connection: StopConnection; preview: ResumePreview } | null = null;
  let previewRequest = 0;
  const active = new Set<string>();
  /* How many times the user stopped every agent. A Resume that began before
     the latest one types nothing, since its agent isn't running a turn that
     the stop could end. */
  let stopAlls = 0;
  /* An Enter may have landed even when the receipt was lost. A repeat click
     can reconcile it but never sends the same prompt twice. */
  const submitted = new Map<string, PendingReceipt>();

  // The worker may be previewed again after its coordinator has started a turn
  // but before that turn was receipted. That preview still owes the receipt.
  const pendingCoordinators = new Map<string, { key: string; pending: PendingReceipt }>();

  function request(connection: StopConnection, id: string, path: string, body?: unknown): Promise<Response | null> {
    return sessionCall(deps.fetch, connection, id, path, body);
  }

  async function readPreview(connection: StopConnection, id: string, query = '', lookForEnded = false) {
    let response = await request(connection, id, SESSION_RESUME_PATH + query);
    if (response?.status === 409 && lookForEnded) response = await request(connection, id, SESSION_RESUME_PATH + '?missing_transcript=true');
    if (!response?.ok) return null;
    const data: unknown = await response.json();
    return connection.current() && isResumePreview(data, id) ? data : null;
  }

  async function previewStoppedAgent(id: string): Promise<ResumePreview | null> {
    const connection = deps.connect();
    if (!connection || !validStopSessionId(id)) return null;
    const requestNumber = ++previewRequest;
    offer = null;
    try {
      let preview = await readPreview(connection, id, '', true);
      if (!preview) return null;
      const replacement = await missing(connection, preview.agent);
      if (replacement) {
        preview = await readPreview(connection, id, '?missing_transcript=true');
        if (!preview || !await missing(connection, preview.agent)) return null;
        preview = { ...preview, agent: { ...preview.agent, replacement: true } };
      }
      if (!connection.current() || preview.agent.state === 'done' && !replacement) return null;
      // A dismissed note (or its delayed response) cannot replace the window’s current offer.
      if (requestNumber !== previewRequest) return null;
      offer = { connection, preview };
      return preview;
    } catch { return null; }
  }

  async function missing(connection: StopConnection, target: ResumeTarget) {
    return target.harness === 'claude_code' && !target.conversation_empty && target.harness_session_id !== null
      && !deps.launcher.resumeProcess(target.session_id)?.info.running && connection.current()
      && await deps.missingTranscript(target) && connection.current();
  }

  function signal(connection: StopConnection, id: string, typing = false): Promise<(ResumeSignal & { prompt?: StopPromptContext }) | null> {
    return readResumeSignal(deps.fetch, connection, id, typing);
  }

  function waitForReady(connection: StopConnection, point: Submission, waitMs: number): Promise<ResumeSignal | null> {
    return waitForHookReady({ fetch: deps.fetch, now, sleep }, connection, point, waitMs);
  }

  /* Types `text` as the user's prompt into launch `launchSeq` of the agent
     `id` once that launch's hooks report ready, within `waitMs`, as Continue
     types into an agent it resumed: under the terminal's turn lock, only into
     a prompt that holds nothing of the user's, not after a key of the
     user's in the terminal, and not once any turn started in that launch,
     as a Chat or tray send that settled first. True once Enter landed. A
     held approval of the agent's plan types its go this way after the
     start again (plan-restart.ts). */
  async function typeWhenReady(id: string, launchSeq: number, text: string, waitMs: number): Promise<boolean> {
    const connection = deps.connect();
    const terminal = connection && deps.launcher.typingTerminal(id, connection.current);
    if (!connection || !terminal) return false;
    const mark = terminal.inputMark();
    /* The relaunch carries no start line (resume-args.ts), so the launch
       starts at turn 0, as a fresh launch that Continue types into does. */
    const point: HookReadyPoint = { sessionId: id, launchSeq, turnSeq: 0 };
    const ready = await waitForHookReady({ fetch: deps.fetch, now, sleep }, connection, point, waitMs);
    if (!ready || terminal.typedSince(mark)) return false;
    const slot = { afterEnter: false, entered: false };
    const result = await deps.turns.take(id, slot, async () => {
      const seen = await signal(connection, id, true);
      if (slot.afterEnter || !seen?.prompt || !seen.hook_ready || seen.launch_seq !== point.launchSeq || seen.turn_seq !== point.turnSeq
        || !connection.current() || terminal.typedSince(mark)) return null;
      const guarded = {
        ...terminal, running: () => connection.current() && terminal.running(),
        typedSince: (m: number) => !connection.current() || terminal.typedSince(m) || terminal.typedSince(mark),
        write: (data: string) => connection.current() ? terminal.write(data) : Promise.resolve(false as const),
      };
      const typed = await typeStopPrompt(guarded, terminal.harness, text, TYPING_CLOCK, seen.prompt);
      slot.entered = typed.kind === 'entered';
      return typed;
    });
    return result?.kind === 'entered';
  }

  const manual = (id: string): ContinueResult => ({ ok: false, reason: 'open_terminal', session_id: id });
  const held = (id: string, reason: ResumeHold): ContinueResult => ({ ok: false, reason, session_id: id });
  const openAgent = (id: string): ContinueResult => ({ ok: false, reason: 'open_agent', session_id: id });

  function rejectedReceipt(response: Response | null): boolean {
    return response !== null && [404, 409, 422].includes(response.status);
  }

  async function recordReceipt(connection: StopConnection, pending: PendingReceipt): Promise<ContinueResult> {
    const { point } = pending;
    const deadline = now() + SIGNAL_WAIT_MS;
    let delay = SIGNAL_POLL_MS;
    do {
      if (!connection.current()) return UNAVAILABLE;
      if (point.observedTurnSeq === undefined) {
        const response = await request(connection, point.sessionId, SESSION_RESUME_SIGNAL_PATH);
        if (!connection.current()) return UNAVAILABLE;
        if (response?.ok) {
          const seen: unknown = await response.json();
          if (!isResumeSignal(seen)) return UNAVAILABLE;
          if (seen.launch_seq !== point.launchSeq) return STALE;
          if (seen.turn_seq > point.turnSeq) point.observedTurnSeq = seen.turn_seq;
        } else if (rejectedReceipt(response)) return STALE;
        // After an ambiguous dispatch, let the user inspect the chat. Once
        // opened, a manual prompt with the same words is no proof of our send.
        if (point.observedTurnSeq === undefined && pending.uncertain) return openAgent(point.sessionId);
      }
      if (point.observedTurnSeq !== undefined) {
        const receipt = await request(connection, point.sessionId, SESSION_RESUME_RECEIPT_PATH, {
          launch_seq: point.launchSeq, turn_seq: point.observedTurnSeq, ...(point.nativeTurnId && { native_turn_id: point.nativeTurnId }),
        });
        if (receipt?.ok) return OK;
        if (rejectedReceipt(receipt)) return STALE;
      }
      await sleep(delay);
      delay = Math.min(delay * 2, 2_000);
    } while (now() < deadline);
    return UNAVAILABLE;
  }

  // Reconcile a submission independently of the Resume button: a successful
  // prompt immediately changes the row to Working and removes that button.
  // Foreground and delayed retries join the same attempt and only post receipts.
  function acknowledge(connection: StopConnection, key: string, pending: PendingReceipt): Promise<ContinueResult> {
    if (pending.result) return Promise.resolve(pending.result);
    if (pending.inFlight) return pending.inFlight;
    clearTimeout(pending.retry);
    pending.inFlight = recordReceipt(connection, pending).catch(() => UNAVAILABLE).then(result => {
      pending.inFlight = undefined;
      if (result.ok || result.reason !== 'unavailable') {
        pending.result = result;
        // An ambiguous send stays marked until a new turn or launch. Another
        // click can open the chat again, but cannot send a duplicate prompt.
        if ((result.ok || result.reason !== 'open_agent') && submitted.get(key) === pending) submitted.delete(key);
      } else if (connection.current() && submitted.get(key) === pending) {
        pending.retry = setTimeout(() => {
          if (submitted.get(key) === pending && connection.current()) void acknowledge(connection, key, pending);
        }, SIGNAL_WAIT_MS);
        pending.retry.unref?.();
      }
      return result;
    });
    return pending.inFlight;
  }

  function matchesReviewed(current: ResumeTarget, reviewed: ResumeTarget, point: Submission) {
    return current.session_id === reviewed.session_id && current.project_id === reviewed.project_id
      && current.harness === reviewed.harness && current.state === reviewed.state && current.input === reviewed.input
      && current.launch_seq === point.launchSeq && current.turn_seq === point.turnSeq
      && current.note?.version === reviewed.note?.version && current.note?.page_id === reviewed.note?.page_id;
  }

  /* The screen answers for the key log only once the last key had KEY_ECHO_MS
     to show (redirects.ts's SendContext.screenOverKeys), and a Resume can
     come right after Stop's own key, so it waits out the rest. A key
     that comes meanwhile ends the wait, and the check under the turn lock refuses it. */
  async function waitOutLastKey(connection: StopConnection, terminal: TypingTerminal, mark: number): Promise<void> {
    while (connection.current() && terminal.running() && !terminal.typedSince(mark)) {
      const left = KEY_ECHO_MS - terminal.keyAgeMs();
      if (left <= 0) return;
      await sleep(left);
    }
  }

  function holdOf(result: Exclude<StopPromptResult, { kind: 'entered' }>): ResumeHold {
    if (result.kind === 'typed_not_sent') return 'unsent_text';
    if (result.unclear === 'lasting') return 'prompt_unknown';
    return result.draft && !result.unclear ? 'unsent_text' : 'terminal_busy';
  }

  /* `connection` stops being current once the user stops every agent, so
     nothing starts or types after it. `receipts` doesn't, so a prompt whose
     Enter landed before the stop still gets its receipt. */
  async function deliver(connection: StopConnection, receipts: StopConnection, target: ResumeTarget, preview: ResumePreview, edits: readonly ResumeEdit[], coordinatorPrompt?: string): Promise<ContinueResult> {
    const id = target.session_id;
    const key = JSON.stringify([connection.storeKey, id]);
    let uncertain = false;
    let point: Submission = { sessionId: id, launchSeq: target.launch_seq, turnSeq: target.turn_seq };
    const before = await signal(connection, id);
    if (!connection.current()) return UNAVAILABLE;
    if (!before || before.launch_seq !== target.launch_seq || before.turn_seq !== target.turn_seq) return STALE;
    if (target.state === 'done' || target.replacement) {
      const startLine = target.note ? undefined : edits.find(edit => edit.session_id === id)?.markdown;
      if (target.flow_agent !== 'coordinator' && !target.replacement || (!target.note && !startLine?.trim())) return STALE;
      if (target.harness === 'claude_code' || target.harness === 'codex_tab') {
        if (deps.launcher.resumeProcess(id)?.info.running
          || !await deps.stopPrevious(target, target.harness, connection.current) || !connection.current()) return UNAVAILABLE;
      }
      if (target.replacement && !await missing(connection, target)) return STALE;
      const fresh = await deps.launchContinuation(receipts, target, preview, startLine);
      if (!fresh) return UNAVAILABLE;
      if ('ok' in fresh) return fresh;
      point = fresh;
    } else if (target.harness === 'codex_engine' || target.harness === 'anton') {
      const accepted = await deps.deliverNonterminal(receipts, target);
      if (!accepted) return UNAVAILABLE;
      uncertain = accepted.uncertain === true;
      point = { ...point, nativeTurnId: accepted.nativeTurnId };
    } else {
      const harness = target.harness;
      let hookWaitMs = SIGNAL_WAIT_MS;
      let process = deps.launcher.resumeProcess(id);
      if (process && (process.resumeSeq !== target.launch_seq || (process.info.harness ?? 'claude_code') !== harness)) return STALE;
      if (!process?.info.running) {
        if (!await deps.stopPrevious(target, target.harness, connection.current) || !connection.current()) return UNAVAILABLE;
        const result = await deps.launcher.relaunch(id, {
          ...(target.launch_mode === 'mindshub' && { hostedProjectId: target.project_id }),
          seq: target.launch_seq, intent: 'resume', harness: target.harness, announce: false, confirmationCurrent: connection.current,
          /* The agent stays Stopped until the prompt below starts its turn,
             so the read under the turn lock still finds the target the user
             reviewed. A Codex tab gets no prompt after a relaunch. */
          ...(harness === 'claude_code' && { promptFollows: true }),
        });
        if (!result.ok && !(harness === 'codex_tab' && result.reason === 'exited')) return result.reason === 'stale_launch' ? STALE : UNAVAILABLE;
        /* The launch takes the go of a plan the user approved, which
           plan-restart.ts types. That line sets the agent to work, so this
           Resume types nothing beside it. */
        if (result.ok && result.heldGo) return manual(id);
        /* The new process reopens the whole conversation before its first hook. */
        hookWaitMs = HELD_GO_HOOK_WAIT_MS;
        process = deps.launcher.resumeProcess(id);
        if (harness === 'codex_tab') {
          /* A refusal can beat registration or arrive just after it. Show
             the error in that launch's retained terminal in either case. */
          if (!connection.current() || !process) return UNAVAILABLE;
          if (!process.relaunched || process.info.harness !== harness || process.info.sessionId !== id
            || process.info.launchSeq !== result.codexLaunchSeq || process.resumeSeq !== result.codexLaunchSeq) return STALE;
          return process.info.running || process.info.resumable ? manual(id) : UNAVAILABLE;
        }
      }
      if (!connection.current() || !process?.info.running || process.info.launchSeq === undefined) return UNAVAILABLE;
      if ((process.info.harness ?? 'claude_code') !== target.harness) return STALE;
      if (process.info.trustStep || target.harness === 'codex_tab' && (process.relaunched || !target.harness_session_id)) return manual(id);
      point = { ...point, launchSeq: process.info.launchSeq, turnSeq: process.info.launchSeq === point.launchSeq ? point.turnSeq : 0 };
      const terminal = deps.launcher.typingTerminal(id, connection.current);
      if (!terminal) return manual(id);
      const mark = terminal.inputMark();
      const ready = await waitForReady(connection, point, hookWaitMs);
      if (!ready && terminal.typedSince(mark)) return held(id, 'terminal_busy');
      if (!ready || (!target.conversation_empty && ready.harness_session_id !== target.harness_session_id)) return manual(id);
      if (harness === 'claude_code') await waitOutLastKey(connection, terminal, mark);
      const slot = { afterEnter: false, entered: false };
      const result = await deps.turns.take(id, slot, async () => {
        const current = await readPreview(connection, preview.agent.session_id, preview.agent.replacement ? '?missing_transcript=true' : '');
        const selected = id === current?.agent.session_id ? current.agent : current?.coordinator;
        if (!selected || !matchesReviewed(selected, target, point) || current?.coordinator?.session_id !== preview.coordinator?.session_id) return null;
        // The key log can distinguish a previously submitted line from an unsent draft
        // only with this launch's hook observations, sampled under the same turn lock.
        const seen = await signal(connection, id, true);
        if (slot.afterEnter || !seen?.prompt || !seen.hook_ready || seen.launch_seq !== point.launchSeq || seen.turn_seq !== point.turnSeq
          || seen.harness_session_id !== ready.harness_session_id || !connection.current() || terminal.typedSince(mark)) return null;
        const guarded = {
          ...terminal, running: () => connection.current() && terminal.running(),
          typedSince: (m: number) => !connection.current() || terminal.typedSince(m) || terminal.typedSince(mark),
          write: (data: string) => connection.current() ? terminal.write(data) : Promise.resolve(false as const),
        };
        const result = await typeStopPrompt(guarded, harness, coordinatorPrompt ?? target.input, TYPING_CLOCK, { ...seen.prompt, screenOverKeys: true, screenOverLines: true, ownTexts: RESUME_INPUTS });
        slot.entered = result.kind === 'entered';
        return result;
      });
      if (!result) return terminal.typedSince(mark) ? held(id, 'terminal_busy') : manual(id);
      if (result.kind !== 'entered') return held(id, holdOf(result));
    }
    const pending: PendingReceipt = { sourceLaunch: target.launch_seq, sourceTurn: target.turn_seq, point, uncertain, coordinatorPrompt };
    submitted.set(key, pending);
    const receipt = acknowledge(receipts, key, pending);
    // Direct Send owns the draft. Once Enter landed, it can clear the box
    // while the original submission continues reconciling its receipt.
    return coordinatorPrompt !== undefined ? OK : receipt;
  }

  /* Ends the process of a coordinator's launch `launchSeq` once Stop all cut
     its Resume off before the prompt went out. The coordinator read Stopped
     throughout, so the sidecar's Stop all left it out. Another Resume of the
     coordinator takes the process over. */
  async function endCutOff(connection: StopConnection, id: string, launchSeq: number): Promise<void> {
    const key = JSON.stringify([connection.storeKey, id]);
    const deadline = now() + HELD_GO_HOOK_WAIT_MS;
    while (connection.current() && now() < deadline) {
      const slot = { afterEnter: false, entered: false };
      const end = await deps.turns.take(id, slot, async () =>
        slot.afterEnter || active.has(key) ? 'gone' : deps.launcher.endStopped({ session_id: id, launch_seq: launchSeq }));
      if (end !== 'later') return;
      await sleep(CUT_OFF_READ_MS);
    }
  }

  async function continueStoppedAgent(id: string, revision: string, edits: readonly ResumeEdit[], coordinatorPrompt?: string, reviewed = false): Promise<ContinueResult> {
    const entry = offer;
    if (!entry?.connection.current() || entry.preview.agent.session_id !== id || entry.preview.revision !== revision) return STALE;
    const { connection, preview } = entry;
    const begun = stopAlls;
    const untilStopAll: StopConnection = { ...connection, current: () => stopAlls === begun && connection.current() };
    /* A Resume that Stop all cut off before its prompt went out has nothing
       to show in a terminal. The box reads the still Stopped agent again. */
    const settled = (key: string, result: ContinueResult): ContinueResult =>
      !result.ok && stopAlls !== begun && !submitted.has(key) && (result.reason === 'open_terminal' || result.reason === 'unavailable')
        ? STALE : result;
    if (coordinatorPrompt !== undefined && (textRefusal(coordinatorPrompt) || typedKeys(coordinatorPrompt) !== coordinatorPrompt
      || preview.agent.flow_agent !== 'coordinator' || preview.agent.state !== 'stopped' || preview.agent.replacement || preview.coordinator
      || (preview.agent.harness !== 'claude_code' && preview.agent.harness !== 'codex_tab') || edits.length)) return STALE;
    const ids = [id, ...(preview.coordinator ? [preview.coordinator.session_id] : [])];
    const keys = ids.map(sessionId => JSON.stringify([connection.storeKey, sessionId]));
    if (keys.some(key => active.has(key)) || edits.some(edit => !ids.includes(edit.session_id))) return STALE;
    for (const key of keys) active.add(key);
    const cutOff: { readonly id: string; readonly launchSeq: number }[] = [];
    const resumeOne = async (target: ResumeTarget, shown: ResumePreview, prompt?: string): Promise<ContinueResult> => {
      const key = JSON.stringify([connection.storeKey, target.session_id]);
      const result = settled(key, await deliver(untilStopAll, connection, target, shown, edits, prompt));
      const process = deps.launcher.resumeProcess(target.session_id);
      if (!result.ok && stopAlls !== begun && !submitted.has(key) && target.flow_agent === 'coordinator' && target.harness === 'claude_code'
        && process?.info.running && process.info.launchSeq !== undefined) {
        cutOff.push({ id: target.session_id, launchSeq: process.info.launchSeq });
      }
      return result;
    };
    try {
      const replace = await missing(connection, preview.agent);
      if (replace !== Boolean(preview.agent.replacement)) return STALE;
      const workerKey = keys[0];
      const owed = pendingCoordinators.get(workerKey);
      if (owed) {
        const receipt = await acknowledge(connection, owed.key, owed.pending);
        if (!receipt.ok && receipt.reason === 'unavailable') return receipt;
        if (!receipt.ok && receipt.reason === 'open_agent' && preview.coordinator?.session_id === owed.pending.point.sessionId
          && preview.coordinator.launch_seq === owed.pending.sourceLaunch && preview.coordinator.turn_seq === owed.pending.sourceTurn) return receipt;
        pendingCoordinators.delete(workerKey);
        // A permanently rejected proof cannot authorize today's worker click.
        // Survive it by asking the user to confirm the new plan once.
        if (!receipt.ok) {
          if (offer === entry) offer = null;
          return STALE;
        }
      }
      for (const target of [preview.agent, preview.coordinator]) {
        if (!target) continue;
        const key = JSON.stringify([connection.storeKey, target.session_id]);
        const prior = submitted.get(key);
        if (!prior) continue;
        // Settle earlier evidence before /confirm replaces the sidecar's
        // expected input for either participant, even after a new stop.
        const sameTurn = (target.launch_seq === prior.sourceLaunch && target.turn_seq === prior.sourceTurn)
          || (target.launch_seq === prior.point.launchSeq && target.turn_seq === prior.point.turnSeq);
        const receipt = await acknowledge(connection, key, prior);
        if (!receipt.ok && (receipt.reason === 'unavailable' || (receipt.reason === 'open_agent' && sameTurn))) return receipt;
        submitted.delete(key);
        if ((!receipt.ok && receipt.reason !== 'open_agent') || (sameTurn && target !== preview.agent)) {
          if (offer === entry) offer = null;
          return STALE;
        }
        if (sameTurn) {
          if (offer === entry) offer = null;
          return prior.coordinatorPrompt === coordinatorPrompt ? receipt : STALE;
        }
      }
      const response = await request(connection, id, SESSION_RESUME_CONFIRM_PATH, { revision, edits, reviewed, ...(replace && { missing_transcript: true }), ...(coordinatorPrompt && { coordinator_prompt: coordinatorPrompt }) });
      if (!response?.ok) return response?.status === 409 ? STALE : UNAVAILABLE;
      const confirmed: unknown = await response.json();
      if (!connection.current() || !isResumePreview(confirmed, id) || confirmed.coordinator?.session_id !== preview.coordinator?.session_id) return STALE;
      let actual = replace ? { ...confirmed, agent: { ...confirmed.agent, replacement: true } } : confirmed;
      if (actual.coordinator) {
        const key = JSON.stringify([connection.storeKey, actual.coordinator.session_id]);
        const coordinator = await resumeOne(actual.coordinator, actual);
        if (!coordinator.ok) {
          const pending = submitted.get(key);
          if (pending) pendingCoordinators.set(workerKey, { key, pending });
          return coordinator;
        }
        // The worker's note and launch must still be the ones the user approved.
        const current = await readPreview(connection, id, replace ? '?missing_transcript=true' : '');
        if (!current || current.coordinator || !matchesReviewed(current.agent, actual.agent, {
          sessionId: id, launchSeq: actual.agent.launch_seq, turnSeq: actual.agent.turn_seq,
        })) return STALE;
        actual = replace ? { ...current, agent: { ...current.agent, replacement: true } } : current;
      }
      const result = await resumeOne(actual.agent, actual, coordinatorPrompt);
      if (result.ok && offer === entry) offer = null;
      return result;
    } catch { return UNAVAILABLE; }
    finally {
      for (const key of keys) active.delete(key);
      for (const { id: cutOffId, launchSeq } of cutOff) void endCutOff(connection, cutOffId, launchSeq).catch(() => {});
    }
  }

  async function replaceCoordinator(id: string, revision: string, edits: readonly ResumeEdit[], replacement: CoordinatorReplacement): Promise<ContinueResult> {
    const entry = offer;
    if (!entry?.connection.current() || entry.preview.revision !== revision || entry.preview.coordinator) return STALE;
    const { connection, preview } = entry;
    const target = preview.agent;
    if (target.session_id !== id || target.project_id !== replacement.project_id || target.flow_agent !== 'coordinator'
      || target.state !== 'stopped' || !target.note || edits.some(edit => edit.session_id !== id)) return STALE;
    if (replacement.launch && target.harness !== replacement.launch.harness) return STALE;
    const key = JSON.stringify([connection.storeKey, id]);
    if (active.has(key)) return STALE;
    active.add(key);
    try {
      const response = await request(connection, id, SESSION_RESUME_CONFIRM_PATH, { revision, edits, reviewed: true, replacement_ask_id: replacement.ask_id });
      if (!response?.ok) return response?.status === 409 ? STALE : UNAVAILABLE;
      const confirmed: unknown = await response.json();
      if (!connection.current() || !isResumePreview(confirmed, id) || confirmed.coordinator
        || confirmed.agent.flow_agent !== 'coordinator' || confirmed.agent.project_id !== target.project_id) return STALE;
      const fresh = await deps.launchContinuation(connection, confirmed.agent, confirmed, replacement.start_line, replacement);
      if (!fresh) return UNAVAILABLE;
      if ('ok' in fresh) return fresh;
      if (offer === entry) offer = null;
      return OK;
    } catch { return UNAVAILABLE; }
    finally { active.delete(key); }
  }

  /* An Ended Claude Code or Codex tab agent's conversation while a tray
     send waits on the go to reopen it, from its resume preview, so the
     hosted reopen checks the conversation the relaunch resumes
     (tray-reopen.ts). */
  async function reopenTarget(id: string): Promise<ReopenTargetRead> {
    const connection = deps.connect();
    if (!connection) return { kind: 'failed' };
    try {
      const response = await request(connection, id, SESSION_RESUME_PATH + '?reopen=true');
      if (response?.status === 409) return { kind: 'refused' };
      if (!response?.ok) return { kind: 'failed' };
      const data: unknown = await response.json();
      return connection.current() && isResumePreview(data, id) ? { kind: 'target', target: data.agent } : { kind: 'failed' };
    } catch { return { kind: 'failed' }; }
  }

  /* The user stopped every agent. The sidecar stops the agents that run, and
     an agent a Resume is starting still reads Stopped there, so that Resume
     ends here. */
  function cancelForStopAll(): void { stopAlls++; }

  return { previewStoppedAgent, continueStoppedAgent, replaceCoordinator, typeWhenReady, reopenTarget, cancelForStopAll };
}
