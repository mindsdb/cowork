import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { HostedHarness } from '../../shared/factory-contract';
import { SESSION_RESUME_PATH, SESSION_RESUME_SIGNAL_PATH, SESSION_RESUME_CONFIRM_PATH, SESSION_RESUME_RECEIPT_PATH, type ContinueResult, isResumePreview, isResumeSignal, type ResumeEdit, type ResumePreview, type ResumeSignal, type ResumeTarget } from '../../shared/factory-resume';
import { type StopConnection, type StopPromptContext, typeStopPrompt, validStopSessionId } from './agent-stop';
import { type FactoryLauncher, TYPING_CLOCK } from './launcher';
import { isRecord, readRecentPrompts, recentPromptsOf, type TypingTurns } from './tray-send';

const STALE: ContinueResult = { ok: false, reason: 'stale' };
const UNAVAILABLE: ContinueResult = { ok: false, reason: 'unavailable' };
const OK: ContinueResult = { ok: true };
const CALL_TIMEOUT_MS = 5_000;
const SIGNAL_WAIT_MS = 20_000;
const SIGNAL_POLL_MS = 150;

export interface ResumeDependencies {
  readonly launcher: Pick<FactoryLauncher, 'resumeProcess' | 'relaunch' | 'typingTerminal'>;
  readonly connect: () => StopConnection | null;
  readonly fetch: typeof fetch;
  readonly turns: TypingTurns;
  readonly missingTranscript: (target: ResumeTarget) => Promise<boolean>;
  readonly stopPrevious: (target: ResumeTarget, harness: HostedHarness, current: () => boolean) => Promise<boolean>;
  readonly deliverNonterminal: (connection: StopConnection, target: ResumeTarget) => Promise<{ readonly nativeTurnId?: string } | null>;
  readonly launchContinuation: (connection: StopConnection, target: ResumeTarget, preview: ResumePreview) => Promise<Submission | null>;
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

export function createAgentResume(deps: ResumeDependencies) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? TYPING_CLOCK.sleep;
  const previews = new Map<string, { connection: StopConnection; preview: ResumePreview }>();
  const active = new Set<string>();
  /* An Enter may have landed even when the receipt was lost. A repeat click
     can reconcile it but never sends the same prompt twice. */
  const submitted = new Map<string, { source: ResumeTarget; submission: Submission }>();

  // The worker may be previewed again after its coordinator has started a turn
  // but before that turn was receipted. That preview still owes the receipt.
  const pendingCoordinators = new Map<string, Submission>();

