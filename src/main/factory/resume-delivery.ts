import { SESSION_RESUME_CONTINUATION_PATH, type ResumePreview, type ResumeTarget } from '../../shared/factory-resume';
import { makesBranch } from '../../shared/factory-branch';
import { isOneOf, SESSION_ID_PATTERN, WORK_KINDS, type ReadyReplacement, type ReplaceCheck } from '../../shared/factory-contract';
import type { CodexCheckout } from '../../shared/factory-launch';
import { LAUNCH_CHECK_CODES, type LaunchCheck } from '../../shared/factory-launch-checks';
import { writesCode } from '../../shared/factory-worktree';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { ContinuationResult } from './agent-resume';
import type { StopConnection } from './agent-stop';
import type { FactoryLauncher } from './launcher';

export { deliverNonterminalResume } from './resume-nonterminal';

/* The checkouts an accepted Replace's checks read, as the launch takes
   them, with `~` expanded as `expand` does. */
function acceptedCheckouts(replacement: ReadyReplacement, expand: (checkouts: readonly CodexCheckout[]) => readonly CodexCheckout[]): readonly CodexCheckout[] {
  return expand(replacement.accepted.codex_checkouts.map(checkout => ({
    path: checkout.path, baseRef: checkout.base_ref, includeCopy: checkout.include_copy,
  })));
}

/* The warnings an accepted Replace showed that this desktop knows, as the
   launch IPC takes them. A warning it doesn't know is left out, so the
   launch holds on it rather than taking it as accepted. */
function acceptedWarnings(checks: readonly ReplaceCheck[]): LaunchCheck[] {
  return checks.filter((check): check is LaunchCheck => check.level === 'warning' && isOneOf(LAUNCH_CHECK_CODES, check.code));
}

/** Spend the one-use go for the reviewed note through the regular hosted
    launcher. A coordinator's `replacement` starts from the note version its
    Replace bound, so the call sends no start line, and the sidecar reads the
    line from that version: a 409 answers `stale`, as when that Replace's
    launch still holds the reservation (REPLACEMENT_PENDING). */
export async function launchNoteContinuation(
  connection: StopConnection, target: ResumeTarget, launcher: FactoryLauncher, preview: ResumePreview, startLine?: string, request = fetch,
  replacement?: ReadyReplacement, expand: (checkouts: readonly CodexCheckout[]) => readonly CodexCheckout[] = checkouts => checkouts,
): Promise<ContinuationResult> {
  if (!connection.current() || (!target.note && !startLine?.trim()) || target.harness !== 'claude_code' && target.harness !== 'codex_tab') return null;
  const replacesCoordinator = !!replacement && target.flow_agent === 'coordinator' && target.session_id === preview.agent.session_id
    && target.session_id === replacement.session_id && target.state === 'stopped' && startLine === undefined && !preview.coordinator
    && target.note?.page_id === replacement.page_id && target.note.version === replacement.version;
  if (replacement && (!replacesCoordinator || replacement.project_id !== target.project_id || replacement.harness !== target.harness)) return null;
  if (!replacesCoordinator && !(target.state === 'done' && target.flow_agent === 'coordinator') && !(target.replacement && target.harness === 'claude_code')) return null;
  if (target.project_id !== preview.agent.project_id || (target.session_id !== preview.agent.session_id
    && target.session_id !== preview.coordinator?.session_id)) return null;
  const path = SESSION_RESUME_CONTINUATION_PATH.replace('{session_id}', encodeURIComponent(preview.agent.session_id));
  try {
    const response = await request(connection.origin + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { ...connection.headers, [FACTORY_SIGNED_IN_HEADER]: '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: preview.revision, target_session_id: target.session_id,
        missing_transcript: !replacesCoordinator && preview.agent.replacement === true,
        ...(replacesCoordinator ? { replacement_ask_id: replacement.ask_id, note_page_id: replacement.page_id, note_version: replacement.version }
          : !target.note && { start_line: startLine }) }),
    });
    if (replacesCoordinator && response.status === 409 && connection.current()) return { ok: false, reason: 'stale' };
    if (!response.ok || !connection.current()) return null;
    const opening: unknown = await response.json();
    if (opening === null || typeof opening !== 'object') return null;
    const answer = opening as Record<string, unknown>;
    if (typeof answer.ask_id !== 'string' || !answer.ask_id || typeof answer.opened_seq !== 'number'
      || !Number.isSafeInteger(answer.opened_seq) || answer.opened_seq <= 0 || answer.harness !== target.harness
      || answer.work_item_id !== target.work_item_id || answer.flow_agent !== target.flow_agent
      || (answer.work_kind !== null && !isOneOf(WORK_KINDS, answer.work_kind))
      || answer.expected_holder !== null && answer.expected_holder !== target.session_id
      || answer.part_label !== null && typeof answer.part_label !== 'string' || !connection.current()) return null;
    if (answer.trust_session_id != null) {
      if (!replacement || target.harness !== 'codex_tab' || typeof answer.trust_session_id !== 'string'
        || !SESSION_ID_PATTERN.test(answer.trust_session_id) || answer.trust_session_id === target.session_id) return null;
      return { ok: false, reason: 'open_terminal', session_id: answer.trust_session_id };
    }
    const writer = writesCode(target.flow_agent);
    if (writer && !target.work_item_id) return null;
    const result = await launcher.launch(answer.ask_id, undefined, {
      ...(target.launch_mode === 'mindshub' && { hostedProjectId: target.project_id }),
      expectedOpenedSeq: answer.opened_seq, harness: target.harness,
      ...(replacement && target.harness === 'claude_code' && { checkContext: { projectId: target.project_id, flowAgent: target.flow_agent } }),
      ...(replacement && { acknowledgedWarnings: acceptedWarnings(replacement.accepted.acknowledged_warnings) }),
      ...(replacement?.accepted.skill_warning_revision && { skillWarningRevision: replacement.accepted.skill_warning_revision }),
      ...(replacement?.accepted.codex_checkouts.length && { codexCheckouts: acceptedCheckouts(replacement, expand) }),
      ...(makesBranch(target.flow_agent, answer.work_kind) && target.work_item_id && { branchApproval: 'approved',
        branch: { workItemId: target.work_item_id, workKind: answer.work_kind, flowAgent: target.flow_agent, name: null } }),
      ...(writer && target.work_item_id && { worktree: { workItemId: target.work_item_id, flowAgent: target.flow_agent,
        expectedHolder: answer.expected_holder as string | null, ...(answer.part_label && { partLabel: answer.part_label }) } }),
    }, connection.current);
    if (!connection.current()) return null;
    if (!result.ok) return replacement ? { ok: false, reason: 'launch_refused', refusal: result.refusal } : null;
    if (result.agent.harness === 'codex_engine' || result.agent.harness === 'anton' || !result.agent.launchSeq
      || result.agent.sessionId === target.session_id) return null;
    if (result.agent.trustStep) return replacement ? { ok: false, reason: 'open_terminal', session_id: result.agent.sessionId } : null;
    return { sessionId: result.agent.sessionId, launchSeq: result.agent.launchSeq, turnSeq: 0 };
  } catch {
    return null;
  }
}
