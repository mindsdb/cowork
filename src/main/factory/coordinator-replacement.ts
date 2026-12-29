/*
 * Starts the new coordinator of each Replace the user accepted, as soon as
 * the old coordinator stops with the note it wrote for that Replace, with no
 * window open. The sidecar lists those Replaces at
 * FACTORY_COORDINATOR_REPLACEMENTS_PATH. Each start reads the old
 * coordinator's resume preview, posts its continuation bound to the listed
 * note version, and launches with the checks the click accepted, so a check
 * the click never showed holds the start. A held start posts its reason to
 * FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH, and the user's Retry or
 * "Replace anyway" lists it again.
 */

import {
  FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH,
  FACTORY_COORDINATOR_REPLACEMENTS_PATH,
  isOneOf,
  REPLACE_HOLD_CHECKS,
  type ReadyReplacement,
  type ReplaceHold,
  type ReplaceHoldRequest,
} from '../../shared/factory-contract';
import { SESSION_RESUME_PATH, isResumePreview, type ResumePreview } from '../../shared/factory-resume';
import type { LaunchRefusal } from '../../shared/factory-launch';
import { diagnostic } from '../../shared/diagnostics';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { ContinuationResult } from './agent-resume';
import type { StopConnection } from './agent-stop';

const CALL_TIMEOUT_MS = 10_000;

/* Refusals that a later pass meets without anything changing: another launch
   of the ask runs, its tab row isn't confirmed yet, or the call came from
   somewhere that can't launch. None of them is the user's to fix. */
const PASSING_REFUSALS = ['launch_running', 'row_pending', 'not_main_frame'] as const satisfies readonly LaunchRefusal['code'][];

export interface ReplacementStarterDeps {
  readonly connect: () => StopConnection | null;
  readonly fetch: typeof fetch;
  /* launchNoteContinuation, bound to the hosted launcher. */
  readonly launch: (connection: StopConnection, preview: ResumePreview, replacement: ReadyReplacement) => Promise<ContinuationResult>;
}

/* Why a start was held, as the sidecar keeps it. */
export function holdFor(refusal: LaunchRefusal): ReplaceHold | null {
  if (isOneOf(PASSING_REFUSALS, refusal.code)) return null;
  if (refusal.code === 'checks' || refusal.code === 'spawn_checks') return { code: REPLACE_HOLD_CHECKS, go: null, checks: refusal.checks };
  return { code: refusal.code, go: refusal.code === 'go_refused' ? refusal.go : null,
    reason: refusal.code === 'launch_failed' ? refusal.reason : null, checks: [] };
}

function isReadyReplacement(value: unknown): value is ReadyReplacement {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  const accepted = row.accepted as Record<string, unknown> | null | undefined;
  return typeof row.project_id === 'string' && typeof row.ask_id === 'string' && row.ask_id.length > 0
    && typeof row.session_id === 'string' && (row.harness === 'claude_code' || row.harness === 'codex_tab')
    && typeof row.page_id === 'string' && row.page_id.length > 0 && Number.isSafeInteger(row.version) && (row.version as number) > 0
    && typeof accepted === 'object' && accepted !== null && Array.isArray(accepted.acknowledged_warnings)
    && (accepted.skill_warning_revision === null || typeof accepted.skill_warning_revision === 'string')
    && Array.isArray(accepted.codex_checkouts);
}

export function createReplacementStarter(deps: ReplacementStarterDeps) {
  let pass: Promise<void> | null = null;
  let again = false;

  async function call(connection: StopConnection, path: string, body?: unknown): Promise<Response | null> {
    if (!connection.current()) return null;
    try {
      const response = await deps.fetch(connection.origin + path, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: { ...connection.headers, [FACTORY_SIGNED_IN_HEADER]: '1', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return connection.current() ? response : null;
    } catch { return null; }
  }

  async function readReady(connection: StopConnection): Promise<readonly ReadyReplacement[]> {
    const response = await call(connection, FACTORY_COORDINATOR_REPLACEMENTS_PATH);
    if (!response?.ok) return [];
    const answer: unknown = await response.json().catch(() => null);
    const rows = typeof answer === 'object' && answer !== null ? (answer as { replacements?: unknown }).replacements : null;
    return Array.isArray(rows) && connection.current() ? rows.filter(isReadyReplacement) : [];
  }

  async function readPreview(connection: StopConnection, sessionId: string): Promise<ResumePreview | null> {
    const response = await call(connection, SESSION_RESUME_PATH.replace('{session_id}', encodeURIComponent(sessionId)));
    if (!response?.ok) return null;
    const data: unknown = await response.json().catch(() => null);
    return connection.current() && isResumePreview(data, sessionId) ? data : null;
  }

  async function start(connection: StopConnection, replacement: ReadyReplacement): Promise<void> {
    const preview = await readPreview(connection, replacement.session_id);
    if (!preview) return;
    const result = await deps.launch(connection, preview, replacement);
    /* A refusal of the continuation itself (`stale`) leaves the Replace to the
       sidecar: it closed one whose note changed, and it answers again once a
       pending launch registers or fails. An open trust dialog waits for the
       user's answer in its terminal. */
    if (!result || !('ok' in result) || result.reason !== 'launch_refused' || !connection.current()) return;
    const hold = holdFor(result.refusal);
    if (!hold) return;
    await call(connection, FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH, {
      project_id: replacement.project_id, session_id: replacement.session_id, ask_id: replacement.ask_id, hold,
    } satisfies ReplaceHoldRequest);
  }

  async function run(): Promise<void> {
    do {
      again = false;
      const connection = deps.connect();
      if (!connection) return;
      const ready = await readReady(connection);
      await Promise.all(ready.map(replacement => start(connection, replacement)));
    } while (again);
  }

  /* Reads the list and starts each listed Replace. One pass runs at a time,
     so no Replace starts twice at once: a call while a pass runs reads the
     list again once that pass ends. */
  function ready(): Promise<void> {
    if (pass) {
      again = true;
      return pass;
    }
    pass = run().catch((err: unknown) => {
      diagnostic('main.factory.coordinator-replacement', 'WARNING', 'coordinator_replacement_pass_failed',
        { reason: err instanceof Error ? err.name : 'unknown' });
    }).finally(() => { pass = null; });
    return pass;
  }

  return { ready };
}