  async function request(connection: StopConnection, id: string, path: string, body?: unknown): Promise<Response | null> {
    if (!connection.current() || !validStopSessionId(id)) return null;
    try {
      const response = await deps.fetch(connection.origin + path.replace('{session_id}', encodeURIComponent(id)), {
        method: body === undefined ? 'GET' : 'POST', headers: { ...connection.headers, [FACTORY_SIGNED_IN_HEADER]: '1', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      return connection.current() ? response : null;
    } catch { return null; }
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
      // Remove offers of an earlier window or account whenever another one opens.
      for (const [key, entry] of previews) if (!entry.connection.current()) previews.delete(key);
      previews.set(id, { connection, preview });
      return preview;
    } catch { return null; }
  }

  async function missing(connection: StopConnection, target: ResumeTarget) {
    return target.harness === 'claude_code' && !target.conversation_empty && target.harness_session_id !== null
      && !deps.launcher.resumeProcess(target.session_id)?.info.running && connection.current()
      && await deps.missingTranscript(target) && connection.current();
  }

  async function signal(connection: StopConnection, id: string, typing = false): Promise<(ResumeSignal & { prompt?: StopPromptContext }) | null> {
    const response = await request(connection, id, SESSION_RESUME_SIGNAL_PATH + (typing ? '?typing=true' : ''));
    if (!response?.ok) return null;
    const result: unknown = await response.json();
    if (!connection.current() || !isResumeSignal(result)) return null;
    if (!typing) return result;
    if (!isRecord(result) || typeof result.asked_since_prompt !== 'boolean') return null;
    const prompts = readRecentPrompts(result.recent_prompts);
    return prompts && { ...result, prompt: { askedSincePrompt: result.asked_since_prompt, recentPrompts: recentPromptsOf(prompts) } };
  }

  async function waitFor(connection: StopConnection, point: Submission, until: 'ready' | 'turn'): Promise<ResumeSignal | null> {
    const deadline = now() + SIGNAL_WAIT_MS;
    do {
      const seen = await signal(connection, point.sessionId);
      if (!seen || seen.launch_seq !== point.launchSeq) return null;
      if (until === 'turn' && seen.turn_seq > point.turnSeq) return seen;
      if (until === 'ready' && seen.turn_seq !== point.turnSeq) return null;
      if (until === 'ready' && seen.hook_ready) return seen;
      await sleep(SIGNAL_POLL_MS);
    } while (connection.current() && now() < deadline);
    return null;
  }

  const manual = (id: string): ContinueResult => ({ ok: false, reason: 'open_terminal', session_id: id });

  async function acknowledge(connection: StopConnection, point: Submission): Promise<ContinueResult> {
    if (point.observedTurnSeq === undefined) {
      const seen = await waitFor(connection, point, 'turn');
      if (!seen) return UNAVAILABLE;
      // Retry exactly this receipt if its HTTP reply is lost.
      point.observedTurnSeq = seen.turn_seq;
    }
    const receipt = await request(connection, point.sessionId, SESSION_RESUME_RECEIPT_PATH, {
      launch_seq: point.launchSeq, turn_seq: point.observedTurnSeq, ...(point.nativeTurnId && { native_turn_id: point.nativeTurnId }),
    });
    return receipt?.ok ? OK : UNAVAILABLE;
  }

  function matchesReviewed(current: ResumeTarget, reviewed: ResumeTarget, point: Submission) {
    return current.session_id === reviewed.session_id && current.project_id === reviewed.project_id
      && current.harness === reviewed.harness && current.state === reviewed.state && current.input === reviewed.input
      && current.launch_seq === point.launchSeq && current.turn_seq === point.turnSeq
      && current.note?.version === reviewed.note?.version && current.note?.page_id === reviewed.note?.page_id;
  }

  async function deliver(connection: StopConnection, target: ResumeTarget, preview: ResumePreview): Promise<ContinueResult> {
    const id = target.session_id;
    const key = JSON.stringify([connection.storeKey, id]);
    const earlier = submitted.get(key);
    if (earlier && ((earlier.source.launch_seq === target.launch_seq && earlier.source.turn_seq === target.turn_seq)
      || (earlier.submission.launchSeq === target.launch_seq && earlier.submission.turnSeq === target.turn_seq))) {
      const result = await acknowledge(connection, earlier.submission);
      if (result.ok) submitted.delete(key);
      return result;
    }
    submitted.delete(key);
    let point: Submission = { sessionId: id, launchSeq: target.launch_seq, turnSeq: target.turn_seq };
    const before = await signal(connection, id);
    if (!before || before.launch_seq !== target.launch_seq || before.turn_seq !== target.turn_seq) return STALE;
    if (target.state === 'done' || target.replacement) {
      if (target.flow_agent !== 'coordinator' && !target.replacement || !target.note) return STALE;
      if (target.harness === 'claude_code' || target.harness === 'codex_tab') {
        if (deps.launcher.resumeProcess(id)?.info.running
          || !await deps.stopPrevious(target, target.harness, connection.current) || !connection.current()) return UNAVAILABLE;
      }
      if (target.replacement && !await missing(connection, target)) return STALE;
      const fresh = await deps.launchContinuation(connection, target, preview);
      if (!fresh) return UNAVAILABLE;
      point = fresh;
    } else if (target.harness === 'codex_engine' || target.harness === 'anton') {
      const accepted = await deps.deliverNonterminal(connection, target);
      if (!accepted) return UNAVAILABLE;
      point = { ...point, ...accepted };
    } else {
      const harness = target.harness;
      let process = deps.launcher.resumeProcess(id);
      if (process && process.info.launchSeq !== target.launch_seq) return STALE;
      if (!process?.info.running) {
        if (!await deps.stopPrevious(target, target.harness, connection.current) || !connection.current()) return UNAVAILABLE;
        const result = await deps.launcher.relaunch(id, {
          seq: target.launch_seq, intent: 'resume', harness: target.harness, announce: false, confirmationCurrent: connection.current,
        });
        if (!result.ok) return result.reason === 'stale_launch' ? STALE : UNAVAILABLE;
        process = deps.launcher.resumeProcess(id);
      }
      if (!connection.current() || !process?.info.running || process.info.launchSeq === undefined) return UNAVAILABLE;
      if ((process.info.harness ?? 'claude_code') !== target.harness) return STALE;
      if (process.info.trustStep || target.harness === 'codex_tab' && (process.relaunched || !target.harness_session_id)) return manual(id);
      point = { ...point, launchSeq: process.info.launchSeq, turnSeq: process.info.launchSeq === point.launchSeq ? point.turnSeq : 0 };
      const terminal = deps.launcher.typingTerminal(id, connection.current);
      if (!terminal) return manual(id);
      const mark = terminal.inputMark();
      const ready = await waitFor(connection, point, 'ready');
      if (!ready || (!target.conversation_empty && ready.harness_session_id !== target.harness_session_id) || terminal.typedSince(mark)) return manual(id);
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
        const result = await typeStopPrompt(guarded, harness, target.input, TYPING_CLOCK, seen.prompt);
        slot.entered = result.kind === 'entered';
        return result;
      });
      if (result?.kind !== 'entered') return manual(id);
    }
    submitted.set(key, { source: target, submission: point });
    const result = await acknowledge(connection, point);
    if (result.ok) submitted.delete(key);
    return result;
  }

  async function continueStoppedAgent(id: string, revision: string, edits: readonly ResumeEdit[]): Promise<ContinueResult> {
    const entry = previews.get(id);
    if (!entry?.connection.current() || entry.preview.revision !== revision) return STALE;
    const { connection, preview } = entry;
    const ids = [id, ...(preview.coordinator ? [preview.coordinator.session_id] : [])];
    const keys = ids.map(sessionId => JSON.stringify([connection.storeKey, sessionId]));
    if (keys.some(key => active.has(key)) || edits.some(edit => !ids.includes(edit.session_id))) return STALE;
    for (const key of keys) active.add(key);
    try {
      const replace = await missing(connection, preview.agent);
      if (replace !== Boolean(preview.agent.replacement)) return STALE;
      const response = await request(connection, id, SESSION_RESUME_CONFIRM_PATH, { revision, edits, ...(replace && { missing_transcript: true }) });
      if (!response?.ok) return response?.status === 409 ? STALE : UNAVAILABLE;
      const confirmed: unknown = await response.json();
      if (!connection.current() || !isResumePreview(confirmed, id) || confirmed.coordinator?.session_id !== preview.coordinator?.session_id) return STALE;
      let actual = replace ? { ...confirmed, agent: { ...confirmed.agent, replacement: true } } : confirmed;
      const workerKey = keys[0];
      const owed = pendingCoordinators.get(workerKey);
      if (owed) {
        const receipt = await acknowledge(connection, owed);
        if (!receipt.ok) return receipt;
        pendingCoordinators.delete(workerKey);
        // A new coordinator in the revised plan must have its own turn.
      }
      if (actual.coordinator) {
        const coordinator = await deliver(connection, actual.coordinator, actual);
        if (!coordinator.ok) {
          const sent = submitted.get(JSON.stringify([connection.storeKey, actual.coordinator.session_id]));
          if (sent) pendingCoordinators.set(workerKey, sent.submission);
          return coordinator;
        }
        // The worker's note and launch must still be the ones the user approved.
        const current = await readPreview(connection, id, replace ? '?missing_transcript=true' : '');
        if (!current || current.coordinator || !matchesReviewed(current.agent, actual.agent, {
          sessionId: id, launchSeq: actual.agent.launch_seq, turnSeq: actual.agent.turn_seq,
        })) return STALE;
        actual = replace ? { ...current, agent: { ...current.agent, replacement: true } } : current;
      }
      const result = await deliver(connection, actual.agent, actual);
      if (result.ok && previews.get(id) === entry) previews.delete(id);
      return result;
    } catch { return UNAVAILABLE; }
    finally { for (const key of keys) active.delete(key); }
  }

  return { previewStoppedAgent, continueStoppedAgent };
}
